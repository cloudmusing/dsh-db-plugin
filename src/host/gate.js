// 只读闸（忠实移植 LegacySQL SqlReadOnlyGate：黑名单任意深度拒、SELECT/WITH 起头、
// 免分号连写多语句拒、SELECT INTO 永久表拒、集合运算分支不计新起点；失败关闭）。
// 方言化：mssql 实例逐字节保持原行为（金样锁定，含 FOR XML/FOR JSON 放行、#/@ 标识符字符、
// N'' 前缀）；mysql 新增 # 行注释/反引号/"" 标识符与 /*! 可执行注释按代码扫描
//（否则 `SELECT 1; /*! DROP TABLE t */` 旁路——服务器会执行版本化注释内语句）；postgres 新增
// "" 标识符与 $$ 块串。sqlite/clickhouse/oracle/trino 各有词法开关；未知引擎 fail-closed。
// mssql 另把 #/## 临时表写（CREATE TABLE、DML、CREATE INDEX、DROP TABLE）视为只读操作：
// 只影响当前会话 tempdb；目标只要不是 # 表、或混入 OUTPUT … INTO/EXEC 等，仍 fail-closed。
// 严格模式失败后回退临时工作区脚本：SET NOCOUNT / DECLARE / IF/ELSE/WHILE / PRINT 组织多语句与多结果，
// 所有写目标仍必须是 #临时表或 @表变量；永久表、动态 SQL、游标、事务、其他会话态设置一律拒。
// 遮蔽防护：临时表写语句中拒绝 #/@ 别名（AS #t、FROM perm #t，含引号写法）与 #/@ CTE 名——
// 同名别名/CTE 会把 UPDATE/DELETE/INSERT 目标重定向到永久基表；引号包裹的 #/@ 名称身份不明，保守拒。
// 黑名单按方言实例化：追加词全部是"免分号连写可生效的第二语句写动词"。

import { familyOf } from '../shared/engines.js'
import { splitGoBatches } from '../shared/gobatch.js'

const MSSQL_BLACKLIST = new Set([
  'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'TRUNCATE',
  'CREATE', 'ALTER', 'DROP',
  'EXEC', 'EXECUTE',
  'GRANT', 'REVOKE', 'DENY',
  'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVE',
  'BACKUP', 'RESTORE', 'BULK',
  'OPENROWSET', 'OPENQUERY', 'OPENDATASOURCE', 'OPENXML', 'WRITETEXT', 'UPDATETEXT', 'READTEXT',
  'USE', 'KILL', 'SHUTDOWN', 'RECONFIGURE', 'DBCC',
  'SET', 'WAITFOR', 'XACT', 'GO',
])

// MySQL 追加：写/维护/会话态动词（REPLACE INTO=写、LOAD DATA INFILE=导入、FOR=FOR UPDATE/SHARE
// 取锁——FOR 在 MySQL 为保留字可全深度拒，不误伤普通标识符；ANALYZE/OPTIMIZE/REPAIR 表维护）。
const MYSQL_BLACKLIST = new Set([...MSSQL_BLACKLIST,
  'REPLACE', 'LOAD', 'RENAME', 'CALL', 'LOCK', 'UNLOCK',
  'OPTIMIZE', 'REPAIR', 'ANALYZE', 'FLUSH', 'RESET', 'PURGE',
  'PREPARE', 'DEALLOCATE', 'IMPORT', 'EXPORT', 'CACHE', 'XA',
  'CHECK', 'CHECKSUM', 'HELP', 'SIGNAL', 'RESIGNAL', 'FOR',
])

// PostgreSQL 追加：DO $$…EXECUTE…$$ 动态 DDL、COPY 数据通路、锁/维护/会话动词、FOR 取锁。
const PG_BLACKLIST = new Set([...MSSQL_BLACKLIST,
  'CALL', 'DO', 'COPY', 'LISTEN', 'NOTIFY',
  'VACUUM', 'ANALYZE', 'CLUSTER', 'REFRESH', 'REINDEX', 'DISCARD',
  'SECURITY', 'IMPORT', 'COMMENT', 'LOCK', 'RESET', 'FOR',
])

// SQLite：ATTACH/DETACH 换库、PRAGMA 部分写设置、VACUUM/REINDEX 维护、LOAD_EXTENSION 扩展。
const SQLITE_BLACKLIST = new Set([...MSSQL_BLACKLIST,
  'ATTACH', 'DETACH', 'PRAGMA', 'VACUUM', 'REINDEX', 'ANALYZE',
  'REPLACE', 'LOAD_EXTENSION', 'WRITEFILE', 'READFILE', 'EDIT', 'SHELL', 'FTS3_TOKENIZER',
])

