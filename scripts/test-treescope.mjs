// 结构化语法树通道测试（方案 §5.1）：语法层 / 作用域层 / 成员位 / gate 等价 / 择优 / 性能 / 集成模拟。
// 运行：node scripts/test-treescope.mjs（零测试框架依赖，assert + 计数）。

import assert from 'node:assert'
import { parser } from '../src/client/grammar/tsql-parser.js'
import * as T from '../src/client/grammar/tsql-parser.terms.js'
import { parseAt, classifyTree, gateFromTree, scopeFromTree, scoreScope, pickScope, batchAt } from '../src/client/treescope.js'
import { allowedAt, GATE_AFTER_TABLE_SOURCE, GATE_AFTER_TABLE_SOURCE_NO_WITH, GATE_AFTER_WHERE_EXPR, GATE_AFTER_ON_EXPR, GATE_SELECT_EXPR, GATE_AFTER_GROUP_ORDER } from '../src/client/keywordgate.js'
import { makeCompletionSource } from '../src/client/complete.js'
import { syntaxDiagnostics, columnDiagnostics } from '../src/client/lint.js'

let passed = 0
let failed = 0
function ok(cond, label) {
  if (cond) { passed++ }
  else { failed++; console.error(`  ✗ ${label}`) }
}
function eq(a, b, label) {
  const good = JSON.stringify(a) === JSON.stringify(b)
  if (!good) { failed++; console.error(`  ✗ ${label}\n      got      ${JSON.stringify(a)}\n      expected ${JSON.stringify(b)}`) }
  else passed++
}

function errorCount(text) {
  let n = 0
  parser.parse(text).iterate({ enter: (n2) => { if (n2.type.isError) n++ } })
  return n
}
function scopeOf(text, caretFromEnd = 0) {
  const info = parseAt(text, text.length - caretFromEnd)
  return info ? scopeFromTree(info) : null
}
function classifyOf(text, caretFromEnd = 0) {
  const info = parseAt(text, text.length - caretFromEnd)
  return info ? classifyTree(info) : null
}
const brief = (m) => m ? m.tables.map((t) => ({ a: t.alias, s: t.schema, t: t.table, k: t.kind, cols: t.columnsKnown ? t.columns : undefined })) : null

// ── 1. 语法层：关键场景零错误 / 有界错误 ──
console.log('■ 语法层')
{
  const zeroErr = [
    'SELECT * FROM dbo.Orders o JOIN Customers c ON c.Id = o.CustId WHERE o.Status = @status',
    'WITH cte AS (SELECT a, b FROM t1) SELECT * FROM cte x JOIN t2 y ON y.id = x.id',
    'WITH cte (a, b) AS (SELECT x, y FROM t1) SELECT cte.',
    'SELECT * FROM (SELECT a, b FROM t1) d WHERE d.',
    'SELECT * FROM t1 WITH (NOLOCK) CROSS APPLY fn(a) fa',
    'SELECT * FROM dbo.fn(1) f WHERE f.',
    'INSERT INTO tgt (a, b) SELECT a, b FROM src',
    'INSERT INTO t (a,b) VALUES (1,2),(3,4)',
    'UPDATE t SET a = 1, b = 2 WHERE x = 1',
    'UPDATE t2 SET a = b. FROM dbo.T2 t2 WHERE t2.',
    'SELECT x FROM dbo.A a UNION SELECT y FROM dbo.B b WHERE b.',
    'SELECT a FROM t1 UNION SELECT b FROM t2 UNION SELECT c FROM t3 WHERE c.',
    'SELECT COUNT(*) FROM t1',
    'SELECT TOP (10) PERCENT a FROM t1 ORDER BY a, b',
    'SELECT CASE WHEN x=1 THEN a END FROM t',
    'SELECT * FROM ((SELECT a FROM t1) x JOIN (SELECT b FROM t2) y) z',
    'select * from t1 where x = 1',
    'with c as (select a from big) select * from c where c.',
    'SELECT a AS x FROM t',
    'SELECT * FROM (VALUES (1,2)) v(a, b) WHERE v.',
    'DELETE t WHERE x=1',
    'DELETE FROM t1 FROM dbo.T2 t2 WHERE t2.',
    'SELECT a INTO t2 FROM t1',
    'SELECT * FROM t PIVOT (SUM(x) FOR y IN (a,b)) p',
    'SET @x = (SELECT 1)',
    'select * from dbo.[my table] where [my table].',
    'BEGIN SELECT 1 END',
    'SELECT * FROM t1 WITH (NOLOCK, INDEX(ix))',
    'SELECT o.OrderId AS oid FROM dbo.Orders o WHERE o.',
    'EXEC @ret = dbo.usp_Get @p=1',
    "SELECT 'a FROM b' AS x, [col name] FROM [my table] -- trailing FROM\nWHERE y = 'it''s'",
    'SELECT a FROM t1, t2, dbo.t3 x',
    'SELECT * FROM dbo.t x WITH (NOLOCK) JOIN t2 y ON y.a = x.a',
  ]
  for (const s of zeroErr) ok(errorCount(s) === 0, `零错误 ${JSON.stringify(s.slice(0, 50))}`)

  const bounded = [
    ['SELECT * FROM dbo.', 1],       // 尾点 ⚠（成员位信号）
    ['FROM dbo.Or', 1],              // 缺 SELECT 恢复 ⚠
    ['SELECT a FROM t1 WHERE b IN (SELECT x FROM t2 WHERE t2.', 1],
    ['SELECT a FROM t1 UNION (SELECT b FROM t2 WHERE b.', 1],
  ]
  for (const [s, n] of bounded) ok(errorCount(s) === n, `有界错误 ${JSON.stringify(s.slice(0, 40))} = ${n}`)
}

