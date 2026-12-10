// Trino 驱动：/v1/statement 原生协议（POST 起步 + nextUri 轮询），零新依赖。
//  - 每页 data 批回传行（JSON 批，非逐行流；批大小由 Trino 控制）；
//  - 停止 = DELETE nextUri（Trino 取消语义）+ 中断在途 HTTP；超时同路径；
//  - catalog/schema 走 X-Trino-Catalog / X-Trino-Schema 头，database 槽位即 catalog。

import http from 'node:http'
import https from 'node:https'
import { splitStatementsTrino } from './splitter.js'

function cancelError(message = '已取消执行。') {
  const err = new Error(message)
  err.code = 'ECANCEL'
  return err
}

function normalizeServer(raw) {
  return String(raw ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
}

function quoteLiteral(v) {
  if (v == null) return 'NULL'
  if (typeof v === 'number' || typeof v === 'bigint') return String(v)
  return `'${String(v).replace(/'/g, "''")}'`
}

function bindValues(sql, values) {
  if (!Array.isArray(values) || !values.length) return String(sql)
  let i = 0
  return String(sql).replace(/\?/g, () => {
    if (i >= values.length) throw new Error('SQL 参数个数多于占位符。')
    return quoteLiteral(values[i++])
  })
}

function protocolError(error) {
  const msg = error?.message || error?.errorName || 'Trino 查询失败。'
  const err = new Error(msg)
  if (error?.errorName) err.code = error.errorName
  if (error?.errorLocation?.lineNumber != null) err.lineNumber = Number(error.errorLocation.lineNumber)
  return err
}

async function readAll(res) {
  let text = ''
  res.setEncoding('utf8')
  for await (const chunk of res) text += chunk
  return text
}

async function readJson(res) {
  const text = await readAll(res)
  try {
    return { json: JSON.parse(text), text }
  } catch {
    return { json: null, text }
  }
}

export function createImpl(profile, { logger } = {}, deps = {}) {
  const server = normalizeServer(profile.server)
  if (!server) throw new Error('Trino 需要服务器地址。')
  const sslMode = profile.ssl === 'required' || profile.ssl === 'verify' ? profile.ssl : 'disabled'
  const isHttps = sslMode !== 'disabled'
  const port = Number(profile.port) || (isHttps ? 8443 : 8080)
  const rejectUnauthorized = sslMode === 'verify'
  const httpDeps = { httpRequest: http.request.bind(http), httpsRequest: https.request.bind(https), ...deps }

  let connected = false
  let version = null
  let ensuring = null
  let activeReq = null
  let seq = 0

  const defaultOrigin = `${isHttps ? 'https' : 'http'}://${server}:${port}`

  function headers(extra) {
    const h = {
      'X-Trino-User': String(profile.user || 'dsh-db-plugin'),
      'X-Trino-Source': 'dsh-db-plugin',
      Accept: 'application/json',
      Connection: 'close',
      ...extra,
    }
    if (profile.database) h['X-Trino-Catalog'] = String(profile.database)
    if (profile.schema) h['X-Trino-Schema'] = String(profile.schema)
    if (profile.user) {
      h.Authorization = 'Basic ' + Buffer.from(`${profile.user}:${profile.password ?? ''}`).toString('base64')
    }
    return h
  }

  function startRequest(method, target, body, { track = true } = {}) {
    let url
    try { url = new URL(target, defaultOrigin) } catch { url = new URL(defaultOrigin) }
    const secure = url.protocol === 'https:'
    const opts = {
      hostname: url.hostname,
      port: url.port || (secure ? 443 : 80),
      path: url.pathname + url.search,
      method,
      headers: headers(body != null
        ? { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }
        : {}),
      agent: false,
    }
    if (secure) opts.rejectUnauthorized = rejectUnauthorized
    const transport = secure ? httpDeps.httpsRequest : httpDeps.httpRequest
    const req = transport(opts)
    const response = new Promise((resolve, reject) => {
      req.on('response', resolve)
      req.on('error', reject)
    })
    if (body != null) req.end(body)
    else req.end()
    if (track) activeReq = { req, url: url.toString() }
    return { req, response, url: url.toString() }
  }

  const clearActive = (req) => {
    if (activeReq?.req === req) activeReq = null
  }

  async function cancelStatement(nextUri) {
    if (!nextUri) return
    try {
      const { req, response } = startRequest('DELETE', nextUri, null, { track: false })
      const res = await response
      await readAll(res).catch(() => '')
      void req
    } catch { /* 已结束/网络失败：忽略 */ }
  }

  async function execute(sql, { onColumns, onData, onUpdate } = {}, state = null) {
    const post = startRequest('POST', '/v1/statement', String(sql))
    if (state) state.req = post.req
    let res = await post.response
    let { json, text } = await readJson(res)
    let columns = null
    let setSent = false
    let updateSent = false

    for (let page = 0; page < 100_000; page++) {
      if (state?.reason) throw cancelError(state.reason === 'timeout' ? '执行超时。' : undefined)
      if (!json) throw new Error(`Trino 返回了非 JSON 响应（HTTP ${res.statusCode}）：${text.slice(0, 300)}`)
      if (json.error) throw protocolError(json.error)
      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw new Error(`Trino HTTP ${res.statusCode}：${text.slice(0, 300) || '服务器未返回详情。'}`)
      }
      if (!columns && Array.isArray(json.columns)) {
        columns = json.columns.map((c) => ({
          name: String(c.name ?? ''),
          type: String(c.typeSignature?.rawType ?? c.type ?? ''),
        }))
      }
      if (columns && !setSent) {
        onColumns?.(columns)
        setSent = true
      }
      if (Array.isArray(json.data)) {
        for (const row of json.data) onData?.(row)
      }
      if (!updateSent && json.updateCount != null) {
        updateSent = true
        const n = Number(json.updateCount)
        if (Number.isFinite(n)) onUpdate?.(n)
      }
      if (!json.nextUri) return

      const nextUri = new URL(String(json.nextUri), post.url).toString()
      if (state) state.nextUri = nextUri
      const poll = startRequest('GET', nextUri, null)
      if (state) state.req = poll.req
      res = await poll.response
      ;({ json, text } = await readJson(res))
      clearActive(poll.req)
    }
    throw new Error('Trino 分页次数超过上限（100000），已中止。')
  }

  async function rawRows(sql, values) {
    const text = bindValues(sql, values)
    const columns = []
    const rows = []
    await execute(text, {
      onColumns: (cols) => { columns.push(...cols) },
      onData: (row) => rows.push(row),
    })
    return rows.map((row) => Object.fromEntries(columns.map((c, i) => [c.name, row[i]])))
  }

  const ensure = async () => {
    if (connected) return version
    if (ensuring) return ensuring
    ensuring = (async () => {
      const rows = await rawRows('SELECT version() AS v')
      version = String(rows?.[0]?.v ?? '') || null
      connected = true
      return version
    })()
    try {
      return await ensuring
    } catch (err) {
      connected = false
      throw err
    } finally {
      ensuring = null
    }
  }

  const impl = {
    async ensure() { return ensure() },
    get serverVersion() { return version },
    get connected() { return connected },

    async queryRows(sql, values) {
      await ensure()
      return rawRows(sql, values)
    },

    async infoRow() {
      const rows = await this.queryRows(
        'SELECT current_user AS login, current_catalog AS current_db, current_schema AS current_schema, version() AS v')
      const r = rows?.[0] ?? {}
      if (r.v) version = String(r.v)
      return { serverName: server, login: r.login ?? null, currentDb: r.current_db ?? null, currentSchema: r.current_schema ?? null }
    },

    async validate(sql) {
      const statements = splitStatementsTrino(sql)
      if (!statements.length) throw new Error('没有可分析的 SQL 语句。')
      const started = Date.now()
      for (const stmt of statements) {
        const w = (/^\s*([A-Za-z_]+)/.exec(stmt) || [])[1]?.toUpperCase() ?? ''
        if (!['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(w)) {
          throw new Error(`Trino 分析（EXPLAIN VALIDATE）仅支持查询/DML 语句（当前首词 ${w || '(空)'}）。`)
        }
        await rawRows(`EXPLAIN (TYPE VALIDATE) ${stmt}`)
      }
      return { mode: 'validate', durationMs: Date.now() - started }
    },

    async stream(entry, sql, opts, hooks) {
      const statements = splitStatementsTrino(sql)
      if (!statements.length) throw new Error('没有可执行的 SQL 语句。')
      await ensure()
      const state = { req: null, reason: null, nextUri: null }
      const cancelFn = (reason = 'cancel') => {
        state.reason = reason
        const req = state.req
        const next = state.nextUri
        if (req) req.destroy(cancelError(reason === 'timeout' ? '执行超时。' : undefined))
        void cancelStatement(next)
      }
      entry._registerActive?.(() => cancelFn('cancel'))
      let timer = null
      if (opts?.timeoutMs) {
        timer = setTimeout(() => cancelFn('timeout'), Math.min(600_000, Math.max(3_000, opts.timeoutMs)))
        if (timer.unref) timer.unref()
      }
      try {
        for (const stmt of statements) {
          if (state.reason) throw cancelError(state.reason === 'timeout' ? '执行超时。' : undefined)
          state.nextUri = null
          let once = false
          await execute(stmt, {
            onColumns(cols) {
              once = true
              const meta = cols.map((c) => ({ name: c.name, type: c.type || 'unknown' }))
              hooks.onSet?.(meta, cols.map((c) => c.name), cols.map(() => null))
            },
            onData(row) { hooks.onRow?.(row) },
            onUpdate(n) { hooks.onRowsAffected?.(n) },
          }, state)
          if (!once) { /* 无结果集语句（DDL/DML） */ }
        }
      } catch (err) {
        if (state.reason === 'timeout') throw new Error(`执行超时（${Math.round(opts.timeoutMs / 1000)} 秒）。`)
        if (state.reason === 'cancel') throw cancelError()
        hooks.onError?.(err)
        throw err
      } finally {
        if (timer) clearTimeout(timer)
        entry._unregisterActive?.()
      }
    },

    async close() {
      connected = false
      version = null
      const req = activeReq?.req
      activeReq = null
      try { req?.destroy() } catch { /* 已结束 */ }
    },
  }

  void seq
  void logger
  return impl
}

export function disposeAll() {}
