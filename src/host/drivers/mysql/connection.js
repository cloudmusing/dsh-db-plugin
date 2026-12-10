// MySQL（mysql2）驱动实现：每页签一条连接；EventEmitter 流式（fields/result + pause/resume 背压，
// multipleStatements 整批单发）；停止/超时 = 同凭据短连接 KILL QUERY <id>（杀同账号线程无需额外
// 权限，会话存活；destroy 仅兜底）；dateStrings 让 DATE/DATETIME/TIMESTAMP/TIME 以服务端原样
// 字符串返回——dateTypes 全 null、clip 直通（绕开时区/精度整块问题）。
//
// 加载纪律（README 前科）：mysql2 经 createRequire 惰性 require——未连接不加载，且绕开宿主
// ESM 解析钩子对第三方裸包名的 createRequire.resolve.paths 崩溃。宿主代码禁止裸 import('mysql2')。
//
// mysql2 口径（lib/ 逐行核实）：
//  - conn.query(sql) 无回调形态返回 EventEmitter：'fields' 每结果集触发（DML 集载荷 undefined）、
//    'result' 给行数组（rowsAsArray）或 DML 的 ResultSetHeader（affectedRows）、'error'、'end'；
//  - 该返回对象定义了会抛错的 then()——链路上不得 await 它；
//  - 批内任一语句出错服务器即中止余句（多语句协议行为）：首错即止，连接仍可复用；
//  - pause()/resume() 实现良好（暂停缓存包、resume 逐包重放，处理函数内可再 pause）。

import { createRequire } from 'node:module'
import { splitStatementsMysql } from './plan.js'

const requireFromHere = createRequire(import.meta.url)

// mysql2 TypeCode（lib/constants/types.js）→ 显示名。列头 type 为展示件，P0 出名字；
// 全类型串（int unsigned / decimal(10,2)）P1 从 information_schema 精修。
const TYPE_NAMES = {
  0x00: 'decimal', 0x01: 'tinyint', 0x02: 'smallint', 0x03: 'int', 0x04: 'float',
  0x05: 'double', 0x06: 'null', 0x07: 'timestamp', 0x08: 'bigint', 0x09: 'mediumint',
  0x0a: 'date', 0x0b: 'time', 0x0c: 'datetime', 0x0d: 'year', 0x0e: 'date',
  0x0f: 'varchar', 0x10: 'bit', 0x11: 'timestamp', 0x12: 'datetime', 0x13: 'time',
  0xf5: 'json', 0xf6: 'decimal', 0xf7: 'enum', 0xf8: 'set',
  0xf9: 'tinyblob', 0xfa: 'mediumblob', 0xfb: 'longblob', 0xfc: 'blob',
  0xfd: 'varchar', 0xfe: 'char', 0xff: 'geometry',
}

function colMeta(fields) {
  const meta = (fields ?? []).map((f) => ({
    name: f?.name ?? '',
    type: TYPE_NAMES[f?.type] ?? `type${f?.type ?? '?'}`,
  }))
  return { names: meta.map((m) => m.name), meta, dateTypes: meta.map(() => null) }
}

/** 错误归一：挂 code/errno（errJson 透传）；1064 文本多含 "at line N"——回填行号优于省略。 */
function normalizeErr(e) {
  const err = e instanceof Error ? e : new Error(String(e?.message ?? e))
  if (e?.code !== undefined) err.code = e.code
  if (e?.errno !== undefined) err.errno = e.errno
  if (e?.sqlMessage && e.message !== e.sqlMessage) err.sqlMessage = e.sqlMessage
  const m = /at line (\d+)/i.exec(String(err.message ?? ''))
  if (m && err.lineNumber === undefined) err.lineNumber = Number(m[1])
  return err
}

/** preferred 档判定：SSL 被拒的特征错误码（服务器不支持 SSL / 握手失败）。 */
function looksLikeSslRefusal(e) {
  return ['HANDSHAKE_NO_SSL_SUPPORT', 'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE', 'ERR_SSL_WRONG_VERSION_NUMBER',
    'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC', 'ECONNRESET'].includes(String(e?.code ?? ''))
}

// ── KILL 短连接池：按凭据签名共享（同凭据页签并行停止不各开新连）；上限 2 条空闲 ──
const killPools = new Map()   // key → { idle: conn[], factory }

async function acquireKillConn(key, factory) {
  const pool = killPools.get(key)
  if (pool?.idle.length) return pool.idle.pop()
  return factory()
}

function releaseKillConn(key, conn) {
  const pool = killPools.get(key)
  if (!pool || pool.idle.length >= 2) { try { conn.end() } catch { /* 已断开 */ } return }
  pool.idle.push(conn)
}

export function disposeAll() {
  for (const [key, pool] of killPools) {
    for (const c of pool.idle) { try { c.end() } catch { /* 已断开 */ } }
    killPools.delete(key)
  }
}

