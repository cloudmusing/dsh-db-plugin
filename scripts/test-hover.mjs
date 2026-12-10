// 悬停卡片回归（LegacySQL SqlHoverModel 移植）：词定位 / 卡片结构 / 目录补料 / 跨库门槛。
// 运行：node scripts/test-hover.mjs

import assert from 'node:assert'
import { buildHoverCard, hoverCardText, hoverMetadataRefresh, insideStringOrComment } from '../src/client/hover.js'

let passed = 0
let failed = 0
function ok(cond, label) {
  if (cond) passed++
  else { failed++; console.error(`  ✗ ${label}`) }
}
function eq(a, b, label) {
  const good = JSON.stringify(a) === JSON.stringify(b)
  if (!good) { failed++; console.error(`  ✗ ${label}\n      got      ${JSON.stringify(a)}\n      expected ${JSON.stringify(b)}`) }
  else passed++
}

const ORDERS_COLS = [
  { name: 'Id', type: 'int', is_nullable: false, is_identity: true, is_primary_key: true, remarks: '订单号' },
  { name: 'CustId', type: 'int', is_nullable: true, is_primary_key: false },
  { name: 'Status', type: 'nvarchar(20)', is_nullable: true, default_definition: "('new')", Remarks: null },
]
const CUSTOMER_COLS = [
  { name: 'Id', type: 'int', is_nullable: false, is_primary_key: true },
  { name: 'Name', type: 'nvarchar(50)', is_nullable: true, remarks: '客户名' },
]

function makeCatalog(over = {}) {
  const calls = { columns: 0, params: 0, fks: 0, rows: 0 }
  const cat = {
    database: 'dc_system',
    connected: true,
    objects: [
      { schema_name: 'dbo', name: 'Orders', kind: 'table' },
      { schema_name: 'dbo', name: 'Customers', kind: 'table' },
      { schema_name: 'dbo', name: 'v_goods', kind: 'view' },
      { schema_name: 'dbo', name: 'usp_save', kind: 'proc' },
      { schema_name: 'dbo', name: 'fn_total', kind: 'func' },
      { schema_name: 'dbo', name: 'fn_goods', kind: 'tvf' },
      { schema_name: 'dbo', name: 'syn_alias', kind: 'synonym' },
    ],
    peekColumns(schema, table) {
      // 模拟真实缓存键：架构必须已解析（FROM 未带架构时悬停需自行补全）
      if (String(schema ?? '').toLowerCase() !== 'dbo') return undefined
      const t = String(table).toLowerCase()
      if (t === 'orders') return ORDERS_COLS
      if (t === 'customers') return CUSTOMER_COLS
      if (t === 'v_goods') return [{ name: 'GoodsID', type: 'int', is_nullable: false }]
      return undefined
    },
    async columnsOf() { calls.columns++; return [] },
    peekParameters(schema, name) {
      const n = String(name).toLowerCase()
      if (n === 'usp_save') return [{ name: '@id', type: 'int' }, { name: '@json', type: 'nvarchar(max)' }]
      if (n === 'fn_total') return [{ name: '@qty', type: 'int' }, { name: '', type: 'decimal(18,2)', ret: true }]
      if (n === 'fn_goods') return [{ name: '@typeId', type: 'int' }]
      return undefined
    },
    async parametersOf() { calls.params++; return [] },
    peekForeignKeys() {
      return [
        { schema_name: 'dbo', table_name: 'Orders', column_name: 'CustId', ref_schema_name: 'dbo', ref_table_name: 'Customers', ref_column_name: 'Id' },
        { schema_name: 'dbo', table_name: 'OrderLines', column_name: 'OrderId', ref_schema_name: 'dbo', ref_table_name: 'Orders', ref_column_name: 'Id' },
        { schema_name: 'dbo', table_name: 'Payments', column_name: 'OrderId', ref_schema_name: 'dbo', ref_table_name: 'Orders', ref_column_name: 'Id' },
      ]
    },
    async foreignKeysOf() { calls.fks++; return [] },
    peekRowEstimate(schema, table) {
      return String(table).toLowerCase() === 'orders' ? 123456 : undefined
    },
    async rowEstimateOf() { calls.rows++; return 0 },
    ...over,
  }
  return { cat, calls }
}

