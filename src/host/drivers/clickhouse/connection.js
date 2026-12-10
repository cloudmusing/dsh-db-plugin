// ClickHouse 驱动：HTTP 原生接口（8123/8443），零新依赖。
//  - 语句切分后逐条 POST，JSONCompactEachRowWithNamesAndTypes 流式读行（天然背压）；
//  - 停止 = 中断 HTTP 请求 + 尽力 KILL QUERY query_id；超时同一路径；
//  - Int64/UInt64 输出按字符串（output_format_json_quote_64bit_integers）避免 JS 精度损失。

import http from 'node:http'
import https from 'node:https'
import { splitStatementsClickhouse } from './splitter.js'

const FIRST_WORD = /^\s*(?:\(*\s*)([A-Za-z_]+)/

function firstWord(sql) {
  return (FIRST_WORD.exec(String(sql ?? '')) || [])[1]?.toUpperCase() ?? ''
}

function cancelError(message = '已取消执行。') {
  const err = new Error(message)
  err.code = 'ECANCEL'
  return err
}

function normalizeServer(raw) {
  return String(raw ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
}

function sslModeOf(profile) {
  const mode = profile?.ssl || 'disabled'
  if (mode === 'required' || mode === 'verify') return mode
  return 'disabled'
}

function buildParams(profile, extra) {
  const params = new URLSearchParams()
  if (profile.database) params.set('database', String(profile.database))
  params.set('output_format_json_quote_64bit_integers', '1')
  for (const [k, v] of Object.entries(extra || {})) {
    if (v != null && v !== '') params.set(k, String(v))
  }
  return params
}

async function readAll(res) {
  let text = ''
  res.setEncoding('utf8')
  for await (const chunk of res) text += chunk
  return text
}

async function* linesOf(res) {
  let buf = ''
  res.setEncoding('utf8')
  for await (const chunk of res) {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '')
      buf = buf.slice(idx + 1)
      if (line) yield line
    }
  }
  if (buf.trim()) yield buf
}

function exceptionText(res, text) {
  const code = res.headers?.['x-clickhouse-exception-code']
  const head = code ? `ClickHouse 错误 ${code}：` : `ClickHouse HTTP ${res.statusCode}：`
  return head + (String(text ?? '').trim() || '服务器未返回错误详情。')
}

async function ensureOk(res) {
  if (res.headers?.['x-clickhouse-exception-code'] || res.statusCode < 200 || res.statusCode >= 300) {
    const text = await readAll(res).catch(() => '')
    throw new Error(exceptionText(res, text))
  }
}

