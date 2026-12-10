// 执行计划模型（LegacySQL SqlPlanGraph.cs 的逐行移植）：ShowPlanXML → 节点/边/语句/属性包，
// 布局 = mssql azdataGraph 口径（80×80 图标节点、frontier 堆叠、SetX 列距）；另含树文本格式化
// （SqlPlanFormatter.cs 移植）与行数/边宽格式。测量用 canvas（10px sans / Consolas）。

import { OP_CATALOG, LOGICAL_NAMES, PROP_TEMPLATES, HIDDEN_PROPS, BOOL_PROPS, TIE_RANKS, PLAN_ICONS } from './planmeta.js'

export const NODE_CAP = 200
export const NODE_W = 80
export const NODE_H = 80
export const MIN_RANK_WIDTH = 80
export const MAX_LABEL_WIDTH = 200
export const RANK_PADDING = 40
export const MIN_ROW_SPACING = 105
export const GRAPH_PADDING = 25
export const LABEL_TOP = 49
export const LABEL_LINE_HEIGHT = 14
export const EDGE_CORNER_RADIUS = 8
export const ARROW_LEN = 8
export const ARROW_HALF_H = 4.5
export const ROWCOUNT_GAP = 6
const MAX_ORDER = 2147483647

// ── 图标键别名：目录里少数键在 mssql 描摹数据中无对应（WPF 走手绘回退），
//    这里就近映射到同族矢量，避免整类算子退成 catch-all。
const ICON_ALIAS = {
  key_lookup: 'bookmark_lookup', window_spool: 'spool', switch_statement: 'switch',
  if_operator: 'if', delete_operator: 'delete', group_by_apply: 'apply',
  put: 'iterator_catch_all', tfp: 'iterator_catch_all', tsql: 'sql',
  populate_query: 'population_query', local_cube: 'iterator_catch_all',
}

export function planIconKey(key) {
  if (PLAN_ICONS[key]) return key
  const alias = ICON_ALIAS[key]
  return alias && PLAN_ICONS[alias] ? alias : 'iterator_catch_all'
}

// ── XML 小工具 ──

function parseXml(s) {
  const doc = new DOMParser().parseFromString(s, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) throw new Error('invalid plan xml')
  return doc
}
const desc = (el, name) => (el ? Array.from(el.getElementsByTagNameNS('*', name)) : [])
const kids = (el, name) => (el ? Array.from(el.children).filter((e) => e.localName === name) : [])
const attr = (el, name) => (el ? el.getAttribute(name) : null)
const D = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : 0 }
const DOrNull = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : null }

function isNested(relOp) {
  for (let a = relOp.parentNode; a; a = a.parentNode) if (a.localName === 'RelOp') return true
  return false
}
function opEl(relOp) {
  for (const ch of relOp.children) {
    const n = ch.localName
    if (n === 'OutputList' || n === 'Warnings' || n === 'MemoryFractions' || n === 'RunTimeInformation'
      || n === 'MemoryGrantInfo' || n === 'ThreadStat') continue
    return ch
  }
  return null
}
function childRelOps(relOp) {
  const op = opEl(relOp)
  const out = []
  if (!op) return out
  for (const d of desc(op, 'RelOp')) {
    let a = d.parentNode
    while (a && a.localName !== 'RelOp') a = a.parentNode
    if (a === relOp) out.push(d)
  }
  return out
}
const opKey = (raw) => (raw ?? '').replace(/[ -]/g, '')
function prettify(name) {
  let s = ''
  for (const c of name ?? '') {
    if (c >= 'A' && c <= 'Z' && s.length > 0) s += ' '
    s += c
  }
  return s
}
function mergeString(sep, ...items) {
  let s = ''
  for (const it of items) {
    if (!it) continue
    if (s.length > 0) s += sep
    s += it
  }
  return s
}
function F(v) {
  if (!Number.isFinite(v)) return ''
  return v === Math.floor(v)
    ? Math.round(v).toLocaleString('en-US')
    : v.toLocaleString('en-US', { maximumFractionDigits: 3 })
}
function trimFixed(v, digits) {
  if (!Number.isFinite(v)) return ''
  let s = v.toFixed(digits)
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
  return s
}
function formatDataSize(raw, startIndex) {
  const v0 = parseFloat(raw)
  if (!Number.isFinite(v0) || v0 < 0) return raw
  let v = v0, i = startIndex
  while (i < 4 && Math.round(v) >= 10000) { v /= 1024; i++ }
  return Math.round(v) + [' B', ' KB', ' MB', ' GB', ' TB'][i]
}

// ── 显示格式（mssql） ──

export function fmtRowCount(rows) {
  if (rows < 10000) return Math.round(rows).toLocaleString('en-US')
  const units = ['T', 'B', 'M', 'K']
  const sizes = [1e12, 1e9, 1e6, 1e3]
  for (let i = 0; i < units.length; i++) {
    if (rows >= sizes[i]) {
      const v = rows / sizes[i]
      return (Math.round(v * 10) / 10) + units[i]
    }
  }
  return String(Math.round(rows * 10) / 10)
}
export function fmtRowsExact(rows) {
  return rows.toLocaleString('en-US', { maximumFractionDigits: 3 })
}
export function edgeWeight(rows) {
  if (rows <= 0) return 0.5
  return Math.max(0.5, Math.min(0.5 + 0.75 * Math.log10(rows), 6))
}

// ── 文本测量（canvas；与渲染字体一致） ──

let measureCtx
function ctx() {
  if (measureCtx !== undefined) return measureCtx
  try {
    measureCtx = document.createElement('canvas').getContext('2d')
  } catch { measureCtx = null }
  return measureCtx
}
const SANS_FONT = '10px Arial, sans-serif'
const MONO_FONT = "10px Consolas, 'Courier New', monospace"
const widthCache = new Map()
function measure(font, text) {
  const c = ctx()
  if (!c) return text.length * 6
  const key = font + '\u0000' + text
  let w = widthCache.get(key)
  if (w === undefined) {
    c.font = font
    w = c.measureText(text).width
    if (widthCache.size > 20000) widthCache.clear()
    widthCache.set(key, w)
  }
  return w
}
let sansSpace = -1
export function measureSans(text) {
  if (!text) return 0
  if (sansSpace < 0) sansSpace = Math.max(0.5, measure(SANS_FONT, 'x x') - measure(SANS_FONT, 'xx'))
  const lines = text.split('\n')
  let w = 0
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) w += sansSpace
    const line = lines[i].replace(/\r+$/, '')
    if (line.length) w += measure(SANS_FONT, line)
  }
  return w
}
export function measureMono(text) {
  if (!text) return 0
  return measure(MONO_FONT, text)
}