// ── 2. 作用域层：帧链 / UNION 隔离 / CTE / 派生表 / 孤儿 ──
console.log('■ 作用域层')
{
  eq(brief(scopeOf('SELECT * FROM dbo.Orders o JOIN Customers c ON c.Id = o.CustId WHERE o.')),
    [{ a: 'o', s: 'dbo', t: 'Orders', k: 'table' }, { a: 'c', s: null, t: 'Customers', k: 'table' }], 'JOIN 双表别名')
  eq(brief(scopeOf('SELECT * FROM t1, t2, dbo.t3 x WHERE x.')),
    [{ a: 't1', s: null, t: 't1', k: 'table' }, { a: 't2', s: null, t: 't2', k: 'table' }, { a: 'x', s: 'dbo', t: 't3', k: 'table' }], '逗号多表')
  // CTE：引用项（kind=table）与定义项（kind=cte）并存；显式列清单
  {
    const m = scopeOf('WITH cte (a, b) AS (SELECT x, y FROM t1) SELECT * FROM cte x JOIN t2 y ON y.id = x.id WHERE x.')
    eq(brief(m), [{ a: 'x', s: null, t: 'cte', k: 'cte', cols: ['a', 'b'] }, { a: 'y', s: null, t: 't2', k: 'table' }, { a: 'cte', s: null, t: 'cte', k: 'cte', cols: ['a', 'b'] }], 'CTE 显式列+引用项并存（引用项实例化为 cte）')
  }
  // CTE 输出列：别名优先（SELECT x AS y → y）
  {
    const m = scopeOf('WITH c AS (SELECT x AS y, z FROM t1) SELECT * FROM c WHERE c.')
    const cte = m.tables.find((t) => t.kind === 'cte')
    eq(cte.columns, ['y', 'z'], 'CTE 输出列别名优先')
  }
  // SELECT * CTE：columnsKnown=false + 体内表兜底列源
  {
    const m = scopeOf('WITH c AS (SELECT * FROM big) SELECT * FROM c WHERE c.')
    ok(m.tables.some((t) => t.kind === 'cte' && !t.columnsKnown), 'SELECT * CTE known=false')
    ok(m.tables.some((t) => t.table === 'big' && t.kind === 'table'), 'SELECT * CTE 帧内表兜底')
  }
  // 派生表自备列 + 反向不泄
  {
    const m = scopeOf('SELECT * FROM (SELECT a, b FROM t1) d JOIN t2 e ON e.a = d.a WHERE d.')
    eq(brief(m), [{ a: 'd', s: null, t: 'd', k: 'derived', cols: ['a', 'b'] }, { a: 'e', s: null, t: 't2', k: 'table' }], '派生表自备列；t1 不泄外层')
  }
  // 组合派生表 z 别名 + 内层不泄
  {
    const m = scopeOf('SELECT * FROM ((SELECT a FROM t1) x JOIN (SELECT b FROM t2) y) z WHERE z.')
    const z = m.tables.find((t) => t.alias === 'z')
    ok(z && z.kind === 'derived', '组合派生表 z 登记')
    ok(m.tables.some((t) => t.table === 't1' && t.kind === 'table'), '组合派生表列未知→内层表兜底列源（承重墙对齐）')
  }
  // UNION 对侧隔离（金标准 UnionSides）
  eq(brief(scopeOf('SELECT x FROM dbo.A a UNION SELECT y FROM dbo.B b WHERE b.')),
    [{ a: 'b', s: 'dbo', t: 'B', k: 'table' }], 'UNION 对侧不串')
  eq(brief(scopeOf('SELECT a FROM t1 UNION SELECT b FROM t2 UNION SELECT c FROM t3 WHERE c.')),
    [{ a: 't3', s: null, t: 't3', k: 'table' }], '三层 UNION 末侧')
  {
    const text = 'SELECT a FROM t1 WHERE a. UNION SELECT b FROM t2'
    const m = scopeOf(text, text.length - text.indexOf('UNION'))
    ok(m.tables.every((x) => x.table === 't1'), 'UNION 左侧位不见右表')
  }
  // 嵌套帧：内层 + 外层可见
  eq(brief(scopeOf('SELECT a FROM t1 WHERE b IN (SELECT x FROM t2 WHERE t2.')),
    [{ a: 't2', s: null, t: 't2', k: 'table' }, { a: 't1', s: null, t: 't1', k: 'table' }], '嵌套子查询帧链')
  // UPDATE…FROM / DELETE 双 FROM：孤儿 FROM 表
  eq(brief(scopeOf('UPDATE t2 SET a = b. FROM dbo.T2 t2 WHERE t2.')),
    [{ a: 't2', s: 'dbo', t: 'T2', k: 'table' }, { a: 't2', s: null, t: 't2', k: 'table' }], 'UPDATE FROM 孤儿（实表在前）')
  {
    const m = scopeOf('DELETE FROM t1 FROM dbo.T2 t2 WHERE t2.')
    ok(m.tables.some((t) => t.table === 'T2' && t.schema === 'dbo' && t.alias === 't2'), 'DELETE 双 FROM 表可见')
    ok(!m.caretInFrame, 'DELETE 无帧')
  }
  // INSERT…SELECT：光标在 SELECT 帧内目标不可见（best==null 口径）
  {
    const m = scopeOf('INSERT INTO tgt (a, b) SELECT a, b FROM src WHERE a.')
    ok(m.caretInFrame, 'INSERT SELECT 帧内')
    ok(!m.tables.some((t) => t.table === 'tgt'), '目标表帧内不可见')
  }
  // TVF 双形态
  {
    const m = scopeOf('SELECT * FROM t1 CROSS APPLY dbo.fn(a) fa WHERE fa.')
    const fa = m.tables.find((t) => t.alias === 'fa')
    ok(fa && fa.kind === 'tvf' && fa.table === 'fn' && fa.schema === 'dbo', 'APPLY TVF')
  }
  {
    const m = scopeOf('SELECT * FROM dbo.fn(1) f WHERE f.')
    const f = m.tables.find((t) => t.alias === 'f')
    ok(f && f.kind === 'tvf', 'FROM 位 TVF')
  }
  // VALUES 表
  {
    const m = scopeOf('SELECT * FROM (VALUES (1,2)) v(a, b) WHERE v.')
    const v = m.tables.find((t) => t.alias === 'v')
    ok(v && v.kind === 'values' && v.columnsKnown && v.columns.join() === 'a,b', 'VALUES 自备列')
  }
  // 语句间兜底帧（金标准 CaretBetweenStatements）
  {
    const m = scopeOf('SELECT * FROM dbo.A a\n', 0)
    ok(m && !m.caretInFrame && m.tables.some((t) => t.table === 'A'), '语句间取前语句帧')
  }
  // 语句间光标本批贫瘠 → B 择优接管（择优测试）
  {
    const text = 'SELECT x FROM prevA p\nSELECT y FROM curB c WHERE c.'
    const info = parseAt(text, text.length)
    const mA = scopeFromTree(info)
    ok(mA.tables.some((t) => t.table === 'curB'), '第二句光标只见本句表（批内语句隔离）')
  }
  // 批界：GO 后新批
  {
    const text = 'SELECT a FROM t1\nGO\nSELECT b FROM t2 WHERE b.'
    const info = parseAt(text, text.length)
    const m = scopeFromTree(info)
    ok(m.tables.length === 1 && m.tables[0].table === 't2', 'GO 分批：只见本批表')
    eq(batchAt(text, text.length).batchStart, 19, 'GO 批起点')
  }
  // 三段名 db 字段
  {
    const m = scopeOf('SELECT * FROM tpsHYHR.dbo.Employee e WHERE e.')
    const e = m.tables.find((t) => t.alias === 'e')
    ok(e && e.db === 'tpsHYHR' && e.schema === 'dbo', '三段名 db 采集')
  }
  // 表变量/@t 与 #tmp
  {
    const m = scopeOf('SELECT * FROM @tv v, #tmp h WHERE v.')
    ok(m.tables.some((t) => t.table === '@tv' && t.alias === 'v'), '表变量行源')
    ok(m.tables.some((t) => t.table === '#tmp'), '临时表行源')
  }
}

