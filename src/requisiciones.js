import { initDatabase, getAllRequisiciones, deleteRequisicion } from './db.js';
import { TablePaginator } from './table-pagination.js';

const $ = (id) => document.getElementById(id);

const EYE_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
    <circle cx="12" cy="12" r="3"></circle>
  </svg>`;

const PENCIL_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 20h9"></path>
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
  </svg>`;

const TRASH_ICON = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="3 6 5 6 21 6"></polyline>
    <path d="M19 6l-1 14H6L5 6"></path>
    <path d="M10 11v6M14 11v6"></path>
    <path d="M9 6V4h6v2"></path>
  </svg>`;

const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
}[c]));

function fechaCorta(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!match) return '—';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function dinero(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return '—';
  return `$${n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const paginator = new TablePaginator({
  containerId: 'tablePagination',
  onPageChange: () => pintar(),
  storageKey: 'paginator_requisiciones',
});

let todas = [];
let detalleId = '';

function coincide(fila, texto) {
  if (!texto) return true;
  const bolsa = [fila.proveedor, fila.no_partida, fila.no_prov, fila.objetivo, fila.elaboro, fila.lugar]
    .join(' ')
    .toLowerCase();
  return bolsa.includes(texto);
}

function visibles() {
  const texto = $('buscarRequi').value.trim().toLowerCase();
  return todas.filter((fila) => coincide(fila, texto));
}

function pintar() {
  const lista = visibles();
  $('lblTotalRequi').textContent = lista.length === 1 ? '1 requisición' : `${lista.length} requisiciones`;
  const pagina = paginator.getCurrentSlice(lista);
  if (pagina.length === 0) {
    $('tablaRequi').innerHTML = '<tr><td colspan="6" class="table-empty-row">No hay requisiciones. Agrega una nueva.</td></tr>';
    paginator.update(lista.length);
    return;
  }
  $('tablaRequi').innerHTML = pagina.map((fila) => `
    <tr>
      <td>${esc(fechaCorta(fila.fecha))}</td>
      <td>${esc(fila.proveedor || '—')}</td>
      <td>${esc(fila.no_partida || '—')}</td>
      <td class="td-clip" title="${esc(fila.objetivo || '')}">${esc(fila.objetivo || '—')}</td>
      <td>${esc(dinero(fila.total))}</td>
      <td class="td-center">
        <div class="table-actions">
          <button type="button" class="btn-icon-action" data-accion="ver" data-id="${esc(fila.id)}" title="Ver detalle" aria-label="Ver detalle">${EYE_ICON}</button>
          <a class="btn-icon-action" href="requi.html?id=${encodeURIComponent(fila.id)}" title="Editar" aria-label="Editar">${PENCIL_ICON}</a>
          <button type="button" class="btn-icon-action btn-icon-action-danger" data-accion="borrar" data-id="${esc(fila.id)}" title="Borrar" aria-label="Borrar">${TRASH_ICON}</button>
        </div>
      </td>
    </tr>
  `).join('');
  paginator.update(lista.length);
}

function lineaDetalle(etiqueta, valor) {
  return `<p><strong>${esc(etiqueta)}:</strong> ${esc(valor || '—')}</p>`;
}

function abrirDetalle(fila) {
  detalleId = fila.id;
  const partidas = (fila.lineas || []).filter((linea) =>
    [linea.cantidad, linea.unidad, linea.descripcion, linea.unitario, linea.importe]
      .some((parte) => String(parte || '').trim()));
  const tabla = partidas.length
    ? `<table class="records-table"><thead><tr><th>Cant.</th><th>Unidad</th><th>Descripción</th><th>P. unitario</th><th>Importe</th></tr></thead><tbody>
        ${partidas.map((linea) => `<tr>
          <td>${esc(linea.cantidad)}</td>
          <td>${esc(linea.unidad)}</td>
          <td>${esc(linea.descripcion)}</td>
          <td>${esc(linea.unitario)}</td>
          <td>${esc(linea.importe)}</td>
        </tr>`).join('')}
      </tbody></table>`
    : '<p>Sin partidas.</p>';
  $('detalleRequiCuerpo').innerHTML = [
    lineaDetalle('Fecha', fechaCorta(fila.fecha)),
    lineaDetalle('Proveedor', fila.proveedor),
    lineaDetalle('Dirección', fila.direccion),
    lineaDetalle('Lugar de entrega', fila.lugar),
    lineaDetalle('Aut. presupuestal', fila.aut_presupuestal),
    lineaDetalle('No. partida', fila.no_partida),
    lineaDetalle('No. prov. municipal', fila.no_prov),
    lineaDetalle('Objetivo', fila.objetivo),
    lineaDetalle('Elaboró', fila.elaboro),
    lineaDetalle('Autorizó departamento', fila.autorizo_dep),
    lineaDetalle('Autorizó adquisiciones', fila.autorizo_adq),
    lineaDetalle('DAP', fila.dap ? 'Sí' : 'No'),
    lineaDetalle('Subtotal', dinero(fila.subtotal)),
    lineaDetalle('IVA', dinero(fila.iva)),
    ...(fila.dap ? [] : [
      lineaDetalle('Ret ISR', dinero(fila.ret_isr)),
      lineaDetalle('Ret Cedular', dinero(fila.red_cedular)),
    ]),
    lineaDetalle('Total', dinero(fila.total)),
  ].join('') + tabla;
  $('btnEditarDetalle').href = `requi.html?id=${encodeURIComponent(fila.id)}`;
  $('modalDetalleRequi').classList.remove('hidden');
}

function cerrarDetalle() {
  detalleId = '';
  $('modalDetalleRequi').classList.add('hidden');
}

function aviso(tipo, mensaje) {
  const toast = $('toastNotification');
  $('toastMessage').textContent = mensaje;
  toast.className = `toast-notification toast-${tipo}`;
  clearTimeout(aviso._t);
  aviso._t = setTimeout(() => toast.classList.add('hidden'), 4200);
}

async function recargar() {
  todas = await getAllRequisiciones();
  pintar();
}

$('buscarRequi').addEventListener('input', () => {
  paginator.currentPage = 1;
  pintar();
});
$('toastClose')?.addEventListener('click', () => $('toastNotification').classList.add('hidden'));
$('btnCerrarDetalle')?.addEventListener('click', cerrarDetalle);
$('btnCerrarDetalleX')?.addEventListener('click', cerrarDetalle);

$('tablaRequi').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-id]');
  if (!btn) return;
  const fila = todas.find((item) => item.id === btn.getAttribute('data-id'));
  if (!fila) return;
  if (btn.getAttribute('data-accion') === 'ver') {
    abrirDetalle(fila);
    return;
  }
  if (btn.getAttribute('data-accion') !== 'borrar') return;
  const nombre = fila.proveedor || 'esta requisición';
  if (!window.confirm(`¿Borrar ${nombre}? Esta acción no se puede deshacer.`)) return;
  try {
    await deleteRequisicion(fila.id);
    if (detalleId === fila.id) cerrarDetalle();
    aviso('success', 'Requisición borrada.');
    await recargar();
  } catch (err) {
    aviso('error', err?.message || 'No se pudo borrar la requisición.');
  }
});

try {
  await initDatabase();
  await recargar();
} catch (err) {
  aviso('error', err?.message || 'No se pudieron cargar las requisiciones.');
}
