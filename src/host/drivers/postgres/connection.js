// PostgreSQL（pg + pg-cursor）驱动实现：每页签一条 Client；整篇先经 splitter 切分，逐语句
// pg-cursor 流式（rowMode:'array'，read(500) 批量背压）；列元数据取 read 回调第三参 result.fields
// （describe 阶段已填，含 dataTypeID/dataTypeModifier）。取消/超时 = 惰性常备 cancel Client
// SELECT pg_cancel_backend(pid)（对自己的 pid 无权限要求；单 Client 同时仅一活动查询，同连接发
// 取消会排队形同没取消——必须第二条连接）；被取消侧 SQLSTATE 57014，会话存活。
// 时间类 OID（date/time/timestamp/timestamptz）经 per-Client types 直串透传（不污染全局 pg.types），
// 与 mysql 的 dateStrings 同思路：dateTypes 全 null、clip 直通。
// COPY 语句明确拒绝（pg query 路径对 TO STDOUT 静默丢数据、FROM STDIN 直接报错——方案 §2.4）。
//
// 加载纪律（README 前科）：pg/pg-cursor 经 createRequire 惰性 require；宿主代码禁止裸 import。

import { createRequire } from 'node:module'
import { splitStatements } from './splitter.js'

const requireFromHere = createRequire(import.meta.url)

// 常用 OID → 显示名（列头展示件；format_type 精修口径在目录侧）
const OID_NAMES = {
  16: 'bool', 17: 'bytea', 18: 'char', 19: 'name', 20: 'int8', 21: 'int2', 23: 'int4', 25: 'text',
  26: 'oid', 114: 'json', 142: 'xml', 700: 'float4', 701: 'float8', 790: 'money', 1042: 'bpchar',
  1043: 'varchar', 1082: 'date', 1083: 'time', 1114: 'timestamp', 1184: 'timestamptz',
  1186: 'interval', 1560: 'bit', 1562: 'varbit', 1700: 'numeric', 2950: 'uuid', 3802: 'jsonb',
  2278: 'void', 601: 'lseg', 600: 'point', 604: 'polygon', 628: 'line',
}
// 时间类：TypeParser 直串（PG 文本格式保留原精度，时区/小数位不损）
const STRING_OIDS = new Set([1082, 1083, 1114, 1184])

function colMeta(fields) {
  const meta = (fields ?? []).map((f) => ({
    name: f?.name ?? '',
    type: OID_NAMES[f?.dataTypeID] ?? `oid${f?.dataTypeID ?? '?'}`,
  }))
  return { names: meta.map((m) => m.name), meta, dateTypes: meta.map(() => null) }
}

/** 错误归一：code=SQLSTATE 透传；position（1 起始字符偏移）→ lineNumber 回填。 */
function normalizeErr(e, sql) {
  const err = e instanceof Error ? e : new Error(String(e?.message ?? e))
  if (e?.code !== undefined) err.code = e.code
  if (e?.detail) err.detail = e.detail
  if (e?.hint) err.hint = e.hint
  const pos = Number(e?.position)
  if (Number.isFinite(pos) && pos > 0 && sql) {
    err.charPosition = pos
    err.lineNumber = sql.slice(0, pos - 1).split('\n').length
  }
  return err
}