// ── 算子目录 ──

function displayName(key) {
  const op = OP_CATALOG[key]
  if (op) return op.n
  return LOGICAL_NAMES[key] ?? null
}
function opDescription(key) {
  return OP_CATALOG[key]?.d ?? null
}
function opImage(physicalKey, logicalKey) {
  if (logicalKey === 'GatherStreams') return 'parallelism'
  if (logicalKey === 'RepartitionStreams') return 'parallelism_repartition'
  if (logicalKey === 'DistributeStreams') return 'parallelism_distribute'
  const p = OP_CATALOG[physicalKey]
  if (p?.i) return p.i
  const l = OP_CATALOG[logicalKey]
  return l?.i ?? 'iterator_catch_all'
}

// ── 属性包 ──

function makeProp(xmlName, value) {
  if (value == null || value === '') return null
  if (HIDDEN_PROPS.has(xmlName)) return null
  if (BOOL_PROPS.has(xmlName)) {
    const lower = value.toLowerCase()
    if (lower === '1' || lower === 'true') value = 'True'
    else if (lower === '0' || lower === 'false') value = 'False'
  }
  if (xmlName === 'AvgRowSize') value = formatDataSize(value, 0)
  else if (xmlName === 'CachedPlanSize' || xmlName === 'MemoryGrant') value = formatDataSize(value, 1)
  const t = PROP_TEMPLATES[xmlName]
  return {
    name: t ? t.n : prettify(xmlName),
    value,
    tooltip: !!(t && t.t),
    order: t ? t.o : MAX_ORDER,
    long: !!(t && t.l),
    tie: TIE_RANKS[xmlName] ?? 0,
    children: [],
    flatten: false,
  }
}
function addProp(list, xmlName, value) {
  const p = makeProp(xmlName, value)
  if (p) list.push(p)
}
function makeGroup(xmlName) {
  const t = PROP_TEMPLATES[xmlName]
  return {
    name: t ? t.n : prettify(xmlName),
    value: '',
    tooltip: !t || t.t,
    order: t ? t.o : MAX_ORDER,
    long: !!(t && t.l),
    tie: 0,
    children: [],
    flatten: false,
  }
}
function childProp(parentName, name, value, order = 6, long = false) {
  return {
    name, value, tooltip: false, order, long, tie: 0, children: [], flatten: false,
    parentName,
  }
}
function partProp(part, value) {
  const pt = PROP_TEMPLATES[part]
  return childProp(null, pt ? pt.n : part, value, pt ? pt.o : 6)
}

function columnRefDisplay(c) {
  return mergeString('.', attr(c, 'Database'), attr(c, 'Schema'), attr(c, 'Table'), attr(c, 'Column'))
}
function hasScalarAncestor(d, stop) {
  let a = d.parentNode
  while (a && a !== stop) {
    if (a.localName === 'ScalarOperator') return true
    a = a.parentNode
  }
  return false
}
function scalarText(d) {
  const s = attr(d, 'ScalarString')
  if (s != null) return s.trim()
  return d.children.length ? '' : (d.textContent ?? '').trim()
}
function scanTypeSymbol(scanType) {
  switch ((scanType ?? '').toUpperCase()) {
    case 'EQ': return '='
    case 'NE': return '<>'
    case 'GT': return '>'
    case 'GE': return '>='
    case 'LT': return '<'
    case 'LE': return '<='
    default: return null
  }
}
function seekRangeText(el, parts) {
  let any = false
  for (const range of desc(el, '*').filter((d) => d.children.length
    && Array.from(d.children).some((c) => c.localName === 'RangeColumns')
    && Array.from(d.children).some((c) => c.localName === 'RangeExpressions'))) {
    const nm = range.localName
    const label = nm === 'Prefix' || nm === 'PrefixKeys' ? 'Prefix'
      : nm === 'StartRange' || nm === 'StartRangeKeys' ? 'Start'
      : nm === 'EndRange' || nm === 'EndRangeKeys' ? 'End' : prettify(nm)
    const cols = kids(range, 'RangeColumns')
      .flatMap((c) => desc(c, 'ColumnReference')).map(columnRefDisplay).filter((s) => s.length)
    const exprs = kids(range, 'RangeExpressions')
      .flatMap((c) => desc(c, 'ScalarOperator')).map(scalarText).filter((s) => s.length)
    const op = scanTypeSymbol(attr(range, 'ScanType'))
    let line = label + ':'
    if (cols.length) line += ' ' + cols.join(', ')
    if (op) line += ' ' + op
    if (exprs.length) line += ' ' + exprs.join(', ')
    parts.push(line)
    any = true
  }
  return any
}
function predicateText(el) {
  const parts = []
  if (seekRangeText(el, parts)) return parts.join(', ')
  const scalarRoots = desc(el, 'ScalarOperator')
    .filter((d) => !hasScalarAncestor(d, el))
    .map((d) => ({ el: d, text: scalarText(d) }))
    .filter((kv) => kv.text.length)
  for (const d of desc(el, '*')) {
    const nm = d.localName
    if (nm === 'ScalarOperator') {
      const hit = scalarRoots.find((kv) => kv.el === d)
      if (hit) parts.push(hit.text)
    } else if (nm === 'ColumnReference') {
      const inside = scalarRoots.some((kv) => {
        let a = d.parentNode
        while (a && a !== el) { if (a === kv.el) return true; a = a.parentNode }
        return false
      })
      if (inside) continue
      const col = columnRefDisplay(d)
      if (col.length) parts.push(col)
    }
  }
  if (parts.length) return parts.join(', ')
  const raw = (el.textContent ?? '').trim()
  if (raw.length) return raw
  return desc(el, '*').map((d) => (attr(d, 'ScalarString') ?? d.textContent ?? '').trim())
    .filter((v) => v.length).join(', ')
}
function warningDisplay(w) {
  const nm = w.localName
  if (nm === 'SpillToTempDb') {
    const level = attr(w, 'SpillLevel') ?? ''
    const threads = attr(w, 'SpilledThreadCount')
    return 'Operator used tempdb to spill data during execution with spill level ' + level +
      ' and ' + threads + ' spilled thread(s)'
  }
  const cols = desc(w, 'ColumnReference').map(columnRefDisplay).join(', ')
  return cols.length ? cols : (w.textContent ?? '').trim()
}

