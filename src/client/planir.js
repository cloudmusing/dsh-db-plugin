// 执行计划 IR 适配（P2，方案 §6）：PostgreSQL / MySQL 的 EXPLAIN 输出 → planmodel 同形模型，
// 供 planview/引用/db_plan 消费——ShowPlanXML 路径（buildPlanModel）一行不动，本模块只做「加法」。
//
// 三个入口：
//   buildModelFromPlanDocs(docs, stmts, engine, actual) → planmodel 形状的模型（含 treeTextAll）
//   formatTreeText(model)                                → 缩进文本树（计划树页签/引用全文）
// IR 节点内构：{op, icon, detail?, cost?, rowsEst?, rowsActual?, loops?, elapsedMs?, props[[k,v]], children[]}
// MySQL EXPLAIN ANALYZE（8.0.18+）为缩进文本树——解析行（-> op (cost=.. rows=..) (actual time=.. rows=.. loops=..)）。

import { finishPlanModel, NODE_CAP, edgeWeight } from './planmodel.js'

// ── IR → planmodel 节点形状 ──

const prop = (name, value, { long = false, order = 100 } = {}) =>
  (value == null || value === '' ? null : {
    name, value: String(value), tooltip: false, order, long, tie: 0, children: [], flatten: false,
  })
const group = (name, entries, { order = 200, long = false } = {}) => {
  const children = entries.map(([k, v]) => prop(k, v, { long: true })).filter(Boolean)
  if (!children.length) return null
  return { name, value: '', tooltip: false, order, long, tie: 0, children, flatten: false }
}

function mkNode(m, sg, parent, ir) {
  const n = {
    id: m.nodes.length,
    type: ir.icon,
    description: null,
    subtreeCost: Number(ir.cost) || 0,
    estimateRows: Number.isFinite(Number(ir.rowsEst)) ? Number(ir.rowsEst) : null,
    estimateExecutions: Number.isFinite(Number(ir.loops)) && ir.loops > 0 ? ir.loops : null,
    avgRowSize: null,
    estimatedRowsRead: null,
    nameLines: [ir.op],
    depth: 0,
    cost: 0,
    relativeCost: 0,
    costDisplay: '',
    rowCountDisplay: '',
    actualRows: Number.isFinite(Number(ir.rowsActual)) ? Number(ir.rowsActual) : null,
    actualRowsRead: null,
    estimateRowsAllExecs: 0,
    elapsedMs: Number(ir.elapsedMs) || 0,
    elapsedCpuMs: 0,
    hasWarnings: !!ir.warning,
    hasCriticalWarnings: false,
    isParallel: !!ir.parallel,
    hasActual: Number.isFinite(Number(ir.rowsActual)),
    x: 0, y: 0, selectionW: 80, selectionH: 80,
    childIds: [],
    parentId: -1,
    object: ir.object ?? null,
    properties: [],
    badges: [],
  }
  if (ir.detail) n.nameLines.push(ir.detail)
  if (ir.object) {
    const seg = [ir.object.table, ir.object.index].filter(Boolean).join('.')
    if (seg) n.nameLines.push(seg + (ir.object.alias ? ` ${ir.object.alias}` : ''))
  }
  n.name = n.nameLines.join('\n')
  m.nodes.push(n)
  sg.nodeIds.push(n.id)
  n.depth = parent ? parent.depth + 1 : 0
  // 属性包（细节字段全量展开——AI 引用/悬停消费；排序：行/耗时 → 对象 → 其余）
  const props = [
    prop('Estimated Rows', ir.rowsEst),
    prop('Estimated Executions (loops)', ir.loops),
    prop('Actual Rows', ir.rowsActual),
    prop('Actual Total Time (ms)', ir.elapsedMs),
    ...(ir.props || []).map(([k, v]) => prop(k, v, { long: true })),
  ].filter(Boolean)
  n.properties.push(...props)
  if (ir.warning) n.properties.push(prop('Warnings', ir.warning, { long: true, order: 300 }))
  n.rowCountDisplay = String(Math.round(n.actualRows ?? n.estimateRows ?? 0))
  if (ir.warning) n.badges.push({ type: 'warning', tooltip: 'Warnings' })
  if (n.isParallel) n.badges.push({ type: 'parallel', tooltip: 'Parallel Execution' })
  if (parent) linkPlanEdge(m, parent, n)
  for (const c of ir.children ?? []) {
    if (m.nodes.length >= NODE_CAP) { m.truncated = true; break }
    mkNode(m, sg, n, c)
  }
  return n
}