/** 分析校验白名单：EXPLAIN 支持的语句首词（CREATE 覆盖 CTAS/MV AS）。 */
const EXPLAIN_ALLOW = ['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'VALUES', 'CREATE', 'DECLARE', 'EXECUTE']

/** 创建 postgres 引擎实现。deps 可注入假 pg/cursor（免库测试）。 */
export function createImpl(profile, { logger } = {}, deps = {}) {
  const loadPg = deps.loadPg ?? (() => requireFromHere('pg'))
  const loadCursor = deps.loadCursor ?? (() => requireFromHere('pg-cursor'))
  let pg = null
  let Cursor = null
  let client = null
  let cancelClient = null
  let connGen = 0
  let pid = null
  let connecting = null
  let currentCursor = null

  const sslOf = (mode) => {
    if (mode === 'disabled') return false
    if (mode === 'verify') return { rejectUnauthorized: true }
    return { rejectUnauthorized: false }   // required / prefer 首选
  }
  const baseCfg = (mode) => ({
    host: profile.server,
    port: Number(profile.port) || 5432,
    user: profile.user,
    password: profile.password,
    // PG 缺省库名=用户名（常不存在）——回落 'postgres' 维护库（psql/pgcli 社区惯例）
    database: profile.database || 'postgres',
    connectionTimeoutMillis: 15_000,
    ssl: sslOf(mode),
  })
  // per-Client 类型作用域：时间类直串，其余走 pg 默认解析器（不写全局 pg.types）
  const typesOf = () => {
    const lib = pg ?? (pg = loadPg())
    return {
      getTypeParser: (oid, format) => (STRING_OIDS.has(oid) ? (v) => v : lib.types.getTypeParser(oid, format)),
    }
  }
  const types = { current: null }
  const openClient = async (mode) => {
    pg ?? (pg = loadPg())
    const c = new pg.Client({ ...baseCfg(mode), types: typesOf() })
    await c.connect()
    // 档案里的默认架构：会话级 search_path（未限定名按此解析）
    if (profile.schema) {
      await c.query(`SET search_path TO "${String(profile.schema).replace(/"/g, '""')}"`)
    }
    return c
  }

  const ensure = async () => {
    if (client) return client
    if (connecting) return connecting
    connecting = (async () => {
      const mode = profile.ssl || 'prefer'   // PG 社区惯例默认 prefer
      let c
      try {
        c = await openClient(mode === 'disabled' ? 'disabled' : (mode === 'verify' ? 'verify' : 'required'))
      } catch (e) {
        // prefer：SSL 握手被拒 → 明文重连（服务器可能未开 ssl）
        if (mode === 'prefer' && /SSL|ssl|TLS/i.test(String(e?.message ?? e))) c = await openClient('disabled')
        else throw e
      }
      client = c
      const gen = ++connGen
      c.on('error', (err) => {
        if (gen !== connGen) return
        client = null
        logger?.warn?.(`dsh-db-plugin: PostgreSQL 连接错误: ${err?.message ?? err}`)
      })
      const r = await c.query('SELECT pg_backend_pid() AS pid')
      pid = r?.rows?.[0]?.pid ?? null
      return c
    })()
    try {
      return await connecting
    } finally {
      connecting = null
    }
  }

  /** 惰性常备 cancel Client（首停创建，条目生命周期内复用；单连接并发限制下必须独立连接）。 */
  const ensureCancelClient = async () => {
    if (cancelClient?._connected !== false && cancelClient) return cancelClient
    const mode = profile.ssl || 'prefer'
    cancelClient = await openClient(mode === 'disabled' ? 'disabled' : (mode === 'verify' ? 'verify' : 'required')).catch(async (e) => {
      if (mode === 'prefer' && /SSL|ssl|TLS/i.test(String(e?.message ?? e))) return openClient('disabled')
      throw e
    })
    return cancelClient
  }

  const cancelQuery = async () => {
    if (pid == null) throw new Error('连接尚未建立（无 pg_backend_pid）。')
    const cc = await ensureCancelClient()
    await cc.query(`SELECT pg_cancel_backend(${Number(pid)})`)
  }

  // 取消兜底：服务器侧 57014 错误一般亚秒到达；万一未达（close 吞错等路径），
  // 3s 后本地强制失败在途游标——不预关游标（close 会吞掉服务器的取消错误，Promise 永悬）。
  let currentFail = null

  /** 单语句游标执行：行批喂 onRow；fields 首批出 onSet；end 出 rowsAffected（SELECT 不计）。
   *  时序要点（真库实测）：小结果集的 'end' 事件先于 setImmediate 的末批数据回调——
   *  收口必须双条件（endResult 已到 且 无在途读批），先到的单边不 resolve，否则数据批被 done 门吞掉。 */
  function runCursor(text, hooks) {
    return new Promise((resolve, reject) => {
      Cursor ?? (Cursor = loadCursor())
      const cursor = client.query(new Cursor(text, undefined, { rowMode: 'array', types: typesOf() }))
      currentCursor = cursor
      let done = false
      let pending = 0
      let endedResult = null
      let setEmitted = false
      const fail = (err) => {
        if (done) return
        done = true
        currentCursor = null
        currentFail = null
        try { cursor.close(() => {}) } catch { /* 已关 */ }
        reject(normalizeErr(err, text))
      }
      currentFail = fail   // 取消兜底（服务器错误未达时本地强制失败）
      const finish = () => {
        if (done || !endedResult || pending > 0) return
        done = true
        currentCursor = null
        currentFail = null
        const cmd = String(endedResult.command ?? '').toUpperCase()
        const n = Number(endedResult.rowCount)
        if (cmd && cmd !== 'SELECT' && Number.isFinite(n)) hooks.onRowsAffected(n)
        resolve()
      }
      const readBatch = () => {
        if (done) return
        pending++
        cursor.read(500, (err, rows, result) => {
          pending--
          if (done) return   // 迟到回调容忍：close/失败后仍可能触发最后一次批回调
          if (err) return fail(err)
          if (!setEmitted && result?.fields?.length) {
            setEmitted = true
            const m = colMeta(result.fields)
            hooks.onSet(m.meta, m.names, m.dateTypes)
          }
          for (const row of rows) hooks.onRow(row)
          if (rows.length >= 500) { readBatch(); return }   // 整批满：续读
          finish()   // 末批/空批：与 'end' 双条件收口（rowCount 在 end 的 result 上）
        })
      }
      cursor.on('end', (result) => { endedResult = result; finish() })
      cursor.on('error', fail)
      readBatch()
    })
  }

  const impl = {
    async ensure() { await ensure(); return null },

    get connected() { return !!client },

    /** 缓冲对象行查询（目录/内部用）；? / $n 占位参数化。 */
    async queryRows(sql, values) {
      const c = await ensure()
      const r = await c.query(values ? { text: sql, values } : sql)
      return r?.rows ?? []
    },

    async infoRow() {
      const c = await ensure()
      const r = await c.query('SELECT inet_server_addr()::text AS server_name, current_user AS login, current_database() AS current_db')
      const row = r?.rows?.[0] ?? {}
      return {
        serverName: row.server_name || (await c.query('SELECT inet_server_port()::text AS p')).rows?.[0]?.p || null,
        login: row.login ?? null,
        currentDb: row.current_db ?? null,
      }
    },

    /**
     * 分析校验（EXPLAIN 编译档，不执行语句本体）：首词白名单外给明确提示；
     * EXPLAIN 前缀同行拼接——err.position 换算的行号与用户原文对齐。
     */
    async validate(sql) {
      const text = String(sql ?? '')
      const settingRows = await this.queryRows('SHOW standard_conforming_strings')
      const setting = String(settingRows?.[0]?.standard_conforming_strings ?? 'on').toLowerCase()
      const statements = splitStatements(text, { standardConformingStrings: setting !== 'off' }).filter((s) => /[A-Za-z]/.test(s))
      if (!statements.length) throw new Error('没有可分析的 SQL 语句。')
      for (const stmt of statements) {
        const first = (/^[\s(]*([A-Za-z_]+)/.exec(stmt) || [])[1]?.toUpperCase() ?? ''
        if (!EXPLAIN_ALLOW.includes(first)) {
          throw new Error(`分析（EXPLAIN 编译校验）仅支持 ${EXPLAIN_ALLOW.join('/')} 语句（当前首词 ${first || '(空)'}）。`)
        }
      }
      const started = Date.now()
      let cursor = 0
      for (const stmt of statements) {
        const at = text.indexOf(stmt, cursor)
        const lineOffset = at < 0 ? 0 : text.slice(0, at).split('\n').length - 1
        cursor = at < 0 ? cursor : at + stmt.length
        const wrapped = `EXPLAIN ${stmt}`
        try {
          await this.queryRows(wrapped)
        } catch (e) {
          const normalized = normalizeErr(e, wrapped)
          normalized.analysisLineOffset = lineOffset
          throw normalized
        }
      }
      return { mode: 'explain', compile: true, durationMs: Date.now() - started }
    },

    /**
     * 流式执行（统一流契约）：整篇切分逐语句游标执行；错句中止余句（§2.2）；
     * 取消 = pg_cancel_backend + 关游标（迟到批回调由 done 门吞掉）。
     */
    async stream(entry, sql, opts, hooks) {
      await ensure()
      const gen = connGen
      const statements = splitStatements(sql)
      if (!statements.length) throw new Error('空语句。')
      const cancelFn = () => {
        cancelQuery().catch(() => {})
        if (abortTimer) clearTimeout(abortTimer)
        abortTimer = setTimeout(() => {
          currentFail?.(Object.assign(new Error('查询已取消（服务器确认未达，本地强制终止）。'), { code: '57014' }))
        }, 3_000)
        if (abortTimer.unref) abortTimer.unref()
      }
      entry._registerActive(cancelFn)
      let abortTimer = null
      let timer = null
      if (opts.timeoutMs) {
        timer = setTimeout(cancelFn, Math.min(600_000, Math.max(3_000, opts.timeoutMs)))
        if (timer.unref) timer.unref()
      }
      try {
        for (const stmt of statements) {
          if (/^[\s(]*COPY\b/i.test(stmt)) {
            throw new Error('工作台不支持 COPY 数据通路（pg 驱动的 query 路径无法承载 COPY 数据流）——请用 psql 或 pg_copy_streams 工具。')
          }
          await runCursor(stmt, hooks)
          if (abortTimer) { clearTimeout(abortTimer); abortTimer = null }
          if (gen !== connGen) throw new Error('连接已断开。')
        }
      } finally {
        if (timer) clearTimeout(timer)
        if (abortTimer) clearTimeout(abortTimer)
        entry._unregisterActive(cancelFn)
      }
    },

    async close() {
      const c = client
      const cc = cancelClient
      client = null
      cancelClient = null
      pid = null
      connGen++
      try { await c?.end() } catch { /* 已断开 */ }
      try { await cc?.end() } catch { /* 已断开 */ }
    },
  }

  return impl
}
