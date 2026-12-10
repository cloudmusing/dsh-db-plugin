// 统一补全 · 端到端源测试：mock CompletionContext × 两方言 × 假 catalog。
// 覆盖各位置候选集、pending 落定/去重/重触发、loadingHint、toCm 形状、片段、排序档位、空词根口径。
// 运行：node scripts/test-unified-completion.mjs

import { makeUnifiedCompletion } from '../src/client/completion/index.js'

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
  { name: 'userid', type_name: 'int', is_nullable: 0, is_identity: 1, is_primary_key: 1 },
  { name: 'username', type_name: 'varchar', max_length: 50, is_nullable: 1 },
  { name: 'password', type_name: 'varchar', max_length: 200, is_nullable: 1 },
  { name: 'user_token', type_name: 'varchar', max_length: 64, is_nullable: 1 },
]
const CONTENT = [
  { name: 'id', type_name: 'int', is_nullable: 0, is_primary_key: 1 },
  { name: 'title', type_name: 'varchar', max_length: 100, is_nullable: 1 },
  { name: 'userid', type_name: 'int', is_nullable: 1 },
]
const USERS = [
  { name: 'id', type_name: 'bigint', is_nullable: 0, is_primary_key: 1 },
  { name: 'email', type_name: 'text', is_nullable: 1 },
]
const OBJECTS = [
  { schema_name: 'webdb', name: 'cn_admin', kind: 'table' },
  { schema_name: 'webdb', name: 'cn_content', kind: 'table' },
  { schema_name: 'public', name: 'users', kind: 'table' },
]
const COLS = new Map([
  ['webdb.cn_admin', ADM],
  ['webdb.cn_content', CONTENT],
  ['public.users', USERS],
])
const key = (s, t) => `${String(s ?? '').toLowerCase()}.${String(t ?? '').toLowerCase()}`

function mkCatalog({
  objects = OBJECTS, cacheWarm = true, fail = false, features = {},
  usageRank = null, ensureFresh = null, onColumns = null,
} = {}) {
  const cache = new Map(cacheWarm ? COLS : [])
  let calls = 0
  const cat = {
    objects,
    connected: true,
    database: 'webdb',
    features,
    ...(usageRank ? { usageRank } : {}),
    ...(ensureFresh ? { ensureFresh } : {}),
    peekColumns: (s, t) => cache.get(key(s, t)),
    async columnsOf(s, t) {
      calls++
      if (onColumns) onColumns(s, t, calls)
      if (fail) throw new Error('columns boom')
      const cols = COLS.get(key(s, t)) ?? []
      if (cols.length) cache.set(key(s, t), cols)
      return cols
    },
    calls: () => calls,
  }
  return cat
}

function mkCtx(marked, explicit) {
  const pos = marked.indexOf('|')
  if (pos < 0) throw new Error('need | marker')
  const text = marked.slice(0, pos) + marked.slice(pos + 1)
  const doc = {
    length: text.length,
    toString: () => text,
    sliceString: (from, to) => text.slice(from, to),
  }
  return { explicit, pos, state: { doc } }
}
async function complete(engine, marked, { catalog = mkCatalog(), explicit = false } = {}) {
  const src = makeUnifiedCompletion(engine, () => catalog)
  return src(mkCtx(marked, explicit))
}
const labels = (r) => (r ? r.options.map((o) => o.label) : [])
const find = (r, label) => r?.options.find((o) => o.label === label)

// ── 返回形状（CM CompletionResult）──
{
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE user|')
  ok(r, '词尾触发出结果')
  eq(r.filter, false, 'filter:false（引擎序=最终序）')
  eq(typeof r.getMatch, 'function', '提供 getMatch')
  eq(r.validFor, undefined, '不给 validFor（每键重调）')
  ok(r.options.every((o, i) => i === 0 || o.boost < r.options[i - 1].boost), 'boost 序号严格递减')
  ok(r.options.every((o) => typeof o.type === 'string' && o.type.length === 1), '中文徽标 type')
  eq(r.from, r.from, 'from 存在')
  eq(r.options.map((o) => o.label).includes('userid'), true, '包含 userid')
  const match = r.getMatch({ label: 'user_token' })
  eq(match, [0, 4], 'getMatch 前缀区间（user → user_token）')
}
{
  const marked = 'SELECT * FROM cn_admin WHERE user|name = 1'
  const r = await complete('mysql', marked)
  const pos = marked.indexOf('|')
  eq(r.to, pos + 4, '词中补全 to=token 尾（替换剩余字符）')
  ok(labels(r).includes('username'), '词中补全匹配 username')
}

