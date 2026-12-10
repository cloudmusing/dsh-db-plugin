// 补全端到端（P3 补漏，免库）：mock CompletionContext + 真库形状 catalog（webdb/cn_admin 口径）
// + 真构建 chunk（经 esbuild 打包的 lib/client.engine.js，注入 svcLoader）→ 断言统一补全引擎
// （真词法/上下文/作用域）的列/表/关键字/片段候选；保留表/列诊断断言。
// 覆盖：词尾列、未限定列、点链、UPDATE SET、CTE 名、pending 重触发、渐进过滤、模糊匹配。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { makeUnifiedCompletion } from '../src/client/completion/index.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const require2 = createRequire(import.meta.url)

// chunk 与 langservice 打包为 node 可执行的 cjs（dt-sql-parser 的 dir-import 只认打包器）
await build({ bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
  entryPoints: [root + '/lib/client.engine.js'], outfile: root + '/tmp/engine-svc.bundle.cjs' })
await build({ bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
  entryPoints: [root + '/src/client/langservice/index.js'], outfile: root + '/tmp/langsvc.bundle.cjs' })

const chunkSrc = readFileSync(root + '/tmp/engine-svc.bundle.cjs', 'utf8')
// chunk 带 banner（window.__ModuleLoader__.load）——node 里提供最小 window stub 收集注册的 factory
const registered = new Map()
const windowStub = { __ModuleLoader__: { load: (m) => registered.set(m.chunk ? m.id + '/' + m.chunk : m.id, m) } }
new Function('window', chunkSrc)(windowStub)
const chunkFactory = registered.get('dsh-db-plugin/client.engine.js').factory
const svc = chunkFactory(createRequire(import.meta.url))
assert.equal(typeof svc.suggest, 'function', 'chunk 可加载')

// ── mock CodeMirror CompletionContext（统一源消费 state.doc/pos/explicit）──
function mkDoc(text) {
  const lines = text.split('\n')
  const lineStarts = []
  let acc = 0
  for (const l of lines) { lineStarts.push(acc); acc += l.length + 1 }
  return {
    toString: () => text,
    sliceString: (from, to) => text.slice(from, to),
    length: text.length,
    lines: lines.length,
    lineAt(pos) {
      let idx = 0
      for (let i = 0; i < lineStarts.length; i++) if (pos >= lineStarts[i]) idx = i
      return { number: idx + 1, from: lineStarts[idx], to: lineStarts[idx] + lines[idx].length }
    },
  }
}
function mkCtx(text, pos, { explicit = false } = {}) {
  const doc = mkDoc(text)
  return {
    explicit,
    pos,
    state: { doc },
    matchBefore(re) {
      const upto = text.slice(0, pos)
      const m = new RegExp(re.source + '$').exec(upto)   // 锚定光标前
      return m ? { from: pos - m[0].length, to: pos, text: m[0] } : null
    },
  }
}

// ── 真库形状 catalog（webdb/cn_admin）：peekColumns 同步缓存 + columnsOf 异步回源 ──
const ADM = [
  { name: 'userid', type_name: 'int', is_nullable: 0, is_identity: 1, is_primary_key: 1 },
  { name: 'username', type_name: 'varchar', max_length: 50, is_nullable: 1, is_identity: 0, is_primary_key: 0 },
  { name: 'password', type_name: 'varchar', max_length: 200, is_nullable: 1, is_identity: 0, is_primary_key: 0 },
  { name: 'user_token', type_name: 'varchar', max_length: 64, is_nullable: 1, is_identity: 0, is_primary_key: 0 },
]
const CONTENT = [
  { name: 'id', type_name: 'int', is_nullable: 0, is_primary_key: 1 },
  { name: 'title', type_name: 'varchar', max_length: 100, is_nullable: 1 },
]
const keyOf = (s, t) => `${String(s ?? '').toLowerCase()}.${String(t ?? '').toLowerCase()}`
const COLS = new Map([
  [keyOf('webdb', 'cn_admin'), ADM],
  [keyOf('webdb', 'cn_content'), CONTENT],
])
const OBJECTS = [
  { schema_name: 'webdb', name: 'cn_admin', kind: 'table' },
  { schema_name: 'webdb', name: 'cn_content', kind: 'table' },
]
function mkCatalog({ warm = true, objects = OBJECTS } = {}) {
  const cache = new Map(warm ? COLS : [])
  return {
    connected: true,
    database: 'webdb',
    objects,
    peekColumns: (s, t) => cache.get(keyOf(s, t)),
    async columnsOf(s, t) {
      const cols = COLS.get(keyOf(s, t)) ?? []
      if (cols.length) cache.set(keyOf(s, t), cols)
      return cols
    },
  }
}
const catalog = mkCatalog()
const source = makeUnifiedCompletion('mysql', () => catalog)
const pgSource = makeUnifiedCompletion('postgres', () => mkCatalog({
  objects: [{ schema_name: 'public', name: 'cn_admin', kind: 'table' }],
}))

