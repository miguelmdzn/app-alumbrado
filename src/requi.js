/**
 * Requisición de pago: se llena en pantalla y se imprime solo el texto,
 * en la posición del formato físico (21.4 cm × 28 cm).
 */

import { attachInputNormalizers } from './normalizer.js';
import { initDatabase, saveRequisicion, getRequisicionById } from './db.js';

const $ = (id) => document.getElementById(id);
const DRAFT_KEY = 'requi-borrador-v1';
const OFFSET_KEY = 'requi-ajuste-impresion';

const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
}[c]));

let lineSeq = 1;
let lineas = [];
let editingId = '';

function lineaVacia() {
  lineSeq += 1;
  return { id: lineSeq, cantidad: '', unidad: '', descripcion: '', unitario: '', importe: '' };
}

function hoyIso() {
  const hoy = new Date();
  const m = String(hoy.getMonth() + 1).padStart(2, '0');
  const d = String(hoy.getDate()).padStart(2, '0');
  return `${hoy.getFullYear()}-${m}-${d}`;
}

function fechaImpresa(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!match) return '';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function parseNum(value) {
  let text = String(value ?? '').trim().replace(/\$/g, '').replace(/\s/g, '');
  if (!text) return null;
  if (text.includes(',') && text.includes('.')) {
    text = text.lastIndexOf(',') > text.lastIndexOf('.')
      ? text.replace(/\./g, '').replace(',', '.')
      : text.replace(/,/g, '');
  } else if (text.includes(',')) {
    text = text.replace(',', '.');
  }
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function fmtCantidad(value) {
  const number = parseNum(value);
  if (number == null) return String(value || '').trim();
  return number.toLocaleString('es-MX', { maximumFractionDigits: 3 });
}

function fmtMoney(number) {
  if (number == null || !Number.isFinite(number)) return '';
  return number.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function leerLinea(row) {
  const importe = row.querySelector('[data-k="importe"]');
  return {
    id: Number(row.dataset.id),
    cantidad: row.querySelector('[data-k="cantidad"]').value,
    unidad: row.querySelector('[data-k="unidad"]').value,
    descripcion: row.querySelector('[data-k="descripcion"]').value,
    unitario: row.querySelector('[data-k="unitario"]').value,
    importe: importe?.dataset.auto === '1' ? '' : (importe?.value || ''),
  };
}

function leerFormulario() {
  lineas = [...document.querySelectorAll('#lineasBody tr')].map(leerLinea);
  const partidas = lineas.map((linea) => {
    const cantidadTexto = String(linea.cantidad || '').trim();
    const cantidad = cantidadTexto ? parseNum(linea.cantidad) : null;
    const unitario = parseNum(linea.unitario);
    const importeEscrito = parseNum(linea.importe);
    const tieneTexto = [linea.cantidad, linea.unidad, linea.descripcion, linea.unitario, linea.importe]
      .some((parte) => String(parte || '').trim());
    const calculado = cantidadTexto && cantidad != null && cantidad !== 0 && unitario != null
      ? cantidad * unitario
      : null;
    const importe = importeEscrito != null ? importeEscrito : calculado;
    return { ...linea, cantidadNum: cantidad, unitario, importe, tieneTexto };
  }).filter((linea) => linea.tieneTexto);

  const montos = partidas.filter((linea) => linea.importe != null).map((linea) => linea.importe);
  const suma = montos.length ? montos.reduce((acc, valor) => acc + valor, 0) : null;
  const dap = Boolean($('dap')?.checked);
  const tasa = parseNum($('ivaTasa').value);
  const ivaAuto = suma == null || tasa == null ? null : suma * (tasa / 100);
  const ivaManual = parseNum($('ivaManual').value);
  const totalManual = parseNum($('totalManual').value);
  const iva = dap ? null : (ivaManual == null ? ivaAuto : ivaManual);
  const subtotal = dap ? null : suma;
  const total = totalManual != null ? totalManual : (dap ? suma : (suma == null ? null : suma + (iva || 0)));

  return {
    proveedor: $('proveedor').value.trim(),
    direccion: $('direccion').value.trim(),
    lugar: $('lugar').value.trim(),
    aut: $('autPresupuestal').value.trim(),
    partida: $('noPartida').value.trim(),
    noProv: $('noProv').value.trim(),
    fecha: $('fecha').value,
    objetivo: $('objetivo').value.trim(),
    elaboro: $('elaboro').value.trim(),
    autorizoDep: $('autorizoDep').value.trim(),
    autorizoAdq: $('autorizoAdq').value.trim(),
    partidas,
    retIsr: parseNum($('retIsr').value) ?? 0,
    redCedular: parseNum($('redCedular').value) ?? 0,
    subtotal,
    iva,
    total,
    totalManual,
    dap,
    hayPartidas: partidas.length > 0,
  };
}

function pintarHoja(data) {
  $('outProveedor').textContent = data.proveedor;
  $('outDireccion').textContent = data.direccion;
  $('outLugar').textContent = data.lugar;
  $('outAut').textContent = data.aut;
  $('outPartida').textContent = data.partida;
  $('outNoProv').textContent = data.noProv;
  $('outFecha').textContent = fechaImpresa(data.fecha);
  $('outObjetivo').textContent = data.objetivo;
  $('outElaboro').textContent = data.elaboro;
  $('outAutDep').textContent = data.autorizoDep;
  $('outAdq').textContent = data.autorizoAdq;
  $('outSubtotal').textContent = !data.dap && data.subtotal != null ? `$${fmtMoney(data.subtotal)}` : '';
  $('outIva').textContent = !data.dap && data.iva != null ? `$${fmtMoney(data.iva)}` : '';
  const mostrarTotal = data.total != null;
  $('outRetIsr').textContent = mostrarTotal && !data.dap ? `Ret ISR $${fmtMoney(data.retIsr)}` : '';
  $('outRedCed').textContent = mostrarTotal && !data.dap ? `Ret Cedular $${fmtMoney(data.redCedular)}` : '';
  $('outTotalNum').textContent = mostrarTotal ? `$${fmtMoney(data.total)}` : '';

  $('outPartidas').innerHTML = data.partidas.map((linea) => `
    <div class="rq-line">
      <span></span>
      <span class="rq-c">${String(linea.cantidad || '').trim() ? esc(fmtCantidad(linea.cantidad)) : ''}</span>
      <span class="rq-u">${esc(linea.unidad)}</span>
      <span class="rq-d">${esc(linea.descripcion)}</span>
      <span class="rq-pu">${linea.unitario == null ? '' : esc(`$${fmtMoney(linea.unitario)}`)}</span>
      <span class="rq-pt">${linea.importe == null ? '' : esc(`$${fmtMoney(linea.importe)}`)}</span>
      <span></span>
    </div>
  `).join('');

  const alto = $('outPartidas').scrollHeight;
  const limite = $('outPartidas').clientHeight;
  const aviso = $('avisoPartidas');
  if (aviso) {
    const rebosa = limite > 0 && data.partidas.length > 0 && alto > limite + 2;
    aviso.classList.toggle('hidden', !rebosa);
  }

  document.querySelectorAll('#lineasBody tr').forEach((row) => {
    const input = row.querySelector('[data-k="importe"]');
    if (!input || document.activeElement === input || input.dataset.auto === '0') return;
    const cantidadTexto = row.querySelector('[data-k="cantidad"]').value.trim();
    const cantidad = parseNum(cantidadTexto);
    const unitario = parseNum(row.querySelector('[data-k="unitario"]').value);
    const calculado = cantidadTexto && cantidad != null && cantidad !== 0 && unitario != null
      ? cantidad * unitario
      : null;
    if (calculado == null) {
      input.value = '';
      return;
    }
    input.value = fmtMoney(calculado);
    input.dataset.auto = '1';
  });
  $('lblSubtotal').textContent = !data.dap && data.subtotal != null ? fmtMoney(data.subtotal) : '—';
  $('lblIva').textContent = !data.dap && data.iva != null ? fmtMoney(data.iva) : '—';
  const editTotal = $('totalDap');
  const campoPrecio = $('campoPrecioTotal');
  if (data.dap) {
    $('lblTotal').hidden = true;
    if (editTotal) {
      editTotal.hidden = false;
      if (document.activeElement !== editTotal) {
        if ($('totalManual').value.trim()) {
          editTotal.dataset.auto = '0';
          editTotal.value = $('totalManual').value;
        } else if (editTotal.dataset.auto !== '0') {
          editTotal.value = data.total != null ? fmtMoney(data.total) : '';
        }
      }
    }
    if (campoPrecio) campoPrecio.hidden = true;
  } else {
    $('lblTotal').hidden = false;
    $('lblTotal').textContent = data.total != null ? fmtMoney(data.total) : '—';
    if (editTotal) editTotal.hidden = true;
    if (campoPrecio) campoPrecio.hidden = false;
  }
  const mostrarRetenciones = !data.dap;
  $('lblRetIsrNombre').hidden = !mostrarRetenciones;
  $('lblRetIsr').hidden = !mostrarRetenciones;
  $('lblRedCedNombre').hidden = !mostrarRetenciones;
  $('lblRedCed').hidden = !mostrarRetenciones;
  $('lblRetIsr').textContent = `$${fmtMoney(data.retIsr)}`;
  $('lblRedCed').textContent = `$${fmtMoney(data.redCedular)}`;
  document.querySelectorAll('textarea').forEach(ajustarCaja);
}

function filaHtml(linea) {
  return `
    <tr data-id="${linea.id}">
      <td><input class="rq-input" data-k="cantidad" data-keep-case="true" inputmode="decimal" value="${esc(linea.cantidad)}"></td>
      <td><textarea class="rq-input" data-k="unidad" data-saltos="true" rows="2" placeholder="PZA">${esc(linea.unidad)}</textarea></td>
      <td><textarea class="rq-input rq-desc" data-k="descripcion" data-saltos="true" rows="2">${esc(linea.descripcion)}</textarea></td>
      <td><input class="rq-input rq-money" data-k="unitario" data-keep-case="true" inputmode="decimal" value="${esc(linea.unitario)}"></td>
      <td><input class="rq-input rq-money" data-k="importe" data-keep-case="true" data-auto="${String(linea.importe || '').trim() ? '0' : '1'}" inputmode="decimal" value="${esc(linea.importe || '')}"></td>
      <td><button type="button" class="rq-quitar" data-quitar title="Quitar partida">×</button></td>
    </tr>
  `;
}

function dibujarLineas() {
  $('lineasBody').innerHTML = lineas.map(filaHtml).join('');
  attachInputNormalizers($('lineasBody'));
}

function ajustarCaja(el) {
  if (!el || el.tagName !== 'TEXTAREA') return;
  el.style.height = 'auto';
  el.style.height = `${Math.max(el.scrollHeight, 48)}px`;
}

function guardarBorrador() {
  const data = {
    proveedor: $('proveedor').value,
    direccion: $('direccion').value,
    lugar: $('lugar').value,
    aut: $('autPresupuestal').value,
    partida: $('noPartida').value,
    noProv: $('noProv').value,
    fecha: $('fecha').value,
    objetivo: $('objetivo').value,
    elaboro: $('elaboro').value,
    autorizoDep: $('autorizoDep').value,
    autorizoAdq: $('autorizoAdq').value,
    ivaTasa: $('ivaTasa').value,
    ivaManual: $('ivaManual').value,
    totalManual: $('totalManual').value,
    dap: Boolean($('dap')?.checked),
    retIsr: $('retIsr').value,
    redCedular: $('redCedular').value,
    lineas,
  };
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(data));
  } catch {
    /* El borrador es una ayuda; si no cabe, el formulario sigue en pantalla. */
  }
}