// ── 3. 成员位 / classifyTree ──
console.log('■ 成员位')
{
  const c1 = classifyOf('SELECT * FROM dbo.Orders o WHERE o.')
  eq({ mode: c1?.mode, qualifier: c1?.qualifier, prefix: c1?.prefix }, { mode: 'member', qualifier: 'o', prefix: '' }, '尾点成员位 o.')
  const c2 = classifyOf('SELECT * FROM dbo.')
  eq(c2?.qualifier, 'dbo', 'dbo. 尾点')
  const c3 = classifyOf('SELECT * FROM dbo.Or')
  eq({ mode: c3?.mode, qualifier: c3?.qualifier, prefix: c3?.prefix }, { mode: 'member', qualifier: 'dbo', prefix: 'Or' }, 'dbo.Or 续打')
  const c4 = classifyOf('SELECT o.OrderId, c.Nam')
  eq({ mode: c4?.mode, qualifier: c4?.qualifier, prefix: c4?.prefix }, { mode: 'member', qualifier: 'c', prefix: 'Nam' }, 'sink 点链续打')
  const c5 = classifyOf('SELECT a FROM t1 WHERE x = 1 AND y.')
  eq(c5?.qualifier, 'y', '小写 sink 尾点')
  const c6 = classifyOf('FROM dbo.Or', 6)
  eq(c6, null, '空词根 → null')
  const c7 = classifyOf('UPDATE t SET a = b.')
  eq(c7?.qualifier, 'b', 'UPDATE SET 尾点')
  const c8 = classifyOf('EXEC dbo.usp_Get @p=1', 9)
  eq({ mode: c8?.mode, qualifier: c8?.qualifier, prefix: c8?.prefix }, { mode: 'member', qualifier: 'dbo', prefix: 'usp' }, 'EXEC 成员位（词中 clamp）')
  const c9 = classifyOf('SELECT * FROM t1 WITH (NOLOC')
  eq(c9?.mode, 'tableHint', '表提示位')
  const c10 = classifyOf('SELECT * FROM t1 JOIN t2 ON ')
  eq(classifyOf('SELECT * FROM t1 JOIN t2 ON o').mode, 'joinOn', 'joinOn 首词')
  const c11 = classifyOf('INSERT INTO tg')
  eq(c11?.mode, 'objectAfterFrom', 'INSERT 目标位')
  const c12 = classifyOf('select * from dbo.[my table] x where x.')
  eq(c12?.qualifier, 'x', '括号名表源别名成员位')
  eq(classifyOf('SELECT a FROM t WHERE [dbo].')?.qualifier, 'dbo', '括号名限定词剥引号（增强）')
  const c13 = classifyOf('SELECT a FROM t1 WHERE x')
  eq({ mode: c13?.mode, prefix: c13?.prefix }, { mode: 'general', prefix: 'x' }, 'general 词根')
}