function linkPlanEdge(m, parent, child) {
  parent.childIds.push(child.id)
  child.parentId = parent.id
  const rowCount = child.actualRows ?? child.estimateRows ?? 0
  const e = {
    parentId: parent.id,
    childId: child.id,
    rowCount,
    rowSize: 0,
    weight: edgeWeight(rowCount),
    properties: [
      prop('Actual Rows', child.actualRows),
      prop('Estimated Rows', child.estimateRows),
    ].filter(Boolean),
  }
  m.edges.push(e)
}

/** docs：EXPLAIN 输出的 JSON 字符串数组（一语句一档）；stmts：对应语句文本；actual：EXPLAIN ANALYZE。 */
export function buildModelFromPlanDocs(docs, stmts, engine, actual = false) {
  const m = {
    nodes: [], edges: [], statements: [],
    sourceDocs: docs ? [...docs] : [],
    width: 0, height: 0, truncated: false,
    actualPlan: !!actual, engine,
  }
  if (!docs?.length) return m
  const parse = (doc) => {
    const s = String(doc).trim()
    if (s.startsWith('{') || s.startsWith('[')) return { json: JSON.parse(s) }
    return { text: s }   // MySQL EXPLAIN ANALYZE 文本树
  }
  for (let i = 0; i < docs.length; i++) {
    if (m.nodes.length >= NODE_CAP) { m.truncated = true; break }
    const { json, text } = parse(docs[i])
    const irRoots = json
      ? (engine === 'postgres' ? pgDocToIR(json) : mysqlJsonToIR(json))
      : mysqlAnalyzeTextToIR(text)
    const sg = {
      queryText: stmts?.[i] ?? '',
      index: m.statements.length + 1,
      sourceDoc: String(docs[i]),
      docIndex: i,
      docOrdinal: 1,
      nodeIds: [],
      rootIds: [],
      rootNodeId: -1,
      totalCost: 0,
      costPctOfBatch: 0,
      missingIndexes: [],
    }
    // 语句头节点（result 图标；携带引擎级统计——PG Planning/Execution Time、MySQL 查询成本）
    const headProps = (Array.isArray(json) ? json[0] : json)?.headerProps ?? []
    const head = mkNode(m, sg, null, {
      op: stmtTypeOf(stmts?.[i] ?? ''),
      icon: 'result',
      props: [['Statement Text', sg.queryText || null], ...headProps],
    })
    sg.rootNodeId = head.id
    sg.rootIds.push(head.id)
    for (const root of irRoots) {
      if (m.nodes.length >= NODE_CAP) { m.truncated = true; break }
      mkNode(m, sg, head, root)
    }
    const rootCost = m.nodes[sg.rootNodeId]
    sg.totalCost = irRoots.reduce((a, r) => a + (Number(r.cost) || 0), 0)
    void rootCost
    if (sg.nodeIds.length) m.statements.push(sg)
  }
  finishPlanModel(m)
  m.treeTextAll = formatTreeText(m)
  return m
}

