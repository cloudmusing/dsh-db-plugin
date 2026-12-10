// 客户端引擎字典：产品入口/端口/系统库/分组/引用/前 1000 行/连接串。
// 基础描述（label/family/port/systemDbs/auth/ssl/fileBased…）来自 src/shared/engines.js，
// 这里只补 UI 动作与方言引用，避免宿主/客户端两份引擎表漂移。

import { ENGINE_DEFS, ENGINE_ORDER } from '../shared/engines.js'

export { ENGINE_ORDER }

const GROUPS_ALL = [
  { kind: 'table', label: '表' },
  { kind: 'view', label: '视图' },
  { kind: 'proc', label: '存储过程' },
  { kind: 'func', label: '函数' },
  { kind: 'tvf', label: '表值函数' },
  { kind: 'synonym', label: '同义词' },
]
const GROUPS_MYSQL = [
  { kind: 'table', label: '表' },
  { kind: 'view', label: '视图' },
  { kind: 'proc', label: '存储过程' },
  { kind: 'func', label: '函数' },
]
const GROUPS_PG = [
  { kind: 'table', label: '表' },
  { kind: 'view', label: '视图' },
  { kind: 'matview', label: '物化视图' },
  { kind: 'proc', label: '过程' },
  { kind: 'func', label: '函数' },
  { kind: 'tvf', label: '返回集合函数' },
  { kind: 'sequence', label: '序列' },
]
const GROUPS_SIMPLE = [
  { kind: 'table', label: '表' },
  { kind: 'view', label: '视图' },
]
const GROUPS_ORACLE = [
  { kind: 'table', label: '表' },
  { kind: 'view', label: '视图' },
  { kind: 'proc', label: '存储过程' },
  { kind: 'func', label: '函数' },
]