// ── 4. gate 等价性（H 组）：gateFromTree ?? allowedAt === allowedAt ──
console.log('■ gate 等价性')
{
  const cases = [
    // [text, caret, label] —— 覆盖 B 的各门位 + 树不可达（委托）位
    ['SELECT a FROM t1 WHERE x = 1 AND w', 30, 'WHERE 谓词'],
    ['SELECT a FROM t1 WHERE x = 1 AND w', 29, 'WHERE 谓词词首'],
    ['SELECT * FROM [db].[sch].[tbl] x W', 35, '括号名表源完整（计数漂移位）'],
    ['SELECT * FROM [a].[b] x WITH(NOLOCK) W', 38, '括号名+提示'],
    ['SELECT * FROM dbo.Orders o JOIN c ON c.Id = o.Id W', 50, 'ON 后'],
    ['SELECT a FROM t GROUP BY x W', 27, 'GROUP BY 后'],
    ['SELECT a FROM t ORDER BY 1 W', 26, 'ORDER BY 后'],
    ['SELECT a FROM t WHERE x = (SELECT 1) AND W', 39, '嵌套括号 WHERE'],
    ['SELECT a W', 8, 'SELECT 列表'],
    ['UPDATE t SET a = 1 W', 19, 'UPDATE SET（树委托 B）'],
    ['SELECT CASE WHEN x = 1 THEN a W', 32, 'CASE 区（树委托 B）'],
    // CASE 打字态（CaseExpr 被 ⚠ 顶替）：树门必须与 B 同口径给 CASE_START/CASE_EXPR，
    // 否则漏到外围 WHERE 门把 WHEN 滤掉（用户实录：`AND CASE WH` 零候选）
    ['SELECT a FROM t WHERE x = 1 AND CASE W', 38, 'CASE 后无 WHEN（等 WHEN）'],
    ['SELECT a FROM t WHERE x = 1 AND CASE WHEN W', 43, 'CASE WHEN 后'],
    ['SELECT a FROM t WHERE x = 1 AND CASE WHEN y = 1 THEN 1 W', 56, 'CASE THEN 后'],
    ['SELECT a FROM t WHERE x = 1 AND CASE WHEN y = 1 THEN 1 ELSE 2 END W', 67, 'CASE 闭合后（谓词尾）'],
    ['SELECT a FROM t; SELECT b W', 25, '分号后新句（树委托 B）'],
    ['SELECT a FROM t ORDER BY a DESC, 2 W', 35, 'ORDER BY 多列'],
  ]
  for (const [text, caretPos, label] of cases) {
    const info = parseAt(text, caretPos)
    let treeGate = null
    try { treeGate = gateFromTree(info) } catch { treeGate = 'ERR' }
    const bGate = allowedAt(text, caretPos)
    const finalGate = (treeGate === null || treeGate === 'ERR') ? bGate : treeGate
    ok(finalGate === bGate, `gate 等价 ${label}`)
  }
}

// ── 5. Score 择优 ──
console.log('■ Score 择优')
{
  const mA = { tables: [{ alias: 'a', schema: null, table: 't1', kind: 'table' }], caretInFrame: true, errors: 0 }
  eq(scoreScope(mA), 4 + 2 + 1, '零错误帧内单表')
  const mB = { tables: [{ alias: 'a', schema: null, table: 't1', kind: 'table' }], caretInFrame: false, errors: -1 }
  eq(scoreScope(mB), 1, 'B 包装上限基础分')
  eq(pickScope(mA, mB), mA, 'A 帧内胜 B')
  eq(pickScope(null, mB), mB, 'A null → B')
  // 纯 CTE 贫瘠 A（零错误档不生效=0+0+1）与 B 单表（0+0+1）并列 → 先注册的 A 胜
  {
    const pureCte = { tables: [{ alias: 'x', schema: null, table: 'y', kind: 'cte' }], caretInFrame: false, errors: 0 }
    const bOne = { tables: [{ alias: 'a', schema: null, table: 't1', kind: 'table' }], caretInFrame: false, errors: -1 }
    eq(scoreScope(pureCte), 1, '纯 CTE 零错误档不生效')
    eq(pickScope(pureCte, bOne), pureCte, '并列先注册（A）胜')
  }
}

// ── 6. 性能预算 ──
console.log('■ 性能')
{
  const mk = (n) => {
    const parts = []
    for (let i = 0; i < n; i++) {
      parts.push(`SELECT col_a${i}, col_b${i} AS bx${i}, COUNT(*) FROM dbo.Table${i} t${i} WITH (NOLOCK) LEFT JOIN dbo.Ref${i} r${i} ON r${i}.id = t${i}.id WHERE t${i}.x = ${i} AND CASE WHEN t${i}.y > 0 THEN 1 ELSE 2 END = 1 ORDER BY col_a${i}, col_b${i}`)
    }
    return parts.join('\nUNION ALL\n')
  }
  for (const [kb, budgetMs] of [[10, 12], [50, 60]]) {
    const text = mk(kb)   // 每句 ~500B → 总量 ~kb KB
    const t0 = performance.now()
    const tree = parser.parse(text)
    const ms = performance.now() - t0
    ok(tree.length === text.length && ms < budgetMs, `${kb} 单位批解析 ${ms.toFixed(1)}ms < ${budgetMs}ms`)
  }
}

