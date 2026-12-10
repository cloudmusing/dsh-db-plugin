// 执行计划视图 —— 完全复刻 LegacySQL SqlPlanGraph.cs（mssql execution plan react 控件）：
// 语句卡片（Query cost + 单行查询 + 缺失索引）| 80×80 图标节点图（根在左、边从子流回父）| 右侧 35px 图标条
// | 缩放/查找/高亮浮层 | 520px 指标 tooltip | 400px 属性面板 | 自适应视口 | 树文本（计划 XML）档。
// 模型与布局在 planmodel.js（逐行移植）；本文件只负责 DOM 结构/交互/样式类。

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  buildPlanModel, formatPlanTree, fmtRowCount, fmtRowsExact, planIconKey,
  missingIndexScript, missingIndexCaption, missingIndexQuery,
  NODE_W, NODE_H, GRAPH_PADDING, LABEL_TOP, LABEL_LINE_HEIGHT, EDGE_CORNER_RADIUS,
  ARROW_LEN, ARROW_HALF_H, ROWCOUNT_GAP, measureMono,
} from './planmodel.js'
import { PLAN_ICONS } from './planmeta.js'
import { KEYWORDS, FUNCTIONS } from './sqlkeywords.js'
import { buildPlanNodeQuote, buildPlanStatementQuote, buildPlanAllQuote, makeQuoteFile } from './quote.js'
import { ContextMenu, contextPoint } from './contextmenu.jsx'
import { api } from './api.js'

const TOOLBAR_NATURAL_H = 362
const TOOLBAR_PAD_H = 4
const PROPS_DEFAULT_W = 400
const PROPS_MIN_W = 295
const MIN_HOST_H = 260
const MIN_VIEW_H = 366
const AUTO_FIT_MAX_ZOOM = 0.95
const FIND_COMPARATORS = ['Equals', 'Contains', '>', '<', '>=', '<=', '<>']
const HIGHLIGHT_METRICS = [
  'Actual Elapsed Time', 'Actual Elapsed CPU Time', 'Cost', 'Subtree Cost',
  'Actual Number of Rows For All Executions', 'Number of Rows Read', 'Off',
]
const ICON_COLORS = {
  foreground: 'currentColor',
  blue: '#3794FF',
  purple: '#B180D7',
  red: '#F14C4C',
  green: '#89D185',
  yellow: '#CCA700',
}
// mssql collapse_light / expand_light（viewBox 0 0 2048 2048，方框内减号/加号）
const COLLAPSE_PATH = 'M504 1792q-75 0-143-30t-120-82-82-120-31-144V504q0-75 30-143t82-120 120-82 144-31h912q75 0 143 30t120 82 82 120 31 144v912q0 75-30 143t-82 120-120 82-144 31H504zm909-128q50 0 95-20t80-55 55-80 21-96V507q0-50-20-95t-55-80-80-55-96-21H507q-50 0-95 20t-80 55-55 80-21 96v906q0 50 20 95t55 80 80 55 96 21h906zm-837-640q-26 0-45-19t-19-45q0-26 19-45t45-19h768q26 0 45 19t19 45q0 26-19 45t-45 19H576z'
const EXPAND_PATH = 'M504 1792q-75 0-143-30t-120-82-82-120-31-144V504q0-75 30-143t82-120 120-82 144-31h912q75 0 143 30t120 82 82 120 31 144v912q0 75-30 143t-82 120-120 82-144 31H504zm909-128q50 0 95-20t80-55 55-80 21-96V507q0-50-20-95t-55-80-80-55-96-21H507q-50 0-95 20t-80 55-55 80-21 96v906q0 50 20 95t55 80 80 55 96 21h906zm-517-640H576q-26 0-45-19t-19-45q0-26 19-45t45-19h320V576q0-26 19-45t45-19q26 0 45 19t19 45v320h320q26 0 45 19t19 45q0 26-19 45t-45 19h-320v320q0 26-19 45t-45 19q-26 0-45-19t-19-45v-320z'

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const truncateText = (v, max) => (!v || v.length <= max ? v ?? '' : v.slice(0, max).trimEnd() + '...')
const collapseSpaces = (v) => (!v ? v : v.split(/\s+/).filter(Boolean).join(' '))
const isSqlProp = (name) => {
  const lower = (name ?? '').toLowerCase()
  return lower.includes('statement') || lower.includes('predicate') || lower.includes('residual')
    || lower.includes('defined values') || lower.includes('output list') || lower.includes('scalar string')
}

function tooltipValue(p) {
  if (p.children.length > 0 && (!p.value || p.flatten)) {
    return p.children.map((c) => c.name + ': ' + tooltipValue(c)).join(', ')
  }
  return p.value ?? ''
}

/** smooth-step（edgeGeometry：父右把手 → 子左把手，r=8） */
function smoothStepPath(sx, sy, tx, ty, radius = EDGE_CORNER_RADIUS) {
  const dx = tx - sx
  const dy = ty - sy
  if (Math.abs(dy) < 0.5 || Math.abs(dx) < 2 * radius) {
    return 'M ' + sx + ' ' + sy + ' L ' + tx + ' ' + ty
  }
  const midX = sx + dx / 2
  const sign = dy >= 0 ? 1 : -1
  let r = Math.min(radius, Math.abs(dy) / 2, Math.min(Math.abs(midX - sx), Math.abs(tx - midX)) - 1)
  if (r < 0) r = 0
  return 'M ' + sx + ' ' + sy
    + ' L ' + (midX - r) + ' ' + sy
    + ' Q ' + midX + ' ' + sy + ' ' + midX + ' ' + (sy + sign * r)
    + ' L ' + midX + ' ' + (ty - sign * r)
    + ' Q ' + midX + ' ' + ty + ' ' + (midX + r) + ' ' + ty
    + ' L ' + tx + ' ' + ty
}

/** scrollExecutionPlanAxis 原式：只在 delta 方向移动，贴边即止；整图放得下则不动。 */
function scrollAxis(offset, delta, planStart, planEnd, viewSize, zoom) {
  const far = viewSize - planEnd * zoom
  const near = -planStart * zoom
  if (far >= near) return offset
  if (delta > 0) return offset <= far ? offset : Math.max(offset - delta, far)
  if (delta < 0) return offset >= near ? offset : Math.min(offset - delta, near)
  return offset
}

// ── T-SQL 单行着色（TSqlColorizer.TokenizeLine 的浏览器版）──

function tokenizeLine(line, state) {
  const out = []
  let lastCls = null
  const push = (text, cls) => {
    if (!text) return
    if (lastCls === cls && out.length) out[out.length - 1][0] += text
    else { out.push([text, cls]); lastCls = cls }
  }
  let i = 0
  while (i < line.length) {
    if (state.block) {
      const end = line.indexOf('*/', i)
      if (end < 0) { push(line.slice(i), 'com'); break }
      push(line.slice(i, end + 2), 'com')
      i = end + 2
      state.block = false
      continue
    }
    const c = line[i]
    if (c === '-' && line[i + 1] === '-') { push(line.slice(i), 'com'); break }
    if (c === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2)
      if (end < 0) { push(line.slice(i), 'com'); state.block = true; break }
      push(line.slice(i, end + 2), 'com')
      i = end + 2
      continue
    }
    if (c === "'" || ((c === 'N' || c === 'n') && line[i + 1] === "'")) {
      const start = i
      if (c !== "'") i++
      i++
      while (i < line.length) {
        if (line[i] === "'" && line[i + 1] === "'") { i += 2; continue }
        if (line[i] === "'") { i++; break }
        i++
      }
      push(line.slice(start, i), 'str')
      continue
    }
    if (c === '[') {
      const start = i
      i++
      while (i < line.length) {
        if (line[i] === ']' && line[i + 1] === ']') { i += 2; continue }
        if (line[i] === ']') { i++; break }
        i++
      }
      push(line.slice(start, i), 'brk')
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(line[i + 1] ?? ''))) {
      const start = i
      while (i < line.length && /[0-9.]/.test(line[i])) i++
      push(line.slice(start, i), 'num')
      continue
    }
    if (/[A-Za-z_@#$]/.test(c)) {
      const start = i
      while (i < line.length && /[A-Za-z0-9_@#$]/.test(line[i])) i++
      const word = line.slice(start, i)
      const upper = word.toUpperCase()
      let cls = ''
      if (upper.startsWith('@@')) cls = 'sysobj'
      else if (KEYWORDS.has(upper)) cls = 'kw'
      else if (FUNCTIONS.has(upper)) cls = 'fn'
      else if (upper.startsWith('SP_') || upper.startsWith('XP_')) cls = 'proc'
      push(word, cls)
      continue
    }
    if ('(),.;=<>+-*/%!&|^~:'.includes(c)) { push(c, 'op'); i++; continue }
    push(c, '')
    i++
  }
  return out
}

function SqlLineText({ text }) {
  const tokens = useMemo(() => {
    const state = { block: false }
    const lines = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
    const out = []
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) out.push([' ', '', 1], ['\u21B5', 'nl'], [' ', '', 2])
      for (const [t, cls] of tokenizeLine(lines[i], state)) out.push([t, cls, i])
    }
    return out
  }, [text])
  return <>{tokens.map(([t, cls], i) => (cls ? <span key={i} className={'dbw-pl-tok-' + cls}>{t}</span> : <Fragment key={i}>{t}</Fragment>))}</>
}

