/**
 * Cola de proyección hacia la PWA. No comparte filas con sync_queue (Google Sheets).
 * La marca no sustituye fecha ni created_at: solo viaja como updated_at del contrato,
 * porque D1 compara ese texto y CURRENT_TIMESTAMP no distingue dos cambios del mismo segundo.
 */

import { getSQLite, isSQLiteReady } from './core.js';

export const LOTE_MAXIMO = 200;
export const ANCHO_SECUENCIA = 12;
export const TOPE_SECUENCIA = 10 ** ANCHO_SECUENCIA;

export const SENTENCIAS_COLA = [
  `CREATE TABLE IF NOT EXISTS sync_pwa_seq (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      valor INTEGER NOT NULL,
      reloj TEXT NOT NULL DEFAULT '1970-01-01 00:00:00'
    )`,
  `INSERT OR IGNORE INTO sync_pwa_seq (id, valor, reloj) VALUES (1, 0, '1970-01-01 00:00:00')`,
  `CREATE TABLE IF NOT EXISTS sync_pwa (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      secuencia INTEGER NOT NULL UNIQUE,
      reporte_id TEXT NOT NULL,
      op TEXT NOT NULL CHECK (op IN ('upsert', 'baja')),
      motivo TEXT,
      payload_json TEXT NOT NULL,
      marca TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'pendiente',
      intentos INTEGER NOT NULL DEFAULT 0,
      ultimo_error TEXT,
      proximo_en TEXT,
      creado_en TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_pwa_estado ON sync_pwa (estado, secuencia)`,
];

const CAMPOS_TEXTO = [
  'fecha',
  'atendio',
  'usuario',
  'direccion',
  'colonia_comunidad',
  'telefono',
  'tipo_lampara',
  'tipo_falla',
  'observaciones',
  'referencias',
  'entre_calles',
  'tipo_localidad',
];

let turno = Promise.resolve();
let vigilando = false;

function enSerie(trabajo) {
  const corre = turno.then(trabajo, trabajo);
  turno = corre.then(
    () => undefined,
    () => undefined,
  );
  return corre;
}

export function marcaDe(reloj, secuencia) {
  const base = String(reloj ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(base)) {
    throw new Error('reloj_invalido');
  }
  if (!Number.isSafeInteger(secuencia) || secuencia < 1 || secuencia >= TOPE_SECUENCIA) {
    throw new Error('secuencia_invalida');
  }
  return `${base}.${String(secuencia).padStart(ANCHO_SECUENCIA, '0')}`;
}

export function esCerrado(estatus) {
  const valor = String(estatus ?? '').trim().toLowerCase();
  return valor === 'atendido' || valor === 'atendida';
}

export function construirOperacion(fila, motivoForzado, marca) {
  const id = String(fila?.id ?? '').trim();
  if (motivoForzado === 'eliminado' || esCerrado(fila?.estatus)) {
    const folio = texto(fila?.folio);
    return {
      op: 'baja',
      id,
      folio: folio && folio.trim() ? folio : null,
      motivo: motivoForzado === 'eliminado' ? 'eliminado' : 'atendido',
      updated_at: marca,
    };
  }
  const reporte = {
    id,
    folio: texto(fila?.folio) ?? '',
    created_at: texto(fila?.created_at) ?? '',
    updated_at: marca,
    estatus: String(fila?.estatus ?? '').trim() || 'En espera',
    numero_lamparas: entero(fila?.numero_lamparas),
  };
  for (const campo of CAMPOS_TEXTO) reporte[campo] = texto(fila?.[campo]);
  return { op: 'upsert', reporte };
}

