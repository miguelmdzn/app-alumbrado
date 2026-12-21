/**
 * ============================================================================
 * DATABASE / REPOSITORIES / REPORTES — Alumbrado Público
 * ============================================================================
 * Repositorio para la gestión de reportes de fallas y lámparas.
 * Almacena en SQLite con respaldo en IndexedDB.
 * ============================================================================
 */

import {
  getSQLite,
  isSQLiteReady,
  idbPut,
  idbGetAll,
  idbDelete,
  idbClear,
  generateUUID,
} from '../core.js';

import { findOrCreateLocalidad } from './localidades.js';
import { queryPage, queryMatching, likeParam, sqlLike } from '../page.js';
import { enqueueRecord, processSyncQueue } from './syncQueue.js';
import { anotarOperacion, drenarSyncPwa, enSerieSync, enTransaccion } from '../syncPwa.js';

const TABLE = 'reportes';

// ---------------------------------------------------------------------------
// Mapper: Normalización de datos para la base de datos
// ---------------------------------------------------------------------------
function normalizeEstatus(value) {
  const v = String(value || '').trim();
  if (!v) return 'En espera';
  const lower = v.toLowerCase();
  if (lower === 'atendido' || lower === 'atendida') return 'Atendido';
  if (lower === 'en espera') return 'En espera';
  if (lower === 'pendiente') return 'Pendiente';
  if (lower === 'urgente') return 'Urgente';
  const m = v.match(/^otro\s*\((.*)\)\s*$/i);
  if (m) {
    return `Otro(${m[1].trim()})`;
  }
  return v;
}