function PlanIcon({ type, size = 30 }) {
  const icon = PLAN_ICONS[planIconKey(type)] ?? PLAN_ICONS.iterator_catch_all
  if (!icon) return null
  const vb = icon.vb || 128
  return (
    <svg className="dbw-pl-icon" width={size} height={size} viewBox={'0 0 ' + vb + ' ' + vb} aria-hidden="true">
      {/* 路径数据按 WPF Geometry.Parse 描摹（EvenOdd），SVG 默认 nonzero 会把嵌套轮廓糊成实心 */}
      {icon.layers.map(([kind, d], i) => <path key={i} d={d} fill={ICON_COLORS[kind] || 'currentColor'} fillRule="evenodd" />)}
    </svg>
  )
}

// ── tooltip（executionPlanTooltip.ts：标题截50 / 描述 / 指标网格 skipFirst / footer 截100）──

/** 浮层挂在主题根内，才能继承 --dbw-* 变量（portal 到 body 会丢失主题）。 */
function portalThemeRoot() {
  if (typeof document === 'undefined') return null
  return document.querySelector('.dbw-root.force-dark') ?? document.querySelector('.dbw-root') ?? document.body
}

/** 在 "表.索引 [别名]"（或 Object 属性值）里定位索引名：索引前须紧邻 '.'，
 *  索引后须是结尾或空格——防止把表名中的同名子串当成索引。 */
function splitIndexText(text, obj) {
  if (!obj?.index || !text) return null
  const i = text.lastIndexOf(obj.index)
  if (i < 0) return null
  const before = text.slice(0, i)
  const after = text.slice(i + obj.index.length)
  if (before && !before.endsWith('.')) return null
  if (after && after[0] !== ' ') return null
  return [before, obj.index, after]
}

/** 计划 XML 的 Object/ColumnReference 属性带方括号定界符（Database="[DCLXJ]"），
 *  送 SQL 前必须还原成裸名，否则库名被当成字面量 [DCLXJ] 而报“对象名无效”。 */
function unquoteIdent(name) {
  if (typeof name !== 'string') return name
  const m = /^\[(.*)\]$/.exec(name)
  return m ? m[1].replace(/]]/g, ']') : name
}

function IndexNameSpan({ obj, onIndexEnter, onIndexLeave, children }) {
  return (
    <span className="dbw-pl-idxname"
      onMouseEnter={(e) => onIndexEnter?.(obj, e)}
      onMouseLeave={() => onIndexLeave?.()}>{children}</span>
  )
}

/** 索引定义浮层：异步读取 sys.indexes/sys.index_columns 后返回 CREATE INDEX 文本。 */
function IndexDefTip({ tip }) {
  const tipRef = useRef(null)
  useLayoutEffect(() => {
    const el = tipRef.current
    if (!el) return
    const w = el.offsetWidth || 320
    const h = el.offsetHeight || 60
    const vw = window.innerWidth || 1024
    const vh = window.innerHeight || 768
    let left = tip.x
    let top = tip.y
    if (left + w > vw - 4) left = Math.max(4, Math.min(left, vw - w - 6))
    if (top + h > vh - 4) top = Math.max(4, Math.min(top, vh - h - 6))
    el.style.left = left + 'px'
    el.style.top = top + 'px'
  }, [tip])
  return createPortal(
    <div ref={tipRef} className={'dbw-pl-idxtip' + (tip.status === 'error' ? ' error' : '')}
      style={{ left: tip.x, top: tip.y }}>
      {tip.status === 'loading' ? (
        <span className="dbw-pl-idxloading">正在读取索引定义…</span>
      ) : tip.status === 'error' ? (
        '无法读取索引定义：' + tip.error
      ) : (
        <>
          <div className="dbw-pl-idxtiphead">索引定义{tip.disabled ? '（已禁用）' : ''}</div>
          <div className="dbw-pl-idxtiptext">{tip.definition}</div>
        </>
      )}
    </div>,
    portalThemeRoot(),
  )
}

function PlanTooltip({ tip, byId, edges, onClose, onIndexEnter, onIndexLeave }) {
  let titleLines = []
  let description = null
  let properties = []
  let skipFirst = false
  let includeFooter = false
  let node = null
  if (tip.kind === 'node') {
    node = byId.get(tip.id)
    if (!node) return null
    titleLines = node.nameLines
    description = node.description
    properties = node.properties
    skipFirst = true
    includeFooter = true
  } else {
    const edge = edges[tip.idx]
    if (!edge) return null
    titleLines = ['Execution plan details']
    properties = edge.properties
  }
  const withIndex = (text, max) => {
    const parts = node ? splitIndexText(text, node.object) : null
    if (!parts) return truncateText(text, max)
    return (
      <>
        {parts[0]}
        <IndexNameSpan obj={node.object} onIndexEnter={onIndexEnter} onIndexLeave={onIndexLeave}>{parts[1]}</IndexNameSpan>
        {parts[2]}
      </>
    )
  }
  const ordered = properties.filter((p) => p.tooltip)
    .sort((a, b) => (a.order - b.order) || (a.tie - b.tie))
  const metrics = ordered.slice(skipFirst ? 1 : 0).filter((p) => !p.long || !includeFooter)
  const footers = includeFooter ? ordered.filter((p) => p.long) : []
  const tipRef = useRef(null)
  // 先按锚点隐形布局、量出实际尺寸，再向视口内回收：下方/右侧放不下就整体上移/左移，
  // 避免下半屏节点弹出的高属性浮层被窗口底边裁掉（高度动态，旧 clamp 的 vh-120 不够用）。
  useLayoutEffect(() => {
    const el = tipRef.current
    if (!el) return
    const w = el.offsetWidth || 520
    const h = el.offsetHeight || 120
    const vw = window.innerWidth || 1024
    const vh = window.innerHeight || 768
    let left = tip.x
    let top = tip.y
    if (left + w > vw - 4) left = Math.max(4, Math.min(left, vw - w - 6))
    if (top + h > vh - 4) top = Math.max(4, Math.min(top, vh - h - 6))
    el.style.left = left + 'px'
    el.style.top = top + 'px'
    el.style.visibility = 'visible'
  }, [tip])
  return createPortal(
    <div ref={tipRef} className="dbw-pl-tip" style={{ left: tip.x, top: tip.y, visibility: 'hidden' }} onPointerDown={(e) => e.stopPropagation()}>
      <div className="dbw-pl-tiphead">
        <button className="dbw-pl-tipx" title="Close" onClick={onClose}>✕</button>
        <div className="dbw-pl-tiptitles">
          {titleLines.map((line, i) => (
            <div className="dbw-pl-tiptitle" key={i}
              title={node && splitIndexText(line, node.object) ? undefined : line}>{withIndex(line, 50)}</div>
          ))}
        </div>
      </div>
      <div className="dbw-pl-tipbody">
        {description ? <div className="dbw-pl-tipdesc" title={description}>{description}</div> : null}
        {metrics.map((m, i) => {
          const full = tooltipValue(m)
          const sql = isSqlProp(m.name)
          return (
            <Fragment key={i}>
              <div className="dbw-pl-tiprow">
                <div className="dbw-pl-tipname" title={m.name}>{m.name}</div>
                <div className={'dbw-pl-tipval' + (sql ? ' sql' : '')} title={full}>
                  {sql ? full.trim() : collapseSpaces(full)}
                </div>
              </div>
              <div className="dbw-pl-tipsep" />
            </Fragment>
          )
        })}
        {footers.map((f, i) => {
          const full = tooltipValue(f).trim()
          const isObj = f.name === 'Object'
          const split = isObj && node ? splitIndexText(full, node.object) : null
          return (
            <div className="dbw-pl-tipfoot" key={'f' + i}>
              <div className="dbw-pl-tipfname">{f.name}</div>
              <div className="dbw-pl-tipfval" title={split ? undefined : full}>
                {isObj ? withIndex(full, 100) : truncateText(full, 100)}
              </div>
            </div>
          )
        })}
      </div>
    </div>,
    portalThemeRoot(),
  )
}

