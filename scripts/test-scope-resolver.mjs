// 统一补全 · 作用域解析测试：FROM/JOIN 别名（AS/无 AS/引用符）× schema 解析 ×
// CTE（含/不含列清单）× 派生表 × 多目标 UPDATE × 语句边界 × 注释/字符串干扰。
// 运行：node scripts/test-scope-resolver.mjs

import { tokenize, statementRangeAt } from '../src/client/completion/scan.js'
import { resolveScope } from '../src/client/completion/scopeResolver.js'
import { getDialect } from '../src/client/completion/dialects/index.js'

let passed = 0
let failed = 0
function ok(cond, label) {
  if (cond) passed++
  else { failed++; console.error(`  ✗ ${label}`) }
}
function eq(a, b, label) {
  if (JSON.stringify(a) === JSON.stringify(b)) passed++
  else { failed++; console.error(`  ✗ ${label}\n      got      ${JSON.stringify(a)}\n      expected ${JSON.stringify(b)}`) }
}

const ADM = [
  { name: 'userid', type_name: 'int' },
  { name: 'username', type_name: 'varchar' },
]
const CONTENT = [
  { name: 'id', type_name: 'int' },
  { name: 'title', type_name: 'varchar' },
]
const OBJECTS = [
  { schema_name: 'webdb', name: 'cn_admin', kind: 'table' },
  { schema_name: 'webdb', name: 'cn_content', kind: 'table' },
  { schema_name: 'public', name: 'users', kind: 'table' },
]
const COLS = new Map([
  ['webdb.cn_admin', ADM],
  ['webdb.cn_content', CONTENT],
  ['public.users', [{ name: 'id' }, { name: 'email' }]],
])
const key = (s, t) => `${String(s ?? '').toLowerCase()}.${String(t ?? '').toLowerCase()}`

function mkCatalog({ objects = OBJECTS, peek = true, connected = true, fetch = true } = {}) {
  return {
    objects,
    connected,
    database: 'webdb',
    peekColumns: peek ? (s, t) => COLS.get(key(s, t)) : () => undefined,
    ...(fetch ? { columnsOf: async (s, t) => COLS.get(key(s, t)) ?? [] } : {}),
  }
}

function scopeAt(marked, { catalog = mkCatalog(), engine = 'mysql' } = {}) {
  const pos = marked.indexOf('|')
  const text = pos >= 0 ? marked.slice(0, pos) + marked.slice(pos + 1) : marked
  const caret = pos >= 0 ? pos : text.length
  const tokens = tokenize(text, getDialect(engine).scan)
  const range = statementRangeAt(tokens, caret, text.length)
  const entries = resolveScope({
    tokens, stmtStart: range.start, stmtEnd: range.end,
    catalog, dialect: getDialect(engine),
  })
  return { text, entries }
}
const byTable = (entries, table) => entries.filter((e) => String(e.table).toLowerCase() === table.toLowerCase())
const one = (entries, table) => byTable(entries, table)[0]

// ── FROM/JOIN 表源与别名 ──
{
  const { entries } = scopeAt('SELECT * FROM cn_admin a')
  eq(entries.length, 1, '单表一项')
  const e = entries[0]
  eq([e.role, e.table, e.alias, e.schema, e.kind], ['from', 'cn_admin', 'a', 'webdb', 'table'], '表/别名/schema/类别')
  ok(e.columnsKnown, 'peekColumns 命中=已知列')
  eq([...e.columns].sort(), ['userid', 'username'], '列名小写集合')
}
{
  const e = one(scopeAt('SELECT * FROM cn_admin AS a').entries, 'cn_admin')
  eq(e.alias, 'a', 'AS 别名')
}
{
  const e = one(scopeAt('SELECT * FROM webdb.cn_admin x').entries, 'cn_admin')
  eq(e.schema, 'webdb', '限定名显式 schema')
  eq(e.alias, 'x', '限定名别名')
}
{
  const e = one(scopeAt('SELECT * FROM `cn_admin` `a`').entries, 'cn_admin')
  eq(e.alias, 'a', 'MySQL 反引号表名/别名')
}
{
  const e = one(scopeAt('SELECT * FROM "cn_admin" "a"', { engine: 'postgres' }).entries, 'cn_admin')
  eq(e.alias, 'a', 'PG 双引号表名/别名')
}
{
  const { entries } = scopeAt('SELECT * FROM cn_admin WHERE userid = 1')
  eq(one(entries, 'cn_admin').alias, null, 'WHERE 不当别名（保留词）')
}
{
  const { entries } = scopeAt('SELECT * FROM cn_admin a, cn_content c')
  eq(entries.map((e) => e.alias), ['a', 'c'], 'FROM 逗号多表')
}
{
  const { entries } = scopeAt('SELECT * FROM cn_admin a JOIN cn_content c ON a.userid = c.id')
  eq(entries.map((e) => e.alias), ['a', 'c'], 'JOIN 追加表源')
}
{
  const { entries } = scopeAt('SELECT * FROM cn_admin a LEFT JOIN cn_content c ON 1=1')
  eq(entries.length, 2, 'LEFT JOIN 不产生 LEFT 假表源')
  eq(entries.map((e) => e.table), ['cn_admin', 'cn_content'], 'LEFT JOIN 两侧表')
}
{
  const { entries } = scopeAt('SELECT * FROM cn_admin a, cn_content c JOIN public.users u ON 1=1')
  eq(entries.map((e) => e.table), ['cn_admin', 'cn_content', 'users'], '逗号 + JOIN 混合')
}
{
  const { entries } = scopeAt('SELECT * FROM public.users u', { engine: 'postgres' })
  eq(one(entries, 'users').schema, 'public', 'PG 无限定名经目录解析 schema')
}
{
  const { entries } = scopeAt('SELECT * FROM db.')
  eq(entries.length, 0, '正在输入的限定名（db.）不登记假表')
}