const PREDICATE_TAGS = new Set(['Predicate', 'Residual', 'BuildResidual', 'ProbeResidual', 'SetPredicate',
  'RemoteQuery', 'PassThru', 'TopExpression', 'SeekPredicate', 'SeekPredicates', 'SeekPredicateNew',
  'OrderBy', 'GroupBy', 'HashKeysBuild', 'HashKeysProbe', 'OuterReferences', 'PartitionColumns', 'DefinedValues'])

function buildNestedElementProps(list, el) {
  const nm = el.localName
  if (nm === 'Object') {
    const t = PROP_TEMPLATES.Object
    let disp = mergeString('.', attr(el, 'Server'), attr(el, 'Database'), attr(el, 'Schema'), attr(el, 'Table'), attr(el, 'Index'))
    disp = mergeString(' ', disp, attr(el, 'Alias'))
    const g = {
      name: t ? t.n : 'Object', value: disp, tooltip: !!(t && t.t), order: t ? t.o : MAX_ORDER,
      long: !!(t && t.l), tie: 0, children: [], flatten: true,
    }
    for (const part of ['Server', 'Database', 'Schema', 'Table', 'Index', 'Alias']) {
      const v = attr(el, part)
      if (v) g.children.push(partProp(part, v))
    }
    const ik = attr(el, 'IndexKind')
    if (ik) g.children.push(childProp(null, 'Index Kind', ik, 203))
    list.push(g)
    return
  }
  if (nm === 'OutputList') {
    const t = PROP_TEMPLATES.OutputList
    const refs = desc(el, 'ColumnReference')
    if (!refs.length) return
    const cols = refs.map(columnRefDisplay).filter((s) => s.length)
    const g = {
      name: t ? t.n : 'Output List', value: cols.join(', '), tooltip: !!(t && t.t),
      order: t ? t.o : MAX_ORDER, long: !!(t && t.l), tie: 0, children: [], flatten: true,
    }
    refs.forEach((c, i) => {
      const item = childProp(null, '[' + (i + 1) + ']', '', 6, true)
      for (const part of ['Database', 'Schema', 'Table', 'Column', 'Alias']) {
        const v = attr(c, part)
        if (v) item.children.push(partProp(part, v))
      }
      if (!item.children.length) item.value = columnRefDisplay(c)
      g.children.push(item)
    })
    list.push(g)
    return
  }
  if (nm === 'RunTimeInformation' || nm === 'MemoryGrantInfo' || nm === 'ThreadStat' || nm === 'Parallel') return
  if (nm === 'Warnings') {
    const t = PROP_TEMPLATES.Warnings
    const g = {
      name: t ? t.n : 'Warnings', value: '', tooltip: !!(t && t.t), order: t ? t.o : MAX_ORDER,
      long: !!(t && t.l), tie: 0, children: [], flatten: false,
    }
    for (const w of el.children) {
      g.children.push(childProp(null, prettify(w.localName), warningDisplay(w), 203, true))
    }
    if (g.children.length) list.push(g)
    return
  }
  if (PREDICATE_TAGS.has(nm)) {
    const t = PROP_TEMPLATES[nm]
    if (!t) return
    const text = predicateText(el)
    if (!text.length) return
    const g = {
      name: t.n, value: text, tooltip: t.t, order: t.o, long: t.l, tie: 0, children: [], flatten: false,
    }
    g.children.push(childProp(null, 'Expression', text, 6, true))
    list.push(g)
    return
  }
  const cols2 = desc(el, 'ColumnReference').map(columnRefDisplay)
  if (cols2.length) {
    const g = makeGroup(nm)
    g.value = cols2.join(', ')
    g.long = true
    for (const c of cols2) g.children.push(childProp(null, 'Column', c, 6, true))
    list.push(g)
    return
  }
  if (el.children.length || el.attributes.length) {
    const inner = []
    for (const a of el.attributes) inner.push(prettify(a.localName) + ': ' + a.value)
    for (const d of desc(el, '*')) if (!d.children.length) inner.push(prettify(d.localName) + ': ' + (d.textContent ?? '').trim())
    if (inner.length) {
      const g = makeGroup(nm)
      g.value = inner.join('; ')
      g.long = true
      list.push(g)
    }
    return
  }
  const text2 = (el.textContent ?? '').trim()
  if (text2.length) addProp(list, nm, text2)
}

// ── 构建 ──

export function buildPlanModel(docs, actualPlan = false) {
  const m = {
    nodes: [], edges: [], statements: [], sourceDocs: docs ? [...docs] : [],
    width: 0, height: 0, truncated: false, actualPlan: !!actualPlan,
  }
  if (!docs) return m
  for (let docIndex = 0; docIndex < docs.length; docIndex++) {
    const doc = docs[docIndex]
    let x
    try { x = parseXml(doc) } catch { continue }
    let docOrdinal = 0
    for (const st of desc(x.documentElement, 'StmtSimple')) {
      if (m.nodes.length >= NODE_CAP) { m.truncated = true; break }
      docOrdinal++
      const sg = {
        queryText: attr(st, 'StatementText') ?? '',
        index: m.statements.length + 1,
        sourceDoc: doc,
        docIndex,
        docOrdinal,
        nodeIds: [],
        rootIds: [],
        rootNodeId: -1,
        totalCost: 0,
        costPctOfBatch: 0,
        missingIndexes: [],
      }
      if (m.nodes.length < NODE_CAP) {
        const stmtNode = addStatementNode(m, st, sg)
        for (const qp of desc(st, 'QueryPlan')) {
          for (const relRoot of kids(qp, 'RelOp')) {
            if (isNested(relRoot)) continue
            if (m.nodes.length >= NODE_CAP) { m.truncated = true; break }
            const childId = addSubtree(m, relRoot, sg, stmtNode)
            if (childId >= 0) link(m, stmtNode, childId)
          }
        }
        sg.totalCost = m.nodes[sg.rootNodeId].cost + m.nodes[sg.rootNodeId].subtreeCost
      }
      for (const g of desc(st, 'MissingIndexGroup')) {
        const mi = Array.from(g.children).find((e) => e.localName === 'MissingIndex')
        if (!mi) continue
        const impact = D(attr(g, 'Impact'))
        sg.missingIndexes.push({
          impactRaw: attr(g, 'Impact'),
          impactPercent: impact <= 1 ? impact * 100 : impact,
          database: attr(mi, 'Database'),
          schema: attr(mi, 'Schema'),
          table: attr(mi, 'Table'),
          equalityColumns: missingIndexCols(mi, 'EQUALITY'),
          inequalityColumns: missingIndexCols(mi, 'INEQUALITY'),
          includeColumns: missingIndexCols(mi, 'INCLUDE'),
        })
      }
      if (sg.nodeIds.length) m.statements.push(sg)
    }
    if (m.nodes.length >= NODE_CAP) { m.truncated = true; break }
  }
  return finishPlanModel(m)
}