const qBracket = (n) => `[${String(n).replace(/]/g, ']]')}]`
const qBacktick = (n) => '`' + String(n).replace(/`/g, '``') + '`'
const qDouble = (n) => '"' + String(n).replace(/"/g, '""') + '"'

function groupsFor(family, engine) {
  if (family === 'mssql') return GROUPS_ALL
  if (family === 'mysql') return GROUPS_MYSQL
  if (family === 'postgres') return GROUPS_PG
  if (family === 'oracle') return GROUPS_ORACLE
  return GROUPS_SIMPLE
}

function quoteFor(def) {
  if (def.quote === 'bracket') return qBracket
  if (def.quote === 'backtick') return qBacktick
  return qDouble
}

function top1000For(def) {
  const q = quoteFor(def)
  if (def.family === 'mssql') {
    return (schema, name) => `SELECT TOP (1000) * FROM ${q(schema)}.${q(name)};\n`
  }
  if (def.family === 'trino') {
    return (schema, name, database) => `SELECT * FROM ${database ? `${q(database)}.` : ''}${q(schema)}.${q(name)} LIMIT 1000;\n`
  }
  if (def.family === 'oracle') {
    return (schema, name) => `SELECT * FROM ${q(schema)}.${q(name)} WHERE ROWNUM <= 1000;\n`
  }
  if (def.family === 'mysql' || def.family === 'sqlite' || def.family === 'clickhouse') {
    return (schema, name) => `SELECT * FROM ${q(schema)}.${q(name)} LIMIT 1000;\n`
  }
  return (schema, name) => `SELECT * FROM ${q(schema)}.${q(name)} LIMIT 1000;\n`
}

function objectLabelFor(def) {
  if (def.family === 'mysql' || def.family === 'clickhouse' || def.family === 'sqlite' || def.family === 'oracle') {
    return (o) => o.name
  }
  return (o) => `${o.schema_name}.${o.name}`
}

function connectionStringFor(engine, def, p) {
  const port = p.port || def.defaultPort
  if (def.family === 'mssql') {
    const parts = [`Server=${p.server}${port ? `,${port}` : ''}`]
    if (p.database) parts.push(`Database=${p.database}`)
    if (p.authType === 'sql') {
      if (p.user) parts.push(`User Id=${p.user}`)
      if (p.password) parts.push(`Password=${p.password}`)
    } else {
      parts.push('Integrated Security=True')
    }
    if (p.encrypt ?? def.encryptDefault) parts.push('Encrypt=True')
    parts.push('TrustServerCertificate=True')
    return parts.join(';') + ';'
  }
  if (def.family === 'mysql') {
    const auth = p.user ? `${encodeURIComponent(p.user)}${p.password ? `:${encodeURIComponent(p.password)}` : ''}@` : ''
    const db = p.database ? `/${p.database}` : ''
    const ssl = p.ssl && p.ssl !== 'disabled' ? `?ssl-mode=${p.ssl === 'verify' ? 'VERIFY_IDENTITY' : 'REQUIRED'}` : ''
    return `mysql://${auth}${p.server}:${port}${db}${ssl}`
  }
  if (def.family === 'postgres') {
    const auth = p.user ? `${encodeURIComponent(p.user)}${p.password ? `:${encodeURIComponent(p.password)}` : ''}@` : ''
    const db = p.database ? `/${p.database}` : ''
    const ssl = p.ssl === 'disabled' ? '?sslmode=disable' : (p.ssl === 'verify' ? '?sslmode=verify-full' : '?sslmode=prefer')
    return `postgresql://${auth}${p.server}:${port}${db}${ssl}`
  }
  if (def.family === 'sqlite') {
    const path = p.filePath || p.server || ''
    return `Data Source=${path};${p.readOnly !== false ? 'Read Only=True;' : ''}`
  }
  if (def.family === 'clickhouse') {
    const scheme = p.ssl && p.ssl !== 'disabled' ? 'https' : 'http'
    const auth = p.user ? `${encodeURIComponent(p.user)}${p.password ? `:${encodeURIComponent(p.password)}` : ''}@` : ''
    return `${scheme}://${auth}${p.server}:${port}/${p.database ?? ''}`
  }
  if (def.family === 'oracle') {
    const sid = p.connectType === 'sid'
    const db = p.database ? (sid ? `:${p.database}` : `/${p.database}`) : ''
    return `${p.user ?? ''}${p.password ? `/${p.password}` : ''}@//${p.server}:${port}${db}`
  }
  if (def.family === 'trino') {
    const auth = p.user ? `${encodeURIComponent(p.user)}@` : ''
    const tail = [p.database, p.schema].filter(Boolean).join('/')
    return `trino://${auth}${p.server}:${port}${tail ? `/${tail}` : ''}`
  }
  return ''
}

function buildEngine(engine) {
  const def = ENGINE_DEFS[engine]
  const base = {
    ...def,
    dbIsOwner: def.family === 'oracle',   // Oracle 的“库”是架构/用户：切库只换 schema，服务名不动
    groups: groupsFor(def.family, engine),
    objectLabel: objectLabelFor(def),
    quoteIdent: quoteFor(def),
    top1000: top1000For(def),
    connectionString: (p) => connectionStringFor(engine, def, p),
  }
  return base
}

export const ENGINES = {}
for (const engine of Object.keys(ENGINE_DEFS)) ENGINES[engine] = buildEngine(engine)

/** 档案/连接的引擎归一：别名归位；未知/缺省回落 mssql（旧档案零迁移）。 */
export function engineOf(profile) {
  const raw = String(profile?.engine ?? '').trim().toLowerCase()
  if (!raw) return 'mssql'
  if (Object.hasOwn(ENGINES, raw)) return raw
  const alias = {
    'azure-sql': 'azuresql', azure: 'azuresql', azure_sql: 'azuresql',
    'sql-server': 'mssql', sqlserver: 'mssql',
    postgresql: 'postgres', pg: 'postgres',
    maria: 'mariadb',
    obmysql: 'oceanbase', 'oceanbase-mysql': 'oceanbase',
    'open-gauss': 'opengauss', kb: 'kingbase',
  }[raw]
  if (alias && Object.hasOwn(ENGINES, alias)) return alias
  return 'mssql'
}

/** 连接档案归一（loadProfiles/pickProfile 用）：补 engine 缺省，其余字段原样。 */
export function normalizeProfile(p) {
  return p && typeof p === 'object' ? { ...p, engine: engineOf(p) } : p
}

export function familyOfEngine(engine) {
  return ENGINES[engineOf({ engine })]?.family ?? 'mssql'
}
