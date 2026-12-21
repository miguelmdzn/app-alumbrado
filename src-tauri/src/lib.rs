mod combustible;
mod sync_pwa;

use sync_pwa::{
    enviar_sync_pwa, retirar_credencial_temporal, sync_tx_confirmar, sync_tx_consultar,
    sync_tx_ejecutar, sync_tx_iniciar, sync_tx_revertir,
};

use std::fs;
use std::path::PathBuf;
use tauri::Manager;

// Nombres de los meses en español para la estructura de carpetas
const MONTH_NAMES: [&str; 12] = [
    "01-Enero",
    "02-Febrero",
    "03-Marzo",
    "04-Abril",
    "05-Mayo",
    "06-Junio",
    "07-Julio",
    "08-Agosto",
    "09-Septiembre",
    "10-Octubre",
    "11-Noviembre",
    "12-Diciembre",
];

const BASE64_CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

#[derive(serde::Serialize)]
struct ImagenPortapapeles {
    width: u32,
    height: u32,
    rgba_base64: String,
}

/// Baja la foto copiada para no mandar el mapa de bits completo al formulario.
fn reducir_rgba(bytes: &[u8], width: usize, height: usize, max_dim: usize) -> Option<(Vec<u8>, u32, u32)> {
    let needed = width.checked_mul(height)?.checked_mul(4)?;
    if width == 0 || height == 0 || max_dim == 0 || bytes.len() < needed {
        return None;
    }
    let max_side = width.max(height);
    if max_side <= max_dim {
        return Some((bytes[..needed].to_vec(), width as u32, height as u32));
    }
    let nw = ((width as u64 * max_dim as u64) / max_side as u64).max(1) as usize;
    let nh = ((height as u64 * max_dim as u64) / max_side as u64).max(1) as usize;
    let mut out = vec![0u8; nw * nh * 4];
    for y in 0..nh {
        let sy = y * height / nh;
        let row = sy * width;
        for x in 0..nw {
            let sx = x * width / nw;
            let src = (row + sx) * 4;
            let dst = (y * nw + x) * 4;
            out[dst..dst + 4].copy_from_slice(&bytes[src..src + 4]);
        }
    }
    Some((out, nw as u32, nh as u32))
}

fn leer_u32(data: &[u8], offset: usize) -> Option<u32> {
    data.get(offset..offset + 4)
        .and_then(|b| b.try_into().ok())
        .map(u32::from_le_bytes)
}

fn leer_i32(data: &[u8], offset: usize) -> Option<i32> {
    data.get(offset..offset + 4)
        .and_then(|b| b.try_into().ok())
        .map(i32::from_le_bytes)
}

fn leer_u16(data: &[u8], offset: usize) -> Option<u16> {
    data.get(offset..offset + 2)
        .and_then(|b| b.try_into().ok())
        .map(u16::from_le_bytes)
}

/// CF_DIB: mapa de bits que Windows deja al copiar una foto sin guardarla.
fn rgba_desde_dib(data: &[u8]) -> Option<(Vec<u8>, usize, usize)> {
    let header = leer_u32(data, 0)? as usize;
    if header < 40 || data.len() < header {
        return None;
    }
    let width_raw = leer_i32(data, 4)?;
    let height_raw = leer_i32(data, 8)?;
    let planes = leer_u16(data, 12)?;
    let bit_count = leer_u16(data, 14)?;
    let compression = leer_u32(data, 16)?;
    if planes != 1 || width_raw <= 0 || height_raw == 0 {
        return None;
    }
    if compression != 0 && compression != 3 {
        return None;
    }
    if bit_count != 24 && bit_count != 32 {
        return None;
    }
    let top_down = height_raw < 0;
    let height = height_raw.unsigned_abs() as usize;
    let width = width_raw as usize;
    if width > 8000 || height > 8000 {
        return None;
    }
    let mut pixel_offset = header;
    if compression == 3 && header < 52 {
        pixel_offset = header + 12;
    }
    let bpp = (bit_count / 8) as usize;
    let stride = (width * bpp).div_ceil(4) * 4;
    let pixels = data.get(pixel_offset..)?;
    if pixels.len() < stride.checked_mul(height)? {
        return None;
    }
    let mut rgba = vec![0u8; width * height * 4];
    for y in 0..height {
        let src_y = if top_down { y } else { height - 1 - y };
        let row = src_y * stride;
        for x in 0..width {
            let i = row + x * bpp;
            let b = pixels[i];
            let g = pixels[i + 1];
            let r = pixels[i + 2];
            let a = if bpp == 4 {
                let alpha = pixels[i + 3];
                if compression == 0 && alpha == 0 { 255 } else { alpha }
            } else {
                255
            };
            let o = (y * width + x) * 4;
            rgba[o] = r;
            rgba[o + 1] = g;
            rgba[o + 2] = b;
            rgba[o + 3] = a;
        }
    }
    Some((rgba, width, height))
}

