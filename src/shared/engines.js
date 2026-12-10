// 引擎描述表（宿主与浏览器共用，纯数据零依赖）：engine → family → driver。
// 12 个产品入口：SQL Server / Azure SQL / MySQL / MariaDB / TiDB / OceanBase / PostgreSQL /
// KingbaseES·openGauss / SQLite / ClickHouse / Oracle / Trino（openGauss 为隐藏别名，随 Kingbase 槽位交付）。
// 连接/目录/脚本/计划/只读闸/树/补全全部按 family 分派；能力差异用字段表达，不再散落 engine ===。

export const ENGINE_DEFS = {
  mssql: {
    label: 'SQL Server', family: 'mssql', defaultPort: 1433,
    systemDbs: ['master', 'model', 'msdb', 'tempdb'],
    dbLabel: '数据库', serverLabel: '服务器名称',
    authTypes: [['sql', 'SQL Server 身份验证'], ['windows', 'Windows 身份验证']],
    ssl: null, planKind: 'xml', quote: 'bracket',
  },
  azuresql: {
    label: 'Azure SQL', family: 'mssql', defaultPort: 1433,
    systemDbs: ['master'], dbLabel: '数据库', serverLabel: '服务器名称（xxx.database.windows.net）',
    authTypes: [['sql', 'SQL Server 身份验证']],
    ssl: null, planKind: 'xml', quote: 'bracket', encryptDefault: true,
  },
  mysql: {
    label: 'MySQL', family: 'mysql', defaultPort: 3306,
    systemDbs: ['information_schema', 'mysql', 'performance_schema', 'sys'],
    dbLabel: '数据库', serverLabel: '服务器名称',
    authTypes: [['sql', '用户名密码']],
    ssl: [['disabled', '不加密'], ['preferred', '可选加密（推荐）'], ['required', '加密（不验证证书）'], ['verify', '加密 + 验证证书']],
    planKind: 'docs', quote: 'backtick',
  },
  mariadb: {
    label: 'MariaDB', family: 'mysql', defaultPort: 3306,
    systemDbs: ['information_schema', 'mysql', 'performance_schema', 'sys'],
    dbLabel: '数据库', serverLabel: '服务器名称',
    authTypes: [['sql', '用户名密码']],
    ssl: [['disabled', '不加密'], ['preferred', '可选加密（推荐）'], ['required', '加密（不验证证书）'], ['verify', '加密 + 验证证书']],
    planKind: 'docs', quote: 'backtick',
  },
  tidb: {
    label: 'TiDB', family: 'mysql', defaultPort: 4000,
    systemDbs: ['information_schema', 'mysql', 'performance_schema', 'sys', 'metrics_schema'],
    dbLabel: '数据库', serverLabel: '服务器名称',
    authTypes: [['sql', '用户名密码']],
    ssl: [['disabled', '不加密'], ['preferred', '可选加密（推荐）'], ['required', '加密（不验证证书）'], ['verify', '加密 + 验证证书']],
    planKind: 'docs', quote: 'backtick',
  },
  oceanbase: {
    label: 'OceanBase (MySQL)', family: 'mysql', defaultPort: 2881,
    systemDbs: ['information_schema', 'mysql', 'performance_schema', 'sys', 'oceanbase'],
    dbLabel: '数据库', serverLabel: '服务器名称',
    authTypes: [['sql', '用户名密码']],
    ssl: [['disabled', '不加密'], ['preferred', '可选加密（推荐）'], ['required', '加密（不验证证书）'], ['verify', '加密 + 验证证书']],
    planKind: 'docs', quote: 'backtick',
  },
  postgres: {
    label: 'PostgreSQL', family: 'postgres', defaultPort: 5432,
    systemDbs: ['postgres', 'template0', 'template1'],
    dbLabel: '数据库', serverLabel: '服务器名称',
    authTypes: [['sql', '用户名密码']],
    ssl: [['prefer', '可选加密（推荐）'], ['disabled', '不加密'], ['require', '加密（不验证证书）'], ['verify', '加密 + 验证证书']],
    planKind: 'docs', quote: 'double', crossDb: 'blocked',
  },
  kingbase: {
    label: 'KingbaseES / openGauss', family: 'postgres', defaultPort: 5432,
    systemDbs: ['postgres', 'template0', 'template1'],
    dbLabel: '数据库', serverLabel: '服务器名称', portHint: 'KingbaseES 默认 54321；openGauss 默认 5432',
    authTypes: [['sql', '用户名密码']],
    ssl: [['prefer', '可选加密（推荐）'], ['disabled', '不加密'], ['require', '加密（不验证证书）'], ['verify', '加密 + 验证证书']],
    planKind: 'docs', quote: 'double', crossDb: 'blocked',
  },
  opengauss: {
    label: 'openGauss', family: 'postgres', defaultPort: 5432, hidden: true,
    systemDbs: ['postgres', 'template0', 'template1'],
    dbLabel: '数据库', serverLabel: '服务器名称',
    authTypes: [['sql', '用户名密码']],
    ssl: [['prefer', '可选加密（推荐）'], ['disabled', '不加密'], ['require', '加密（不验证证书）'], ['verify', '加密 + 验证证书']],
    planKind: 'docs', quote: 'double', crossDb: 'blocked',
  },
  sqlite: {
    label: 'SQLite', family: 'sqlite', defaultPort: null,
    systemDbs: ['temp'],
    dbLabel: '数据库', serverLabel: '数据库文件', fileBased: true,
    authTypes: [], ssl: null, planKind: 'text', quote: 'double',
  },
  clickhouse: {
    label: 'ClickHouse', family: 'clickhouse', defaultPort: 8123,
    systemDbs: ['system', 'information_schema', 'INFORMATION_SCHEMA'],
    dbLabel: '数据库', serverLabel: '服务器名称',
    authTypes: [['sql', '用户名密码']],
    ssl: [['disabled', 'HTTP 明文'], ['required', 'HTTPS（不验证证书）'], ['verify', 'HTTPS + 验证证书']],
    planKind: 'text', quote: 'backtick',
  },
  oracle: {
    label: 'Oracle', family: 'oracle', defaultPort: 1521,
    systemDbs: ['SYS', 'SYSTEM'],
    dbLabel: '架构 / 用户', serverLabel: '服务器名称', databaseLabel: '服务名 / SID',
    authTypes: [['sql', '用户名密码']],
    ssl: null, planKind: 'text', quote: 'double',
  },
  trino: {
    label: 'Trino', family: 'trino', defaultPort: 8080,
    systemDbs: ['system', 'information_schema'],
    dbLabel: 'Catalog', serverLabel: '服务器名称', databaseLabel: 'Catalog（可空=默认）', hasSchema: true,
    authTypes: [['sql', '用户名密码（HTTP Basic）']],
    ssl: [['disabled', 'HTTP 明文'], ['required', 'HTTPS（不验证证书）'], ['verify', 'HTTPS + 验证证书']],
    planKind: 'text', quote: 'double',
  },
}

