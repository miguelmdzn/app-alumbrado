/**
 * Requisiciones de adquisiciones. Cada fila es el formulario completo,
 * con sus partidas en lineas_json. No entra a la cola de reportes ni a Sheets.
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

const TABLE = 'requisiciones';

function texto(valor) {
  return String(valor ?? '').trim();
}

function numero(valor) {
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

function hidratar(row) {
  if (!row) return null;
  let lineas = [];
  try {
    const parsed = JSON.parse(row.lineas_json || row.lineasJson || '[]');
    lineas = Array.isArray(parsed) ? parsed : [];
  } catch {
    lineas = [];
  }
  return {
    ...row,
    dap: Number(row.dap) === 1 || row.dap === true,
    lineas,
  };
}

function aRegistro(data, id) {
  const lineas = Array.isArray(data.lineas) ? data.lineas : [];
  return {
    id,
    proveedor: texto(data.proveedor),
    direccion: texto(data.direccion),
    lugar: texto(data.lugar),
    aut_presupuestal: texto(data.aut_presupuestal || data.aut),
    no_partida: texto(data.no_partida || data.partida),
    no_prov: texto(data.no_prov || data.noProv),
    fecha: texto(data.fecha),
    objetivo: texto(data.objetivo),
    elaboro: texto(data.elaboro),
    autorizo_dep: texto(data.autorizo_dep || data.autorizoDep),
    autorizo_adq: texto(data.autorizo_adq || data.autorizoAdq),
    iva_tasa: texto(data.iva_tasa || data.ivaTasa) || '16',
    iva_manual: texto(data.iva_manual || data.ivaManual),
    total_manual: texto(data.total_manual || data.totalManual),
    dap: data.dap ? 1 : 0,
    ret_isr: numero(data.ret_isr ?? data.retIsr) ?? 0,
    red_cedular: numero(data.red_cedular ?? data.redCedular) ?? 0,
    subtotal: numero(data.subtotal),
    iva: numero(data.iva),
    total: numero(data.total),
    lineas_json: JSON.stringify(lineas),
  };
}

export async function saveRequisicion(data) {
  const id = data.id && String(data.id).includes('-') ? String(data.id) : generateUUID();
  const record = aRegistro(data, id);

  if (isSQLiteReady()) {
    await getSQLite().execute(
      `INSERT INTO ${TABLE} (
         id, proveedor, direccion, lugar, aut_presupuestal, no_partida, no_prov, fecha,
         objetivo, elaboro, autorizo_dep, autorizo_adq, iva_tasa, iva_manual, total_manual,
         dap, ret_isr, red_cedular, subtotal, iva, total, lineas_json, created_at, updated_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,
         COALESCE((SELECT created_at FROM ${TABLE} WHERE id = $1), CURRENT_TIMESTAMP),
         CURRENT_TIMESTAMP
       )
       ON CONFLICT(id) DO UPDATE SET
         proveedor = excluded.proveedor,
         direccion = excluded.direccion,
         lugar = excluded.lugar,
         aut_presupuestal = excluded.aut_presupuestal,
         no_partida = excluded.no_partida,
         no_prov = excluded.no_prov,
         fecha = excluded.fecha,
         objetivo = excluded.objetivo,
         elaboro = excluded.elaboro,
         autorizo_dep = excluded.autorizo_dep,
         autorizo_adq = excluded.autorizo_adq,
         iva_tasa = excluded.iva_tasa,
         iva_manual = excluded.iva_manual,
         total_manual = excluded.total_manual,
         dap = excluded.dap,
         ret_isr = excluded.ret_isr,
         red_cedular = excluded.red_cedular,
         subtotal = excluded.subtotal,
         iva = excluded.iva,
         total = excluded.total,
         lineas_json = excluded.lineas_json,
         updated_at = CURRENT_TIMESTAMP;`,
      [
        record.id, record.proveedor, record.direccion, record.lugar, record.aut_presupuestal,
        record.no_partida, record.no_prov, record.fecha, record.objetivo, record.elaboro,
        record.autorizo_dep, record.autorizo_adq, record.iva_tasa, record.iva_manual,
        record.total_manual, record.dap, record.ret_isr, record.red_cedular, record.subtotal,
        record.iva, record.total, record.lineas_json,
      ]
    );
  }

  const previo = (await idbGetAll(TABLE)).find((fila) => fila.id === id);
  const guardado = {
    ...record,
    created_at: previo?.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  await idbPut(TABLE, guardado);
  return hidratar(guardado);
}

export async function getAllRequisiciones() {
  if (isSQLiteReady()) {
    const rows = await getSQLite().select(
      `SELECT * FROM ${TABLE} ORDER BY fecha DESC, created_at DESC;`
    );
    if (Array.isArray(rows)) {
      if (rows.length === 0) await idbClear(TABLE);
      else {
        for (const row of rows) await idbPut(TABLE, row);
      }
      return rows.map(hidratar);
    }
  }
  const locales = await idbGetAll(TABLE);
  return locales
    .map(hidratar)
    .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || ''))
      || String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export async function getRequisicionById(id) {
  if (!id) return null;
  if (isSQLiteReady()) {
    const rows = await getSQLite().select(`SELECT * FROM ${TABLE} WHERE id = $1;`, [id]);
    if (rows?.[0]) return hidratar(rows[0]);
  }
  const locales = await idbGetAll(TABLE);
  return hidratar(locales.find((fila) => fila.id === id) || null);
}

export async function deleteRequisicion(id) {
  if (!id) return;
  if (isSQLiteReady()) {
    await getSQLite().execute(`DELETE FROM ${TABLE} WHERE id = $1;`, [id]);
  }
  await idbDelete(TABLE, id);
}