function stmtTypeOf(sql) {
  const w = (/^[\s(;]*([A-Za-z]+)/.exec(String(sql ?? '')) || [])[1]
  return (w ?? 'QUERY').toUpperCase()
}

/** 缩进文本树（计划「树」页签与「全部计划引用」共用）。 */
export function formatTreeText(m) {
  if (!m?.statements?.length) return '// (no plan document returned)'
  const byId = new Map(m.nodes.map((n) => [n.id, n]))
  const line = (n) => {
    const rows = n.actualRows != null ? `rows=${n.rowCountDisplay}(实际)` : `rows=${n.rowCountDisplay}`
    const cost = n.subtreeCost > 0 ? `cost=${Math.round(n.subtreeCost * 100) / 100}` : ''
    const t = n.elapsedMs > 0 ? `time=${Math.round(n.elapsedMs * 1000) / 1000}ms` : ''
    return [n.nameLines[0], rows, cost, t].filter(Boolean).join('  ')
  }
  const walk = (n, depth, out) => {
    out.push('  '.repeat(depth) + line(n))
    for (const c of n.childIds) walk(byId.get(c), depth + 1, out)
  }
  const parts = []
  for (const sg of m.statements) {
    const head = [`// 语句 ${sg.index}${m.engine ? '（' + m.engine + (m.actualPlan ? '·actual' : '·estimated') + '）' : ''}`,
      sg.queryText ? '// ' + sg.queryText.split('\n')[0].slice(0, 160) : '']
    const out = []
    walk(byId.get(sg.rootNodeId), 0, out)
    parts.push([...head.filter(Boolean), ...out].join('\n'))
  }
  return parts.join('\n\n')
}

// ── PostgreSQL：EXPLAIN (FORMAT JSON[, ANALYZE]) → IR ──

const PG_ICON = {
  'Seq Scan': 'table_scan', 'Sample Scan': 'table_scan', 'Tid Scan': 'table_scan', 'CTE Scan': 'table_scan',
  'Index Scan': 'index_seek', 'Index Only Scan': 'index_scan', 'Bitmap Heap Scan': 'table_scan',
  'Bitmap Index Scan': 'bitmap', 'WorkTable Scan': 'table_scan', 'Function Scan': 'table_valued_function',
  'Foreign Scan': 'remote_scan', 'Custom Scan': 'iterator_catch_all', 'Values Scan': 'const_table_get',
  'Subquery Scan': 'project', 'Named Tuplestore Scan': 'table_scan',
  'Nested Loop': 'nested_loops', 'Hash Join': 'hash_match', 'Merge Join': 'merge_join',
  'Sort': 'sort', 'Incremental Sort': 'sort', 'Materialize': 'spool', 'Memoize': 'spool',
  'Aggregate': 'aggregate', 'GroupAggregate': 'stream_aggregate', 'HashAggregate': 'aggregate',
  'Group': 'aggregate', 'WindowAgg': 'window_aggregate', 'Result': 'result', 'ProjectSet': 'project',
  'Limit': 'top', 'Unique': 'aggregate', 'SetOp': 'union', 'LockRows': 'assert', 'Row Count': 'top',
  'Gather': 'parallelism', 'Gather Merge': 'parallelism', 'Parallel Append': 'parallelism',
  'Append': 'concatenation', 'Merge Append': 'concatenation', 'Recursive Union': 'union',
  'BitmapAnd': 'bitmap', 'BitmapOr': 'bitmap', 'ModifyTable': 'insert',
  'Hash': 'batch_hash_table_build', 'Nested Loop Left Join': 'nested_loops', 'Assert': 'assert',
}

function pgNodeToIR(node) {
  const type = String(node['Node Type'] ?? 'Unknown')
  const props = []
  const push = (k, v) => { if (v != null && v !== '' && typeof v !== 'object') props.push([k, v]) }
  push('Relation Name', node['Relation Name'])
  push('Alias', node['Alias'])
  push('Join Type', node['Join Type'])
  push('Strategy', node['Strategy'])
  push('Partial Mode', node['Partial Mode'])
  push('Operation', node['Operation'])   // ModifyTable: Insert/Update/Delete
  push('Index Name', node['Index Name'])
  push('Filter', node['Filter'])
  push('Index Cond', node['Index Cond'])
  push('Recheck Cond', node['Recheck Cond'])
  push('Rows Removed by Filter', node['Rows Removed by Filter'])
  push('Rows Removed by Index Recheck', node['Rows Removed by Index Recheck'])
  push('Hash Cond', node['Hash Cond'])
  push('Merge Cond', node['Merge Cond'])
  push('Sort Key', Array.isArray(node['Sort Key']) ? node['Sort Key'].join(', ') : node['Sort Key'])
  push('Sort Method', node['Sort Method'])
  push('Sort Space Used', node['Sort Space Used'] != null ? `${node['Sort Space Used']} ${node['Sort Space Type'] ?? 'B'}` : null)
  push('Hash Buckets', node['Hash Buckets'])
  push('Hash Batches', node['Hash Batches'])
  push('Original Hash Batches', node['Original Hash Batches'])
  push('Peak Memory Usage', node['Peak Memory Usage'] != null ? `${node['Peak Memory Usage']} kB` : null)
  push('Parent Relationship', node['Parent Relationship'])
  push('CTE Name', node['CTE Name'])
  push('Function Name', node['Function Name'])
  push('Output', Array.isArray(node.Output) ? node.Output.join(', ') : null)
  const blocks = ['Shared Hit Blocks', 'Shared Read Blocks', 'Shared Dirtied Blocks', 'Shared Written Blocks',
    'Local Hit Blocks', 'Local Read Blocks', 'Temp Read Blocks', 'Temp Written Blocks']
  const blockEntries = blocks.filter((k) => node[k] != null && node[k] !== 0).map((k) => [k, node[k]])
  const loops = Number(node['Actual Loops'])
  const ir = {
    op: node['Join Type'] && !type.includes('Join') && node['Join Type'] !== 'Inner'
      ? `${type} (${node['Join Type']} Join)`.replace('Nested Loop (', 'Nested Loop (')
      : type,
    icon: PG_ICON[type]
      ?? (node['Join Type'] && PG_ICON[`${type} ${node['Join Type']} Join`])
      ?? 'iterator_catch_all',
    detail: [node['Relation Name'] ?? node['Index Name'] ?? node['CTE Name'], node['Alias']]
      .filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' ') || null,
    cost: Number(node['Total Cost']) || undefined,   // PG Total Cost 为累计口径（=subtree 语义）
    rowsEst: Number(node['Plan Rows']),
    rowsActual: node['Actual Rows'] != null ? Number(node['Actual Rows']) * (Number.isFinite(loops) && loops > 0 ? loops : 1) : undefined,
    loops: Number.isFinite(loops) && loops > 0 ? loops : undefined,
    elapsedMs: node['Actual Total Time'] != null
      ? Number(node['Actual Total Time']) * (Number.isFinite(loops) && loops > 0 ? loops : 1)
      : undefined,
    parallel: node['Parallel Aware'] === true,
    props: [...props, ...blockEntries],
    children: (node.Plans ?? []).map(pgNodeToIR),
  }
  if (node['Operation']) {
    const mod = String(node['Operation']).toLowerCase()
    ir.icon = mod.includes('delete') ? 'delete' : mod.includes('update') ? 'update' : 'insert'
    ir.op = `ModifyTable (${node['Operation']})`
  }
  return ir
}