function aplicarAjuste() {
  const x = Number($('ajusteX').value) || 0;
  const y = Number($('ajusteY').value) || 0;
  $('rqPage').style.transform = `translate(${x}mm, ${y}mm)`;
  try {
    localStorage.setItem(OFFSET_KEY, JSON.stringify({ x, y }));
  } catch {
    /* El ajuste se mantiene en los campos aunque no se pueda guardar. */
  }
}

function actualizar() {
  lineas = [...document.querySelectorAll('#lineasBody tr')].map(leerLinea);
  pintarHoja(leerFormulario());
  guardarBorrador();
}

function agregarLinea() {
  lineas = [...document.querySelectorAll('#lineasBody tr')].map(leerLinea);
  lineas.push(lineaVacia());
  dibujarLineas();
  actualizar();
  const filas = document.querySelectorAll('#lineasBody tr');
  filas[filas.length - 1]?.querySelector('input')?.focus();
}

function mostrarAviso(mensaje, tipo = '') {
  const aviso = $('avisoRequi');
  if (aviso) aviso.textContent = mensaje;
  const toast = $('toastNotification');
  const texto = $('toastMessage');
  if (!toast || !texto) return;
  texto.textContent = mensaje;
  toast.className = `toast-notification${tipo ? ` toast-${tipo}` : ''}`;
  clearTimeout(mostrarAviso._t);
  mostrarAviso._t = setTimeout(() => toast.classList.add('hidden'), 5000);
}

