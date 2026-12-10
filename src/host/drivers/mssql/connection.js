// SQL Server（mssql/tedious）驱动实现：连接配置/建连/Request/连接信息 + tedious 流事件装配。
// 自 src/host/connections.js 与 streamquery.js 原样迁出（逻辑零改动——等价性由
// scripts/test-mssql-stream-equivalence.mjs 对拍守护）；流装配独立成 wireTediousStream，
// 既供本 impl 的 stream 调用，也供共享层对"无 impl 的裸 entry"（测试假件）回落复用，无双份实现。
//
// 注意：动态 `import('mssql')` 会走宿主的 ESM 解析钩子，该钩子在解析第三方裸包名时抛
// "createRequire.resolve.paths is not a function or its return value is not iterable"。
// mssql 是 CommonJS 包，改用 createRequire 的经典 require 解析可完全绕开该钩子。

import { createRequire } from 'node:module'
import { dateTypeInfo } from '../../grid.js'
import { patchReadableStream } from '../../patch-readable-stream.js'

const requireFromHere = createRequire(import.meta.url)

/** tedious 列元数据 → {names, meta, dateTypes}（与原 toGrid 的列描述同构）。
 *  arrayRowMode 下 recordset 给按位置的列描述数组（含重复列名，各带 index）；
 *  兼容旧对象形态（按列名键，重名会塌缩——仅作回退）。 */
function colMeta(columns) {
  const list = Array.isArray(columns)
    ? columns
    : Object.keys(columns ?? {}).map((n) => ({ ...columns[n], name: n }))
  const meta = list.map((c) => {
    const t = c.type?.name ?? ''
    const len = typeof c.length === 'number' && c.length > 0 ? `(${c.length > 8000 ? 'MAX' : c.length})` : ''
    return { name: c.name ?? '', type: `${t}${len}` }
  })
  const dateTypes = list.map(dateTypeInfo)
  return { names: meta.map((m) => m.name), meta, dateTypes }
}

/**
 * tedious 流事件装配：把 req（Request，stream+arrayRowMode 由本函数设置）的事件流转成
 * 统一流钩子；批结束抛首错（错误不 reject query/batch 的 promise，只走 'error' 事件——
 * mssql 12 lib/tedious/request.js 实测口径）。req 从 entry.request(timeoutMs) 取——
 * 骨架 ConnEntry 与测试的裸 entry 假件同形。
 */
export async function wireTediousStream(entry, sql, opts, hooks) {
  const req = await entry.request(opts.timeoutMs)
  req.stream = true
  req.arrayRowMode = true   // 行按位置数组、列元数据按序保留——重名列（JOIN b.* 场景）不再塌缩/串值
  entry.activeRequest = req   // 面板「停止」取消目标（骨架 cancelNow/routes 兜底消费）
  const doCancel = () => { try { req.cancel() } catch { /* 未进入执行即已结束 */ } }
  if (typeof entry._registerActive === 'function') entry._registerActive(doCancel)
  else if (entry.cancelPending) { entry.cancelPending = false; doCancel() }   // 裸 entry（测试假件）原口径
  let firstError = null
  req.on('recordset', (columns) => {
    const { names, meta, dateTypes } = colMeta(columns)
    hooks.onSet(meta, names, dateTypes)
  })
  req.on('row', (row) => hooks.onRow(row))
  req.on('rowsaffected', (n) => { if (typeof n === 'number') hooks.onRowsAffected(n) })
  req.on('error', (err) => {
    if (hooks.onError) hooks.onError(err)
    if (!firstError) firstError = err
  })
  try {
    await (opts.batch ? req.batch(sql) : req.query(sql))
  } finally {
    entry._unregisterActive?.(doCancel)
    if (entry.activeRequest === req) entry.activeRequest = null
  }
  if (firstError) throw firstError
}

/** 创建 mssql 引擎实现（每页签 ConnEntry 持一份）。 */
export function createImpl(profile, { logger } = {}) {
  let sql = null            // 惰性加载的 mssql 模块（未连接不加载 tedious）
  let pool = null

  const cfg = () => {
    const base = {
      server: profile.server,
      port: profile.port || 1433,
      database: profile.database || undefined,
      connectionTimeout: 15_000,
      requestTimeout: 300_000,
      pool: { max: 1, min: 0, idleTimeoutMillis: 30_000 },   // 每页签单连接：保留会话态（#temp）
      options: {
        encrypt: profile.encrypt ?? false,
        trustServerCertificate: profile.trustServerCertificate ?? true,
        appName: 'DSH DB Workbench',
        // tedious 默认 language='us_english'，会把会话语言强制为英文（错误消息全英文）；
        // null = LOGIN7 不带语言、不执行 SET LANGUAGE，继承登录默认语言（.NET SqlClient / vscode-mssql 口径）。
        language: null,
      },
    }
    if (profile.authType === 'windows') {
      // tedious 的 NTLM 需要显式凭据（Node 拿不到宿主进程的 SSPI 票据）。
      if (!profile.user || !profile.password) {
        throw new Error('Windows(NTLM) 身份验证在 Node/tedious 下需要域账号与密码（无法借用宿主进程的 SSPI 凭据）。请填写域\\账号与密码，或改用 SQL Server 身份验证。')
      }
      base.authentication = { type: 'ntlm', options: { domain: profile.domain || undefined, userName: profile.user, password: profile.password } }
    } else if (profile.user || profile.password) {
      base.user = profile.user
      base.password = profile.password
    } else {
      // 未提供凭据：交给服务器默认（通常失败并给出人话错误）
      base.user = undefined
      base.password = undefined
    }
    return base
  }

  return {
    async ensure() {
      if (pool?.connected) return pool.serverVersion ?? null
      patchReadableStream() // 首次 require('mssql') 前就地补丁 readable-stream（幂等，见模块头注）
      sql ?? (sql = requireFromHere('mssql'))
      const p = new sql.ConnectionPool(cfg())
      p.on('error', (err) => logger?.warn?.(`dsh-db-plugin: 连接错误: ${err.message}`))
      await p.connect()
      pool = p
      return p.serverVersion ?? null
    },
    get connected() { return !!pool?.connected },
    async request(timeoutMs) {
      if (!pool?.connected) await this.ensure()
      // mssql 12：Request 不再有 timeout 属性——构造器 overrides.requestTimeout（毫秒）。
      const overrides = timeoutMs
        ? { requestTimeout: Math.min(600_000, Math.max(3_000, timeoutMs)) }
        : {}
      return new sql.Request(pool, overrides)
    },
    async infoRow() {
      const req = await this.request(20_000)
      const rs = await req.query('SELECT @@SERVERNAME AS server_name, SUSER_SNAME() AS login, DB_NAME() AS current_db')
      const info = rs.recordset?.[0] ?? {}
      return { serverName: info.server_name, login: info.login, currentDb: info.current_db }
    },
    stream(entry, sql_, opts, hooks) {
      return wireTediousStream(entry, sql_, opts, hooks)
    },
    async close() {
      const p = pool
      pool = null
      try { await p?.close() } catch { /* 已断开 */ }
    },
  }
}