fn imagen_desde_dib() -> Option<(Vec<u8>, usize, usize)> {
    let mut data = Vec::new();
    clipboard_win::raw::get_vec(clipboard_win::formats::CF_DIB, &mut data).ok()?;
    rgba_desde_dib(&data)
}

fn empaquetar(rgba: Vec<u8>, width: usize, height: usize) -> Option<ImagenPortapapeles> {
    let (rgba, width, height) = reducir_rgba(&rgba, width, height, 1200)?;
    Some(ImagenPortapapeles {
        width,
        height,
        rgba_base64: base64_encode(&rgba),
    })
}

fn capturar_imagen_portapapeles() -> Result<Option<ImagenPortapapeles>, String> {
    for intento in 0..12 {
        let mut portapapeles = match arboard::Clipboard::new() {
            Ok(clipboard) => clipboard,
            Err(_) if intento + 1 < 12 => {
                std::thread::sleep(std::time::Duration::from_millis(40));
                continue;
            }
            Err(err) => return Err(err.to_string()),
        };
        match portapapeles.get_image() {
            Ok(img) => {
                return Ok(empaquetar(img.bytes.as_ref().to_vec(), img.width, img.height));
            }
            Err(arboard::Error::ContentNotAvailable) => {
                return Ok(imagen_desde_dib().and_then(|(rgba, w, h)| empaquetar(rgba, w, h)));
            }
            Err(_) if intento + 1 < 12 => {
                std::thread::sleep(std::time::Duration::from_millis(40));
            }
            Err(err) => return Err(err.to_string()),
        }
    }
    Ok(imagen_desde_dib().and_then(|(rgba, w, h)| empaquetar(rgba, w, h)))
}

fn base64_encode(data: &[u8]) -> String {
    let mut result = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        result.push(BASE64_CHARS[((triple >> 18) & 0x3F) as usize] as char);
        result.push(BASE64_CHARS[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            result.push(BASE64_CHARS[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            result.push('=');
        }
        if chunk.len() > 2 {
            result.push(BASE64_CHARS[(triple & 0x3F) as usize] as char);
        } else {
            result.push('=');
        }
    }
    result
}

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let clean = input.trim();
    let raw = if let Some(idx) = clean.find(";base64,") {
        &clean[idx + 8..]
    } else {
        clean
    };

    let mut table = [0xFFu8; 256];
    for (i, &c) in BASE64_CHARS.iter().enumerate() {
        table[c as usize] = i as u8;
    }

    let filtered: Vec<u8> = raw.bytes().filter(|&b| !b.is_ascii_whitespace()).collect();
    let mut out = Vec::with_capacity(filtered.len() * 3 / 4);
    let mut i = 0;
    while i < filtered.len() {
        if filtered[i] == b'=' {
            break;
        }
        let c0 = table[filtered[i] as usize];
        let c1 = if i + 1 < filtered.len() {
            table[filtered[i + 1] as usize]
        } else {
            0xFF
        };
        if c0 == 0xFF || c1 == 0xFF {
            return Err("Cadena Base64 inválida".into());
        }
        out.push((c0 << 2) | (c1 >> 4));
        if i + 2 < filtered.len() && filtered[i + 2] != b'=' {
            let c2 = table[filtered[i + 2] as usize];
            if c2 == 0xFF {
                return Err("Cadena Base64 inválida".into());
            }
            out.push(((c1 & 0x0F) << 4) | (c2 >> 2));
            if i + 3 < filtered.len() && filtered[i + 3] != b'=' {
                let c3 = table[filtered[i + 3] as usize];
                if c3 == 0xFF {
                    return Err("Cadena Base64 inválida".into());
                }
                out.push(((c2 & 0x03) << 6) | c3);
            }
        }
        i += 4;
    }
    Ok(out)
}

fn get_evidencias_base_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let evidencias = app_data.join("evidencias");
    if !evidencias.exists() {
        fs::create_dir_all(&evidencias).map_err(|e| e.to_string())?;
    }
    Ok(evidencias)
}

fn sanitize_folio(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        "reporte".into()
    } else {
        clean
    }
}

