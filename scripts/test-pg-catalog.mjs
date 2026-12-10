// PG 目录查询（假 queryRows 捕获 SQL，免库）：对象 kind 映射（relkind/prokind/proretset）、
// 列契约（format_type/主键/自增/备注）、参数两步法（RET 行 + OUT 方向 + oid→format_type 映射）、
// FK（unnest 配对 + 规则字母归一）、索引（pg_indexes 直出 + _pkey 启发式）。
import assert from 'node:assert/strict'
import * as catalog from '../src/host/drivers/postgres/catalog.js'
import { clearCatalogCache } from '../src/host/drivers/cache.js'

let seq = 0
function mkEntry(script) {
  const calls = []
  return {
    tabId: `tPc${++seq}`,
    profile: { engine: 'postgres', server: 'h', database: 'app' },
    runExclusive: (fn) => fn(),
    impl: {
      queryRows: async (sql, values) => {
        calls.push({ sql: sql.replace(/\s+/g, ' '), values })
        for (const [re, rows] of script) if (re.test(sql)) return rows
        throw new Error('unexpected sql: ' + sql)
      },
    },
    calls,
  }
}

// ── ① listObjects：relkind r/v/m/S + prokind p / proretset tvf ──
{
  const e = mkEntry([[/pg_class/i, [
    { schema_name: 'public', name: 'users', kind: 'table' },
    { schema_name: 'public', name: 'v_users', kind: 'view' },
    { schema_name: 'public', name: 'mv_stats', kind: 'matview' },
    { schema_name: 'public', name: 'users_id_seq', kind: 'sequence' },
  ]]])
  const objs = await catalog.listObjects(e)
  assert.equal(objs.filter((o) => o.kind === 'matview' || o.kind === 'sequence').length, 2, 'PG 特有 kind 在列')
  assert.ok(e.calls[0].sql.includes('pg_proc'), '例程并入对象清单')
  clearCatalogCache()
}

// ── ② listColumns：契约字段（format_type 全串/主键 EXISTS/attidentity/备注）+ regclass 参数化 ──
{
  const e = mkEntry([[/pg_attribute/i, [
    { name: 'id', type_name: 'integer', max_length: 4, is_nullable: false, is_identity: true, is_primary_key: true, type: 'integer', default_definition: null, is_computed: false, remarks: '主键' },
    { name: 'name', type_name: 'character varying(50)', max_length: 50, is_nullable: true, is_identity: false, is_primary_key: false, type: 'character varying(50)', default_definition: null, is_computed: false, remarks: null },
  ]]])
  const cols = await catalog.listColumns(e, 'public', 'users')
  assert.equal(cols[0].is_primary_key, true)
  assert.equal(cols[1].type, 'character varying(50)', 'format_type 全串')
  assert.deepEqual(e.calls[0].values, ['public', 'users'], 'regclass 构造参数化')
  clearCatalogCache()
}

// ── ③ listParameters：两步法（元数据 + oid 映射）；RET 行仅函数；OUT 方向 ──
{
  const e = mkEntry([
    [/pg_proc/i, [{ prokind: 'f', proargnames: ['a', 'b', 's'], argtypes: '23 25 23',
      allargtypes: null, proargmodes: ['i', 'i', 'o'], rettype: 'integer' }]],
    [/pg_type/i, [
      { oid: '23', name: 'integer' },
      { oid: '25', name: 'text' },
    ]],
  ])
  const params = await catalog.listParameters(e, 'public', 'add2')
  assert.deepEqual(params.map((p) => [p.name, p.type, p.out, p.ret]), [
    ['', 'integer', null, 'RET'],       // 返回值行在首（mssql parameter_id=0 口径）
    ['a', 'integer', null, null],
    ['b', 'text', null, null],
    ['s', 'integer', 'OUT', null],      // proargmodes o → OUT
  ])
  clearCatalogCache()
  // 过程（prokind p）：无 RET 行
  const e2 = mkEntry([
    [/pg_proc/i, [{ prokind: 'p', proargnames: ['x'], argtypes: '23', allargtypes: null, proargmodes: null, rettype: 'void' }]],
    [/pg_type/i, [{ oid: '23', name: 'integer' }]],
  ])
  const pp = await catalog.listParameters(e2, 'public', 'do_thing')
  assert.equal(pp.length, 1)
  assert.equal(pp[0].ret, null, '过程无 RET 行')
  clearCatalogCache()
}

// ── ④ listForeignKeys：unnest 配对 + 规则字母归一 ──
{
  const e = mkEntry([[/pg_constraint/i, [
    { object_id: 'public.child.fk_child_parent', name: 'fk_child_parent', schema_name: 'public', table_name: 'child',
      ref_schema_name: 'public', ref_table_name: 'parent', column_name: 'pid', ref_column_name: 'id',
      is_disabled: false, on_delete: 'SET_NULL', on_update: 'CASCADE' },
  ]]])
  const fks = await catalog.listForeignKeys(e)
  assert.equal(fks[0].on_delete, 'SET_NULL', "confdeltype n → SET_NULL")
  assert.ok(e.calls[0].sql.includes('unnest'), 'conkey/confkey unnest 配对')
  clearCatalogCache()
}

// ── ⑤ 行数估算（reltuples≥0）与索引（pg_indexes 直出 + _pkey 启发式）──
{
  const e1 = mkEntry([[/pg_class/i, [{ rows_est: 999 }]]])
  assert.equal(await catalog.listRowEstimate(e1, 'public', 'users'), 999)
  clearCatalogCache()

  const e2 = mkEntry([[/pg_indexes/i, [{ definition: 'CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)' }]]])
  const pk = await catalog.getIndexDefinition(e2, 'public', 'users', 'users_pkey')
  assert.equal(pk.primaryKey, true, '_pkey 后缀启发式')
  assert.equal(pk.type, 'BTREE')
  assert.match(pk.definition, /;$/, 'indexdef + 分号')
  clearCatalogCache()

  const e3 = mkEntry([[/pg_indexes/i, [{ definition: 'CREATE INDEX ix_name ON public.users USING gin (name)' }]]])
  const gin = await catalog.getIndexDefinition(e3, 'public', 'users', 'ix_name')
  assert.equal(gin.type, 'GIN')
  assert.equal(gin.unique, false)
  clearCatalogCache()
}

console.log('test-pg-catalog: ok')
