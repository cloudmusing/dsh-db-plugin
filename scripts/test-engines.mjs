// 引擎注册表 + 计划分派 + 新增引擎计划驱动（假 queryRows 免库）：
// shared/engines.js 归一/字符集/计划种类；plandispatch 按 family 路由；
// SQLite/ClickHouse/Trino/Oracle 的 EXPLAIN 包装、白名单与文本回传。
import assert from 'node:assert/strict'
import {
  SUPPORTED_ENGINES, ENGINE_ORDER, normalizeEngine, isSupportedEngine,
  engineDef, familyOf, planKindOf, defaultPortOf, isFileBased,
} from '../src/shared/engines.js'
import { plannerFor, runPlan, validatePlanSql } from '../src/host/plandispatch.js'
import * as sqliteplan from '../src/host/drivers/sqlite/plan.js'
import * as chplan from '../src/host/drivers/clickhouse/plan.js'
import * as trinoplan from '../src/host/drivers/trino/plan.js'
import * as oracleplan from '../src/host/drivers/oracle/plan.js'

// ── 注册表 ──
assert.deepEqual(ENGINE_ORDER, [
  'mssql', 'azuresql', 'mysql', 'mariadb', 'tidb', 'oceanbase',
  'postgres', 'kingbase', 'sqlite', 'clickhouse', 'oracle', 'trino',
])
assert.equal(SUPPORTED_ENGINES.length, 13, '12 产品入口 + openGauss 隐藏别名')
assert.equal(normalizeEngine('AZURE-SQL'), 'azuresql')
assert.equal(normalizeEngine('obmysql'), 'oceanbase')
assert.equal(normalizeEngine('postgresql'), 'postgres')
assert.equal(normalizeEngine('db2'), 'db2')
assert.equal(isSupportedEngine('db2'), false)
assert.equal(isSupportedEngine('openGauss'), true, 'openGauss 隐藏别名可连')
assert.equal(familyOf('kingbase'), 'postgres')
assert.equal(familyOf('tidb'), 'mysql')
assert.equal(familyOf({ profile: { engine: 'azure-sql' } }), 'mssql', 'familyOf 收 entry 形态')
assert.equal(planKindOf('oracle'), 'text')
assert.equal(planKindOf('mysql'), 'docs')
assert.equal(planKindOf('azuresql'), 'xml')
assert.equal(defaultPortOf('oceanbase'), 2881)
assert.equal(defaultPortOf('sqlite'), null)
assert.equal(isFileBased('sqlite'), true)
assert.equal(isFileBased('mysql'), false)
assert.equal(engineDef('nope'), null)

// ── 分派 ──
for (const engine of ['mysql', 'mariadb', 'tidb', 'oceanbase']) {
  assert.equal(plannerFor({ profile: { engine } }), await import('../src/host/drivers/mysql/plan.js'), engine)
}
for (const engine of ['postgres', 'kingbase', 'opengauss']) {
  assert.equal(plannerFor({ profile: { engine } }), await import('../src/host/drivers/postgres/plan.js'), engine)
}
assert.equal(plannerFor({ profile: { engine: 'sqlite' } }), sqliteplan)
assert.equal(plannerFor({ profile: { engine: 'clickhouse' } }), chplan)
assert.equal(plannerFor({ profile: { engine: 'oracle' } }), oracleplan)
assert.equal(plannerFor({ profile: { engine: 'trino' } }), trinoplan)
assert.equal(plannerFor({ profile: { engine: 'mssql' } }), null, 'mssql 走 SHOWPLAN_XML 原通道')
assert.equal(plannerFor({ profile: { engine: 'azuresql' } }), null)

let seq = 0
function mkEntry(engine, handler, extra = {}) {
  const calls = []
  return {
    tabId: `tEng${++seq}`,
    profile: { engine, database: 'db' },
    calls,
    runExclusive: (fn) => fn(),
    impl: {
      queryRows: async (sql, binds) => { calls.push({ sql, binds }); return handler(sql, binds) },
      validate: extra.validate,
      stream: extra.stream,
    },
  }
}

// ── SQLite：EXPLAIN QUERY PLAN 树化 + 实际计划明确拒绝 ──
{
  const e = mkEntry('sqlite', (sql) => {
    assert.ok(sql.startsWith('EXPLAIN QUERY PLAN SELECT'))
    return [
      { id: 2, parent: 0, detail: 'SCAN t' },
      { id: 3, parent: 2, detail: 'USE TEMP B-TREE' },
    ]
  })
  const r = await runPlan(e, 'SELECT * FROM t', 'estimated')
  assert.equal(r.text, 'SCAN t\n  USE TEMP B-TREE', '父子缩进')
  assert.equal(r.stmts.length, 1)
  await assert.rejects(sqliteplan.actualPlan(), /没有运行时执行计划/)
  await assert.rejects(sqliteplan.estimatedPlan(mkEntry('sqlite', () => []), 'BEGIN'), /不支持该语句/)
}