/** 创建 mysql 引擎实现（每页签 ConnEntry 持一份）。deps.mysql 可注入假模块（免库测试）。 */
export function createImpl(profile, { logger } = {}, deps = {}) {
  const loadMysql = deps.loadMysql ?? (() => requireFromHere('mysql2'))
  let mysql = null
  let conn = null
  let connGen = 0           // 连接世代：destroy 后旧回调不再落账
  let threadId = null       // 本页签连接的 CONNECTION_ID()（KILL QUERY 目标）
  let version = null        // 服务器版本串（EXPLAIN ANALYZE 等 8.0.18+ 门槛）
  let connecting = null

  const sslOpts = (mode) => {
    if (mode === 'disabled') return false
    if (mode === 'verify') return { rejectUnauthorized: true }   // 对象形态默认即 true，显式写明口径
    return { rejectUnauthorized: false }                         // required（只加密不验证书）
  }
  const baseCfg = (mode) => {
    const cfg = {
      host: profile.server,
      port: Number(profile.port) || 3306,
      user: profile.user,
      password: profile.password,
      database: profile.database || undefined,
      multipleStatements: true,
      rowsAsArray: true,
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      connectTimeout: 15_000,
    }
    if (mode && mode !== 'disabled') cfg.ssl = sslOpts(mode)
    return cfg
  }

  const openConn = (cfg) => new Promise((resolve, reject) => {
    const c = mysql.createConnection(cfg)
    c.connect((err) => {
      if (err) { try { c.destroy() } catch { /* 未建成 */ }; reject(normalizeErr(err)); return }
      resolve(c)
    })
  })

  const ensure = async () => {
    if (conn) return conn
    if (connecting) return connecting
    connecting = (async () => {
      mysql ?? (mysql = loadMysql())
      const mode = profile.ssl || 'disabled'
      let c
      try {
        c = await openConn(baseCfg(mode === 'preferred' ? 'required' : mode))
      } catch (e) {
        // preferred：SSL 握手被拒 → 降级明文重连一次（驱动无内置回退）
        if (mode === 'preferred' && looksLikeSslRefusal(e)) c = await openConn(baseCfg('disabled'))
        else throw e
      }
      conn = c
      const gen = ++connGen
      c.on('error', (err) => {
        if (gen !== connGen) return
        conn = null
        logger?.warn?.(`dsh-db-plugin: MySQL 连接错误: ${err?.message ?? err}`)
      })
      // 记 CONNECTION_ID（KILL QUERY 目标）+ VERSION（EXPLAIN ANALYZE 等版本门槛）；
      // rowsAsArray 生效 → 行为按位置数组
      const { rows } = await callbackQuery(c, 'SELECT CONNECTION_ID() AS id, VERSION() AS v')
      const r0 = rows?.[0] ?? []
      threadId = Array.isArray(r0) ? r0[0] : r0.id ?? null
      version = Array.isArray(r0) ? String(r0[1] ?? '') : String(r0.v ?? '')
      return c
    })()
    try {
      return await connecting
    } finally {
      connecting = null
    }
  }

  /** 缓冲查询（目录/内部小查询）：per-query 覆盖 rowsAsArray=false → 按列名对象行；? 占位参数化。 */
  const callbackQuery = (c, sql, values) => new Promise((resolve, reject) => {
    const opts = { sql, rowsAsArray: false }
    if (values !== undefined) opts.values = values
    c.query(opts, (err, rows, fields) => (err ? reject(normalizeErr(err)) : resolve({ rows, fields })))
  })

  const impl = {
    async ensure() { await ensure(); return version || null },
    get serverVersion() { return version },

    get connected() { return !!conn },

    /** 缓冲对象行查询（mysql/catalog 用）；带参走 ? 占位（information_schema 查询参数化）。 */
    async queryRows(sql, values) {
      const c = await ensure()
      const { rows } = await callbackQuery(c, sql, values)
      return rows ?? []
    },

    async infoRow() {
      const c = await ensure()
      const { rows } = await callbackQuery(c, 'SELECT @@hostname AS server_name, CURRENT_USER() AS `login`, DATABASE() AS current_db')
      const r = rows?.[0] ?? {}
      return { serverName: r.server_name ?? null, login: r.login ?? null, currentDb: r.current_db ?? null }
    },

    /**
     * 分析校验（/api/db/parse 的 mysql 口径：EXPLAIN=编译档——语法+绑定+计划生成，不执行语句本体）。
     * 首词白名单外（DDL/工具语句 EXPLAIN 本身不支持）给明确提示，不给误导性"语法错误"；
     * EXPLAIN 前缀与语句同行拼接——1064 错误的 "at line N" 行号与用户原文对齐。
     */
    async validate(sql) {
      const text = String(sql ?? '')
      const modeRows = await this.queryRows('SELECT @@SESSION.sql_mode AS sql_mode')
      const sqlMode = String(modeRows?.[0]?.sql_mode ?? '')
      const options = {
        backslashStrings: !/(?:^|,)NO_BACKSLASH_ESCAPES(?:,|$)/i.test(sqlMode),
        ansiQuotes: /(?:^|,)ANSI_QUOTES(?:,|$)/i.test(sqlMode),
      }
      const allow = ['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'TABLE']
      const statements = splitStatementsMysql(text, options).filter((s) => /[A-Za-z]/.test(s))
      if (!statements.length) throw new Error('没有可分析的 SQL 语句。')
      for (const stmt of statements) {
        const first = (/^[\s(;]*([A-Za-z_]+)/.exec(stmt) || [])[1]?.toUpperCase() ?? ''
        if (!allow.includes(first)) {
          throw new Error(`分析（EXPLAIN 编译校验）仅支持 ${allow.join('/')} 语句（当前首词 ${first || '(空)'}）——MySQL 无服务端纯语法校验（PARSEONLY）。`)
        }
      }
      const started = Date.now()
      let cursor = 0
      for (const stmt of statements) {
        const at = text.indexOf(stmt, cursor)
        const lineOffset = at < 0 ? 0 : text.slice(0, at).split('\n').length - 1
        cursor = at < 0 ? cursor : at + stmt.length
        try {
          await this.queryRows(`EXPLAIN ${stmt}`)
        } catch (e) {
          e.analysisLineOffset = lineOffset
          throw e
        }
      }
      return { mode: 'explain', compile: true, durationMs: Date.now() - started }
    },

    /**
     * 流式执行（统一流契约）：EventEmitter 事件 → onSet/onRow/onRowsAffected/onError。
     * 批内首错即止（服务器中止余句）；首错在流结束后抛出（对齐共享层契约）。
     * 取消：KILL QUERY（同凭据短连接）→ 行流以 ER_QUERY_INTERRUPTED 终止；destroy 兜底。
     */
    async stream(entry, sql, opts, hooks) {
      const c = await ensure()
      const gen = connGen
      const cancelFn = () => { killQuery().catch(() => { try { c.destroy() } catch { /* 已断开 */ } }) }
      entry._registerActive(cancelFn)
      let timer = null
      if (opts.timeoutMs) {
        timer = setTimeout(() => cancelFn(), Math.min(600_000, Math.max(3_000, opts.timeoutMs)))
        if (timer.unref) timer.unref()
      }
      const q = c.query(sql)   // EventEmitter 形态（勿 await——其 then() 会抛错）
      let firstError = null
      q.on('fields', (fields) => {
        if (!fields || !fields.length) return   // DML 集：fields 载荷 undefined
        const { names, meta, dateTypes } = colMeta(fields)
        hooks.onSet(meta, names, dateTypes)
      })
      q.on('result', (row) => {
        if (Array.isArray(row)) {               // 数据行（rowsAsArray）
          c.pause()
          try { hooks.onRow(row) } finally { if (gen === connGen) c.resume() }
          return
        }
        if (row && typeof row === 'object') {   // DML/无结果集语句的 ResultSetHeader
          const n = Number(row.affectedRows)
          if (Number.isFinite(n)) hooks.onRowsAffected(n)
        }
      })
      q.on('error', (err) => {
        const e = normalizeErr(err)
        if (hooks.onError) hooks.onError(e)
        if (!firstError) firstError = e
      })
      await new Promise((resolve) => {
        q.on('end', () => resolve())
        q.on('error', () => resolve())   // error 后 end 未必到：先到者胜
      })
      if (timer) clearTimeout(timer)
      entry._unregisterActive(cancelFn)
      if (gen !== connGen) throw firstError ?? new Error('连接已断开。')
      if (firstError) throw firstError
    },

    async close() {
      const c = conn
      conn = null
      threadId = null
      connGen++
      try { c?.end() } catch { /* 已断开 */ }
    },
  }

  /** KILL QUERY：同凭据短连接池（无 database——服务器级操作）；失败由调用方兜底 destroy。 */
  async function killQuery() {
    if (threadId == null) throw new Error('连接尚未建立（无 CONNECTION_ID）。')
    const key = `${profile.user ?? ''}@${profile.server}:${Number(profile.port) || 3306}`
    if (!killPools.has(key)) killPools.set(key, { idle: [] })
    const sslMode = profile.ssl || 'disabled'
    const killMode = sslMode === 'disabled' ? 'disabled' : (sslMode === 'verify' ? 'verify' : 'required')
    const mk = () => {
      mysql ?? (mysql = loadMysql())
      return openConn({ ...baseCfg(killMode), database: undefined })
    }
    const kc = await acquireKillConn(key, mk)
    try {
      await new Promise((resolve, reject) => {
        kc.query(`KILL QUERY ${Number(threadId)}`, (err) => (err ? reject(normalizeErr(err)) : resolve()))
      })
    } finally {
      releaseKillConn(key, kc)
    }
  }

  return impl
}