// ── 属性面板（SqlPlanPropsPane）──

function buildPropItems(props) {
  const items = []
  let next = 0
  const add = (list, parent, level) => {
    for (const p of list) {
      if (!p.value && p.children.length === 0) continue
      const item = {
        id: next++, name: p.name ?? '', value: p.value ?? '', parent, level,
        displayOrder: p.order ?? 1e6, tie: p.tie ?? 0, children: [],
      }
      items.push(item)
      const selfId = item.id
      for (const c of p.children) add([c], selfId, level + 1)
    }
  }
  add(props, -1, 0)
  for (const it of items) it.children = items.filter((x) => x.parent === it.id).map((x) => x.id)
  return items
}

function PropsPane({ node, width, onClose, onIndexEnter, onIndexLeave }) {
  const [sortMode, setSortMode] = useState(0)
  const [expanded, setExpanded] = useState(() => new Set())
  const [filter, setFilter] = useState('')
  const [fullValue, setFullValue] = useState(null)

  useEffect(() => { setExpanded(new Set()) }, [node.id])
  useEffect(() => {
    if (!fullValue) return
    const onKey = (e) => { if (e.key === 'Escape') setFullValue(null) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [fullValue])

  const items = useMemo(() => buildPropItems(node.properties), [node])
  const sorted = useMemo(() => {
    const map = new Map()
    for (const it of items) {
      const arr = map.get(it.parent) || []
      arr.push(it)
      map.set(it.parent, arr)
    }
    const cmp = (a, b) => {
      if (sortMode === 1) return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      if (sortMode === 2) return a.name > b.name ? -1 : a.name < b.name ? 1 : 0
      return (a.displayOrder - b.displayOrder) || (a.tie - b.tie)
    }
    const out = []
    const rec = (parent) => {
      const arr = [...(map.get(parent) || [])]
      arr.sort(cmp)
      for (const it of arr) { out.push(it); rec(it.id) }
    }
    rec(-1)
    return out
  }, [items, sortMode])
  const q = filter.trim()
  const kept = useMemo(() => {
    if (!q) return sorted
    const byId = new Map(sorted.map((i) => [i.id, i]))
    const keep = new Set()
    for (const it of sorted) {
      if (it.name.includes(q) || it.value.includes(q)) {
        keep.add(it.id)
        let cur = it
        while (cur.parent >= 0) {
          keep.add(cur.parent)
          cur = byId.get(cur.parent)
          if (!cur) break
        }
      }
    }
    return sorted.filter((i) => keep.has(i.id))
  }, [sorted, q])
  const rows = useMemo(() => {
    if (q) return kept
    const byId = new Map(kept.map((i) => [i.id, i]))
    return kept.filter((it) => {
      let cur = it
      while (cur.parent >= 0) {
        const par = byId.get(cur.parent)
        if (!par || !expanded.has(par.id)) return false
        cur = par
      }
      return true
    })
  }, [kept, expanded, q])

  const toggle = (id) => setExpanded((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  const expandAll = () => setExpanded(new Set(items.filter((i) => i.children.length > 0).map((i) => i.id)))
  const collapseAll = () => setExpanded(new Set())

  return (
    <div className="dbw-pl-props" style={{ width }}>
      <div className="dbw-pl-propshead">
        <span className="dbw-pl-propsheadtitle">Properties</span>
        <button className="dbw-pl-propsx" title="Close" onClick={onClose}>✕</button>
      </div>
      <div className="dbw-pl-propsname" title={(node.name ?? '').split('\n').join(' ')}>{(node.name ?? '').split('\n').join(' ')}</div>
      <div className="dbw-pl-propstools">
        <button className="dbw-pl-ptool" title="Importance" onClick={() => setSortMode(0)}>⇊</button>
        <button className="dbw-pl-ptool" title="Alphabetical" onClick={() => setSortMode(1)}>A↓</button>
        <button className="dbw-pl-ptool" title="Reverse Alphabetical" onClick={() => setSortMode(2)}>A↑</button>
        <button className="dbw-pl-ptool" title="Expand All" onClick={expandAll}>⊞</button>
        <button className="dbw-pl-ptool" title="Collapse All" onClick={collapseAll}>⊟</button>
        <input className="dbw-pl-propsfilter" placeholder="Filter for any field..." value={filter}
          onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="dbw-pl-propscols"><span>Name</span><span>Value</span></div>
      <div className="dbw-pl-propslist">
        {rows.map((it) => {
          const isGroup = it.children.length > 0
          const open = expanded.has(it.id)
          const isIndex = it.name === 'Index' && node.object?.index && it.value === node.object.index
          return (
            <div className={'dbw-pl-proprow' + (isGroup ? ' grp' : '')} key={it.id}>
              <div className="dbw-pl-propnamecell" style={{ paddingLeft: 8 + it.level * 16 }}>
                {isGroup ? (
                  <button className="dbw-pl-chev" onClick={() => toggle(it.id)}>{open ? '▾' : '▸'}</button>
                ) : it.level > 0 ? <span className="dbw-pl-chevsp" /> : null}
                <span className={'dbw-pl-propname' + (isGroup ? ' grp' : '')} title={it.name}>{it.name}</span>
              </div>
              <div className="dbw-pl-propvalcell">
                {it.value ? (
                  <button className="dbw-pl-propmore" title={'View full value of ' + it.name}
                    onClick={() => setFullValue({ name: it.name, value: it.value })}>…</button>
                ) : null}
                <span className="dbw-pl-propvalue" title={isIndex ? undefined : it.value}>
                  {isIndex
                    ? <IndexNameSpan obj={node.object} onIndexEnter={onIndexEnter} onIndexLeave={onIndexLeave}>{it.value}</IndexNameSpan>
                    : it.value}
                </span>
              </div>
            </div>
          )
        })}
        {rows.length === 0 ? <div className="dbw-pl-propsnone">（无匹配属性）</div> : null}
      </div>
      {fullValue ? createPortal(
        <div className="dbw-pl-fullback"
          onPointerDown={(e) => { if (e.target === e.currentTarget) setFullValue(null) }}>
          <pre className="dbw-pl-fullbox">{fullValue.value}</pre>
        </div>,
        portalThemeRoot(),
      ) : null}
    </div>
  )
}

/** 最贵指标取值（getExpensiveMetricValue：Actual→缺省回退 Est 系）。 */
function metricValue(n, metric) {
  switch (metric) {
    case 'Actual Elapsed Time': return n.hasActual ? n.elapsedMs : null
    case 'Actual Elapsed CPU Time': return n.hasActual ? n.elapsedCpuMs : null
    case 'Cost': return n.cost
    case 'Subtree Cost': return n.subtreeCost
    case 'Actual Number of Rows For All Executions':
      return n.actualRows ?? (n.hasActual || n.estimateRowsAllExecs > 0 ? n.estimateRowsAllExecs : null)
    case 'Number of Rows Read': return n.actualRowsRead ?? n.estimatedRowsRead
    default: return null
  }
}

// ── 单语句视图（SqlPlanStatementView）──

function StatementView({ model, sg, isLast, actual, tabId, tabTitle, onOpenQuery, onOpenXml, onSavePlan, onQuote }) {
  const byId = useMemo(() => new Map(model.nodes.map((n) => [n.id, n])), [model])
  const [ctx, setCtx] = useState(null)   // {x, y, nodeId}
  const [collapsed, setCollapsed] = useState(() => new Set())
  const [selectedId, setSelectedId] = useState(sg.rootNodeId)
  const [highlightId, setHighlightId] = useState(-1)
  const [tooltipsEnabled, setTooltipsEnabled] = useState(true)
  const [tooltip, setTooltip] = useState(null)
  const [panel, setPanel] = useState(null)
  const [propsOpen, setPropsOpen] = useState(false)
  const [propsW, setPropsW] = useState(PROPS_DEFAULT_W)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [hostSize, setHostSize] = useState({ w: 0, h: 0 })
  const [toolbarScale, setToolbarScale] = useState(1)
  const [zoomText, setZoomText] = useState('100')
  const [find, setFind] = useState({ prop: '', cmp: 'Equals', value: '', results: null, idx: -1, count: '' })
  const [highlightMetric, setHighlightMetric] = useState('Cost')
  const [edgeHover, setEdgeHover] = useState(-1)
  const [idxTip, setIdxTip] = useState(null)
  const idxCacheRef = useRef(new Map())
  const idxSeqRef = useRef(0)

  // 索引定义提示：首次悬停异步查目录（sys.indexes/index_columns），成功后按索引缓存
  const showIndexTip = useCallback((obj, ev) => {
    if (!obj?.index || !obj.table) return
    const key = [obj.database ?? '', obj.schema ?? '', obj.table, obj.index].join('|')
    const x = (ev?.clientX ?? 0) + 12
    const y = (ev?.clientY ?? 0) + 18
    const cached = idxCacheRef.current.get(key)
    if (cached) { setIdxTip({ ...cached, key, x, y }); return }
    if (!tabId) { setIdxTip({ status: 'error', key, error: '当前页签未连接数据库。', x, y }); return }
    const seq = ++idxSeqRef.current
    setIdxTip({ status: 'loading', key, x, y })
    api.indexDefinition(tabId, unquoteIdent(obj.database), unquoteIdent(obj.schema),
      unquoteIdent(obj.table), unquoteIdent(obj.index))
      .then((r) => {
        const entry = { status: 'ok', definition: r.definition, disabled: r.disabled }
        idxCacheRef.current.set(key, entry)
        if (idxSeqRef.current === seq) {
          setIdxTip((cur) => (cur && cur.key === key ? { ...entry, key, x: cur.x, y: cur.y } : cur))
        }
      })
      .catch((err) => {
        const raw = err?.message ?? String(err)
        // 404 = 运行中的宿主还是旧插件（路由只在插件 apply 时注册），给出可操作提示
        const error = /http\s*404/i.test(raw)
          ? '宿主插件未注册索引定义接口（HTTP 404）——请重启 DeepSeek Harness 后重试。'
          : raw
        if (idxSeqRef.current === seq) {
          setIdxTip((cur) => (cur && cur.key === key
            ? { status: 'error', key, error, x: cur.x, y: cur.y }
            : cur))
        }
      })
  }, [tabId])
  const hideIndexTip = useCallback(() => {
    idxSeqRef.current++
    setIdxTip(null)
  }, [])

  const hostRef = useRef(null)
  const bandRef = useRef(null)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const userMovedRef = useRef(false)
  const dragRef = useRef(null)
  const propsDragRef = useRef(null)

  const plan = useMemo(() => {
    const hidden = new Set()
    const hideDesc = (id) => {
      const n = byId.get(id)
      if (!n) return
      for (const c of n.childIds) {
        if (hidden.has(c)) continue
        hidden.add(c)
        hideDesc(c)
      }
    }
    for (const id of collapsed) hideDesc(id)
    const nodes = []
    for (const id of sg.nodeIds) {
      const n = byId.get(id)
      if (n && !hidden.has(id)) nodes.push(n)
    }
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const n of nodes) {
      const nl = n.x + (NODE_W - Math.max(NODE_W, n.selectionW)) / 2
      left = Math.min(left, nl)
      right = Math.max(right, nl + Math.max(NODE_W, n.selectionW))
      top = Math.min(top, n.y)
      bottom = Math.max(bottom, n.y + n.selectionH)
    }
    if (!Number.isFinite(left)) { left = top = 0; right = bottom = 10 }
    const bounds = {
      x: left - GRAPH_PADDING,
      y: top - GRAPH_PADDING,
      w: Math.max(10, right - left + 2 * GRAPH_PADDING),
      h: Math.max(10, bottom - top + 2 * GRAPH_PADDING),
    }
    const visibleIds = new Set(nodes.map((n) => n.id))
    const edges = model.edges.filter((e) => visibleIds.has(e.parentId) && visibleIds.has(e.childId))
    let cw = 10, ch = 10
    for (const n of nodes) {
      cw = Math.max(cw, n.x + Math.max(NODE_W, n.selectionW))
      ch = Math.max(ch, n.y + n.selectionH)
    }
    cw = Math.max(cw, bounds.x + bounds.w)
    ch = Math.max(ch, bounds.y + bounds.h)
    // 整棵树（含折叠隐藏）的自然高：图区随缩放定高的基线——折叠不缩，同 LegacySQL SyncExtent
    let fullTop = Infinity, fullBottom = -Infinity
    for (const id of sg.nodeIds) {
      const n = byId.get(id)
      if (!n) continue
      fullTop = Math.min(fullTop, n.y)
      fullBottom = Math.max(fullBottom, n.y + n.selectionH)
    }
    const naturalH = Number.isFinite(fullTop)
      ? Math.max(10, fullBottom - fullTop + 2 * GRAPH_PADDING)
      : 10
    return { nodes, hidden, edges, bounds, w: bounds.w, h: bounds.h, cw, ch, naturalH }
  }, [model, sg, byId, collapsed])

  const uniqueProps = useMemo(() => {
    const names = new Set()
    for (const id of sg.nodeIds) {
      const n = byId.get(id)
      if (n) for (const p of n.properties) names.add(p.name)
    }
    return [...names].sort()
  }, [sg, byId])

  // 宿主尺寸（自适应/纵向留白基准）
  useLayoutEffect(() => {
    const el = hostRef.current
    if (!el) return
    const sync = () => {
      const w = el.clientWidth, h = el.clientHeight
      setHostSize((s) => (Math.abs(s.w - w) < 0.5 && Math.abs(s.h - h) < 0.5 ? s : { w, h }))
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 图标条等比缩放（自然高 362，竖带更矮时整条缩，最低 0.4）
  useLayoutEffect(() => {
    const el = bandRef.current
    if (!el) return
    const sync = () => {
      const h = el.clientHeight
      const s = h > 0 ? Math.min(1, (h - TOOLBAR_PAD_H) / TOOLBAR_NATURAL_H) : 1
      setToolbarScale(Math.max(0.4, s))
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const placeVertically = useCallback((hostH, z) => {
    const leftover = hostH - plan.h * z
    const gap = leftover > 0 ? leftover / 4 + GRAPH_PADDING * z / 2 : GRAPH_PADDING * z
    return gap - (plan.bounds.y + GRAPH_PADDING) * z
  }, [plan])

  // 缩放后图区布局高：整棵树自然高×zoom（不低于兜底高 260）；宿主被父级撑得更高时按撑高值排树
  const layoutHAt = useCallback((z) => {
    const prevExtent = Math.max(MIN_HOST_H, plan.naturalH * zoomRef.current)
    const nextExtent = Math.max(MIN_HOST_H, plan.naturalH * z)
    return Math.max(nextExtent, hostSize.h > prevExtent + 0.5 ? hostSize.h : 0)
  }, [plan, hostSize.h])

  const fitCore = useCallback((hw, hh) => {
    const padX = 0.03
    let z = Math.min(hw * (1 - 2 * padX) / plan.w, hh / plan.h)
    z = clamp(z, 0.01, AUTO_FIT_MAX_ZOOM)
    if (Math.abs(z - zoomRef.current) < 0.0005) z = zoomRef.current
    setZoom(z)
    setPan({
      x: (hw - plan.w * z) / 2 - plan.bounds.x * z,
      y: placeVertically(layoutHAt(z), z),
    })
  }, [plan, placeVertically, layoutHAt])

  // 吸附适配：用户手动缩放/平移前，宿主尺寸或计划范围变化即整图重适配
  useLayoutEffect(() => {
    if (userMovedRef.current) return
    if (!hostSize.w || !plan.w) return
    fitCore(hostSize.w, hostSize.h)
  }, [hostSize.w, hostSize.h, plan.w, plan.h, fitCore])

  // 滚轮：Ctrl=缩放（锚=视口中心）；普通=平移（边界放行）
  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const onWheel = (e) => {
      if (e.target.closest && e.target.closest('.dbw-pl-panel')) return
      if (e.ctrlKey) {
        e.preventDefault()
        const z = clamp(zoomRef.current * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 0.01, 2)
        const hw = hostSize.w
        const cx = hw > 0 ? (hw / 2 - pan.x) / zoomRef.current : 0
        userMovedRef.current = true
        setZoom(z)
        setPan({ x: hw > 0 ? hw / 2 - cx * z : pan.x, y: placeVertically(layoutHAt(z), z) })
        setZoomText(String(Math.floor(z * 100)))
        return
      }
      const step = 100
      let dx = 0, dy = 0
      if (e.shiftKey) dx = -e.deltaY / 120 * step
      else dy = -e.deltaY / 120 * step
      const nx = scrollAxis(pan.x, dx, plan.bounds.x, plan.bounds.x + plan.w, hostSize.w, zoomRef.current)
      const ny = scrollAxis(pan.y, dy, plan.bounds.y, plan.bounds.y + plan.h, hostSize.h, zoomRef.current)
      if (Math.abs(nx - pan.x) < 0.01 && Math.abs(ny - pan.y) < 0.01) return
      e.preventDefault()
      userMovedRef.current = true
      setPan({ x: nx, y: ny })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [hostSize, plan, pan, placeVertically, layoutHAt])

  // tooltip：点别处 / Esc 关闭（同节点再点=开合在节点点击里处理）
  useEffect(() => {
    if (!tooltip) return
    const onDown = (e) => {
      if (e.target.closest && e.target.closest('.dbw-pl-tip')) return
      setTooltip(null)
    }
    const onKey = (e) => { if (e.key === 'Escape') setTooltip(null) }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [tooltip])

  const selectNode = useCallback((id, bringToCenter, expandAncestors) => {
    if (expandAncestors) {
      setCollapsed((prev) => {
        const next = new Set(prev)
        let cur = byId.get(id)?.parentId ?? -1
        let changed = false
        while (cur >= 0) {
          if (next.delete(cur)) changed = true
          cur = byId.get(cur)?.parentId ?? -1
        }
        return changed ? next : prev
      })
    }
    setSelectedId(id)
    if (bringToCenter) {
      const n = byId.get(id)
      if (n && hostSize.w > 0) {
        setPan({
          x: hostSize.w / 2 - (n.x + NODE_W / 2) * zoomRef.current,
          y: hostSize.h / 2 - (n.y + NODE_H / 2) * zoomRef.current,
        })
      }
    }
  }, [byId, hostSize])

  const closeTooltip = useCallback(() => setTooltip(null), [])

  const anchorOf = (n) => {
    const el = hostRef.current
    if (!el) return { x: 0, y: 0 }
    const r = el.getBoundingClientRect()
    return {
      x: r.left + pan.x + (n.x + NODE_W) * zoom + 8,
      y: r.top + pan.y + (n.y + NODE_H) * zoom + 8,
    }
  }

  const clickNode = (n) => {
    setSelectedId(n.id)
    if (!tooltipsEnabled) { setTooltip(null); return }
    if (tooltip && tooltip.kind === 'node' && tooltip.id === n.id) { setTooltip(null); return }
    const a = anchorOf(n)
    setTooltip({ kind: 'node', id: n.id, x: a.x, y: a.y })
  }

  const toggleCollapse = (n) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(n.id)) next.delete(n.id); else next.add(n.id)
      return next
    })
    setTooltip(null)
  }

  const navigateNode = (n, e) => {
    let target = null
    switch (e.key) {
      case 'ArrowRight':
        if (!collapsed.has(n.id) && n.childIds.length) target = n.childIds[0]
        break
      case 'ArrowLeft':
        if (n.parentId >= 0) target = n.parentId
        break
      case 'ArrowUp':
      case 'ArrowDown': {
        const siblings = n.parentId >= 0 ? (byId.get(n.parentId)?.childIds ?? []) : [sg.rootNodeId]
        const i = siblings.indexOf(n.id)
        if (e.key === 'ArrowUp' && i > 0) target = siblings[i - 1]
        if (e.key === 'ArrowDown' && i >= 0 && i < siblings.length - 1) target = siblings[i + 1]
        break
      }
      case 'Enter':
        selectNode(n.id, false, false)
        if (tooltipsEnabled) {
          if (tooltip && tooltip.kind === 'node' && tooltip.id === n.id) setTooltip(null)
          else { const a = anchorOf(n); setTooltip({ kind: 'node', id: n.id, x: a.x, y: a.y }) }
        }
        e.preventDefault()
        return
      case 'Escape':
        setTooltip(null)
        e.preventDefault()
        return
      default:
        return
    }
    e.preventDefault()
    setTooltip(null)
    if (target != null) selectNode(target, true, true)
  }

  // 空白拖拽平移
  const onHostPointerDown = (e) => {
    if (e.button !== 0) return
    if (e.target.closest && e.target.closest('.dbw-pl-node,.dbw-pl-panel,.dbw-pl-edgehit,.dbw-pl-props,.dbw-pl-splitter,.dbw-pl-tip')) return
    setTooltip(null)
    dragRef.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y }
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* 指针已释放 */ }
  }
  const onHostPointerMove = (e) => {
    const d = dragRef.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return
    userMovedRef.current = true
    setPan({ x: d.px + dx, y: d.py + dy })
  }
  const onHostPointerUp = (e) => {
    const d = dragRef.current
    if (!d) return
    dragRef.current = null
    try { e.currentTarget.releasePointerCapture(d.id) } catch { /* 已释放 */ }
  }

  const setZoomAtCenter = useCallback((raw) => {
    const z = clamp(raw, 0.01, 2)
    const hw = hostSize.w
    const cx = hw > 0 ? (hw / 2 - pan.x) / zoomRef.current : 0
    userMovedRef.current = true
    setZoom(z)
    setPan({ x: hw > 0 ? hw / 2 - cx * z : pan.x, y: placeVertically(layoutHAt(z), z) })
    setZoomText(String(Math.floor(z * 100)))
  }, [hostSize, pan, placeVertically, layoutHAt])

  const zoomToFit = () => {
    userMovedRef.current = false
    if (hostSize.w > 0) fitCore(hostSize.w, hostSize.h)
  }

  const applyHighlight = (metric) => {
    let best = -Infinity
    let bestNode = null
    for (const id of sg.nodeIds) {
      const n = byId.get(id)
      const v = metricValue(n, metric)
      if (v != null && v >= 0 && v > best) { best = v; bestNode = n }
    }
    setHighlightId(-1)
    if (!bestNode) return
    setCollapsed((prev) => {
      const next = new Set(prev)
      let cur = bestNode.parentId
      while (cur >= 0) { next.delete(cur); cur = byId.get(cur)?.parentId ?? -1 }
      return next
    })
    setHighlightId(bestNode.id)
    if (hostSize.w > 0) {
      setPan({
        x: hostSize.w / 2 - (bestNode.x + NODE_W / 2) * zoomRef.current,
        y: hostSize.h / 2 - (bestNode.y + NODE_H / 2) * zoomRef.current,
      })
    }
  }

  const searchNodes = (propName, cmp, value) => {
    const out = []
    for (const id of sg.nodeIds) {
      const n = byId.get(id)
      const prop = n.properties.find((p) => p.name === propName && p.children.length === 0)
      if (!prop) continue
      const a = prop.value ?? ''
      const b = value ?? ''
      const c = a < b ? -1 : a > b ? 1 : 0
      let hit
      switch (cmp) {
        case 'Equals': hit = c === 0; break
        case 'Contains': hit = a.includes(b); break
        case '>': hit = c > 0; break
        case '<': hit = c < 0; break
        case '>=': hit = c >= 0; break
        case '<=': hit = c <= 0; break
        case '<>': hit = c !== 0; break
        default: hit = false
      }
      if (hit) out.push(n)
    }
    return out
  }

  const findGo = (dir) => {
    if (!find.results) {
      const results = searchNodes(find.prop, find.cmp, find.value)
      const idx = dir < 0 && results.length ? results.length - 1 : 0
      setFind({ ...find, results, idx, count: results.length ? (idx + 1) + ' of ' + results.length : 'No results' })
      if (results.length) selectNode(results[idx].id, true, true)
      return
    }
    if (!find.results.length) return
    const idx = (find.idx + dir + find.results.length) % find.results.length
    setFind({ ...find, idx, count: (idx + 1) + ' of ' + find.results.length })
    selectNode(find.results[idx].id, true, true)
  }

  const resetFind = (patch) => setFind({ ...find, ...patch, results: null, idx: -1, count: '' })

  const togglePanel = (name) => {
    setPanel((prev) => (prev === name ? null : name))
    if (name === 'zoom') setZoomText(String(Math.floor(zoomRef.current * 100)))
    if (name === 'find' && !find.prop && uniqueProps.length) resetFind({ prop: uniqueProps[0] })
  }

  const toggleProps = () => setPropsOpen((v) => !v)

  const closePanel = () => setPanel(null)

  const openContext = (e, node) => {
    e.preventDefault()
    e.stopPropagation()
    setTooltip(null)
    setCtx({ ...contextPoint(e, hostRef.current ?? e.currentTarget), nodeId: node ? node.id : -1 })
  }

  const ctxNode = ctx && ctx.nodeId >= 0 ? byId.get(ctx.nodeId) : null
  const ctxItems = ctx ? [
    {
      label: '引用此算子到会话',
      disabled: !ctxNode,
      title: ctxNode ? undefined : '请在节点上右键',
      onClick: () => ctxNode && onQuote?.(buildPlanNodeQuote(tabTitle, model, sg, ctxNode, actual)),
    },
    { sep: true },
    { label: '引用本语句执行计划到会话', onClick: () => onQuote?.(buildPlanStatementQuote(tabTitle, model, sg, actual)) },
    { label: '引用全部执行计划到会话', onClick: () => onQuote?.(buildPlanAllQuote(tabTitle, model, actual)) },
  ] : []

  const propsNode = byId.get(selectedId) ?? byId.get(sg.rootNodeId)

  const onSplitterDown = (e) => {
    e.preventDefault()
    propsDragRef.current = { x: e.clientX, w: propsW }
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
  }
  const onSplitterMove = (e) => {
    const d = propsDragRef.current
    if (!d) return
    const max = Math.max(PROPS_MIN_W, (hostRef.current?.parentElement?.clientWidth ?? 900) - 220)
    setPropsW(clamp(d.w - (e.clientX - d.x), PROPS_MIN_W, max))
  }
  const onSplitterUp = () => { propsDragRef.current = null }

  const header = (
    <div className="dbw-pl-header" onContextMenu={(e) => openContext(e, null)}>
      <div className="dbw-pl-headcontent">
        <div className="dbw-pl-qcost">
          {'Query ' + sg.index + ':  Query cost (relative to the script):  ' + sg.costPctOfBatch.toFixed(2) + '%'}
        </div>
        {sg.queryText ? (
          <div className="dbw-pl-queryrow">
            <div className="dbw-pl-query" title={sg.queryText}><SqlLineText text={normalizeQuery(sg.queryText)} /></div>
            <div className="dbw-pl-queryactions">
              <button className="dbw-pl-qbtn" title="Copy Query" onClick={() => copyText(sg.queryText)}>⧉</button>
              <button className="dbw-pl-qbtn" title="Open Query" onClick={() => onOpenQuery?.(sg.queryText)}>↗</button>
            </div>
          </div>
        ) : null}
        {sg.missingIndexes.map((mi, i) => (
          <div className="dbw-pl-mi" key={i}
            title={missingIndexCaption(mi) + '\n\nOpen the recommended index script in a new query editor'}
            onClick={() => onOpenQuery?.(missingIndexQuery(mi, 'query editor'))}>
            <span className="dbw-pl-miicon">💡</span>
            <span className="dbw-pl-mititle">Missing index</span>
            <span className="dbw-pl-miimpact">{'Impact ' + mi.impactPercent.toFixed(1) + '%'}</span>
            <span className="dbw-pl-miscript">
              {missingIndexScript(mi).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' ')}
            </span>
          </div>
        ))}
      </div>
    </div>
  )

  return (
    <div className="dbw-pl-view" style={{ minHeight: MIN_VIEW_H, flex: isLast ? '1 0 auto' : '0 0 auto' }}>
      <div className="dbw-pl-left">
        {header}
        <div className="dbw-pl-body">
          <div className="dbw-pl-host" ref={hostRef}
            style={{ flex: '1 1 auto', minHeight: Math.max(MIN_HOST_H, plan.naturalH * zoom) }}
            onContextMenu={(e) => openContext(e, null)}
            onPointerDown={onHostPointerDown}
            onPointerMove={onHostPointerMove}
            onPointerUp={onHostPointerUp}
            onPointerCancel={onHostPointerUp}>
            <div className="dbw-pl-canvas" style={{ width: plan.cw, height: plan.ch, transform: 'translate(' + pan.x + 'px, ' + pan.y + 'px) scale(' + zoom + ')' }}>
              <svg className="dbw-pl-edges" width={plan.cw} height={plan.ch}>
                {plan.edges.map((e, i) => {
                  const p = byId.get(e.parentId)
                  const c = byId.get(e.childId)
                  if (!p || !c) return null
                  const sx = p.x + 57, sy = p.y + 32
                  const tx = c.x + 23, ty = c.y + 32
                  const hot = edgeHover === i
                  const color = hot ? 'var(--dbw-text)' : 'var(--dbw-text2)'
                  const rc = parseFloat(c.rowCountDisplay)
                  return (
                    <g key={i}>
                      <polygon points={sx + ',' + sy + ' ' + (sx + ARROW_LEN) + ',' + (sy - ARROW_HALF_H) + ' ' + (sx + ARROW_LEN) + ',' + (sy + ARROW_HALF_H)} fill={color} />
                      <path d={smoothStepPath(sx + ARROW_LEN - 1, sy, tx, ty)} fill="none" stroke={color}
                        strokeWidth={e.weight} strokeLinecap="round" strokeLinejoin="round" />
                      <path className="dbw-pl-edgehit" d={smoothStepPath(sx, sy, tx, ty)} fill="none" stroke="transparent"
                        strokeWidth="20" style={{ pointerEvents: 'stroke' }}
                        onMouseEnter={() => setEdgeHover(i)}
                        onMouseLeave={() => setEdgeHover((h) => (h === i ? -1 : h))}
                        onClick={(ev) => {
                          ev.stopPropagation()
                          if (!tooltipsEnabled) return
                          if (tooltip && tooltip.kind === 'edge' && tooltip.idx === i) { setTooltip(null); return }
                          setTooltip({ kind: 'edge', idx: i, x: ev.clientX + 8, y: ev.clientY + 8 })
                        }} />
                      {Number.isFinite(rc) ? (
                        <foreignObject x={tx - ROWCOUNT_GAP - 300} y={ty - 10} width="300" height="20"
                          style={{ overflow: 'visible', pointerEvents: 'none' }}>
                          <div className="dbw-pl-rowcountwrap" title={fmtRowsExact(rc)}>
                            <span className="dbw-pl-rowcount">{fmtRowCount(rc)}</span>
                          </div>
                        </foreignObject>
                      ) : null}
                    </g>
                  )
                })}
              </svg>
              {plan.nodes.map((n) => {
                const sel = n.id === selectedId
                const hl = n.id === highlightId
                const sw = Math.max(NODE_W, n.selectionW)
                const sh = Math.max(NODE_H, n.selectionH)
                return (
                  <Fragment key={n.id}>
                    {sel || hl ? (
                      <>
                        <div className={'dbw-pl-ring' + (hl ? ' hl' : '')}
                          style={{
                            left: n.x + NODE_W / 2 - sw / 2 - (hl ? 2 : 1),
                            top: n.y - 1 - (hl ? 2 : 1),
                            width: sw + 2 * (hl ? 2 : 1),
                            height: sh + 2 * (hl ? 2 : 1),
                            opacity: 0.45,
                          }} />
                        <div className={'dbw-pl-ring' + (hl ? ' hl' : '')}
                          style={{ left: n.x + NODE_W / 2 - sw / 2, top: n.y - 1, width: sw, height: sh }} />
                      </>
                    ) : null}
                  </Fragment>
                )
              })}
              {plan.nodes.map((n) => (
                <NodeView key={n.id} n={n}
                  selected={n.id === selectedId}
                  collapsed={collapsed.has(n.id)}
                  onClick={() => clickNode(n)}
                  onToggleCollapse={() => toggleCollapse(n)}
                  onContextMenu={(e) => openContext(e, n)}
                  onKeyDown={(e) => navigateNode(n, e)}
                  onIndexEnter={showIndexTip}
                  onIndexLeave={hideIndexTip} />
              ))}
            </div>

            {panel === 'zoom' ? (
              <div className="dbw-pl-panel" onPointerDown={(e) => e.stopPropagation()}>
                <input className="dbw-pl-zinput" value={zoomText}
                  onChange={(e) => setZoomText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const v = parseFloat(zoomText)
                      if (Number.isFinite(v)) setZoomAtCenter(clamp(v, 1, 200) / 100)
                      closePanel()
                      e.preventDefault()
                    } else if (e.key === 'Escape') { closePanel(); e.preventDefault() }
                  }} />
                <span className="dbw-pl-zsuffix">%</span>
                <button className="dbw-pl-hbtn" title="Apply" onClick={() => {
                  const v = parseFloat(zoomText)
                  if (Number.isFinite(v)) setZoomAtCenter(clamp(v, 1, 200) / 100)
                  closePanel()
                }}>✓</button>
                <button className="dbw-pl-hbtn" title="Close" onClick={closePanel}>✕</button>
              </div>
            ) : null}

            {panel === 'find' ? (
              <div className="dbw-pl-panel" onPointerDown={(e) => e.stopPropagation()}>
                <select className="dbw-pl-fprop" value={find.prop || (uniqueProps[0] ?? '')}
                  onChange={(e) => resetFind({ prop: e.target.value })}>
                  {uniqueProps.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
                <select className="dbw-pl-fcmp" value={find.cmp}
                  onChange={(e) => resetFind({ cmp: e.target.value })}>
                  {FIND_COMPARATORS.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <input className="dbw-pl-fvalue" value={find.value}
                  onChange={(e) => resetFind({ value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { findGo(e.shiftKey ? -1 : 1); e.preventDefault() }
                    else if (e.key === 'Escape') { closePanel(); e.preventDefault() }
                  }} />
                <span className="dbw-pl-fcount">{find.count}</span>
                <button className="dbw-pl-hbtn" title="Previous" onClick={() => findGo(-1)}>↑</button>
                <button className="dbw-pl-hbtn" title="Next" onClick={() => findGo(1)}>↓</button>
                <button className="dbw-pl-hbtn" title="Close" onClick={closePanel}>✕</button>
              </div>
            ) : null}

            {panel === 'highlight' ? (
              <div className="dbw-pl-panel" onPointerDown={(e) => e.stopPropagation()}>
                <span className="dbw-pl-hlabel">Metric</span>
                <select className="dbw-pl-hselect" value={highlightMetric}
                  onChange={(e) => setHighlightMetric(e.target.value)}>
                  {HIGHLIGHT_METRICS.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
                <button className="dbw-pl-hbtn" title="Apply" onClick={() => applyHighlight(highlightMetric)}>✓</button>
                <button className="dbw-pl-hbtn" title="Close" onClick={() => { setHighlightId(-1); closePanel() }}>✕</button>
              </div>
            ) : null}
          </div>

          {propsOpen ? (
            <>
              <div className="dbw-pl-splitter"
                onPointerDown={onSplitterDown}
                onPointerMove={onSplitterMove}
                onPointerUp={onSplitterUp}
                onPointerCancel={onSplitterUp} />
              <PropsPane node={propsNode} width={Math.max(PROPS_MIN_W, propsW)} onClose={() => setPropsOpen(false)}
                onIndexEnter={showIndexTip} onIndexLeave={hideIndexTip} />
            </>
          ) : null}
        </div>
      </div>

      <div className="dbw-pl-toolband" ref={bandRef}>
        <div className="dbw-pl-toolitems" style={{ transform: 'scale(' + toolbarScale + ')' }}>
          <button className="dbw-pl-tbtn" title="Save Plan" onClick={() => onSavePlan?.()}>💾</button>
          <button className="dbw-pl-tbtn" title="Open XML" onClick={() => onOpenXml?.()}>{'</>'}</button>
          <button className="dbw-pl-tbtn" title="Open Query" onClick={() => onOpenQuery?.(sg.queryText)}>⎋</button>
          <div className="dbw-pl-tdiv" />
          <button className="dbw-pl-tbtn" title="Zoom In" onClick={() => setZoomAtCenter(zoomRef.current * 1.2)}>＋</button>
          <button className="dbw-pl-tbtn" title="Zoom Out" onClick={() => setZoomAtCenter(zoomRef.current / 1.2)}>－</button>
          <button className="dbw-pl-tbtn" title="Zoom to Fit" onClick={zoomToFit}>⛶</button>
          <button className={'dbw-pl-tbtn' + (panel === 'zoom' ? ' on' : '')} title="Custom Zoom" onClick={() => togglePanel('zoom')}>％</button>
          <div className="dbw-pl-tdiv" />
          <button className={'dbw-pl-tbtn' + (panel === 'find' ? ' on' : '')} title="Find Node" onClick={() => togglePanel('find')}>🔎</button>
          <button className={'dbw-pl-tbtn' + (propsOpen ? ' on' : '')} title="Properties" onClick={toggleProps}>☰</button>
          <button className={'dbw-pl-tbtn' + (panel === 'highlight' ? ' on' : '')} title="Highlight Expensive Operation" onClick={() => togglePanel('highlight')}>⚡</button>
          <button className={'dbw-pl-tbtn' + (tooltipsEnabled ? ' on' : '')} title="Toggle Tooltips" onClick={() => {
            setTooltipsEnabled((v) => !v)
            setTooltip(null)
          }}>💬</button>
        </div>
      </div>

      {tooltip ? <PlanTooltip tip={tooltip} byId={byId} edges={model.edges} onClose={closeTooltip}
        onIndexEnter={showIndexTip} onIndexLeave={hideIndexTip} /> : null}
      {idxTip ? <IndexDefTip tip={idxTip} /> : null}
      {ctx ? <ContextMenu x={ctx.x} y={ctx.y} items={ctxItems} onClose={() => setCtx(null)} /> : null}
    </div>
  )
}

function NodeView({ n, selected = false, collapsed, onClick, onToggleCollapse, onContextMenu, onKeyDown, onIndexEnter, onIndexLeave }) {
  void selected
  const iconSize = 30
  const badgeGlyph = (b) => (b.type === 'warning' ? '⚠' : b.type === 'critical' ? '❗' : '⇉')
  return (
    <div className="dbw-pl-node" style={{ left: n.x, top: n.y }}
      tabIndex={0}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); onClick() }}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onContextMenu?.(e) }}
      onKeyDown={onKeyDown}
      onDoubleClick={(e) => e.stopPropagation()}>
      <div className="dbw-pl-cost" title={n.costDisplay || undefined}>{n.costDisplay}</div>
      <div className="dbw-pl-iconhost"><PlanIcon type={n.type} size={iconSize} /></div>
      {n.nameLines.map((line, i) => {
        const width = Math.min(200, Math.max(NODE_W, Math.ceil(measureMono(line)) + 2))
        const parts = splitIndexText(line, n.object)
        return (
          <div className="dbw-pl-label" key={i}
            style={{ left: (NODE_W - width) / 2, top: LABEL_TOP + i * LABEL_LINE_HEIGHT, width }}>
            {parts ? (
              <>
                {parts[0]}
                <IndexNameSpan obj={n.object} onIndexEnter={onIndexEnter} onIndexLeave={onIndexLeave}>{parts[1]}</IndexNameSpan>
                {parts[2]}
              </>
            ) : line}
          </div>
        )
      })}
      {n.badges.map((b, i) => (
        <span className={'dbw-pl-badge ' + b.type} key={i}
          style={{ left: 48 - i * 13, top: 35 }} title={b.tooltip}>{badgeGlyph(b)}</span>
      ))}
      {n.childIds.length ? (
        <button className="dbw-pl-collapse"
          title={(collapsed ? 'Expand ' : 'Collapse ') + (n.nameLines.join(' '))}
          onClick={(e) => { e.stopPropagation(); onToggleCollapse() }}>
          <svg width="12" height="12" viewBox="0 0 2048 2048">
            <path d={collapsed ? EXPAND_PATH : COLLAPSE_PATH} fill="currentColor" />
          </svg>
        </button>
      ) : null}
    </div>
  )
}