const cardAt = (text, marker, catalog, nth = 0) => {
  let i = -1
  for (let n = 0; n <= nth; n++) i = text.indexOf(marker, i + 1)
  return buildHoverCard(text, i + 1, catalog)
}
const fields = (card) => (card?.rows ?? []).filter((r) => r.kind === 'field').map((r) => [r.label, r.value])
const kinds = (card) => (card?.rows ?? []).map((r) => r.kind)

console.log('■ 悬停词与卡片类型')
{
  const { cat } = makeCatalog()
  const text = 'SELECT o.CustId FROM dbo.Orders o'
  const col = cardAt(text, 'CustId', cat)
  eq(col.kind, 'column', '限定列 → column 卡片')
  eq(col.title, 'dbo.Orders.CustId', '列卡片标题 schema.table.column')
  eq(col.subtitle, '列', '列卡片副标题')
  eq(col.sub, '别名 o → dbo.Orders', '列卡片别名注记')
  eq(fields(col), [['类型', 'int'], ['可空', 'NULL']], '列字段：类型/可空')

  const alias = cardAt(text, 'o.', cat)
  eq(alias.kind, 'alias', '别名 → alias 卡片')
  eq(alias.title, 'o', '别名卡片标题=别名')
  eq(alias.subtitle, '表别名', '别名卡片副标题')
  eq(alias.sub, 'o → dbo.Orders', '别名卡片指向')

  const tbl = cardAt(text, 'Orders', cat)
  eq(tbl.kind, 'object', '表名 → object 卡片')
  eq(tbl.title, 'dbo.Orders', '表卡片标题')
  eq(tbl.subtitle, '表', '表卡片副标题=表')
  eq(tbl.sub, '别名 o', '表卡片别名注记')
}

console.log('■ 表卡片行结构（列数→行数→主键→列→外键）')
{
  const { cat } = makeCatalog()
  const card = cardAt('SELECT * FROM dbo.Orders o', 'Orders', cat)
  eq(fields(card), [['列数', '3'], ['行数', '123,456（估算）'], ['主键', 'Id']], '字段顺序与行数估算插位')
  eq(kinds(card).slice(0, 4), ['field', 'field', 'field', 'section'], '列区段紧随字段')
  const colRows = card.rows.filter((r) => r.kind === 'column')
  eq(colRows.length, 3, '列表行数')
  eq([colRows[0].name, colRows[0].type, colRows[0].pk, colRows[0].identity, colRows[0].remark], ['Id', 'int', true, true, '订单号'], '列行徽标/备注')
  const fks = card.rows.filter((r) => r.kind === 'fk')
  eq(fks.map((r) => r.dir), ['out', 'in', 'in'], '外键箭头：own→ / 引用←')
  eq(fks[0].text, 'CustId → dbo.Customers.Id', '外键 out 文本')
  eq(fks[1].text, 'Id ← dbo.OrderLines.OrderId', '外键 in 文本')
  eq(card.rows.find((r) => r.kind === 'section' && r.text.startsWith('外键')).text, '外键（3）', '外键计数')
  ok(!card.need.columns && !card.need.rowEstimate && !card.need.foreignKeys, '缓存齐全时无补料标志')
}

console.log('■ 列卡片元数据（默认值/说明/徽标）')
{
  const { cat } = makeCatalog()
  const card = cardAt('SELECT o.Status FROM dbo.Orders o', 'Status', cat)
  eq(fields(card), [['类型', 'nvarchar(20)'], ['可空', 'NULL'], ['默认', "'new'"]], '默认值 TrimDefault 剥括号')
  const id = cardAt('SELECT o.Id FROM dbo.Orders o', 'Id', cat)
  ok(id.rows.some((r) => r.kind === 'note' && r.text.includes('IDENTITY') && r.text.includes('主键')), 'IDENTITY/主键 徽标文本')
  ok(id.rows.some((r) => r.kind === 'field' && r.label === '说明' && r.value === '订单号'), 'MS_Description 说明字段')
}