function titulo(texto) {
  if ($('tituloRequi')) $('tituloRequi').textContent = texto;
}

function aplicarRegistro(row) {
  editingId = row.id;
  $('proveedor').value = row.proveedor || '';
  $('direccion').value = row.direccion || '';
  $('lugar').value = row.lugar || '';
  $('autPresupuestal').value = row.aut_presupuestal || '';
  $('noPartida').value = row.no_partida || '';
  $('noProv').value = row.no_prov || '';
  $('fecha').value = row.fecha || hoyIso();
  $('objetivo').value = row.objetivo || '';
  $('elaboro').value = row.elaboro || '';
  $('autorizoDep').value = row.autorizo_dep || '';
  $('autorizoAdq').value = row.autorizo_adq || '';
  $('ivaTasa').value = row.iva_tasa || '16';
  $('ivaManual').value = row.iva_manual || '';
  $('totalManual').value = row.total_manual || '';
  if ($('dap')) $('dap').checked = Boolean(row.dap);
  $('retIsr').value = row.ret_isr == null ? '0.00' : Number(row.ret_isr).toFixed(2);
  $('redCedular').value = row.red_cedular == null ? '0.00' : Number(row.red_cedular).toFixed(2);
  lineSeq = 1;
  lineas = Array.isArray(row.lineas) && row.lineas.length
    ? row.lineas.map((linea) => ({ ...lineaVacia(), ...linea, id: lineaVacia().id }))
    : Array.from({ length: 6 }, lineaVacia);
  titulo('Editar requisición');
}