/// Calcula la jerarquía: (Año, Mes, Semana, Día) a partir de la fecha "YYYY-MM-DD"
fn calculate_hierarchy(date_str: &str) -> (String, String, String, String) {
    let parts: Vec<&str> = date_str.split('-').collect();
    let year = if !parts.is_empty() && !parts[0].is_empty() {
        parts[0]
    } else {
        "2026"
    };
    let month_num: u32 = parts.get(1).and_then(|m| m.parse().ok()).unwrap_or(1);
    let day_num: u32 = parts.get(2).and_then(|d| d.parse().ok()).unwrap_or(1);

    let month_idx = (month_num.saturating_sub(1) as usize).min(11);
    let month_folder = MONTH_NAMES[month_idx].to_string();

    let days_before = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    let y_int = year.parse::<i32>().unwrap_or(2026);
    let is_leap = y_int % 4 == 0 && (y_int % 100 != 0 || y_int % 400 == 0);
    let mut doy = days_before[month_idx] + day_num;
    if is_leap && month_num > 2 {
        doy += 1;
    }
    let week_num = ((doy.saturating_sub(1)) / 7) + 1;
    let week_folder = format!("Semana-{:02}", week_num);
    let day_folder = format!("Dia-{:02}", day_num);

    (year.to_string(), month_folder, week_folder, day_folder)
}

/// Carpeta relativa: Año/Mes/Semana/Día/Folio[/subcarpeta]
/// El día lo define quien llama (primer día en que el reporte recibió una foto).
fn build_relative_dir(date_str: &str, folio: &str, subfolder: Option<&str>) -> String {
    let (year, month, week, day) = calculate_hierarchy(date_str);
    let safe_folio = sanitize_folio(folio);
    let sub = subfolder.unwrap_or("").trim();
    if sub.is_empty() {
        format!("{}/{}/{}/{}/{}", year, month, week, day, safe_folio)
    } else {
        format!(
            "{}/{}/{}/{}/{}/{}",
            year,
            month,
            week,
            day,
            safe_folio,
            sanitize_folio(sub)
        )
    }
}

fn join_relative(base: &PathBuf, relative: &str) -> PathBuf {
    let mut path = base.clone();
    for part in relative.split(['/', '\\']) {
        if part.is_empty() || part == "." || part == ".." {
            continue;
        }
        path.push(part);
    }
    path
}

fn cleanup_empty_dirs(mut dir: PathBuf, stop: &PathBuf) {
    loop {
        if dir.as_path() == stop.as_path() || !dir.starts_with(stop) {
            break;
        }
        if fs::remove_dir(&dir).is_err() {
            break;
        }
        match dir.parent() {
            Some(parent) => dir = parent.to_path_buf(),
            None => break,
        }
    }
}

// ---------------------------------------------------------------------------
// Comandos Tauri invocables desde el Frontend
// ---------------------------------------------------------------------------

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

/// Lee la foto copiada (recorte, chat o navegador) aunque el formulario no la reciba como archivo.
#[tauri::command]
fn leer_imagen_portapapeles() -> Result<Option<ImagenPortapapeles>, String> {
    capturar_imagen_portapapeles()
}

/// Guarda una imagen en Año/Mes/Semana/Día/Folio[/subcarpeta].
/// `date_str` es el día ancla (primera foto del reporte), no necesariamente la fecha capturada.
/// `subfolder` vacío deja el archivo dentro del folio (evidencias).
/// Para atenciones se usa, por ejemplo, "01ATENCION_2026-11-16".
#[tauri::command]
fn save_evidence_image(
    app: tauri::AppHandle,
    base64_data: String,
    date_str: String,
    folio: String,
    photo_index: u8,
    report_id: String,
    subfolder: Option<String>,
) -> Result<String, String> {
    if base64_data.is_empty() {
        return Ok("".into());
    }

    let image_bytes = base64_decode(&base64_data)?;
    let base_dir = get_evidencias_base_dir(&app)?;
    let rel_dir = build_relative_dir(&date_str, &folio, subfolder.as_deref());
    let target_dir = join_relative(&base_dir, &rel_dir);

    if !target_dir.exists() {
        fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
    }

    let safe_folio = sanitize_folio(&folio);
    let short_id = if report_id.len() >= 8 {
        &report_id[..8]
    } else {
        "img"
    };
    let file_name = format!("{}_foto{}_{}.jpg", safe_folio, photo_index, short_id);
    let file_path = target_dir.join(&file_name);
    fs::write(&file_path, image_bytes).map_err(|e| e.to_string())?;

    Ok(format!("{}/{}", rel_dir, file_name))
}

