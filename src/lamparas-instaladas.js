/**
 * ============================================================================
 * LÁMPARAS LED INSTALADAS (lamparas-instaladas.js)
 * ============================================================================
 * Vista de tabla para el control de lámparas LED instaladas en campo.
 * Misma estética y comportamiento que las demás tablas (registros / reportes):
 * - Paginación automática y búsqueda en vivo.
 * - Enlace directo a Google Maps por coordenadas o URL.
 * - Modal de detalle con fotografías y datos completos.
 * - Navegación al formulario de captura y edición (nueva-lampara.html).
 * ============================================================================
 */

import {
  initDatabase,
  deleteLamparaInstalada,
  listLamparasPage,
  getAllLamparasInstaladas,
  getAllPersonal,
  getFullName,
  loadMetadatos,
} from './db.js';

import { attachInputNormalizers } from './normalizer.js';
import { TablePaginator } from './table-pagination.js';

const $ = (id) => document.getElementById(id);

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
  }[c]));

const fd = (s) => (s ? s.split('-').reverse().join('/') : '');

const EYE_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
    <circle cx="12" cy="12" r="3"></circle>
  </svg>
`;

const PENCIL_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 20h9"></path>
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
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

// Estado
let allRecords = [];
let lastFiltered = [];
let allPersonal = [];
let pendingDeleteId = null;
let toastTimeout = null;
let metadata = {
  area: 'Alumbrado Público',
};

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
      console.warn('Error al generar código QR:', err);
      return '';
    }
  }
}

/* --------------------------------------------------------------------------
   Paginador
   -------------------------------------------------------------------------- */
const paginator = new TablePaginator({
  containerId: 'tablePagination',
  onPageChange: () => { cargarLamparas(); },
  storageKey: 'paginator_lamparas_instaladas',
});

/* --------------------------------------------------------------------------
   Toast
   -------------------------------------------------------------------------- */
function showToast(type, message) {
  const toast = $('toastNotification');
  const msgEl = $('toastMessage');
  const iconEl = $('toastIcon');
  if (!toast || !msgEl || !iconEl) return;

  toast.className = `toast-notification toast-${type}`;
  msgEl.textContent = message;
  iconEl.innerHTML = type === 'success'
    ? `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#2E7D32" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`
    : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#C62828" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`;

  toast.classList.remove('hidden');
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.add('hidden'), 4500);
}

function resolvePersonalDisplay(rawTokens) {
  if (!rawTokens) return '—';
  const tokens = String(rawTokens).split(',').map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) return '—';
  return tokens.map((tok) => {
    const p = allPersonal.find((item) => item.id === tok);
    return p ? (getFullName(p) || tok) : tok;
  }).join(', ');
}

/* --------------------------------------------------------------------------
   Renderizado de Tabla
   -------------------------------------------------------------------------- */
