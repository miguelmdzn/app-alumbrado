/**
 * ============================================================================
 * REGISTRO DE REPORTES DE FALLAS — Alumbrado Público (registros-reportes.js)
 * ============================================================================
 * - Vista en pantalla: tabla interactiva con búsqueda en tiempo real
 * - Vista de impresión: diseño tabular oficial dividido en dos secciones:
 *   1) Pendientes de días anteriores (Atención prioritaria, del más antiguo al más reciente)
 *   2) Reportes del día (generados el día de emisión del PDF)
 * ============================================================================
 */

import {
  initDatabase,
  getAllReportes,
  saveReporte,
  syncOfficialHolidays,
  getActiveHolidaysSet,
  countBusinessDays,
  estatusPorDiasHabiles,
  getAllSolicitudesLamparas,
  getAtencionesParaImpresion,
  listReportesPage,
  listReportesMatching,
  resumenReportes,
  listSolicitudesPage,
  getSolicitudLamparaById,
} from './db.js';

import { attachInputNormalizers } from './normalizer.js';
import { isAdmin, onAdminChange } from './admin-mode.js';
import { buscarReportesProfundo } from './busqueda-reportes.js';
import { processSyncQueue } from './database/repositories/syncQueue.js';
import { TablePaginator } from './table-pagination.js';
import { buildReporteEstadisticoHTML } from './reporte-estadistico.js';

const $ = (id) => document.getElementById(id);

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;'
  }[c]));

const fd = (s) => (s ? s.split('-').reverse().join('/') : '');

let allReportes = [];
let kpiReportes = { total: 0, atendidos: 0 };
let cargaToken = 0;
let atencionesPorFolio = new Map();
let pendingAttendId = null;
let detalleReporteId = null;
let lastFilteredReportes = [];
let exportFolioSource = [];
let exportFolioSelected = new Set();

/* Vista activa: 'reportes' | 'solicitudes' */
let vistaActual = 'reportes';
let allSolicitudes = [];
let busquedaAvanzadaActiva = false;
let ordenBusqueda = [];
let notasBusqueda = new Map();
let busquedaMensajeVacio = '';

const paginator = new TablePaginator({
  containerId: 'tablePagination',
  onPageChange: () => {
    if (busquedaAvanzadaActiva) {
      if (vistaActual === 'solicitudes') renderSolicitudesTable(allSolicitudes);
      else renderTable(lastFilteredReportes);
      return;
    }
    cargarListado();
  },
  storageKey: 'paginator_reportes',
  overflowAllowance: 88,
});

const paginatorSolicitudes = new TablePaginator({
  containerId: 'tablePagination',
  onPageChange: () => {
    if (vistaActual === 'solicitudes') cargarListado();
  },
  storageKey: 'paginator_solicitudes',
  overflowAllowance: 88,
});

const PENCIL_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 20h9"></path>
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
  </svg>
`;

const CHECK_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12"></polyline>
  </svg>
`;

const EYE_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
    <circle cx="12" cy="12" r="3"></circle>
  </svg>