/** PG EXPLAIN (FORMAT JSON) 文档（pg 解析为数组 [ {Plan, Planning Time, Execution Time} ]）。 */
function pgDocToIR(json) {
  const arr = Array.isArray(json) ? json : [json]
  const out = []
  for (const doc of arr) {
    if (doc?.headerProps === undefined && doc) {
      doc.headerProps = [
        doc['Planning Time'] != null ? ['Planning Time (ms)', doc['Planning Time']] : null,
        doc['Execution Time'] != null ? ['Execution Time (ms)', doc['Execution Time']] : null,
      ].filter(Boolean)
    }
    if (doc?.Plan) out.push(pgNodeToIR(doc.Plan))
  }
  return out
}

// ── MySQL：EXPLAIN FORMAT=JSON → IR；EXPLAIN ANALYZE 文本 → IR ──

const MYSQL_ACCESS = {
  ALL: ['Table Scan', 'table_scan'],
  index: ['Index Scan', 'index_scan'],
  range: ['Index Range Scan', 'index_seek'],
  ref: ['Index Lookup', 'index_seek'],
  eq_ref: ['Index Lookup (unique)', 'index_seek'],
  ref_or_null: ['Index Lookup (nullable)', 'index_seek'],
  const: ['Const Lookup', 'const_table_get'],
  system: ['System Table', 'const_table_get'],
  fulltext: ['Fulltext Scan', 'udx'],
}