function renderTable(records, meta = {}) {
  const tbody = $('lamparasTableBody');
  if (!tbody) return;

  lastFiltered = records;
  const pageData = meta.paged ? records : paginator.getCurrentSlice(records);
  const totalLista = meta.paged ? meta.total : records.length;

  if (pageData.length === 0) {
    tbody.innerHTML = `<tr><td colspan="10" class="table-empty-row">No se encontraron registros de lámparas instaladas.</td></tr>`;
    paginator.update(totalLista);
    return;
  }

  tbody.innerHTML = pageData.map((r) => {
    const mapsUrl = r.enlace_maps || (r.latitud != null && r.longitud != null
      ? `https://www.google.com/maps?q=${r.latitud},${r.longitud}`
      : '');

    const mapsIcon = mapsUrl
      ? `<a href="${esc(mapsUrl)}" target="_blank" rel="noopener noreferrer" class="maps-icon-link" title="Ver en Google Maps">
           <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
             <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
             <circle cx="12" cy="10" r="3"></circle>
           </svg>
         </a>`
      : `<span class="maps-icon-disabled" title="Sin enlace de Maps">
           <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
             <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
             <circle cx="12" cy="10" r="3"></circle>
           </svg>
         </span>`;

    const personalDisplay = resolvePersonalDisplay(r.personal_instalo);

    const coordsDisplay = (r.latitud != null && r.longitud != null)
      ? `${Number(r.latitud).toFixed(5)}, ${Number(r.longitud).toFixed(5)}`
      : (r.altitud ? esc(r.altitud) : '—');

    const numFotos = (r.foto1 ? 1 : 0) + (r.foto2 ? 1 : 0);
    const fotosBadge = numFotos > 0
      ? `<span class="badge-tipo" style="background:#e0f2fe;color:#0369a1;cursor:pointer;" data-ver="${esc(r.id)}" title="Ver fotografías">📷 ${numFotos} foto${numFotos > 1 ? 's' : ''}</span>`
      : '<span style="color:#94a3b8;">—</span>';

    return `
      <tr data-record-id="${r.id}">
        <td class="td-folio"><strong>${esc(r.folio || 'S/F')}</strong></td>
        <td>${esc(fd(r.fecha) || '—')}</td>
        <td>${r.hora ? `<span class="td-datetime-sub">${esc(r.hora)} hrs</span>` : '—'}</td>
        <td><span class="badge-tipo">${esc(r.tipo_lampara || 'LED')}</span></td>
        <td class="td-domicilio">${esc(r.ubicacion || '—')}</td>
        
        <td class="td-coord">${coordsDisplay}</td>
        <td class="td-center">${mapsIcon}</td>
        
        <td class="td-center">
          <div class="table-actions">
            <button type="button" class="btn-icon-action" data-ver="${esc(r.id)}" title="Ver detalle de la instalación">
              ${EYE_ICON}
            </button>
            <a class="btn-icon-action" href="nueva-lampara.html?edit=${encodeURIComponent(r.id)}" title="Editar instalación">
              ${PENCIL_ICON}
            </a>
            <button type="button" class="btn-icon-action btn-icon-action-danger admin-only-delete" data-del="${esc(r.id)}" title="Eliminar instalación">
              ${TRASH_ICON}
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-ver]').forEach((btn) => {
    btn.onclick = () => openDetalle(btn.dataset.ver);
  });
  tbody.querySelectorAll('[data-del]').forEach((btn) => {
    btn.onclick = () => openDeleteConfirm(btn.dataset.del);
  });

  paginator.update(totalLista);
}

/* --------------------------------------------------------------------------
   Filtro y Búsqueda
   -------------------------------------------------------------------------- */
let cargaLamparas = 0;

async function cargarLamparas({ reset = false } = {}) {
  if (reset) paginator.resetPage();
  const token = ++cargaLamparas;
  const limit = paginator.getRowsPerPage();
  const offset = (paginator.currentPage - 1) * limit;
  const texto = ($('searchInput')?.value || '').trim();
  const q = texto.toLowerCase();
  const idsPersonal = q
    ? allPersonal.filter((p) => (getFullName(p) || '').toLowerCase().includes(q)).map((p) => p.id)
    : [];
  try {
    const page = await listLamparasPage({ texto, idsPersonal, limit, offset });
    if (token !== cargaLamparas) return;
    allRecords = page.rows;
    renderTable(page.rows, { paged: true, total: page.total });
    if ($('lblTotalLamparas')) $('lblTotalLamparas').textContent = page.total;
  } catch (err) {
    console.error(err);
  }
}

function applyFilter() {
  cargarLamparas({ reset: true });
}

/* --------------------------------------------------------------------------
   Modal: Detalle
   -------------------------------------------------------------------------- */
function openDetalle(id) {
  const r = allRecords.find((item) => item.id === id);
  if (!r) return;

  const content = $('modalDetalleLamparaContent');
  if (!content) return;

  const personalDisplay = resolvePersonalDisplay(r.personal_instalo);
  const mapsUrl = r.enlace_maps || (r.latitud != null && r.longitud != null
    ? `https://www.google.com/maps?q=${r.latitud},${r.longitud}`
    : '');

  const fotoHtml = (f1, f2) => {
    if (!f1 && !f2) return '';
    return `
      <div class="detail-item detail-item-full">
        <span class="detail-label">Fotografías adjuntas</span>
        <div class="lampara-detalle-fotos">
          ${f1 ? `<img src="${f1}" alt="Fotografía 1 de la instalación">` : ''}
          ${f2 ? `<img src="${f2}" alt="Fotografía 2 de la instalación">` : ''}
        </div>
      </div>
    `;
  };

  const title = $('modalDetalleLamparaTitle');
  if (title) title.textContent = `Detalle de instalación · ${r.folio || 'S/F'}`;

  content.innerHTML = `
      <div class="detail-item"><span class="detail-label">Folio</span><span class="detail-value"><strong>${esc(r.folio || 'S/F')}</strong></span></div>
      <div class="detail-item"><span class="detail-label">Fecha y hora</span><span class="detail-value">${esc(fd(r.fecha) || '—')} ${r.hora ? `· ${esc(r.hora)} hrs` : ''}</span></div>
      <div class="detail-item"><span class="detail-label">Tipo de lámpara</span><span class="detail-value"><span class="badge-tipo">${esc(r.tipo_lampara || 'LED')}</span></span></div>
      <div class="detail-item"><span class="detail-label">Altitud</span><span class="detail-value">${esc(r.altitud || '—')}</span></div>
      <div class="detail-item detail-item-full"><span class="detail-label">Ubicación / domicilio</span><span class="detail-value">${esc(r.ubicacion || '—')}</span></div>
      <div class="detail-item"><span class="detail-label">Tipo de localidad</span><span class="detail-value">${esc(r.tipo_localidad || 'Cabecera municipal (Valle de Santiago)')}</span></div>
      <div class="detail-item"><span class="detail-label">Colonia o comunidad</span><span class="detail-value">${esc(r.colonia_comunidad || '—')}</span></div>
      <div class="detail-item detail-item-full"><span class="detail-label">Personal que la instaló</span><span class="detail-value"><strong>${esc(personalDisplay)}</strong></span></div>
      <div class="detail-item"><span class="detail-label">Latitud</span><span class="detail-value">${r.latitud != null ? esc(r.latitud) : '—'}</span></div>
      <div class="detail-item"><span class="detail-label">Longitud</span><span class="detail-value">${r.longitud != null ? esc(r.longitud) : '—'}</span></div>
      <div class="detail-item detail-item-full"><span class="detail-label">Enlace de Google Maps</span><span class="detail-value">${mapsUrl ? `<a href="${esc(mapsUrl)}" target="_blank" rel="noopener noreferrer">Abrir ubicación en Google Maps</a>` : '—'}</span></div>
      <div class="detail-item detail-item-full"><span class="detail-label">Observaciones</span><span class="detail-value">${esc(r.observaciones || '—')}</span></div>
      ${fotoHtml(r.foto1, r.foto2)}
  `;

  $('modalDetalleLampara').classList.remove('hidden');
}

function closeDetalle() {
  $('modalDetalleLampara').classList.add('hidden');
}

/* --------------------------------------------------------------------------
   Modal: Eliminar
   -------------------------------------------------------------------------- */
function openDeleteConfirm(id) {
  pendingDeleteId = id;
  $('modalEliminarLampara').classList.remove('hidden');
}

function closeDeleteConfirm() {
  pendingDeleteId = null;
  $('modalEliminarLampara').classList.add('hidden');
}

async function confirmDelete() {
  if (!pendingDeleteId) return;
  try {
    await deleteLamparaInstalada(pendingDeleteId);
    allRecords = allRecords.filter((r) => r.id !== pendingDeleteId);
    showToast('success', 'Registro de lámpara eliminado correctamente.');
    applyFilter();
  } catch (err) {
    console.error(err);
    showToast('error', 'No se pudo eliminar el registro.');
  }
  closeDeleteConfirm();
}

/* --------------------------------------------------------------------------
   Exportar / imprimir por periodo
   -------------------------------------------------------------------------- */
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

function renderPhotoCell(foto, num) {
  if (foto) {
    return `<div class="photo-half"><img src="${foto}" alt="Foto ${num}"></div>`;
  }
  return `
    <div class="photo-half">
      <span class="photo-empty-caption">FOTO ${num}</span>
      <span class="photo-empty-sub">(sin fotografía)</span>
    </div>
  `;
}

function renderCardLampara(r, index) {
  const mapsUrl = r.enlace_maps || (r.latitud != null && r.longitud != null
    ? `https://www.google.com/maps?q=${r.latitud},${r.longitud}`
    : '');
  const qrDataUrl = mapsUrl ? generateQrDataUrl(mapsUrl) : '';
  const fechaCompleta = `${fd(r.fecha)}${r.hora ? ' ' + esc(r.hora) : ''}`;
  const personalDisplay = resolvePersonalDisplay(r.personal_instalo);

  const geoBlockHtml = (r.latitud != null || mapsUrl)
    ? `
      <div class="geo-card-block">
        <div class="geo-card-coords">
          <div class="geo-line"><strong>Lat:</strong> ${r.latitud != null ? Number(r.latitud).toFixed(6) : '—'}</div>
          <div class="geo-line"><strong>Lon:</strong> ${r.longitud != null ? Number(r.longitud).toFixed(6) : '—'}</div>
          ${r.altitud ? `<div class="geo-line"><strong>Alt:</strong> ${esc(r.altitud)}</div>` : ''}
        </div>
        ${qrDataUrl ? `
        <div class="geo-qr-box">
          <img src="${qrDataUrl}" alt="Código QR de ubicación">
        </div>
        <div class="geo-scan-note">Escanee el QR para abrir el mapa</div>` : ''}
      </div>
    `
    : `<div class="geo-card-coords"><div class="geo-line">Sin geolocalización</div></div>`;

  return `
    <article class="report-card">
      <header class="card-top">
        <div class="card-folio-block">
          <span>N.° ${index}</span>
          <span>|</span>
          <span>FOLIO ${esc(r.folio || 'S/F')}</span>
        </div>
        <span class="card-status-text">${esc(r.tipo_lampara || 'LED')}</span>
      </header>
      <div class="card-body-grid">
        <div class="card-left-pane">
          <div class="card-cell">
            <span class="cell-caption">FECHA Y HORA DE INSTALACIÓN</span>
            <span class="cell-data">${fechaCompleta || '—'}</span>
          </div>
          <div class="card-cell">
            <span class="cell-caption">COLONIA O COMUNIDAD</span>
            <span class="cell-data">${esc(r.colonia_comunidad || r.tipo_localidad || '—')}</span>
          </div>
          <div class="card-cell card-cell-ubicacion">
            <div class="ubicacion-ancla">
              <span class="cell-caption">UBICACIÓN</span>
              <span class="cell-data">${esc(r.ubicacion || '—')}</span>
              <div class="cell-personal">
                <span class="cell-caption">PERSONAL QUE INSTALÓ</span>
                <span class="cell-data">${esc(personalDisplay)}</span>
              </div>
            </div>
          </div>
          <div class="card-cell">
            <span class="cell-caption">GEOLOCALIZACIÓN</span>
            ${geoBlockHtml}
          </div>
          <div class="card-cell">
            <span class="cell-caption">TIPO DE LOCALIDAD</span>
            <span class="cell-data">${esc(r.tipo_localidad || '—')}</span>
          </div>
        </div>
        <div class="card-right-pane">
          <span class="photos-caption">FOTOGRAFÍAS</span>
          <div class="photos-box-container">
            ${renderPhotoCell(r.foto1, 1)}
            ${renderPhotoCell(r.foto2, 2)}
          </div>
        </div>
      </div>
    </article>
  `;
}

function nombreTipo(r) {
  return String(r.tipo_lampara || '').replace(/\s+/g, ' ').trim() || 'Sin tipo';
}

function pintarResumenTipos(records) {
  const banner = $('kpiBanner');
  if (!banner) return;
  const conteo = new Map();
  records.forEach((r) => {
    const tipo = nombreTipo(r);
    conteo.set(tipo, (conteo.get(tipo) || 0) + 1);
  });
  const columnas = [
    ['Instalaciones', records.length],
    ...[...conteo.entries()].sort((a, b) => a[0].localeCompare(b[0], 'es')),
  ];
  banner.style.gridTemplateColumns = `repeat(${columnas.length}, minmax(0, 1fr))`;
  banner.innerHTML = columnas.map(([etiqueta, total]) => `
    <div class="kpi-column">
      <span class="kpi-number">${total}</span>
      <span class="kpi-label">${esc(etiqueta)}</span>
    </div>
  `).join('');
}

function htmlPaginasLamparas(records) {
  const paginas = [];
  let numero = 1;
  const armar = (grupo, desde) => grupo.map((r, i) => renderCardLampara(r, desde + i)).join('');
  const hoja = (html) => `<div class="led-print-page">${html}<span class="led-print-num">${numero++}</span></div>`;
  paginas.push(hoja(armar(records.slice(0, 3), 1)));
  for (let i = 3; i < records.length; i += 4) {
    paginas.push(hoja(armar(records.slice(i, i + 4), i + 1)));
  }
  return paginas.join('');
}

function renderPrintLamparas(records, inicio, fin) {
  const listEl = $('printList');
  if (!listEl) return;

  listEl.innerHTML = records.length
    ? htmlPaginasLamparas(records)
    : `<div class="empty-state"><div class="empty-state-title">No hay instalaciones de lámparas LED en este periodo.</div></div>`;

  pintarResumenTipos(records);

  const periodo = inicio === fin ? fd(inicio) : `${fd(inicio)} – ${fd(fin)}`;
  const areaName = metadata.area || 'Alumbrado Público';
  if ($('topAreaText')) $('topAreaText').textContent = areaName.toUpperCase();
  if ($('topDateText')) $('topDateText').textContent = periodo;
  if ($('docSubtitle')) $('docSubtitle').textContent = `${areaName} · Periodo: ${periodo}`;
}

function imprimirLamparas() {
  setTimeout(() => window.print(), 50);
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
    const todas = await getAllLamparasInstaladas();
    const lista = todas
      .filter((r) => r.fecha && r.fecha >= inicio && r.fecha <= fin)
      .sort((a, b) => String((a.fecha || '') + (a.hora || '')).localeCompare(String((b.fecha || '') + (b.hora || ''))));
    if (!lista.length) {
      showExportError('No hay instalaciones de lámparas LED en ese periodo.');
      return;
    }
    renderPrintLamparas(lista, inicio, fin);
    closeExportModal();
    imprimirLamparas();
  } catch (err) {
    console.error(err);
    showExportError('No se pudo preparar el documento.');
  } finally {
    if (btn) btn.disabled = false;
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

  // Cargar personal
  try {
    allPersonal = await getAllPersonal();
  } catch (err) {
    console.warn('Error al cargar personal:', err);
    allPersonal = [];
  }

  try {
    const loadedMeta = await loadMetadatos();
    if (loadedMeta) metadata = { ...metadata, ...loadedMeta };
  } catch (err) {
    console.warn('Error al cargar metadatos:', err);
  }

  try {
    await cargarLamparas();
  } catch (err) {
    console.error('Error al cargar lámparas instaladas:', err);
    allRecords = [];
  }

  attachInputNormalizers(document);

  // Búsqueda en vivo
  $('searchInput')?.addEventListener('input', applyFilter);

  $('btnExportPdf')?.addEventListener('click', openExportModal);
  $('btnCerrarExportPdfX')?.addEventListener('click', closeExportModal);
  $('btnExportPdfCancelar')?.addEventListener('click', closeExportModal);
  $('formExportPdf')?.addEventListener('submit', exportarPorPeriodo);
  $('exportFechaInicio')?.addEventListener('input', () => $('exportFechaError')?.classList.add('hidden'));
  $('exportFechaFin')?.addEventListener('input', () => $('exportFechaError')?.classList.add('hidden'));

  // Cerrar detalle
  $('btnCerrarDetalleLamparaX')?.addEventListener('click', closeDetalle);
  $('btnCerrarDetalleLampara')?.addEventListener('click', closeDetalle);

  $('btnEliminarLamparaNo')?.addEventListener('click', closeDeleteConfirm);
  $('btnEliminarLamparaSi')?.addEventListener('click', confirmDelete);

  // Toast close
  $('toastClose')?.addEventListener('click', () => {
    if (toastTimeout) clearTimeout(toastTimeout);
    $('toastNotification')?.classList.add('hidden');
  });

  // Toggle de submenú Herramientas en barra lateral
  $('btnToggleHerramientas')?.addEventListener('click', (e) => {
    e.preventDefault();
    const group = $('navGroupHerramientas');
    if (group) {
      const isOpen = group.classList.toggle('is-open');
      $('btnToggleHerramientas')?.setAttribute('aria-expanded', String(isOpen));
    }
  });

  // Google Sheets lateral
  $('btnSidebarGoogleSheets')?.addEventListener('click', () => {
    window.location.href = 'personal.html?openSheets=1';
  });
});
