// 计划 IR 适配（P2 客户端，免库）：PG EXPLAIN JSON / MySQL EXPLAIN FORMAT=JSON / MySQL EXPLAIN
// ANALYZE 文本 → planmodel 同形模型（节点字段/边/语句组/树文本），finishPlanModel 复用（含布局）。
import assert from 'node:assert/strict'
import { buildModelFromPlanDocs, formatTreeText } from '../src/client/planir.js'
import { NODE_CAP } from '../src/client/planmodel.js'

// ── PG fixture：Join + Aggregate + ANALYZE 实际统计 ──
const pgDoc = JSON.stringify([{
  Plan: {
    'Node Type': 'Hash Join', 'Join Type': 'Inner', 'Parallel Aware': false,
    'Startup Cost': 10.0, 'Total Cost': 50.0, 'Plan Rows': 10, 'Plan Width': 40,
    'Actual Startup Time': 0.1, 'Actual Total Time': 2.0, 'Actual Rows': 5, 'Actual Loops': 2,
    'Hash Cond': '(c.pid = p.id)', 'Shared Hit Blocks': 12,
    Plans: [
      {
        'Node Type': 'Seq Scan', 'Relation Name': 'child', 'Alias': 'c',
        'Startup Cost': 0.0, 'Total Cost': 15.0, 'Plan Rows': 100, 'Plan Width': 8,
        'Filter': '(pid > 3)', 'Rows Removed by Filter': 40,
        'Actual Total Time': 0.5, 'Actual Rows': 7, 'Actual Loops': 1,
        'Shared Hit Blocks': 3,
      },
      {
        'Node Type': 'Hash', 'Startup Cost': 8.0, 'Total Cost': 8.0, 'Plan Rows': 20, 'Plan Width': 12,
        'Hash Buckets': 1024, 'Actual Rows': 20, 'Actual Loops': 1,
        Plans: [{
          'Node Type': 'Index Only Scan', 'Relation Name': 'parent_pkey', 'Index Name': 'parent_pkey',
          'Total Cost': 8.0, 'Plan Rows': 20, 'Plan Width': 4, 'Actual Rows': 20, 'Actual Loops': 1,
        }],
      },
    ],
  },
  'Planning Time': 0.312, 'Execution Time': 2.5,
}])

{
  const m = buildModelFromPlanDocs([pgDoc], ['SELECT * FROM child JOIN parent USING (id)'], 'postgres', true)
  // 语句组 + 头节点（result）+ 3 算子
  assert.equal(m.statements.length, 1)
  assert.equal(m.actualPlan, true)
  assert.ok(m.nodes.length === 5, `头+Join+Seq+Hash+IndexOnly got ${m.nodes.length}`)
  // 实际 mssql 形状为 头1 + 4 算子（Join/Seq/Hash/IndexOnly）
  assert.equal(m.statements[0].missingIndexes.length, 0)
  const join = m.nodes.find((n) => n.nameLines[0] === 'Hash Join')
  assert.ok(join, 'Hash Join 节点在')
  assert.equal(join.type, 'hash_match')
  assert.equal(join.actualRows, 10, 'Actual Rows × Loops（PG 单环均值 → 总量口径）')
  assert.equal(join.elapsedMs, 4, 'Actual Total Time × Loops')
  assert.ok(join.properties.some((p) => p.name === 'Hash Cond' && p.value === '(c.pid = p.id)'))
  assert.ok(join.hasActual === true)
  const seq = m.nodes.find((n) => n.nameLines[0] === 'Seq Scan')
  assert.equal(seq.type, 'table_scan')
  assert.ok(seq.properties.some((p) => p.name === 'Rows Removed by Filter' && p.value === '40'))
  const head = m.nodes[m.statements[0].rootNodeId]
  assert.equal(head.type, 'result')
  assert.ok(head.properties.some((p) => p.name === 'Execution Time (ms)' && p.value === '2.5'))
  // 边：头→Join、Join→两个子
  assert.equal(m.edges.length, 4, "头→Join、Join→Seq、Join→Hash、Hash→IndexOnly")
  // computeCosts 已跑（subtree 累计 → 每节点算子成本属性注入）
  assert.ok(join.properties.some((p) => p.name === 'Estimated Operator Cost'))
  assert.ok(join.costDisplay.endsWith('%'))
  // 布局已跑（非零尺寸）
  assert.ok(m.width > 0 && m.height > 0)
  // 树文本
  const t = formatTreeText(m)
  assert.match(t, /语句 1（postgres·actual）/)
  assert.match(t, /Hash Join\s+rows=10\(实际\)\s+cost=50/)
  // sourceDocs 保真（引用通道）
  assert.equal(m.sourceDocs[0], pgDoc)
}