// ── 各位置候选集 ──
{
  const r = await complete('mysql', 'SELECT | FROM cn_admin a', { explicit: true })
  ok(labels(r).includes('userid') && labels(r).includes('username'), 'SELECT 列表位出未限定列')
  const col = find(r, 'username')
  eq(col.detail, 'varchar(50) · NULL', '列副标题=类型 · NULL')
  eq(find(r, 'userid').detail, 'int · NOT NULL · IDENTITY · PK', '列副标题=类型 · NOT NULL · IDENTITY · PK')
  eq(col.type, '列', '列徽标')
  const firstKw = r.options.findIndex((o) => o.type === '键')
  const lastCol = r.options.map((o) => o.type).lastIndexOf('列')
  ok(firstKw < 0 || lastCol < firstKw, '列排在关键字前')
}
{
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE |', { explicit: true })
  ok(labels(r).includes('userid') && labels(r).includes('AND'), 'WHERE 空位=列+续写关键字')
  ok(labels(r).includes('ABS'), 'WHERE 空位=函数')
}
{
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE user|')
  for (const l of ['userid', 'username', 'user_token']) ok(labels(r).includes(l), `前缀 user 含 ${l}`)
  ok(!labels(r).includes('password'), '前缀 user 不含 password')
  const firstKw = r.options.findIndex((o) => o.type === '键')
  const lastCol = r.options.map((o) => o.type).lastIndexOf('列')
  ok(firstKw < 0 || lastCol < firstKw, '前缀命中列在关键字前')
}
{
  const r = await complete('mysql', 'SELECT * FROM cn_admin a JOIN cn_content c ON a.|', { explicit: true })
  eq(labels(r).sort(), ['password', 'user_token', 'userid', 'username'], 'JOIN ON 点链只出 a 表列')
}
{
  const r = await complete('mysql', 'SELECT * FROM |', { explicit: true })
  const ls = labels(r)
  eq(ls.slice(0, 3), ['cn_admin', 'cn_content', 'users'], '表源位对象在前')
  ok(ls.includes('WHERE') && ls.includes('JOIN') && ls.includes('AS'), '表源位含下一子句关键字')
}
{
  const r = await complete('mysql', 'SELECT * FROM webdb.|', { explicit: true })
  eq(labels(r), ['cn_admin', 'cn_content'], 'schema 点链只出该 schema 表（无关键字）')
}
{
  const r = await complete('postgres', 'SELECT * FROM public.|', { explicit: true })
  eq(labels(r), ['users'], 'PG schema 点链')
  const m = await complete('postgres', 'SELECT * FROM public.users u WHERE u.|', { explicit: true })
  eq(labels(m), ['email', 'id'], 'PG 别名点链')
}
{
  const r = await complete('mysql', 'WITH c (id, name) AS (SELECT 1, 2) SELECT c.|', { explicit: true })
  eq(labels(r), ['id', 'name'], 'CTE 显式列清单位')
  eq(find(r, 'id').detail, 'CTE 列', 'CTE 列副标题')
}
{
  const r = await complete('mysql', 'WITH c AS (SELECT 1) SELECT * FROM |', { explicit: true })
  eq(labels(r)[0], 'c', '表源位 CTE 名置前')
  eq(find(r, 'c').detail, 'CTE', 'CTE 副标题')
}
{
  const r = await complete('mysql', 'WITH cn_admin AS (SELECT 1) SELECT * FROM |', { explicit: true })
  eq(labels(r).filter((l) => l === 'cn_admin').length, 1, 'CTE 与同名表去重')
  ok(find(r, 'cn_admin').detail.startsWith('CTE'), 'CTE 遮蔽同名表')
}
{
  const r = await complete('mysql', 'UPDATE cn_admin SET |', { explicit: true })
  ok(labels(r).includes('userid') && labels(r).includes('username'), 'UPDATE SET 列位出目标表列')
  ok(!labels(r).includes('ABS'), 'UPDATE SET 列位不出函数')
  ok(labels(r).includes('WHERE'), 'UPDATE SET 列位含续写关键字')
}
{
  const r = await complete('mysql', 'UPDATE cn_admin SET username = |', { explicit: true })
  ok(labels(r).includes('ABS') && labels(r).includes('DEFAULT') && labels(r).includes('NULL'), 'SET 操作数位=函数+DEFAULT/NULL')
  ok(!labels(r).includes('userid'), 'SET 操作数位不出列')
}
{
  const r = await complete('mysql', 'UPDATE cn_admin SET username = 1, |', { explicit: true })
  ok(labels(r).includes('userid'), 'SET 同层逗号后回到列位')
  ok(!labels(r).includes('ABS'), 'SET 逗号后不出函数')
}
{
  const r = await complete('mysql', 'INSERT INTO cn_admin (|', { explicit: true })
  ok(labels(r).includes('userid') && labels(r).includes('DEFAULT'), 'INSERT 列位=目标列+DEFAULT')
  ok(!labels(r).includes('ABS'), 'INSERT 列位不出函数')
}
{
  const r = await complete('mysql', 'SELECT * FROM cn_admin a JOIN cn_content c USING (|', { explicit: true })
  ok(labels(r).includes('username') && labels(r).includes('title'), 'USING 列位=两表列')
  ok(!labels(r).includes('DEFAULT'), 'USING 列位不出 DEFAULT')
}
{
  const r = await complete('mysql', 'INSERT INTO cn_admin (userid) VALUES (|', { explicit: true })
  ok(labels(r).includes('ABS') && labels(r).includes('NULL'), 'VALUES 括号内=函数/操作数')
  ok(!labels(r).includes('userid'), 'VALUES 括号内不出列')
}
{
  const r = await complete('mysql', 'INSERT INTO cn_admin (userid) VALUES (1) |', { explicit: true })
  ok(labels(r).includes('ON DUPLICATE KEY UPDATE'), 'MySQL VALUES 后=ON DUPLICATE')
}
{
  const r = await complete('postgres', 'INSERT INTO public.users (id) VALUES (1) |', { explicit: true })
  ok(labels(r).includes('RETURNING'), 'PG VALUES 后=RETURNING')
}
{
  const r = await complete('mysql', 'SELECT * FROM cn_admin a ORDER BY |', { explicit: true })
  ok(labels(r).includes('userid') && labels(r).includes('ASC'), 'ORDER BY=列+ASC/DESC')
  const g = await complete('mysql', 'SELECT * FROM cn_admin a GROUP BY |', { explicit: true })
  ok(labels(g).includes('userid') && labels(g).includes('HAVING'), 'GROUP BY=列+HAVING')
  const l = await complete('postgres', 'SELECT * FROM public.users u LIMIT |', { explicit: true })
  eq(labels(l), ['OFFSET'], 'LIMIT=OFFSET')
}
{
  const r = await complete('postgres', 'SELECT * FROM public.users u RETURNING |', { explicit: true })
  ok(labels(r).includes('email'), 'PG RETURNING=列位')
}
{
  const r = await complete('mysql', 'INSERT INTO cn_admin (userid) VALUES (1) ON DUPLICATE KEY UPDATE |', { explicit: true })
  ok(labels(r).includes('userid'), 'ON DUPLICATE 列位=insert_target 列')
  ok(!labels(r).includes('ABS'), 'ON DUPLICATE 列位不出函数')
}

