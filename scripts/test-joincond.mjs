// JOIN ON 连接条件补全测试（移植自 LegacySQL SqlJoinPlannerTests）：
// 外键版/同名列版条件生成、方向规则、复合键 AND、成员位省限定词、去重、跨库/禁用跳过、
// 分类扫描（ON 首词 / AND 续写 / 成员位）与 makeCompletionSource 端到端。
// 运行：node scripts/test-joincond.mjs

import {
  match, matchRanges, normalizeCondition, joinOnWordStart, wordBeforeOn, onConditionHeadAt,
  groupForeignKeys, findByAliasOrName, planJoinConditions,
} from '../src/client/joincond.js'
import { classify } from '../src/client/complete.js'
import { parseAt, classifyTree } from '../src/client/treescope.js'
import { makeCompletionSource } from '../src/client/complete.js'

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

// ── 目录桩 ──
const COLS = {
  Orders: [
    { name: 'Id', type_name: 'int', is_primary_key: true, is_identity: true },
    { name: 'CustomerId', type_name: 'int' },
    { name: 'RegionId', type_name: 'int' },
    { name: 'Status', type_name: 'varchar', max_length: 20 },
  ],
  Customers: [
    { name: 'Id', type_name: 'int', is_primary_key: true },
    { name: 'Name', type_name: 'nvarchar', max_length: 100 },
    { name: 'RegionId', type_name: 'int' },
  ],
  OrderLines: [
    { name: 'OrderId', type_name: 'int', is_primary_key: true },
    { name: 'LineNo', type_name: 'int', is_primary_key: true },
    { name: 'ProductId', type_name: 'int' },
    { name: 'Qty', type_name: 'int' },
  ],
  Shipments: [
    { name: 'ShipId', type_name: 'int', is_primary_key: true },
    { name: 'OrderId', type_name: 'int' },
    { name: 'LineNo', type_name: 'int' },
  ],
  Products: [
    { name: 'Id', type_name: 'int', is_primary_key: true },
    { name: 'Name', type_name: 'nvarchar', max_length: 100 },
  ],
}

const fk = (objectId, name, table, column, refTable, refColumn, extra = {}) => ({
  object_id: objectId, name,
  schema_name: 'dbo', table_name: table,
  ref_schema_name: 'dbo', ref_table_name: refTable,
  column_name: column, ref_column_name: refColumn,
  is_disabled: 0, on_delete: 'NO_ACTION', on_update: 'NO_ACTION',
  ...extra,
})
const FK_ROWS = [
  fk(101, 'FK_Orders_Customers', 'Orders', 'CustomerId', 'Customers', 'Id', { on_delete: 'CASCADE' }),
  // 复合外键：Shipments(OrderId, LineNo) → OrderLines(OrderId, LineNo)
  fk(102, 'FK_Shipments_OrderLines', 'Shipments', 'OrderId', 'OrderLines', 'OrderId'),
  fk(102, 'FK_Shipments_OrderLines', 'Shipments', 'LineNo', 'OrderLines', 'LineNo'),
  fk(103, 'FK_OrderLines_Products', 'OrderLines', 'ProductId', 'Products', 'Id'),
  // 与外键同名同列配对重合（FK 版去重后只剩一条）
  fk(105, 'FK_Orders_Region', 'Orders', 'RegionId', 'Customers', 'RegionId'),
  fk(104, 'FK_Disabled', 'OrderLines', 'Qty', 'Customers', 'Id', { is_disabled: 1 }),
]

function makeCatalog({ fks = FK_ROWS } = {}) {
  return {
    database: 'TestDb',
    objects: Object.keys(COLS).map((name) => ({ schema_name: 'dbo', name, kind: 'table' })),
    columnsOf: async (schema, table) => (schema === 'dbo' ? (COLS[table] ?? []) : []),
    peekForeignKeys: () => fks,
  }
}

