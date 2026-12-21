import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { correrTransaccion } from '../src/database/core.js'
import { eliminarReporteEnCola, persistirReporte } from '../src/database/repositories/reportes.js'
import {
  LOTE_MAXIMO,
  SENTENCIAS_COLA,
  construirOperacion,
  consultarConflictos,
  drenarSyncPwa,
  encolarOperacion,
  esCerrado,
  marcaDe,
} from '../src/database/syncPwa.js'

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..')

function fila(parcial = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    folio: 'T-1',
    fecha: '2026-09-15',
    atendio: 'CUADRILLA',
    usuario: 'VECINO',
    direccion: 'CALLE 1',
    colonia_comunidad: 'CENTRO',
    telefono: '0000000000',
    numero_lamparas: 2,
    tipo_lampara: 'LED',
    tipo_falla: 'APAGADA',
    observaciones: 'POSTE',
    referencias: 'ESQUINA',
    entre_calles: 'A Y B',
    estatus: 'Pendiente',
    tipo_localidad: 'Comunidad',
    created_at: '2026-09-15 10:00:00',
    updated_at: '2026-09-15 10:00:00',
    ...parcial,
  }
}

function ligar(query, values = []) {
  const ligados = []
  const sql = query.replace(/\$(\d+)/g, (_, numero) => {
    const valor = values[Number(numero) - 1]
    ligados.push(valor ?? null)
    return '?'
  })
  return { sql, valores: ligados }
}

const ESQUEMA_REPORTES = `
  CREATE TABLE reportes (
    id TEXT PRIMARY KEY,
    folio TEXT NOT NULL,
    fecha TEXT,
    atendio TEXT,
    usuario TEXT,
    direccion TEXT,
    colonia_comunidad TEXT,
    telefono TEXT,
    numero_lamparas INTEGER DEFAULT 1,
    tipo_lampara TEXT,
    tipo_falla TEXT,
    observaciones TEXT,
    referencias TEXT,
    entre_calles TEXT,
    estatus TEXT NOT NULL DEFAULT 'Pendiente',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    tipo_localidad TEXT DEFAULT 'Cabecera municipal (Valle de Santiago)'
  )`

function conTransaccion(db, api) {
  return {
    ...api,
    async transaction(trabajo) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const resultado = await trabajo(api)
        db.exec('COMMIT')
        return resultado
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* la transacción ya estaba cerrada */ }
        throw error
      }
    },
  }
}

function conectar() {
  const db = new DatabaseSync(':memory:')
  db.exec(SENTENCIAS_COLA.join(';\n'))
  const api = {
    async execute(query, values = []) {
      const preparado = ligar(query, values)
      db.prepare(preparado.sql).run(...preparado.valores)
    },
    async select(query, values = []) {
      const preparado = ligar(query, values)
      return db.prepare(preparado.sql).all(...preparado.valores)
    },
    todas() {
      return db.prepare('SELECT secuencia, op, motivo, marca, estado, payload_json, proximo_en, intentos, ultimo_error FROM sync_pwa ORDER BY secuencia').all()
    },
  }
  return conTransaccion(db, api)
}

function baseReportes() {
  const db = new DatabaseSync(':memory:')
  db.exec(ESQUEMA_REPORTES)
  db.exec(SENTENCIAS_COLA.join(';\n'))
  const api = {
    async execute(query, values = []) {
      const preparado = ligar(query, values)
      db.prepare(preparado.sql).run(...preparado.valores)
    },
    async select(query, values = []) {
      const preparado = ligar(query, values)
      return db.prepare(preparado.sql).all(...preparado.valores)
    },
    todas() {
      return db.prepare('SELECT secuencia, op, motivo, marca, estado, payload_json, ultimo_error FROM sync_pwa ORDER BY secuencia').all()
    },
    reportes() {
      return db.prepare('SELECT id, folio, fecha, created_at, updated_at, observaciones, estatus FROM reportes ORDER BY id').all()
    },
    orden: [],
  }
  const original = api.execute
  api.execute = async (query, values) => {
    api.orden.push(String(query).replace(/\s+/g, ' ').trim())
    return original(query, values)
  }
  return conTransaccion(db, api)
}

