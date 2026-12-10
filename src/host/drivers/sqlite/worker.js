// SQLite 执行线程：同步的 node:sqlite 放在 worker 里跑，主线程 terminate 即取消。
// 协议（parentPort）：{id,cmd} → 多条 {id,type,...}，流式行批次等待 ack 再继续。

import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'

const state = {
  db: null,
  error: null,
  ackResolve: null,
}

function send(msg) {
  parentPort.postMessage(msg)
}

function fail(id, err) {
  send({
    id,
    type: 'error',
    error: {
      message: err?.message ?? String(err),
      code: err?.code ?? err?.errcode ?? null,
    },
  })
}

function openDb() {
  if (state.db) return state.db
  if (state.error) throw state.error
  try {
    state.db = new DatabaseSync(workerData.filePath, {
      readOnly: workerData.readOnly === true,
      timeout: workerData.timeout ?? 5000,
      allowExtension: false,
    })
    return state.db
  } catch (err) {
    state.error = err
    throw err
  }
}

const DML_RE = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i

function dateInfoOf(type) {
  const t = String(type ?? '').toUpperCase()
  if (!t) return null
  if (t.includes('DATETIME') || t.includes('TIMESTAMP')) return { name: 'DateTime2', scale: 3 }
  if (t.includes('TIME')) return { name: 'Time', scale: 3 }
  if (t.includes('DATE')) return { name: 'Date', scale: 0 }
  return null
}

async function waitAck() {
  return new Promise((resolve) => { state.ackResolve = resolve })
}

async function runStream(id, statements) {
  const db = openDb()
  for (const sql of statements) {
    const stmt = db.prepare(sql)
    let cols = []
    try { cols = stmt.columns() } catch { cols = [] }
    if (cols.length > 0) {
      stmt.setReturnArrays(true)
      stmt.setReadBigInts(true)
      const names = cols.map((c) => c.name)
      const dateTypes = cols.map((c) => dateInfoOf(c.type))
      const cellTypes = cols.map((c) => String(c.type ?? ''))
      send({ id, type: 'set', meta: { engine: workerData.engine || 'sqlite' }, names, dateTypes, cellTypes })
      let rows = []
      for (const row of stmt.iterate()) {
        rows.push(row)
        if (rows.length >= 500) {
          send({ id, type: 'rows', rows })
          await waitAck()
          rows = []
        }
      }
      if (rows.length) {
        send({ id, type: 'rows', rows })
        await waitAck()
      }
    } else {
      const res = stmt.run()
      const changes = Number(res?.changes ?? 0)
      if (changes > 0 || DML_RE.test(sql)) send({ id, type: 'affected', rowsAffected: changes })
    }
  }
  send({ id, type: 'done' })
}

async function runQuery(id, sql, values, options = {}) {
  const db = openDb()
  const stmt = db.prepare(sql)
  if (options.arrays) {
    stmt.setReturnArrays(true)
    stmt.setReadBigInts(true)
    const cols = stmt.columns().map((c) => ({ name: c.name, type: c.type }))
    const rows = stmt.all(...(values || []))
    send({ id, type: 'query', rows, columns: cols })
    return
  }
  const rows = stmt.all(...(values || []))
  send({ id, type: 'query', rows })
}

parentPort.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return
  if (msg.type === 'ack') {
    const resolve = state.ackResolve
    state.ackResolve = null
    resolve?.()
    return
  }
  const { id, cmd } = msg
  try {
    if (cmd === 'ping') {
      const db = openDb()
      let version = null
      try { version = String(db.prepare('SELECT sqlite_version() AS v').get()?.v ?? '') } catch {}
      send({ id, type: 'pong', version })
    } else if (cmd === 'stream') {
      await runStream(id, msg.statements || [])
    } else if (cmd === 'query') {
      await runQuery(id, msg.sql, msg.values, msg.options)
    } else if (cmd === 'close') {
      try { state.db?.close() } catch {}
      state.db = null
      send({ id, type: 'closed' })
      process.exit(0)
    } else {
      throw new Error(`未知命令：${cmd}`)
    }
  } catch (err) {
    fail(id, err)
  }
})