/// Devuelve la carpeta relativa (sin nombre de archivo) para un folio y subcarpeta.
#[tauri::command]
fn evidence_relative_dir(
    date_str: String,
    folio: String,
    subfolder: Option<String>,
) -> String {
    build_relative_dir(&date_str, &folio, subfolder.as_deref())
}

/// Mueve una imagen ya guardada a otra carpeta relativa, conservando el nombre del archivo.
#[tauri::command]
fn move_evidence_file(
    app: tauri::AppHandle,
    relative_path: String,
    new_relative_dir: String,
) -> Result<String, String> {
    if relative_path.is_empty() || relative_path.starts_with("data:") {
        return Ok(relative_path);
    }
    if relative_path.contains("..") || new_relative_dir.contains("..") {
        return Err("Ruta de evidencia no permitida".into());
    }

    let base_dir = get_evidencias_base_dir(&app)?;
    let src = join_relative(&base_dir, &relative_path);
    if !src.exists() {
        return Err(format!(
            "El archivo de evidencia no existe: {}",
            src.display()
        ));
    }

    let file_name = src
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .ok_or_else(|| "Nombre de archivo inválido".to_string())?;

    let dest_dir = join_relative(&base_dir, &new_relative_dir);
    fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let dest = dest_dir.join(&file_name);

    if src != dest {
        if dest.exists() {
            let _ = fs::remove_file(&dest);
        }
        if fs::rename(&src, &dest).is_err() {
            fs::copy(&src, &dest).map_err(|e| e.to_string())?;
            let _ = fs::remove_file(&src);
        }
        if let Some(parent) = src.parent() {
            cleanup_empty_dirs(parent.to_path_buf(), &base_dir);
        }
    }

    let dir = new_relative_dir.trim_matches('/');
    Ok(format!("{}/{}", dir, file_name))
}

/// Lee una imagen desde su referencia relativa y la devuelve como Data URL base64
#[tauri::command]
fn read_evidence_image(app: tauri::AppHandle, relative_path: String) -> Result<String, String> {
    if relative_path.is_empty() {
        return Ok("".into());
    }

    // Si ya viene como base64 data url, devolverla tal cual
    if relative_path.starts_with("data:") {
        return Ok(relative_path);
    }

    let base_dir = get_evidencias_base_dir(&app)?;
    let clean_rel = relative_path.replace('/', std::path::MAIN_SEPARATOR_STR);
    let file_path = base_dir.join(clean_rel);

    if !file_path.exists() {
        return Err(format!(
            "El archivo de evidencia no existe: {}",
            file_path.display()
        ));
    }

    let bytes = fs::read(&file_path).map_err(|e| e.to_string())?;
    let encoded = base64_encode(&bytes);
    Ok(format!("data:image/jpeg;base64,{}", encoded))
}

/// Obtiene la ruta absoluta de la carpeta de evidencias
#[tauri::command]
fn get_evidence_folder_path(app: tauri::AppHandle) -> Result<String, String> {
    let base_dir = get_evidencias_base_dir(&app)?;
    Ok(base_dir.to_string_lossy().to_string())
}