function fallarEn(base, fragmento) {
  return {
    orden: base.orden,
    reportes: () => base.reportes(),
    todas: () => base.todas(),
    async execute(query, values) {
      if (String(query).includes(fragmento)) throw new Error('fallo_forzado')
      return base.execute(query, values)
    },
    select: (query, values) => base.select(query, values),
    async transaction(trabajo) {
      return base.transaction(async (tx) => trabajo({
        async execute(query, values) {
          if (String(query).includes(fragmento)) throw new Error('fallo_forzado')
          return tx.execute(query, values)
        },
        select: (query, values) => tx.select(query, values),
      }))
    },
  }
}

test('la marca crece dentro del mismo segundo y sigue siendo posterior a CURRENT_TIMESTAMP', () => {
  const base = '2026-09-15 12:00:01'
  const primera = marcaDe(base, 1)
  const segunda = marcaDe(base, 2)
  const siguienteSegundo = marcaDe('2026-09-15 12:00:02', 3)
  assert.equal(primera > base, true)
  assert.equal(segunda > primera, true)
  assert.equal(siguienteSegundo > segunda, true)
  assert.equal(primera.length <= 40, true)
})

test('alta, edición, cierre, días hábiles y eliminación salen como operaciones distintas', async () => {
  const conn = conectar()
  await encolarOperacion(fila({ estatus: 'En espera' }), null, conn)
  await encolarOperacion(fila({ estatus: 'Pendiente', observaciones: 'SIGUE' }), null, conn)
  await encolarOperacion(fila({ estatus: 'Urgente' }), null, conn)
  await encolarOperacion(fila({ estatus: 'Otro(cable)' }), null, conn)
  await encolarOperacion(fila({ estatus: 'Atendido' }), null, conn)
  await encolarOperacion(fila({ estatus: 'Atendida' }), null, conn)
  await encolarOperacion(fila({ estatus: 'Pendiente' }), 'eliminado', conn)
  const filas = conn.todas()
  assert.deepEqual(filas.map((item) => item.op), ['upsert', 'upsert', 'upsert', 'upsert', 'baja', 'baja', 'baja'])
  assert.deepEqual(filas.map((item) => item.motivo), [null, null, null, null, 'atendido', 'atendido', 'eliminado'])
  assert.equal(filas.length, 7)
  assert.equal(new Set(filas.map((item) => item.marca)).size, 7)
  const marcas = filas.map((item) => item.marca)
  assert.deepEqual([...marcas].sort(), marcas)
  const editada = JSON.parse(filas[1].payload_json)
  assert.equal(editada.reporte.observaciones, 'SIGUE')
  assert.equal(editada.reporte.fecha, '2026-09-15')
  assert.equal(editada.reporte.created_at, '2026-09-15 10:00:00')
  assert.equal(editada.reporte.updated_at, filas[1].marca)
  assert.equal(Object.hasOwn(editada.reporte, 'foto1'), false)
})

test('sin red la cola permanece y el reintento confirmado no se duplica', async () => {
  const conn = conectar()
  await encolarOperacion(fila(), null, conn)
  let envios = 0
  const caido = await drenarSyncPwa({
    conn,
    enviar() {
      envios += 1
      const error = new Error('sin_conexion')
      error.codigo = 'sin_conexion'
      throw error
    },
  })
  assert.equal(caido.motivo, 'sin_conexion')
  assert.equal(conn.todas()[0].estado, 'pendiente')
  assert.equal(envios, 1)
  const detenido = await drenarSyncPwa({
    conn,
    enviar() {
      envios += 1
      return { resultados: [{ resultado: 'aplicado' }] }
    },
  })
  assert.equal(detenido.enviados, 0)
  assert.equal(envios, 1)
  await conn.execute(`UPDATE sync_pwa SET proximo_en = '2000-01-01 00:00:00' WHERE estado = 'pendiente'`)
  const recuperado = await drenarSyncPwa({
    conn,
    enviar() {
      envios += 1
      return { resultados: [{ resultado: 'idempotente' }] }
    },
  })
  assert.equal(recuperado.enviados, 1)
  assert.equal(conn.todas()[0].estado, 'enviado')
  await drenarSyncPwa({
    conn,
    enviar() {
      envios += 1
      return { resultados: [] }
    },
  })
  assert.equal(envios, 2)
})