function toRecord(data, uuid) {
  return {
    id: uuid,
    folio: (data.folio || '').trim(),
    fecha: (data.fecha || '').trim(),
    atendio: (data.atendio || '').trim(),
    usuario: (data.usuario || '').trim(),
    direccion: (data.direccion || '').trim(),
    colonia_comunidad: (data.colonia_comunidad || data.colonia || '').trim(),
    telefono: (data.telefono || '').trim(),
    numero_lamparas: parseInt(data.numero_lamparas || data.numeroLamparas, 10) || 1,
    tipo_lampara: (data.tipo_lampara || data.tipoLampara || '').trim(),
    tipo_falla: (data.tipo_falla || data.tipoFalla || '').trim(),
    observaciones: (data.observaciones || '').trim(),
    referencias: (data.referencias || '').trim(),
    entre_calles: (data.entre_calles || data.entreCalles || '').trim(),
    estatus: normalizeEstatus(data.estatus),
    tipo_localidad: (data.tipo_localidad || 'Cabecera municipal (Valle de Santiago)').trim(),
    created_at: data.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// API pública del repositorio
// ---------------------------------------------------------------------------

const SQL_GUARDAR_REPORTE = `INSERT OR REPLACE INTO ${TABLE} (
           id, folio, fecha, atendio, usuario, direccion, colonia_comunidad,
           telefono, numero_lamparas, tipo_lampara, tipo_falla, observaciones,
           referencias, entre_calles, estatus, tipo_localidad, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
           COALESCE((SELECT created_at FROM ${TABLE} WHERE id = $1), CURRENT_TIMESTAMP),
           CURRENT_TIMESTAMP
         );`;

function valoresReporte(record) {
  return [
    record.id,
    record.folio,
    record.fecha,
    record.atendio,
    record.usuario,
    record.direccion,
    record.colonia_comunidad,
    record.telefono,
    record.numero_lamparas,
    record.tipo_lampara,
    record.tipo_falla,
    record.observaciones,
    record.referencias,
    record.entre_calles,
    record.estatus,
    record.tipo_localidad,
  ];
}

export async function persistirReporte(conn, record) {
  try {
    return await enSerieSync(() => enTransaccion(conn, async (tx) => {
      await tx.execute(SQL_GUARDAR_REPORTE, valoresReporte(record));
      const filas = await tx.select(`SELECT * FROM ${TABLE} WHERE id = $1 LIMIT 1;`, [record.id]);
      const fila = filas?.[0];
      if (!fila) throw new Error('reporte_no_guardado');
      await anotarOperacion(fila, null, tx);
      return fila;
    }));
  } catch (error) {
    throw errorDeCola(error, 'No se pudo guardar el reporte de forma segura. La sincronización no quedó registrada, así que el reporte no se modificó.');
  }
}

export async function eliminarReporteEnCola(conn, id) {
  try {
    return await enSerieSync(() => enTransaccion(conn, async (tx) => {
      const filas = await tx.select(`SELECT * FROM ${TABLE} WHERE id = $1 LIMIT 1;`, [id]);
      if (filas?.[0]) await anotarOperacion(filas[0], 'eliminado', tx);
      await tx.execute(`DELETE FROM ${TABLE} WHERE id = $1;`, [id]);
      return true;
    }));
  } catch (error) {
    throw errorDeCola(error, 'No se pudo eliminar el reporte de forma segura. La baja no quedó registrada, así que el reporte sigue guardado.');
  }
}

function errorDeCola(error, aviso) {
  const detalle = String(error?.message || error || '').replace(/\s+/g, ' ').trim();
  if (detalle.includes('no se modificó') || detalle.includes('sigue guardado')) {
    return error instanceof Error ? error : new Error(detalle);
  }
  return new Error(detalle ? `${aviso} ${detalle}` : aviso);
}

/**
 * Guarda o actualiza un reporte en SQLite e IndexedDB
 */
export async function saveReporte(reportData) {
  const uuid = reportData.id && reportData.id.includes('-') ? reportData.id : generateUUID();
  const record = toRecord(reportData, uuid);

  // 1. Guardar el reporte y su operación de proyección en la misma transacción
  let sqliteOk = false;
  if (isSQLiteReady()) {
    try {
      await persistirReporte(getSQLite(), record);
      sqliteOk = true;
    } catch (err) {
      console.error(`[reportes] Error al guardar en SQLite:`, err);
      throw err;
    }
  }

  // 2. Respaldo en IndexedDB
  await idbPut(TABLE, record);

  // 3. Auto-registrar localidad si hay nombre de colonia/comunidad
  if (record.colonia_comunidad) {
    try {
      // Mapeamos el tipo_localidad del reporte al tipo de localidad
      const tipoLocalidad = record.tipo_localidad === 'Comunidad'
        ? 'Comunidad'
        : 'Cabecera municipal';
      await findOrCreateLocalidad(record.colonia_comunidad, tipoLocalidad);
    } catch (err) {
      console.warn('[reportes] No se pudo auto-registrar localidad:', err);
    }
  }

  // 4. Encolar en la cola de sincronización para Google Sheets (offline-first)
  try {
    await enqueueRecord('reportes', record.id, record);
    // Disparar sincronización en segundo plano con Google Apps Script
    processSyncQueue('reportes').catch((err) => {
      console.warn('[reportes] Sincronización en cola pendiente:', err);
    });
  } catch (err) {
    console.warn('[reportes] Error al encolar en syncQueue:', err);
  }

  if (sqliteOk) void drenarSyncPwa();

  return record;
}

export async function marcarReporteAtendido(id) {
  const row = await getReporteById(id);
  if (!row) throw new Error('No se encontró el reporte.');
  if (esAtendido(row.estatus)) return row;
  return saveReporte({ ...row, estatus: 'Atendido' });
}

/**
 * Obtiene todos los reportes ordenados cronológicamente
 */
export async function getAllReportes() {
  // 1. Intentar desde SQLite (fuente autoritativa en Tauri)
  if (isSQLiteReady()) {
    try {
      const rows = await getSQLite().select(
        `SELECT * FROM ${TABLE}
         ORDER BY fecha DESC, created_at DESC;`
      );
      if (Array.isArray(rows)) {
        if (rows.length === 0) {
          // Si la tabla fue limpiada en SQLite, limpiamos también la caché de IndexedDB
          await idbClear(TABLE);
        }
        return rows;
      }
    } catch (err) {
      console.error(`[reportes] Error al consultar SQLite:`, err);
    }
  }

  // 2. Fallback IndexedDB SOLO si SQLite no está listo o falló la conexión
  const rows = await idbGetAll(TABLE);
  if (rows && rows.length > 0) {
    rows.sort((a, b) => {
      const ka = (b.fecha || '') + (b.created_at || '');
      const kb = (a.fecha || '') + (a.created_at || '');
      return ka.localeCompare(kb);
    });
  }

  return rows || [];
}

/**
 * Elimina un reporte por su UUID
 */
export async function deleteReporte(id) {
  if (isSQLiteReady()) {
    try {
      await eliminarReporteEnCola(getSQLite(), id);
    } catch (err) {
      console.error(`[reportes] Error al eliminar en SQLite:`, err);
      const detalle = typeof err === 'string' ? err : (err?.message || '');
      throw new Error(detalle || 'No se pudo eliminar el reporte.');
    }
    void drenarSyncPwa();
  }

  await idbDelete(TABLE, id);
  return true;
}

/**
 * Obtiene un reporte específico por su ID
 */
export async function getReporteById(id) {
  if (isSQLiteReady()) {
    try {
      const rows = await getSQLite().select(`SELECT * FROM ${TABLE} WHERE id = $1 LIMIT 1;`, [id]);
      if (rows && rows.length > 0) return rows[0];
    } catch (err) {
      console.error(`[reportes] Error al buscar en SQLite:`, err);
    }
  }

  const all = await idbGetAll(TABLE);
  return all.find((r) => r.id === id) || null;
}

const CAMPOS_REPORTE = [
  'folio', 'usuario', 'atendio', 'direccion', 'colonia_comunidad', 'tipo_localidad',
  'tipo_falla', 'tipo_lampara', 'referencias', 'entre_calles', 'observaciones', 'telefono', 'estatus',
];

const ORDEN_REPORTE = `
  CASE
    WHEN lower(trim(IFNULL(estatus, ''))) IN ('atendido', 'atendida') THEN 0
    WHEN lower(trim(IFNULL(estatus, ''))) = 'en espera' THEN 1
    WHEN lower(trim(IFNULL(estatus, ''))) = 'pendiente' THEN 2
    WHEN lower(trim(IFNULL(estatus, ''))) = 'urgente' THEN 3
    ELSE 4
  END DESC,
  COALESCE(NULLIF(fecha, ''), '9999-99-99') ASC,
  IFNULL(folio, '') ASC
`;

function esAtendido(valor) {
  const v = String(valor || '').trim().toLowerCase();
  return v === 'atendido' || v === 'atendida';
}

function rangoReporte(a, b) {
  const rank = (estatus) => {
    const s = String(estatus || '').trim().toLowerCase();
    if (esAtendido(s)) return 0;
    if (s === 'en espera') return 1;
    if (s === 'pendiente') return 2;
    if (s === 'urgente') return 3;
    return 4;
  };
  const d = rank(b.estatus) - rank(a.estatus);
  if (d) return d;
  const fa = a.fecha || '9999-99-99';
  const fb = b.fecha || '9999-99-99';
  if (fa !== fb) return fa.localeCompare(fb);
  return String(a.folio || '').localeCompare(String(b.folio || ''));
}

function esComunidad(tipo) {
  return String(tipo || '').trim().toLowerCase() === 'comunidad';
}

function filtroReporte({ estatus = 'sin_atender', texto = '', ambito = 'todos' } = {}) {
  const like = texto.trim() ? likeParam(texto) : '';
  const modo = estatus === 'atendido' ? 'atendido' : (estatus === 'todos' ? 'todos' : 'sin_atender');
  const zona = ambito === 'comunidad' || ambito === 'localidad' ? ambito : 'todos';
  return {
    whereSql: `(
        $1 = 'todos'
        OR ($1 = 'atendido' AND lower(trim(IFNULL(estatus, ''))) IN ('atendido', 'atendida'))
        OR ($1 = 'sin_atender' AND lower(trim(IFNULL(estatus, ''))) NOT IN ('atendido', 'atendida'))
      ) AND (
        $2 = 'todos'
        OR ($2 = 'comunidad' AND lower(trim(IFNULL(tipo_localidad, ''))) = 'comunidad')
        OR ($2 = 'localidad' AND lower(trim(IFNULL(tipo_localidad, ''))) <> 'comunidad')
      ) AND (
        $3 = '' OR ${sqlLike(CAMPOS_REPORTE, 4)}
      )`,
    params: [modo, zona, like ? '1' : '', ...CAMPOS_REPORTE.map(() => like || '%')],
    idbFilter: (r) => {
      const atendido = esAtendido(r.estatus);
      if (modo === 'atendido' && !atendido) return false;
      if (modo === 'sin_atender' && atendido) return false;
      const comunidad = esComunidad(r.tipo_localidad);
      if (zona === 'comunidad' && !comunidad) return false;
      if (zona === 'localidad' && comunidad) return false;
      const q = texto.trim().toLowerCase();
      if (!q) return true;
      return CAMPOS_REPORTE.some((campo) => String(r[campo] || '').toLowerCase().includes(q));
    },
  };
}

function specReporte(filtro) {
  return {
    fromSql: 'reportes',
    whereSql: filtro.whereSql,
    params: filtro.params,
    orderSql: ORDEN_REPORTE,
    extraSql: `SUM(CASE WHEN numero_lamparas IS NULL OR numero_lamparas = 0 THEN 1 ELSE numero_lamparas END) AS lamparas`,
    idbAll: () => idbGetAll('reportes'),
    idbFilter: filtro.idbFilter,
    idbCompare: rangoReporte,
    idbStats: (list) => ({
      lamparas: list.reduce((acc, r) => acc + (parseInt(r.numero_lamparas, 10) || 1), 0),
    }),
  };
}

export async function listReportesPage(opciones = {}) {
  return queryPage({ ...specReporte(filtroReporte(opciones)), limit: opciones.limit, offset: opciones.offset });
}

export async function listReportesMatching(opciones = {}) {
  return queryMatching(specReporte(filtroReporte(opciones)));
}

export async function resumenReportes() {
  const page = await queryPage({
    fromSql: 'reportes',
    whereSql: '1=1',
    params: [],
    orderSql: 'fecha DESC',
    limit: 1,
    offset: 0,
    extraSql: `SUM(CASE WHEN lower(trim(IFNULL(estatus, ''))) IN ('atendido', 'atendida') THEN 1 ELSE 0 END) AS atendidos`,
    idbAll: () => idbGetAll('reportes'),
    idbStats: (list) => ({
      atendidos: list.filter((r) => esAtendido(r.estatus)).length,
    }),
  });
  return {
    total: Number(page.total || 0),
    atendidos: Number(page.stats?.atendidos || 0),
  };
}

