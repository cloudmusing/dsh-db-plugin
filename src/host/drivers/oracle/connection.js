// Oracle 驱动（node-oracledb 薄模式）：每页签一条连接，数组行流式（resultSet + fetchArraySize）。
// PL/SQL 切分见 splitter.js；停止 = connection.break()（取消在途调用，连接可复用）。
// CLOB/NCLOB 取字符串、BLOB 取 Buffer；DATE/TIMESTAMP 保持 Date，dateTypes 标记 local=true。

import { createRequire } from 'node:module'
import { normalizeOracleStatement, splitStatementsOracle } from './splitter.js'

const requireFromHere = createRequire(import.meta.url)

function normalizeErr(e, ora) {
  const err = e instanceof Error ? e : new Error(String(e?.message ?? e))
  if (e?.errorNum !== undefined) err.errno = e.errorNum
  if (e?.code !== undefined) err.code = e.code
  if (e?.offset !== undefined) err.offset = e.offset
  void ora
  return err
}

function connectStringOf(profile) {
  if (profile.connectString) return String(profile.connectString)
  const server = String(profile.server ?? '').trim()
  const port = Number(profile.port) || 1521
  let db = String(profile.database ?? '').trim()
  if (!server) throw new Error('Oracle 需要服务器地址。')
  if (/^\(DESCRIPTION=/i.test(db)) return db
  const sid = profile.connectType === 'sid' || /^SID:/i.test(db)
  if (/^SID:/i.test(db)) db = db.slice(4).trim()
  if (!db) return `${server}:${port}`
  if (sid) {
    return `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${server})(PORT=${port}))(CONNECT_DATA=(SID=${db})))`
  }
  return `${server}:${port}/${db}`
}

function dateInfoOf(dbTypeName) {
  const t = String(dbTypeName ?? '').toUpperCase()
  if (!t) return null
  if (t === 'DATE') return { name: 'DateTime2', scale: 0, local: true }
  if (t.startsWith('TIMESTAMP')) {
    const m = /\((\d+)\)/.exec(t)
    return { name: 'DateTime2', scale: Math.min(3, m ? Number(m[1]) : 6), local: true }
  }
  return null
}

export function createImpl(profile, { logger } = {}, deps = {}) {
  const loadOracledb = deps.loadOracledb ?? (() => requireFromHere('oracledb'))
  let ora = null
  let conn = null
  let connecting = null
  let version = null

  const getOra = () => {
    if (!ora) ora = loadOracledb()
    return ora
  }

  const executeOptions = (extra = {}) => {
    const o = getOra()
    return {
      outFormat: o.OUT_FORMAT_ARRAY,
      fetchArraySize: 500,
      fetchAsString: [o.CLOB, o.NCLOB],
      fetchAsBuffer: [o.BLOB],
      ...extra,
    }
  }

  const ensure = async () => {
    if (conn) return version
    if (connecting) return connecting
    connecting = (async () => {
      const o = getOra()
      const c = await o.getConnection({
        user: profile.user,
        password: profile.password,
        connectString: connectStringOf(profile),
        connectTimeout: 15,
      })
      c.autoCommit = true
      conn = c
      const rows = await rawQuery('SELECT version FROM product_component_version WHERE product LIKE \'Oracle%\' AND ROWNUM = 1')
      version = String(rows?.[0]?.version ?? '') || null
      return version
    })()
    try {
      return await connecting
    } catch (err) {
      conn = null
      throw normalizeErr(err)
    } finally {
      connecting = null
    }
  }

  async function rawQuery(sql, binds) {
    if (!conn) throw new Error('Oracle 连接尚未建立。')
    const result = await conn.execute(String(sql), binds ?? [], executeOptions())
    if (result.resultSet) {
      const rows = []
      try {
        for (;;) {
          const batch = await result.resultSet.getRows(500)
          if (!batch.length) break
          for (const row of batch) rows.push(row)
        }
      } finally {
        try { await result.resultSet.close() } catch { /* 已关闭 */ }
      }
      return { rows, metaData: result.metaData ?? [] }
    }
    return { rows: result.rows ?? [], metaData: result.metaData ?? [], rowsAffected: result.rowsAffected }
  }

  async function rowsAsObjects(sql, binds) {
    const { rows, metaData } = await rawQuery(sql, binds)
    if (!metaData?.length) return []
    const names = metaData.map((m) => String(m.name ?? '').toLowerCase())
    return rows.map((row) => {
      const obj = {}
      for (let i = 0; i < names.length; i++) obj[names[i]] = row[i]
      return obj
    })
  }

  async function runStreamStatement(stmt, hooks) {
    if (!conn) throw new Error('Oracle 连接尚未建立。')
    const sql = normalizeOracleStatement(stmt)
    const queryLike = /^\s*(SELECT|WITH)\b/i.test(sql)
    const result = await conn.execute(sql, [], executeOptions(queryLike ? { resultSet: true } : {}))
    const meta = result.metaData ?? []
    if (meta.length) {
      const names = meta.map((m) => String(m.name ?? ''))
      const metaCols = meta.map((m) => ({ name: String(m.name ?? ''), type: String(m.dbTypeName ?? '') }))
      const dateTypes = meta.map((m) => dateInfoOf(m.dbTypeName))
      hooks.onSet?.(metaCols, names, dateTypes)
      if (result.resultSet) {
        const rs = result.resultSet
        try {
          for (;;) {
            const batch = await rs.getRows(500)
            if (!batch.length) break
            for (const row of batch) hooks.onRow?.(row)
          }
        } finally {
          try { await rs.close() } catch { /* 取消后已关闭 */ }
        }
      }
    }
    if (result.rowsAffected != null && result.rowsAffected > 0) {
      hooks.onRowsAffected?.(Number(result.rowsAffected))
    }
  }

  const impl = {
    async ensure() { return ensure() },
    get serverVersion() { return version },
    get connected() { return !!conn },

    async queryRows(sql, binds) {
      await ensure()
      return rowsAsObjects(sql, binds)
    },

    async infoRow() {
      await ensure()
      const rows = await rowsAsObjects(
        `SELECT USER AS login,
                SYS_CONTEXT('USERENV', 'SERVICE_NAME') AS current_db,
                SYS_CONTEXT('USERENV', 'DB_NAME') AS db_name
         FROM dual`)
      const r = rows?.[0] ?? {}
      return {
        serverName: String(profile.server ?? ''),
        login: r.login ?? null,
        currentDb: r.current_db ?? r.db_name ?? null,
      }
    },

    /** 分析：DBMS_SQL.PARSE 只编译（语法/对象绑定），不执行语句。 */
    async validate(sql) {
      await ensure()
      const statements = splitStatementsOracle(sql)
      if (!statements.length) throw new Error('没有可分析的 SQL 语句。')
      const started = Date.now()
      const block = `DECLARE
  c INTEGER;
BEGIN
  c := DBMS_SQL.OPEN_CURSOR;
  BEGIN
    DBMS_SQL.PARSE(c, :sql, DBMS_SQL.NATIVE);
  EXCEPTION WHEN OTHERS THEN
    DBMS_SQL.CLOSE_CURSOR(c);
    RAISE;
  END;
  DBMS_SQL.CLOSE_CURSOR(c);
END;`
      for (const stmt of statements) {
        try {
          await conn.execute(block, { sql: stmt }, executeOptions())
        } catch (err) {
          throw normalizeErr(err, getOra())
        }
      }
      return { mode: 'dbms_sql', durationMs: Date.now() - started }
    },

    async stream(entry, sql, opts, hooks) {
      const statements = splitStatementsOracle(sql)
      if (!statements.length) throw new Error('没有可执行的 SQL 语句。')
      await ensure()
      const state = { reason: null, breaking: false }
      const cancelFn = (reason = 'cancel') => {
        state.reason = reason
        if (state.breaking) return
        state.breaking = true
        const c = conn
        if (!c) return
        Promise.resolve()
          .then(() => (typeof c.break === 'function' ? c.break() : c.close({ drop: true })))
          .catch(() => { try { c.close({ drop: true }) } catch { /* 已断开 */ } })
      }
      entry._registerActive?.(() => cancelFn('cancel'))
      let timer = null
      if (opts?.timeoutMs) {
        timer = setTimeout(() => cancelFn('timeout'), Math.min(600_000, Math.max(3_000, opts.timeoutMs)))
        if (timer.unref) timer.unref()
      }
      try {
        for (const stmt of statements) {
          if (state.reason) throw new Error(state.reason === 'timeout' ? '执行超时。' : '已取消执行。')
          await runStreamStatement(stmt, hooks)
        }
      } catch (err) {
        if (state.reason === 'timeout') throw new Error(`执行超时（${Math.round(opts.timeoutMs / 1000)} 秒）。`)
        if (state.reason === 'cancel') {
          const e = new Error('已取消执行。')
          e.code = 'ECANCEL'
          throw e
        }
        const e = normalizeErr(err, getOra())
        hooks.onError?.(e)
        throw e
      } finally {
        if (timer) clearTimeout(timer)
        entry._unregisterActive?.()
      }
    },

    async close() {
      const c = conn
      conn = null
      version = null
      try { await c?.close() } catch { /* 已断开 */ }
    },
  }

  void logger
  return impl
}

export function disposeAll() {}