console.log('■ 过程/函数/视图/同义词')
{
  const { cat } = makeCatalog()
  const proc = cardAt('EXEC dbo.usp_save', 'usp_save', cat)
  eq(proc.subtitle, '存储过程', '过程副标题')
  eq(fields(proc), [['参数', '2']], '过程参数计数')
  eq(proc.rows.filter((r) => r.kind === 'code').map((r) => r.text), ['@id int', '@json nvarchar(max)'], '参数签名行')
  const fn = cardAt('SELECT dbo.fn_total(1)', 'fn_total', cat)
  eq(fields(fn), [['参数', '1'], ['返回', 'decimal(18,2)']], '标量函数返回类型')
  const tvf = cardAt('SELECT * FROM dbo.fn_goods(1) f', 'fn_goods', cat)
  eq(tvf.subtitle, '表值函数', 'TVF 副标题')
  eq(fields(tvf), [['参数', '1']], 'TVF 参数')
  const view = cardAt('SELECT * FROM v_goods', 'v_goods', cat)
  eq(view.subtitle, '视图', '视图副标题')
  ok(fields(view).some(([l, v]) => l === '列数' && v === '1'), '视图列数')
  ok(!fields(view).some(([l]) => l === '行数'), '视图不请求行数估算')
  const syn = cardAt('SELECT * FROM syn_alias', 'syn_alias', cat)
  eq(syn.subtitle, '同义词', '同义词副标题')
  ok(syn.rows.some((r) => r.kind === 'hint'), '同义词提示')
}

console.log('■ CTE / 派生表 / 变量')
{
  const { cat } = makeCatalog()
  const cteText = 'WITH c (a, b) AS (SELECT 1, 2) SELECT * FROM c x WHERE x.a = 1'
  const cte = cardAt(cteText, 'c x', cat)
  eq(cte.subtitle, 'CTE', 'CTE 副标题')
  eq(fields(cte), [['列', 'a, b']], 'CTE 显式列')
  const cteColA = buildHoverCard(cteText, cteText.indexOf('x.a = 1') + 2, cat)
  eq(cteColA.kind, 'column', 'CTE 成员位列卡片')
  eq(cteColA.title, 'x.a', 'CTE 列标题=别名.列')
  ok(cteColA.sub.includes('类型未知'), 'CTE 列类型未知注记')

  const dText = 'SELECT d.c1 FROM (SELECT Id AS c1 FROM dbo.Orders) d'
  const dv = cardAt(dText, 'd.c1', cat)
  eq(dv.subtitle, '派生表', '派生表副标题')
  eq(fields(dv), [['列', 'c1']], '派生表输出列')

  const vText = 'DECLARE @status nvarchar(20) = N\'x\';\nSELECT * FROM dbo.Orders WHERE Status = @status'
  const v = cardAt(vText, '@status', cat)
  eq(v.subtitle, '变量', '变量副标题')
  eq(v.rows[0].text, 'DECLARE @status nvarchar(20)', '变量声明行')
  ok(buildHoverCard('SELECT @@ROWCOUNT', 10, cat) === null, '@@系统变量不出卡')
}