const MYSQL_CONTAINER_ICON = {
  nested_loop: ['Nested Loop', 'nested_loops'],
  ordering_operation: ['Sort', 'sort'],
  grouping_operation: ['Aggregate', 'group_by_aggregate'],
  duplicates_removal: ['Distinct', 'aggregate'],
  window: ['Window', 'window_aggregate'],
  query_specification: ['Modify', 'update'],
  set_operation: ['Set Operation', 'union'],
  rollup: ['Rollup', 'aggregate'],
  having: ['Having', 'filter'],
}

/** 递归走 MySQL EXPLAIN JSON：容器键 → 中间节点；table 键 → 叶子。 */
function mysqlJsonToIR(json, keyName) {
  if (json == null || typeof json !== 'object') return []
  if (Array.isArray(json)) return json.flatMap((v) => mysqlJsonToIR(v, keyName))
  const out = []
  for (const [k, v] of Object.entries(json)) {
    if (k === 'cost_info' || k === 'used_columns' || k === 'select_id' || k === 'message' || k === 'warning') continue
    if (k === 'table') {
      const [opName, icon] = MYSQL_ACCESS[String(v.access_type ?? 'ALL')] ?? [String(v.access_type ?? 'Scan'), 'iterator_catch_all']
      const props = [
        ['Access Type', v.access_type],
        ['Possible Keys', v.possible_keys],
        ['Key', v.key],
        ['Key Length', v.key_length],
        ['Used Key Parts', Array.isArray(v.used_key_parts) ? v.used_key_parts.join(', ') : v.used_key_parts],
        ['Ref', v.ref],
        ['Rows Examined per Scan', v.rows_examined_per_scan],
        ['Rows Produced per Join', v.rows_produced_per_join],
        ['Filtered', v.filtered != null ? `${v.filtered}%` : null],
        ['Attached Condition', v.attached_condition],
        ['Read Cost', v.cost_info?.read_cost],
        ['Eval Cost', v.cost_info?.eval_cost],
        ['Prefix Cost', v.cost_info?.prefix_cost],
        ['Data Read per Join', v.cost_info?.data_read_per_join],
      ]
      out.push({
        op: opName,
        icon,
        detail: v.table_name ?? null,
        cost: Number(v.cost_info?.prefix_cost) || undefined,   // prefix_cost=累计口径
        rowsEst: Number(v.rows_produced_per_scan ?? v.rows_examined_per_scan ?? v.rows_produced_per_join),
        rowsActual: v.actual_rows_passed != null ? Number(v.actual_rows_passed) : undefined,
        props,
        object: { table: v.table_name ?? null, alias: null, index: v.key ?? null },
        children: [],
      })
      continue
    }
    if (k === 'query_block' && v && typeof v === 'object') {
      // 块级 query_cost 属于整个块（挂在 query_block.cost_info，不在 nested_loop 上）——
      // 权威值：无条件覆盖首个子容器的兜底子树成本（childSum 只是缺省估计）
      const kids = mysqlJsonToIR(v)
      const qc = v.cost_info?.query_cost
      if (qc != null && kids.length) kids[0] = { ...kids[0], cost: Number(qc) }
      out.push(...kids)
      continue
    }
    if (v && typeof v === 'object' && MYSQL_CONTAINER_ICON[k]) {
      const [opName, icon] = MYSQL_CONTAINER_ICON[k]
      const children = mysqlJsonToIR(v)
      // 容器自身 cost：query_cost（子树）或子节点累计
      const own = v.cost_info?.query_cost ?? v.query_cost
      const childSum = children.reduce((a, c) => a + (Number(c.cost) || 0), 0)
      out.push({
        op: opName,
        icon,
        detail: k === 'set_operation' ? (v.operation ?? null) : null,
        cost: own != null ? Number(own) : childSum,
        props: own != null ? [['Query Cost', own]] : [],
        children,
      })
      continue
    }
    // 其余对象键（query_block、condition 处理、table 嵌套等）：下钻
    if (v && typeof v === 'object') out.push(...mysqlJsonToIR(v, k))
  }
  return out
}