/// Abre la carpeta de evidencias en el explorador de archivos del sistema operativo
#[tauri::command]
fn open_evidence_folder(app: tauri::AppHandle, subfolder: Option<String>) -> Result<(), String> {
    let base_dir = get_evidencias_base_dir(&app)?;
    let target_dir = if let Some(sub) = subfolder {
        let clean = sub.replace('/', std::path::MAIN_SEPARATOR_STR);
        base_dir.join(clean)
    } else {
        base_dir
    };

    if !target_dir.exists() {
        fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&target_dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&target_dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&target_dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// Elimina un archivo de imagen si existe
#[tauri::command]
fn delete_evidence_image(app: tauri::AppHandle, relative_path: String) -> Result<(), String> {
    if relative_path.is_empty() || relative_path.starts_with("data:") {
        return Ok(());
    }

    let base_dir = get_evidencias_base_dir(&app)?;
    let clean_rel = relative_path.replace('/', std::path::MAIN_SEPARATOR_STR);
    let file_path = base_dir.join(clean_rel);

    if file_path.exists() {
        let _ = fs::remove_file(file_path);
    }

    Ok(())
}

/// Abre una URL en el navegador predeterminado del sistema operativo
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ============================================================================
// INTEGRACIÓN GOOGLE APPS SCRIPT (COMANDOS SEGUROS DESDE EL BACKEND RUST)
// ============================================================================

fn get_gas_credentials_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if !app_data.exists() {
        fs::create_dir_all(&app_data).map_err(|e| e.to_string())?;
    }
    Ok(app_data.join("gas_credentials.dat"))
}

const CIPHER_KEY: &[u8] = b"AlumbradoPublico_GAS_Credential_Key_2026_Xk9";

fn obfuscate(data: &[u8]) -> Vec<u8> {
    data.iter()
        .enumerate()
        .map(|(i, b)| b ^ CIPHER_KEY[i % CIPHER_KEY.len()])
        .collect()
}

fn internal_save_credentials(app: &tauri::AppHandle, url: &str, token: &str) -> Result<(), String> {
    let file = get_gas_credentials_file(app)?;
    let payload = serde_json::json!({
        "url": url,
        "token": token
    });
    let raw = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let enc = obfuscate(&raw);
    fs::write(&file, enc).map_err(|e| format!("Error guardando credenciales seguras: {}", e))?;
    Ok(())
}

fn internal_load_credentials(app: &tauri::AppHandle) -> Result<(String, String), String> {
    let file = get_gas_credentials_file(app)?;
    if !file.exists() {
        return Err("La URL de Google Apps Script no está configurada.".to_string());
    }
    let enc = fs::read(&file).map_err(|e| format!("Error leyendo credenciales: {}", e))?;
    let raw = obfuscate(&enc);
    let val: serde_json::Value = serde_json::from_slice(&raw)
        .map_err(|e| format!("Error deserializando credenciales: {}", e))?;

    let url = val.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let token = val.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();

    if url.is_empty() || token.is_empty() {
        return Err("Las credenciales de Google Apps Script están incompletas.".to_string());
    }

    Ok((url, token))
}

const SHEETS_OAUTH_SERVICIO: &str = "com.v1.app-bitacora";
const SHEETS_OAUTH_USUARIO: &str = "google-sheets-oauth";
const SHEETS_OAUTH_ARCHIVO: &str = "google-sheets-oauth.secreto";
const SHEETS_OAUTH_AUSENTE: &str = "No está configurado el secreto OAuth de Google Sheets. Colóquelo en el Administrador de credenciales de Windows, fuera del código.";

fn secreto_oauth_valido(texto: &str) -> Result<String, String> {
    let secreto = texto.trim();
    if secreto.is_empty()
        || secreto.len() > 200
        || secreto.chars().any(|c| c.is_whitespace())
    {
        return Err(SHEETS_OAUTH_AUSENTE.to_string());
    }
    Ok(secreto.to_string())
}

fn guardar_secreto_oauth(secreto: &str) -> Result<(), String> {
    let secreto = secreto_oauth_valido(secreto)?;
    keyring::Entry::new(SHEETS_OAUTH_SERVICIO, SHEETS_OAUTH_USUARIO)
        .and_then(|entrada| entrada.set_password(&secreto))
        .map_err(|_| SHEETS_OAUTH_AUSENTE.to_string())
}

fn leer_secreto_oauth_guardado() -> Result<String, String> {
    let guardado = keyring::Entry::new(SHEETS_OAUTH_SERVICIO, SHEETS_OAUTH_USUARIO)
        .and_then(|entrada| entrada.get_password())
        .map_err(|_| SHEETS_OAUTH_AUSENTE.to_string())?;
    secreto_oauth_valido(&guardado)
}

/// Lee el secreto OAuth de Sheets desde Windows. No lo registra ni lo incluye en el error.
#[tauri::command]
fn leer_secreto_google_sheets(app: tauri::AppHandle) -> Result<String, String> {
    if let Ok(secreto) = leer_secreto_oauth_guardado() {
        return Ok(secreto);
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| SHEETS_OAUTH_AUSENTE.to_string())?;
    let ruta = dir.join(SHEETS_OAUTH_ARCHIVO);
    if !ruta.is_file() {
        return Err(SHEETS_OAUTH_AUSENTE.to_string());
    }
    let texto = fs::read_to_string(&ruta).map_err(|_| SHEETS_OAUTH_AUSENTE.to_string())?;
    let secreto = secreto_oauth_valido(&texto)?;
    guardar_secreto_oauth(&secreto)?;
    let _ = fs::remove_file(&ruta);
    Ok(secreto)
}

/// Guarda de forma segura la URL y el Token en el almacenamiento protegido de la app
#[tauri::command]
fn save_gas_config(
    app: tauri::AppHandle,
    endpoint_url: String,
    secret_token: String,
) -> Result<(), String> {
    let url_trimmed = endpoint_url.trim();
    let token_trimmed = secret_token.trim();

    if url_trimmed.is_empty() {
        return Err("La URL del Web App no puede estar vacía.".into());
    }

    let url_lower = url_trimmed.to_lowercase();
    if !url_lower.starts_with("https://script.google.com/") {
        return Err("La URL debe ser de Google Apps Script (iniciar con https://script.google.com/).".into());
    }

    // Normalizar el prefijo a minúsculas conservando el ID exacto del script
    let prefix_len = "https://script.google.com/".len();
    let normalized_url = format!("https://script.google.com/{}", &url_trimmed[prefix_len..]);

    if token_trimmed.is_empty() {
        return Err("El Token Secreto no puede estar vacío.".into());
    }

    internal_save_credentials(&app, &normalized_url, token_trimmed)?;
    Ok(())
}

/// Devuelve el estado de la configuración (NUNCA expone el token a JavaScript)
#[tauri::command]
fn get_gas_config_status(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    match internal_load_credentials(&app) {
        Ok((url, _token)) => {
            let display_url = if url.len() > 40 {
                format!("{}...{}", &url[..32], &url[url.len() - 10..])
            } else {
                url
            };
            Ok(serde_json::json!({
                "is_configured": true,
                "endpoint_url": display_url,
                "has_token": true
            }))
        }
        Err(_) => {
            Ok(serde_json::json!({
                "is_configured": false,
                "endpoint_url": "",
                "has_token": false
            }))
        }
    }
}

/// Prueba la conexión enviando una acción ping con el token secreto inyectado desde Rust
#[tauri::command]
async fn test_gas_connection(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let (url, token) = internal_load_credentials(&app)?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(35))
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {}", e))?;

    let payload = serde_json::json!({
        "token": token,
        "action": "ping",
        "table": "test"
    });

    let res = client
        .post(&url)
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "Tiempo de espera agotado al conectar con Google Apps Script (timeout 35s).".to_string()
            } else if e.is_connect() {
                "Sin conexión a internet o el servidor de Google no responde.".to_string()
            } else {
                format!("Error HTTP: {}", e)
            }
        })?;

    let status = res.status();
    let text = res.text().await.map_err(|e| format!("Error leyendo respuesta: {}", e))?;

    let json: serde_json::Value = serde_json::from_str(&text).map_err(|_| {
        format!(
            "Google respondió con contenido no JSON (HTTP {}): {}",
            status,
            if text.len() > 140 { &text[..140] } else { &text }
        )
    })?;

    if json.get("success").and_then(|v| v.as_bool()) == Some(true) {
        Ok(json)
    } else {
        let err_msg = json.get("error").and_then(|e| e.as_str()).unwrap_or("Error en Apps Script");
        Err(format!("Google Apps Script rechazó la prueba: {}", err_msg))
    }
}