// 产品下拉顺序（openGauss 不单列，随 KingbaseES 槽位）。
export const ENGINE_ORDER = [
  'mssql', 'azuresql', 'mysql', 'mariadb', 'tidb', 'oceanbase',
  'postgres', 'kingbase', 'sqlite', 'clickhouse', 'oracle', 'trino',
]

export const ENGINE_ALIASES = {
  'azure-sql': 'azuresql', azure: 'azuresql', azure_sql: 'azuresql',
  'sqlserver': 'mssql', 'sql-server': 'mssql',
  'postgresql': 'postgres', pg: 'postgres',
  'mariadb': 'mariadb', 'maria': 'mariadb',
  'oceanbase-mysql': 'oceanbase', 'obmysql': 'oceanbase',
  'open-gauss': 'opengauss',
  'kb': 'kingbase',
}

export const SUPPORTED_ENGINES = Object.keys(ENGINE_DEFS)

export function normalizeEngine(engine, fallback = 'mssql') {
  const raw = String(engine ?? '').trim().toLowerCase()
  if (!raw) return fallback
  const key = ENGINE_ALIASES[raw] ?? raw
  return ENGINE_DEFS[key] ? key : raw
}

export function isSupportedEngine(engine) {
  return Object.hasOwn(ENGINE_DEFS, normalizeEngine(engine, ''))
}

export function engineDef(engine) {
  return ENGINE_DEFS[normalizeEngine(engine, '')] ?? null
}

export function familyOf(engineOrEntry) {
  const engine = typeof engineOrEntry === 'object'
    ? engineOrEntry?.profile?.engine
    : engineOrEntry
  return engineDef(engine)?.family ?? 'mssql'
}

export function planKindOf(engineOrEntry) {
  return engineDef(typeof engineOrEntry === 'object' ? engineOrEntry?.profile?.engine : engineOrEntry)?.planKind ?? 'xml'
}

export function defaultPortOf(engine) {
  return engineDef(engine)?.defaultPort ?? null
}

export function isFileBased(engine) {
  return !!engineDef(engine)?.fileBased
}