async function guardarEnBase() {
  actualizar();
  const data = leerFormulario();
  if (!data.proveedor && !data.hayPartidas) {
    mostrarAviso('Escribe el proveedor o al menos una partida.');
    return;
  }
  try {
    const guardada = await saveRequisicion({
      id: editingId,
      proveedor: data.proveedor,
      direccion: data.direccion,
      lugar: data.lugar,
      aut: data.aut,
      partida: data.partida,
      noProv: data.noProv,
      fecha: data.fecha,
      objetivo: data.objetivo,
      elaboro: data.elaboro,
      autorizoDep: data.autorizoDep,
      autorizoAdq: data.autorizoAdq,
      ivaTasa: $('ivaTasa').value,
      ivaManual: $('ivaManual').value,
      totalManual: $('totalManual').value,
      dap: data.dap,
      retIsr: data.retIsr,
      redCedular: data.redCedular,
      subtotal: data.subtotal,
      iva: data.iva,
      total: data.total,
      lineas,
    });
    editingId = guardada.id;
    history.replaceState(null, '', `requi.html?id=${encodeURIComponent(guardada.id)}`);
    titulo('Editar requisición');
    mostrarAviso('Se guardó la requisición.', 'success');
  } catch (err) {
    mostrarAviso(err?.message || 'No se pudo guardar la requisición.', 'error');
  }
}

function limpiar() {
  editingId = '';
  titulo('Nueva requisición');
  history.replaceState(null, '', 'requi.html?nueva=1');
  $('proveedor').value = '';
  $('direccion').value = '';
  $('lugar').value = '';
  $('autPresupuestal').value = '';
  $('noPartida').value = '';
  $('noProv').value = '';
  $('fecha').value = hoyIso();
  $('objetivo').value = '';
  $('elaboro').value = '';
  $('autorizoDep').value = '';
  $('autorizoAdq').value = '';
  $('ivaTasa').value = '16';
  $('ivaManual').value = '';
  $('totalManual').value = '';
  if ($('totalDap')) {
    $('totalDap').value = '';
    $('totalDap').dataset.auto = '1';
  }
  if ($('dap')) $('dap').checked = false;
  $('retIsr').value = '0.00';
  $('redCedular').value = '0.00';
  lineSeq = 1;
  lineas = Array.from({ length: 6 }, lineaVacia);
  dibujarLineas();
  actualizar();
}

function imprimir() {
  actualizar();
  const titulo = document.title;
  document.title = ' ';
  const restaurar = () => {
    document.title = titulo;
    window.removeEventListener('afterprint', restaurar);
  };
  window.addEventListener('afterprint', restaurar);
  window.print();
}

