// 引擎档案客户端字典与归一（engines.js，免库）：旧档案零迁移（无 engine → mssql）、未知值回落、
// 端口/SSL 字段保真；方言动作模板（引用符/前1000行/连接串）三引擎口径。
import assert from 'node:assert/strict'
import { ENGINES, ENGINE_ORDER, engineOf, normalizeProfile } from '../src/client/engines.js'

// 归一：旧档案补 engine 缺省；未知值回落；其余字段原样保真
assert.equal(engineOf({}), 'mssql')
assert.equal(engineOf(undefined), 'mssql')
assert.equal(engineOf({ engine: 'postgres' }), 'postgres')
assert.equal(engineOf({ engine: 'oracle' }), 'oracle', 'oracle 是受支持入口')
assert.equal(engineOf({ engine: 'db2' }), 'mssql', '未知引擎回落 mssql')
assert.equal(engineOf({ engine: 'MySQL' }), 'mysql', '引擎名归一为小写')
assert.equal(engineOf({ engine: 'obmysql' }), 'oceanbase', '别名归一')
assert.equal(engineOf({ engine: 'pg' }), 'postgres', '别名归一')
assert.deepEqual(normalizeProfile({ server: 's', port: 3307, ssl: 'required' }), { server: 's', port: 3307, ssl: 'required', engine: 'mssql' })
assert.equal(normalizeProfile({ engine: 'mysql', server: 's' }).engine, 'mysql')
assert.deepEqual(ENGINE_ORDER, [
  'mssql', 'azuresql', 'mysql', 'mariadb', 'tidb', 'oceanbase',
  'postgres', 'kingbase', 'sqlite', 'clickhouse', 'oracle', 'trino',
])

// PG 方言动作模板（P0-b）
assert.equal(ENGINES.postgres.top1000('public', 'Users'), 'SELECT * FROM "public"."Users" LIMIT 1000;\n')
assert.equal(ENGINES.postgres.objectLabel({ schema_name: 'public', name: 'users' }), 'public.users')
assert.equal(ENGINES.postgres.connectionString({ server: 'h', user: 'u', password: 'p', database: 'app', ssl: 'prefer' }),
  'postgresql://u:p@h:5432/app?sslmode=prefer')
assert.equal(ENGINES.postgres.crossDb, 'blocked', 'PG 跨库策略标记（树/切库拦截消费）')

// 引用符（top1000/树动作层）
assert.equal(ENGINES.mssql.top1000('dbo', 'Users'), 'SELECT TOP (1000) * FROM [dbo].[Users];\n')
assert.equal(ENGINES.mssql.top1000('a]b', 'T'), 'SELECT TOP (1000) * FROM [a]]b].[T];\n', 'mssql ] 转义')
assert.equal(ENGINES.mysql.top1000('shop', 'orders'), 'SELECT * FROM `shop`.`orders` LIMIT 1000;\n')
assert.equal(ENGINES.mysql.top1000('a`b', 'T'), 'SELECT * FROM `a``b`.`T` LIMIT 1000;\n', 'mysql 反引号转义')

// 对象标签：mysql 不带库前缀（树已在库层）
assert.equal(ENGINES.mssql.objectLabel({ schema_name: 'dbo', name: 'Users' }), 'dbo.Users')
assert.equal(ENGINES.mysql.objectLabel({ schema_name: 'shop', name: 'orders' }), 'orders')

// 连接串模板
assert.equal(
  ENGINES.mssql.connectionString({ server: 's', port: 1433, authType: 'sql', user: 'sa', password: 'p', database: 'd', encrypt: true }),
  'Server=s,1433;Database=d;User Id=sa;Password=p;Encrypt=True;TrustServerCertificate=True;',
)
assert.equal(
  ENGINES.mysql.connectionString({ server: 'h', port: 3306, user: 'root', password: 'p', database: 'shop', ssl: 'required' }),
  'mysql://root:p@h:3306/shop?ssl-mode=REQUIRED',
)
assert.equal(
  ENGINES.mysql.connectionString({ server: 'h' }),
  'mysql://h:3306',
)

// 系统库集合（树分组）
assert.deepEqual(ENGINES.mssql.systemDbs, ['master', 'model', 'msdb', 'tempdb'])
assert.deepEqual(ENGINES.mysql.systemDbs, ['information_schema', 'mysql', 'performance_schema', 'sys'])
assert.ok(!ENGINES.mysql.groups.some((g) => g.kind === 'tvf' || g.kind === 'synonym'), 'mysql 无 tvf/synonym 组')

// 新引擎方言动作
assert.equal(ENGINES.sqlite.top1000('main', 'notes'), 'SELECT * FROM "main"."notes" LIMIT 1000;\n')
assert.equal(ENGINES.oracle.top1000('SCOTT', 'EMP'), 'SELECT * FROM "SCOTT"."EMP" WHERE ROWNUM <= 1000;\n')
assert.equal(ENGINES.trino.top1000('public', 'orders', 'hive'), 'SELECT * FROM "hive"."public"."orders" LIMIT 1000;\n')
assert.equal(ENGINES.trino.top1000('public', 'orders'), 'SELECT * FROM "public"."orders" LIMIT 1000;\n', 'trino catalog 缺省时不带前缀')
assert.equal(ENGINES.sqlite.connectionString({ filePath: 'C:\\a.db' }), 'Data Source=C:\\a.db;Read Only=True;')
assert.equal(ENGINES.clickhouse.connectionString({ server: 'h', database: 'default', ssl: 'required' }), 'https://h:8123/default')

// 描述表字段（连接对话框/tree 消费）
assert.equal(ENGINES.sqlite.fileBased, true)
assert.equal(ENGINES.sqlite.defaultPort, null)
assert.equal(ENGINES.postgres.crossDb, 'blocked')
assert.equal(ENGINES.oracle.dbIsOwner, true)
assert.equal(ENGINES.postgres.dbIsOwner, false)
assert.equal(ENGINES.azuresql.encryptDefault, true)
assert.deepEqual(ENGINES.azuresql.authTypes.map(([v]) => v), ['sql'], 'Azure SQL 仅 SQL 验证')
assert.equal(ENGINES.kingbase.defaultPort, 5432)
assert.ok(ENGINES.kingbase.portHint.includes('54321'), 'Kingbase 端口提示')

console.log('test-profile-normalize: ok')