// ── ① 词尾触发：WHERE u → userid/username 候选（列 subtitle 同 mssql 口径）──
{
  const text = 'SELECT * FROM cn_admin WHERE u'
  const r = await source(mkCtx(text, text.length))
  const labels = r.options.map((o) => o.label)
  assert.ok(labels.includes('userid') && labels.includes('username'), `词尾触发出列: ${labels.join(',')}`)
  assert.equal(r.filter, false, '引擎序=最终序（filter:false）')
  const col = r.options.find((o) => o.label === 'userid')
  assert.equal(col.type, '列', '中文徽标（cmType 同表）')
  assert.match(col.detail, /int · NOT NULL · IDENTITY · PK/, `列 subtitle=mssql 口径: ${col.detail}`)
  const boosts = r.options.map((o) => o.boost)
  assert.ok(boosts.every((b, i) => i === 0 || b < boosts[i - 1]), 'boost 序号递减（引擎序）')
}

// ── ② 未限定列：SELECT 后空位（光标在 FROM 之前也按作用域出列）──
{
  const marked = 'SELECT  FROM cn_admin a'
  const pos = marked.indexOf('  ') + 1
  const text = marked.slice(0, pos) + marked.slice(pos + 1)
  const r = await source(mkCtx(text, pos, { explicit: true }))
  const labels = r.options.map((o) => o.label)
  assert.ok(labels.includes('userid') && labels.includes('username'), `SELECT 位未限定列: ${labels.join(',')}`)
}

// ── ③ 点链触发：a. 后 explicit（Ctrl+Space 口径）→ cn_admin 全列；
//     非 explicit 的点后空位不激活是 CM 默认打字语义（同 mssql 通道）──
{
  const text = 'SELECT a. FROM cn_admin a'
  const pos = text.indexOf('a.') + 2   // 点后
  const r = await source(mkCtx(text, pos, { explicit: true }))
  assert.ok(r, '点后 explicit 出候选')
  const labels = r.options.map((o) => o.label)
  assert.ok(labels.includes('userid'), `点链出列: ${labels.join(',')}`)
  assert.equal(r.from, pos, 'from=点后（替换空位）')
}

// ── ④ UPDATE SET：列位出目标表列；操作数位只出函数/DEFAULT/NULL ──
{
  const text = 'UPDATE cn_admin SET '
  const r = await source(mkCtx(text, text.length, { explicit: true }))
  const labels = r.options.map((o) => o.label)
  assert.ok(labels.includes('userid') && labels.includes('username'), `UPDATE SET 列位: ${labels.join(',')}`)
  assert.ok(!labels.includes('ABS'), 'UPDATE SET 列位不出函数')
  const text2 = 'UPDATE cn_admin SET username = '
  const r2 = await source(mkCtx(text2, text2.length, { explicit: true }))
  const labels2 = r2.options.map((o) => o.label)
  assert.ok(labels2.includes('ABS') && labels2.includes('NULL'), 'SET 操作数位出函数/NULL')
  assert.ok(!labels2.includes('userid'), 'SET 操作数位不出列')
}

// ── ⑤ CTE 名：WITH c AS … SELECT * FROM → c（置前）；显式列清单点链 ──
{
  const text = 'WITH c AS (SELECT 1) SELECT * FROM '
  const r = await source(mkCtx(text, text.length, { explicit: true }))
  const labels = r.options.map((o) => o.label)
  assert.equal(labels[0], 'c', `CTE 名置前: ${labels.slice(0, 5).join(',')}`)
  const text2 = 'WITH c (id, name) AS (SELECT 1, 2) SELECT c.'
  const r2 = await source(mkCtx(text2, text2.length, { explicit: true }))
  const labels2 = r2.options.map((o) => o.label)
  assert.deepEqual(labels2, ['id', 'name'], `CTE 显式列清单: ${labels2.join(',')}`)
}

// ── ⑥ pending 重触发：目录列未就绪 → 先出同步候选 + pending；落定后重调出列 ──
{
  const cold = mkCatalog({ warm: false })
  const coldSource = makeUnifiedCompletion('mysql', () => cold)
  const text = 'SELECT * FROM cn_admin WHERE u'
  const r = await coldSource(mkCtx(text, text.length))
  assert.ok(r, '异步列未就绪仍有候选')
  assert.ok(!r.options.some((o) => o.label === 'userid'), '首次不含未就绪列')
  assert.equal(r.pending?.length, 1, 'pending 交编辑器重触发')
  assert.equal(await r.pending[0], true, 'pending 解决=带来候选')
  const r2 = await coldSource(mkCtx(text, text.length))
  assert.ok(r2.options.some((o) => o.label === 'userid'), '列缓存就绪后（重触发）出列')
}

