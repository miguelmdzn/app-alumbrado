/**
 * ============================================================================
 * BITÁCORA DIARIA DE REPORTES - REGISTRO DE EVIDENCIAS (registros.js)
 * ============================================================================
 * - Vista en pantalla: Tabla de registros con icono de Google Maps.
 * - Vista de exportación: Bitácora oficial idéntica al diseño aprobado
 *   (Encabezado institucional, 3 KPIs, tarjetas azul marino con QR bajo
 *   coordenadas y fotografías lado a lado, firmas de cierre).
 * ============================================================================
 */

import {
  initDatabase,
  getEvidenciaById,
  deleteEvidencia,
  listEvidenciasPage,
  listEvidenciasMatching,
  loadMetadatos,
  openEvidenciasFolder,
  getAllPersonal,
  getFullName,
} from './db.js';

import { attachInputNormalizers } from './normalizer.js';
import { TablePaginator } from './table-pagination.js';

const $ = (id) => document.getElementById(id);

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;'
  }[c]));

const fd = (s) => (s ? s.split('-').reverse().join('/') : '');

const PENCIL_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 20h9"></path>
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
  </svg>
`;

const EYE_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
    <circle cx="12" cy="12" r="3"></circle>
  </svg>
`;

const TRASH_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="3 6 5 6 21 6"></polyline>
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
    <line x1="10" y1="11" x2="10" y2="17"></line>
    <line x1="14" y1="11" x2="14" y2="17"></line>
  </svg>