// ── MySQL fixture（预估：EXPLAIN FORMAT=JSON 的 query_block/nested_loop/table）──
const myDoc = JSON.stringify({
  query_block: {
    select_id: 1,
    cost_info: { query_cost: '31.70' },
    nested_loop: [
      {
        table: {
          table_name: 'parent', access_type: 'ALL', rows_examined_per_scan: 37, rows_produced_per_join: 37,
          filtered: '100.00', cost_info: { read_cost: '0.35', eval_cost: '4.04', prefix_cost: '4.39', data_read_per_join: '14K' },
          used_columns: ['id', 'name'],
        },
      },
      {
        table: {
          table_name: 'child', access_type: 'ref', possible_keys: 'PRIMARY', key: 'pid', rows_examined_per_scan: 1,
          rows_produced_per_join: 1, filtered: '100.00',
          cost_info: { read_cost: '18.42', eval_cost: '0.10', prefix_cost: '31.70' },
        },
      },
    ],
  },
})

{
  const m = buildModelFromPlanDocs([myDoc], ['SELECT * FROM parent JOIN child ON child.pid = parent.id'], 'mysql', false)
  const loop = m.nodes.find((n) => n.nameLines[0] === 'Nested Loop')
  assert.ok(loop, 'nested_loop 容器成节点')
  assert.equal(loop.type, 'nested_loops')
  assert.equal(loop.subtreeCost, 31.7, 'query_cost 作子树成本')
  const parent = m.nodes.find((n) => n.nameLines[0] === 'Table Scan')
  assert.equal(parent.type, 'table_scan')
  assert.ok(parent.properties.some((p) => p.name === 'Prefix Cost' && p.value === '4.39'))
  const ref = m.nodes.find((n) => n.nameLines[0] === 'Index Lookup')
  assert.equal(ref.type, 'index_seek')
  assert.ok(!ref.hasActual, '预估无实际统计')
  assert.ok(m.nodes[m.statements[0].rootNodeId].nameLines[0] === 'SELECT')
}

// ── MySQL EXPLAIN ANALYZE 文本 → IR ──
const analyzeText = [
  '-> Nested loop inner join  (cost=4.39 rows=37) (actual time=0.034..0.068 rows=2 loops=1)',
  '    -> Table scan on parent  (cost=0.35 rows=37) (actual time=0.020..0.030 rows=3 loops=1)',
  '    -> Index lookup on child using pid  (cost=0.25 rows=1 per lookup) (actual time=0.010..0.012 rows=1 loops=3)',
].join('\n')

{
  const m = buildModelFromPlanDocs([analyzeText], ['SELECT * FROM parent JOIN child ON child.pid = parent.id'], 'mysql', true)
  const join = m.nodes.find((n) => n.nameLines[0] === 'Nested loop inner join')
  assert.ok(join, '文本树根解析')
  assert.equal(join.actualRows, 2)
  assert.equal(join.estimateRows, 37)
  const lookup = m.nodes.find((n) => /Index lookup/.test(n.nameLines[0]))
  assert.ok(lookup && lookup.estimateExecutions === 3, 'loops 解析（estimateExecutions 承载）')
  assert.ok(lookup.elapsedMs > 0, 'actual time 右端 × loops')
  assert.match(formatTreeText(m), /Index lookup on child using pid\s+rows=3/)
}

// ── 多语句（两档 → 两语句组）与空输入 ──
{
  const m = buildModelFromPlanDocs([pgDoc, myDoc], ['SELECT 1', 'SELECT 2'], 'postgres', false)
  assert.equal(m.statements.length, 2)
  assert.equal(m.statements[1].index, 2)
  assert.equal(m.statements[1].queryText, 'SELECT 2')
  const empty = buildModelFromPlanDocs([], [], 'mysql', false)
  assert.equal(empty.nodes.length, 0)
}

console.log('test-planir: ok')
void NODE_CAP
