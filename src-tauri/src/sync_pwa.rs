use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::{types::ValueRef, Connection, OpenFlags, ToSql};
use serde_json::{Map, Value};
use tauri::Manager;

const SERVICIO: &str = "com.v1.app-bitacora";
const USUARIO: &str = "pwa-sync";
const ARCHIVO: &str = "pwa-sync.credencial.json";

pub fn validar_url(url: &str) -> Result<String, String> {
    let limpia = url.trim().trim_end_matches('/').to_string();
    let baja = limpia.to_ascii_lowercase();
    let partes = baja.split_once("://");
    if limpia.contains('@') || limpia.contains(' ') || partes.is_none() {
        return Err("url_invalida".into());
    }
    let resto = partes.map(|(_, host)| host).unwrap_or("");
    if resto.contains('/') {
        return Err("url_invalida".into());
    }
    let local = baja.starts_with("http://127.0.0.1:")
        || baja == "http://127.0.0.1"
        || baja.starts_with("http://localhost:")
        || baja == "http://localhost";
    let segura = baja.starts_with("https://") && baja.len() > "https://".len() + 3;
    if !local && !segura {
        return Err("url_invalida".into());
    }
    Ok(limpia)
}

fn entrada(servicio: &str, usuario: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(servicio, usuario).map_err(|_| "credencial_no_disponible".to_string())
}

fn guardar_par(servicio: &str, usuario: &str, url: &str, token: &str) -> Result<(), String> {
    let destino = validar_url(url)?;
    let secreto = token.trim();
    if secreto.is_empty() || secreto.len() > 500 {
        return Err("token_invalido".into());
    }
    let cuerpo = serde_json::json!({ "url": destino, "token": secreto }).to_string();
    entrada(servicio, usuario)?
        .set_password(&cuerpo)
        .map_err(|_| "credencial_no_disponible".to_string())
}

fn leer_par(servicio: &str, usuario: &str) -> Result<Option<(String, String)>, String> {
    match entrada(servicio, usuario)?.get_password() {
        Ok(guardado) => Ok(Some(parsear_par(&guardado)?)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("credencial_no_disponible".into()),
    }
}

fn parsear_par(guardado: &str) -> Result<(String, String), String> {
    let valor: serde_json::Value = serde_json::from_str(guardado).map_err(|_| "credencial_invalida".to_string())?;
    let url = valor.get("url").and_then(|v| v.as_str()).unwrap_or("");
    let token = valor.get("token").and_then(|v| v.as_str()).unwrap_or("");
    if token.is_empty() {
        return Err("credencial_invalida".into());
    }
    Ok((validar_url(url)?, token.to_string()))
}

fn ruta_archivo(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|_| "sin_directorio".to_string())?;
    Ok(dir.join(ARCHIVO))
}

fn aviso_archivo_temporal(ruta: &Path) -> String {
    format!(
        "credencial_archivo_temporal: La credencial ya está en el Administrador de credenciales de Windows, pero no se pudo eliminar el archivo temporal {}. Cierre cualquier programa que lo tenga abierto y bórrelo desde el Explorador de archivos sin abrirlo ni copiarlo. No lo envíe ni lo guarde en Git. El modo administrador puede retirarlo sin mostrar su contenido.",
        ruta.display()
    )
}

fn adoptar_archivo(
    ruta: &Path,
    servicio: &str,
    usuario: &str,
    mut borrar: impl FnMut(&Path) -> std::io::Result<()>,
) -> Result<Option<(String, String)>, String> {
    if !ruta.exists() {
        return Ok(None);
    }
    let texto = fs::read_to_string(ruta).map_err(|_| "credencial_invalida".to_string())?;
    let (url, token) = parsear_par(&texto)?;
    guardar_par(servicio, usuario, &url, &token)?;
    if borrar(ruta).is_err() {
        return Err(aviso_archivo_temporal(ruta));
    }
    Ok(Some((url, token)))
}