/** 模型收尾（成本汇总/占比/逐语句成本属性/布局）——自 buildPlanModel 尾段提取；
 *  P2 的 EXPLAIN-IR 适配器（planir.js）产出同形节点/语句结构后复用本函数收口。 */
export function finishPlanModel(m) {
  const total = m.statements.reduce((a, s) => a + s.totalCost, 0)
  for (const s of m.statements) s.costPctOfBatch = total > 0 ? s.totalCost / total * 100 : 0
  for (const sg of m.statements) computeCosts(m, sg)
  layout(m)
  return m
}

function missingIndexCols(mi, usage) {
  const list = []
  for (const cg of Array.from(mi.children)) {
    if (cg.localName !== 'ColumnGroup' || attr(cg, 'Usage') !== usage) continue
    for (const c of Array.from(cg.children)) if (c.localName === 'Column') list.push(attr(c, 'Name'))
  }
  return list
}

function addStatementNode(m, st, sg) {
  const stmtType = attr(st, 'StatementType') ?? 'SELECT'
  const t = PROP_TEMPLATES
  const n = {
    id: m.nodes.length,
    type: stmtType === 'COND' ? 'if_operator' : 'result',
    name: stmtType,
    nameLines: [stmtType],
    description: null,
    subtreeCost: D(attr(st, 'StatementSubTreeCost')),
    depth: 0,
    cost: 0,
    relativeCost: 0,
    costDisplay: '',
    rowCountDisplay: '',
    actualRows: null,
    actualRowsRead: null,
    estimateRows: null,
    estimateExecutions: null,
    estimateRowsAllExecs: 0,
    avgRowSize: null,
    estimatedRowsRead: null,
    elapsedMs: 0,
    elapsedCpuMs: 0,
    hasWarnings: false,
    hasCriticalWarnings: false,
    isParallel: false,
    hasActual: false,
    x: 0, y: 0, selectionW: NODE_W, selectionH: NODE_H,
    childIds: [],
    parentId: -1,
    properties: [],
    badges: [],
  }
  void t
  m.nodes.push(n)
  sg.nodeIds.push(n.id)
  sg.rootNodeId = n.id
  sg.rootIds.push(n.id)
  buildStatementProperties(n, st)
  return n
}

function link(m, parent, childId) {
  parent.childIds.push(childId)
  const child = m.nodes[childId]
  child.parentId = parent.id
  const rowCount = child.actualRowsRead != null && child.actualRows != null
    ? Math.max(child.actualRowsRead, child.actualRows)
    : child.actualRowsRead ?? child.actualRows ?? child.estimateRows ?? 0
  const e = {
    parentId: parent.id,
    childId,
    rowCount,
    rowSize: child.avgRowSize ?? 0,
    weight: edgeWeight(rowCount),
    properties: [],
  }
  buildEdgeProperties(e, child)
  m.edges.push(e)
}