// ClickHouse：写/DDL/系统操作/外部表函数（FILE/URL/S3/REMOTE 等可读写宿主文件或外发请求）。
const CLICKHOUSE_BLACKLIST = new Set([...MSSQL_BLACKLIST,
  'INSERT', 'OPTIMIZE', 'RENAME', 'SYSTEM', 'KILL', 'ATTACH', 'DETACH',
  'EXCHANGE', 'UNDROP', 'BACKUP', 'RESTORE', 'WATCH', 'EXPLAIN',
  'FILE', 'URL', 'S3', 'REMOTE', 'REMOTESECURE', 'MYSQL', 'POSTGRESQL',
  'JDBC', 'ODBC', 'HDFS', 'AZUREBLOBSTORAGE', 'EXECUTABLE', 'INPUT',
  'CLUSTER', 'CLUSTERALLREPLICAS', 'MERGE', 'DICTIONARY', 'DICTGET',
])

// Oracle：PL/SQL 块（DECLARE/BEGIN）、CALL/EXECUTE、DDL/事务/会话、DBMS_/UTL_ 危险包。
const ORACLE_BLACKLIST = new Set([...MSSQL_BLACKLIST,
  'DECLARE', 'EXCEPTION', 'CALL', 'COMMENT', 'RENAME', 'LOCK',
  'FLASHBACK', 'PURGE', 'ANALYZE', 'AUDIT', 'NOAUDIT', 'ASSOCIATE', 'DISASSOCIATE',
])

// Trino：CALL/SET SESSION/USE/PREPARE/事务动词（SELECT/WITH 起头之外的语句已先拒）。
const TRINO_BLACKLIST = new Set([...MSSQL_BLACKLIST,
  'CALL', 'RESET', 'PREPARE', 'DEALLOCATE', 'START', 'ANALYZE', 'COMMENT',
])

const DIALECTS = {
  mssql: {
    blacklist: MSSQL_BLACKLIST, lineHash: false, backtick: false, bracketIdent: true,
    dollarQuote: false, qQuote: false, hashIdent: true, intoPolicy: 'tempTable', hashTempWrites: true,
  },
  mysql: {
    blacklist: MYSQL_BLACKLIST, lineHash: true, backtick: true, bracketIdent: false,
    dollarQuote: false, qQuote: false, hashIdent: false, executableComments: true,
    backslashStrings: true, intoPolicy: 'reject',
  },
  postgres: {
    blacklist: PG_BLACKLIST, lineHash: false, backtick: false, bracketIdent: false,
    dollarQuote: true, qQuote: false, hashIdent: false, eString: true, intoPolicy: 'reject',
  },
  sqlite: {
    blacklist: SQLITE_BLACKLIST, lineHash: false, backtick: true, bracketIdent: true,
    dollarQuote: false, qQuote: false, hashIdent: false, dangerous: new Set([
      'LOAD_EXTENSION', 'WRITEFILE', 'READFILE', 'EDIT', 'SHELL', 'FTS3_TOKENIZER',
    ]), intoPolicy: 'reject',
  },
  clickhouse: {
    blacklist: CLICKHOUSE_BLACKLIST, lineHash: true, backtick: true, bracketIdent: false,
    dollarQuote: false, qQuote: false, hashIdent: false, backslashStrings: true,
    intoPolicy: 'reject',
  },
  oracle: {
    blacklist: ORACLE_BLACKLIST, lineHash: false, backtick: false, bracketIdent: false,
    dollarQuote: false, qQuote: true, hashIdent: false, eString: false,
    dangerousPrefix: ['DBMS_', 'UTL_'], intoPolicy: 'reject',
  },
  trino: {
    blacklist: TRINO_BLACKLIST, lineHash: false, backtick: false, bracketIdent: false,
    dollarQuote: false, qQuote: false, hashIdent: false, intoPolicy: 'reject',
  },
}

/** 方言解析：接受 family 名或具体 engine id（mariadb→mysql、kingbase→postgres…）。 */
function dialectOf(dialect) {
  const key = String(dialect ?? 'mssql').toLowerCase()
  if (DIALECTS[key]) return DIALECTS[key]
  const family = familyOf(key)
  return DIALECTS[family] ?? null
}

function skipString(sql, i) {
  // i 指向开引号；'' 转义；返回闭引号后位置
  const n = sql.length
  i++
  while (i < n) {
    if (sql[i] === "'") {
      if (i + 1 < n && sql[i + 1] === "'") i += 2
      else return i + 1
    } else i++
  }
  return n
}