// ── 7. 集成模拟：makeCompletionSource 端到端（stub catalog） ──
console.log('■ 集成模拟')
{
  const catalog = {
    objects: [
      { schema_name: 'dbo', name: 'Orders', kind: 'table' },
      { schema_name: 'dbo', name: 'Customers', kind: 'table' },
      { schema_name: 'dbo', name: 'usp_Get', kind: 'proc' },
    ],
    columnsOf: async (schema, table) => {
      const cols = {
        Orders: [
          { name: 'Id', type_name: 'int', max_length: 4, is_nullable: false, is_identity: true, is_primary_key: true },
          { name: 'CustId', type_name: 'int', max_length: 4, is_nullable: true, is_identity: false, is_primary_key: false },
          { name: 'Status', type_name: 'nvarchar', max_length: 20, is_nullable: true, is_identity: false, is_primary_key: false },
        ],
        Customers: [
          { name: 'Id', type_name: 'int', max_length: 4, is_nullable: false, is_identity: false, is_primary_key: true },
          { name: 'Name', type_name: 'nvarchar', max_length: 50, is_nullable: true, is_identity: false, is_primary_key: false },
        ],
      }
      return cols[table] ?? []
    },
  }
  const src = makeCompletionSource(catalog)
  const run = async (text, caretFromEnd = 0, explicit = false) => {
    const caret = text.length - caretFromEnd
    return src({ state: { sliceDoc: (f, t) => text.slice(f, t), doc: { length: text.length } }, pos: caret, explicit })
  }
  const labels = (r) => (r?.options ?? []).map((o) => o.label)

  // 别名成员位 → 目录列（异步）
  {
    const r = await run('SELECT * FROM dbo.Orders o WHERE o.')
    const ls = labels(r)
    ok(ls.includes('Id') && ls.includes('CustId') && ls.includes('Status'), `别名列 o. → ${ls.slice(0, 6)}`)
  }
  // CTE 自备列（同步，不拉库）
  {
    const r = await run('WITH cte (a, b) AS (SELECT x, y FROM t1) SELECT * FROM cte WHERE cte.')
    const ls = labels(r)
    ok(ls.includes('a') && ls.includes('b'), `CTE 自备列 cte. → ${ls.slice(0, 6)}`)
  }
  // CTE 带别名引用，光标在 FROM 之前的 SELECT 列表（SSMS 常规写法）
  {
    const text = ';WITH abc as (\n  SELECT a.fGoodsCode as gd,a.fGoodsName as gn \n  FROM t_BOMM_GoodsMst a WITH(NOLOCK)\n  WHERE a.fGoodsName = \'RH27\'\n)\nSELECT z.\nFROM abc z'
    const r = await run(text, '\nFROM abc z'.length)
    const ls = labels(r)
    ok(ls.includes('gd') && ls.includes('gn'), `CTE 别名引用 z. → ${ls.slice(0, 6)}`)
  }
  // 派生表自备列
  {
    const r = await run('SELECT * FROM (SELECT a, b FROM t1) d WHERE d.')
    ok(labels(r).includes('a') && labels(r).includes('b'), '派生表自备列')
  }
  // UNION 对侧隔离（集成层）
  {
    const r = await run('SELECT x FROM dbo.Orders o UNION SELECT y FROM dbo.Customers c WHERE c.')
    const ls = labels(r)
    ok(ls.includes('Id') && ls.includes('Name') && !ls.includes('CustId'), 'UNION 对侧只出 Customers 列')
  }
  // CTE 名进对象候选
  {
    const r = await run('WITH mycte AS (SELECT 1 AS x) SELECT * FROM my')
    ok(labels(r).includes('mycte'), 'CTE 名对象候选')
  }
  // EXEC 位只出过程
  {
    const r = await run('EXEC usp_')
    const ls = labels(r)
    ok(ls.includes('usp_Get') && !ls.includes('Orders'), 'EXEC 位只出过程')
  }
  // schema 成员位
  {
    const r = await run('SELECT * FROM dbo.')
    ok(labels(r).includes('Orders') && labels(r).includes('Customers'), 'schema 成员位对象')
  }
  // 串内不弹
  {
    const r = await run("SELECT 'abc WHERE ' FROM t WHERE col = 'val")
    ok(r === null, '串内不弹')
  }
  // 行注释内不弹
  {
    const r = await run('SELECT a FROM t -- comment here')
    ok(r === null, '行注释内不弹')
  }
  // explicit 空位强弹关键字
  {
    const r = await run('SELECT a FROM t WHERE ', 0, true)
    ok(labels(r).includes('AND') || labels(r).length > 0, 'explicit 强弹')
  }
  // general 位门控（WHERE 后 AND/OR 而非 FROM）
  {
    const r = await run('SELECT a FROM t WHERE x = 1 A')
    const ls = labels(r)
    ok(ls.includes('AND'), 'WHERE 位 AND')
    ok(!ls.includes('DISTINCT'), 'WHERE 位不出 SELECT 区词')
  }
  // 隐式语句边界（无分号）：上一条 WHERE 写完另起一行敲 SEl → SELECT（用户实录）
  {
    const text = 'SELECT *\nFROM t_BOMM_GoodsMst a WITH(NOLOCK)\nINNER JOIN t_BOMM_GoodsMst b WITH(NOLOCK) ON a.fGoodsID = b.fGoodsID\nWHERE a.fGoodsID = 123 \nSEl'
    const ls = labels(await run(text))
    ok(ls.includes('SELECT'), `隐式语句边界 SEl → SELECT（${ls.slice(0, 4)}）`)
    ok(!labels(await run(text)).includes('WHEN'), '隐式语句边界不泄 CASE 词')
  }
  // 前文未写完（连接词/运算符收尾）不并出语句起始词
  {
    const andLs = labels(await run('SELECT a FROM t WHERE x = 1 AND\nSEl'))
    ok(!andLs.includes('SELECT'), `AND 收尾不并出 SELECT（${andLs.slice(0, 4)}）`)
    const opLs = labels(await run('SELECT a FROM t WHERE x = SEl'))
    ok(!opLs.includes('SELECT'), `运算符后不并出 SELECT（${opLs.slice(0, 4)}）`)
  }
}