`;

function isAtendido(value) {
  const v = String(value || '').trim().toLowerCase();
  return v === 'atendido' || v === 'atendida';
}

function extractOtroEspec(value) {
  const v = String(value || '').trim();
  const m = v.match(/^Otro\s*\((.*)\)\s*$/i);
  return m ? m[1].trim() : v;
}

function getStatusGroup(value) {
  const v = String(value || '').trim().toLowerCase();
  if (isAtendido(v)) return 'atendido';
  if (v === 'en espera') return 'espera';
  if (v === 'pendiente') return 'pendiente';
  if (v === 'urgente') return 'urgente';
  return 'otro';
}

function formatStatusLabel(value) {
  const v = String(value || '').trim();
  if (!v) return 'En espera';
  const lower = v.toLowerCase();
  if (lower === 'atendido' || lower === 'atendida') return 'Atendido';
  if (lower === 'en espera') return 'En espera';
  if (lower === 'pendiente') return 'Pendiente';
  if (lower === 'urgente') return 'Urgente';
  const m = v.match(/^Otro\s*\((.*)\)\s*$/i);
  if (m) return `Otro(${m[1].trim()})`;
  return v;
}

function getPriorityRank(estatus) {
  const s = String(estatus || '').trim().toLowerCase();
  if (isAtendido(s)) return 0;
  if (s === 'en espera') return 1;    // Nivel más bajo
  if (s === 'pendiente') return 2;    // Luego pendientes
  if (s === 'urgente') return 3;      // Luego urgente
  return 4;                           // Hasta arriba: Otro(...)
}

function sortReportesByHierarchy(lista) {
  return lista.sort((a, b) => {
    const rankA = getPriorityRank(a.estatus);
    const rankB = getPriorityRank(b.estatus);
    if (rankA !== rankB) {
      return rankB - rankA; // Mayor jerarquía primero (4: Otro, 3: Urgente, 2: Pendiente, 1: En espera, 0: Atendido)
    }
    // Mismo nivel de estatus: ordenar por fecha (más antiguo primero si es pendiente/urgente/otro, o más reciente)
    const fa = a.fecha || '9999-99-99';
    const fb = b.fecha || '9999-99-99';
    if (fa !== fb) return fa.localeCompare(fb);
    return (a.folio || '').localeCompare(b.folio || '');
  });
}

function openAttendModal(id) {
  pendingAttendId = id;
  $('modalAtendido')?.classList.remove('hidden');
}

function closeAttendModal() {
  $('modalAtendido')?.classList.add('hidden');
}

function openOpcionesModal() {
  $('modalOpcionesAtendido')?.classList.remove('hidden');
}

function closeOpcionesModal() {
  pendingAttendId = null;
  $('modalOpcionesAtendido')?.classList.add('hidden');
}

function atencionesUrl(page) {
  const r = reportePorId(detalleReporteId);
  if (!r) return null;
  const query = new URLSearchParams({
    folio: r.folio || '',
    reporteId: r.id || '',
  });
  return `${page}?${query.toString()}`;
}

function openDetalleModal(id) {
  detalleReporteId = id;
  const r = reportePorId(id);
  if (!r) return;

  const content = $('modalDetalleContent');
  if (!content) return;

  const statusGroup = getStatusGroup(r.estatus);
  const statusLabel = formatStatusLabel(r.estatus);
  const fechaFmt = fd(r.fecha) || '—';
  const domParts = [];
  if (r.direccion) domParts.push(r.direccion);
  if (r.colonia_comunidad) domParts.push(`${r.colonia_comunidad}`);
  const domicilio = domParts.join(', ') || '—';

  content.innerHTML = `
    <div class="detail-item">
      <span class="detail-label">Folio</span>
      <span class="detail-value"><strong>${esc(r.folio || 'S/F')}</strong></span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Estatus</span>
      <span class="detail-value"><span class="badge-status badge-status-${statusGroup}">${esc(statusLabel)}</span></span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Fecha del reporte</span>
      <span class="detail-value">${fechaFmt}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Personal que atendió</span>
      <span class="detail-value">${esc(r.atendio || '—')}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Usuario / Solicitante</span>
      <span class="detail-value"><strong>${esc(r.usuario || '—')}</strong></span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Teléfono de contacto</span>
      <span class="detail-value">${esc(r.telefono || '—')}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Tipo de localidad</span>
      <span class="detail-value">${esc(r.tipo_localidad || 'Cabecera municipal (Valle de Santiago)')}</span>
    </div>
    <div class="detail-item-full detail-item">
      <span class="detail-label">Dirección y Colonia</span>
      <span class="detail-value">${esc(domicilio)}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Entre qué calles</span>
      <span class="detail-value">${esc(r.entre_calles || '—')}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Referencias</span>
      <span class="detail-value">${esc(r.referencias || '—')}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Número de lámparas</span>
      <span class="detail-value"><strong>${r.numero_lamparas || 1}</strong></span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Tipo de lámpara</span>
      <span class="detail-value">${esc(r.tipo_lampara || '—')}</span>
    </div>
    <div class="detail-item-full detail-item">
      <span class="detail-label">Tipo de falla</span>
      <span class="detail-value">${esc(r.tipo_falla || '—')}</span>
    </div>
    <div class="detail-item-full detail-item">
      <span class="detail-label">Observaciones</span>
      <span class="detail-value">${esc(r.observaciones || '—')}</span>
    </div>
  `;

  $('modalDetalleReporte')?.classList.remove('hidden');
}

function closeDetalleModal() {
  $('modalDetalleReporte')?.classList.add('hidden');
}

function onConfirmAtendidoSi() {
  closeAttendModal();
  openOpcionesModal();
}

async function finalizarSoloTerminado() {
  const id = pendingAttendId;
  closeOpcionesModal();
  if (!id) return;

  const reporte = reportePorId(id);
  if (!reporte) return;

  try {
    const saved = await saveReporte({ ...reporte, estatus: 'Atendido' });
    const index = allReportes.findIndex((r) => r.id === id);
    if (index >= 0) allReportes[index] = { ...allReportes[index], ...saved, estatus: 'Atendido' };
    kpiReportes = await resumenReportes();
    pintarTableroReportes();
    applyFilterAndRender();
  } catch (err) {
    console.error('Error al marcar reporte como atendido:', err);
  }
}

async function finalizarYAnadirEvidencia() {
  const id = pendingAttendId;
  closeOpcionesModal();
  if (!id) return;

  const reporte = reportePorId(id);
  if (!reporte) return;

  try {
    await saveReporte({ ...reporte, estatus: 'Atendido' });
    const index = allReportes.findIndex((r) => r.id === id);
    if (index >= 0) allReportes[index] = { ...allReportes[index], estatus: 'Atendido' };

    const dirParts = [];
    if (reporte.direccion) dirParts.push(reporte.direccion);
    if (reporte.colonia_comunidad) dirParts.push(`${reporte.colonia_comunidad}`);
    const ubicacion = dirParts.join(', ');
    const tipo = reporte.tipo_falla || reporte.tipo_lampara || 'Falla de alumbrado';

    const query = new URLSearchParams({
      folio: reporte.folio || '',
      solicita: reporte.usuario || '',
      tipo: tipo,
      ubicacion: ubicacion
    });

    window.location.href = `index.html?${query.toString()}`;
  } catch (err) {
    console.error('Error al finalizar y redirigir a evidencia:', err);
  }
}

/* --------------------------------------------------------------------------
   VISTA DE PANTALLA: Tabla interactiva de registros
   -------------------------------------------------------------------------- */
function reportePorId(id) {
  return lastFilteredReportes.find((item) => item.id === id)
    || allReportes.find((item) => item.id === id)
    || null;
}

function renderTable(reportes, meta = {}) {
  const tbody = $('reportesTableBody');
  if (!tbody) return;

  lastFilteredReportes = reportes;
  const pageData = meta.paged ? reportes : paginator.getCurrentSlice(reportes);
  const totalLista = meta.paged ? meta.total : reportes.length;
  if (meta.paged && $('lblLamparas')) $('lblLamparas').textContent = String(meta.lamparas ?? 0);
  if (meta.paged && $('lblTotal')) $('lblTotal').textContent = String(totalLista);
  const filtro = $('filterEstatus')?.value || 'sin_atender';

  if (pageData.length === 0) {
    const hasQuery = ($('searchInput')?.value || '').trim();
    const emptyText = busquedaAvanzadaActiva
      ? (busquedaMensajeVacio || 'Ningún reporte coincide con esa búsqueda.')
      : hasQuery
        ? 'No se encontraron reportes con esa búsqueda.'
        : filtro === 'atendido'
          ? 'No se encontraron reportes atendidos.'
          : 'No se encontraron reportes sin atender.';
    tbody.innerHTML = `
      <tr>
        <td colspan="12" class="table-empty-row">
          ${emptyText}
        </td>
      </tr>
    `;
    paginator.update(totalLista);
    return;
  }

  tbody.innerHTML = pageData.map((r) => {
    const ubicacion = r.direccion || '—';
    const colonia = r.colonia_comunidad || '—';
    const fechaFmt = fd(r.fecha) || '—';
    const statusGroup = getStatusGroup(r.estatus);
    const displayStatus = formatStatusLabel(r.estatus);
    const checkBtn = !isAtendido(r.estatus)
      ? `<button type="button" class="btn-icon-action btn-icon-action-check" data-atender="${esc(r.id)}" title="Marcar como atendido" aria-label="Marcar como atendido">${CHECK_ICON}</button>`
      : '';

    const folioTxt = r.folio || 'S/F';
    const folioClass = String(folioTxt).trim().toUpperCase() === 'S/F' ? 'folio-pill is-sf' : 'folio-pill';
    const nota = r._busquedaNota
      ? `<tr class="busqueda-nota-row"><td colspan="7">${esc(r._busquedaNota)}</td></tr>`
      : '';

    return `
      <tr>
        <td class="td-folio"><span class="${folioClass}">${esc(folioTxt)}</span></td>
        <td class="td-datetime">${fechaFmt}</td>
        
        <td class="td-clip" title="${esc(r.usuario || '')}"><strong>${esc(r.usuario || '—')}</strong></td>
        <td class="td-domicilio td-clip" title="${esc(ubicacion)}">${esc(ubicacion)}</td>
        <td class="td-clip" title="${esc(colonia)}">${esc(colonia)}</td>
        <td>${esc(r.telefono || '—')}</td>
        
        <td class="td-center">
          <div class="table-actions">
            <button type="button" class="btn-icon-action" data-detalle="${esc(r.id)}" title="Ver detalle del reporte" aria-label="Ver detalle del reporte">${EYE_ICON}</button>
            <a class="btn-icon-action" href="reportes.html?id=${encodeURIComponent(r.id)}" title="Editar reporte" aria-label="Editar reporte">${PENCIL_ICON}</a>
            ${checkBtn}
          </div>
        </td>
      </tr>
      ${nota}
    `;
  }).join('');

  tbody.querySelectorAll('[data-detalle]').forEach((btn) => {
    btn.onclick = () => openDetalleModal(btn.dataset.detalle);
  });

  tbody.querySelectorAll('[data-atender]').forEach((btn) => {
    btn.onclick = () => openAttendModal(btn.dataset.atender);
  });

  paginator.update(totalLista);
}

/* --------------------------------------------------------------------------
   Cálculo de días hábiles y actualización dinámica de estatus
   - 0 a 4 días hábiles: "En espera"
   - 5 a 9 días hábiles: "Pendiente"
   - 10+ días hábiles:   "Urgente"
   (Sin contar fines de semana ni días inhábiles oficiales/municipales activos)
   -------------------------------------------------------------------------- */
let currentHolidaysSet = null;

function getDaysAgo(dateStr, todayIso) {
  if (!dateStr) return 0;
  if (currentHolidaysSet) {
    return countBusinessDays(dateStr, todayIso, currentHolidaysSet);
  }
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3) return 0;
  const dOld = new Date(parts[0], parts[1] - 1, parts[2]);
  const todayParts = todayIso.split('-').map(Number);
  const dNow = new Date(todayParts[0], todayParts[1] - 1, todayParts[2]);
  const diffTime = dNow.getTime() - dOld.getTime();
  return Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
}

async function updateReportesStatusByBusinessDays(reportesList, todayIso, holidaysSet) {
  for (const r of reportesList) {
    const s = String(r.estatus || '').trim();
    const lower = s.toLowerCase();
    // No modificar si ya está atendido ni si es un estatus manual "Otro(...)"
    if (lower === 'atendido' || lower === 'atendida' || lower.startsWith('otro')) {
      continue;
    }

    const businessDays = countBusinessDays(r.fecha, todayIso, holidaysSet);
    const targetStatus = estatusPorDiasHabiles(businessDays);

    if (s !== targetStatus) {
      r.estatus = targetStatus;
      try {
        await saveReporte(r);
      } catch (err) {
        console.warn('Error al actualizar estatus por días hábiles:', err);
      }
    }
  }
}

/* --------------------------------------------------------------------------
   VISTA DE IMPRESIÓN OFICIAL: Diseño tabular con secciones prioritarias
   -------------------------------------------------------------------------- */
function renderPrintDocument(reportes, options = {}) {
  const includeSolicitudes = options.includeSolicitudes !== false;
  const updateScreenStats = options.updateScreenStats !== false;
  const solicitudes = includeSolicitudes ? (allSolicitudes || []) : [];
  const container = $('reportesPrintContainer');
  if (!container) return;

  const hoy = new Date();
  hoy.setMinutes(hoy.getMinutes() - hoy.getTimezoneOffset());
  const todayIso = hoy.toISOString().slice(0, 10); // YYYY-MM-DD
  const todayFmt = fd(todayIso); // DD/MM/AAAA

  if ($('printDate')) {
    $('printDate').textContent = todayFmt;
  }

  // Separar los reportes en listas según la estricta jerarquía de estatus:
  // 1) Solicitudes de lámparas (arriba del todo)
  // 2) Estatus "Otro"
  // 3) Estatus "Urgente"
  // 4) Estatus "Pendiente" (tanto de días anteriores como del día)
  // 5) Estatus "En espera" (tanto de días anteriores como del día)
  // 6) Estatus "Atendido" (si el filtro actual incluye atendidos)
  const reportesOtro = [];
  const reportesUrgente = [];
  const reportesPendiente = [];
  const reportesEnEspera = [];
  const reportesAtendido = [];

  reportes.forEach((r) => {
    const daysAgo = getDaysAgo(r.fecha, todayIso);
    const withDays = daysAgo > 0 ? { ...r, _daysAgo: daysAgo } : { ...r, _daysAgo: 0 };
    const grp = getStatusGroup(r.estatus);

    if (grp === 'otro') {
      reportesOtro.push(withDays);
    } else if (grp === 'urgente') {
      reportesUrgente.push(withDays);
    } else if (grp === 'pendiente') {
      reportesPendiente.push(withDays);
    } else if (grp === 'atendido') {
      reportesAtendido.push(withDays);
    } else {
      reportesEnEspera.push(withDays);
    }
  });

  // Ordenar cada grupo: de más antiguo a más reciente por fecha
  const sortByDateAsc = (a, b) => {
    const da = a.fecha || '9999-99-99';
    const db = b.fecha || '9999-99-99';
    if (da !== db) return da.localeCompare(db);
    return (a.folio || '').localeCompare(b.folio || '');
  };

  reportesOtro.sort(sortByDateAsc);
  reportesUrgente.sort(sortByDateAsc);
  reportesPendiente.sort(sortByDateAsc);
  reportesEnEspera.sort(sortByDateAsc);
  reportesAtendido.sort(sortByDateAsc);

  // Totales oficiales para el encabezado
  const total = reportes.length;
  const totalOtro = reportesOtro.length;
  const totalUrgente = reportesUrgente.length;
  const totalPendiente = reportesPendiente.length;
  const totalEnEspera = reportesEnEspera.length;

  if ($('printTotalSummary')) {
    const parts = [];
    if (solicitudes.length > 0) parts.push(`${solicitudes.length} solicitudes`);
    if (totalOtro > 0) parts.push(`${totalOtro} otro`);
    if (totalUrgente > 0) parts.push(`${totalUrgente} urgentes`);
    if (totalPendiente > 0) parts.push(`${totalPendiente} pendientes`);
    if (totalEnEspera > 0) parts.push(`${totalEnEspera} en espera`);
    $('printTotalSummary').textContent = `Total: ${total} reportes (${parts.join(', ')})`;
  }

  // Contadores de la tabla en pantalla (solo si estamos en vista de reportes)
  if (updateScreenStats && vistaActual === 'reportes') {
    const totalLamparas = reportes.reduce((acc, r) => acc + (parseInt(r.numero_lamparas, 10) || 1), 0);
    if ($('lblTotal')) $('lblTotal').textContent = total;
    if ($('lblLamparas')) $('lblLamparas').textContent = totalLamparas;
  }

  if (total === 0 && solicitudes.length === 0) {
    container.innerHTML = `<div class="empty-state"><div class="empty-state-title">No hay reportes ni solicitudes para imprimir.</div></div>`;
    return;
  }

  const theadHtml = `
    <thead>
      <tr class="print-table-subhead">
        <th class="th-folio">FOLIO</th>
        <th class="th-fecha">FECHA</th>
        <th class="th-solicitante">SOLICITANTE / TELÉFONO</th>
        <th class="th-domicilio">DOMICILIO / ENTRE CALLES</th>
        <th class="th-lamparas">LÁMPARAS / TIPO</th>
        <th class="th-falla">FALLA / REFERENCIAS</th>
      </tr>
    </thead>
  `;

  let stripeIndex = 0;

  const renderPrintRow = (r, isAnterior) => {
    const stripe = stripeIndex % 2 === 0 ? 'print-stripe-a' : 'print-stripe-b';
    stripeIndex += 1;
    const fechaFmt = fd(r.fecha) || '—';
    const solicitante = esc(r.usuario || '—');
    const telefono = r.telefono ? `Tel. ${esc(r.telefono)}` : 'Tel. —';

    // Domicilio completo y Entre calles
    const domParts = [];
    if (r.direccion) domParts.push(r.direccion);
    if (r.colonia_comunidad) domParts.push(`${r.colonia_comunidad}`);
    const domicilio = domParts.join(', ') || '—';

    let entreCalles = r.entre_calles ? r.entre_calles.trim() : '';
    if (entreCalles) {
      if (!/^entre\s+/i.test(entreCalles)) {
        entreCalles = `Entre ${entreCalles}`;
      }
    } else {
      entreCalles = '—';
    }

    // Cantidad de lámparas y tipo
    const cant = parseInt(r.numero_lamparas, 10) || 1;
    const cantText = cant === 1 ? '1 lámpara' : `${cant} lámparas`;
    const tipoLampara = r.tipo_lampara || '—';

    // Falla y referencias
    const falla = esc(r.tipo_falla || '—');
    let refText = r.referencias ? r.referencias.trim() : '';
    if (refText) {
      if (!/^ref\b/i.test(refText)) {
        refText = `Ref. ${refText}`;
      }
    } else {
      refText = 'Ref. —';
    }

    const fechaCellHtml = isAnterior && r._daysAgo > 0
      ? `<div class="print-fecha-val">${fechaFmt}</div><div class="print-ago-text">hace ${r._daysAgo} ${r._daysAgo === 1 ? 'día' : 'días'}</div>`
      : `<div class="print-fecha-val">${fechaFmt}</div>`;

    const obsText = (r.observaciones || '').trim();
    const obsRow = obsText
      ? `
        <tr class="print-row-observaciones ${stripe}">
          <td colspan="6" class="col-observaciones">
            <span class="print-obs-label">Observaciones:</span> <span class="print-obs-text">${esc(obsText)}</span>
          </td>
        </tr>
      `
      : '';

    const atenciones = atencionesPorFolio.get(String(r.folio || '').trim().toLowerCase()) || [];
    const atencionesRow = atenciones.length
      ? `
        <tr class="print-row-atenciones ${stripe}">
          <td colspan="6" class="col-atenciones">
            <div class="print-atenciones-title">Atenciones (${atenciones.length})</div>
            ${atenciones.map((item) => `
              <div class="print-atencion-line">
                <span class="print-atencion-fecha">${esc(fd(item.fecha) || '—')}</span>
                <span class="print-atencion-desc">${esc(item.descripcion || '—')}</span>
              </div>
            `).join('')}
          </td>
        </tr>
      `
      : '';

    return `
      <tr class="${isAnterior ? 'print-row-anterior' : 'print-row-dia'} ${stripe} ${obsText ? 'has-observaciones' : ''}">
        <td class="col-folio">${esc(r.folio || 'S/F')}</td>
        <td class="col-fecha">${fechaCellHtml}</td>
        <td class="col-solicitante">
          <div class="print-title-bold">${solicitante}</div>
          <div class="print-sub-text">${esc(telefono)}</div>
        </td>
        <td class="col-domicilio">
          <div class="print-title-normal">${esc(domicilio)}</div>
          <div class="print-sub-text">${esc(entreCalles)}</div>
        </td>
        <td class="col-lamparas">
          <div class="print-title-normal">${cantText}</div>
          <div class="print-sub-text">${esc(tipoLampara)}</div>
        </td>
        <td class="col-falla">
          <div class="print-title-bold">${falla}</div>
          <div class="print-sub-text">${esc(refText)}</div>
        </td>
      </tr>
      ${obsRow}
      ${atencionesRow}
    `;
  };

  let sectionsHtml = '';

  // 0. Sección: SOLICITUDES DE LÁMPARAS (Aparece hasta arriba si hay registradas)
  if (solicitudes.length > 0) {
    const solicitudesPrintRows = solicitudes.map((s, index) => {
      const stripe = index % 2 === 0 ? 'print-stripe-a' : 'print-stripe-b';
      const solicitante = esc(s.nombre_solicitante || '—');
      const telefono = esc(s.telefono || '—');
      const colonia = esc(s.colonia_comunidad || '—');
      const cant = parseInt(s.cantidad_lamparas, 10) || 1;
      const cantText = cant === 1 ? '1 lámpara' : `${cant} lámparas`;
      const descText = esc(s.descripcion || '—');

      return `
        <tr class="print-row-dia ${stripe}">
          <td class="col-solicitante">
            <div class="print-title-bold">${solicitante}</div>
          </td>
          <td>
            <div class="print-title-normal">${telefono}</div>
          </td>
          <td class="col-domicilio">
            <div class="print-title-normal">${colonia}</div>
          </td>
          <td class="col-lamparas">
            <div class="print-title-normal">${cantText}</div>
          </td>
          <td>
            <div class="print-title-normal">${descText}</div>
          </td>
        </tr>
      `;
    }).join('');

    sectionsHtml += `
      <div class="print-section print-section-otro">
        <div class="print-section-header-dark" style="background-color: #2c3e50;">
          SOLICITUDES DE LÁMPARAS (${solicitudes.length} ${solicitudes.length === 1 ? 'SOLICITUD' : 'SOLICITUDES'})
        </div>
        <table class="print-reports-table">
          <thead>
            <tr class="print-table-subhead">
              <th class="th-solicitante">SOLICITANTE</th>
              <th class="th-fecha">TELÉFONO</th>
              <th class="th-domicilio">COLONIA O COMUNIDAD</th>
              <th class="th-lamparas">CANTIDAD DE LÁMPARAS</th>
              <th class="th-falla">DESCRIPCIÓN</th>
            </tr>
          </thead>
          <tbody>
            ${solicitudesPrintRows}
          </tbody>
        </table>
      </div>
    `;
  }

  // 1. Sección: OTRO (se agrupa y muestra el texto del nuevo input como título)
  if (reportesOtro.length > 0) {
    const gruposOtro = new Map();
    reportesOtro.forEach((r) => {
      const espec = extractOtroEspec(r.estatus) || 'OTRO';
      if (!gruposOtro.has(espec)) {
        gruposOtro.set(espec, []);
      }
      gruposOtro.get(espec).push(r);
    });

    gruposOtro.forEach((lista, espec) => {
      const tituloEspec = espec.toUpperCase();
      sectionsHtml += `
        <div class="print-section print-section-otro">
          <div class="print-section-header-dark">
            ${esc(tituloEspec)} (${lista.length} ${lista.length === 1 ? 'REPORTE' : 'REPORTES'})
          </div>
          <table class="print-reports-table">
            ${theadHtml}
            <tbody>
              ${lista.map((r) => renderPrintRow(r, r._daysAgo > 0)).join('')}
            </tbody>
          </table>
        </div>
      `;
    });
  }

  // 2. Sección: URGENTES (arriba de pendientes)
  if (reportesUrgente.length > 0) {
    sectionsHtml += `
      <div class="print-section print-section-urgente">
        <div class="print-section-header-dark" style="background-color: #c0392b;">
          URGENTES (${reportesUrgente.length} ${reportesUrgente.length === 1 ? 'REPORTE' : 'REPORTES'})
        </div>
        <table class="print-reports-table">
          ${theadHtml}
          <tbody>
            ${reportesUrgente.map((r) => renderPrintRow(r, r._daysAgo > 0)).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  // 3. Sección: PENDIENTES
  if (reportesPendiente.length > 0) {
    sectionsHtml += `
      <div class="print-section print-section-anteriores">
        <div class="print-section-header-dark" style="background-color: #d35400;">
          PENDIENTES (${reportesPendiente.length} ${reportesPendiente.length === 1 ? 'REPORTE' : 'REPORTES'})
        </div>
        <table class="print-reports-table">
          ${theadHtml}
          <tbody>
            ${reportesPendiente.map((r) => renderPrintRow(r, r._daysAgo > 0)).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  // 4. Sección: EN ESPERA (hasta el último de los activos)
  if (reportesEnEspera.length > 0) {
    sectionsHtml += `
      <div class="print-section print-section-dia">
        <div class="print-section-header-gray">
          EN ESPERA (${reportesEnEspera.length} ${reportesEnEspera.length === 1 ? 'REPORTE' : 'REPORTES'})
        </div>
        <table class="print-reports-table">
          ${theadHtml}
          <tbody>
            ${reportesEnEspera.map((r) => renderPrintRow(r, r._daysAgo > 0)).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  // 5. Sección: ATENDIDOS (si se está filtrando o existen atendidos)
  if (reportesAtendido.length > 0) {
    sectionsHtml += `
      <div class="print-section print-section-dia">
        <div class="print-section-header-dark" style="background-color: #27ae60;">
          ATENDIDOS (${reportesAtendido.length} ${reportesAtendido.length === 1 ? 'REPORTE' : 'REPORTES'})
        </div>
        <table class="print-reports-table">
          ${theadHtml}
          <tbody>
            ${reportesAtendido.map((r) => renderPrintRow(r, r._daysAgo > 0)).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  container.innerHTML = sectionsHtml;
}

async function getReportesParaExportar() {
  if (!atencionesPorFolio || atencionesPorFolio.size === 0) {
    try { atencionesPorFolio = await getAtencionesParaImpresion(); } catch { atencionesPorFolio = new Map(); }
  }
  if (vistaActual !== 'reportes') {
    if (!allReportes.length) allReportes = await getAllReportes();
    return allReportes.slice();
  }
  if (busquedaAvanzadaActiva) return lastFilteredReportes.slice();
  const texto = ($('searchInput')?.value || '').trim();
  const estatus = $('filterEstatus')?.value || 'sin_atender';
  return listReportesMatching({ estatus, texto });
}

function reporteExportId(reporte) {
  if (reporte && reporte.id != null && reporte.id !== '') return String(reporte.id);
  return `${reporte?.folio || ''}|${reporte?.fecha || ''}|${reporte?.usuario || ''}`;
}

function closeExportPdfModal() {
  $('modalExportPdf')?.classList.add('hidden');
  $('exportPdfChoice')?.classList.remove('hidden');
  $('exportPdfFolios')?.classList.add('hidden');
  $('exportFolioError')?.classList.add('hidden');
}

function openExportPdfModal() {
  $('exportPdfChoice')?.classList.remove('hidden');
  $('exportPdfFolios')?.classList.add('hidden');
  $('exportFolioError')?.classList.add('hidden');
  if ($('exportFolioBuscar')) $('exportFolioBuscar').value = '';
  $('modalExportPdf')?.classList.remove('hidden');
}

function updateExportFolioCount() {
  const label = $('exportFolioCount');
  if (!label) return;
  const n = exportFolioSelected.size;
  label.textContent = n === 1 ? '1 seleccionado' : `${n} seleccionados`;
}

function foliosVisiblesParaExportar() {
  const query = ($('exportFolioBuscar')?.value || '').trim().toLowerCase();
  if (!query) return exportFolioSource;
  return exportFolioSource.filter((r) => [
    r.folio, r.usuario, r.direccion, r.colonia_comunidad, r.tipo_falla,
  ].some((v) => String(v || '').toLowerCase().includes(query)));
}

function renderExportFolioList() {
  const box = $('exportFolioList');
  if (!box) return;
  const lista = foliosVisiblesParaExportar();
  const selectAll = $('exportFolioSelectAll');
  if (selectAll) {
    selectAll.checked = lista.length > 0 && lista.every((r) => exportFolioSelected.has(reporteExportId(r)));
    selectAll.indeterminate = !selectAll.checked && lista.some((r) => exportFolioSelected.has(reporteExportId(r)));
  }
  if (!exportFolioSource.length) {
    box.innerHTML = '<p class="export-folio-empty">No hay reportes para exportar.</p>';
    updateExportFolioCount();
    return;
  }
  if (!lista.length) {
    box.innerHTML = '<p class="export-folio-empty">Ningún folio coincide con la búsqueda.</p>';
    updateExportFolioCount();
    return;
  }
  box.innerHTML = lista.map((r) => {
    const id = reporteExportId(r);
    const meta = [r.usuario, r.colonia_comunidad].filter(Boolean).join(' · ');
    return `
      <label class="export-folio-item">
        <input type="checkbox" class="export-folio-check" value="${esc(id)}" ${exportFolioSelected.has(id) ? 'checked' : ''}>
        <span class="export-folio-code">${esc(r.folio || 'S/F')}</span>
        <span class="export-folio-meta">${esc(meta)}</span>
      </label>
    `;
  }).join('');
  updateExportFolioCount();
}

async function openExportFoliosStep() {
  exportFolioSource = await getReportesParaExportar();
  exportFolioSelected = new Set();
  if ($('exportFolioBuscar')) $('exportFolioBuscar').value = '';
  $('exportFolioError')?.classList.add('hidden');
  $('exportPdfChoice')?.classList.add('hidden');
  $('exportPdfFolios')?.classList.remove('hidden');
  renderExportFolioList();
  $('exportFolioBuscar')?.focus();
}

function restaurarVistaImpresion() {
  if (vistaActual === 'solicitudes') {
    renderPrintDocument(allReportes);
  } else {
    renderPrintDocument(lastFilteredReportes);
  }
}

function imprimirReportes(reportes, includeSolicitudes) {
  renderPrintDocument(reportes, {
    includeSolicitudes,
    updateScreenStats: false,
  });
  const onAfter = () => {
    window.removeEventListener('afterprint', onAfter);
    restaurarVistaImpresion();
  };
  window.addEventListener('afterprint', onAfter);
  setTimeout(() => window.print(), 50);
}

async function exportarTodosLosReportes() {
  closeExportPdfModal();
  imprimirReportes(await getReportesParaExportar(), true);
}

function exportarFoliosSeleccionados() {
  const picked = exportFolioSource.filter((r) => exportFolioSelected.has(reporteExportId(r)));
  if (!picked.length) {
    $('exportFolioError')?.classList.remove('hidden');
    return;
  }
  closeExportPdfModal();
  imprimirReportes(picked, false);
}

/* --------------------------------------------------------------------------
   VISTA DE SOLICITUDES DE LÁMPARAS
   -------------------------------------------------------------------------- */
const PENCIL_SOL_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 20h9"></path>
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
  </svg>
`;

function renderSolicitudesTable(lista, meta = {}) {
  const tbody = $('solicitudesTableBody');
  if (!tbody) return;

  const pageData = meta.paged ? lista : paginator.getCurrentSlice(lista);
  const totalLista = meta.paged ? meta.total : lista.length;

  if (pageData.length === 0) {
    const hasQuery = ($('searchInput')?.value || '').trim();
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="table-empty-row">
          ${hasQuery ? 'No se encontraron solicitudes con esa búsqueda.' : 'No hay solicitudes de instalación de lámparas registradas.'}
        </td>
      </tr>
    `;
    paginator.update(totalLista);
    return;
  }

  tbody.innerHTML = pageData.map((s) => {
    const fechaFmt = fd(s.fecha_solicitud) || '—';
    const statusGroup = (() => {
      const v = String(s.estatus || '').trim().toLowerCase();
      if (v === 'atendido' || v === 'atendida') return 'atendido';
      if (v === 'urgente') return 'urgente';
      if (v === 'pendiente') return 'pendiente';
      return 'espera';
    })();
    return `
      <tr>
        <td class="td-datetime">${fechaFmt}</td>
        <td class="td-clip" title="${esc(s.nombre_solicitante || '')}"><strong>${esc(s.nombre_solicitante || '—')}</strong></td>
        <td class="td-clip" title="${esc(s.tipo_localidad || '')}">${esc(s.tipo_localidad || '—')}</td>
        <td class="td-center"><strong>${s.cantidad_lamparas || 1}</strong></td>
        <td><span class="badge-status badge-status-${statusGroup}">${esc(s.estatus || 'En espera')}</span></td>
        <td class="td-clip" title="${esc(s.descripcion || '')}">${esc(s.descripcion || '—')}</td>
        <td class="td-clip" title="${esc(s.observaciones || '')}">${esc(s.observaciones || '—')}</td>
        <td class="td-center">
          <div class="table-actions">
            <button type="button" class="btn-icon-action" data-detalle-sol="${esc(s.id)}" title="Ver detalle de la solicitud" aria-label="Ver detalle de la solicitud">${EYE_ICON}</button>
            <a class="btn-icon-action" href="solicitudes-lamparas.html?id=${encodeURIComponent(s.id)}" title="Editar solicitud" aria-label="Editar solicitud">${PENCIL_SOL_ICON}</a>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-detalle-sol]').forEach((btn) => {
    btn.onclick = () => openDetalleSolicitud(btn.getAttribute('data-detalle-sol'));
  });

  paginator.update(totalLista);
}

async function openDetalleSolicitud(id) {
  const content = $('modalDetalleSolicitudContent');
  if (!id || !content) return;
  let s = allSolicitudes.find((item) => item.id === id) || null;
  if (!s) {
    try {
      s = await getSolicitudLamparaById(id);
    } catch (err) {
      console.error('No se pudo abrir el detalle de la solicitud:', err);
      return;
    }
  }
  if (!s) return;
  const fecha = fd(s.fecha_solicitud) || '—';
  const rows = [
    ['Solicitante', s.nombre_solicitante || '—'],
    ['Teléfono', s.telefono || '—'],
    ['Fecha', fecha],
    ['Tipo de localidad', s.tipo_localidad || '—'],
    ['Colonia o comunidad', s.colonia_comunidad || '—'],
    ['Lámparas', String(s.cantidad_lamparas || 1)],
    ['Estatus', s.estatus || 'En espera'],
    ['Descripción', s.descripcion || '—'],
    ['Observaciones', s.observaciones || '—'],
  ];
  content.innerHTML = rows.map(([label, value]) => `
    <div class="detail-item">
      <span class="detail-label">${esc(label)}</span>
      <span class="detail-value">${esc(value)}</span>
    </div>
  `).join('');
  $('modalDetalleSolicitud')?.classList.remove('hidden');
}

/* --------------------------------------------------------------------------
   ALTERNAR ENTRE VISTA DE REPORTES Y SOLICITUDES
   -------------------------------------------------------------------------- */
function pintarTableroReportes() {
  const atendidos = kpiReportes.atendidos;
  if ($('lblKpiTotal')) $('lblKpiTotal').textContent = String(kpiReportes.total);
  if ($('lblAtendidos')) $('lblAtendidos').textContent = String(atendidos);
  if ($('lblPendientes')) $('lblPendientes').textContent = String(Math.max(0, kpiReportes.total - atendidos));
}

function activarVistaReportes() {
  vistaActual = 'reportes';

  $('vistaReportes')?.classList.remove('hidden');
  $('vistaSolicitudes')?.classList.add('hidden');

  const filterEl = $('filterEstatus');
  if (filterEl) filterEl.style.display = '';
  const pillEl = $('pillLamparas');
  if (pillEl) pillEl.style.display = '';

  const lbl = $('lblToggleVista');
  if (lbl) lbl.textContent = 'Solicitudes';
  if ($('pageViewTitle')) $('pageViewTitle').textContent = 'Registro de Reportes';
  if ($('pageViewDesc')) $('pageViewDesc').textContent = 'Consulta y administra los reportes de alumbrado público';
  $('dashKpis')?.classList.remove('hidden');
  pintarTableroReportes();

  paginator.resetPage();
  applyFilterAndRender();
}

async function activarVistaSolicitudes() {
  vistaActual = 'solicitudes';

  $('vistaReportes')?.classList.add('hidden');
  $('vistaSolicitudes')?.classList.remove('hidden');

  const filterEl = $('filterEstatus');
  if (filterEl) filterEl.style.display = 'none';
  const pillEl = $('pillLamparas');
  if (pillEl) pillEl.style.display = 'none';

  const lbl = $('lblToggleVista');
  if (lbl) lbl.textContent = 'Reportes';
  if ($('pageViewTitle')) $('pageViewTitle').textContent = 'Solicitudes de instalación de lámparas';
  if ($('pageViewDesc')) $('pageViewDesc').textContent = 'Consulta de solicitudes de instalación de nuevas lámparas.';
  $('dashKpis')?.classList.add('hidden');

  if ($('lblTotal')) $('lblTotal').textContent = '...';
  await cargarListado({ reset: true });
}

/* --------------------------------------------------------------------------
   Filtros y búsqueda en tiempo real
   -------------------------------------------------------------------------- */
async function cargarListado({ reset = false } = {}) {
  if (reset) paginator.resetPage();
  const token = ++cargaToken;
  const limit = paginator.getRowsPerPage();
  const offset = (paginator.currentPage - 1) * limit;
  const texto = ($('searchInput')?.value || '').trim();
  try {
    if (vistaActual === 'solicitudes') {
      const page = await listSolicitudesPage({ texto, limit, offset });
      if (token !== cargaToken) return;
      allSolicitudes = page.rows || [];
      if ($('lblTotal')) $('lblTotal').textContent = page.total;
      renderSolicitudesTable(allSolicitudes, { paged: true, total: page.total });
      return;
    }
    const estatus = $('filterEstatus')?.value || 'sin_atender';
    const page = await listReportesPage({ estatus, texto, limit, offset });
    if (token !== cargaToken) return;
    renderTable(page.rows, {
      paged: true,
      total: page.total,
      lamparas: Number(page.stats?.lamparas || 0),
    });
  } catch (err) {
    console.error('Error al cargar la página:', err);
  }
}

function applyFilterAndRender() {
  if (busquedaAvanzadaActiva && vistaActual !== 'solicitudes') {
    filtrarReportesEnMemoria();
    return;
  }
  cargarListado({ reset: true });
}

function filtrarReportesEnMemoria() {
  const query = ($('searchInput')?.value || '').trim().toLowerCase();
  const filtro = $('filterEstatus')?.value || 'sin_atender';

  let filtered = allReportes;
  if (busquedaAvanzadaActiva) {
    const orden = new Map(ordenBusqueda.map((id, index) => [id, index]));
    filtered = allReportes
      .filter((r) => orden.has(r.id))
      .map((r) => ({ ...r, _busquedaNota: notasBusqueda.get(r.id) || '' }));
    filtered.sort((a, b) => orden.get(a.id) - orden.get(b.id));
  } else {
    filtered = allReportes.filter((r) => {
      const atendido = isAtendido(r.estatus);
      if (filtro === 'atendido') return atendido;
      return !atendido;
    });
  }

  if (query) {
    filtered = filtered.filter((r) => {
      return [
        r.folio, r.usuario, r.atendio, r.direccion,
        r.colonia_comunidad, r.tipo_localidad, r.tipo_falla, r.tipo_lampara,
        r.referencias, r.entre_calles, r.observaciones, r.telefono,
        r.estatus
      ].some((v) => (v || '').toLowerCase().includes(query));
    });
  }

  if (!busquedaAvanzadaActiva) sortReportesByHierarchy(filtered);

  paginator.resetPage();
  renderTable(filtered);
  renderPrintDocument(filtered);
  pintarTableroReportes();
}

/* --------------------------------------------------------------------------
   GENERAR INFORME ESTADÍSTICO
   -------------------------------------------------------------------------- */
function openModalInforme() {
  const hoy = new Date();
  const primerDia = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  const toLocalIso = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const ini = $('informeFechaInicio');
  const fin = $('informeFechaFin');
  if (ini) ini.value = toLocalIso(primerDia);
  if (fin) fin.value = toLocalIso(hoy);
  $('modalGenerarInforme')?.classList.remove('hidden');
}

function closeModalInforme() {
  $('modalGenerarInforme')?.classList.add('hidden');
}

function closeTipoReporteModal() {
  $('modalTipoReporte')?.classList.add('hidden');
}

function generarInforme() {
  const fechaIni = $('informeFechaInicio')?.value;
  const fechaFin = $('informeFechaFin')?.value;
  if (!fechaIni || !fechaFin) {
    alert('Por favor selecciona las fechas de inicio y fin.');
    return;
  }
  if (fechaIni > fechaFin) {
    alert('La fecha de inicio no puede ser mayor que la fecha de fin.');
    return;
  }

  // Guardar parámetros de filtro para la vista del informe
  try {
    sessionStorage.setItem('informe_filtro', JSON.stringify({ fechaIni, fechaFin }));
  } catch (e) {
    console.warn('Error al guardar en sessionStorage:', e);
  }

  closeModalInforme();

  // Intentar abrir en pestaña nueva; si Tauri WebView2 lo bloquea, navegar directamente
  try {
    const win = window.open('informe-estadistico.html', '_blank');
    if (!win || win.closed || typeof win.closed === 'undefined') {
      window.location.href = 'informe-estadistico.html';
    }
  } catch {
    window.location.href = 'informe-estadistico.html';
  }
}



/* --------------------------------------------------------------------------
   Inicialización
   -------------------------------------------------------------------------- */
window.addEventListener('DOMContentLoaded', async () => {
  try {
    await initDatabase();
  } catch (err) {
    console.warn('Error al conectar base de datos:', err);
  }

  const hoy = new Date();
  hoy.setMinutes(hoy.getMinutes() - hoy.getTimezoneOffset());
  const todayIso = hoy.toISOString().slice(0, 10);

  // Sincronizar días festivos oficiales y asuetos municipales en BD
  try {
    await syncOfficialHolidays();
  } catch (err) {
    console.warn('Error al sincronizar días oficiales:', err);
  }

  try {
    currentHolidaysSet = await getActiveHolidaysSet();
  } catch (err) {
    console.warn('Error al obtener días festivos activos:', err);
    currentHolidaysSet = new Set();
  }

  try {
    kpiReportes = await resumenReportes();
  } catch (err) {
    console.error('Error al contar reportes:', err);
    kpiReportes = { total: 0, atendidos: 0 };
  }
  pintarTableroReportes();
  await cargarListado();
  attachInputNormalizers(document);

  $('searchInput')?.addEventListener('input', applyFilterAndRender);
  $('filterEstatus')?.addEventListener('change', applyFilterAndRender);

  const limpiarBusquedaAvanzada = () => {
    busquedaAvanzadaActiva = false;
    ordenBusqueda = [];
    notasBusqueda = new Map();
    busquedaMensajeVacio = '';
    if ($('busquedaAvanzadaEstado')) $('busquedaAvanzadaEstado').textContent = '';
    applyFilterAndRender();
  };

  const mostrarReportes = () => {
    if (vistaActual === 'reportes') return;
    vistaActual = 'reportes';
    $('vistaReportes')?.classList.remove('hidden');
    $('vistaSolicitudes')?.classList.add('hidden');
    if ($('filterEstatus')) $('filterEstatus').style.display = '';
    if ($('pillLamparas')) $('pillLamparas').style.display = '';
    if ($('lblToggleVista')) $('lblToggleVista').textContent = 'Solicitudes';
    if ($('pageViewTitle')) $('pageViewTitle').textContent = 'Registro de Reportes';
    pintarTableroReportes();
  };

  $('btnBusquedaAvanzada')?.addEventListener('click', () => {
    if (!isAdmin()) return;
    $('panelBusquedaAvanzada')?.classList.toggle('hidden');
    if (!$('panelBusquedaAvanzada')?.classList.contains('hidden')) {
      $('busquedaDescripcion')?.focus();
    }
  });

  $('btnLimpiarBusquedaAvanzada')?.addEventListener('click', () => {
    if ($('busquedaDescripcion')) $('busquedaDescripcion').value = '';
    if ($('busquedaMaps')) $('busquedaMaps').value = '';
    limpiarBusquedaAvanzada();
  });

  $('btnAplicarBusquedaAvanzada')?.addEventListener('click', async () => {
    if (!isAdmin()) return;
    const descripcion = $('busquedaDescripcion')?.value || '';
    const enlace = $('busquedaMaps')?.value || '';
    if (!descripcion.trim() && !enlace.trim()) {
      if ($('busquedaAvanzadaEstado')) {
        $('busquedaAvanzadaEstado').textContent = 'Escribe una descripción o pega un enlace de Maps.';
      }
      return;
    }
    const btn = $('btnAplicarBusquedaAvanzada');
    if (btn) btn.disabled = true;
    mostrarReportes();
    if (!allReportes.length) {
      try { allReportes = await getAllReportes(); } catch { allReportes = []; }
    }
    if (!atencionesPorFolio || atencionesPorFolio.size === 0) {
      try { atencionesPorFolio = await getAtencionesParaImpresion(); } catch { atencionesPorFolio = new Map(); }
    }
    busquedaAvanzadaActiva = true;
    ordenBusqueda = [];
    notasBusqueda = new Map();
    busquedaMensajeVacio = 'Buscando en todos los reportes...';
    if ($('busquedaAvanzadaEstado')) $('busquedaAvanzadaEstado').textContent = 'Buscando en todos los reportes...';
    applyFilterAndRender();
    try {
      const resultado = await buscarReportesProfundo({
        descripcion,
        enlace,
        reportes: allReportes,
        atencionesPorFolio,
        onStatus: (texto) => {
          busquedaMensajeVacio = texto;
          if ($('busquedaAvanzadaEstado')) $('busquedaAvanzadaEstado').textContent = texto;
          if (!ordenBusqueda.length) applyFilterAndRender();
        },
      });
      ordenBusqueda = resultado.ids;
      notasBusqueda = resultado.notas;
      busquedaMensajeVacio = resultado.vacio;
      if ($('busquedaAvanzadaEstado')) $('busquedaAvanzadaEstado').textContent = resultado.mensaje;
    } catch (err) {
      console.error('[busqueda avanzada]', err);
      ordenBusqueda = [];
      busquedaMensajeVacio = 'No se pudo completar la búsqueda.';
      if ($('busquedaAvanzadaEstado')) {
        $('busquedaAvanzadaEstado').textContent = 'No se pudo completar la búsqueda. Revisa la conexión e inténtalo de nuevo.';
      }
    } finally {
      if (btn) btn.disabled = false;
      applyFilterAndRender();
    }
  });

  onAdminChange((activo) => {
    if (!activo) {
      $('panelBusquedaAvanzada')?.classList.add('hidden');
      if (busquedaAvanzadaActiva) limpiarBusquedaAvanzada();
    }
  });

  $('modalAtendidoNo')?.addEventListener('click', closeAttendModal);
  $('modalAtendidoSi')?.addEventListener('click', onConfirmAtendidoSi);
  $('btnSoloTerminado')?.addEventListener('click', finalizarSoloTerminado);
  $('btnAnadirEvidencia')?.addEventListener('click', finalizarYAnadirEvidencia);

  $('btnCerrarDetalle')?.addEventListener('click', closeDetalleModal);
  $('btnCerrarDetalleX')?.addEventListener('click', closeDetalleModal);
  const closeDetalleSolicitud = () => $('modalDetalleSolicitud')?.classList.add('hidden');
  $('btnCerrarDetalleSol')?.addEventListener('click', closeDetalleSolicitud);
  $('btnCerrarDetalleSolX')?.addEventListener('click', closeDetalleSolicitud);
  $('btnAgregarAtencion')?.addEventListener('click', () => {
    const url = atencionesUrl('atencion.html');
    if (url) window.location.href = url;
  });
  $('btnVerAtenciones')?.addEventListener('click', () => {
    const url = atencionesUrl('atenciones.html');
    if (url) window.location.href = url;
  });

  $('modalAtendido')?.addEventListener('click', (e) => {
    if (e.target === $('modalAtendido')) closeAttendModal();
  });
  $('modalOpcionesAtendido')?.addEventListener('click', (e) => {
    if (e.target === $('modalOpcionesAtendido')) closeOpcionesModal();
  });
  $('modalDetalleReporte')?.addEventListener('click', (e) => {
    if (e.target === $('modalDetalleReporte')) closeDetalleModal();
  });

  $('btnNuevoReporte')?.addEventListener('click', () => {
    $('modalTipoReporte')?.classList.remove('hidden');
  });

  // Botón para alternar entre vista de Reportes y Solicitudes
  $('btnToggleVista')?.addEventListener('click', () => {
    if (vistaActual === 'reportes') {
      activarVistaSolicitudes();
    } else {
      activarVistaReportes();
    }
  });

  $('btnTipoReporteFalla')?.addEventListener('click', () => {
    window.location.href = 'reportes.html';
  });
  $('btnTipoSolicitudLampara')?.addEventListener('click', () => {
    window.location.href = 'solicitudes-lamparas.html';
  });
  $('btnCerrarTipoReporteX')?.addEventListener('click', closeTipoReporteModal);
  $('modalTipoReporte')?.addEventListener('click', (e) => {
    if (e.target === $('modalTipoReporte')) closeTipoReporteModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('modalAtendido')?.classList.contains('hidden')) closeAttendModal();
      if (!$('modalOpcionesAtendido')?.classList.contains('hidden')) closeOpcionesModal();
      if (!$('modalDetalleReporte')?.classList.contains('hidden')) closeDetalleModal();
      if (!$('modalTipoReporte')?.classList.contains('hidden')) closeTipoReporteModal();
      if (!$('modalExportPdf')?.classList.contains('hidden')) closeExportPdfModal();
    }
  });

  $('btnExportPdf')?.addEventListener('click', openExportPdfModal);
  $('btnCerrarExportPdfX')?.addEventListener('click', closeExportPdfModal);
  $('btnExportTodos')?.addEventListener('click', exportarTodosLosReportes);
  $('btnExportCiertos')?.addEventListener('click', openExportFoliosStep);
  $('btnExportFoliosVolver')?.addEventListener('click', () => {
    $('exportFolioError')?.classList.add('hidden');
    $('exportPdfFolios')?.classList.add('hidden');
    $('exportPdfChoice')?.classList.remove('hidden');
  });
  $('btnExportFoliosConfirmar')?.addEventListener('click', exportarFoliosSeleccionados);
  $('exportFolioBuscar')?.addEventListener('input', renderExportFolioList);
  $('exportFolioSelectAll')?.addEventListener('change', (e) => {
    const marcar = e.target.checked;
    foliosVisiblesParaExportar().forEach((r) => {
      const id = reporteExportId(r);
      if (marcar) exportFolioSelected.add(id);
      else exportFolioSelected.delete(id);
    });
    $('exportFolioError')?.classList.add('hidden');
    renderExportFolioList();
  });
  $('exportFolioList')?.addEventListener('change', (e) => {
    const input = e.target.closest('.export-folio-check');
    if (!input) return;
    if (input.checked) exportFolioSelected.add(input.value);
    else exportFolioSelected.delete(input.value);
    $('exportFolioError')?.classList.add('hidden');
    updateExportFolioCount();
    const lista = foliosVisiblesParaExportar();
    const selectAll = $('exportFolioSelectAll');
    if (selectAll) {
      selectAll.checked = lista.length > 0 && lista.every((r) => exportFolioSelected.has(reporteExportId(r)));
      selectAll.indeterminate = !selectAll.checked && lista.some((r) => exportFolioSelected.has(reporteExportId(r)));
    }
  });
  $('modalExportPdf')?.addEventListener('click', (e) => {
    if (e.target === $('modalExportPdf')) closeExportPdfModal();
  });

  // Botón: Generar informe estadístico
  $('btnGenerarInforme')?.addEventListener('click', openModalInforme);
  $('btnCerrarInformeX')?.addEventListener('click', closeModalInforme);
  $('btnCancelarInforme')?.addEventListener('click', closeModalInforme);
  $('btnConfirmarInforme')?.addEventListener('click', generarInforme);
  $('modalGenerarInforme')?.addEventListener('click', (e) => {
    if (e.target === $('modalGenerarInforme')) closeModalInforme();
  });

  // Sidebar: Google Sheets → navega a personal.html
  $('btnSidebarGoogleSheets')?.addEventListener('click', () => {
    window.location.href = 'personal.html';
  });

  // Reintento automático de sincronización al volver internet
  window.addEventListener('online', () => {
    console.info('[registros-reportes] Conexión restaurada, procesando cola de reportes...');
    processSyncQueue('reportes');
  });

  // Toggle de submenú Herramientas en barra lateral: navegar a herramientas.html
  // (el toggle lo maneja herramientas.html con su script inline)
});