const tbl = (alias, table, extra = {}) => ({ alias, schema: 'dbo', table, kind: 'table', ...extra })
const labelsOf = (opts) => opts.map((o) => o.title ?? o.label)
const findTitle = (opts, title) => opts.find((o) => o.title === title)
const joinOpts = (opts) => opts.filter((o) => o.kind === 'join')

// ── 1. 扫描与匹配基础件 ──
console.log('■ 扫描/匹配')
{
  ok(match('o.CustomerId = c.Id', 'cust'), '分隔符透明匹配（跨点词）')
  ok(match('INNER JOIN', 'INNERJ'), '整词短语匹配')
  ok(!match('INNER JOIN', 'XYZ'), '不命中')
  eq(matchRanges('fGoodsNo', 'f'), [0, 1], '命中区间=前缀首字')
  eq(matchRanges('iFlag', 'f'), [1, 2], '命中区间=词中单字')
  eq(matchRanges('f_Goods', 'fg'), [0, 3], '命中区间含分隔符（跨下划线）')
  eq(matchRanges('a.fID = b.fID', 'f'), [2, 3], '命中区间=限定词后首字')
  eq(matchRanges('o.CustomerId = c.Id', 'cu'), [2, 4], '命中区间=跨点前缀')
  eq(matchRanges('Id', ''), [], '空前缀无区间')
  eq(matchRanges('Orders', 'zz'), [], '不命中无区间')
  eq(normalizeCondition(' o.Id  =  c.Id '), 'o.id=c.id', '条件规范化')

  const onText = 'SELECT * FROM t1 JOIN t2 ON '
  const onAt = onText.lastIndexOf('ON')
  eq(joinOnWordStart(onText, onText.length), onAt, 'ON 首词位')
  const andText = 'SELECT * FROM t1 JOIN t2 ON a.x = b.x AND '
  eq(joinOnWordStart(andText, andText.length), andText.indexOf('ON'), 'AND 续写位回找本 ON')
  const orText = 'SELECT * FROM t1 JOIN t2 ON a.x = b.x OR '
  eq(joinOnWordStart(orText, orText.length), orText.indexOf('ON'), 'OR 续写位回找本 ON')
  eq(joinOnWordStart('SELECT * FROM t1 WHERE x = 1 AND ', 36), -1, 'WHERE AND 不算 ON 位')
  eq(joinOnWordStart('SELECT * FROM t1 WHERE x = 1 AND y', 38), -1, 'WHERE AND 词根不算 ON 位')

  const withHint = 'SELECT * FROM t1 JOIN dbo.T2 o WITH (NOLOCK) ON '
  eq(wordBeforeOn(withHint, withHint.lastIndexOf('ON')), 'o', 'WITH 提示后取更早别名')
  const bracket = 'SELECT * FROM t1 JOIN [dbo].[my table] [o] ON '
  eq(wordBeforeOn(bracket, bracket.lastIndexOf('ON')), 'o', '括号名别名剥离')
  eq(onConditionHeadAt('SELECT * FROM t1 JOIN t2 ON o.', 'SELECT * FROM t1 JOIN t2 ON '.length), 't2', '成员位 ON 首词表')
  eq(onConditionHeadAt('SELECT * FROM t1 JOIN t2 ON a.x = b.x AND c.', 'SELECT * FROM t1 JOIN t2 ON a.x = b.x AND '.length), 't2', '成员位 AND 续写表')
  eq(onConditionHeadAt('SELECT * FROM t1 WHERE x = 1 AND y.', 'SELECT * FROM t1 WHERE x = 1 AND '.length), null, 'WHERE 成员位无 ON 表')

  // groupForeignKeys：复合键分组 + ON DELETE/UPDATE 透传
  const g = groupForeignKeys(FK_ROWS)
  const ship = g.find((x) => x.name === 'FK_Shipments_OrderLines')
  eq(ship?.pairs.length, 2, '复合键两列成组')
  eq(g.find((x) => x.name === 'FK_Orders_Customers')?.onDelete, 'CASCADE', 'ON DELETE 透传')
  eq(g.find((x) => x.name === 'FK_Disabled')?.disabled, true, '禁用标记')
}