/** 反斜杠转义字符串（MySQL / ClickHouse）：\' 不闭串。 */
function skipBackslashString(sql, i) {
  const n = sql.length
  i++
  while (i < n) {
    if (sql[i] === '\\') { i += 2; continue }
    if (sql[i] === "'") {
      if (i + 1 < n && sql[i + 1] === "'") i += 2
      else return i + 1
    } else i++
  }
  return n
}

/** PG E'' 字符串：反斜杠转义存在（standard_conforming_strings 不作用于 E 串）——\' 不闭串。 */
function skipEString(sql, i) {
  return skipBackslashString(sql, i)
}

/** PG $tag$ 块串：opener（含 $$）原样回扫匹配同 tag 的 closer。 */
function skipDollarQuote(sql, i) {
  const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))
  if (!m) return i + 1
  const close = sql.indexOf(m[0], i + m[0].length)
  return close < 0 ? sql.length : close + m[0].length
}

/** Oracle q'[ ... ]' / nq'{ ... }'（大小写不敏感；开闭括号成对，其它定界符同字符）。 */
function skipQQuote(sql, i) {
  const m = /^(n?q)\s*'(.)/i.exec(sql.slice(i))
  if (!m) return -1
  const open = m[2]
  const close = { '[': ']', '{': '}', '(': ')', '<': '>' }[open] ?? open
  let j = i + m[0].length
  while (j < sql.length) {
    if (sql[j] === close && sql[j + 1] === "'") return j + 2
    j++
  }
  return sql.length
}

