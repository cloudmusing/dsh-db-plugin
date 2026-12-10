// MySQL 目录全量（P1：参数/外键/行数/索引定义——假 queryRows 捕获 SQL，免库）：
// 断言 SQL 口径（参数绑定/JOIN/归一）与行契约（RET 行/反引号剥离/复合 object_id/
// on_delete 下划线归一/PRIMARY→ALTER TABLE）。缓存命中断言（同键单飞）。
import assert from 'node:assert/strict'
import * as catalog from '../src/host/drivers/mysql/catalog.js'
import { clearCatalogCache } from '../src/host/drivers/cache.js'

let seq = 0
function mkEntry(script) {
  const calls = []
  const tabId = `tMc${++seq}`
  const entry = {
    tabId,
    profile: { engine: 'mysql', server: 'h', user: 'u', database: 'shop' },
    runExclusive: (fn) => fn(),
    impl: {
      queryRows: async (sql, values) => {
        calls.push({ sql: sql.replace(/\s+/g, ' '), values })
        for (const [re, rows] of script) {
          if (re.test(sql)) return typeof rows === 'function' ? rows(values) : rows
        }
        throw new Error('unexpected sql: ' + sql)
      },
    },
  }
  entry.calls = calls
  return entry
}

// ── ① listParameters：RET 行 + 反引号剥离 + 方向缺失恒 null ──
{
  const e = mkEntry([
    [/information_schema\.parameters/i, [
      { name: null, type: 'int', out: null, ret: 'RET' },
      { name: '`p_name`', type: 'varchar(50)', out: null, ret: null },
      { name: 'p_age', type: 'int', out: null, ret: null },
    ]],
  ])
  const rows = await catalog.listParameters(e, 'shop', 'calc', 'shop')
  assert.deepEqual(rows.map((r) => [r.name, r.ret]), [['', 'RET'], ['p_name', null], ['p_age', null]], 'RET 行名置空、反引号剥离')
  assert.equal(rows[1].type, 'varchar(50)', 'DTD_IDENTIFIER 全串')
  assert.ok(e.calls[0].values.includes('calc'), 'specific_name 参数绑定')
  // 缓存：同键第二次不再发查询
  await catalog.listParameters(e, 'shop', 'calc', 'shop')
  assert.equal(e.calls.length, 1, '缓存命中')
  clearCatalogCache()
}

// ── ② listForeignKeys：复合 object_id + 规则下划线归一 + JOIN 口径 ──
{
  const e = mkEntry([
    [/key_column_usage/i, [
      { object_id: 'shop.fk_order_user', name: 'fk_order_user', schema_name: 'shop', table_name: 'orders',
        ref_schema_name: 'shop', ref_table_name: 'users', column_name: 'uid', ref_column_name: 'id',
        is_disabled: 0, on_delete: 'SET_NULL', on_update: 'CASCADE' },
    ]],
  ])
  const fks = await catalog.listForeignKeys(e, 'shop')
  assert.equal(fks[0].object_id, 'shop.fk_order_user', 'constraint_schema.constraint_name 复合键')
  assert.equal(fks[0].on_delete, 'SET_NULL', "MySQL 'SET NULL' → mssql 下划线风格")
  assert.match(e.calls[0].sql, /referential_constraints/, 'FK 走 REFERENTIAL_CONSTRAINTS JOIN')
  clearCatalogCache()
}

// ── ③ listRowEstimate：TABLE_ROWS 估算值 ──
{
  const e = mkEntry([
    [/information_schema\.tables/i, [{ rows_est: 12345 }]],
  ])
  const n = await catalog.listRowEstimate(e, 'shop', 'orders', 'shop')
  assert.equal(n, 12345)
  clearCatalogCache()
}

// ── ④ getIndexDefinition：PRIMARY → ALTER TABLE；UNIQUE → CREATE UNIQUE INDEX；FULLTEXT 带类型 ──
{
  const mk = (rows) => mkEntry([[/information_schema\.statistics/i, rows]])
  const pk = await catalog.getIndexDefinition(mk([
    { index_name: 'PRIMARY', non_unique: 0, seq: 1, column_name: 'id', sub_part: null, index_type: 'BTREE', collation: 'A' },
    { index_name: 'PRIMARY', non_unique: 0, seq: 2, column_name: 'uid', sub_part: null, index_type: 'BTREE', collation: 'A' },
  ]), 'shop', 'orders', 'PRIMARY', 'shop')
  assert.ok(pk.primaryKey && pk.definition.startsWith('ALTER TABLE `shop`.`orders`\n  ADD PRIMARY KEY'))
  assert.match(pk.definition, /`id`,\n\s+`uid`/s, '复合主键按 seq 排序')
  assert.ok(!pk.unique, 'PRIMARY 不标 unique')

  const uq = await catalog.getIndexDefinition(mk([
    { index_name: 'uk_name', non_unique: 0, seq: 1, column_name: 'name', sub_part: null, index_type: 'BTREE', collation: 'A' },
  ]), 'shop', 'orders', 'uk_name', 'shop')
  assert.match(uq.definition, /^CREATE UNIQUE INDEX `uk_name` ON `shop`\.`orders`/)
  assert.ok(uq.unique && !uq.primaryKey)
  assert.equal(uq.type, 'BTREE')

  const ft = await catalog.getIndexDefinition(mk([
    { index_name: 'ft_body', non_unique: 1, seq: 1, column_name: 'body', sub_part: null, index_type: 'FULLTEXT', collation: null },
    { index_name: 'ft_body', non_unique: 1, seq: 2, column_name: 'title', sub_part: null, index_type: 'FULLTEXT', collation: null },
  ]), 'shop', 'posts', 'ft_body', 'shop')
  assert.match(ft.definition, /^CREATE FULLTEXT INDEX /)
  assert.equal(ft.type, 'FULLTEXT')

  const desc = await catalog.getIndexDefinition(mk([
    { index_name: 'ix_ts', non_unique: 1, seq: 1, column_name: 'ts', sub_part: null, index_type: 'BTREE', collation: 'D' },
  ]), 'shop', 'orders', 'ix_ts', 'shop')
  assert.match(desc.definition, /`ts` DESC/, 'collation=D → DESC')
  clearCatalogCache()
}

// ── ⑤ 空索引 → 人话错误 ──
{
  const e = mkEntry([[/information_schema\.statistics/i, []]])
  await assert.rejects(catalog.getIndexDefinition(e, 'shop', 't', 'nope', 'shop'), /不存在或已删除/)
  clearCatalogCache()
}

console.log('test-mysql-catalog: ok')