/// Envía un registro a Google Apps Script inyectando el token secreto desde Rust
#[tauri::command]
async fn send_gas_record(
    app: tauri::AppHandle,
    table: String,
    action: String,
    record: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let (url, token) = internal_load_credentials(&app)?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|e| format!("Error cliente HTTP: {}", e))?;

    let payload = serde_json::json!({
        "token": token,
        "table": table,
        "action": action,
        "record": record
    });

    let res = client
        .post(&url)
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            if e.is_connect() {
                "Sin conexión a internet.".to_string()
            } else if e.is_timeout() {
                "Tiempo de espera agotado al enviar a Google Sheets.".to_string()
            } else {
                format!("Error de conexión: {}", e)
            }
        })?;

    let status = res.status();
    let text = res.text().await.map_err(|e| format!("Error leyendo respuesta: {}", e))?;

    let json: serde_json::Value = serde_json::from_str(&text).map_err(|_| {
        format!(
            "Google respondió con formato no válido (HTTP {}): {}",
            status,
            if text.len() > 140 { &text[..140] } else { &text }
        )
    })?;

    if json.get("success").and_then(|v| v.as_bool()) == Some(true) {
        Ok(json)
    } else {
        let err_msg = json.get("error").and_then(|e| e.as_str()).unwrap_or("Error en Apps Script");
        Err(err_msg.to_string())
    }
}

fn recorte_seguro(texto: &str, inicio: usize, largo: usize) -> String {
    let fin = (inicio + largo).min(texto.len());
    let mut end = fin;
    while end > inicio && !texto.is_char_boundary(end) {
        end -= 1;
    }
    let mut start = inicio.min(texto.len());
    while start > 0 && !texto.is_char_boundary(start) {
        start -= 1;
    }
    texto[start..end].to_string()
}