export function revisarOperacion(operacion) {
  if (!operacion?.id && operacion?.op !== 'upsert') return 'id_vacio';
  const id = operacion.op === 'upsert' ? operacion.reporte?.id : operacion.id;
  if (!id) return 'id_vacio';
  const marca = operacion.op === 'upsert' ? operacion.reporte?.updated_at : operacion.updated_at;
  if (!marca || String(marca).length > 40) return 'marca_invalida';
  if (operacion.op === 'baja') {
    if (operacion.motivo !== 'atendido' && operacion.motivo !== 'eliminado') return 'motivo_invalido';
    return '';
  }
  const reporte = operacion.reporte ?? {};
  if (!String(reporte.folio ?? '').trim()) return 'folio_vacio';
  if (String(reporte.folio).length > 120) return 'folio_largo';
  if (String(reporte.estatus ?? '').length > 200) return 'estatus_largo';
  if (String(reporte.created_at ?? '').length > 40) return 'created_at_largo';
  if (reporte.numero_lamparas !== null && !Number.isSafeInteger(reporte.numero_lamparas)) return 'lamparas_invalidas';
  for (const campo of CAMPOS_TEXTO) {
    const valor = reporte[campo];
    if (valor !== null && String(valor).length > 8000) return 'texto_largo';
  }
  return '';
}

export function destinoResultado(resultado) {
  if (resultado === 'aplicado' || resultado === 'idempotente' || resultado === 'omitido_obsoleto') return 'enviado';
  if (resultado === 'conflicto' || resultado === 'rechazado') return 'conflicto';
  return 'reintentar';
}

export function segundosEspera(intentos) {
  const n = Math.min(Math.max(Number(intentos) || 1, 1), 6);
  return 2 ** n;
}

export function vigilarRed() {
  if (vigilando || typeof window === 'undefined') return;
  vigilando = true;
  window.addEventListener('online', () => {
    void drenarSyncPwa();
  });
}

export function enSerieSync(trabajo) {
  return enSerie(trabajo);
}

export function anotarOperacion(fila, motivoForzado, conn) {
  return insertar(fila, motivoForzado, conexion(conn));
}

/** Crea la cola si la migración quedó pendiente. No cambia reportes ya guardados. */
export async function asegurarCola(conn) {
  if (!conn) return false;
  for (const sentencia of SENTENCIAS_COLA) {
    await conn.execute(sentencia);
  }
  return true;
}

export async function enTransaccion(conn, trabajo) {
  if (!conn) throw new Error('sin_sqlite');
  if (typeof conn.transaction === 'function') return conn.transaction(trabajo);
  if (globalThis.window?.__TAURI__?.core?.invoke) throw new Error('transaccion_no_disponible');
  await conn.execute('BEGIN IMMEDIATE');
  try {
    const resultado = await trabajo(conn);
    await conn.execute('COMMIT');
    return resultado;
  } catch (error) {
    try {
      await conn.execute('ROLLBACK');
    } catch (rollback) {
      console.error('[sync-pwa] No se pudo revertir la transacción:', rollback);
    }
    throw error;
  }
}

export function encolarOperacion(fila, motivoForzado, conn) {
  return enSerie(() => insertar(fila, motivoForzado, conexion(conn)));
}

export async function consultarConflictos(conn) {
  const db = conexion(conn);
  if (!db) return [];
  const filas = await db.select(
    `SELECT secuencia, reporte_id, op, motivo, payload_json, marca, estado, ultimo_error, intentos, creado_en
     FROM sync_pwa
     WHERE estado = 'conflicto'
     ORDER BY secuencia ASC;`,
  );
  return (filas || []).map((fila) => {
    let operacion = null;
    try {
      operacion = JSON.parse(fila.payload_json);
    } catch {
      operacion = null;
    }
    return {
      secuencia: fila.secuencia,
      reporte_id: fila.reporte_id,
      op: fila.op,
      motivo: fila.motivo,
      marca: fila.marca,
      estado: fila.estado,
      ultimo_error: fila.ultimo_error,
      intentos: fila.intentos,
      creado_en: fila.creado_en,
      operacion,
    };
  });
}

export function drenarSyncPwa(opciones = {}) {
  return enSerie(() => drenarAhora(opciones));
}

