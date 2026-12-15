/**
 * ============================================================================
 * GOOGLE SHEETS SYNC MODULE — Alumbrado Público (googleSheets.js)
 * ============================================================================
 * Sincronización automática de datos entre SQLite y Google Sheets.
 * Utiliza credenciales OAuth2 de aplicación instalada para autenticación
 * y la API v4 de Google Sheets para insertar registros en tiempo real.
 * ============================================================================
 */

export const GOOGLE_CONFIG = {
    clientId: '286068709019-mloptb8o2bvvtgh7tsbsdff62e21pb8u.apps.googleusercontent.com',
    projectId: 'alumbrado-publico-valle',
    redirectUri: 'http://localhost',
    authUri: 'https://accounts.google.com/o/oauth2/auth',
    tokenUri: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/spreadsheets',
};

export const DEFAULT_SPREADSHEET_ID = '1JwI2j5wbX00Djd5Tscf1FLJLfIiWxToNCiKNV0SKNII';
export const DEFAULT_PERSONAL_GID = 1255602566;

const STORAGE_KEY = 'app_alumbrado_google_sheets_config';
const OAUTH_AUSENTE = 'No está configurado el secreto OAuth de Google Sheets. Colóquelo en el Administrador de credenciales de Windows, fuera del código.';
let secretoOauth = '';

function mensajeOauthSeguro(error) {
    const texto = String(error?.message || error || '').replace(/\s+/g, ' ').trim();
    if (!texto || /GOCSPX-|client_secret\s*[:=]/i.test(texto)) return OAUTH_AUSENTE;
    return texto;
}

async function leerSecretoOAuth() {
    if (secretoOauth) return secretoOauth;
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') {
        throw new Error(OAUTH_AUSENTE);
    }
    let secreto = '';
    try {
        secreto = await invoke('leer_secreto_google_sheets');
    } catch (error) {
        throw new Error(mensajeOauthSeguro(error));
    }
    if (typeof secreto !== 'string' || !secreto.trim() || /\s/.test(secreto) || secreto.length > 200) {
        throw new Error(OAUTH_AUSENTE);
    }
    secretoOauth = secreto.trim();
    return secretoOauth;
}

/**
 * Obtiene la configuración guardada de Google Sheets
 */
export function getSheetsConfig() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return {
            spreadsheetId: parsed.spreadsheetId || DEFAULT_SPREADSHEET_ID,
            sheetIndex: parsed.sheetIndex ?? 2,
            sheetName: parsed.sheetName || '',
            isConnected: parsed.isConnected ?? false,
            accessToken: parsed.accessToken || null,
            refreshToken: parsed.refreshToken || null,
            tokenExpiresAt: parsed.tokenExpiresAt || 0,
        };
    } catch {
        return {
            spreadsheetId: DEFAULT_SPREADSHEET_ID,
            sheetIndex: 2,
            sheetName: '',
            isConnected: false,
            accessToken: null,
            refreshToken: null,
            tokenExpiresAt: 0,
        };
    }
}

/**
 * Guarda la configuración de Google Sheets
 */
export function saveSheetsConfig(data) {
    const current = getSheetsConfig();
    const merged = { ...current, ...data };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    return merged;
}

/**
 * Abre una URL en el navegador predeterminado del sistema operativo
 */
export async function openExternalUrl(url) {
    // 1. Invocar comando nativo Rust de la app
    if (window.__TAURI__?.core?.invoke) {
        try {
            await window.__TAURI__.core.invoke('open_external_url', { url: url });
            return true;
        } catch (e) {
            console.warn('invoke open_external_url falló:', e);
        }
    }

    // 2. Invocar plugin opener de Tauri
    if (window.__TAURI__?.opener?.openUrl) {
        try {
            await window.__TAURI__.opener.openUrl(url);
            return true;
        } catch (e) {
            console.warn('opener.openUrl falló:', e);
        }
    }

    // 3. Invocar comando de opener mediante invoke de Tauri
    if (window.__TAURI__?.core?.invoke) {
        try {
            await window.__TAURI__.core.invoke('plugin:opener|open_url', { url: url });
            return true;
        } catch (e) {
            console.warn('invoke plugin:opener|open_url falló:', e);
        }
    }

    // 4. Fallback con elemento <a> con target="_blank"
    try {
        const a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        return true;
    } catch (e) {
        console.warn('anchor click falló:', e);
    }

    // 5. Último recurso window.open
    try {
        window.open(url, '_blank');
        return true;
    } catch (e) {
        console.warn('window.open falló:', e);
    }

    return false;
}