console.log('■ 括号名 / 字符串注释 / 未知词')
{
  const { cat } = makeCatalog()
  const cols = [{ name: 'Order ID', type: 'int', is_nullable: false }]
  const cat2 = makeCatalog({ peekColumns: (s, t) => String(t).toLowerCase() === 'orders 2' ? cols : cat.peekColumns(s, t) }).cat
  cat2.objects.push({ schema_name: 'dbo', name: 'Orders 2', kind: 'table' })
  const text = 'SELECT o.[Order ID] FROM [dbo].[Orders 2] o'
  const col = cardAt(text, 'Order ID', cat2)
  eq(col.title, 'dbo.Orders 2.Order ID', '括号名含空格：列卡片')
  const tbl = cardAt(text, 'Orders 2', cat2)
  eq(tbl.title, 'dbo.Orders 2', '括号名含空格：表卡片')
  ok(buildHoverCard("SELECT 'Orders o'", 9, cat) === null, '字符串内不出卡')
  ok(buildHoverCard('SELECT o -- Orders o', 12, cat) === null || buildHoverCard('SELECT o -- Orders o', 12, cat).start > 14, '行注释内不出卡')
  ok(buildHoverCard('SELECT zzz FROM dbo.Orders', 8, cat) === null, '未知词不出卡')
  ok(insideStringOrComment("SELECT 'x''y'", 8), "字符串 '' 转义内判定")
}

console.log('■ 未缓存目录：补料标志与异步拉取')
{
  const calls = []
  const cat = makeCatalog({
    peekColumns: () => undefined,
    peekParameters: () => undefined,
    peekForeignKeys: () => undefined,
    peekRowEstimate: () => undefined,
    columnsOf: async () => { calls.push('columns'); return ORDERS_COLS },
    parametersOf: async () => { calls.push('params'); return [] },
    foreignKeysOf: async () => { calls.push('fks'); return [] },
    rowEstimateOf: async () => { calls.push('rows'); return 7 },
  }).cat
  const tbl = cardAt('SELECT * FROM dbo.Orders o', 'Orders', cat)
  eq(tbl.rows, [], '未缓存列时表卡片仅头部')
  eq(tbl.need, { columns: true, rowEstimate: true, foreignKeys: true }, '缺列/行数/外键标志（并行补料）')
  const p = hoverMetadataRefresh(tbl, cat)
  ok(!!p, '有缺料 → 返回 Promise')
  await p
  eq(calls.sort(), ['columns', 'fks', 'rows'], '并行补拉列/外键/行数')

  const proc = cardAt('EXEC dbo.usp_save', 'usp_save', cat)
  eq(proc.need, { parameters: true }, '缺参数标志')
  await hoverMetadataRefresh(proc, cat)
  ok(calls.includes('params'), '参数补拉')

  const full = cardAt('SELECT * FROM dbo.Orders o', 'Orders', makeCatalog().cat)
  ok(hoverMetadataRefresh(full, makeCatalog().cat) === null, '无缺料返回 null')

  eq(cardAt('SELECT * FROM other.dbo.Orders o', 'Orders', cat).need, {}, '跨库不出补料标志')
  eq(cardAt('SELECT * FROM dbo.Orders o', 'Orders', makeCatalog({ connected: false }).cat).need, {}, '未连接不出补料标志')
}

console.log('■ 无受限定的列名回退')
{
  const { cat } = makeCatalog()
  const card = cardAt('SELECT Status FROM dbo.Orders', 'Status', cat)
  eq(card.kind, 'column', 'SELECT 列表裸列名 → 列卡片')
  eq(card.title, 'dbo.Orders.Status', '裸列名所属表')
  eq(cardAt('SELECT Name FROM dbo.Orders', 'Name', cat), null, '帧内无此列 → 不出卡')
}

console.log('■ 列数上限与文本兜底')
{
  const many = Array.from({ length: 90 }, (_, i) => ({ name: `c${i}`, type: 'int' }))
  const cat = makeCatalog({ peekColumns: () => many, peekRowEstimate: () => null }).cat
  const card = cardAt('SELECT * FROM dbo.Orders o', 'Orders', cat)
  eq(card.rows.filter((r) => r.kind === 'column').length, 80, '列列表上限 80')
  ok(card.rows.some((r) => r.kind === 'note' && r.text === '…另有 10 列'), '剩余列提示')
  const txt = hoverCardText(card)
  ok(txt.startsWith('dbo.Orders（表）') && txt.includes('列数: 90'), '文本兜底格式')
}

console.log(`\n${failed === 0 ? '✓' : '✗'} hover: ${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