const IDENT_START = /[A-Za-z_\u4e00-\u9fff]/
const IDENT_MSSQL = /[A-Za-z0-9_\u4e00-\u9fff@#$]/
const IDENT_STD = /[A-Za-z0-9_\u4e00-\u9fff$]/

export function tokenize(sql, dialect = 'mssql') {
  const d = dialectOf(dialect) ?? DIALECTS.mssql
  const identPart = d.hashIdent ? IDENT_MSSQL : IDENT_STD
  // mssql 额外输出引号标识符（q）与顶层标点（p），供临时表别名/CTE 遮蔽判定；
  // 其他方言的 token 流不变。
  const detail = !!d.hashTempWrites
  const toks = []
  if (!sql) return toks
  let depth = 0
  let i = 0
  const n = sql.length
  while (i < n) {
    const c = sql[i]
    if (c === '-' && i + 1 < n && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i++; continue }
    if (d.lineHash && c === '#') { while (i < n && sql[i] !== '\n') i++; continue }
    if (c === '/' && i + 1 < n && sql[i + 1] === '*') {
      if (d.executableComments && i + 2 < n && sql[i + 2] === '!') {
        // /*! 版本化可执行注释：服务器会执行其内语句——只跳过 /*!NNNNN 标记，内部按代码扫描
        i += 3
        while (i < n && /[0-9]/.test(sql[i])) i++
        continue
      }
      let cd = 1; i += 2
      while (i < n && cd > 0) {
        if (sql[i] === '/' && i + 1 < n && sql[i + 1] === '*') { cd++; i += 2 }
        else if (sql[i] === '*' && i + 1 < n && sql[i + 1] === '/') { cd--; i += 2 }
        else i++
      }
      continue
    }
    if (d.qQuote) {
      const end = skipQQuote(sql, i)
      if (end >= 0) { i = end; continue }
    }
    if (d.dollarQuote && c === '$') { i = skipDollarQuote(sql, i); continue }
    if (c === 'E' || c === 'e') {
      if (i + 1 < n && sql[i + 1] === "'") {
        if (d.eString) { i = skipEString(sql, i); continue }
        // mssql/mysql：E 只是普通标识符字母（mssql 的 N'' 前缀在下方处理）——落入标识符分支
      }
    }
    if ((c === 'N' || c === 'n') && i + 1 < n && sql[i + 1] === "'" && dialect !== 'postgres') {
      i = skipString(sql, i + 1); continue
    }
    if (c === "'") { i = d.backslashStrings ? skipBackslashString(sql, i) : skipString(sql, i); continue }
    if (d.bracketIdent && c === '[') {
      i++
      let buf = ''
      while (i < n) {
        if (sql[i] === ']') {
          if (i + 1 < n && sql[i + 1] === ']') { buf += ']'; i += 2 } else { i++; break }
        } else buf += sql[i++]
      }
      if (detail && buf) toks.push({ u: buf.toUpperCase(), depth, q: true })
      continue
    }
    if (d.backtick && c === '`') {
      i++
      while (i < n) {
        if (sql[i] === '`') { if (i + 1 < n && sql[i + 1] === '`') i += 2; else { i++; break } } else i++
      }
      continue
    }
    if (c === '"') {
      i++
      let buf = ''
      while (i < n) {
        if (sql[i] === '"') {
          if (i + 1 < n && sql[i + 1] === '"') { buf += '"'; i += 2 } else { i++; break }
        } else buf += sql[i++]
      }
      if (detail && buf) toks.push({ u: buf.toUpperCase(), depth, q: true })
      continue
    }
    if (c === '(') { depth++; i++; continue }
    if (c === ')') { if (depth > 0) depth--; i++; continue }
    if (c === ';') { toks.push({ u: ';', depth: 0 }); i++; continue }
    if (IDENT_START.test(c) || (d.hashIdent && (c === '#' || c === '@'))) {
      const s = i
      while (i < n && identPart.test(sql[i])) i++
      toks.push({ u: sql.slice(s, i).toUpperCase(), depth })
      continue
    }
    // 顶层标点（. , = 运算符等）入流：区分 #t.a 列引用与 FROM perm #t 隐式别名；数字/空白仍不产 token
    if (detail && depth === 0 && !/[0-9\s]/.test(c)) toks.push({ u: c, depth: 0, p: true })
    i++
  }
  return toks
}

function isSetOpBranch(prev0) {
  return prev0 === 'UNION' || prev0 === 'ALL' || prev0 === 'INTERSECT' || prev0 === 'EXCEPT'
}

/** 顶层分号切语句（tokenizer 已剔除字符串/注释；分号 token 只在深度 0 入流）。 */
function splitStatements(toks) {
  const out = []
  let cur = []
  for (const t of toks) {
    if (t.u === ';' && t.depth === 0 && !t.q) {
      if (cur.length) out.push(cur)
      cur = []
      continue
    }
    cur.push(t)
  }
  if (cur.length) out.push(cur)
  return out
}

const blacklistReason = (tok, label) => (
  `保守拒：语句含「${tok}」${label}（写/DDL/会话态/外发动词，或免分号连写的第二语句）。`
)

/** 单条 SELECT / WITH 查询的校验（原口径逐字节保留）。 */
function checkReadStatement(toks, d, label) {
  let firstTok = null
  let prev0 = null
  let stmtStarts = 0
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    if (firstTok === null) {
      if (t.u !== 'SELECT' && t.u !== 'WITH') {
        return { ok: false, reason: `只读闸只放行 SELECT / WITH 开头的单条查询语句（首 token 为 ${t.u}）。` }
      }
      firstTok = t.u
      stmtStarts++
      prev0 = t.u
      continue
    }
    if (t.q) continue   // 引号标识符是名字，不是动词/语句起点
    if (d.blacklist.has(t.u)) return { ok: false, reason: blacklistReason(t.u, label) }
    if (t.depth === 0) {
      // WITH(NOLOCK) 等表提示：WITH 后的标识符已在括号内（depth>0）是 hint，不是 CTE/新语句起点
      const isHint = t.u === 'WITH' && i + 1 < toks.length && toks[i + 1].depth > 0
      if ((t.u === 'SELECT' || t.u === 'WITH') && !isHint && !isSetOpBranch(prev0)) stmtStarts++
      if (t.u === 'INTO') {
        const next = i + 1 < toks.length ? toks[i + 1] : null
        if (d.intoPolicy === 'tempTable') {
          if (!next || next.q || !next.u.startsWith('#')) {
            return { ok: false, reason: '保守拒：SELECT … INTO 目标不是 #临时表（SELECT INTO 永久表 = 建表写）。' }
          }
        } else {
          return { ok: false, reason: `保守拒：SELECT … INTO${label}（OUTFILE/DUMPFILE/变量/建表，一律不放行）。` }
        }
      }
      prev0 = t.u
    }
  }
  return { ok: true, stmtStarts }
}

const TEMP_WRITE_HEADS = new Set(['INSERT', 'UPDATE', 'DELETE', 'DROP', 'CREATE'])

const isTempName = (u) => !!u && (u.startsWith('#') || (u.startsWith('@') && !u.startsWith('@@')))

// 这些词后的 #/@ 名称是表/变量引用；其他词后紧跟同名 #/@ = 隐式别名，可能遮蔽写目标。
const TEMP_REF_PREV_OK = new Set([
  'FROM', 'JOIN', 'APPLY', 'INTO', 'UPDATE', 'DELETE', 'INSERT', 'TABLE', 'TOP',
  'SELECT', 'DISTINCT', 'ALL', 'UNION', 'EXCEPT', 'INTERSECT', 'WHERE', 'AND', 'OR',
  'NOT', 'IN', 'EXISTS', 'IS', 'LIKE', 'BETWEEN', 'COLLATE', 'ON', 'USING', 'BY',
  'HAVING', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'SET', 'DECLARE', 'IF', 'WHILE',
  'PRINT', 'RAISERROR', 'THROW', 'RETURN', 'BEGIN', 'VALUES', 'OUTPUT', 'AS', 'WITH',
  'MERGE', 'MATCHED', 'PIVOT', 'UNPIVOT', 'OVER', 'PARTITION', 'FOR', 'OPTION', 'ESCAPE',
])

