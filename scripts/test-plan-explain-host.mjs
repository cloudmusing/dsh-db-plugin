// 宿主 EXPLAIN 计划驱动（P2，假 queryRows 免库）：MySQL（FORMAT=JSON / ANALYZE 版本门槛与文本回传 /
// 语句切分与首词白名单）、PostgreSQL（FORMAT JSON 前缀 / ANALYZE 前缀 / $$ 语句切分）。
import assert from 'node:assert/strict'
import * as myplan from '../src/host/drivers/mysql/plan.js'
import * as pgplan from '../src/host/drivers/postgres/plan.js'

let seq = 0
function mkEntry(script, { serverVersion } = {}) {
  const calls = []
  return {
    tabId: `tPl${++seq}`,
    profile: { engine: 'x', database: 'db' },
    serverVersion,
    runExclusive: (fn) => fn(),
    ensure: async () => {},
    impl: {
      queryRows: async (sql) => {
        if (/@@SESSION\.sql_mode/i.test(sql)) return [{ sql_mode: '' }]
        if (/^SHOW standard_conforming_strings$/i.test(sql)) return [{ standard_conforming_strings: 'on' }]
        calls.push(sql)
        for (const [re, rows] of script) if (re.test(sql)) return rows
        throw new Error('unexpected sql: ' + sql)
      },
    },
    calls,
  }
}

// ── MySQL：预估（EXPLAIN FORMAT=JSON 前缀 + JSON 串回传）；切分（引号内的 ; 不切）──
{
  const e = mkEntry([
    [/^EXPLAIN FORMAT=JSON/i, [{ EXPLAIN: { query_block: { select_id: 1 } } }]],
  ])
  const r = await myplan.estimatedPlan(e, "SELECT 'a;b' FROM t; SELECT 2 -- c;x\n")
  assert.equal(r.planDocs.length, 2, '引号/注释内的 ; 不切')
  assert.equal(r.stmts.length, 2)
  assert.ok(e.calls[0].startsWith('EXPLAIN FORMAT=JSON SELECT'))
  assert.equal(typeof r.planDocs[0], 'string', 'JSON 串档回传')
  assert.deepEqual(JSON.parse(r.planDocs[0]), { query_block: { select_id: 1 } })

  const tricky = mkEntry([[/^EXPLAIN FORMAT=JSON/i, [{ EXPLAIN: {} }]]])
  const trickyResult = await myplan.estimatedPlan(tricky, 'SELECT 1--1; DELETE FROM t')
  assert.equal(trickyResult.stmts.length, 2, 'MySQL -- 后无空白不是注释，分号必须切开')
  assert.ok(tricky.calls.every((sql) => sql.startsWith('EXPLAIN FORMAT=JSON ')))
}

// ── MySQL：实际（8.4.2 通过；5.7 明确拒绝；文本树原样回传）──
{
  const ok5 = mkEntry([[/^EXPLAIN ANALYZE/i, [{ EXPLAIN: '-> Nested loop inner join (actual time=0.1..0.2 rows=2 loops=1)' }]]], { serverVersion: '8.4.2' })
  const r = await myplan.actualPlan(ok5, 'SELECT 1')
  assert.ok(r.planDocs[0].startsWith('->'), 'ANALYZE 文本树原样回传')

  const old = mkEntry([], { serverVersion: '5.7.44' })
  await assert.rejects(myplan.actualPlan(old, 'SELECT 1'), /需 8\.0\.18\+/)

  assert.ok(myplan.supportsAnalyze('8.0.18') && !myplan.supportsAnalyze('8.0.17') && myplan.supportsAnalyze('9.1.0'))
}

// ── MySQL：首词白名单（DDL 拒）与 docsToText ──
{
  const e = mkEntry([])
  await assert.rejects(myplan.estimatedPlan(e, 'CREATE TABLE t (id int)'), /仅支持 SELECT\/WITH/)
  const json = JSON.stringify({ query_block: {} })
  assert.equal(myplan.docsToText([json], false), JSON.stringify({ query_block: {} }, null, 2), '预估=缩进 JSON')
  assert.equal(myplan.docsToText(['-> A\n  -> B'], true), '-> A\n  -> B', '实际=原文')
}

// ── PostgreSQL：预估/实际前缀；白名单含 CREATE（CTAS）；DO 动态块明确拒 ──
{
  const e2 = mkEntry([
    [/^EXPLAIN \(FORMAT JSON\)/i, [{ 'QUERY PLAN': [{ Plan: { 'Node Type': 'Seq Scan' } }] }]],
  ])
  const r2 = await pgplan.estimatedPlan(e2, 'SELECT 1; SELECT 2')
  assert.equal(r2.planDocs.length, 2)
  assert.ok(e2.calls[0].startsWith('EXPLAIN (FORMAT JSON) SELECT'))
  assert.equal(JSON.parse(r2.planDocs[0])[0].Plan['Node Type'], 'Seq Scan')

  const tricky = mkEntry([[/^EXPLAIN \(FORMAT JSON\)/i, [{ 'QUERY PLAN': [] }]]])
  const trickyResult = await pgplan.estimatedPlan(tricky, 'SELECT 1 a$x$; DELETE FROM t; -- $x$')
  assert.equal(trickyResult.stmts.length, 2, '标识符内 $x$ 不是 dollar quote，分号必须切开')
  assert.ok(tricky.calls.every((sql) => sql.startsWith('EXPLAIN (FORMAT JSON) ')))
}
{
  const e3 = mkEntry([[/^EXPLAIN \(ANALYZE, FORMAT JSON, TIMING ON\)/i, [{ 'QUERY PLAN': [] }]]])
  await pgplan.actualPlan(e3, 'UPDATE t SET x = 1')
  assert.ok(e3.calls[0].startsWith('EXPLAIN (ANALYZE, FORMAT JSON, TIMING ON) UPDATE'))
  // DO $$ 动态块不在计划白名单 → 明确拒
  const e4 = mkEntry([])
  await assert.rejects(pgplan.estimatedPlan(e4, "DO $$ BEGIN EXECUTE 'SELECT 1;'; END $$"), /仅支持/)
  // CTAS 在白名单
  const e5 = mkEntry([[/^EXPLAIN \(FORMAT JSON\)/i, [{ 'QUERY PLAN': [] }]]])
  await pgplan.estimatedPlan(e5, 'CREATE TABLE x AS SELECT 1')
}

// ── PG docsToText：缩进算子树 + Planning/Execution Time ──
{
  const doc = JSON.stringify([{
    Plan: { 'Node Type': 'Hash Join', 'Join Type': 'Inner', 'Total Cost': 50, 'Plan Rows': 10,
      Plans: [{ 'Node Type': 'Seq Scan', 'Relation Name': 'child', 'Total Cost': 15, 'Plan Rows': 100 }] },
    'Planning Time': 0.3, 'Execution Time': 2.5,
  }])
  const text = pgplan.docsToText([doc], true)
  assert.match(text, /-> Hash Join\s+\(Inner Join\)\s+cost=50\s+rows=10/)
  assert.match(text, /\n {2}-> Seq Scan\s+on child\s+cost=15\s+rows=100/)
  assert.match(text, /Planning Time: 0\.3 ms/)
  assert.match(text, /Execution Time: 2\.5 ms/)
}

console.log('test-plan-explain-host: ok')