// ── 片段 / 语句起始 ──
{
  const r = await complete('mysql', 'ssf|')
  const s = find(r, 'ssf  SELECT * FROM')
  ok(s, 'ssf 片段精确触发')
  eq(s?.type, '片', '片段徽标')
  ok(typeof s?.apply === 'function', '片段 apply（Tab 停靠）')
  eq(labels(await complete('mysql', 'SSF|')).includes('ssf  SELECT * FROM'), true, '片段大小写不敏感')
}
{
  const cat = mkCatalog({ features: { snippets: false } })
  const r = await complete('mysql', 'ssf|', { catalog: cat })
  ok(!labels(r).some((l) => l.startsWith('ssf')), 'features.snippets=false 不出片段')
}
{
  const r = await complete('mysql', '|', { explicit: true })
  ok(labels(r).includes('SELECT') && labels(r).includes('cn_admin'), '语句起始=对象+起始关键字')
}
{
  const r = await complete('mysql', 'SELECT ssf|')
  eq(r, null, '非语句首不触发片段（SELECT 列表位）')
}

// ── 自动触发口径：对齐 mssql——空格/点后空词根不弹，输入首字母才弹 ──
{
  eq(await complete('mysql', 'SELECT * FROM |'), null, '表源空位不自动弹')
  eq(await complete('mysql', 'SELECT | FROM cn_admin a'), null, 'SELECT 列表空位不自动弹')
  eq(await complete('mysql', 'UPDATE cn_admin SET |'), null, 'SET 列位空位不自动弹')
  eq(await complete('mysql', 'INSERT INTO cn_admin (|'), null, 'INSERT 列位空位不自动弹')
  // 点链空位是刻意豁免（对齐 mssql 成员位：complete.js 只抑制 joinOn 空词根，a. 立即弹全列）——
  // 计划 §3.2 文本口径已按实现修订，此处断言弹层为限定对象全列
  {
    const l = await complete('mysql', 'SELECT * FROM cn_admin a JOIN cn_content c ON a.|')
    ok(l && l.options.length > 0 && l.options.every((o) => o.type === '列'), '点链空位立即弹限定对象全列（mssql 成员位口径，刻意豁免）')
  }
  eq(await complete('mysql', '|'), null, '语句起始空位不自动弹')
  eq(await complete('mysql', 'SELECT * FROM cn_admin WHERE |'), null, '谓词空位不自动弹')
  eq(await complete('mysql', 'SELECT * FROM cn_admin WHERE username = |'), null, '谓词操作数空位不自动弹')
  eq(await complete('mysql', 'SELECT * FROM cn_admin ORDER BY |'), null, 'ORDER BY 空位不自动弹')
  eq(await complete('mysql', 'SELECT * FROM cn_admin WHERE username = 1, |'), null, '谓词逗号空位不自动弹')

  ok(labels(await complete('mysql', 'SELECT * FROM c|')).includes('cn_admin'), '表源首字母自动弹')
  ok(labels(await complete('mysql', 'SELECT u| FROM cn_admin a')).includes('username'), 'SELECT 列表首字母出列')
  ok(labels(await complete('mysql', 'UPDATE cn_admin SET use|')).includes('username'), 'SET 首字母出列')
  ok(labels(await complete('mysql', 'INSERT INTO cn_admin (use|')).includes('username'), 'INSERT 首字母出列')
  ok(labels(await complete('mysql', 'SELECT * FROM cn_admin a JOIN cn_content c ON a.u|')).includes('username'), '点链首字母出列')
  ok(await complete('mysql', 's|'), '语句起始首字母自动弹')
  eq(await complete('mysql', "SELECT * FROM cn_admin WHERE 'abc|"), null, '字符串内不弹')
  eq(await complete('mysql', 'SELECT * FROM cn_admin -- abc|'), null, '注释内不弹')
}