// ── 2. 规划器：外键版 / 同名列版 ──
console.log('■ 连接条件生成')
{
  const catalog = makeCatalog()
  // A. 左子右父：显示左表在前，FK 版置顶
  const optA = await planJoinConditions({
    ctx: { mode: 'joinOn', prefix: '', joinOnHead: 'c' },
    scopeTables: [tbl('o', 'Orders'), tbl('c', 'Customers')],
    catalog,
  })
  const a1 = findTitle(optA, 'o.CustomerId = c.Id')
  ok(!!a1 && a1.subtitle === '外键 · FK_Orders_Customers', 'FK 条件 + 外键副标题')
  ok(a1.keyFirst === true && a1.insert === 'o.CustomerId = c.Id', 'FK 置顶 + 整词插入')
  ok(a1.info.includes('o.CustomerId : int') && a1.info.includes('c.Id : int'), '提示含两侧类型')
  ok(a1.info.includes('外键 : FK_Orders_Customers') && a1.info.includes('ON DELETE CASCADE'), '提示含 FK 名与 ON DELETE')
  ok(!a1.info.includes('ON UPDATE'), 'NO_ACTION 不显示')
  const dupRegion = optA.filter((o) => o.title === 'o.RegionId = c.RegionId')
  eq(dupRegion.length, 1, 'FK 与同名列重合去重为一条')
  eq(dupRegion[0]?.subtitle, '外键 · FK_Orders_Region', '去重后保留 FK 版')
  const sameA = findTitle(optA, 'o.Id = c.Id')
  eq(sameA?.subtitle, '连接条件（同名列）', '同名列条件副标题')
  ok(labelsOf(optA).indexOf('o.CustomerId = c.Id') < labelsOf(optA).indexOf('o.Id = c.Id'), 'FK 版在同名列版之前')

  // B. 左父右子：方向取反（左表仍是显示左表）
  const optB = await planJoinConditions({
    ctx: { mode: 'joinOn', prefix: '', joinOnHead: 'o' },
    scopeTables: [tbl('c', 'Customers'), tbl('o', 'Orders')],
    catalog,
  })
  ok(!!findTitle(optB, 'c.Id = o.CustomerId'), '方向反转：父在左')

  // C. 复合外键整条 AND
  const optC = await planJoinConditions({
    ctx: { mode: 'joinOn', prefix: '', joinOnHead: 'l' },
    scopeTables: [tbl('s', 'Shipments'), tbl('l', 'OrderLines')],
    catalog,
  })
  const c1 = findTitle(optC, 's.OrderId = l.OrderId AND s.LineNo = l.LineNo')
  ok(!!c1, '复合键 AND 连接')
  ok(c1.info.includes('外键 : FK_Shipments_OrderLines'), '复合键提示含 FK 名')

  // D. 成员位（typed）：左限定词已打出，插入文本省左前缀
  const scopeD = [tbl('o', 'Orders'), tbl('c', 'Customers')]
  const optD = await planJoinConditions({
    ctx: { mode: 'member', prefix: '', joinOnHead: 'o' },
    scopeTables: scopeD,
    catalog,
    fixedLeft: scopeD[1],
  })
  const d1 = findTitle(optD, 'c.Id = o.CustomerId')
  eq(d1?.insert, 'Id = o.CustomerId', '成员位省左限定词')
  const d2 = findTitle(optD, 'c.RegionId = o.RegionId')
  eq(d2?.insert, 'RegionId = o.RegionId', '成员位逐段省左前缀')

  // E. 成员位限定词=刚 JOIN 表 → 与其余各表配对（左=限定词）
  const scopeE = [tbl('o', 'Orders'), tbl('c', 'Customers'), tbl('p', 'Products')]
  const optE = await planJoinConditions({
    ctx: { mode: 'member', prefix: '', joinOnHead: 'p' },
    scopeTables: scopeE,
    catalog,
    fixedLeft: scopeE[2],
  })
  const lE = labelsOf(optE)
  ok(lE.includes('p.Id = o.Id') && lE.includes('p.Id = c.Id') && lE.includes('p.Name = c.Name'), '限定词=刚 JOIN 表 → 全配对')
  ok(lE.every((s) => s.startsWith('p.')), '全部条件以限定词为左表')

  // F. 跨库表不配 FK（列也未知 → 同名列亦无）
  const optF = await planJoinConditions({
    ctx: { mode: 'joinOn', prefix: '', joinOnHead: 'c' },
    scopeTables: [tbl('o', 'Orders', { db: 'OtherDb', schema: 'dbo' }), tbl('c', 'Customers')],
    catalog,
  })
  eq(joinOpts(optF).length, 0, '跨库不生成 FK/同名列条件')

  // G. 禁用外键不参与
  const optG = await planJoinConditions({
    ctx: { mode: 'joinOn', prefix: '', joinOnHead: 'c' },
    scopeTables: [tbl('l', 'OrderLines'), tbl('c', 'Customers')],
    catalog,
  })
  eq(joinOpts(optG).length, 0, '禁用外键不生成条件')

  // H. 前缀过滤（跨点词模糊）
  const optH = await planJoinConditions({
    ctx: { mode: 'joinOn', prefix: 'cust', joinOnHead: 'c' },
    scopeTables: [tbl('o', 'Orders'), tbl('c', 'Customers')],
    catalog,
  })
  eq(labelsOf(optH), ['o.CustomerId = c.Id'], '前缀 cust 只留 FK 条件')

  // I. CTE 引用项配对、定义项让位
  const cteDef = { schema: null, table: 'x', alias: 'x', kind: 'cte', columns: ['Id', 'a'], columnsKnown: true }
  const cteRef = { schema: null, table: 'x', alias: 'x', kind: 'cte', cteRef: true, columns: ['Id', 'a'], columnsKnown: true }
  eq(findByAliasOrName([cteDef, cteRef], 'x'), cteRef, '按名回查命中引用项（定义项让位）')
  const optI = await planJoinConditions({
    ctx: { mode: 'joinOn', prefix: '', joinOnHead: 'o' },
    scopeTables: [cteDef, cteRef, tbl('o', 'Orders')],
    catalog,
  })
  eq(labelsOf(optI), ['x.Id = o.Id'], 'CTE 引用列参与同名配对，定义项不重复')

  // J. 无 FK 数据 → 只出同名列版
  const noFk = makeCatalog({ fks: [] })
  const optJ = await planJoinConditions({
    ctx: { mode: 'joinOn', prefix: '', joinOnHead: 'c' },
    scopeTables: [tbl('o', 'Orders'), tbl('c', 'Customers')],
    catalog: noFk,
  })
  eq(labelsOf(optJ), ['o.Id = c.Id', 'o.RegionId = c.RegionId'], '无 FK 只出同名列')
  ok(optJ.every((o) => o.subtitle === '连接条件（同名列）'), '同名列副标题')

  // K. FK 缓存未就绪（既无 peek 也无 foreignKeysOf）→ 同名列兜底不炸
  const noFkApi = {
    ...makeCatalog(),
    peekForeignKeys: undefined,
    foreignKeysOf: undefined,
  }
  const optK = await planJoinConditions({
    ctx: { mode: 'joinOn', prefix: '', joinOnHead: 'c' },
    scopeTables: [tbl('o', 'Orders'), tbl('c', 'Customers')],
    catalog: noFkApi,
  })
  ok(labelsOf(optK).length >= 1, 'FK 未就绪仍出同名列版')
}