function addSubtree(m, relOp, sg, parent) {
  const op = opEl(relOp)
  const physicalRaw = attr(relOp, 'PhysicalOp') ?? ''
  const logicalRaw = attr(relOp, 'LogicalOp') ?? ''
  let physicalKey = opKey(physicalRaw)
  let logicalKey = opKey(logicalRaw)
  const lookup = attr(relOp, 'Lookup')
  if (lookup === '1' || (lookup ?? '').toLowerCase() === 'true') {
    if (physicalKey === 'ClusteredIndexSeek') physicalKey = 'KeyLookup'
    if (logicalKey === 'ClusteredIndexSeek') logicalKey = 'KeyLookup'
  }
  if (physicalKey === 'IndexScan' || physicalKey === 'ClusteredIndexScan') {
    if (attr(relOp, 'Storage') === 'ColumnStore') physicalKey = 'ColumnstoreIndexScan'
  } else {
    const objStorage = op ? kids(op, 'Object').map((o) => attr(o, 'Storage')).find((s) => s != null) : null
    if (objStorage === 'ColumnStore') {
      if (physicalKey.endsWith('Delete')) physicalKey = 'ColumnstoreIndexDelete'
      else if (physicalKey.endsWith('Insert')) physicalKey = 'ColumnstoreIndexInsert'
      else if (physicalKey.endsWith('Merge')) physicalKey = 'ColumnstoreIndexMerge'
      else if (physicalKey.endsWith('Update')) physicalKey = 'ColumnstoreIndexUpdate'
    }
  }
  const physicalName = displayName(physicalKey) ?? physicalRaw
  const logicalName = displayName(logicalKey) ?? logicalRaw
  const image = opImage(physicalKey, logicalKey)

  const n = {
    id: m.nodes.length,
    type: image,
    description: opDescription(physicalKey) ?? opDescription(logicalKey),
    subtreeCost: D(attr(relOp, 'TotalSubtreeCost') ?? attr(relOp, 'EstimatedTotalSubtreeCost')),
    estimateRows: DOrNull(attr(relOp, 'EstimateRows')) ?? DOrNull(attr(relOp, 'StatementEstRows')),
    estimateExecutions: DOrNull(attr(relOp, 'EstimateExecutions')),
    avgRowSize: DOrNull(attr(relOp, 'AvgRowSize')),
    estimatedRowsRead: DOrNull(attr(relOp, 'EstimatedRowsRead')),
    nameLines: [physicalName],
    depth: 0,
    cost: 0,
    relativeCost: 0,
    costDisplay: '',
    rowCountDisplay: '',
    actualRows: null,
    actualRowsRead: null,
    estimateRowsAllExecs: 0,
    elapsedMs: 0,
    elapsedCpuMs: 0,
    hasWarnings: false,
    hasCriticalWarnings: false,
    isParallel: false,
    hasActual: false,
    x: 0, y: 0, selectionW: NODE_W, selectionH: NODE_H,
    childIds: [],
    parentId: -1,
    object: null,
    properties: [],
    badges: [],
  }
  if (n.estimateExecutions == null) {
    const reb = DOrNull(attr(relOp, 'EstimateRebinds'))
    const rwd = DOrNull(attr(relOp, 'EstimateRewinds'))
    if (reb != null && rwd != null) n.estimateExecutions = reb + rwd + 1
  }
  n.estimateRowsAllExecs = (n.estimateRows ?? 0) * (n.estimateExecutions ?? 0)
  const objEl = op ? Array.from(op.children).find((e) => e.localName === 'Object') ?? null : null
  if (objEl) {
    n.object = {
      database: attr(objEl, 'Database') || null,
      schema: attr(objEl, 'Schema') || null,
      table: attr(objEl, 'Table') || null,
      index: attr(objEl, 'Index') || null,
      alias: attr(objEl, 'Alias') || null,
    }
    let line = mergeString('.', attr(objEl, 'Table'), attr(objEl, 'Index'))
    line = mergeString(' ', line, attr(objEl, 'Alias'))
    if (line.length) n.nameLines.push(line)
  } else if (logicalRaw.length && logicalName !== physicalName) {
    n.nameLines.push('(' + logicalName + ')')
  }
  n.name = n.nameLines.join('\n')
  m.nodes.push(n)
  sg.nodeIds.push(n.id)
  n.depth = parent.depth + 1

  const rti = [...kids(relOp, 'RunTimeInformation'), ...(op ? kids(op, 'RunTimeInformation') : [])]
  n.hasActual = rti.length > 0
  let rows = 0, rowsRead = 0
  const elapsed = [], cpu = []
  for (const r of rti) {
    for (const rtc of Array.from(r.children)) {
      if (rtc.localName !== 'RunTimeCountersPerThread') continue
      rows += D(attr(rtc, 'ActualRows'))
      rowsRead += D(attr(rtc, 'ActualRowsRead'))
      if (attr(rtc, 'ActualElapsedms') != null) elapsed.push(D(attr(rtc, 'ActualElapsedms')))
      if (attr(rtc, 'ActualCPUms') != null) cpu.push(D(attr(rtc, 'ActualCPUms')))
    }
  }
  if (rti.length) {
    n.actualRows = rows
    if (rowsRead > 0) n.actualRowsRead = rowsRead
    n.elapsedMs = elapsed.length ? Math.max(...elapsed) : 0
    n.elapsedCpuMs = cpu.reduce((a, b) => a + b, 0)
  }
  if (n.actualRows != null) n.rowCountDisplay = String(Math.round(n.actualRows))
  else {
    let est = n.estimateRows ?? 0
    if (n.estimateExecutions != null) est *= n.estimateExecutions
    n.rowCountDisplay = String(Math.round(est))
  }

  const warnEl = (op ? kids(op, 'Warnings')[0] : null) ?? kids(relOp, 'Warnings')[0] ?? null
  n.hasWarnings = !!warnEl
  n.hasCriticalWarnings = !!warnEl && Array.from(warnEl.children)
    .some((w) => w.localName === 'NoJoinPredicate' && attr(w, 'NoJoinPredicate') !== '0')
  n.isParallel = !!op && kids(op, 'Parallel').length > 0
  if (n.hasWarnings) n.badges.push({ type: n.hasCriticalWarnings ? 'critical' : 'warning', tooltip: 'Warnings' })
  if (n.isParallel) n.badges.push({ type: 'parallel', tooltip: 'Parallel Execution' })

  buildRelOpProperties(n, relOp, op, objEl)

  for (const k of childRelOps(relOp)) {
    if (m.nodes.length >= NODE_CAP) { m.truncated = true; break }
    const childId = addSubtree(m, k, sg, n)
    if (childId >= 0) link(m, n, childId)
  }
  return n.id
}

function buildRelOpProperties(n, relOp, op, objEl) {
  const p = n.properties
  addProp(p, 'PhysicalOp', displayName(opKey(attr(relOp, 'PhysicalOp') ?? '')) ?? attr(relOp, 'PhysicalOp'))
  addProp(p, 'LogicalOp', displayName(opKey(attr(relOp, 'LogicalOp') ?? '')) ?? attr(relOp, 'LogicalOp'))
  for (const a of relOp.attributes) {
    if (a.localName !== 'PhysicalOp' && a.localName !== 'LogicalOp') addProp(p, a.localName, a.value)
  }
  for (const el of Array.from(relOp.children)) {
    if (el.localName === 'OutputList' || el.localName === 'Warnings' || el.localName === 'MemoryFractions')
      buildNestedElementProps(p, el)
  }
  if (attr(relOp, 'EstimateExecutions') == null)
    addProp(p, 'EstimateExecutions', F(n.estimateExecutions ?? 1))
  if (n.estimateRows != null)
    addProp(p, 'EstimateRowsAllExecs', F(n.estimateRows * (n.estimateExecutions ?? 1)))
  if (n.hasActual) buildRunTimeProps(n, relOp, op, p)
  if (op) {
    for (const a of op.attributes) addProp(p, a.localName, a.value)
    for (const el of Array.from(op.children)) buildNestedElementProps(p, el)
  }
  for (let i = p.length - 1; i >= 0; i--) {
    if (p.slice(0, i).some((q) => q.name === p[i].name)) p.splice(i, 1)
  }
}