/**
 * Genera la URL de autorización de Google para que el usuario conceda permisos
 */
export function generateAuthUrl() {
    const params = new URLSearchParams({
        client_id: GOOGLE_CONFIG.clientId,
        redirect_uri: GOOGLE_CONFIG.redirectUri,
        response_type: 'code',
        scope: GOOGLE_CONFIG.scope,
        access_type: 'offline',
        prompt: 'consent',
    });
    return `${GOOGLE_CONFIG.authUri}?${params.toString()}`;
}

/**
 * Extrae el código de autorización si el usuario pega la URL completa de redirección
 */
export function parseAuthCode(input) {
    if (!input) return '';
    let text = String(input).trim();

    // Limpiar si vino en formato markdown [texto](url)
    const mdMatch = text.match(/\[.*?\]\((.*?)\)/);
    if (mdMatch && mdMatch[1]) text = mdMatch[1].trim();

    // Quitar comillas/corchetes/símbolos iniciales y finales
    text = text.replace(/^["'`<\[]+|["'`>\]]+$/g, '').trim();

    // ── NORMALIZACIÓN: si toda la cadena está en MAYÚSCULAS y parece una URL,
    //    convertirla a minúsculas. Los auth codes de Google son case-insensitive
    //    en la práctica; lo que importa es el valor bruto que devuelve el servidor.
    //    Esto ocurre cuando el navegador/SO copia la URL de la barra de direcciones
    //    con todo en mayúsculas (comportamiento documentado en algunos entornos Windows).
    const textUpper = text.toUpperCase();
    if (text === textUpper && (text.startsWith('HTTP://') || text.startsWith('HTTPS://'))) {
        text = text.toLowerCase();
    }

    let code = '';

    // Usar toLowerCase() para detectar "code=" (case-insensitive)
    if (text.toLowerCase().includes('code=')) {
        // Regex case-insensitive (flag /i) para detectar CODE= o code= o Code=
        const match = text.match(/[?&]?code=([^&#\s]+)/i);
        if (match && match[1]) {
            code = match[1];
        } else {
            // Fallback: construir URL parseable normalizando protocolo+host
            try {
                const dummyBase = 'http://localhost';
                const textLow = text.toLowerCase();
                let urlStr = text;
                if (textLow.startsWith('http://') || textLow.startsWith('https://')) {
                    const qIdx = text.indexOf('?');
                    urlStr = qIdx !== -1
                        ? text.substring(0, qIdx).toLowerCase() + text.substring(qIdx)
                        : text.toLowerCase();
                } else if (!text.startsWith('/') && !text.startsWith('?')) {
                    urlStr = `${dummyBase}/${text}`;
                } else {
                    urlStr = `${dummyBase}${text}`;
                }
                const urlObj = new URL(urlStr);
                code = urlObj.searchParams.get('code') || '';
                if (!code) {
                    for (const [k, v] of urlObj.searchParams.entries()) {
                        if (k.toLowerCase() === 'code') { code = v; break; }
                    }
                }
            } catch {
                code = '';
            }
        }
    }

    // Si no encontramos nada en "code=", el texto completo es el código
    if (!code) code = text;
    code = code.trim();

    // Si accidentalmente quedó el prefijo "code=" en el valor (cualquier caso)
    if (code.toLowerCase().startsWith('code=')) code = code.slice(5).trim();

    // Decodificar porcentaje si es necesario (ej: 4%2F... → 4/...)
    if (code.includes('%')) {
        try { code = decodeURIComponent(code).trim(); } catch { /* mantener tal cual */ }
    }

    // Eliminar saltos de línea o espacios que puedan haber quedado
    code = code.replace(/[\r\n\t\s]+/g, '');
    return code;
}

/**
 * Intercambia el código de autorización por tokens de acceso y actualización
 */
export async function exchangeCodeForTokens(rawCode) {
    const code = parseAuthCode(rawCode);

    if (!code || code === 'localhost' || (code.startsWith('http://localhost') && !code.includes('code='))) {
        throw new Error('No se detectó el código en el texto. Asegúrate de copiar toda la dirección del navegador que contiene "?code=4/..."');
    }

    if (code.includes('xxx')) {
        throw new Error('El código contiene "xxx" (está alterado o incompleto). Vuelve a presionar "1. Iniciar sesión con Google" y copia el enlace original completo sin modificar.');
    }

    // Usar string manual para garantizar encoding exacto — evita que URLSearchParams
    // pueda re-encodear caracteres especiales del código (como "/")
    const clientSecret = await leerSecretoOAuth();
    const body =
        `code=${encodeURIComponent(code)}` +
        `&client_id=${encodeURIComponent(GOOGLE_CONFIG.clientId)}` +
        `&client_secret=${encodeURIComponent(clientSecret)}` +
        `&redirect_uri=${encodeURIComponent(GOOGLE_CONFIG.redirectUri)}` +
        `&grant_type=authorization_code`;

    const res = await fetch(GOOGLE_CONFIG.tokenUri, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
    });

    const data = await res.json();
    if (!res.ok || data.error) {
        console.error('[Google Sheets] Error al obtener token:', data?.error || 'error');
        const detail = data.error_description ? ` (${data.error_description})` : '';
        throw new Error(mensajeOauthSeguro(`${data.error}${detail}`));
    }

    const expiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;

    saveSheetsConfig({
        accessToken: data.access_token,
        refreshToken: data.refresh_token || getSheetsConfig().refreshToken,
        tokenExpiresAt: expiresAt,
        isConnected: true,
    });

    return data;
}

/**
 * Refresca el access token utilizando el refresh token guardado
 */
export async function refreshAccessToken() {
    const cfg = getSheetsConfig();
    if (!cfg.refreshToken) {
        throw new Error('No hay refresh token guardado. Es necesario volver a autorizar la cuenta.');
    }

    const body = new URLSearchParams({
        client_id: GOOGLE_CONFIG.clientId,
        client_secret: await leerSecretoOAuth(),
        refresh_token: cfg.refreshToken,
        grant_type: 'refresh_token',
    });

    const res = await fetch(GOOGLE_CONFIG.tokenUri, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
    });

    const data = await res.json();
    if (!res.ok || data.error) {
        console.error('[Google Sheets] Error al refrescar token:', data?.error || 'error');
        throw new Error(mensajeOauthSeguro(data.error_description || data.error || 'Error al refrescar token de Google.'));
    }

    const expiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000;

    saveSheetsConfig({
        accessToken: data.access_token,
        tokenExpiresAt: expiresAt,
    });

    return data.access_token;
}

/**
 * Obtiene un access token válido, refrescándolo si ha expirado
 */
export async function getValidAccessToken() {
    const cfg = getSheetsConfig();
    if (!cfg.accessToken && !cfg.refreshToken) {
        return null;
    }

    // Si expira en menos de 90 segundos o ya expiró, refrescar
    const isExpiringSoon = !cfg.tokenExpiresAt || Date.now() > (cfg.tokenExpiresAt - 90000);
    if (isExpiringSoon && cfg.refreshToken) {
        try {
            return await refreshAccessToken();
        } catch (err) {
            console.warn('[Google Sheets] Falló refresh automático:', err);
        }
    }

    return cfg.accessToken;
}

/**
 * Resuelve el nombre del título de la hoja (por GID, nombre o índice)
 */
export async function resolveSheetTitle(spreadsheetId, targetIndex = 2, targetGid = DEFAULT_PERSONAL_GID) {
    const token = await getValidAccessToken();
    if (!token) return 'PERSONAL';

    try {
        const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties`;
        const res = await fetch(url, {
            headers: { Authorization: `Bearer ${token}` }
        });
        const data = await res.json();
        if (data.sheets && Array.isArray(data.sheets)) {
            // 1. Buscar por GID exacto
            if (targetGid) {
                const byGid = data.sheets.find((s) => s.properties?.sheetId === Number(targetGid));
                if (byGid?.properties?.title) return byGid.properties.title;
            }
            // 2. Buscar por nombre que contenga "PERSONAL"
            const byName = data.sheets.find((s) => s.properties?.title?.toUpperCase().includes('PERSONAL'));
            if (byName?.properties?.title) return byName.properties.title;

            // 3. Buscar por índice (hoja 3 = índice 2)
            if (data.sheets[targetIndex]?.properties?.title) {
                return data.sheets[targetIndex].properties.title;
            }
        }
    } catch (err) {
        console.warn('[Google Sheets] No se pudo resolver nombre de hoja:', err);
    }

    return 'PERSONAL';
}

/**
 * Resuelve el nombre del título de la hoja de REPORTES (por nombre o índice).
 * Por defecto busca una hoja que contenga "REPORTE" en su nombre,
 * o la hoja en el índice 1 (segunda hoja).
 */
export async function resolveReportesSheetTitle(spreadsheetId, targetIndex = 1) {
    const token = await getValidAccessToken();
    if (!token) return 'REPORTES';

    try {
        const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties`;
        const res = await fetch(url, {
            headers: { Authorization: `Bearer ${token}` }
        });
        const data = await res.json();
        if (data.sheets && Array.isArray(data.sheets)) {
            // 1. Buscar por nombre que contenga "REPORTE"
            const byName = data.sheets.find((s) => s.properties?.title?.toUpperCase().includes('REPORTE'));
            if (byName?.properties?.title) return byName.properties.title;

            // 2. Buscar por índice
            if (data.sheets[targetIndex]?.properties?.title) {
                return data.sheets[targetIndex].properties.title;
            }
        }
    } catch (err) {
        console.warn('[Google Sheets] No se pudo resolver nombre de hoja de reportes:', err);
    }

    return 'REPORTES';
}

/**
 * Inserta un registro de Reporte en la hoja de Google Sheets.
 * Columnas exactas (A3 a Q):
 *   A: ID | B: FOLIO | C: FECHA | D: ATENDIÓ | E: SOLICITANTE | F: DIRECCIÓN |
 *   G: TIPO LOCALIDAD | H: COLONIA / COMUNIDAD | I: TELÉFONO | J: NÚM DE LAMPARAS |
 *   K: TIPO DE LAMPARA | L: TIPO DE FALLA | M: OBSERVACIONES | N: ENTRE CALLES |
 *   O: ESTATUS | P: CREADO | Q: ACTUALIZADO
 */
export async function syncReporteToGoogleSheet(reporteRecord) {
    const cfg = getSheetsConfig();
    if (!cfg.spreadsheetId) {
        console.info('[Google Sheets] No hay ID de hoja configurado. Omitiendo sincronización.');
        return { success: false, reason: 'missing_id' };
    }

    const token = await getValidAccessToken();
    if (!token) {
        console.warn('[Google Sheets] No hay token de acceso válido.');
        return { success: false, reason: 'unauthorized' };
    }

    // 1. Resolver nombre de la hoja de REPORTES
    const sheetTitle = await resolveReportesSheetTitle(cfg.spreadsheetId, 1);

    // 2. Armar fila en el orden exacto de las 17 columnas (A a Q):
    const rowValues = [
        reporteRecord.id || '',
        reporteRecord.folio || '',
        reporteRecord.fecha || '',
        reporteRecord.atendio || '',
        reporteRecord.usuario || '',
        reporteRecord.direccion || '',
        reporteRecord.tipo_localidad || 'Cabecera municipal (Valle de Santiago)',
        reporteRecord.colonia_comunidad || '',
        reporteRecord.telefono || '',
        reporteRecord.numero_lamparas || 1,
        reporteRecord.tipo_lampara || '',
        reporteRecord.tipo_falla || '',
        reporteRecord.observaciones || '',
        reporteRecord.entre_calles || '',
        reporteRecord.estatus || 'En espera',
        reporteRecord.created_at || new Date().toISOString(),
        reporteRecord.updated_at || new Date().toISOString(),
    ];

    // 3. Insertar a partir de A3 hasta Q
    const range = `'${sheetTitle}'!A3:Q`;
    const appendUrl = `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;

    try {
        const res = await fetch(appendUrl, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                values: [rowValues],
            }),
        });

        const result = await res.json();
        if (!res.ok || result.error) {
            console.error('[Google Sheets] Error al insertar reporte:', result);
            return { success: false, error: result.error?.message || 'Error en Sheets API' };
        }

        console.info('[Google Sheets] Reporte insertado exitosamente en:', result.updates?.updatedRange);
        return { success: true, range: result.updates?.updatedRange };
    } catch (err) {
        console.error('[Google Sheets] Error de red al insertar reporte:', err);
        return { success: false, error: err.message };
    }
}

/**
 * Inserta un registro de Personal en la hoja de Google Sheets.
 * - Hoja 3 de la hoja de cálculo (índice 2)
 * - Los datos están en el mismo orden que en la BD:
 *   [id, nombres, apellido1, apellido2, cargo, numero_trabajador, numero_checador_digital, estatus]
 * - Se inserta a partir de la celda A3 (dejando A1 y A2 para encabezados y diseño).
 */
export async function syncPersonalToGoogleSheet(personalRecord) {
    const cfg = getSheetsConfig();
    if (!cfg.spreadsheetId) {
        console.info('[Google Sheets] No hay ID de hoja configurado. Omitiendo sincronización.');
        return { success: false, reason: 'missing_id' };
    }

    const token = await getValidAccessToken();
    if (!token) {
        console.warn('[Google Sheets] No hay token de acceso válido.');
        return { success: false, reason: 'unauthorized' };
    }

    // 1. Obtener o resolver el nombre de la hoja 3
    let sheetTitle = cfg.sheetName;
    if (!sheetTitle) {
        sheetTitle = await resolveSheetTitle(cfg.spreadsheetId, 2);
        saveSheetsConfig({ sheetName: sheetTitle });
    }

    // 2. Armar fila en el mismo orden exacto de la base de datos
    const rowValues = [
        personalRecord.id || '',
        personalRecord.nombres || '',
        personalRecord.apellido1 || '',
        personalRecord.apellido2 || '',
        personalRecord.cargo || '',
        personalRecord.numero_trabajador || '',
        personalRecord.numero_checador_digital || '',
        personalRecord.estatus || 'Activo',
    ];

    // 3. Insertar a partir de A3
    const range = `'${sheetTitle}'!A3:H`;
    const appendUrl = `https://sheets.googleapis.com/v4/spreadsheets/${cfg.spreadsheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;

    try {
        const res = await fetch(appendUrl, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                values: [rowValues],
            }),
        });

        const result = await res.json();
        if (!res.ok || result.error) {
            console.error('[Google Sheets] Error al insertar fila:', result);
            return { success: false, error: result.error?.message || 'Error en Sheets API' };
        }

        console.info('[Google Sheets] Fila insertada exitosamente en:', result.updates?.updatedRange);
        return { success: true, range: result.updates?.updatedRange };
    } catch (err) {
        console.error('[Google Sheets] Error de red al insertar en Google Sheets:', err);
        return { success: false, error: err.message };
    }
}