test('un conflicto no se reenvía y el lote se corta en 200', async () => {
  const conn = conectar()
  await encolarOperacion(fila({ id: '22222222-2222-4222-8222-222222222222', folio: 'A' }), null, conn)
  await encolarOperacion(fila({ id: '33333333-3333-4333-8333-333333333333', folio: 'B' }), null, conn)
  const conflicto = await drenarSyncPwa({
    conn,
    enviar() {
      return { resultados: [{ resultado: 'aplicado' }, { resultado: 'conflicto' }] }
    },
  })
  assert.equal(conflicto.enviados, 1)
  assert.equal(conn.todas().map((item) => item.estado).join(','), 'enviado,conflicto')
  const extra = LOTE_MAXIMO + 1
  for (let i = 0; i < extra; i += 1) {
    await encolarOperacion(fila({ id: `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`, folio: `F-${i}` }), null, conn)
  }
  const tamanos = []
  await drenarSyncPwa({
    conn,
    enviar(cuerpo) {
      tamanos.push(cuerpo.operaciones.length)
      return { resultados: cuerpo.operaciones.map(() => ({ resultado: 'aplicado' })) }
    },
  })
  assert.deepEqual(tamanos, [LOTE_MAXIMO, 1])
  assert.equal(conn.todas()[1].estado, 'conflicto')
})

test('token no autorizado conserva la operación', async () => {
  const conn = conectar()
  await encolarOperacion(fila(), null, conn)
  const respuesta = await drenarSyncPwa({
    conn,
    enviar() {
      const error = new Error('no_autorizado')
      error.codigo = 'no_autorizado'
      throw error
    },
  })
  assert.equal(respuesta.motivo, 'no_autorizado')
  assert.equal(conn.todas()[0].estado, 'pendiente')
  assert.equal(conn.todas()[0].intentos, 1)
})

test('la clasificación no trata un estatus abierto como baja', () => {
  assert.equal(esCerrado('Atendido'), true)
  assert.equal(esCerrado('Atendida'), true)
  assert.equal(esCerrado('Pendiente'), false)
  assert.equal(construirOperacion(fila({ estatus: 'Urgente' }), null, marcaDe('2026-09-15 12:00:01', 1)).op, 'upsert')
})

test('Google Sheets conserva su cola y su comando', () => {
  const reportes = readFileSync(join(raiz, 'src', 'database', 'repositories', 'reportes.js'), 'utf8')
  const cola = readFileSync(join(raiz, 'src', 'database', 'repositories', 'syncQueue.js'), 'utf8')
  const rust = readFileSync(join(raiz, 'src-tauri', 'src', 'lib.rs'), 'utf8')
  assert.match(reportes, /enqueueRecord\('reportes', record\.id, record\)/)
  assert.match(reportes, /processSyncQueue\('reportes'\)/)
  assert.match(cola, /send_gas_record/)
  assert.match(cola, /action: 'upsert'/)
  assert.match(rust, /send_gas_record/)
  assert.doesNotMatch(cola, /sync_pwa/)
})