function normalizeQuery(query) {
  let q = (query ?? '').trimStart()
  while (q.length && q[0] === ';') q = q.slice(1).trimStart()
  return q.trimEnd()
}

function firstLine(s, max) {
  const t = (s ?? '').trim()
  const nl = t.search(/[\r\n]/)
  let line = nl >= 0 ? t.slice(0, nl) : t
  if (line.length > max) line = line.slice(0, max) + '…'
  return line
}

function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) { navigator.clipboard.writeText(text); return }
  } catch { /* 回退 */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
  } catch { /* 剪贴板不可用 */ }
}

function timestamp() {
  const d = new Date()
  const p = (v) => String(v).padStart(2, '0')
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
}

function downloadText(text, name) {
  const blob = new Blob([text], { type: 'application/xml;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

// ── 计划页（SqlResultView.BuildPlanPage：条 + 树/图形档）──

export function PlanView({ planXmls, planXml, planXmlsAlt, mode, durationMs, sql, onOpenQuery, quoteFiles, tabTitle, tabId, planModel, planTreeText, planText }) {
  const docs = useMemo(() => {
    if (planXmls?.length) return planXmls
    if (planXmlsAlt?.length) return planXmlsAlt
    if (planXml) return [planXml]
    return []
  }, [planXmls, planXml, planXmlsAlt])
  const actual = mode === 'actual'
  // P2：MySQL/PG 经 planir 预构建模型（EXPLAIN→planmodel 同形）；传入 planModel 时跳过 XML 解析
  const model = useMemo(() => {
    if (planModel) return planModel
    try { return buildPlanModel(docs, actual) } catch { return null }
  }, [docs, actual, planModel])
  // 文本计划（SQLite/ClickHouse/Trino/Oracle）：无图形档，默认落树文本
  const textOnly = planText != null && !model?.statements?.length
  const [view, setView] = useState(textOnly ? 'tree' : 'graph')
  const [status, setStatus] = useState('')
  const [treeCtx, setTreeCtx] = useState(null)

  useEffect(() => { setStatus('执行计划（' + (actual ? '实际' : '预估') + '）') }, [actual])

  const revisionRef = useRef(0)
  const lastModelRef = useRef(null)
  if (lastModelRef.current !== model) {
    lastModelRef.current = model
    revisionRef.current += 1
  }

  const treeText = useMemo(() => {
    // P2：IR 树文本由 planir 产出（formatPlanTree 为 ShowPlanXML 专用）
    if (planText != null) {
      return '// plan ' + (actual ? 'actual' : 'estimated')
        + '  elapsed=' + Math.round(durationMs ?? 0) + 'ms'
        + (sql ? '  · ' + firstLine(sql, 60) : '') + '\n' + planText
    }
    if (planTreeText != null) return planTreeText
    if (!docs.length) return '// (no plan document returned)'
    const head = '// plan ' + (actual ? 'actual' : 'estimated')
      + '  elapsed=' + Math.round(durationMs ?? 0) + 'ms  statements=' + docs.length
      + (model?.truncated ? '  ⚠ 截断' : '')
      + (sql ? '  · ' + firstLine(sql, 60) : '')
    return head + '\n' + formatPlanTree(docs, actual)
  }, [docs, actual, durationMs, sql, model, planTreeText, planText])

  const exportPlan = () => {
    if (!docs.length) return
    try {
      const ts = timestamp()
      docs.forEach((doc, i) => {
        const name = docs.length > 1 ? 'plan_' + ts + '_' + (i + 1) + '.sqlplan' : 'plan_' + ts + '.sqlplan'
        downloadText(doc, name)
      })
      setStatus('已导出 ' + docs.length + ' 个文件: plan_' + ts + '.sqlplan' + (docs.length > 1 ? ' …' : ''))
    } catch (e) {
      setStatus('导出失败: ' + (e?.message ?? e))
    }
  }

  const statements = model?.statements ?? []

  /** 计划引用：写到会话工作区 + @路径 mention（悬停可预览/点击可打开），失败回退附件，结果回显在计划状态行。 */
  const quotePlan = async (draft) => {
    if (!draft) return
    if (!quoteFiles) { setStatus('当前宿主不支持引用到会话（宿主版本过旧）'); return }
    try {
      const r = await quoteFiles([makeQuoteFile(draft.title, 'txt', draft.text)])
      if (r?.ok) setStatus((r.via === 'workspace' ? '已引用到会话（工作区·' + (r.method ?? '') + '）: ' : '已引用到会话: ') + truncateText(draft.title, 48) + (r.detail ? '｜工作区通道: ' + r.detail : ''))
      else setStatus(r?.message ?? '引用失败')
    } catch (e) {
      setStatus('引用失败: ' + (e?.message ?? e))
    }
  }

  return (
    <div className="dbw-pl">
      <div className="dbw-pl-top">
        {docs.length ? (
          <button className="dbw-pl-topbtn" onClick={exportPlan}
            title="导出计划原文（SSMS 可打开；多语句批将拆为多个文件）">⤓ .sqlplan</button>
        ) : null}
        {!textOnly ? (
          <button className="dbw-pl-topbtn" onClick={() => setView((v) => (v === 'graph' ? 'tree' : 'graph'))}
            title="切换 树文本 / 图形计划（mssql 复刻：根在左、SELECT 语句根节点、80×80 图标节点、log 行数边宽、tooltip/属性面板/查找节点/高亮最贵/缩放）">
            {view === 'graph' ? '▤ 树' : '◧ 图形'}
          </button>
        ) : null}
        <span className="dbw-pl-status">{status}</span>
      </div>
      {view === 'tree' ? (
        <pre className="dbw-pl-tree"
          onContextMenu={(e) => { e.preventDefault(); setTreeCtx(contextPoint(e, e.currentTarget)) }}>{treeText}</pre>
      ) : (
        <div className="dbw-pl-scroll">
          {statements.length ? (
            <div className="dbw-pl-stack">
              {statements.map((sg, i) => (
                <Fragment key={revisionRef.current + ':' + i}>
                  <StatementView model={model} sg={sg} isLast={i === statements.length - 1} actual={actual}
                    tabId={tabId}
                    tabTitle={tabTitle}
                    onOpenQuery={onOpenQuery}
                    onOpenXml={() => setView('tree')}
                    onSavePlan={exportPlan}
                    onQuote={quotePlan} />
                  {model.truncated && i === statements.length - 1 ? (
                    <div className="dbw-pl-trunc">{'…[节点帽 200 截断——按文档序保序]'}</div>
                  ) : null}
                </Fragment>
              ))}
            </div>
          ) : (
            <div className="dbw-pl-empty">计划中没有可显示的操作符（非 DML 计划）。</div>
          )}
        </div>
      )}
      {treeCtx ? (
        <ContextMenu x={treeCtx.x} y={treeCtx.y} onClose={() => setTreeCtx(null)} items={[{
          label: '引用全部执行计划到会话',
          disabled: !statements.length,
          onClick: () => quotePlan(buildPlanAllQuote(tabTitle, model, actual)),
        }]} />
      ) : null}
    </div>
  )
}