async function enviarCambiosHoja(spreadsheetId, token, requests) {
    const updRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
        {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ requests }),
        }
    );
    const upd = await updRes.json().catch(() => ({}));
    if (!updRes.ok) {
        return { ok: false, error: upd.error?.message || 'No se pudo actualizar la hoja' };
    }
    return { ok: true };
}

/**
 * Borra la fila cuyo ID (columna A) coincide con el registro local.
 * Si la hoja no permite quitar la fila, la marca como ELIMINADO en rojo.
 * kind: 'personal' | 'reportes'
 */
export async function deleteSheetRowById(kind, recordId) {
    const token = await getValidAccessToken();
    if (!token) return { removed: false, reason: 'no_token' };
    if (!recordId) return { removed: false, reason: 'missing' };

    const cfg = getSheetsConfig();
    const spreadsheetId = cfg.spreadsheetId || DEFAULT_SPREADSHEET_ID;

    try {
        const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties`;
        const metaRes = await fetch(metaUrl, { headers: { Authorization: `Bearer ${token}` } });
        const meta = await metaRes.json();
        if (!metaRes.ok || !Array.isArray(meta.sheets)) {
            return { removed: false, reason: 'error', error: meta.error?.message || 'No se pudo leer el libro' };
        }

        const sheets = meta.sheets;
        const sheet = kind === 'personal'
            ? sheets.find((s) => s.properties?.sheetId === Number(DEFAULT_PERSONAL_GID))
                || sheets.find((s) => (s.properties?.title || '').toUpperCase().includes('PERSONAL'))
                || sheets[2]
            : sheets.find((s) => (s.properties?.title || '').toUpperCase().includes('REPORTE'))
                || sheets[1];

        if (!sheet?.properties) return { removed: false, reason: 'no_sheet' };

        const title = String(sheet.properties.title || '').replace(/'/g, "''");
        const range = `'${title}'!A3:A`;
        const getUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}`;
        const getRes = await fetch(getUrl, { headers: { Authorization: `Bearer ${token}` } });
        const data = await getRes.json();
        if (!getRes.ok) {
            return { removed: false, reason: 'error', error: data.error?.message || 'No se pudieron leer las filas' };
        }

        const indexes = [];
        const buscado = String(recordId).trim();
        (data.values || []).forEach((row, i) => {
            if (String(row?.[0] || '').trim() === buscado) indexes.push(i + 2);
        });
        if (!indexes.length) return { removed: false, reason: 'not_found' };

        indexes.sort((a, b) => b - a);
        const columnas = kind === 'personal' ? 8 : 17;
        const borrar = indexes.map((startIndex) => ({
            deleteDimension: {
                range: {
                    sheetId: sheet.properties.sheetId,
                    dimension: 'ROWS',
                    startIndex,
                    endIndex: startIndex + 1,
                },
            },
        }));
        const borrado = await enviarCambiosHoja(spreadsheetId, token, borrar);
        if (borrado.ok) return { removed: true };

        const marcar = indexes.map((startIndex) => ({
            repeatCell: {
                range: {
                    sheetId: sheet.properties.sheetId,
                    startRowIndex: startIndex,
                    endRowIndex: startIndex + 1,
                    startColumnIndex: 0,
                    endColumnIndex: columnas,
                },
                cell: {
                    userEnteredValue: { stringValue: 'ELIMINADO' },
                    userEnteredFormat: {
                        textFormat: {
                            foregroundColor: { red: 0.8, green: 0.1, blue: 0.1 },
                            bold: true,
                        },
                    },
                },
                fields: 'userEnteredValue,userEnteredFormat.textFormat',
            },
        }));
        const marcado = await enviarCambiosHoja(spreadsheetId, token, marcar);
        if (marcado.ok) return { removed: false, marked: true };
        return { removed: false, reason: 'error', error: borrado.error || marcado.error || 'No se pudo borrar la fila' };
    } catch (err) {
        return { removed: false, reason: 'error', error: err.message };
    }
}