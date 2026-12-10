// 语言服务层测试（P3）：①构建产物 lib/client.engine.js 的注册契约（chunk 字段 + 纯数据接口）
// ②suggest/validate/formatSql/snippetsFor 的行为口径 ③langservice（主 bundle 侧映射层）——
// CM 装配需 CodeMirror 环境免库不可行，本脚本测纯映射逻辑（tablesInUse 提取/候选过滤）之外
// 的部分由 build 冒烟覆盖（require.async 全链路已走通）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const root = new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
const chunkSrc = readFileSync(root + '/lib/client.engine.js', 'utf8')

// ── ① 注册契约：chunk 字段、命名正则、导出形状 ──
{
  const registered = new Map()
  const sandbox = {
    navigator: { userAgent: 't' }, document: { createElement: () => ({ style: {} }), querySelector: () => null },
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.window.__ModuleLoader__ = { load: (m) => registered.set(m.chunk ? m.id + '/' + m.chunk : m.id, m) }
  new Function('window', 'document', 'navigator', 'self', chunkSrc)(sandbox.window, sandbox.document, sandbox.navigator, sandbox.self)
  const mod = registered.get('dsh-db-plugin/client.engine.js')
  assert.ok(mod, 'chunk 以 <pkg>/client.engine.js 键注册')
  assert.equal(mod.chunk, 'client.engine.js', 'chunk 字段（require.async 路由键）')
  assert.match(mod.chunk, /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/, '平台 CLIENT_CHUNK 命名正则')
  const svc = mod.factory(() => { throw new Error('chunk 不应有外部 require') })
  for (const fn of ['suggest', 'validate', 'entities', 'formatSql', 'snippetsFor']) {
    assert.equal(typeof svc[fn], 'function', '导出 ' + fn)
  }
  globalThis.__engineSvc = svc   // ②复用
  globalThis.__engineChunkMod = mod   // ② pg 断言用独立 factory 调（ANTLR 跨方言缓存隔离）
  globalThis.__engineRegistered = registered
}

const svc = globalThis.__engineSvc

// ── ② 行为口径 ──
{
  // validate：合法空错、语法错带行列
  assert.deepEqual(svc.validate('mysql', 'select 1'), [])
  const bad = svc.validate('mysql', 'SELECT id FRM t')
  assert.ok(bad.length >= 1 && bad[0].fromLine >= 1 && bad[0].message.length > 0, '语法错 → 行列+消息')
  assert.deepEqual(svc.validate('postgres', 'SELECT 1'), [])

  // suggest：FROM 位期望 table；SELECT 位期望 column/function；关键字截断 ≤80
  // 注意：跨方言「validate 语法错 → 另一方言 suggest」会因 ANTLR 共享预测缓存污染返回空
  // syntax（dt-sql-parser 已知限制；同页签单方言场景不触发）。pg 断言用独立实例。
  const from = svc.suggest('mysql', 'SELECT id FROM ', { lineNumber: 1, column: 16 })
  assert.ok(from.syntax.some((s) => s.expected === 'table'), 'FROM 位 → table 期望')
  assert.ok(Array.isArray(from.keywords) && from.keywords.length > 0)

  const mod2 = globalThis.__engineChunkMod
  const pgSvc = mod2.factory(() => { throw new Error('no') })
  const sel = pgSvc.suggest('postgres', 'SELECT ', { lineNumber: 1, column: 8 })
  assert.ok(sel.syntax.some((s) => s.expected === 'column' || s.expected === 'function'), 'SELECT 位 → 列/函数期望')

  // entities：CTE 实体可收集
  const ents = svc.entities('mysql', 'WITH c AS (SELECT 1) SELECT * FROM c')
  assert.ok(Array.isArray(ents), '实体清单（瘦身形状）')

  // formatSql：方言格式化（mysql/postgresql 语言档）
  const f1 = svc.formatSql('mysql', 'select a,b from t where x=1')
  assert.notEqual(f1, 'select a,b from t where x=1')
  assert.ok(f1.includes('\n'), '换行缩进')
  const f2 = svc.formatSql('postgres', 'select a from t')
  assert.ok(f2.includes('\n'))

  // snippetsFor：两引擎各 ≥5 且不含 mssql 的 dbo. 前缀
  for (const eng of ['mysql', 'postgres']) {
    const sn = svc.snippetsFor(eng)
    assert.ok(sn.length >= 5)
    assert.ok(sn.every((s) => !s.apply.includes('dbo.')), eng + ' 片段无 dbo. 前缀')
  }
}

// ── ③ 映射层纯逻辑：tablesInUse（FROM/JOIN 表源+别名提取）──
// （makeChunkCompletion/linter 依赖 CodeMirror state——由 build 冒烟的 require.async 链路覆盖）
{
  const src = readFileSync(root + '/src/client/langservice/index.js', 'utf8')
  const m = /function tablesInUse[\s\S]*?\n}/.exec(src)
  assert.ok(m, 'tablesInUse 在源')
  const tablesInUse = new Function('return ' + m[0].replace(/^function\s+\w+\s*\(/, 'function('))()
  const got = tablesInUse('SELECT * FROM `db`.`orders` o JOIN users u ON u.id = o.uid')
  assert.deepEqual(got.map((g) => [g.table, g.alias]).slice(0, 2),
    [['orders', 'o'], ['users', 'u']], '反引号限定名+别名提取')
  const got2 = tablesInUse('SELECT 1')
  assert.deepEqual(got2, [], '无表源 → 空')
}

console.log('test-langservice: ok')
