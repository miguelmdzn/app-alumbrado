/**
 * ============================================================================
 * NORMALIZADOR UNIVERSAL DE INPUTS Y TEXTAREAS
 * ============================================================================
 * Reglas solicitadas:
 * 1. Siempre se escribe en MAYÚSCULAS automáticamente.
 * 2. Solo se permite un espacio, siempre entre palabras.
 * 3. Nunca se permite espacio al inicio.
 * 4. Nunca se permite espacio al final (se limpia en blur / submit).
 * ============================================================================
 */

/**
 * Normalización en vivo (mientras el usuario teclea)
 * - Convierte a mayúsculas
 * - Elimina cualquier espacio al inicio
 * - Colapsa múltiples espacios consecutivos a uno solo
 */
export function normalizeLive(val) {
  if (typeof val !== 'string') return '';
  return val
    .toUpperCase()
    .replace(/^\s+/, '')      // Nunca espacio al inicio
    .replace(/\s{2,}/g, ' '); // Solo un espacio entre palabras
}

/**
 * Normalización final (al salir del input o al enviar formulario)
 * - Aplica normalizeLive y además elimina espacios sobrantes al final
 */
export function normalizeFinal(val) {
  if (typeof val !== 'string') return '';
  return normalizeLive(val).trim();
}

/** Igual que el normalizador general, pero conserva cada Enter. */
export function normalizeLiveSaltos(val) {
  if (typeof val !== 'string') return '';
  return val
    .toUpperCase()
    .split('\n')
    .map((linea, indice) => {
      let texto = linea.replace(/[ \t]{2,}/g, ' ');
      if (indice === 0) texto = texto.replace(/^[ \t]+/, '');
      return texto;
    })
    .join('\n');
}

export function normalizeFinalSaltos(val) {
  return normalizeLiveSaltos(val)
    .split('\n')
    .map((linea) => linea.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
}

/**
 * Conecta los listeners de normalización automática a todos los inputs
 * de texto y textareas dentro de un contenedor dado.
 * Se excluyen campos especiales como contraseñas o fechas.
 */
export function attachInputNormalizers(container = document) {
  const selector = 'input[type="text"], input[type="search"], textarea';
  const elements = container.querySelectorAll(selector);

  elements.forEach((el) => {
    // Excluir si ya fue inicializado o si es un enlace o credencial sensible a mayúsculas/minúsculas
    if (el.dataset.normalizerAttached === 'true') return;
    if (
      el.id === 'geoLink' ||
      el.id === 'inputGasUrl' ||
      el.id === 'inputGasToken' ||
      el.id === 'inputAuthCode' ||
      el.dataset.keepCase === 'true' ||
      el.closest('#modalGoogleSheets')
    ) {
      return; // Conservar URLs y tokens con mayúsculas y minúsculas exactas
    }

    el.dataset.normalizerAttached = 'true';
    const enVivo = el.dataset.saltos === 'true' ? normalizeLiveSaltos : normalizeLive;
    const alSalir = el.dataset.saltos === 'true' ? normalizeFinalSaltos : normalizeFinal;

    // Normalización al teclear
    el.addEventListener('input', () => {
      const original = el.value;
      const start = el.selectionStart;
      const normalized = enVivo(original);

      if (original !== normalized) {
        el.value = normalized;
        // Restaurar posición del cursor
        if (start !== null) {
          const diff = original.length - normalized.length;
          const newPos = Math.max(0, start - diff);
          el.setSelectionRange(newPos, newPos);
        }
      }
    });

    // Normalización al perder el foco (eliminar espacio final)
    el.addEventListener('blur', () => {
      el.value = alSalir(el.value);
    });
  });
}