function buildRunTimeProps(n, relOp, op, p) {
  const counters = [...kids(relOp, 'RunTimeInformation'), ...(op ? kids(op, 'RunTimeInformation') : [])]
    .flatMap((r) => Array.from(r.children)).filter((e) => e.localName === 'RunTimeCountersPerThread')
  if (!counters.length) return
  const vals = (name) => counters.filter((c) => attr(c, name) != null).map((c) => D(attr(c, name)))
  const total = (name) => vals(name).reduce((a, b) => a + b, 0)
  addProp(p, 'ActualRows', F(n.actualRows ?? 0))
  const batches = total('Batches')
  if (batches > 0) addProp(p, 'ActualBatches', F(batches))
  addProp(p, 'ActualRebinds', F(total('ActualRebinds')))
  addProp(p, 'ActualRewinds', F(total('ActualRewinds')))
  addProp(p, 'ActualExecutions', F(total('ActualExecutions')))
  if (n.actualRowsRead != null && n.actualRowsRead > 0) addProp(p, 'ActualRowsRead', F(n.actualRowsRead))
  const locally = total('ActualLocallyAggregatedRows')
  if (locally > 0) addProp(p, 'ActualLocallyAggregatedRows', F(locally))
  const mode = counters.filter((c) => D(attr(c, 'ActualExecutions')) > 0)
    .map((c) => attr(c, 'ActualExecutionMode')).find((v) => v != null)
  if (mode != null) addProp(p, 'ActualExecutionMode', mode)
  const joinType = counters.map((c) => attr(c, 'ActualJoinType')).find((v) => v != null)
  if (joinType != null) addProp(p, 'ActualJoinType', joinType)
  const elapsed = vals('ActualElapsedms')
  const cpu = vals('ActualCPUms')
  if (elapsed.length || cpu.length) {
    const g = makeGroup('ActualTimeStatistics')
    if (elapsed.length) addProp(g.children, 'ActualElapsedms', F(Math.max(...elapsed)))
    if (cpu.length) addProp(g.children, 'ActualCPUms', F(cpu.reduce((a, b) => a + b, 0)))
    p.push(g)
  }
  const ioNames = ['ActualScans', 'ActualLogicalReads', 'ActualPhysicalReads', 'ActualPageServerReads',
    'ActualReadAheads', 'ActualPageServerReadAheads', 'ActualLobLogicalReads', 'ActualLobPhysicalReads',
    'ActualLobPageServerReads', 'ActualLobReadAheads', 'ActualLobPageServerReadAheads']
  const ioGroup = makeGroup('ActualIOStatistics')
  for (const ion of ioNames) {
    const v = vals(ion)
    if (v.length) addProp(ioGroup.children, ion, F(v.reduce((a, b) => a + b, 0)))
  }
  if (ioGroup.children.length) p.push(ioGroup)
  const mgGroup = makeGroup('ActualMemoryGrantStats')
  for (const mg of ['InputMemoryGrant', 'OutputMemoryGrant', 'UsedMemoryGrant']) {
    const v = vals(mg)
    if (!v.length) continue
    let sum = v.reduce((a, b) => a + b, 0)
    if (v.length > 1 && counters.map((c) => D(attr(c, 'Thread'))).some((t) => t === 0)) {
      const t0c = counters.find((c) => D(attr(c, 'Thread')) === 0 && attr(c, mg) != null)
      const t0 = t0c ? D(attr(t0c, mg)) : 0
      if (mg !== 'UsedMemoryGrant') sum -= t0
    }
    addProp(mgGroup.children, mg, F(sum))
  }
  if (mgGroup.children.length) p.push(mgGroup)
}

function buildEdgeProperties(e, child) {
  const add = (xmlName, value) => {
    const prop = makeProp(xmlName, value)
    if (prop) e.properties.push(prop)
  }
  if (child.actualRows != null) add('ActualRows', F(child.actualRows))
  if (child.actualRowsRead != null) add('ActualRowsRead', F(child.actualRowsRead))
  if (child.avgRowSize != null) add('AvgRowSize', F(child.avgRowSize) + ' B')
  if (child.estimateRows != null) add('EstimateRows', F(child.estimateRows))
  if (child.estimateRowsAllExecs > 0) add('EstimateRowsAllExecs', F(child.estimateRowsAllExecs))
  add('EstimatedDataSize', F((child.avgRowSize ?? 0) * (child.estimateRows ?? 0)) + ' B')
}

function buildStatementProperties(n, st) {
  for (const a of st.attributes) addProp(n.properties, a.localName, a.value)
  for (const el of Array.from(st.children)) {
    if (el.localName !== 'QueryPlan') continue
    for (const a of el.attributes) addProp(n.properties, a.localName, a.value)
    const cfg = Array.from(el.children).find((e) => e.localName === 'MemoryGrantInfo')
    if (cfg) for (const a of cfg.attributes) addProp(n.properties, a.localName, a.value)
  }
}

function computeCosts(m, sg) {
  const root = m.nodes[sg.rootNodeId]
  for (const id of sg.nodeIds) {
    const n = m.nodes[id]
    const childSub = n.childIds.reduce((a, c) => a + m.nodes[c].subtreeCost, 0)
    n.cost = Math.max(0, n.subtreeCost - childSub)
    n.relativeCost = root.subtreeCost > 0 ? n.cost / root.subtreeCost : 0
    const opCost = makeProp('EstimatedOperatorCost',
      trimFixed(n.cost, 7) + ' (' + Math.round(n.relativeCost * 100) + '%)')
    const subCost = makeProp('EstimatedSubtreeCost', trimFixed(n.subtreeCost, 7))
    if (subCost) n.properties.unshift(subCost)
    if (opCost) n.properties.unshift(opCost)
    let pct = n.relativeCost * 100
    if (n.type !== 'result' && n.type !== 'if_operator') {
      if (sg.nodeIds.length < 20) pct = Math.round(pct)
      n.costDisplay = trimFixed(pct, 2) + '%'
    } else n.costDisplay = ''
  }
}

// ── 布局（executionPlanModel.ts） ──

class LayoutFrontier {
  constructor() { this.points = [] }
  getY(level) {
    let y = 0
    for (const p of this.points) {
      if (level < p.level) break
      y = Math.max(y, p.y)
    }
    return y
  }
  update(level, y) {
    let idx = this.points.findIndex((p) => p.level >= level)
    if (idx === -1) this.points.push({ level, y })
    else if (this.points[idx].level === level) this.points[idx] = { level, y: Math.max(this.points[idx].y, y) }
    else this.points.splice(idx, 0, { level, y })
    const insertIdx = this.points.findIndex((p) => p.level === level)
    const insertY = this.points[insertIdx].y
    let end = insertIdx + 1
    while (end < this.points.length && this.points[end].y <= insertY) end++
    this.points.splice(insertIdx + 1, end - insertIdx - 1)
  }
}