/** MySQL EXPLAIN ANALYZE 文本树 → IR：
 *  行形如 "  -> Nested loop inner join  (cost=4.39 rows=37) (actual time=0.0344..0.0679 rows=2 loops=1)"。 */
function mysqlAnalyzeTextToIR(text) {
  const lines = String(text ?? '').split('\n').filter((l) => l.includes('->') || /Actual time|cost=/.test(l))
  const stack = []   // {depth, ir}
  const roots = []
  for (const raw of lines) {
    const m = /^(\s*)(?:->\s*)?(.+)$/.exec(raw)
    if (!m) continue
    const depth = Math.floor(m[1].replace(/\t/g, '  ').length / 2)
    let body = m[2].trim()
    if (!body || body.startsWith('->')) body = body.replace(/^->\s*/, '')
    if (!body) continue
    const costM = /cost=([\d.]+)/.exec(body)
    const rowsM = /\brows=(\d+)/.exec(body)
    const actualM = /actual time=([\d.]+)\.\.([\d.]+)/.exec(body)
    const actualRowsM = /actual time=[\d.]+\.\.[\d.]+\s+rows=(\d+)/.exec(body)
    const loopsM = /\bloops=(\d+)/.exec(body)
    const opName = body.split(/\s{2,}|\(/)[0].trim() || body.trim()
    const props = [
      ['Cost Info', (body.match(/\([^)]*cost=[^)]*\)/) ?? [null])[0]],
      ['Actual Info', (body.match(/\([^)]*actual time=[^)]*\)/) ?? [null])[0]],
    ]
    const loops = loopsM ? Number(loopsM[1]) : undefined
    const ir = {
      op: opName.replace(/\s+/g, ' '),
      icon: mysqlOpIcon(opName),
      cost: costM ? Number(costM[1]) : undefined,
      rowsEst: rowsM ? Number(rowsM[1]) : undefined,
      rowsActual: actualRowsM ? Number(actualRowsM[1]) * (loops && loops > 1 ? loops : 1) : undefined,
      loops,
      elapsedMs: actualM ? Number(actualM[2]) * (loops && loops > 0 ? loops : 1) : undefined,
      props,
      children: [],
    }
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop()
    if (!stack.length) roots.push(ir)
    else stack[stack.length - 1].ir.children.push(ir)
    stack.push({ depth, ir })
  }
  return roots
}

function mysqlOpIcon(op) {
  const s = op.toLowerCase()
  if (s.includes('table scan')) return 'table_scan'
  if (s.includes('index scan')) return 'index_scan'
  if (s.includes('index range')) return 'index_seek'
  if (/index lookup|ref access/.test(s)) return 'index_seek'
  if (s.includes('nested loop')) return 'nested_loops'
  if (s.includes('hash join')) return 'hash_match'
  if (s.includes('join')) return 'join'
  if (s.includes('sort')) return 'sort'
  if (s.includes('group') || s.includes('aggregate')) return 'group_by_aggregate'
  if (s.startsWith('insert')) return 'insert'
  if (s.startsWith('update')) return 'update'
  if (s.startsWith('delete')) return 'delete'
  return 'iterator_catch_all'
}