// ── ⑦ 渐进过滤（每键重调）：u → use → usern 候选逐级收窄 ──
{
  const steps = [
    ['SELECT * FROM cn_admin WHERE u', ['userid', 'username'], ['password']],
    ['SELECT * FROM cn_admin WHERE use', ['userid', 'username'], ['password']],
    ['SELECT * FROM cn_admin WHERE usern', ['username'], ['userid', 'password']],
  ]
  for (const [text, must, not] of steps) {
    const r = await source(mkCtx(text, text.length))
    const labels = r.options.map((o) => o.label)
    for (const m of must) assert.ok(labels.includes(m), `「…${text.slice(-6)}」应含 ${m}: ${labels.join(',')}`)
    for (const n of not) assert.ok(!labels.includes(n), `「…${text.slice(-6)}」不应含 ${n}`)
    const kwCount = r.options.filter((o) => o.type === '键').length
    if (text.endsWith('usern')) assert.equal(kwCount, 0, 'usern 前缀无关键字残留')
  }
}

// ── ⑧ 分隔符透明模糊（mssql match 同款）：候选与输入都剥 _ 后连续子串 ──
{
  const cases = [
    ['SELECT * FROM cn_admin WHERE usertoken', ['user_token'], ['username', 'password', 'userid']],
    ['SELECT * FROM cn_admin WHERE ernam', ['username'], ['password', 'user_token']],
    ['SELECT * FROM cn_admin WHERE token', ['user_token'], ['username', 'password']],
  ]
  for (const [text, must, not] of cases) {
    const r = await source(mkCtx(text, text.length))
    const labels = r.options.map((o) => o.label)
    for (const m of must) assert.ok(labels.includes(m), `「…${text.slice(-8)}」应含 ${m}: ${labels.join(',')}`)
    for (const n of not) assert.ok(!labels.includes(n), `「…${text.slice(-8)}」不应含 ${n}`)
    const firstMust = r.options.findIndex((o) => o.label === must[0])
    const firstKw = r.options.findIndex((o) => o.type === '键')
    if (firstKw >= 0) assert.ok(firstMust < firstKw, '模糊命中列排在关键字前')
  }
}

// ── ⑨ 大小写不敏感表名 + PG schema.name 展示 ──
{
  const text = 'SELECT * FROM CN_ADMIN WHERE u'
  const r = await source(mkCtx(text, text.length))
  assert.ok(r.options.some((o) => o.label === 'userid'), '大小写不敏感表名配列')
  const pgText = 'SELECT * FROM cn'
  const r2 = await pgSource(mkCtx(pgText, pgText.length))
  assert.ok(r2.options.some((o) => o.label === 'public.cn_admin'), 'PG 表末段前缀匹配 + 全串 label')
}

// ── ⑩ 片断：ssf 语句首 → 片段候选（Tab 停靠 apply）──
{
  const text = 'ssf'
  const r = await source(mkCtx(text, text.length))
  const s = r?.options.find((o) => o.label.startsWith('ssf'))
  assert.ok(s, 'ssf 片段候选')
  assert.equal(s.type, '片', '片段徽标')
  assert.equal(typeof s.apply, 'function', '片段 apply（Tab 停靠）')
}