fn pista_coordenadas(texto: &str) -> String {
    let recorte: String = texto.chars().take(150_000).collect();
    if let Some(i) = recorte.find("!3d") {
        return recorte_seguro(&recorte, i, 90);
    }
    if let Some(i) = recorte.find("@") {
        let trozo = recorte_seguro(&recorte, i, 48);
        let resto = trozo.trim_start_matches('@');
        let parece = resto
            .chars()
            .next()
            .map(|c| c.is_ascii_digit() || c == '-')
            .unwrap_or(false);
        if parece {
            return trozo;
        }
    }
    String::new()
}

#[tauri::command]
async fn resolver_enlace_maps(url: String) -> Result<serde_json::Value, String> {
    let limpio = url.trim();
    if !(limpio.starts_with("https://") || limpio.starts_with("http://")) {
        return Err("El enlace no es válido.".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::limited(12))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| format!("No se pudo abrir el enlace: {e}"))?;
    let respuesta = client
        .get(limpio)
        .send()
        .await
        .map_err(|e| format!("No se pudo abrir el enlace de Maps: {e}"))?;
    let final_url = respuesta.url().to_string();
    let cuerpo = respuesta.text().await.unwrap_or_default();
    Ok(serde_json::json!({
        "url": final_url,
        "pista": pista_coordenadas(&cuerpo),
    }))
}

#[tauri::command]
async fn consultar_lugar_maps(
    consulta: String,
    lat: Option<f64>,
    lon: Option<f64>,
) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("AlumbradoPublicoValle/1.0 (registro municipal)")
        .build()
        .map_err(|e| format!("No se pudo consultar el mapa: {e}"))?;

    let respuesta = if consulta.trim().is_empty() {
        let lat = lat.ok_or_else(|| "Faltan coordenadas para consultar el mapa.".to_string())?;
        let lon = lon.ok_or_else(|| "Faltan coordenadas para consultar el mapa.".to_string())?;
        client
            .get("https://nominatim.openstreetmap.org/reverse")
            .query(&[
                ("format", "jsonv2".to_string()),
                ("addressdetails", "1".to_string()),
                ("zoom", "18".to_string()),
                ("lat", lat.to_string()),
                ("lon", lon.to_string()),
            ])
            .send()
            .await
    } else {
        client
            .get("https://nominatim.openstreetmap.org/search")
            .query(&[
                ("format", "jsonv2".to_string()),
                ("limit", "1".to_string()),
                ("countrycodes", "mx".to_string()),
                ("q", consulta.trim().to_string()),
            ])
            .send()
            .await
    }
    .map_err(|e| format!("No se pudo consultar el mapa: {e}"))?;

    if !respuesta.status().is_success() {
        return Err("El mapa no respondió a la consulta.".to_string());
    }
    let texto = respuesta
        .text()
        .await
        .map_err(|e| format!("No se pudo leer la respuesta del mapa: {e}"))?;
    serde_json::from_str(&texto).map_err(|_| "El mapa no devolvió una ubicación.".to_string())
}

fn navegador_para_pdf() -> Result<PathBuf, String> {
    let candidatos = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ];
    candidatos
        .iter()
        .map(PathBuf::from)
        .find(|ruta| ruta.exists())
        .ok_or_else(|| "No se encontró Edge para crear el PDF.".to_string())
}