// 引号包裹的 #/@ 名称：[@t] 不是表变量（是普通表名），[#t] 依赖 # 前缀是否按临时表解析——
// 无法确认身份，临时表写上下文一律拒。
function quotedTempName(toks) {
  for (const t of toks) if (t.q && isTempName(t.u)) return t.u
  return null
}

// 显式别名/CTE 名：AS #t / WITH #t。
function explicitTempAlias(toks) {
  let prev = null
  for (const t of toks) {
    if (t.depth !== 0 || t.p) continue
    if (!t.q && isTempName(t.u) && !prev?.q && (prev?.u === 'AS' || prev?.u === 'WITH')) return t.u
    prev = t
  }
  return null
}

// 隐式别名：FROM perm #t（表名后紧跟同名 #/@）。前缀是子句词或标点（#t.a、, #t、= @v）时是正常引用。
function implicitTempAlias(toks) {
  let prev = null
  for (const t of toks) {
    if (t.depth !== 0) continue
    if (!t.q && isTempName(t.u) && prev && !prev.p && !prev.q && !TEMP_REF_PREV_OK.has(prev.u)) return t.u
    prev = t
  }
  return null
}

// WITH 列表里的 CTE 名不能是 #/@：CTE 可更新时会把目标重定向到永久基表。
function cteTempName(seg) {
  const head = seg[0]
  if (!head || head.q || head.u !== 'WITH') return null
  for (let i = 1; i < seg.length; i++) {
    const t = seg[i]
    if (t.depth !== 0 || t.p) continue
    if (!t.q && (t.u === 'SELECT' || t.u === 'UPDATE' || t.u === 'INSERT' || t.u === 'DELETE' || t.u === 'MERGE')) return null
    if (isTempName(t.u)) return t.u
  }
  return null
}

/**
 * mssql #临时表写语句豁免：仅当目标全部是 #/## 临时表时放行（建表/索引、DML、删表）。
 * #/@ 别名或 CTE 名与目标同名时会重定向写入，保守拒。
 * 永久表仍是写操作；OUTPUT … INTO、EXEC、ALTER、TRUNCATE、MERGE 等保守拒。
 */