test('el comando de la PWA no entrega el token a JavaScript', () => {
  const rust = readFileSync(join(raiz, 'src-tauri', 'src', 'sync_pwa.rs'), 'utf8')
  const interfaz = ['reportes.js', 'registros-reportes.js', 'main.js']
    .map((archivo) => readFileSync(join(raiz, 'src', archivo), 'utf8'))
    .join('\n')
  assert.match(rust, /Authorization/)
  assert.match(rust, /keyring::Entry/)
  assert.match(rust, /\/api\/sync\/reportes/)
  assert.match(rust, /\.post\(/)
  assert.doesNotMatch(rust, /\.put\(|\.patch\(/)
  assert.doesNotMatch(rust, /CIPHER_KEY|obfuscate/)
  assert.doesNotMatch(interfaz, /ALUMBRADO_PWA_SYNC_TOKEN|enviar_sync_pwa/)
  const guardar = reportesFuente(reportesEntre('export async function saveReporte', 'export async function marcarReporteAtendido'))
  assert.ok(guardar.indexOf('persistirReporte') < guardar.indexOf('enqueueRecord'))
  const borrar = reportesFuente(reportesEntre('export async function deleteReporte', 'export async function getReporteById'))
  assert.ok(borrar.indexOf('eliminarReporteEnCola') < borrar.indexOf('idbDelete'))
})

function reportesFuente(fragmento) {
  return fragmento
}

function reportesEntre(inicio, fin) {
  const texto = readFileSync(join(raiz, 'src', 'database', 'repositories', 'reportes.js'), 'utf8')
  return texto.slice(texto.indexOf(inicio), texto.indexOf(fin))
}

test('si la transacción dedicada no está disponible, el reporte no se guarda', async () => {
  const conn = baseReportes()
  conn.transaction = (trabajo) => correrTransaccion(async () => {
    throw new Error('command sync_tx_iniciar not found')
  }, conn, trabajo)
  await assert.rejects(() => persistirReporte(conn, fila()), /no se modificó/)
  assert.equal(conn.reportes().length, 0)
  assert.equal(conn.todas().length, 0)
})

test('si la transacción dedicada falla a medias, se revierte y el reporte no se guarda', async () => {
  const conn = baseReportes()
  const llamadas = []
  conn.transaction = (trabajo) => correrTransaccion(async (comando) => {
    llamadas.push(comando)
    if (comando === 'sync_tx_ejecutar') throw new Error('transaccion_fallida')
  }, conn, trabajo)
  await assert.rejects(() => persistirReporte(conn, fila()), /transaccion_fallida/)
  assert.deepEqual(llamadas, ['sync_tx_iniciar', 'sync_tx_ejecutar', 'sync_tx_revertir'])
  assert.equal(conn.reportes().length, 0)
  assert.equal(conn.todas().length, 0)
})

test('un reporte se guarda aunque la cola de sincronización todavía no exista', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(ESQUEMA_REPORTES)
  const api = {
    async execute(query, values = []) {
      const preparado = ligar(query, values)
      db.prepare(preparado.sql).run(...preparado.valores)
    },
    async select(query, values = []) {
      const preparado = ligar(query, values)
      return db.prepare(preparado.sql).all(...preparado.valores)
    },
  }
  const conn = conTransaccion(db, api)
  const guardado = await persistirReporte(conn, fila())
  assert.equal(guardado.folio, 'T-1')
  const reportes = db.prepare('SELECT id FROM reportes').all()
  const cola = db.prepare('SELECT op, estado FROM sync_pwa').all()
  assert.equal(reportes.length, 1)
  assert.equal(cola.length, 1)
  assert.equal(cola[0].op, 'upsert')
  assert.equal(cola[0].estado, 'pendiente')
})

test('si falla la inserción en la cola, el reporte no se guarda', async () => {
  const conn = fallarEn(baseReportes(), 'INSERT INTO sync_pwa')
  await assert.rejects(() => persistirReporte(conn, fila()), /fallo_forzado/)
  assert.equal(conn.reportes().length, 0)
  assert.equal(conn.todas().length, 0)
})

test('si falla el guardado del reporte, no queda una operación en la cola', async () => {
  const conn = fallarEn(baseReportes(), 'INSERT OR REPLACE INTO reportes')
  await assert.rejects(() => persistirReporte(conn, fila()), /fallo_forzado/)
  assert.equal(conn.reportes().length, 0)
  assert.equal(conn.todas().length, 0)
})

test('si no se puede registrar la baja, el reporte no se elimina', async () => {
  const base = baseReportes()
  await persistirReporte(base, fila())
  const antes = base.todas().length
  const fragil = {
    reportes: () => base.reportes(),
    todas: () => base.todas(),
    async execute(query, values) {
      if (String(query).includes('INSERT INTO sync_pwa')) throw new Error('fallo_forzado')
      return base.execute(query, values)
    },
    select: (query, values) => base.select(query, values),
  }
  await assert.rejects(() => eliminarReporteEnCola(fragil, fila().id), /sigue guardado/)
  assert.equal(fragil.reportes().length, 1)
  assert.equal(fragil.todas().length, antes)
  assert.equal(fragil.todas().some((item) => item.op === 'baja'), false)
})

test('la baja queda registrada antes del borrado y se revierte si el borrado falla', async () => {
  const conn = baseReportes()
  await persistirReporte(conn, fila())
  await eliminarReporteEnCola(conn, fila().id)
  assert.equal(conn.reportes().length, 0)
  assert.deepEqual(conn.todas().map((item) => item.op), ['upsert', 'baja'])
  const ultimaCola = conn.orden.findLastIndex((sql) => sql.includes('INSERT INTO sync_pwa'))
  const borrado = conn.orden.findIndex((sql) => sql.includes('DELETE FROM reportes'))
  assert.equal(ultimaCola >= 0 && ultimaCola < borrado, true)
  const fragil = fallarEn(baseReportes(), 'DELETE FROM reportes')
  await persistirReporte(fragil, fila({ id: '55555555-5555-4555-8555-555555555555', folio: 'T-BAJA' }))
  await assert.rejects(() => eliminarReporteEnCola(fragil, '55555555-5555-4555-8555-555555555555'), /fallo_forzado/)
  assert.equal(fragil.reportes().length, 1)
  assert.deepEqual(fragil.todas().map((item) => item.op), ['upsert'])
})

test('más de 200 operaciones pendientes salen en lotes sucesivos y en orden', async () => {
  const conn = conectar()
  for (let i = 0; i < LOTE_MAXIMO + 1; i += 1) {
    await encolarOperacion(fila({ id: `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`, folio: `L-${i}` }), null, conn)
  }
  const tamanos = []
  const folios = []
  await drenarSyncPwa({
    conn,
    enviar(cuerpo) {
      tamanos.push(cuerpo.operaciones.length)
      folios.push(cuerpo.operaciones[0].reporte.folio, cuerpo.operaciones.at(-1).reporte.folio)
      return { resultados: cuerpo.operaciones.map(() => ({ resultado: 'aplicado' })) }
    },
  })
  assert.deepEqual(tamanos, [LOTE_MAXIMO, 1])
  assert.deepEqual(folios, ['L-0', `L-${LOTE_MAXIMO - 1}`, `L-${LOTE_MAXIMO}`, `L-${LOTE_MAXIMO}`])
  assert.equal(conn.todas().every((item) => item.estado === 'enviado'), true)
})

test('un conflicto se consulta sin modificarse y no se vuelve a enviar', async () => {
  const conn = conectar()
  await encolarOperacion(fila(), null, conn)
  await drenarSyncPwa({
    conn,
    enviar() {
      return { resultados: [{ resultado: 'conflicto' }] }
    },
  })
  const antes = JSON.stringify(conn.todas())
  const consulta = await consultarConflictos(conn)
  assert.equal(JSON.stringify(conn.todas()), antes)
  assert.equal(consulta.length, 1)
  assert.equal(consulta[0].estado, 'conflicto')
  assert.equal(consulta[0].operacion.reporte.folio, 'T-1')
  assert.equal(consulta[0].operacion.reporte.fecha, '2026-09-15')
  let envios = 0
  await drenarSyncPwa({
    conn,
    enviar() {
      envios += 1
      return { resultados: [{ resultado: 'aplicado' }] }
    },
  })
  assert.equal(envios, 0)
  assert.equal(conn.todas()[0].estado, 'conflicto')
})

test('un error de red deja la operación pendiente', async () => {
  const conn = conectar()
  await encolarOperacion(fila(), null, conn)
  let envios = 0
  const respuesta = await drenarSyncPwa({
    conn,
    enviar() {
      envios += 1
      const error = new Error('sin_conexion')
      error.codigo = 'sin_conexion'
      throw error
    },
  })
  assert.equal(respuesta.motivo, 'sin_conexion')
  assert.equal(envios, 1)
  assert.equal(conn.todas().length, 1)
  assert.equal(conn.todas()[0].estado, 'pendiente')
})

test('el fallo al retirar la credencial no revela el token ni pierde la operación', async () => {
  const conn = conectar()
  await encolarOperacion(fila(), null, conn)
  const respuesta = await drenarSyncPwa({
    conn,
    enviar() {
      const error = new Error('credencial_archivo_temporal token secreto-de-prueba')
      error.codigo = 'credencial_archivo_temporal'
      throw error
    },
  })
  assert.equal(respuesta.motivo, 'credencial_archivo_temporal')
  assert.equal(conn.todas()[0].estado, 'pendiente')
  assert.equal(conn.todas()[0].ultimo_error, 'credencial_archivo_temporal')
  assert.equal(JSON.stringify(conn.todas()).includes('secreto-de-prueba'), false)
})

test('dos cambios del mismo reporte en el mismo segundo conservan orden y datos originales', async () => {
  const conn = baseReportes()
  await persistirReporte(conn, fila({ observaciones: 'UNO' }))
  const creado = conn.reportes()[0].created_at
  await persistirReporte(conn, fila({ observaciones: 'DOS', fecha: '2026-09-15' }))
  const guardado = conn.reportes()[0]
  assert.equal(guardado.created_at, creado)
  assert.equal(guardado.fecha, '2026-09-15')
  const operaciones = conn.todas()
  assert.equal(operaciones.length, 2)
  assert.equal(operaciones[0].secuencia < operaciones[1].secuencia, true)
  assert.equal(operaciones[0].marca < operaciones[1].marca, true)
  assert.equal(JSON.parse(operaciones[0].payload_json).reporte.observaciones, 'UNO')
  assert.equal(JSON.parse(operaciones[1].payload_json).reporte.observaciones, 'DOS')
  assert.equal(JSON.parse(operaciones[1].payload_json).reporte.fecha, '2026-09-15')
  assert.equal(JSON.parse(operaciones[1].payload_json).reporte.created_at, creado)
  const enviadas = []
  await drenarSyncPwa({
    conn,
    enviar(cuerpo) {
      enviadas.push(...cuerpo.operaciones.map((operacion) => operacion.reporte.observaciones))
      return { resultados: cuerpo.operaciones.map(() => ({ resultado: 'aplicado' })) }
    },
  })
  assert.deepEqual(enviadas, ['UNO', 'DOS'])
})

test('una operación idempotente no se vuelve a enviar', async () => {
  const conn = conectar()
  await encolarOperacion(fila(), null, conn)
  await drenarSyncPwa({
    conn,
    enviar() {
      return { resultados: [{ resultado: 'idempotente' }] }
    },
  })
  assert.equal(conn.todas()[0].estado, 'enviado')
  let envios = 0
  await drenarSyncPwa({
    conn,
    enviar() {
      envios += 1
      return { resultados: [{ resultado: 'aplicado' }] }
    },
  })
  assert.equal(envios, 0)
  assert.equal(conn.todas().length, 1)
})

test('lo rechazado o no autorizado permanece guardado', async () => {
  const conn = conectar()
  await encolarOperacion(fila({ id: '77777777-7777-4777-8777-777777777777', folio: 'RECHAZO' }), null, conn)
  await drenarSyncPwa({
    conn,
    enviar() {
      return { resultados: [{ resultado: 'rechazado' }] }
    },
  })
  assert.equal(conn.todas()[0].estado, 'conflicto')
  assert.equal((await consultarConflictos(conn))[0].operacion.reporte.folio, 'RECHAZO')
  for (let i = 0; i < LOTE_MAXIMO + 1; i += 1) {
    await encolarOperacion(fila({ id: `88888888-8888-4888-8888-${String(i).padStart(12, '0')}`, folio: `N-${i}` }), null, conn)
  }
  let envios = 0
  const respuesta = await drenarSyncPwa({
    conn,
    enviar() {
      envios += 1
      const error = new Error('no_autorizado')
      error.codigo = 'no_autorizado'
      throw error
    },
  })
  assert.equal(respuesta.motivo, 'no_autorizado')
  assert.equal(envios, 1)
  const pendientes = conn.todas().filter((item) => item.folio === undefined && item.estado === 'pendiente')
  assert.equal(conn.todas().filter((item) => item.estado === 'pendiente').length, LOTE_MAXIMO + 1)
  assert.equal(conn.todas().filter((item) => item.estado === 'conflicto').length, 1)
  assert.equal(pendientes.length, LOTE_MAXIMO + 1)
})