// ── 3. classify / classifyTree 的 joinOn 位 ──
console.log('■ 分类')
{
  const bJoin = classify('SELECT * FROM t1 JOIN t2 ON ', 'SELECT * FROM t1 JOIN t2 ON '.length)
  eq({ mode: bJoin?.mode, head: bJoin?.joinOnHead }, { mode: 'joinOn', head: 't2' }, 'B 空词根 ON 位')
  const bAndText = 'SELECT * FROM t1 JOIN t2 ON a.x = b.x AND '
  const bAnd = classify(bAndText, bAndText.length)
  eq(bAnd?.mode, 'joinOn', 'B AND 续写位')
  const bMember = classify('SELECT * FROM t1 JOIN t2 ON o.', 'SELECT * FROM t1 JOIN t2 ON o.'.length)
  eq({ mode: bMember?.mode, q: bMember?.qualifier, head: bMember?.joinOnHead }, { mode: 'member', q: 'o', head: 't2' }, 'B 成员位带 ON 表')

  const treeCls = (text) => {
    const info = parseAt(text, text.length)
    return info ? classifyTree(info) : null
  }
  const t1 = treeCls('SELECT * FROM t1 JOIN t2 ON ')
  eq({ mode: t1?.mode, head: t1?.joinOnHead }, { mode: 'joinOn', head: 't2' }, '树 空词根 ON 位')
  const t2 = treeCls('SELECT * FROM t1 JOIN t2 ON o')
  eq({ mode: t2?.mode, head: t2?.joinOnHead }, { mode: 'joinOn', head: 't2' }, '树 ON 首词')
  const t3 = treeCls('SELECT * FROM t1 JOIN t2 ON a.x = b.x AND w')
  eq({ mode: t3?.mode, head: t3?.joinOnHead }, { mode: 'joinOn', head: 't2' }, '树 AND 续写位')
  const t4 = treeCls('SELECT * FROM t1 JOIN t2 ON o.')
  eq({ mode: t4?.mode, q: t4?.qualifier, head: t4?.joinOnHead }, { mode: 'member', q: 'o', head: 't2' }, '树 成员位带 ON 表')
  const t5 = treeCls('SELECT * FROM t1 WHERE x = 1 AND w')
  eq(t5?.mode, 'general', '树 WHERE AND 仍 general')
  const t6 = treeCls('SELECT * FROM t1 WHERE x = 1 AND y.')
  eq(t6?.joinOnHead, undefined, '树 WHERE 成员位无 ON 表')
}