fn leer_archivo(app: &tauri::AppHandle) -> Result<Option<(String, String)>, String> {
    let ruta = ruta_archivo(app)?;
    adoptar_archivo(&ruta, SERVICIO, USUARIO, |ruta| fs::remove_file(ruta))
}

fn ruta_base(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|_| "sin_directorio".to_string())?;
    Ok(dir.join("alumbrado_publico.db"))
}

struct Transaccion {
    conn: Connection,
    cerrada: bool,
}

impl Drop for Transaccion {
    fn drop(&mut self) {
        if !self.cerrada {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
    }
}

impl Transaccion {
    fn iniciar(ruta: &Path) -> Result<Self, String> {
        if !ruta.is_file() {
            return Err("sin_sqlite".into());
        }
        let conn = Connection::open_with_flags(ruta, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|_| "sin_sqlite".to_string())?;
        conn.busy_timeout(Duration::from_secs(8))
            .map_err(|_| "sin_sqlite".to_string())?;
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|_| "transaccion_fallida".to_string())?;
        Ok(Self { conn, cerrada: false })
    }

    fn confirmar(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch("COMMIT")
            .map_err(|_| "transaccion_fallida".to_string())?;
        self.cerrada = true;
        Ok(())
    }

    fn revertir(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch("ROLLBACK")
            .map_err(|_| "transaccion_fallida".to_string())?;
        self.cerrada = true;
        Ok(())
    }
}

enum SqlValor {
    Nulo,
    Entero(i64),
    Real(f64),
    Texto(String),
}

impl ToSql for SqlValor {
    fn to_sql(&self) -> rusqlite::Result<rusqlite::types::ToSqlOutput<'_>> {
        match self {
            SqlValor::Nulo => Ok(rusqlite::types::ToSqlOutput::Owned(rusqlite::types::Value::Null)),
            SqlValor::Entero(valor) => Ok(rusqlite::types::ToSqlOutput::Owned(
                rusqlite::types::Value::Integer(*valor),
            )),
            SqlValor::Real(valor) => Ok(rusqlite::types::ToSqlOutput::Owned(
                rusqlite::types::Value::Real(*valor),
            )),
            SqlValor::Texto(valor) => Ok(rusqlite::types::ToSqlOutput::Owned(
                rusqlite::types::Value::Text(valor.clone()),
            )),
        }
    }
}