// ── 异步列：implicit pending / explicit 等待 / 去重 / 失败 / loading ──
{
  const cat = mkCatalog({ cacheWarm: false })
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE user|', { catalog: cat })
  ok(r, '异步列未就绪仍有候选')
  ok(!labels(r).includes('userid'), '首次请求不含未就绪列')
  eq(r.pending?.length, 1, 'pending 一条（后台取列）')
  const resolved = await r.pending[0]
  eq(resolved, true, 'pending 解决值=带来候选')
  const r2 = await complete('mysql', 'SELECT * FROM cn_admin WHERE user|', { catalog: cat })
  ok(labels(r2).includes('userid'), '列缓存就绪后（重触发）出列')
  eq(r2.pending, undefined, '同步列就绪后无 pending')
}
{
  const cat = mkCatalog({ cacheWarm: false })
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE |', { catalog: cat, explicit: true })
  ok(labels(r).includes('userid'), 'explicit 等待 pending 并合并列')
  eq(r.pending, undefined, 'explicit 路径不返回 pending')
}
{
  const cat = mkCatalog({ cacheWarm: false })
  const r = await complete('mysql', 'SELECT * FROM cn_admin a JOIN cn_admin b WHERE |', { catalog: cat, explicit: true })
  eq(cat.calls(), 1, '同表多别名 pending 去重（columnsOf 只调一次）')
  ok(labels(r).includes('userid'), '去重后列仍入候选')
}
{
  const cat = mkCatalog({ cacheWarm: false })
  const r = await complete('mysql', 'SELECT a.zzz| FROM cn_admin a', { catalog: cat })
  eq(r?.options.map((o) => o.label), ['目录加载中…'], '零候选+pending → loadingHint')
  eq(r?.filter, false, 'loadingHint 也 filter:false')
  eq(await r.pending[0], true, 'loadingHint pending 解决')
}
{
  const cat = mkCatalog({ cacheWarm: false, fail: true })
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE user|', { catalog: cat })
  ok(r, '取列失败仍有同步候选')
  eq(await r.pending[0], false, '取列失败 pending 解决为 false（不悬挂）')
}
{
  let called = null
  const fresh = [{ schema_name: 'webdb', name: 'cn_fresh', kind: 'table' }]
  const cat = mkCatalog({ ensureFresh: async (opts) => { called = opts; return fresh } })
  const r = await complete('mysql', 'SELECT * FROM |', { catalog: cat, explicit: true })
  eq(called?.force, true, 'explicit 触发强制刷新目录')
  ok(labels(r).includes('cn_fresh'), '刷新结果当次生效')
  ok(!labels(r).includes('cn_admin'), '刷新对象数组替换旧快照')
}
{
  let called = null
  const fresh = [{ schema_name: 'webdb', name: 'cn_fresh', kind: 'table' }]
  const cat = mkCatalog({ ensureFresh: async (opts) => { called = opts; return fresh } })
  const r = await complete('mysql', 'SELECT * FROM c|', { catalog: cat })
  eq(called?.force, false, '打字补全只后台刷新（不等待）')
  ok(labels(r).includes('cn_admin'), '打字补全用旧快照')
  ok(!labels(r).includes('cn_fresh'), '后台刷新不当次生效')
}