// ── 4. makeCompletionSource 端到端 ──
console.log('■ 端到端')
{
  const catalog = makeCatalog()
  const src = makeCompletionSource(catalog)
  const run = async (text, explicit = false, pos = text.length) => {
    const r = await src({ state: { sliceDoc: (f, t) => text.slice(f, t), doc: { length: text.length } }, pos, explicit })
    return r
  }
  const base = 'SELECT * FROM dbo.Orders o JOIN dbo.Customers c ON '
  const r1 = await run(base, true)
  const l1 = labelsOf(r1?.options ?? [])
  ok(l1.includes('o.CustomerId = c.Id'), 'Ctrl+Space 出 FK 连接条件')
  const fkOpt = (r1?.options ?? []).find((o) => o.label === 'o.CustomerId = c.Id')
  eq(fkOpt?.type, '连', '连接条件徽标=连')
  eq(fkOpt?.detail, '外键 · FK_Orders_Customers', '副标题=外键名')
  ok(typeof fkOpt?.info === 'string' && fkOpt.info.includes('ON DELETE CASCADE'), 'info 面板含外键动作')

  eq(await run(base), null, 'ON 后空格不自动弹（打字抑制）')

  const r2 = await run(base + 'c')
  ok(labelsOf(r2?.options ?? []).includes('o.CustomerId = c.Id'), 'ON 首词前缀出外键条件')

  const r3 = await run(base + 'o.')
  const l3 = labelsOf(r3?.options ?? [])
  ok(l3.includes('Id') && l3.includes('CustomerId'), '成员位仍出列')
  const j3 = (r3?.options ?? []).find((o) => o.label === 'o.CustomerId = c.Id')
  eq(j3?.apply, 'CustomerId = c.Id', '成员位插入省左限定词')
  eq(r3?.from, base.length + 2, '插入替换位=点后')

  // 成员位续打列前缀（ON a.for / ON a.Cu）：连接条件标题不以前缀开头，仍须置顶——
  // 否则被大量同前缀列淹没（2026-11-13 用户实录：a.for 看不到相等条件提示）
  const r3b = await run(base + 'o.Cu')
  eq(labelsOf(r3b?.options ?? [])[0], 'o.CustomerId = c.Id', '成员位列前缀时连接条件置顶')
  eq(r3b?.getMatch?.({ label: 'o.CustomerId = c.Id' }), [2, 4], '端到端命中区间（Cu 加粗）')
  eq(r3b?.getMatch?.({ label: 'o.CustomerId' }), [2, 4], '端到端命中区间（纯列名）')
  eq(r3b?.getMatch?.({ label: '目录加载中…' }), [], '提示行无命中区间')
  const r3c = await run(base + 'o.CustomerId')
  const top3c = (r3c?.options ?? []).findIndex((o) => o.label === 'o.CustomerId = c.Id')
  eq(top3c, 1, '完整列名=列精确命中居首（LegacySQL 口径），条件紧随')

  const andText = base + 'o.Id = c.Id AND '
  const r4 = await run(andText, true)
  ok(labelsOf(r4?.options ?? []).includes('o.CustomerId = c.Id'), 'AND 续写位 Ctrl+Space 出条件')

  const whereText = 'SELECT * FROM dbo.Orders o JOIN dbo.Customers c ON o.Id = c.Id WHERE c.'
  const r5 = await run(whereText)
  ok(!(r5?.options ?? []).some((o) => o.type === '连'), 'WHERE 成员位不出连接条件')

  // 同名列（无 FK 数据）
  const srcNoFk = makeCompletionSource(makeCatalog({ fks: [] }))
  const r6 = await srcNoFk({ state: { sliceDoc: (f, t) => base.slice(f, t), doc: { length: base.length } }, pos: base.length, explicit: true })
  const same = (r6?.options ?? []).find((o) => o.label === 'o.Id = c.Id')
  eq(same?.detail, '连接条件（同名列）', '端到端同名列副标题')

  // 树通道作用域（CTE 引用项带 cteRef）不重复配对
  const cteText = 'WITH x AS (SELECT Id, Qty FROM dbo.OrderLines) SELECT * FROM x JOIN dbo.Orders o ON '
  const r7 = await run(cteText, true)
  const l7 = labelsOf(r7?.options ?? [])
  eq(l7.filter((s) => s === 'x.Id = o.Id').length, 1, 'CTE 引用条件不重复')
}

