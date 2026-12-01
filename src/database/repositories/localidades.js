/**
 * ============================================================================
 * DATABASE / REPOSITORIES / LOCALIDADES — Alumbrado Público
 * ============================================================================
 * Repositorio para el catálogo de localidades (colonias y comunidades).
 * Almacena en SQLite con respaldo en IndexedDB.
 * ============================================================================
 */

import {
  getSQLite,
  isSQLiteReady,
  idbPut,
  idbGetAll,
  idbDelete,
  generateUUID,
} from '../core.js';
import { queryPage, likeParam, sqlLike } from '../page.js';
import { LOCALIDADES_VALLE } from '../../data/localidades-valle.js';

const TABLE = 'localidades';

export function normNombreLocalidad(nombre) {
  return String(nombre || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Mapper: normalización de datos
// ---------------------------------------------------------------------------
function toRecord(data, id) {
  const record = {
    id,
    nombre: (data.nombre || '').trim().toUpperCase(),
    tipo: (data.tipo || 'Cabecera municipal').trim(),
    created_at: data.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const lat = Number(data.lat);
  const lon = Number(data.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    record.lat = lat;
    record.lon = lon;
  }
  return record;
}

// ---------------------------------------------------------------------------
// API pública del repositorio
// ---------------------------------------------------------------------------

/**
 * Obtiene todas las localidades ordenadas por tipo y nombre
 */
export async function getAllLocalidades() {
  if (isSQLiteReady()) {
    try {
      const rows = await getSQLite().select(
        `SELECT * FROM ${TABLE} ORDER BY tipo ASC, nombre ASC;`
      );
      if (Array.isArray(rows)) return rows;
    } catch (err) {
      console.error('[localidades] Error al consultar SQLite:', err);
    }
  }

  const rows = await idbGetAll(TABLE);
  if (rows && rows.length > 0) {
    rows.sort((a, b) => {
      const t = (a.tipo || '').localeCompare(b.tipo || '');
      if (t !== 0) return t;
      return (a.nombre || '').localeCompare(b.nombre || '');
    });
  }
  return rows || [];
}

/**
 * Busca localidades por nombre (búsqueda parcial, para autocomplete)
 * @param {string} query - Texto a buscar
 * @param {string} [tipo] - Filtrar también por tipo si se proporciona
 */
export async function searchLocalidades(query, tipo = null) {
  const q = (query || '').trim().toUpperCase();
  if (!q) return getAllLocalidades();

  if (isSQLiteReady()) {
    try {
      let sql = `SELECT * FROM ${TABLE} WHERE nombre LIKE $1`;
      const params = [`%${q}%`];
      if (tipo) {
        sql += ` AND tipo = $2`;
        params.push(tipo);
      }
      sql += ` ORDER BY nombre ASC LIMIT 20;`;
      const rows = await getSQLite().select(sql, params);
      if (Array.isArray(rows)) return rows;
    } catch (err) {
      console.error('[localidades] Error en searchLocalidades:', err);
    }
  }

  // Fallback IDB
  const all = await idbGetAll(TABLE);
  return (all || []).filter((r) => {
    const match = (r.nombre || '').toUpperCase().includes(q);
    return tipo ? match && r.tipo === tipo : match;
  }).slice(0, 20);
}

/**
 * Guarda una nueva localidad (INSERT OR IGNORE por nombre+tipo para evitar duplicados)
 */
export async function saveLocalidad(data) {
  const id = data.id || generateUUID();
  const record = toRecord(data, id);

  if (isSQLiteReady()) {
    try {
      await getSQLite().execute(
        `INSERT OR IGNORE INTO ${TABLE} (id, nombre, tipo, lat, lon, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7);`,
        [
          record.id,
          record.nombre,
          record.tipo,
          record.lat ?? null,
          record.lon ?? null,
          record.created_at,
          record.updated_at,
        ]
      );
    } catch (err) {
      console.error('[localidades] Error al guardar en SQLite:', err);
    }
  }

  await idbPut(TABLE, record);
  return record;
}

/**
 * Actualiza una localidad existente por su ID
 */
function coordenadaOpcional(valor) {
  if (valor == null || valor === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

export async function updateLocalidad(id, data) {
  const nombre = (data.nombre || '').trim().toUpperCase();
  const tipo   = (data.tipo || 'Cabecera municipal').trim();
  const lat = coordenadaOpcional(data.lat);
  const lon = coordenadaOpcional(data.lon);
  const updated = new Date().toISOString();

  if (isSQLiteReady()) {
    try {
      await getSQLite().execute(
        `UPDATE ${TABLE} SET nombre = $1, tipo = $2, lat = $3, lon = $4, updated_at = $5 WHERE id = $6;`,
        [nombre, tipo, lat, lon, updated, id]
      );
    } catch (err) {
      console.error('[localidades] Error al actualizar en SQLite:', err);
    }
  }

  // Actualizar IDB
  const all = await idbGetAll(TABLE);
  const existing = (all || []).find((r) => r.id === id);
  if (existing) {
    await idbPut(TABLE, { ...existing, nombre, tipo, lat, lon, updated_at: updated });
  }

  return { id, nombre, tipo, lat, lon, updated_at: updated };
}

/**
 * Elimina una localidad por ID
 */
export async function deleteLocalidad(id) {
  if (isSQLiteReady()) {
    try {
      await getSQLite().execute(`DELETE FROM ${TABLE} WHERE id = $1;`, [id]);
    } catch (err) {
      console.error('[localidades] Error al eliminar en SQLite:', err);
    }
  }

  await idbDelete(TABLE, id);
  return true;
}

/**
 * Busca o crea una localidad por nombre y tipo.
 * Si ya existe (misma combinación nombre+tipo), devuelve el existente.
 * Si no existe, lo inserta y devuelve el nuevo registro.
 * Usado al guardar un reporte para auto-registrar localidades nuevas.
 *
 * @param {string} nombre
 * @param {string} tipo
 * @returns {Promise<object>} - Registro de localidad
 */
export async function findOrCreateLocalidad(nombre, tipo) {
  const n = (nombre || '').trim().toUpperCase();
  const t = (tipo || 'Cabecera municipal').trim();
  if (!n) return null;

  // 1. Buscar en SQLite
  if (isSQLiteReady()) {
    try {
      const rows = await getSQLite().select(
        `SELECT * FROM ${TABLE} WHERE nombre = $1 AND tipo = $2 LIMIT 1;`,
        [n, t]
      );
      if (Array.isArray(rows) && rows.length > 0) return rows[0];
    } catch (err) {
      console.error('[localidades] Error en findOrCreateLocalidad (select):', err);
    }
  }

  // 2. Buscar en IDB
  const all = await idbGetAll(TABLE);
  const found = (all || []).find(
    (r) => (r.nombre || '').toUpperCase() === n && r.tipo === t
  );
  if (found) return found;

  // 3. No existe → insertar
  return saveLocalidad({ nombre: n, tipo: t });
}

async function actualizarCoordenadas(id, lat, lon) {
  const updated = new Date().toISOString();
  if (isSQLiteReady()) {
    try {
      await getSQLite().execute(
        `UPDATE ${TABLE} SET lat = $1, lon = $2, updated_at = $3 WHERE id = $4;`,
        [lat, lon, updated, id]
      );
    } catch (err) {
      console.error('[localidades] Error al guardar coordenadas:', err);
    }
  }
  const all = await idbGetAll(TABLE);
  const existing = (all || []).find((r) => r.id === id);
  if (existing) {
    await idbPut(TABLE, { ...existing, lat, lon, updated_at: updated });
  }
}

function tieneCoordenadas(row) {
  return Number.isFinite(Number(row?.lat)) && Number.isFinite(Number(row?.lon));
}

/** Por debajo de esto se trata como el mismo punto, aunque las cifras no sean idénticas. */
const MISMO_PUNTO_M = 1200;

function distanciaMetros(aLat, aLon, bLat, bLon) {
  const radio = 6371000;
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const seno = Math.sin(dLat / 2) ** 2
    + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * radio * Math.asin(Math.min(1, Math.sqrt(seno)));
}

function esElMismoPunto(row, loc) {
  if (!tieneCoordenadas(row)) return false;
  return distanciaMetros(Number(row.lat), Number(row.lon), loc.lat, loc.lon) <= MISMO_PUNTO_M;
}

/**
 * Inserta las localidades del catálogo de Valle de Santiago que aún no existen
 * y completa latitud/longitud cuando el nombre ya está en la base.
 */
async function asegurarColumnasCoordenadas() {
  if (!isSQLiteReady()) return;
  const rows = await getSQLite().select(`SELECT name FROM pragma_table_info('localidades');`);
  const columnas = new Set((rows || []).map((row) => row.name));
  if (!columnas.has('lat')) {
    await getSQLite().execute('ALTER TABLE localidades ADD COLUMN lat REAL;');
  }
  if (!columnas.has('lon')) {
    await getSQLite().execute('ALTER TABLE localidades ADD COLUMN lon REAL;');
  }
}

export async function sembrarCatalogoLocalidades() {
  await asegurarColumnasCoordenadas();
  const actuales = await getAllLocalidades();
  const grupos = new Map();
  for (const row of actuales) {
    const key = `${normNombreLocalidad(row.nombre)}|${row.tipo || ''}`;
    if (!key.startsWith('|')) {
      if (!grupos.has(key)) grupos.set(key, []);
      grupos.get(key).push(row);
    }
  }

  let nuevas = 0;
  let coords = 0;
  for (const loc of LOCALIDADES_VALLE) {
    const key = `${normNombreLocalidad(loc.nombre)}|${loc.tipo}`;
    const lista = grupos.get(key) || [];
    if (lista.some((row) => esElMismoPunto(row, loc))) continue;
    const vacia = lista.find((row) => !tieneCoordenadas(row));
    if (vacia) {
      await actualizarCoordenadas(vacia.id, loc.lat, loc.lon);
      vacia.lat = loc.lat;
      vacia.lon = loc.lon;
      coords += 1;
      continue;
    }
    const saved = await saveLocalidad(loc);
    lista.push(saved);
    grupos.set(key, lista);
    nuevas += 1;
  }
  if (nuevas || coords) {
    console.info(`[localidades] Catálogo: ${nuevas} nuevas, ${coords} con coordenadas nuevas.`);
  }
}

export async function listLocalidadesPage({ tipo = '', texto = '', limit = 10, offset = 0 } = {}) {
  const like = texto.trim() ? likeParam(texto) : '';
  const q = texto.trim().toLowerCase();
  return queryPage({
    fromSql: TABLE,
    whereSql: `($1 = '' OR tipo = $1) AND ($2 = '' OR ${sqlLike(['nombre', 'tipo'], 3)})`,
    params: [tipo || '', like ? '1' : '', like || '%', like || '%'],
    orderSql: 'tipo ASC, nombre ASC',
    limit,
    offset,
    idbAll: () => idbGetAll(TABLE),
    idbFilter: (r) => {
      if (tipo && r.tipo !== tipo) return false;
      if (!q) return true;
      return String(r.nombre || '').toLowerCase().includes(q) || String(r.tipo || '').toLowerCase().includes(q);
    },
    idbCompare: (a, b) => String(a.tipo || '').localeCompare(String(b.tipo || '')) || String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es'),
  });
}