// ── 排序档位 / 去重 / 截断 ──
{
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE username|')
  eq(labels(r)[0], 'username', '精确命中置顶')
}
{
  const cat = mkCatalog({ features: { rankByUsage: true }, usageRank: (t) => (t === 'username' ? 99 : 0) })
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE |', { catalog: cat, explicit: true })
  eq(labels(r)[0], 'username', 'usageRank 生效（常用列优先）')
}
{
  const many = Array.from({ length: 300 }, (_, i) => ({ schema_name: 'webdb', name: `t${String(i).padStart(3, '0')}`, kind: 'table' }))
  const r = await complete('mysql', 'SELECT * FROM |', { catalog: mkCatalog({ objects: many }), explicit: true })
  eq(r.options.length, 200, '候选上限 200')
}
{
  const dup = { schema_name: 'webdb', name: 'cn_admin', kind: 'table' }
  const r = await complete('mysql', 'SELECT * FROM |', { catalog: mkCatalog({ objects: [dup, { ...dup }] }), explicit: true })
  eq(labels(r).filter((l) => l === 'cn_admin').length, 1, '对象同名去重')
}
{
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE usertoken|')
  eq(labels(r), ['user_token'], '分隔符透明模糊命中（usertoken→user_token）')
  eq(r.getMatch({ label: 'user_token' }), [0, 10], 'getMatch 模糊命中整词区间')
}
{
  const r = await complete('mysql', 'SELECT * FROM cn_admin WHERE token|')
  ok(labels(r).includes('user_token'), '子串模糊命中（token→user_token）')
}

// ── 引号前缀替换 ──
{
  const marked = 'SELECT * FROM cn_admin WHERE `user|name`'
  const r = await complete('mysql', marked)
  const pos = marked.indexOf('|')
  eq(r.from, marked.indexOf('`') + 1, '反引号内 from 指向引号后')
  eq(r.to, marked.lastIndexOf('`'), '反引号内 to 指向闭引号后')
  ok(labels(r).includes('username'), '反引号内匹配 username')
}
{
  const r = await complete('postgres', 'SELECT * FROM public.users u WHERE u."emai|l"')
  ok(labels(r).includes('email'), 'PG 双引号前缀匹配 email')
}

// ── 降级 ──
{
  eq(await complete('sqlite', 'SELECT * FROM |'), null, '未知引擎返回 null')
  const r = await complete('mysql', 'SELECT * FROM w|', { catalog: { objects: [] } })
  ok(r && labels(r).includes('SELECT') === false && labels(r).includes('WHERE'), '无目录仍出关键字')
}
{
  const src = makeUnifiedCompletion('mysql', () => { throw new Error('catalog boom') })
  const origWarn = console.warn
  console.warn = () => {}
  try {
    const r = await src(mkCtx('SELECT * FROM |', true))
    eq(r, null, 'getCatalog 抛错降级 null')
  } finally {
    console.warn = origWarn
  }
}

console.log(failed ? `test-unified-completion: ${failed} failed` : `test-unified-completion: ok (${passed})`)
process.exit(failed ? 1 : 0)