console.log('■ lint 整词范围')
{
  const cases = [
    ['FROM dbo.Orders', 'FROM'],
    ['WITH example SELECT 1', 'SELECT'],
    ['WITH example AS SELECT 1', 'SELECT'],
    ['SELECT * FROM 123abc', '123abc'],
    ['SELECT * FROM 123中文名', '123中文名'],
    ['SELECT * FROM 123_@$#name', '123_@$#name'],
    ['SELECT * FROM 123abc.def', '123abc'],
    ['SELECT * FROM 123abc,other', '123abc'],
    ['SELECT * FROM 123abc other', '123abc'],
    ['SELECT * FROM', 'FROM'],
    ['SELECT * FROM dbo.', '.'],
    ['SELECT * FROM t JOIN', 'JOIN'],
    ['SELECT 1;\nWITH example AS SELECT 1', 'SELECT'],
    ['SELECT 1\nGO\nWITH example AS SELECT 1', 'SELECT'],
    ['SELECT * FROM 123abc\nGO\nSELECT 1', '123abc'],
  ]
  for (const [text, word] of cases) {
    const diags = syntaxDiagnostics(text, -1)
    const from = text.lastIndexOf(word)
    eq(diags.map((d) => [d.from, d.to]), [[from, from + word.length]], `整词红线 ${JSON.stringify(text)}`)
    ok(diags.every((d) => d.from >= 0 && d.from < d.to && d.to <= text.length), '诊断范围不越出文档')
  }
  eq(syntaxDiagnostics('WITH example AS SELECT 1', 19), [], '光标位于错误单词中间时不报错')
  eq(syntaxDiagnostics('SELECT * FROM', 13), [], '输入中的文档末尾不报错')
  eq(syntaxDiagnostics('SELECT * FROM dbo.Orders', -1), [], '合法语句无语法红线')
  eq(syntaxDiagnostics('', -1), [], '空文档无语法红线')
}