// ── ⑪ 表存在性校验 ──
const langSrc = readFileSync(root + '/tmp/langsvc.bundle.cjs', 'utf8')
const langModule = { exports: {} }
new Function('module', 'exports', 'require', langSrc)(langModule, langModule.exports, createRequire(import.meta.url))
{
  const { tableDiagnostics } = langModule.exports
  const cat = { connected: true, database: 'webdb', objects: [{ schema_name: 'webdb', name: 'cn_admin', kind: 'table' }, { schema_name: 'webdb', name: 'cn_content', kind: 'table' }] }
  const text = 'select *\nfrom cn_contenta\nwhere 1=2'
  const d = tableDiagnostics(text, 'mysql', cat)
  assert.equal(d.length, 1, `不存在的表要报: ${JSON.stringify(d)}`)
  assert.equal(d[0].table, 'cn_contenta')
  const seg = text.slice(d[0].from, d[0].to)
  assert.equal(seg, 'cn_contenta', '红线覆盖表名 token 本体')
  assert.ok(d[0].message.includes('cn_contenta'))
  assert.equal(tableDiagnostics('select * from cn_content', 'mysql', cat).length, 0)
  assert.equal(tableDiagnostics('select * from CN_CONTENT', 'mysql', cat).length, 0, '大小写不敏感')
  assert.equal(tableDiagnostics('WITH c AS (SELECT 1) SELECT * FROM c', 'mysql', cat).length, 0, 'CTE 不报')
  assert.equal(tableDiagnostics('SELECT * FROM otherdb.t_x', 'mysql', cat).length, 0, 'mysql 跨库不报')
  assert.equal(tableDiagnostics('SELECT * FROM information_schema.columns', 'mysql', cat).length, 0)
  assert.equal(tableDiagnostics('SELECT * FROM pg_catalog.pg_class', 'postgres', cat).length, 0)
  assert.equal(tableDiagnostics('SELECT * FROM (SELECT 1) x', 'mysql', cat).length, 0)
  assert.equal(tableDiagnostics(text, 'mysql', { ...cat, connected: false }).length, 0)
  assert.equal(tableDiagnostics(text, 'mysql', { ...cat, objects: [] }).length, 0)
  // 临时表豁免
  assert.equal(tableDiagnostics('CREATE TEMPORARY TABLE tmp_x (id INT); SELECT * FROM tmp_x', 'mysql', cat).length, 0, 'MySQL 临时表不报')
  assert.equal(tableDiagnostics('CREATE TEMP TABLE tmp_x (id INT); SELECT * FROM tmp_x', 'postgres', cat).length, 0, 'PG 临时表不报')
  assert.equal(tableDiagnostics('CREATE TABLE new_t (id INT); SELECT * FROM new_t', 'mysql', cat).length, 0, '同文档 CREATE TABLE 豁免')
  assert.equal(tableDiagnostics('SELECT * FROM #temp1', 'mssql', cat).length, 0, 'mssql #临时表不报')
  assert.equal(tableDiagnostics('SELECT * FROM @tblVar', 'mssql', cat).length, 0, 'mssql @表变量不报')
  // mssql 方括号支持
  assert.equal(tableDiagnostics('SELECT * FROM [dbo].[cn_admin]', 'mssql', cat).length, 0, 'mssql 括号限定名已知表不报')
  const dMs = tableDiagnostics('SELECT * FROM [dbo].[cn_contenta]', 'mssql', cat)
  assert.equal(dMs.length, 1, 'mssql 括号限定名未知表要报')
  assert.equal(dMs[0].table, 'cn_contenta')
}

// ── ⑫ 限定列校验（alias.col × 目录缓存列）──
{
  const { columnDiagnostics } = langModule.exports
  const cat = {
    connected: true, database: 'webdb',
    objects: [{ schema_name: 'webdb', name: 'cn_admin', kind: 'table' }],
    peekColumns: (schema, table) => {
      if (String(table).toLowerCase() === 'cn_admin') {
        return [{ name: 'userid' }, { name: 'username' }]
      }
      return null
    },
  }
  assert.equal(columnDiagnostics('SELECT a.userid FROM cn_admin a', 'mysql', cat).length, 0)
  assert.equal(columnDiagnostics('SELECT a.username FROM cn_admin a WHERE a.userid = 1', 'mysql', cat).length, 0)
  assert.equal(columnDiagnostics('SELECT a.* FROM cn_admin a', 'mysql', cat).length, 0, 'a.* 不报')
  const d = columnDiagnostics('SELECT a.useri FROM cn_admin a', 'mysql', cat)
  assert.equal(d.length, 1, `错误列要报: ${JSON.stringify(d)}`)
  assert.equal(d[0].column, 'useri')
  assert.ok(d[0].message.includes('useri'), '消息含列名')
  assert.equal(columnDiagnostics('SELECT b.useri FROM cn_admin a', 'mysql', cat).length, 0, '未知别名不报')
  assert.equal(columnDiagnostics('SELECT dbo.cn_admin.userid FROM dbo.cn_admin', 'mssql', cat).length, 0, 'schema.table 不报')
  const cat2 = { ...cat, peekColumns: () => null }
  assert.equal(columnDiagnostics('SELECT a.useri FROM cn_admin a', 'mysql', cat2).length, 0)
  assert.equal(columnDiagnostics('SELECT a.useri FROM cn_admin a', 'mysql', { ...cat, connected: false }).length, 0)
}

// ── ⑬ 子句过渡位关键字（FROM 表名后 w → WHERE；空白位 → 子句词）──
{
  const text = 'select *\nfrom cn_content\nw'
  const r = await source(mkCtx(text, text.length))
  const labels = r.options.map((o) => o.label)
  assert.ok(labels.includes('WHERE'), `FROM 后 w 应含 WHERE: ${labels.slice(0, 10).join(',')}`)
  const text2 = 'select *\nfrom cn_content\n'
  const r2 = await source(mkCtx(text2, text2.length, { explicit: true }))
  const labels2 = r2.options.map((o) => o.label)
  for (const kw of ['WHERE', 'GROUP BY', 'ORDER BY', 'LIMIT', 'HAVING']) {
    assert.ok(labels2.includes(kw), `空白位应含 ${kw}`)
  }
}

console.log('test-completion-e2e: ok')