function checkTempWriteStatement(toks, d, label) {
  const verb = toks[0].u
  const notTemp = (what = '目标') => (
    { ok: false, reason: `保守拒：${verb} 的${what}不是 #临时表——临时表豁免不外溢到永久表。` }
  )
  const quoted = quotedTempName(toks)
  if (quoted) return { ok: false, reason: `保守拒：临时表写语句中出现引号包裹的「${quoted}」——无法确认是 #临时表/@表变量。` }
  const alias = explicitTempAlias(toks) ?? implicitTempAlias(toks) ?? cteTempName(toks)
  if (alias) return { ok: false, reason: `保守拒：临时表写语句中出现 #/@ 别名或 CTE 名「${alias}」——可能遮蔽临时表写入目标。` }
  // 首个动词本身在全局黑名单里；其后任何黑名单动词（EXEC/ALTER/MERGE/SET 语句等）一律拒。
  for (let i = 1; i < toks.length; i++) {
    if (toks[i].q) continue
    if (toks[i].u === 'SET' && verb === 'UPDATE') continue   // UPDATE … SET 子句
    if (d.blacklist.has(toks[i].u)) return { ok: false, reason: blacklistReason(toks[i].u, label) }
  }
  const isTemp = (i) => !!toks[i]?.u?.startsWith('#')
  const strayInto = (from) => {
    for (let j = from; j < toks.length; j++) {
      if (!toks[j].q && toks[j].u === 'INTO' && toks[j].depth === 0) return true
    }
    return false
  }
  if (verb === 'INSERT') {
    const at = toks[1]?.u === 'INTO' ? 2 : 1
    if (!isTemp(at)) return notTemp()
    // OUTPUT … INTO <表> 可把结果写进永久表
    if (strayInto(at + 1)) return { ok: false, reason: '保守拒：临时表写入含额外 INTO（可能写入永久表）。' }
    return { ok: true }
  }
  if (verb === 'UPDATE') {
    let at = 1
    if (toks[at]?.u === 'TOP') at++
    if (!isTemp(at)) return notTemp()
    if (strayInto(at + 1)) return { ok: false, reason: '保守拒：临时表写入含额外 INTO（可能写入永久表）。' }
    return { ok: true }
  }
  if (verb === 'DELETE') {
    let at = 1
    if (toks[at]?.u === 'TOP') at++
    if (toks[at]?.u === 'FROM') at++
    if (!isTemp(at)) return notTemp()
    if (strayInto(at + 1)) return { ok: false, reason: '保守拒：临时表写入含额外 INTO（可能写入永久表）。' }
    return { ok: true }
  }
  if (verb === 'DROP') {
    if (toks[1]?.u !== 'TABLE') return { ok: false, reason: '保守拒：DROP 仅豁免 DROP TABLE #临时表。' }
    let at = 2
    if (toks[at]?.u === 'IF') at++
    if (toks[at]?.u === 'EXISTS') at++
    if (!isTemp(at)) return notTemp()
    for (let j = at + 1; j < toks.length; j++) {
      if (toks[j].p && toks[j].u === ',') continue
      if (!toks[j].u.startsWith('#')) return notTemp('同语句中的表名')
    }
    return { ok: true }
  }
  // CREATE
  if (toks[1]?.u === 'TABLE') {
    if (!isTemp(2)) return notTemp()
    return { ok: true }
  }
  let at = 1
  while (toks[at]?.u === 'UNIQUE' || toks[at]?.u === 'CLUSTERED' || toks[at]?.u === 'NONCLUSTERED') at++
  if (toks[at]?.u !== 'INDEX') {
    return { ok: false, reason: '保守拒：CREATE 仅豁免 CREATE TABLE #临时表 与 CREATE INDEX … ON #临时表。' }
  }
  let on = -1
  for (let j = at + 1; j < toks.length; j++) {
    if (toks[j].u === 'ON' && toks[j].depth === 0) { on = j; break }
  }
  if (on < 0 || !isTemp(on + 1)) return notTemp('索引表')
  return { ok: true }
}

/** @returns {{ok: boolean, reason?: string}} */
function checkStrictBatch(toks, d, label) {
  let firstTok = null
  let stmtStarts = 0
  for (const seg of splitStatements(toks)) {
    for (const t of seg) {
      if (d.dangerous?.has(t.u) || d.dangerousPrefix?.some((p) => t.u.startsWith(p))) {
        return { ok: false, reason: `保守拒：语句含危险函数/包「${t.u}」${label}。` }
      }
    }
    const head = seg[0].u
    if (head === 'SELECT' || head === 'WITH') {
      const r = checkReadStatement(seg, d, label)
      if (!r.ok) return r
      stmtStarts += r.stmtStarts
      if (firstTok === null) firstTok = head
      continue
    }
    if (d.hashTempWrites && TEMP_WRITE_HEADS.has(head)) {
      const r = checkTempWriteStatement(seg, d, label)
      if (!r.ok) return r
      if (firstTok === null) firstTok = head
      continue
    }
    return {
      ok: false,
      reason: (firstTok === null && !d.blacklist.has(head))
        ? `只读闸只放行 SELECT / WITH 开头的单条查询语句（首 token 为 ${head}）。`
        : blacklistReason(head, label),
    }
  }
  if (!firstTok) return { ok: false, reason: '空语句（或只有注释/分号）。' }
  const allowance = firstTok === 'WITH' ? 2 : 1
  if (stmtStarts > allowance) {
    return { ok: false, reason: `保守拒：检测到免分号连写的多条语句（${stmtStarts} 个语句起点）。只放行单条查询。` }
  }
  return { ok: true }
}

// 临时工作区脚本：真实分析脚本常用 DECLARE/IF/ELSE 组织 #临时表 与 @表变量 流程。
const TEMP_SCRIPT_HEADS = new Set([
  'SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'DROP', 'CREATE',
  'DECLARE', 'SET', 'IF', 'ELSE', 'WHILE', 'BEGIN', 'END', 'BREAK', 'CONTINUE', 'PRINT',
])
// 黑名单里允许在脚本内出现、但必须逐句校验目标的写/会话动词；其余黑名单词一律拒。
const TEMP_SCRIPT_WRITE_VERBS = new Set(['INSERT', 'UPDATE', 'DELETE', 'DROP', 'CREATE', 'SET', 'BEGIN'])
// 不在原黑名单、但会改服务器状态或写系统元数据的语句词——工作区脚本模式也拒。
const TEMP_SCRIPT_EXTRA_FORBIDDEN = new Set([
  'CHECKPOINT', 'SETUSER', 'REVERT', 'ENABLE', 'DISABLE', 'ADD',
  'SEND', 'RECEIVE', 'CONVERSATION',
])