#[tauri::command]
fn imprimir_pdf_limpio(html: String) -> Result<(), String> {
    let id = uuid::Uuid::new_v4();
    let dir = std::env::temp_dir();
    let html_path = dir.join(format!("alumbrado-{id}.html"));
    let pdf_path = dir.join(format!("alumbrado-{id}.pdf"));
    fs::write(&html_path, html.as_bytes()).map_err(|e| e.to_string())?;

    let navegador = match navegador_para_pdf() {
        Ok(ruta) => ruta,
        Err(err) => {
            let _ = fs::remove_file(&html_path);
            return Err(err);
        }
    };
    let archivo = html_path.display().to_string().replace('\\', "/");
    let url = format!("file:///{archivo}");
    let pdf = pdf_path.display().to_string();

    let mut comando = std::process::Command::new(&navegador);
    comando.args([
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-pdf-header-footer",
        "--virtual-time-budget=8000",
        &format!("--print-to-pdf={pdf}"),
        &url,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        comando.creation_flags(0x08000000);
    }
    let salida = comando
        .output()
        .map_err(|e| format!("No se pudo crear el PDF: {e}"))?;
    let _ = fs::remove_file(&html_path);
    if !pdf_path.exists() {
        let detalle = String::from_utf8_lossy(&salida.stderr);
        let corto: String = detalle.chars().take(160).collect();
        return Err(format!("No se pudo crear el PDF. {corto}"));
    }

    std::process::Command::new("explorer")
        .arg(&pdf_path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(sync_pwa::EstadoTx::default())
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            save_evidence_image,
            evidence_relative_dir,
            move_evidence_file,
            read_evidence_image,
            get_evidence_folder_path,
            open_evidence_folder,
            delete_evidence_image,
            open_external_url,
            save_gas_config,
            get_gas_config_status,
            test_gas_connection,
            send_gas_record,
            leer_secreto_google_sheets,
            enviar_sync_pwa,
            retirar_credencial_temporal,
            sync_tx_iniciar,
            sync_tx_ejecutar,
            sync_tx_consultar,
            sync_tx_confirmar,
            sync_tx_revertir,
            combustible::combustible_listar_periodos,
            combustible::combustible_detalle,
            combustible::combustible_abrir_periodo,
            combustible::combustible_transferir,
            combustible::combustible_cerrar_periodo,
            combustible::combustible_editar_movimiento,
            combustible::combustible_eliminar_movimiento,
            combustible::combustible_eliminar_periodo,
            imprimir_pdf_limpio,
            resolver_enlace_maps,
            consultar_lugar_maps,
            leer_imagen_portapapeles
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dib_de_24_bits_se_lee_como_rojo() {
        let mut data = vec![0u8; 44];
        data[0..4].copy_from_slice(&40u32.to_le_bytes());
        data[4..8].copy_from_slice(&1i32.to_le_bytes());
        data[8..12].copy_from_slice(&1i32.to_le_bytes());
        data[12..14].copy_from_slice(&1u16.to_le_bytes());
        data[14..16].copy_from_slice(&24u16.to_le_bytes());
        data[40] = 0;
        data[41] = 0;
        data[42] = 255;
        let (rgba, width, height) = rgba_desde_dib(&data).unwrap();
        assert_eq!((width, height), (1, 1));
        assert_eq!(rgba, vec![255, 0, 0, 255]);
    }

    #[test]
    fn reducir_rgba_acota_el_lado_largo() {
        let bytes = vec![
            1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
        ];
        let (out, width, height) = reducir_rgba(&bytes, 4, 1, 2).unwrap();
        assert_eq!((width, height), (2, 1));
        assert_eq!(out.len(), 8);
        assert_eq!(&out[..4], &[1, 2, 3, 4]);
    }

    #[test]
    fn evidence_dir_groups_folio_and_attention() {
        let evidence = build_relative_dir("2026-11-16", "AP-2026-001", None);
        assert_eq!(
            evidence,
            "2026/11-Noviembre/Semana-46/Dia-16/AP-2026-001"
        );

        let attention = build_relative_dir(
            "2026-11-16",
            "AP-2026-001",
            Some("02ATENCION_2026-11-20"),
        );
        assert_eq!(
            attention,
            "2026/11-Noviembre/Semana-46/Dia-16/AP-2026-001/02ATENCION_2026-11-20"
        );
    }

    fn huella_secreta(texto: &str) -> u64 {
        texto
            .bytes()
            .fold(0u64, |acc, byte| acc.wrapping_mul(16777619).wrapping_add(byte as u64))
    }

    #[test]
    fn el_secreto_oauth_vacio_no_se_acepta() {
        assert!(secreto_oauth_valido("").is_err());
        assert!(secreto_oauth_valido("   ").is_err());
        assert!(secreto_oauth_valido("con espacio").is_err());
        assert_eq!(secreto_oauth_valido("valor-de-prueba").unwrap(), "valor-de-prueba");
    }

    #[test]
    fn el_secreto_oauth_de_prueba_entra_y_sale_del_administrador() {
        let servicio = "com.v1.app-bitacora.prueba.sheets";
        let usuario = "google-sheets-oauth-prueba";
        let falso = "prueba-oauth-no-real";
        let _ = keyring::Entry::new(servicio, usuario).and_then(|e| e.delete_credential());
        keyring::Entry::new(servicio, usuario)
            .unwrap()
            .set_password(falso)
            .unwrap();
        let leido = keyring::Entry::new(servicio, usuario)
            .unwrap()
            .get_password()
            .unwrap();
        assert_eq!(huella_secreta(&leido), huella_secreta(falso));
        assert_eq!(leido.len(), falso.len());
        keyring::Entry::new(servicio, usuario)
            .unwrap()
            .delete_credential()
            .unwrap();
    }

    #[test]
    fn test_obfuscation_roundtrip() {
        let original = b"{\"url\":\"https://script.google.com/macros/s/test/exec\",\"token\":\"secret123\"}";
        let enc = obfuscate(original);
        assert_ne!(enc, original);
        let dec = obfuscate(&enc);
        assert_eq!(dec, original);
    }
}