// ── ClickHouse：EXPLAIN 文本行拼接；非查询拒绝 ──
{
  const e = mkEntry('clickhouse', (sql) => {
    assert.ok(sql.startsWith('EXPLAIN SELECT'))
    return [{ explain: 'ExpressionTransform' }, { explain: 'ReadFromMergeTree' }]
  })
  const r = await runPlan(e, 'SELECT 1', 'estimated')
  assert.equal(r.text, 'ExpressionTransform\nReadFromMergeTree')
  await assert.rejects(chplan.actualPlan(), /没有运行时执行计划/)
  await assert.rejects(chplan.estimatedPlan(mkEntry('clickhouse', () => []), 'ALTER TABLE t DELETE WHERE 1'), /仅支持/)
}

// ── Trino：DISTRIBUTED / ANALYZE 前缀；写语句不进实际计划 ──
{
  const est = mkEntry('trino', (sql) => {
    assert.ok(sql.startsWith('EXPLAIN (TYPE DISTRIBUTED) SELECT'))
    return [{ Plan: 'Fragment 0' }]
  })
  const r = await runPlan(est, 'SELECT 1', 'estimated')
  assert.equal(r.text, 'Fragment 0')
  const act = mkEntry('trino', (sql) => {
    assert.ok(sql.startsWith('EXPLAIN ANALYZE WITH'))
    return [{ Plan: 'Fragment 0 [rows=1]' }]
  })
  const ra = await runPlan(act, 'WITH x AS (SELECT 1) SELECT * FROM x', 'actual')
  assert.match(ra.text, /rows=1/)
  await assert.rejects(trinoplan.actualPlan(mkEntry('trino', () => []), 'INSERT INTO t VALUES (1)'), /仅支持/)
}

// ── Oracle：EXPLAIN PLAN + DBMS_XPLAN；实际计划只放行 SELECT/WITH ──
{
  const e = mkEntry('oracle', (sql, binds) => {
    if (sql.startsWith('EXPLAIN PLAN SET STATEMENT_ID')) {
      assert.ok(binds === undefined)
      return []
    }
    if (sql.startsWith('SELECT PLAN_TABLE_OUTPUT')) {
      assert.ok(Array.isArray(binds) && binds[0], 'STATEMENT_ID 绑定传参')
      return [{ PLAN_TABLE_OUTPUT: 'Plan hash value: 123\n| Id | Operation |' }]
    }
    if (sql.startsWith('DELETE FROM PLAN_TABLE')) return []
    throw new Error('unexpected sql: ' + sql)
  })
  const r = await runPlan(e, 'SELECT * FROM emp', 'estimated')
  assert.match(r.text, /Plan hash value: 123/)
  await assert.rejects(oracleplan.estimatedPlan(mkEntry('oracle', () => []), 'CREATE TABLE t (id int)'), /仅支持/)
}
{
  const calls = []
  const e = mkEntry('oracle', (sql) => {
    calls.push(sql)
    if (sql.startsWith('SELECT PLAN_TABLE_OUTPUT')) return [{ plan_table_output: 'ALLSTATS LAST' }]
    return []
  }, {
    stream: async () => {},
  })
  const r = await runPlan(e, 'SELECT 1 FROM dual', 'actual')
  assert.match(r.text, /ALLSTATS LAST/)
  assert.ok(calls.includes('ALTER SESSION SET statistics_level = ALL'))
  assert.ok(calls.includes('ALTER SESSION SET statistics_level = TYPICAL'), '会话统计级别复位')
  await assert.rejects(oracleplan.actualPlan(mkEntry('oracle', () => []), 'DELETE FROM t'), /只允许 SELECT/)
}

// ── validatePlanSql：mssql 直通 null；各族走 impl.validate ──
assert.equal(await validatePlanSql({ profile: { engine: 'mssql' }, impl: {} }, 'SELECT 1'), null)
{
  let got = null
  const e = mkEntry('sqlite', () => [], { validate: async (sql) => { got = sql; return { ok: true } } })
  assert.deepEqual(await validatePlanSql(e, 'SELECT 1'), { ok: true })
  assert.equal(got, 'SELECT 1')
}
await assert.rejects(validatePlanSql({ profile: { engine: 'trino' }, impl: {} }, 'SELECT 1'), /尚未提供分析校验/)

console.log('test-engines: ok')