/**
 * mssql 临时工作区脚本（严格模式失败后的回退）：
 * 允许 SET NOCOUNT / @变量赋值、DECLARE、IF/ELSE/WHILE/BEGIN/END/PRINT 与多条 SELECT；
 * 所有 INSERT/UPDATE/DELETE/DROP/CREATE/INTO 的目标必须是 #临时表或 @表变量。
 * 永久表写入、EXEC/动态 SQL、游标、事务、其他会话态设置仍然 fail-closed。
 */
function checkTempScript(toks, d, label) {
  const state = { tempSeen: false }
  const deny = (reason) => ({ ok: false, reason, tempSeen: state.tempSeen, blocked: true })
  const isTemp = (t) => !!t && (t.u.startsWith('#') || (t.u.startsWith('@') && !t.u.startsWith('@@')))
  const isHash = (t) => !!t && t.u.startsWith('#')

  const quoted = quotedTempName(toks)
  if (quoted) return deny(`保守拒：临时工作区脚本中出现引号包裹的「${quoted}」——无法确认是 #临时表/@表变量。`)

  const alias = explicitTempAlias(toks) ?? implicitTempAlias(toks)
  if (alias) return deny(`保守拒：临时工作区脚本中出现 #/@ 别名或 CTE 名「${alias}」——可能遮蔽临时表写入目标。`)

  for (const t of toks) {
    if (t.q) continue
    if (t.u === 'CURSOR') return deny('保守拒：临时工作区脚本不放行游标（CURSOR）。')
    if (TEMP_SCRIPT_EXTRA_FORBIDDEN.has(t.u)) {
      return deny(`保守拒：临时工作区脚本不放行「${t.u}」语句。`)
    }
    if (d.blacklist.has(t.u) && !TEMP_SCRIPT_WRITE_VERBS.has(t.u)) {
      return deny(blacklistReason(t.u, label))
    }
  }

  for (const seg of splitStatements(toks)) {
    const head = seg[0].u
    if (!TEMP_SCRIPT_HEADS.has(head)) {
      return deny(`保守拒：临时工作区脚本只放行查询、#临时表 / @表变量读写与 DECLARE / IF / ELSE / WHILE / BEGIN / PRINT / SET NOCOUNT（语句起点为 ${head}）。`)
    }
    const cte = cteTempName(seg)
    if (cte) return deny(`保守拒：临时工作区脚本的 CTE 名不能是 #/@ 名称「${cte}」——可能遮蔽临时表写入目标。`)
    let updateSetPending = 0
    for (let i = 0; i < seg.length; i++) {
      if (seg[i].q) continue
      const u = seg[i].u
      if (u === 'INTO') {
        if (!isTemp(seg[i + 1])) {
          return deny('保守拒：INTO 的目标不是 #临时表或 @表变量——临时表豁免不外溢到永久表。')
        }
        state.tempSeen = true
        continue
      }
      if (u === 'INSERT') {
        let at = i + 1
        if (seg[at]?.u === 'INTO') at++
        if (!isTemp(seg[at])) {
          return deny('保守拒：INSERT 的目标不是 #临时表或 @表变量——临时表豁免不外溢到永久表。')
        }
        state.tempSeen = true
        continue
      }
      if (u === 'UPDATE') {
        let at = i + 1
        if (seg[at]?.u === 'TOP') at++
        if (!isTemp(seg[at])) {
          return deny('保守拒：UPDATE 的目标不是 #临时表或 @表变量——临时表豁免不外溢到永久表。')
        }
        state.tempSeen = true
        updateSetPending++
        continue
      }
      if (u === 'DELETE') {
        let at = i + 1
        if (seg[at]?.u === 'TOP') at++
        if (seg[at]?.u === 'FROM') at++
        if (!isTemp(seg[at])) {
          return deny('保守拒：DELETE 的目标不是 #临时表或 @表变量——临时表豁免不外溢到永久表。')
        }
        state.tempSeen = true
        continue
      }
      if (u === 'DROP') {
        if (seg[i + 1]?.u !== 'TABLE') {
          return deny('保守拒：临时工作区脚本的 DROP 仅豁免 DROP TABLE #临时表。')
        }
        let at = i + 2
        if (seg[at]?.u === 'IF') at++
        if (seg[at]?.u === 'EXISTS') at++
        if (!isHash(seg[at])) {
          return deny('保守拒：DROP TABLE 的目标不是 #临时表——临时表豁免不外溢到永久表。')
        }
        for (let j = at + 1; j < seg.length; j++) {
          if (seg[j].p && seg[j].u === ',') continue
          if (!seg[j].u.startsWith('#')) {
            return deny('保守拒：DROP TABLE 同语句中的表名不是 #临时表——临时表豁免不外溢到永久表。')
          }
        }
        state.tempSeen = true
        continue
      }
      if (u === 'CREATE') {
        if (seg[i + 1]?.u === 'TABLE') {
          if (!isHash(seg[i + 2])) {
            return deny('保守拒：CREATE TABLE 的目标不是 #临时表——临时表豁免不外溢到永久表。')
          }
          state.tempSeen = true
          continue
        }
        let at = i + 1
        while (seg[at]?.u === 'UNIQUE' || seg[at]?.u === 'CLUSTERED' || seg[at]?.u === 'NONCLUSTERED') at++
        if (seg[at]?.u !== 'INDEX') {
          return deny('保守拒：临时工作区脚本的 CREATE 仅豁免 CREATE TABLE #临时表 与 CREATE INDEX … ON #临时表。')
        }
        let on = -1
        for (let j = at + 1; j < seg.length; j++) {
          if (seg[j].u === 'ON' && seg[j].depth === 0) { on = j; break }
        }
        if (on < 0 || !isHash(seg[on + 1])) {
          return deny('保守拒：CREATE INDEX 的索引表不是 #临时表——临时表豁免不外溢到永久表。')
        }
        state.tempSeen = true
        continue
      }
      if (u === 'SET') {
        if (updateSetPending > 0) { updateSetPending--; continue }   // UPDATE … SET 子句
        const n1 = seg[i + 1]?.u
        if (n1 === 'NOCOUNT' && (seg[i + 2]?.u === 'ON' || seg[i + 2]?.u === 'OFF')) continue
        if (n1?.startsWith('@') && !n1.startsWith('@@')) continue
        return deny('保守拒：临时工作区脚本的 SET 只放行 NOCOUNT ON/OFF 与 @变量赋值——其他会话态设置一律拒。')
      }
      if (u === 'BEGIN') {
        const n1 = seg[i + 1]?.u
        if (n1 === 'TRAN' || n1 === 'TRANSACTION' || n1 === 'DISTRIBUTED' || n1 === 'DIALOG') {
          return deny('保守拒：临时工作区脚本不放行事务 / 会话对话框语句。')
        }
      }
    }
  }
  if (!state.tempSeen) {
    return { ok: false, reason: '保守拒：临时工作区脚本模式要求至少一条 #临时表 / @表变量写入。', tempSeen: false }
  }
  return { ok: true }
}