async function insertar(fila, motivoForzado, conn) {
  if (!conn) return false;
  await asegurarCola(conn);
  const reservada = await reservarMarca(conn);
  const operacion = construirOperacion(fila, motivoForzado, reservada.marca);
  const error = revisarOperacion(operacion);
  await conn.execute(
    `INSERT INTO sync_pwa (
       secuencia, reporte_id, op, motivo, payload_json, marca, estado, ultimo_error
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
    [
      reservada.valor,
      operacion.op === 'upsert' ? operacion.reporte.id : operacion.id,
      operacion.op,
      operacion.op === 'baja' ? operacion.motivo : null,
      JSON.stringify(operacion),
      reservada.marca,
      error ? 'conflicto' : 'pendiente',
      error || null,
    ],
  );
  return true;
}

async function reservarMarca(conn) {
  await conn.execute(
    `UPDATE sync_pwa_seq
     SET valor = valor + 1,
         reloj = CASE
           WHEN reloj > strftime('%Y-%m-%d %H:%M:%S', 'now') THEN reloj
           ELSE strftime('%Y-%m-%d %H:%M:%S', 'now')
         END
     WHERE id = 1;`,
  );
  const filas = await conn.select(
    `SELECT valor, reloj FROM sync_pwa_seq WHERE id = 1;`,
  );
  const fila = filas?.[0];
  if (!fila) throw new Error('secuencia_ausente');
  const valor = Number(fila.valor);
  return { valor, marca: marcaDe(fila.reloj, valor) };
}

async function drenarAhora(opciones) {
  let enviados = 0;
  let pendientes = 0;
  let motivo;
  for (let ciclo = 0; ciclo < 1000; ciclo += 1) {
    const lote = await drenarUnLote(opciones);
    enviados += lote.enviados;
    pendientes = lote.pendientes;
    if (lote.motivo) motivo = lote.motivo;
    if (!lote.continuar) {
      return motivo ? { enviados, pendientes, motivo } : { enviados, pendientes };
    }
  }
  return { enviados, pendientes, motivo: 'tope_lotes' };
}

async function hayPendientesDebidas(conn) {
  const filas = await conn.select(
    `SELECT 1 AS sigue
     FROM sync_pwa
     WHERE estado = 'pendiente'
       AND (proximo_en IS NULL OR proximo_en <= strftime('%Y-%m-%d %H:%M:%S', 'now'))
     LIMIT 1;`,
  );
  return Boolean(filas?.length);
}

async function drenarUnLote(opciones) {
  const conn = conexion(opciones.conn);
  if (!conn) return { enviados: 0, pendientes: 0, motivo: 'sin_sqlite', continuar: false };
  await asegurarCola(conn);
  const filas = await conn.select(
    `SELECT id, secuencia, payload_json, intentos
     FROM sync_pwa
     WHERE estado = 'pendiente'
       AND (proximo_en IS NULL OR proximo_en <= strftime('%Y-%m-%d %H:%M:%S', 'now'))
     ORDER BY secuencia ASC
     LIMIT $1;`,
    [LOTE_MAXIMO],
  );
  if (!filas?.length) return { enviados: 0, pendientes: 0, continuar: false };
  const operaciones = [];
  const validas = [];
  for (const fila of filas) {
    let operacion;
    try {
      operacion = JSON.parse(fila.payload_json);
    } catch {
      await marcar(conn, fila.id, 'conflicto', 'payload_invalido', null);
      continue;
    }
    const error = revisarOperacion(operacion);
    if (error) {
      await marcar(conn, fila.id, 'conflicto', error, null);
      continue;
    }
    operaciones.push(operacion);
    validas.push(fila);
  }
  if (!operaciones.length) {
    return {
      enviados: 0,
      pendientes: filas.length,
      continuar: await hayPendientesDebidas(conn),
    };
  }
  const enviar = opciones.enviar ?? enviarPorTauri;
  try {
    const respuesta = await enviar({ schema_version: 1, operaciones });
    const resultados = Array.isArray(respuesta?.resultados) ? respuesta.resultados : null;
    if (!resultados) {
      await posponer(conn, validas, 'respuesta_invalida');
      return { enviados: 0, pendientes: validas.length, motivo: 'respuesta_invalida', continuar: false };
    }
    let enviados = 0;
    let aplazo = false;
    for (let i = 0; i < validas.length; i += 1) {
      const destino = destinoResultado(resultados[i]?.resultado);
      if (destino === 'enviado') {
        await marcar(conn, validas[i].id, 'enviado', null, null);
        enviados += 1;
      } else if (destino === 'conflicto') {
        await marcar(conn, validas[i].id, 'conflicto', resultados[i]?.resultado || 'conflicto', null);
      } else {
        aplazo = true;
        await posponer(conn, [validas[i]], 'resultado_desconocido');
      }
    }
    const continuar = !aplazo && await hayPendientesDebidas(conn);
    return { enviados, pendientes: validas.length - enviados, continuar };
  } catch (err) {
    const texto = String(err?.message || err || '');
    const codigo = err?.codigo
      || (texto.includes('credencial_archivo_temporal') ? 'credencial_archivo_temporal' : '')
      || (texto.includes('no_autorizado') ? 'no_autorizado' : '')
      || (texto.includes('sin_configuracion') ? 'sin_configuracion' : '')
      || (texto.includes('http_') ? 'http' : '')
      || 'sin_conexion';
    if (codigo === 'sin_configuracion') {
      return { enviados: 0, pendientes: validas.length, motivo: codigo, continuar: false };
    }
    if (codigo === 'credencial_archivo_temporal') {
      console.error('[sync-pwa] No se pudo retirar el archivo temporal de la credencial. Borre ese archivo sin abrirlo ni copiarlo.');
      const detalle = texto.startsWith('credencial_archivo_temporal') && !/token|bearer/i.test(texto)
        ? texto.slice(0, 180)
        : 'credencial_archivo_temporal';
      await posponer(conn, validas, detalle, 60);
      return { enviados: 0, pendientes: validas.length, motivo: codigo, continuar: false };
    }
    await posponer(conn, validas, codigo === 'no_autorizado' ? 'no_autorizado' : codigo, codigo === 'no_autorizado' ? 3600 : null);
    return { enviados: 0, pendientes: validas.length, motivo: codigo, continuar: false };
  }
}

async function posponer(conn, filas, error, segundosFijos) {
  for (const fila of filas) {
    const segundos = segundosFijos ?? segundosEspera(Number(fila.intentos) + 1);
    await conn.execute(
      `UPDATE sync_pwa
       SET intentos = intentos + 1,
           ultimo_error = $2,
           proximo_en = strftime('%Y-%m-%d %H:%M:%S', 'now', $3)
       WHERE id = $1 AND estado = 'pendiente';`,
      [fila.id, String(error).slice(0, 200), `+${segundos} seconds`],
    );
  }
}

async function marcar(conn, id, estado, error, proximo) {
  await conn.execute(
    `UPDATE sync_pwa
     SET estado = $2, ultimo_error = $3, proximo_en = $4
     WHERE id = $1;`,
    [id, estado, error, proximo],
  );
}

async function enviarPorTauri(cuerpo) {
  const invoke = globalThis.window?.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') {
    const error = new Error('sin_configuracion');
    error.codigo = 'sin_configuracion';
    throw error;
  }
  try {
    return await invoke('enviar_sync_pwa', { cuerpo });
  } catch (err) {
    const texto = String(err?.message || err || '');
    const codigo = texto.includes('credencial_archivo_temporal')
      ? 'credencial_archivo_temporal'
      : texto.includes('no_autorizado')
        ? 'no_autorizado'
        : texto.includes('sin_configuracion')
          ? 'sin_configuracion'
          : texto.includes('http_')
            ? 'http'
            : 'sin_conexion';
    const aviso = codigo === 'credencial_archivo_temporal' && !/token|bearer/i.test(texto)
      ? texto.slice(0, 180)
      : codigo;
    const error = new Error(aviso);
    error.codigo = codigo;
    throw error;
  }
}

function conexion(conn) {
  if (conn) return conn;
  if (!isSQLiteReady()) return null;
  return getSQLite();
}

function texto(valor) {
  if (valor === null || valor === undefined) return null;
  return String(valor);
}

function entero(valor) {
  if (valor === null || valor === undefined || valor === '') return null;
  const numero = Number(valor);
  if (!Number.isSafeInteger(numero)) return null;
  return numero;
}