console.log('■ lint 严格表达式/谓词通道（文法 v5：严格谓词/赋值在树上直接成 ⚠）')
{
  // 用户案例：WHEREa 关键字粘连（WHERE 子句未启动 → 语句级 ⚠，词级起点 + 补空格建议）
  const user = `SELECT a.*
FROM t_BOMM_goodsMst a WITH (NOLOCK)
INNER JOIN t_COPD_OrdItem b WITH (NOLOCK)
    ON b.fGoodsID = a.fGoodsID INNER JOIN t_COPD_OrdMst c WITH (NOLOCK)
    ON c.fOrdNo = b.fOrdNo
WHEREa c.fCOrdNo = 'RH26-001' and 1>2>2`
  const ds = syntaxDiagnostics(user, -1)
  eq(ds.length, 1, `用户案例只报根因一处（连带抑制，got ${ds.length}）`)
  const wa = ds.find((d) => d.from === user.indexOf('WHEREa'))
  ok(wa, '粘连词 WHEREa 起点红线')
  ok(wa && wa.message.includes('WHERE a'), '粘连词消息给出补空格建议')
  ok(wa && wa.message.includes('连带'), '连带计数入消息')
  // 粘连词豁免光标抑制：光标停在 WHEREa 词上/文末都仍报（非打字中间态）
  const dsCaretOn = syntaxDiagnostics(user, user.indexOf('WHEREa') + 3)
  ok(dsCaretOn.some((d) => d.from === user.indexOf('WHEREa')), '光标停在粘连词上仍报')
  const dsCaretEnd = syntaxDiagnostics(user, user.length)
  ok(dsCaretEnd.some((d) => d.from === user.indexOf('WHEREa')), '光标在文末仍报粘连词')
  // 非粘连的区末残缺仍受光标抑制（打字中间态）
  eq(syntaxDiagnostics('SELECT * FROM t WHERE a =', 'SELECT * FROM t WHERE a ='.length), [], '区末残缺（光标在末尾）不报')

  const sinkCases = [
    ['SELECT * FROM t WHERE x = 1 ANDa y = 2', 'ANDa'],
    ['UPDATE t SET a = 1 b = 2', 'b = 2'],
    ['DELETE FROM t WHERE a = 1 b = 2', 'b = 2'],
    ['MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET a = 1 b = 2', 'b = 2'],
    ['SELECT * FROM t WHERE a = 1 AND 2 = 3 = 4', '= 4'],
    ['SELECT * FROM t WHERE 1>2>2', '>2'],
    ['SELECT * FROM t WHERE a BETWEEN 1 2', '2'],
    ['SELECT * FROM t WHERE a IN 1', '1'],
    ['UPDATE t SET a 1', '1'],
  ]
  for (const [text, word] of sinkCases) {
    const diags = syntaxDiagnostics(text, -1)
    const from = text.lastIndexOf(word)
    ok(diags.some((d) => d.from <= from + word.length && d.to >= from), `严格表达式红线 ${JSON.stringify(word)} @ ${JSON.stringify(text.slice(0, 40))}`)
  }

  // 区末残缺：光标不在末尾才报（打字中间态抑制；零宽 ⚠ 扩到词级）
  ok(syntaxDiagnostics('SELECT * FROM t WHERE a =', -1).length > 0, '区末残缺（光标不在）报')
  eq(syntaxDiagnostics('SELECT * FROM t WHERE a =', 'SELECT * FROM t WHERE a ='.length), [], '区末残缺（光标在末尾）不报')
  ok(syntaxDiagnostics('SELECT * FROM t WHERE a = 1 AND', -1).length > 0, 'AND 后残缺（光标不在）报')

  const sinkOk = [
    'SELECT * FROM t WHERE a IS NOT NULL AND b IN (1, 2)',
    'SELECT * FROM t WHERE a BETWEEN 1 AND 2',
    'SELECT * FROM t JOIN u ON t.id = u.id AND t.x = u.x',
    'UPDATE t SET a = 1, b = 2 WHERE id = 3',
    'SELECT * FROM t WHERE NOT EXISTS (SELECT 1 FROM u WHERE u.id = t.id)',
    "SELECT * FROM t WHERE a = N'x' AND b = 1e5 AND c = 0x1F",
    'SELECT * FROM t WHERE a >= 1 AND b <= 2',
    'MERGE INTO t USING s ON t.id = s.id AND t.k = s.k WHEN MATCHED THEN UPDATE SET a = 1',
    "SELECT * FROM t WHERE a = b AT TIME ZONE 'UTC'",
    'SELECT * FROM t WHERE (a = 1) OR (b = 2)',
    'UPDATE #t SET fShow = 0 WHERE CURRENT OF cur_x',
    'SELECT * FROM t GROUP BY a HAVING count(distinct a.b) > 1',
    'SELECT * FROM t WHERE a = (SELECT MAX(x) FROM u)',
    'SELECT * FROM t WHERE CAST(a AS int) = 1',
    'SELECT * FROM t WHERE a = CASE WHEN b = 1 THEN 2 ELSE 3 END',
    'UPDATE t SET @x += 1, b = b + 1',
    // 表达式层新增覆盖（TSql160.g 移植形态）
    "SELECT * FROM t WHERE a LIKE 'x%' ESCAPE '!'",
    'SELECT * FROM t WHERE a IS NOT DISTINCT FROM b',
    'SELECT * FROM t WHERE x = ALL (SELECT id FROM u)',
    'SELECT DISTINCT a FROM t WHERE value = 1 AND [at] > 2',
    'SELECT CASE WHEN x THEN 1 END FROM t',
    'IF @x IS NULL AND @y IN (1, 2) SELECT 1',
    'MERGE INTO t USING s ON t.id = s.id WHEN NOT MATCHED THEN INSERT (id) VALUES (1);',
  ]
  for (const text of sinkOk) eq(syntaxDiagnostics(text, -1), [], `严格表达式无误报 ${JSON.stringify(text.slice(0, 50))}`)
}