/** 单批校验（原 checkReadOnly 语义逐字节保留）。 */
function checkReadOnlyBatch(sql, d, label, dialect) {
  const toks = tokenize(sql, dialect)
  if (toks.length === 0) return { ok: true }   // 纯注释批：服务器不会执行任何语句
  const strict = checkStrictBatch(toks, d, label)
  if (strict.ok) return strict
  if (d.hashTempWrites) {
    const relaxed = checkTempScript(toks, d, label)
    if (relaxed.ok) return relaxed
    if (relaxed.blocked || relaxed.tempSeen) return { ok: false, reason: relaxed.reason }
  }
  return strict
}

/** @returns {{ok: boolean, reason?: string, batches?: number}} */
export function checkReadOnly(sql, dialect = 'mssql') {
  const resolved = dialectOf(dialect)
  if (!resolved) {
    return { ok: false, reason: `未知数据库引擎「${dialect}」——只读闸失败关闭（fail-closed）。` }
  }
  const d = resolved
  const label = String(dialect).toLowerCase() === 'mssql' ? '' : `（${familyOf(dialect)}）`
  // mssql：GO 是客户端批界（服务器不认），按 GO 切批逐段校验——每段仍按原口径单批判定，
  // 于是 `SELECT … GO SELECT …` 能放行，而 `SELECT … GO DELETE …` 在第二段被拒。
  const batches = d === DIALECTS.mssql ? splitGoBatches(sql) : [{ text: String(sql ?? ''), line: 1 }]
  if (!batches.length) return { ok: false, reason: '空语句（或只有注释）。' }
  const multi = batches.length > 1
  for (let i = 0; i < batches.length; i++) {
    const b = batches[i]
    const r = checkReadOnlyBatch(b.text, d, label, dialect)
    if (r.ok) continue
    return multi
      ? { ok: false, reason: `第 ${i + 1} 批（原文第 ${b.line} 行）：${r.reason}`, batchLine: b.line }
      : r
  }
  return multi ? { ok: true, batches: batches.length } : { ok: true }
}