function cargarBorrador() {
  let data = null;
  try {
    data = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
  } catch {
    data = null;
  }
  if (!data) {
    $('fecha').value = hoyIso();
    lineas = Array.from({ length: 6 }, lineaVacia);
    return;
  }
  $('proveedor').value = data.proveedor || '';
  $('direccion').value = data.direccion || '';
  $('lugar').value = data.lugar || '';
  $('autPresupuestal').value = data.aut || '';
  $('noPartida').value = data.partida || '';
  $('noProv').value = data.noProv || '';
  $('fecha').value = data.fecha || hoyIso();
  $('objetivo').value = data.objetivo || '';
  $('elaboro').value = data.elaboro || '';
  $('autorizoDep').value = data.autorizoDep || '';
  $('autorizoAdq').value = data.autorizoAdq || '';
  $('ivaTasa').value = data.ivaTasa || '16';
  $('ivaManual').value = data.ivaManual || '';
  $('totalManual').value = data.totalManual || '';
  if ($('dap')) $('dap').checked = Boolean(data.dap);
  $('retIsr').value = data.retIsr || '0.00';
  $('redCedular').value = data.redCedular || '0.00';
  lineas = Array.isArray(data.lineas) && data.lineas.length
    ? data.lineas.map((linea) => ({ ...lineaVacia(), ...linea, id: lineaVacia().id }))
    : Array.from({ length: 6 }, lineaVacia);
}

function cargarAjuste() {
  try {
    const data = JSON.parse(localStorage.getItem(OFFSET_KEY) || '{}');
    if (data && typeof data.x === 'number') $('ajusteX').value = data.x;
    if (data && typeof data.y === 'number') $('ajusteY').value = data.y;
  } catch {
    /* Sin ajuste guardado se imprime en la posición medida. */
  }
  aplicarAjuste();
}

document.addEventListener('DOMContentLoaded', async () => {
  const params = new URLSearchParams(window.location.search);
  const idParam = params.get('id');
  const esNueva = params.get('nueva') === '1';
  try {
    await initDatabase();
  } catch (err) {
    mostrarAviso(err?.message || 'No se pudo abrir la base.');
  }
  if (idParam) {
    const guardada = await getRequisicionById(idParam);
    if (guardada) aplicarRegistro(guardada);
    else {
      mostrarAviso('No se encontró esa requisición.');
      $('fecha').value = hoyIso();
      lineas = Array.from({ length: 6 }, lineaVacia);
      titulo('Nueva requisición');
    }
  } else if (esNueva) {
    try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* sin borrador */ }
    $('fecha').value = hoyIso();
    lineas = Array.from({ length: 6 }, lineaVacia);
    titulo('Nueva requisición');
  } else {
    cargarBorrador();
    titulo('Requisición de pago');
  }
  dibujarLineas();
  cargarAjuste();
  attachInputNormalizers(document);
  actualizar();

  document.getElementById('formRequi')?.addEventListener('input', actualizar);
  $('dap')?.addEventListener('change', () => {
    const edit = $('totalDap');
    if (edit && $('dap').checked) {
      edit.dataset.auto = $('totalManual').value.trim() ? '0' : '1';
      if (edit.dataset.auto === '0') edit.value = $('totalManual').value;
    }
    actualizar();
  });
  $('totalDap')?.addEventListener('input', () => {
    const edit = $('totalDap');
    const escrito = edit.value.trim();
    edit.dataset.auto = escrito ? '0' : '1';
    $('totalManual').value = escrito;
  });
  $('totalDap')?.addEventListener('blur', () => {
    if ($('totalDap').dataset.auto !== '0') actualizar();
  });
  $('lineasBody').addEventListener('input', (event) => {
    if (event.target?.dataset?.k === 'importe') {
      event.target.dataset.auto = event.target.value.trim() ? '0' : '1';
    }
    actualizar();
  });
  $('lineasBody').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-quitar]');
    if (!btn) return;
    const filas = [...document.querySelectorAll('#lineasBody tr')];
    if (filas.length === 1) {
      filas[0].querySelectorAll('input').forEach((input) => {
        input.value = '';
        if (input.dataset.k === 'importe') input.dataset.auto = '1';
      });
      actualizar();
      return;
    }
    btn.closest('tr')?.remove();
    actualizar();
  });
  $('btnAgregar').addEventListener('click', agregarLinea);
  $('btnGuardar')?.addEventListener('click', () => { void guardarEnBase(); });
  $('btnLimpiar').addEventListener('click', limpiar);
  $('btnImprimir').addEventListener('click', imprimir);
  $('btnVista').addEventListener('click', () => {
    $('modalVista').classList.remove('hidden');
    actualizar();
  });
  $('btnCerrarVista').addEventListener('click', () => $('modalVista').classList.add('hidden'));
  $('ajusteX').addEventListener('input', aplicarAjuste);
  $('ajusteY').addEventListener('input', aplicarAjuste);
});