// ── 目标表 ──
{
  eq(one(scopeAt('UPDATE cn_admin SET username = 1').entries, 'cn_admin').role, 'update_target', 'UPDATE 目标')
  eq(one(scopeAt('UPDATE cn_admin a SET a.username = 1').entries, 'cn_admin').alias, 'a', 'UPDATE 目标别名')
  const { entries } = scopeAt('UPDATE cn_admin a, cn_content c SET a.username = 1')
  eq(entries.map((e) => e.role), ['update_target', 'update_target'], '多目标 UPDATE')
  eq(entries.map((e) => e.alias), ['a', 'c'], '多目标 UPDATE 别名')
}
{
  const { entries } = scopeAt('INSERT INTO cn_admin (userid, username) VALUES (1, \'x\')')
  eq(entries.length, 1, 'INSERT 只登记目标表（列清单不算派生表）')
  eq(entries[0].role, 'insert_target', 'INSERT 目标角色')
  eq(entries[0].table, 'cn_admin', 'INSERT 目标表')
}
{
  const { entries } = scopeAt('INSERT INTO cn_admin (userid) VALUES (1) ON DUPLICATE KEY UPDATE username = \'x\'')
  eq(entries.length, 1, 'ON DUPLICATE KEY UPDATE 不产生假更新目标')
  eq(entries[0].role, 'insert_target', 'ON DUPLICATE 保留 insert_target')
}
{
  const { entries } = scopeAt('INSERT INTO users (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET email = \'x\'', { engine: 'postgres' })
  eq(entries.length, 1, 'PG ON CONFLICT DO UPDATE 不产生假更新目标')
  eq(entries[0].role, 'insert_target', 'PG insert_target')
}
{
  const { entries } = scopeAt('DELETE FROM cn_admin WHERE userid = 1')
  eq(entries[0].role, 'delete_target', 'DELETE FROM 角色')
}
{
  const { entries } = scopeAt('INSERT INTO public.users (id) SELECT userid FROM cn_admin')
  eq(entries.map((e) => e.role), ['insert_target', 'from'], 'INSERT SELECT 双表源')
  eq(entries.map((e) => e.table), ['users', 'cn_admin'], 'INSERT SELECT 表')
}

// ── CTE ──
{
  const { entries } = scopeAt('WITH c AS (SELECT 1) SELECT * FROM c')
  const cte = one(entries.filter((e) => e.role === 'cte'), 'c')
  ok(cte, 'CTE 定义项存在')
  eq(cte.columnsKnown, false, 'CTE 无显式列清单=未知列')
  ok(entries.some((e) => e.role === 'from' && e.table === 'c'), 'CTE 引用项存在')
}
{
  const { entries } = scopeAt('WITH c (id, name) AS (SELECT 1, 2) SELECT id FROM c')
  const cte = one(entries.filter((e) => e.role === 'cte'), 'c')
  eq(cte.columnsKnown, true, 'CTE 显式列清单=已知列')
  eq(cte.columnData.map((c) => c.name), ['id', 'name'], 'CTE 列名')
  eq([...cte.columns].sort(), ['id', 'name'], 'CTE 列集合')
}
{
  const { entries } = scopeAt('WITH a AS (SELECT 1), b (x) AS (SELECT 2) SELECT * FROM a JOIN b ON 1=1')
  eq(entries.filter((e) => e.role === 'cte').map((e) => e.table), ['a', 'b'], '多 CTE 定义')
  eq(one(entries.filter((e) => e.role === 'cte'), 'b').columnsKnown, true, '第二个 CTE 列清单')
}
{
  const { entries } = scopeAt('WITH c AS (SELECT * FROM cn_admin) SELECT * FROM c')
  ok(entries.some((e) => e.role === 'from' && e.table === 'cn_admin'), 'CTE 体内 FROM 也登记（窗口近似）')
}