export function createImpl(profile, { logger } = {}, deps = {}) {
  const server = normalizeServer(profile.server)
  if (!server) throw new Error('ClickHouse 需要服务器地址。')
  const sslMode = sslModeOf(profile)
  const isHttps = sslMode !== 'disabled'
  const port = Number(profile.port) || (isHttps ? 8443 : 8123)
  const transport = isHttps ? https : http
  const rejectUnauthorized = sslMode === 'verify'
  const auth = profile.user
    ? 'Basic ' + Buffer.from(`${profile.user}:${profile.password ?? ''}`).toString('base64')
    : null
  const httpDeps = { request: transport.request.bind(transport), ...deps }

  let connected = false
  let version = null
  let ensuring = null
  let activeReq = null
  let seq = 0

  const baseQueryId = () => {
    const tab = String(profile.tabId ?? 'tab').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48)
    return `dsh_${tab}_${Date.now().toString(36)}_${++seq}`
  }

  function startRequest(sql, params, queryId) {
    if (queryId) params.set('query_id', queryId)
    const qs = params.toString()
    const headers = {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(sql),
      Connection: 'close',
    }
    if (auth) headers.Authorization = auth
    const req = httpDeps.request({
      hostname: server,
      port,
      path: `/?${qs}`,
      method: 'POST',
      headers,
      rejectUnauthorized,
      agent: false,
    })
    const response = new Promise((resolve, reject) => {
      req.on('response', resolve)
      req.on('error', reject)
    })
    req.end(sql)
    activeReq = { req, queryId }
    return { req, response }
  }

  const clearActive = (req) => {
    if (activeReq?.req === req) activeReq = null
  }

  async function killQuery(queryId) {
    if (!queryId) return
    const escaped = String(queryId).replace(/'/g, "''")
    const sql = `KILL QUERY WHERE query_id = '${escaped}' SYNC`
    try {
      const params = buildParams(profile, {})
      const { req, response } = startRequest(sql, params, null)
      const res = await response
      await readAll(res).catch(() => '')
      void req
    } catch { /* 无权限/连接已断：忽略 */ }
  }

  async function rawQuery(sql, values) {
    let text = String(sql ?? '')
    const params = buildParams(profile, { default_format: 'JSONEachRow' })
    if (Array.isArray(values) && values.length) {
      let i = 0
      text = text.replace(/\?/g, () => `{p${i++}:String}`)
      values.forEach((v, idx) => params.set(`param_p${idx}`, String(v ?? '')))
    }
    const { req, response } = startRequest(text, params, baseQueryId())
    try {
      const res = await response
      await ensureOk(res)
      const out = []
      for await (const line of linesOf(res)) {
        if (!line.trim()) continue
        out.push(JSON.parse(line))
      }
      return out
    } finally {
      clearActive(req)
    }
  }

  const ensure = async () => {
    if (connected) return version
    if (ensuring) return ensuring
    ensuring = (async () => {
      const rows = await rawQuery('SELECT version() AS v')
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

  async function runStreamStatement(statement, hooks, state) {
    const params = buildParams(profile, {
      default_format: 'JSONCompactEachRowWithNamesAndTypes',
    })
    state.queryId = `${state.baseId}_${state.index}`
    const { req, response } = startRequest(statement, params, state.queryId)
    state.req = req
    try {
      const res = await response
      await ensureOk(res)
      let names = null
      let types = null
      let rowIndex = 0
      for await (const line of linesOf(res)) {
        if (state.reason) throw cancelError(state.reason === 'timeout' ? '执行超时。' : undefined)
        let parsed
        try { parsed = JSON.parse(line) } catch { continue }   // DDL/INSERT 的 Ok. 文本
        if (rowIndex === 0) {
          if (!Array.isArray(parsed)) continue
          names = parsed.map((n) => String(n))
        } else if (rowIndex === 1) {
          if (!Array.isArray(parsed) || !names) continue
          types = parsed.map((t) => String(t))
          const meta = names.map((name, i) => ({ name, type: types[i] ?? 'String' }))
          hooks.onSet?.(meta, names, names.map(() => null))
        } else {
          if (!Array.isArray(parsed)) continue
          hooks.onRow?.(parsed)
        }
        rowIndex++
      }
      const summary = res.headers?.['x-clickhouse-summary']
      if (summary) {
        try {
          const n = JSON.parse(summary)
          const written = Number(n?.written_rows ?? 0)
          const w = firstWord(statement)
          if (written > 0 && ['INSERT', 'ALTER'].includes(w)) hooks.onRowsAffected?.(written)
        } catch { /* 摘要非 JSON：忽略 */ }
      }
    } finally {
      state.req = null
      clearActive(req)
    }
  }

  const impl = {
    async ensure() { return ensure() },
    get serverVersion() { return version },
    get connected() { return connected },

    async queryRows(sql, values) {
      await ensure()
      return rawQuery(sql, values)
    },

    async infoRow() {
      const rows = await this.queryRows(
        'SELECT hostName() AS server_name, currentUser() AS login, currentDatabase() AS current_db, version() AS v')
      const r = rows?.[0] ?? {}
      if (r.v) version = String(r.v)
      return { serverName: r.server_name ?? server, login: r.login ?? null, currentDb: r.current_db ?? null }
    },

    async validate(sql) {
      const statements = splitStatementsClickhouse(sql)
      if (!statements.length) throw new Error('没有可分析的 SQL 语句。')
      const started = Date.now()
      for (const stmt of statements) {
        const w = firstWord(stmt)
        const wrap = ['SELECT', 'WITH', 'SHOW', 'DESCRIBE', 'EXPLAIN'].includes(w) ? 'EXPLAIN ' : 'EXPLAIN AST '
        await rawQuery(`${wrap}${stmt}`)
      }
      return { mode: 'explain', durationMs: Date.now() - started }
    },

    async stream(entry, sql, opts, hooks) {
      const statements = splitStatementsClickhouse(sql)
      if (!statements.length) throw new Error('没有可执行的 SQL 语句。')
      await ensure()
      const state = {
        req: null,
        reason: null,
        queryId: null,
        baseId: baseQueryId(),
        index: 0,
      }
      const cancelFn = (reason = 'cancel') => {
        state.reason = reason
        const req = state.req
        const qid = state.queryId
        if (req) req.destroy(cancelError(reason === 'timeout' ? '执行超时。' : undefined))
        void killQuery(qid)
      }
      entry._registerActive?.(() => cancelFn('cancel'))
      let timer = null
      if (opts?.timeoutMs) {
        timer = setTimeout(() => cancelFn('timeout'), Math.min(600_000, Math.max(3_000, opts.timeoutMs)))
        if (timer.unref) timer.unref()
      }
      try {
        for (let i = 0; i < statements.length; i++) {
          if (state.reason) throw cancelError(state.reason === 'timeout' ? '执行超时。' : undefined)
          state.index = i
          await runStreamStatement(statements[i], hooks, state)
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

  return impl
}

export function disposeAll() {}