console.log('■ lint 列级校验（catalog 就绪、高置信度口径）')
{
  const catalog = {
    objects: [
      { schema_name: 'dbo', name: 'T', kind: 'table' },
      { schema_name: 'dbo', name: 'Orders', kind: 'table' },
      { schema_name: 'dbo', name: 'Dup', kind: 'table' },
      { schema_name: 'sales', name: 'Dup', kind: 'table' },   // 同名多 schema → 裸名不猜
    ],
    columnsOf: async (schema, table) => {
      if (schema !== 'dbo') return []   // 非 dbo schema 一律未知（sales.T 等）→ 豁免
      const cols = {
        T: [{ name: 'Id' }, { name: 'Name' }, { name: 'Status' }],
        Orders: [{ name: 'Id' }, { name: 'CustId' }],
      }
      return cols[table] ?? []
    },
  }
  const col = (text, caret = -1) => columnDiagnostics(text, catalog, caret)
  const msgs = async (text) => (await col(text)).map((d) => d.message)

  // 用户案例：裸列不存在 → 红线
  eq((await msgs('select cola from T')).length, 1, '裸列未知 cola → 红线')
  ok((await msgs('select cola from T'))[0]?.includes('未知列 "cola"'), '消息含列名')
  // 已知列（大小写不敏感）
  eq(await col('select Id from T'), [], '裸列已知')
  eq(await col('select id, name, status from T'), [], '大小写不敏感多列')
  // 限定列
  ok((await msgs('select t.colX from T t'))[0]?.includes('colX'), '限定列未知')
  eq(await col('select t.Id, t.Name from T t'), [], '限定列已知')
  eq(await col('select dbo.Id from dbo.T'), [], 'schema 限定列已知')
  ok((await msgs('select dbo.colX from dbo.T'))[0]?.includes('dbo.T'), 'schema 列未知报表名')
  // 限定词不可解析 → 列通道不插手（别名警告归 semanticDiagnostics）
  eq(await col('select x.colX from T'), [], '未知限定词不查列')
  // 多表 join：裸列不猜归属；限定列照查
  eq(await col('select colX from T t1 join Orders t2 on t1.Id = t2.Id'), [], 'join 裸列不查')
  eq((await msgs('select t1.colX from T t1 join Orders t2 on t1.Id = t2.Id')).length, 1, 'join 限定列照查')
  // CTE 自备列（遮蔽语义）
  ok((await msgs('with c (a) as (select 1 as a) select b from c'))[0]?.includes('未知列 "b"'), 'CTE 自备列查未知')
  eq(await col('with c (a) as (select 1 as a) select a from c'), [], 'CTE 已知列')
  // 派生表自备列
  eq((await msgs('select d.b from (select 1 as a) d')).length, 1, '派生表自备列查未知')
  eq(await col('select d.a from (select 1 as a) d'), [], '派生表已知列')
  // 未知表/跨库/同名多 schema → 豁免
  eq(await col('select colX from NoSuchTable'), [], '未知表豁免')
  eq(await col('select colX from otherdb.dbo.T'), [], '跨库豁免')
  eq(await col('select colX from sales.T'), [], 'schema 无列清单豁免')
  eq(await col('select colX from Dup'), [], '裸名同名多 schema 豁免')
  // 别名豁免（隐式别名/AS 别名/函数形态）
  eq(await col('select Id cnt from T'), [], '隐式别名不查')
  eq(await col('select Id as cnt from T'), [], 'AS 别名不查')
  eq(await col('select count(*) as cnt from T'), [], '函数形态不查')
  eq(await col('select Name + Status total from T'), [], '表达式后隐式别名不查')
  // 严格区裸列（单表帧）+ UPDATE SET
  eq((await msgs('select Id from T where colX = 1')).length, 1, 'WHERE 裸列未知')
  eq(await col('select Id from T where Status = 1'), [], 'WHERE 裸列已知')
  eq((await msgs('update T set colX = 1')).length, 1, 'SET 目标未知')
  eq(await col('update T set Id = 1'), [], 'SET 目标已知')
  eq((await msgs('update T set Id = 1 where colX = 2')).length, 1, 'UPDATE WHERE 裸列未知')
  // 尾点打字态豁免
  eq(await col('select Id from T where d.'), [], '尾点打字态豁免')
  eq(await col('select Id from T t where t.'), [], '限定尾点豁免')
  // 无 catalog → 不查
  eq(await columnDiagnostics('select cola from T', null), [], '无 catalog 不查')
  // 光标紧邻抑制（光标在词上不闪；远处照报）
  eq(await col('select cola from T', 9), [], '光标在词上抑制')
  eq((await col('select cola from T', 9)).length, 0, '光标在词上抑制（复核）')
  eq((await col('select cola from T', -1)).length, 1, '无光标照报')
}

console.log('■ CTE 引用实例化（FROM abc z 的 z 透传自备列）+ 别名 CTE 列校验')
{
  // 补全：别名 CTE 成员位（用户案例：z. 出 gd/gn）
  const catalog = {
    objects: [{ schema_name: 'dbo', name: 't_BOMM_GoodsMst', kind: 'table' }],
    columnsOf: async (s, t) => ({ t_BOMM_GoodsMst: [{ name: 'fGoodsCode' }, { name: 'fGoodsName' }] })[t] ?? [],
  }
  const src = makeCompletionSource(catalog)
  const run = async (text, pos) => {
    const r = await src({ state: { sliceDoc: (f, t) => text.slice(f, t), doc: { length: text.length } }, pos })
    return (r?.options ?? []).map((o) => o.label)
  }
  const head = `;WITH abc as (
  SELECT a.fGoodsCode as gd,a.fGoodsName as gn
  FROM t_BOMM_GoodsMst a WITH(NOLOCK)
  WHERE a.fGoodsName = 'RH27'
)`
  eq(await run(head + '\nSELECT z.\nFROM abc z', head.length + 10), ['gd', 'gn'], '别名 CTE z. 出自备列')
  eq(await run(head + '\nSELECT z.\nFROM ABC z', head.length + 10), ['gd', 'gn'], '引用大小写不敏感')
  eq(await run('SELECT 1;' + head + '\nSELECT z.\nFROM abc z', 'SELECT 1;'.length + head.length + 10), ['gd', 'gn'], '前有其他语句')
  eq(await run(head + '\n\nSELECT z.\nFROM abc z', head.length + 11), ['gd', 'gn'], '空行隔开不破批')
  // WITH 包裹的 DML（orphan 路径 CTE 可见）
  const upd = head + '\nUPDATE z SET gn = 1 FROM abc z WHERE z.g'
  eq(await run(upd, upd.length), ['gd', 'gn'], 'WITH 包裹 UPDATE 的 z. 出自备列')
  // 列级校验：别名 CTE 引用
  const colCatalog = { objects: [], columnsOf: async () => [] }
  const col = (text) => columnDiagnostics(text, colCatalog, -1)
  eq((await col('WITH abc (gd) AS (SELECT 1 AS gd) SELECT z.colX FROM abc z')).length, 1, '别名 CTE 未知列 → 红线')
  eq(await col('WITH abc (gd) AS (SELECT 1 AS gd) SELECT z.gd FROM abc z'), [], '别名 CTE 已知列')
  eq(await col('WITH abc (gd) AS (SELECT 1 AS gd) SELECT dbo.colX FROM dbo.abc'), [], 'schema 限定不受 CTE 遮蔽')
  eq((await col(head + '\nUPDATE z SET colX = 1 FROM abc z WHERE z.gd = 1')).length, 1, 'WITH 包裹 UPDATE 的别名 CTE 未知列')
}

console.log(`\n${passed} 通过, ${failed} 失败`)
process.exit(failed ? 1 : 0)