function layout(m) {
  if (!m.nodes.length) { m.width = m.height = 0; return }
  const byId = new Map(m.nodes.map((n) => [n.id, n]))
  for (const n of m.nodes) {
    const lines = n.nameLines
    const longest = lines.length ? Math.max(...lines.map(measureMono)) : 0
    n.selectionW = Math.min(MAX_LABEL_WIDTH, Math.max(NODE_W, Math.ceil(longest) + 8))
    n.selectionH = Math.max(NODE_H + 6, LABEL_TOP + Math.max(1, lines.length) * LABEL_LINE_HEIGHT + 10)
  }
  m.width = m.height = 0
  const getKids = (n) => n.childIds.map((id) => byId.get(id))
  const hasBranchingAncestor = (n) => {
    let cur = n
    while (cur) {
      if (cur.childIds.length >= 2) return true
      cur = cur.parentId >= 0 ? byId.get(cur.parentId) : null
    }
    return false
  }
  const setDepth = (n, level) => {
    n.depth = level
    for (const k of getKids(n)) setDepth(k, level + 1)
  }
  let rowSpacing = MIN_ROW_SPACING
  const setX = (n, x, level, maxLevels) => {
    n.x = x
    const curW = measureSans(n.nameLines.join('\n'))
    const kidList = getKids(n)
    const maxChildW = kidList.length ? Math.max(...kidList.map((k) => measureSans(k.nameLines.join('\n')))) : 0
    let spacing = curW / 2 + maxChildW / 2
    if (kidList.length > 1 && hasBranchingAncestor(n)) spacing += Math.max(0, maxChildW - MAX_LABEL_WIDTH)
    spacing = Math.max(spacing, MIN_RANK_WIDTH)
    let maxChildLevel = level
    for (const k of kidList) maxChildLevel = Math.max(maxChildLevel, setX(k, x + spacing + RANK_PADDING, level + 1, maxLevels))
    maxLevels.set(n.id, maxChildLevel)
    return maxChildLevel
  }
  const setY = (n, requestedY, frontier, maxLevels) => {
    const maxChildLevel = maxLevels.get(n.id) ?? n.depth
    const y = Math.max(requestedY, frontier.getY(maxChildLevel))
    n.y = y
    let cy = y
    for (const k of getKids(n)) {
      setY(k, cy, frontier, maxLevels)
      cy += rowSpacing
    }
    frontier.update(n.depth, y + rowSpacing)
  }
  for (const sg of m.statements) {
    for (const id of sg.nodeIds) setDepth(byId.get(id), 0)
    rowSpacing = MIN_ROW_SPACING
    for (const id of sg.nodeIds) rowSpacing = Math.max(rowSpacing, 45 + Math.max(1, byId.get(id).nameLines.length) * 10)
    const maxLevels = new Map()
    setX(byId.get(sg.rootNodeId), GRAPH_PADDING, 0, maxLevels)
    setY(byId.get(sg.rootNodeId), 5, new LayoutFrontier(), maxLevels)
    for (const id of sg.nodeIds) {
      const n = byId.get(id)
      m.width = Math.max(m.width, n.x + Math.max(NODE_W, n.selectionW) - (n.selectionW - NODE_W) / 2)
      m.height = Math.max(m.height, n.y + n.selectionH)
    }
  }
  m.width += GRAPH_PADDING
  m.height += GRAPH_PADDING
}

// ── 缺失索引 ──

export function missingIndexScript(mi) {
  const cols = mi.equalityColumns.concat(mi.inequalityColumns).join(',')
  let s = 'CREATE NONCLUSTERED INDEX [<Name of Missing Index, sysname,>]\n'
    + 'ON ' + mi.schema + '.' + mi.table + ' (' + cols + ')\n'
  if (mi.includeColumns.length) s += 'INCLUDE (' + mi.includeColumns.join(',') + ')'
  return s
}
export function missingIndexCaption(mi) {
  return 'Missing Index (Impact ' + mi.impactRaw + '): ' + missingIndexScript(mi).replace(/\n/g, ' ')
}
export function missingIndexQuery(mi, sourceName) {
  return '/*\nMissing Index Details from ' + sourceName + '\n'
    + 'The Query Processor estimates that implementing the following index could improve the query cost by '
    + mi.impactRaw + '%.\n*/\n\nUSE ' + mi.database + '\nGO\n' + missingIndexScript(mi) + '\nGO\n'
}

// ── 树文本（SqlPlanFormatter.cs 移植） ──

const TREE_MAX_CHARS = 48 * 1024
const TREE_MAX_OPS = 400
const XML_MAX_CHARS = 60 * 1024
const STATEMENT_TEXT_EXCERPT = 120

const truncate = (s, max) => (!s || s.length <= max ? s ?? '' : s.slice(0, max) + '…')

export function formatPlanTree(docs, actual = false, target = undefined) {
  void actual
  if (!docs || !docs.length) return '// (no plan document returned)'
  const sb = { s: '', add(x) { this.s += x } }
  let stmtIndex = 0
  for (let docIndex = 0; docIndex < docs.length; docIndex++) {
    const doc = docs[docIndex]
    let x
    try { x = parseXml(doc) } catch {
      if (!target) {
        sb.add('// 解析失败（非完整 XML——可能被护栏截断），原文如下:\n')
        sb.add(truncate(doc, 2048) + '\n')
      }
      continue
    }
    const stmts = desc(x.documentElement, 'StmtSimple')
    if (!stmts.length) {
      stmtIndex++
      if (!target) appendTreeStatement(sb, stmtIndex, null, x.documentElement)
      continue
    }
    let docOrdinal = 0
    for (const st of stmts) {
      docOrdinal++
      stmtIndex++
      const hit = !target
        || (target.docIndex === docIndex && target.docOrdinal === docOrdinal)
      if (!hit) continue
      if (sb.s.length >= TREE_MAX_CHARS) break
      appendTreeStatement(sb, stmtIndex, st, st)
    }
    if (!target && sb.s.length >= TREE_MAX_CHARS) {
      sb.add('…[已截断：输出超 ' + TREE_MAX_CHARS + ' 字符上限——可按语句拆开剖析，或 format=xml / 面板导出 .sqlplan 取全量]\n')
      break
    }
  }
  return sb.s
}