`;

// Estado en memoria
let allRecords = [];
let lastFilteredRecords = [];
let personalMap = new Map();
let metadata = {
  fecha: '',
  area: 'Alumbrado Público',
  elab: '',
  reviso: ''
};

const paginator = new TablePaginator({
  containerId: 'tablePagination',
  onPageChange: () => { cargarEvidencias(); },
  storageKey: 'paginator_evidencias',
});

function formatAtendioDisplay(atendioRaw) {
  if (!atendioRaw) return '';
  const tokens = String(atendioRaw).split(',').map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) return '';
  const names = tokens.map((tok) => {
    const p = personalMap.get(tok);
    if (p) {
      const full = getFullName(p);
      if (full) return full;
    }
    return tok;
  });
  return names.join(', ');
}

/* --------------------------------------------------------------------------
   Generador de Códigos QR para la Bitácora Oficial de Impresión
   -------------------------------------------------------------------------- */
function generateQrDataUrl(targetUrl) {
  if (!targetUrl || typeof window.qrcode === 'undefined') return '';
  try {
    const q = window.qrcode(0, 'M');
    q.addData(targetUrl);
    q.make();
    return q.createDataURL(5, 1);
  } catch (e) {
    try {
      const q = window.qrcode(0, 'L');
      q.addData(targetUrl);
      q.make();
      return q.createDataURL(5, 1);
    } catch (err) {
      console.warn('Error al generar código QR para bitácora:', err);
      return '';
    }
  }
}

/* --------------------------------------------------------------------------
   VISTA DE PANTALLA: RENDERIZADO DE LA TABLA DE REGISTROS
   -------------------------------------------------------------------------- */
function renderTable(records, meta = {}) {
  const tbody = $('recordsTableBody');
  if (!tbody) return;

  lastFilteredRecords = records;
  const pageData = meta.paged ? records : paginator.getCurrentSlice(records);
  const totalLista = meta.paged ? meta.total : records.length;
  if (meta.paged) {
    const atendidos = Number(meta.atendidos || 0);
    if ($('lblTotal')) $('lblTotal').textContent = totalLista;
    if ($('lblAtendidos')) $('lblAtendidos').textContent = atendidos;
    if ($('lblPendientes')) $('lblPendientes').textContent = Math.max(0, totalLista - atendidos);
  }

  if (pageData.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="table-empty-row">
          No se encontraron registros de evidencias en la base de datos.
        </td>
      </tr>
    `;
    paginator.update(totalLista);
    return;
  }

  tbody.innerHTML = pageData.map((r) => {
    const mapsTarget = r.mapsUrl || (r.lat != null && r.lon != null ? `https://www.google.com/maps?q=${r.lat},${r.lon}` : '');

    const mapsIconHtml = mapsTarget
      ? `
        <a href="${esc(mapsTarget)}" target="_blank" rel="noopener noreferrer" class="maps-icon-link" title="Abrir ubicación en Google Maps">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
            <circle cx="12" cy="10" r="3"></circle>
          </svg>
        </a>
      `
      : `
        <span class="maps-icon-disabled" title="Sin enlace de Google Maps disponible">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
            <circle cx="12" cy="10" r="3"></circle>
          </svg>
        </span>
      `;

    const fechaFmt = fd(r.fecha);
    const horaFmt = r.hora || '';
    const latFmt = r.lat != null ? Number(r.lat).toFixed(6) : '—';
    const lonFmt = r.lon != null ? Number(r.lon).toFixed(6) : '—';

    return `
      <tr data-record-id="${r.id}">
        <td class="td-datetime">
          <div>${fechaFmt || '—'}</div>
          ${horaFmt ? `<div class="td-datetime-sub">${esc(horaFmt)} hrs</div>` : ''}
        </td>
        <td class="td-folio">${esc(r.folio || 'S/F')}</td>
        <td class="td-domicilio">${esc(r.ubicacion || '—')}</td>
        <td class="td-tipo">
          <span class="badge-tipo">${esc(r.tipo || 'General')}</span>
        </td>
        <td class="td-coord">${latFmt}</td>
        <td class="td-coord">${lonFmt}</td>
        <td class="td-center">${mapsIconHtml}</td>
        <td class="td-center">
          <div class="table-actions">
            <button type="button" class="btn-icon-action" data-ver="${esc(r.id)}" title="Ver detalle de la evidencia" aria-label="Ver detalle de la evidencia">${EYE_ICON}</button>
            <a class="btn-icon-action" href="index.html?edit=${encodeURIComponent(r.id)}" title="Editar evidencia" aria-label="Editar evidencia">${PENCIL_ICON}</a>
            <button type="button" class="btn-icon-action btn-icon-action-danger admin-only-delete" data-del="${esc(r.id)}" title="Eliminar evidencia" aria-label="Eliminar evidencia">${TRASH_ICON}</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  // Vincular eventos de "Ver" detalle
  tbody.querySelectorAll('[data-ver]').forEach((btn) => {
    btn.onclick = () => openDetalleEvidenciaModal(btn.dataset.ver);
  });

  // Vincular eventos de eliminación en tabla
  tbody.querySelectorAll('[data-del]').forEach((btn) => {
    btn.onclick = () => openEliminarEvidenciaModal(btn.dataset.del);
  });

  paginator.update(totalLista);
}

/* --------------------------------------------------------------------------
   Gestión de Modales de Evidencias (Detalle y Eliminación)
   -------------------------------------------------------------------------- */
let pendingDeleteEvidenciaId = null;

async function openDetalleEvidenciaModal(id) {
  let r = lastFilteredRecords.find((x) => x.id === id);
  try {
    const completo = await getEvidenciaById(id);
    if (completo) r = completo;
  } catch (err) {
    console.warn('No se pudo abrir el detalle:', err);
  }
  if (!r) return;

  const content = $('modalDetalleEvidenciaContent');
  if (!content) return;

  const atendioFmt = formatAtendioDisplay(r.atendio) || '—';
  const fechaFmt = fd(r.fecha) || '—';
  const horaFmt = r.hora ? `${r.hora} hrs` : '—';
  const coords = (r.lat != null && r.lon != null) ? `${r.lat}, ${r.lon}` : '—';
  const mapsLink = r.mapsUrl
    ? `<a href="${esc(r.mapsUrl)}" target="_blank" rel="noopener" style="color: var(--primary); font-weight: 600; text-decoration: underline;">Abrir en Google Maps</a>`
    : '—';

  let fotosHtml = '';
  const f1 = r.fotos?.[0];
  const f2 = r.fotos?.[1];
  if (f1 || f2) {
    fotosHtml = `
      <div class="detail-item" style="grid-column: span 2;">
        <span class="detail-label">Fotografías adjuntas:</span>
        <div style="display: flex; gap: 12px; margin-top: 8px; flex-wrap: wrap;">
          ${f1 ? `<div style="flex: 1; min-width: 180px;"><img src="${f1}" style="width: 100%; max-height: 220px; object-fit: cover; border-radius: 4px; border: 1px solid var(--border-line);" alt="Foto 1"></div>` : ''}
          ${f2 ? `<div style="flex: 1; min-width: 180px;"><img src="${f2}" style="width: 100%; max-height: 220px; object-fit: cover; border-radius: 4px; border: 1px solid var(--border-line);" alt="Foto 2"></div>` : ''}
        </div>
      </div>
    `;
  }

  content.innerHTML = `
    <div class="detail-item">
      <span class="detail-label">Folio:</span>
      <span class="detail-value"><strong>${esc(r.folio || 'S/F')}</strong></span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Folio de atención:</span>
      <span class="detail-value">${esc(r.folioAtencion || '—')}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Fecha y Hora:</span>
      <span class="detail-value">${fechaFmt} · ${horaFmt}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Solicitante:</span>
      <span class="detail-value">${esc(r.solicita || '—')}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Turno:</span>
      <span class="detail-value">${esc(r.turno || '—')}</span>
    </div>
    <div class="detail-item" style="grid-column: span 2;">
      <span class="detail-label">Personal que atendió:</span>
      <span class="detail-value"><strong>${esc(atendioFmt)}</strong></span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Tipo de reporte:</span>
      <span class="detail-value">${esc(r.tipo || '—')}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Estatus:</span>
      <span class="detail-value">${esc(r.estatus || 'Atendido')}</span>
    </div>
    <div class="detail-item" style="grid-column: span 2;">
      <span class="detail-label">Ubicación / Domicilio:</span>
      <span class="detail-value">${esc(r.ubicacion || '—')}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Coordenadas:</span>
      <span class="detail-value">${esc(coords)}</span>
    </div>
    <div class="detail-item">
      <span class="detail-label">Google Maps:</span>
      <span class="detail-value">${mapsLink}</span>
    </div>
    <div class="detail-item" style="grid-column: span 2;">
      <span class="detail-label">Acción realizada:</span>
      <span class="detail-value">${esc(r.accion || '—')}</span>
    </div>
    ${fotosHtml}
  `;

  $('modalDetalleEvidencia')?.classList.remove('hidden');
}

function closeDetalleEvidenciaModal() {
  $('modalDetalleEvidencia')?.classList.add('hidden');
}

function openEliminarEvidenciaModal(id) {
  pendingDeleteEvidenciaId = id;
  const r = lastFilteredRecords.find((x) => x.id === id);
  const folio = r?.folio || 'este reporte';
  if ($('modalEliminarEvidenciaTexto')) {
    $('modalEliminarEvidenciaTexto').textContent = `¿Estás seguro de que deseas eliminar la evidencia del folio "${folio}"?`;
  }
  $('modalEliminarEvidencia')?.classList.remove('hidden');
}

function closeEliminarEvidenciaModal() {
  pendingDeleteEvidenciaId = null;
  $('modalEliminarEvidencia')?.classList.add('hidden');
}

async function confirmEliminarEvidencia() {
  const id = pendingDeleteEvidenciaId;
  closeEliminarEvidenciaModal();
  if (!id) return;
  try {
    await deleteEvidencia(id);
    applyFilterAndRender();
  } catch (err) {
    console.error('Error al eliminar evidencia:', err);
  }
}

/* --------------------------------------------------------------------------
   VISTA DE IMPRESIÓN OFICIAL: RENDERIZADO DE LA BITÁCORA PDF (IMAGE 2)
   -------------------------------------------------------------------------- */
function renderCardBitacora(r, index) {
  const qrUrlTarget = r.mapsUrl || (r.lat != null && r.lon != null ? `https://www.google.com/maps?q=${r.lat},${r.lon}` : '');
  const qrDataUrl = qrUrlTarget ? generateQrDataUrl(qrUrlTarget) : '';

  // Bloque de geolocalización y código QR justo debajo de las coordenadas
  let geoBlockHtml = '';
  if (r.lat != null || r.mapsUrl) {
    geoBlockHtml = `
      <div class="geo-card-block">
        <div class="geo-card-coords">
          <div class="geo-line"><strong>Lat:</strong> ${r.lat != null ? Number(r.lat).toFixed(6) : '—'}</div>
          <div class="geo-line"><strong>Lon:</strong> ${r.lon != null ? Number(r.lon).toFixed(6) : '—'}</div>
          ${r.alt ? `<div class="geo-line"><strong>Alt:</strong> ${esc(r.alt)}</div>` : ''}
        </div>
        ${qrDataUrl ? `
        <div class="geo-qr-box">
          <img src="${qrDataUrl}" alt="Código QR de ubicación">
        </div>
        <div class="geo-scan-note">Escanee el QR para abrir el mapa</div>` : ''}
      </div>
    `;
  } else {
    geoBlockHtml = `
      <div class="geo-card-coords">
        <div class="geo-line">Sin geolocalización</div>
      </div>
    `;
  }

  // Fotos de evidencia
  const renderPhotoCell = (foto, num) => {
    if (foto) {
      return `
        <div class="photo-half">
          <img src="${foto}" alt="Foto ${num}">
        </div>
      `;
    }
    return `
      <div class="photo-half">
        <span class="photo-empty-caption">FOTO ${num}</span>
        <span class="photo-empty-sub">(sin fotografía)</span>
      </div>
    `;
  };

  const statusUpper = (r.estatus || 'ATENDIDO').toUpperCase();
  const fechaCompleta = `${fd(r.fecha)}${r.hora ? ' ' + esc(r.hora) : ''}`;

  return `
    <article class="report-card" data-report-id="${r.id}">
      <header class="card-top">
        <div class="card-folio-block">
          <span>N.° ${index}</span>
          <span>|</span>
          <span>FOLIO ${esc(r.folio)}</span>
        </div>
        <span class="card-status-text">${statusUpper}</span>
      </header>

      <div class="card-body-grid">
        <!-- Lado izquierdo: Datos y Geolocalización con QR -->
        <div class="card-left-pane">
          <!-- Fila 1 -->
          <div class="card-cell">
            <span class="cell-caption">FECHA Y HORA DE ATENCIÓN</span>
            <span class="cell-data">${fechaCompleta || '—'}</span>
          </div>
          <div class="card-cell">
            <span class="cell-caption">SOLICITA</span>
            <span class="cell-data">${esc(r.solicita) || '—'}</span>
          </div>

          <div class="card-cell card-cell-tipo">
            <span class="cell-caption">TIPO DE REPORTE</span>
            <span class="cell-data">${esc(r.tipo) || '—'}</span>
            <div class="cell-personal">
              <span class="cell-caption">ATENDIÓ</span>
              <span class="cell-data">${esc(formatAtendioDisplay(r.atendio)) || '—'}</span>
            </div>
            <div class="cell-personal">
              <span class="cell-caption">TURNO</span>
              <span class="cell-data">${esc(r.turno) || '—'}</span>
            </div>
          </div>
          <div class="card-cell">
            <span class="cell-caption">UBICACIÓN</span>
            <span class="cell-data">${esc(r.ubicacion) || '—'}</span>
            <div class="cell-personal">
              <span class="cell-caption">GEOLOCALIZACIÓN</span>
              ${geoBlockHtml}
            </div>
          </div>
        </div>

        <!-- Lado derecho: Fotografías -->
        <div class="card-right-pane">
          <span class="photos-caption">FOTOGRAFÍAS</span>
          <div class="photos-box-container">
            ${renderPhotoCell(r.fotos?.[0], 1)}
            ${renderPhotoCell(r.fotos?.[1], 2)}
          </div>
        </div>
      </div>
    </article>
  `;
}

function htmlPaginasEvidencia(records) {
  const paginas = [];
  let numero = 1;
  const hoja = (html) => `<div class="led-print-page">${html}<span class="led-print-num">${numero++}</span></div>`;
  const armar = (grupo, desde) => grupo.map((r, i) => renderCardBitacora(r, desde + i)).join('');
  paginas.push(hoja(armar(records.slice(0, 3), 1)));
  for (let i = 3; i < records.length; i += 4) {
    paginas.push(hoja(armar(records.slice(i, i + 4), i + 1)));
  }
  return paginas.join('');
}

function renderPrintBitacora(records, inicio, fin) {
  const listEl = $('list');
  if (!listEl) return;

  listEl.innerHTML = records.length
    ? htmlPaginasEvidencia(records)
    : `<div class="empty-state"><div class="empty-state-title">No hay reportes de evidencia en este periodo.</div></div>`;

  const total = records.length;
  const atendidos = records.filter((r) => (r.estatus || '').toLowerCase() === 'atendido').length;
  const pendientes = total - atendidos;
  if ($('kR')) $('kR').textContent = total;
  if ($('kA')) $('kA').textContent = atendidos;
  if ($('kP')) $('kP').textContent = pendientes;

  const periodo = inicio && fin
    ? (inicio === fin ? fd(inicio) : `${fd(inicio)} – ${fd(fin)}`)
    : (fd(metadata.fecha) || (records[0]?.fecha ? fd(records[0].fecha) : ''));
  const areaName = metadata.area || 'Alumbrado Público';

  if ($('topAreaText')) $('topAreaText').textContent = areaName.toUpperCase();
  if ($('topDateText')) $('topDateText').textContent = periodo || '--/--/----';
  if ($('docSubtitle')) $('docSubtitle').textContent = `${areaName} · Periodo: ${periodo || '—'}`;
  if ($('fElab')) $('fElab').textContent = metadata.elab || '—';
  if ($('fReviso')) $('fReviso').textContent = metadata.reviso || '—';
}

function openExportModal() {
  $('exportFechaError')?.classList.add('hidden');
  $('modalExportPdf')?.classList.remove('hidden');
  $('exportFechaInicio')?.focus();
}

function closeExportModal() {
  $('modalExportPdf')?.classList.add('hidden');
  $('exportFechaError')?.classList.add('hidden');
}

function showExportError(message) {
  const error = $('exportFechaError');
  if (!error) return;
  error.textContent = message;
  error.classList.remove('hidden');
}

async function exportarPorPeriodo(event) {
  event.preventDefault();
  const inicio = $('exportFechaInicio')?.value || '';
  const fin = $('exportFechaFin')?.value || '';
  if (!inicio || !fin) {
    showExportError('Indica la fecha de inicio y la fecha de fin.');
    return;
  }
  if (fin < inicio) {
    showExportError('La fecha de inicio no puede ser posterior a la fecha de fin.');
    return;
  }
  const btn = $('btnExportPdfConfirmar');
  if (btn) btn.disabled = true;
  try {
    const todas = await listEvidenciasMatching('');
    const lista = todas
      .filter((r) => r.fecha && r.fecha >= inicio && r.fecha <= fin)
      .sort((a, b) => String((a.fecha || '') + (a.hora || '')).localeCompare(String((b.fecha || '') + (b.hora || ''))));
    if (!lista.length) {
      showExportError('No hay evidencias en ese periodo.');
      return;
    }
    renderPrintBitacora(lista, inicio, fin);
    closeExportModal();
    setTimeout(() => window.print(), 50);
  } catch (err) {
    console.error(err);
    showExportError('No se pudo preparar el documento.');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* --------------------------------------------------------------------------
   Filtros y Búsqueda
   -------------------------------------------------------------------------- */
let cargaEvidencias = 0;

async function cargarEvidencias({ reset = false } = {}) {
  if (reset) paginator.resetPage();
  const token = ++cargaEvidencias;
  const limit = paginator.getRowsPerPage();
  const offset = (paginator.currentPage - 1) * limit;
  const texto = ($('searchInput')?.value || '').trim();
  try {
    const page = await listEvidenciasPage({ texto, limit, offset });
    if (token !== cargaEvidencias) return;
    renderTable(page.rows, {
      paged: true,
      total: page.total,
      atendidos: Number(page.stats?.atendidos || 0),
    });
  } catch (err) {
    console.error('Error al consultar evidencias:', err);
  }
}

function applyFilterAndRender() {
  cargarEvidencias({ reset: true });
}

/* --------------------------------------------------------------------------
   Inicialización de la Página
   -------------------------------------------------------------------------- */
window.addEventListener('DOMContentLoaded', async () => {
  try {
    await initDatabase();
  } catch (err) {
    console.warn('Error al conectar base de datos:', err);
  }

  // Cargar metadatos institucionales
  const loadedMeta = await loadMetadatos();
  if (loadedMeta) {
    metadata = { ...metadata, ...loadedMeta };
  }

  // Cargar catálogo de personal para resolver nombres
  try {
    const personalList = await getAllPersonal();
    personalMap = new Map((personalList || []).map((p) => [p.id, p]));
  } catch (err) {
    console.warn('Error al consultar personal:', err);
    personalMap = new Map();
  }

  await cargarEvidencias();
  attachInputNormalizers(document);

  // Búsqueda en vivo
  $('searchInput')?.addEventListener('input', applyFilterAndRender);

  $('btnExportPdf')?.addEventListener('click', openExportModal);
  $('btnCerrarExportPdfX')?.addEventListener('click', closeExportModal);
  $('btnExportPdfCancelar')?.addEventListener('click', closeExportModal);
  $('formExportPdf')?.addEventListener('submit', exportarPorPeriodo);
  $('exportFechaInicio')?.addEventListener('input', () => $('exportFechaError')?.classList.add('hidden'));
  $('exportFechaFin')?.addEventListener('input', () => $('exportFechaError')?.classList.add('hidden'));

  // Modales de detalle y confirmación de eliminación
  $('btnCerrarDetalleEvidenciaX')?.addEventListener('click', closeDetalleEvidenciaModal);
  $('btnCerrarDetalleEvidencia')?.addEventListener('click', closeDetalleEvidenciaModal);

  $('btnEliminarEvidenciaNo')?.addEventListener('click', closeEliminarEvidenciaModal);
  $('btnEliminarEvidenciaSi')?.addEventListener('click', confirmEliminarEvidencia);

  // Botón lateral: Google Sheets
  $('btnSidebarGoogleSheets')?.addEventListener('click', () => {
    window.location.href = 'personal.html?openSheets=1';
  });
});