// ── 派生表 / 表函数 ──
{
  const d = one(scopeAt('SELECT * FROM (SELECT 1) x').entries.filter((e) => e.role === 'derived'), 'x')
  ok(d, '派生表别名')
  eq(d.kind, 'derived', '派生表类别')
  eq(d.columnsKnown, false, '派生表无列推导')
}
{
  const { entries } = scopeAt('SELECT * FROM (SELECT 1)')
  eq(entries.filter((e) => e.role === 'derived').length, 0, '无别名派生表不登记')
}
{
  const d = one(scopeAt('SELECT * FROM generate_series(1, 3) g', { engine: 'postgres' }).entries.filter((e) => e.role === 'derived'), 'g')
  ok(d, '表函数别名登记为派生表')
}
{
  const { entries } = scopeAt('SELECT * FROM LATERAL (SELECT 1) x', { engine: 'postgres' })
  ok(entries.some((e) => e.role === 'derived' && e.alias === 'x'), 'LATERAL 跳过')
}
{
  const { entries } = scopeAt('SELECT * FROM ONLY cn_admin a', { engine: 'postgres' })
  eq(one(entries, 'cn_admin')?.alias, 'a', 'PG ONLY 跳过')
}

// ── schema 解析 / 异步列 ──
{
  const e = one(scopeAt('SELECT * FROM mystery').entries, 'mystery')
  eq(e.schema, null, '未知表 schema=null')
  eq(e.columnsKnown, false, '未知表列未知')
  eq(e.needsAsync, false, '未知表不发起 columnsOf')
}
{
  const e = one(scopeAt('SELECT * FROM otherdb.cn_content c').entries, 'cn_content')
  eq(e.schema, 'otherdb', '跨库显式 schema')
  eq(e.needsAsync, false, '跨库/未知对象不发起 columnsOf')
}
{
  const e = one(scopeAt('SELECT * FROM cn_admin a', { catalog: mkCatalog({ peek: false }) }).entries, 'cn_admin')
  eq(e.columnsKnown, false, 'peek 无缓存=未知列')
  eq(e.needsAsync, true, '目录有对象+连接→异步取列')
}
{
  const e = one(scopeAt('SELECT * FROM cn_admin a', { catalog: mkCatalog({ peek: false, connected: false }) }).entries, 'cn_admin')
  eq(e.needsAsync, false, '目录未连接不发起 columnsOf')
}
{
  const e = one(scopeAt('SELECT * FROM cn_admin a', { catalog: mkCatalog({ peek: false, fetch: false }) }).entries, 'cn_admin')
  eq(e.needsAsync, false, '无 columnsOf 不发起异步')
}
{
  const cat = mkCatalog({ peek: false })
  cat.peekColumns = () => { throw new Error('cache boom') }
  const e = one(scopeAt('SELECT * FROM cn_admin a', { catalog: cat }).entries, 'cn_admin')
  eq(e.needsAsync, true, 'peekColumns 抛错降级为异步')
}

// ── 注释/字符串干扰 ──
{
  const { entries } = scopeAt('SELECT * FROM cn_admin /* JOIN fake f */ WHERE 1=1')
  eq(entries.map((e) => e.table), ['cn_admin'], '块注释里的 JOIN 不登记')
}
{
  const { entries } = scopeAt("SELECT * FROM cn_admin WHERE title = 'JOIN fake f'")
  eq(entries.map((e) => e.table), ['cn_admin'], '字符串里的 JOIN 不登记')
}
{
  const { entries } = scopeAt('SELECT * FROM cn_admin -- FROM fake\nWHERE 1=1')
  eq(entries.map((e) => e.table), ['cn_admin'], '行注释里的 FROM 不登记')
}
{
  const { entries } = scopeAt('SELECT * FROM cn_admin; SELECT * FROM cn_content c |')
  eq(entries.map((e) => e.table), ['cn_content'], '语句边界外不登记')
}
{
  const { entries } = scopeAt("SELECT * FROM cn_admin WHERE title = 'a;b'; SELECT * FROM cn_content c")
  eq(entries.map((e) => e.table), ['cn_content'], '字符串内分号不切语句（光标在第二句）')
}

// ── USING 列清单不登记为目标表 ──
{
  const { entries } = scopeAt('SELECT * FROM cn_admin a JOIN cn_content c USING (userid)')
  eq(entries.map((e) => e.table), ['cn_admin', 'cn_content'], 'JOIN USING 不产生假表源')
}

console.log(failed ? `test-scope-resolver: ${failed} failed` : `test-scope-resolver: ok (${passed})`)
process.exit(failed ? 1 : 0)