fn valor_sql(valor: &Value) -> SqlValor {
    match valor {
        Value::Null => SqlValor::Nulo,
        Value::Bool(activo) => SqlValor::Entero(if *activo { 1 } else { 0 }),
        Value::Number(numero) => {
            if let Some(entero) = numero.as_i64() {
                SqlValor::Entero(entero)
            } else if let Some(positivo) = numero.as_u64() {
                SqlValor::Entero(positivo as i64)
            } else {
                SqlValor::Real(numero.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(texto) => SqlValor::Texto(texto.clone()),
        otro => SqlValor::Texto(otro.to_string()),
    }
}

fn valores_sql(valores: &[Value]) -> Vec<SqlValor> {
    valores.iter().map(valor_sql).collect()
}

fn consultar_sql(conn: &Connection, query: &str, valores: &[Value]) -> Result<Vec<Map<String, Value>>, String> {
    let mut stmt = conn.prepare(query).map_err(|_| "transaccion_fallida".to_string())?;
    let nombres: Vec<String> = stmt.column_names().into_iter().map(str::to_string).collect();
    let ligados = valores_sql(valores);
    let mut filas = stmt
        .query(rusqlite::params_from_iter(ligados.iter()))
        .map_err(|_| "transaccion_fallida".to_string())?;
    let mut salida = Vec::new();
    while let Some(fila) = filas.next().map_err(|_| "transaccion_fallida".to_string())? {
        let mut mapa = Map::new();
        for (indice, nombre) in nombres.iter().enumerate() {
            let valor = match fila.get_ref(indice).map_err(|_| "transaccion_fallida".to_string())? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(numero) => Value::from(numero),
                ValueRef::Real(numero) => Value::from(numero),
                ValueRef::Text(texto) => Value::from(String::from_utf8_lossy(texto).into_owned()),
                ValueRef::Blob(_) => Value::Null,
            };
            mapa.insert(nombre.clone(), valor);
        }
        salida.push(mapa);
    }
    Ok(salida)
}

fn ejecutar_sql(conn: &Connection, query: &str, valores: &[Value]) -> Result<(), String> {
    let ligados = valores_sql(valores);
    conn.execute(query, rusqlite::params_from_iter(ligados.iter()))
        .map(|_| ())
        .map_err(|_| "transaccion_fallida".to_string())
}

#[derive(Default)]
pub struct EstadoTx(Mutex<Option<Transaccion>>);

fn con_tx<T>(estado: &EstadoTx, trabajo: impl FnOnce(&Transaccion) -> Result<T, String>) -> Result<T, String> {
    let guard = estado.0.lock().map_err(|_| "transaccion_ocupada".to_string())?;
    let tx = guard.as_ref().ok_or("sin_transaccion")?;
    trabajo(tx)
}

#[tauri::command]
pub fn sync_tx_iniciar(app: tauri::AppHandle, estado: tauri::State<EstadoTx>) -> Result<(), String> {
    let mut guard = estado.0.lock().map_err(|_| "transaccion_ocupada".to_string())?;
    *guard = None;
    let ruta = ruta_base(&app)?;
    *guard = Some(Transaccion::iniciar(&ruta)?);
    Ok(())
}

#[tauri::command]
pub fn sync_tx_ejecutar(
    estado: tauri::State<EstadoTx>,
    query: String,
    values: Option<Vec<Value>>,
) -> Result<(), String> {
    con_tx(&estado, |tx| ejecutar_sql(&tx.conn, &query, values.as_deref().unwrap_or(&[])))
}

#[tauri::command]
pub fn sync_tx_consultar(
    estado: tauri::State<EstadoTx>,
    query: String,
    values: Option<Vec<Value>>,
) -> Result<Vec<Map<String, Value>>, String> {
    con_tx(&estado, |tx| consultar_sql(&tx.conn, &query, values.as_deref().unwrap_or(&[])))
}

#[tauri::command]
pub fn sync_tx_confirmar(estado: tauri::State<EstadoTx>) -> Result<(), String> {
    let mut guard = estado.0.lock().map_err(|_| "transaccion_ocupada".to_string())?;
    let mut tx = guard.take().ok_or("sin_transaccion")?;
    tx.confirmar()
}

#[tauri::command]
pub fn sync_tx_revertir(estado: tauri::State<EstadoTx>) -> Result<(), String> {
    let mut guard = estado.0.lock().map_err(|_| "transaccion_ocupada".to_string())?;
    if let Some(mut tx) = guard.take() {
        tx.revertir()?;
    }
    Ok(())
}

#[tauri::command]
pub fn retirar_credencial_temporal(app: tauri::AppHandle) -> Result<String, String> {
    let ruta = ruta_archivo(&app)?;
    if !ruta.exists() {
        return Ok("No hay archivo temporal de credencial.".into());
    }
    fs::remove_file(&ruta).map_err(|_| aviso_archivo_temporal(&ruta))?;
    Ok("Se retiró el archivo temporal. La credencial permanece en el Administrador de credenciales de Windows.".into())
}

fn leer_entorno() -> Option<(String, String)> {
    let url = std::env::var("ALUMBRADO_PWA_SYNC_URL").ok()?;
    let token = std::env::var("ALUMBRADO_PWA_SYNC_TOKEN").ok()?;
    if url.trim().is_empty() || token.trim().is_empty() {
        return None;
    }
    Some((url, token))
}

fn cargar(app: &tauri::AppHandle) -> Result<(String, String), String> {
    if let Some((url, token)) = leer_archivo(app)? {
        guardar_par(SERVICIO, USUARIO, &url, &token)?;
        return Ok((validar_url(&url)?, token));
    }
    if let Some((url, token)) = leer_par(SERVICIO, USUARIO)? {
        return Ok((url, token));
    }
    if let Some((url, token)) = leer_entorno() {
        guardar_par(SERVICIO, USUARIO, &url, &token)?;
        return Ok((validar_url(&url)?, token));
    }
    Err("sin_configuracion".into())
}

#[tauri::command]
pub async fn enviar_sync_pwa(app: tauri::AppHandle, cuerpo: serde_json::Value) -> Result<serde_json::Value, String> {
    let (url, token) = cargar(&app)?;
    let destino = format!("{url}/api/sync/reportes");
    let cliente = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "sin_conexion".to_string())?;
    let respuesta = cliente
        .post(&destino)
        .header("Authorization", format!("Bearer {token}"))
        .json(&cuerpo)
        .send()
        .await
        .map_err(|_| "sin_conexion".to_string())?;
    let status = respuesta.status();
    if status.as_u16() == 401 {
        return Err("no_autorizado".into());
    }
    let texto = respuesta.text().await.map_err(|_| "sin_conexion".to_string())?;
    if !status.is_success() {
        return Err(format!("http_{}", status.as_u16()));
    }
    serde_json::from_str(&texto).map_err(|_| "respuesta_invalida".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn la_url_de_produccion_exige_https_y_el_local_queda_acotado() {
        assert!(validar_url("https://consulta.ejemplo.workers.dev").is_ok());
        assert!(validar_url("http://127.0.0.1:8787").is_ok());
        assert!(validar_url("http://localhost:8787/").is_ok());
        assert!(validar_url("http://10.0.0.8:8787").is_err());
        assert!(validar_url("https://usuario:secreto@consulta.ejemplo.workers.dev").is_err());
        assert!(validar_url("http://ejemplo.com").is_err());
    }

    #[test]
    fn el_token_de_prueba_entra_y_sale_del_administrador_de_credenciales() {
        let servicio = "com.v1.app-bitacora.prueba";
        let usuario = "pwa-sync-prueba";
        let _ = entrada(servicio, usuario).and_then(|e| e.delete_credential().map_err(|_| "borrar".into()));
        guardar_par(servicio, usuario, "https://consulta.ejemplo.workers.dev", "prueba-no-es-un-secreto-real").unwrap();
        let (url, token) = leer_par(servicio, usuario).unwrap().unwrap();
        assert_eq!(url, "https://consulta.ejemplo.workers.dev");
        assert_eq!(token, "prueba-no-es-un-secreto-real");
        entrada(servicio, usuario).unwrap().delete_credential().unwrap();
        assert!(leer_par(servicio, usuario).unwrap().is_none());
    }

    fn ruta_de_prueba(nombre: &str) -> PathBuf {
        let ruta = std::env::temp_dir().join(nombre);
        assert!(ruta.starts_with(std::env::temp_dir()));
        let archivo = ruta.file_name().and_then(|n| n.to_str()).unwrap_or("");
        assert!(archivo.starts_with("sync-pwa-prueba-"));
        assert!(!archivo.eq_ignore_ascii_case("alumbrado_publico.db"));
        assert!(!ruta.to_string_lossy().to_ascii_lowercase().contains("com.v1.app-bitacora"));
        ruta
    }

    #[test]
    fn sincronizacion_pwa_no_crea_la_base_si_no_existe() {
        let ruta = ruta_de_prueba(&format!("sync-pwa-prueba-ausente-{}.sqlite", std::process::id()));
        let _ = fs::remove_file(&ruta);
        assert!(Transaccion::iniciar(&ruta).is_err());
        assert!(!ruta.exists());
    }

    #[test]
    fn sincronizacion_pwa_la_transaccion_revierte_si_falla() {
        let ruta = ruta_de_prueba(&format!("sync-pwa-prueba-atomico-{}.sqlite", std::process::id()));
        let _ = fs::remove_file(&ruta);
        {
            let conn = Connection::open(&ruta).unwrap();
            conn.execute_batch("CREATE TABLE reportes (id TEXT PRIMARY KEY, folio TEXT);")
                .unwrap();
        }
        let mut tx = Transaccion::iniciar(&ruta).unwrap();
        ejecutar_sql(
            &tx.conn,
            "INSERT INTO reportes (id, folio) VALUES ($1, $2)",
            &[Value::from("1"), Value::from("F")],
        )
        .unwrap();
        assert!(ejecutar_sql(
            &tx.conn,
            "INSERT INTO ausente (id) VALUES ($1)",
            &[Value::from("1")],
        )
        .is_err());
        tx.revertir().unwrap();
        drop(tx);
        let conn = Connection::open(&ruta).unwrap();
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM reportes", [], |fila| fila.get(0))
            .unwrap();
        assert_eq!(total, 0);
        drop(conn);
        fs::remove_file(&ruta).unwrap();
    }

    #[test]
    fn sincronizacion_pwa_si_no_se_borra_el_archivo_se_avisa_sin_revelar_el_token() {
        let token = "prueba-archivo-temporal-no-real";
        let dir = ruta_de_prueba(&format!("sync-pwa-prueba-cred-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let ruta = dir.join("pwa-sync.credencial.json");
        fs::write(
            &ruta,
            format!(r#"{{"url":"https://consulta.ejemplo.workers.dev","token":"{token}"}}"#),
        )
        .unwrap();
        let servicio = "com.v1.app-bitacora.prueba.archivo";
        let usuario = "pwa-sync-archivo";
        let _ = entrada(servicio, usuario).and_then(|e| e.delete_credential().map_err(|_| "borrar".into()));
        let error = adoptar_archivo(&ruta, servicio, usuario, |_| {
            Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "ocupado"))
        })
        .unwrap_err();
        assert!(error.contains("credencial_archivo_temporal"));
        assert!(error.contains("pwa-sync.credencial.json"));
        assert!(!error.contains(token));
        assert!(ruta.exists());
        let guardado = leer_par(servicio, usuario).unwrap().unwrap().1;
        assert_eq!(guardado, token);
        entrada(servicio, usuario).unwrap().delete_credential().unwrap();
        fs::remove_file(&ruta).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn sincronizacion_pwa_el_archivo_bloqueado_no_se_borra() {
        use std::fs::OpenOptions;
        use std::os::windows::fs::OpenOptionsExt;
        let token = "prueba-archivo-bloqueado-no-real";
        let dir = ruta_de_prueba(&format!("sync-pwa-prueba-bloqueo-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let ruta = dir.join("pwa-sync.credencial.json");
        fs::write(
            &ruta,
            format!(r#"{{"url":"https://consulta.ejemplo.workers.dev","token":"{token}"}}"#),
        )
        .unwrap();
        let servicio = "com.v1.app-bitacora.prueba.bloqueo";
        let usuario = "pwa-sync-bloqueo";
        let _ = entrada(servicio, usuario).and_then(|e| e.delete_credential().map_err(|_| "borrar".into()));
        let _bloqueo = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&ruta)
            .unwrap();
        let error = adoptar_archivo(&ruta, servicio, usuario, |ruta| fs::remove_file(ruta)).unwrap_err();
        assert!(error.contains("credencial_archivo_temporal"));
        assert!(!error.contains(token));
        assert!(ruta.exists());
        entrada(servicio, usuario).unwrap().delete_credential().unwrap();
        drop(_bloqueo);
        fs::remove_file(&ruta).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }
}