// ── 5. 非阻塞元数据（2026-11-13 用户实录：ON a.f 不弹、a.fG 才弹）──
// 旧实现等全库 FK（800ms 预算），每键重启→打字途中永远等不到；且 CM6 单字符过滤
// 会把「a.fID = b.fID」这类不以前缀开头的连接条件滤掉。现口径：引擎只读缓存+后台预取，
// 零候选出「目录加载中…」提示行，弹窗层关过滤（引擎 Match 口径即最终序）。
console.log('■ 非阻塞元数据')
{
  const GOODS_COLS = [
    { name: 'fID', type_name: 'int', is_primary_key: true },
    { name: 'fGoodsNo', type_name: 'varchar', max_length: 20 },
    { name: 'fGoodsName', type_name: 'varchar', max_length: 100 },
    { name: 'fGroupNo', type_name: 'varchar', max_length: 20 },
    { name: 'fQty', type_name: 'int' },
    { name: 'iFlag', type_name: 'bit' },
    { name: 'QtyOnly', type_name: 'int' },
  ]
  const FK_GOODS = [{
    object_id: 201, name: 'FK_Goods_Parent', schema_name: 'dbo', table_name: 'Goods',
    ref_schema_name: 'dbo', ref_table_name: 'Goods', column_name: 'fGoodsNo', ref_column_name: 'fID',
    is_disabled: 0, on_delete: 'NO_ACTION', on_update: 'NO_ACTION',
  }]
  const peekCatalog = ({ fks } = {}) => {
    const cache = new Map()
    return {
      database: 'TestDb',
      objects: [{ schema_name: 'dbo', name: 'Goods', kind: 'table' }],
      peekColumns: (schema, table) => cache.get(`${schema}.${table}`),
      columnsOf: async (schema, table) => {
        await Promise.resolve()   // 真实目录先走网络：调用当拍缓存仍为空
        const cols = table === 'Goods' ? GOODS_COLS : []
        cache.set(`${schema}.${table}`, cols)
        return cols
      },
      peekForeignKeys: () => fks,
      foreignKeysOf: async () => fks ?? [],
    }
  }
  const text = 'SELECT * FROM dbo.Goods a WITH(NOLOCK) INNER JOIN dbo.Goods b WITH(NOLOCK) ON '
  const runOn = async (cat, suffix) => {
    const doc = text + suffix
    return makeCompletionSource(cat)({ state: { sliceDoc: (f, t) => doc.slice(f, t), doc: { length: doc.length } }, pos: doc.length })
  }

  // 列已缓存、FK 未就绪：a.f 立即可出（连接条件置顶 + 列），FK 挂后台
  const warm = peekCatalog({})
  await warm.columnsOf('dbo', 'Goods')
  const rw = await runOn(warm, 'a.f')
  const lw = labelsOf(rw?.options ?? [])
  ok(rw?.filter === false, '弹窗层关过滤（引擎 Match 即最终口径）')
  ok(typeof lw[0] === 'string' && lw[0].includes(' = '), `单字符前缀 a.f 连接条件置顶（got ${lw[0]}）`)
  ok(lw.includes('fGoodsNo') && lw.includes('fQty'), '缓存列同步出')
  ok(lw.includes('iFlag'), '分隔符透明模糊：列 iFlag 含 f 亦命中（引擎 Match 口径）')
  ok(!lw.includes('QtyOnly'), '引擎侧列前缀过滤（QtyOnly 不含 f）')
  eq(rw?.pending?.length, 1, 'FK 未就绪挂后台 pending（不阻塞弹窗）')
  eq(await Promise.all(rw.pending), [false], '空 FK 结果=false（不触发刷新）')

  // 列缓存冷：零候选出「目录加载中…」提示行（撑住弹窗），就绪后重跑出真实候选
  const cold = peekCatalog({})
  const rc = await runOn(cold, 'a.f')
  eq(labelsOf(rc?.options ?? []), ['目录加载中…'], '零候选 + 在途加载 → 提示行')
  eq(rc?.filter, false, '提示行不受前缀过滤')
  ok((rc?.pending?.length ?? 0) >= 1, '列预取挂 pending')
  await Promise.all(rc.pending)
  const rc2 = await runOn(cold, 'a.f')
  ok(labelsOf(rc2?.options ?? []).includes('fGoodsNo'), '预取就绪后重跑出列')

  // FK 缓存命中：外键版直接置顶出（含 FK 名副标题）
  const fkWarm = peekCatalog({ fks: FK_GOODS })
  await fkWarm.columnsOf('dbo', 'Goods')
  const rfk = await runOn(fkWarm, 'a.f')
  const fkTop = (rfk?.options ?? []).find((o) => o.label === 'a.fGoodsNo = b.fID')
  eq(fkTop?.detail, '外键 · FK_Goods_Parent', 'FK 缓存命中直接出外键条件')
  ok(!rfk?.pending?.length, 'FK 已就绪无在途加载')
}

console.log(`\n${passed} 通过, ${failed} 失败`)
process.exit(failed ? 1 : 0)