function appendTreeStatement(sb, index, stmt, searchRoot) {
  const budget = { remaining: TREE_MAX_OPS, skipped: 0 }
  const text = attr(stmt, 'StatementText')
  const type = attr(stmt, 'StatementType')
  const estRows = attr(stmt, 'StatementEstRows')
  const cost = attr(stmt, 'StatementSubTreeCost')
  sb.add('## stmt ' + index)
  if (type) sb.add(' ' + type)
  const meta = []
  if (estRows != null) meta.push('est_rows=' + estRows)
  if (cost != null) meta.push('cost=' + cost)
  if (meta.length) sb.add('  ' + meta.join(' '))
  sb.add('\n')
  if (text != null && text !== '')
    sb.add('   text: ' + truncate(text.replace(/\r/g, ' ').replace(/\n/g, ' '), STATEMENT_TEXT_EXCERPT) + '\n')

  for (const pl of desc(searchRoot, 'ParameterList').slice(0, 1)) {
    for (const cr of Array.from(pl.children)) {
      if (cr.localName !== 'ColumnReference') continue
      const col = attr(cr, 'Column')
      const compiled = attr(cr, 'ParameterCompiledValue')
      const runtime = attr(cr, 'ParameterRuntimeValue')
      if (col == null) continue
      sb.add('   param ' + col + ' compiled=' + (compiled ?? '?') + (runtime != null ? ' runtime=' + runtime : '') + '\n')
    }
  }
  for (const mg of desc(searchRoot, 'MemoryGrantInfo').slice(0, 1)) {
    const granted = attr(mg, 'GrantedMemory') ?? attr(mg, 'GrantMemory')
    if (granted != null) sb.add('   memory grant: ' + granted + ' KB\n')
  }
  for (const group of desc(searchRoot, 'MissingIndexGroup')) {
    const impact = attr(group, 'Impact')
    for (const mi of Array.from(group.children)) {
      if (mi.localName !== 'MissingIndex') continue
      const eq = columnGroupText(mi, 'EQUALITY')
      const ine = columnGroupText(mi, 'INEQUALITY')
      const inc = columnGroupText(mi, 'INCLUDE')
      const cols = []
      if (eq) cols.push('equality: ' + eq)
      if (ine) cols.push('inequality: ' + ine)
      if (inc) cols.push('include: ' + inc)
      sb.add('   missing index' + (impact != null ? ' (impact ' + impact + ')' : '') + ': '
        + (attr(mi, 'Database') ?? '') + (attr(mi, 'Schema') ?? '') + (attr(mi, 'Table') ?? '')
        + (cols.length ? '  ' + cols.join('; ') : '') + '\n')
    }
  }

  let roots = desc(searchRoot, 'QueryPlan').flatMap((qp) => kids(qp, 'RelOp'))
  if (!roots.length && stmt) roots = desc(stmt, 'RelOp').filter((r) => !isNested(r))
  const rootCost = roots.length ? parseFloat(attr(roots[0], 'TotalSubtreeCost')) || 0 : 0
  for (const root of roots) appendTreeRelOp(sb, root, 0, rootCost, budget)
  if (budget.skipped > 0)
    sb.add('   …[' + budget.skipped + ' 算子因预算截断——按子树成本保序展示；完整计划可 format=xml 重取或面板「计划」页导出 .sqlplan]\n')
}

function columnGroupText(mi, usage) {
  const cols = []
  for (const cg of Array.from(mi.children)) {
    if (cg.localName !== 'ColumnGroup' || attr(cg, 'Usage') !== usage) continue
    for (const c of Array.from(cg.children))
      if (c.localName === 'Column') cols.push((attr(c, 'Name') ?? '').replace(/^\[|\]$/g, ''))
  }
  return cols.length ? cols.join(', ') : null
}

function treeActualRows(relOp) {
  const rtis = [...kids(relOp, 'RunTimeInformation')]
  const op = opEl(relOp)
  if (op) rtis.push(...kids(op, 'RunTimeInformation'))
  let total = 0, any = false
  for (const rti of rtis) {
    for (const rtc of Array.from(rti.children)) {
      if (rtc.localName !== 'RunTimeCountersPerThread') continue
      const raw = attr(rtc, 'ActualRows')
      if (raw != null && Number.isFinite(parseFloat(raw))) { total += parseFloat(raw); any = true }
    }
  }
  return any ? String(total) : null
}
function treeWarnings(relOp) {
  const sources = [...kids(relOp, 'Warnings')]
  const op = opEl(relOp)
  if (op) sources.push(...kids(op, 'Warnings'))
  const names = []
  for (const w of sources) for (const ch of Array.from(w.children)) names.push(ch.localName)
  return names.length ? Array.from(new Set(names)).join(',') : null
}
function appendTreeRelOp(sb, relOp, depth, rootCost, budget) {
  if (budget.remaining <= 0 || sb.s.length >= TREE_MAX_CHARS) { budget.skipped++; return }
  budget.remaining--
  const indent = ' '.repeat(2 + depth * 2)
  const physical = attr(relOp, 'PhysicalOp') ?? attr(relOp, 'LogicalOp') ?? '?'
  const estRows = attr(relOp, 'EstimateRows')
  const subtreeCost = attr(relOp, 'TotalSubtreeCost')
  let line = indent + physical
  if (estRows != null) line += ' rows=' + estRows
  const act = treeActualRows(relOp)
  if (act) line += ' act=' + act
  if (subtreeCost != null) {
    line += ' cost=' + subtreeCost
    const c = parseFloat(subtreeCost)
    if (rootCost > 0 && Number.isFinite(c)) line += ' (' + (c / rootCost * 100).toFixed(1) + '%)'
  }
  const warnings = treeWarnings(relOp)
  if (warnings) line += '  ⚠ ' + warnings
  sb.add(line + '\n')
  const children = childRelOps(relOp)
    .map((r) => ({ r, c: parseFloat(attr(r, 'TotalSubtreeCost')) || 0 }))
    .sort((a, b) => b.c - a.c)
  for (const { r } of children) appendTreeRelOp(sb, r, depth + 1, rootCost, budget)
}

export function formatPlanXml(docs, maxChars = XML_MAX_CHARS) {
  if (!docs || !docs.length) return '// (no plan document returned)'
  let s = ''
  for (const d of docs) {
    if (s.length >= maxChars) break
    if (s.length + d.length > maxChars) { s += d.slice(0, maxChars - s.length); break }
    s += d
  }
  if (s.length >= maxChars) s += '\n…[已截断：输出超 ' + maxChars + ' 字符上限——完整 XML 可走面板导出 .sqlplan（P2）]'
  return s
}
