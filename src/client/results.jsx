// 结果区（对齐原 SqlResultView）：结果N / 消息 页签 + 网格 + 底部筛选框/行数/导出（CSV·XLSX）。
// 网格交互参照 LegacySQL SqlResultGrid：行 hover、单击/拖拽/Shift 连续单元格选区、行号整行选中、
// 角钮全选（Ctrl+A）、右键复制（Ctrl+C；含/不含标题）。窗口化：万级结果只渲染视口附近的行与列；
// 列宽按表头+采样行一次性算好写进 colgroup，配合 table-layout:fixed，滚动时列宽不抖、表头仍吸顶。

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import * as XLSX from 'xlsx'
import { PlanView } from './planview.jsx'
import { api } from './api.js'
import { ContextMenu, contextPoint } from './contextmenu.jsx'
import { copyText } from './clipboard.js'
import {
  NULL_KEY, cellKey, keyLabel, numValue, dateValue, ciCompare, kindOfKeys,
  TEXT_OPS, textPattern, matchesCondition, filterActive,
} from '../shared/gridfilter.js'

const OVERSCAN_ROWS = 8
const GRID_FONT = "12px 'Cascadia Mono',Consolas,'Courier New',monospace"
const GRID_HEAD_FONT = "bold 12px 'Cascadia Mono',Consolas,'Courier New',monospace"
const COL_PAD = 22          // 单元格左右 padding + 边框
const COL_MIN = 48
const COL_MAX = 480         // 与原 max-width 口径一致
const TH_BTN_W = 14         // 列头动作钮宽度（与 .dbw-th-btn 同步）
const TH_ACT_PAD = 11       // 动作层右缘留白 + 与列名的间隙（与 .dbw-th-actions 口径一致）
const TH_SORT_RESERVE = TH_BTN_W + TH_ACT_PAD   // 排序后常显的 ↑/↓ 图标占位

let measureCtx = null
function textWidth(text, font) {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')
  measureCtx.font = font
  return measureCtx.measureText(text).width
}

const widthCache = new WeakMap()
/** 列宽采样：行数超阈值时均匀抽样，长文本截前 200 字符再量（足够判定 480px 上限）。
 *  同时给出每列的显示截断字数：单元格最多 2000 字，整串参与 nowrap 排版会把滚动帧拖到几十毫秒；
 *  保留字数 ≥ 该列宽能显示的上限（按最窄等宽字形 ~6.5px 估），排版代价与列宽成正比，完整值挂 title。
 *  大结果只采样内联首屏（布局稳定性优先，加载更多行不抖动列宽）。 */
function colWidths(set) {
  const cached = widthCache.get(set)
  if (cached) return cached
  const rows = set.rows
  const sample = []
  if (rows.length <= 300) sample.push(...rows)
  else for (let i = 0; i < rows.length; i += Math.ceil(rows.length / 300)) sample.push(rows[i])
  const widths = [Math.max(40, Math.round(textWidth(String(rows.length), GRID_FONT)) + COL_PAD)]
  for (let ci = 0; ci < set.columns.length; ci++) {
    const c = set.columns[ci]
    let w = textWidth(c.name, GRID_HEAD_FONT) + TH_SORT_RESERVE
    for (const r of sample) {
      const v = r[ci]
      if (v === null || v === undefined) continue
      const s = String(v)
      const sw = textWidth(s.length > 200 ? s.slice(0, 200) : s, GRID_FONT)
      if (sw > w) w = sw
    }
    widths.push(Math.round(Math.min(COL_MAX, Math.max(COL_MIN, w))) + COL_PAD)
  }
  widthCache.set(set, widths)
  return widths
}

/* ── 列头筛选/排序（复刻 LegacySQL SqlResultGrid.cs）──
   值清单 + 自定义条件都按「结果值一律字符串」处理：NULL 与空串分开（NullKey），
   数字/日期/文本形态由整列内容推断；排序值感知（数字 → 日期 → 忽略大小写文本，
   空值始终沉底），筛选与排序叠加。 */

const sortKeyOf = (v) => (v === null || v === undefined ? '' : String(v))

const columnStatsCache = new WeakMap()
/** 该列值清单/出现次数/形态（按数据源缓存；分页加载推进时随 version 失效重算——洞跳过）。 */
function columnStats(store, ci) {
  let entry = columnStatsCache.get(store)
  if (!entry || entry.version !== store.version) {
    entry = { version: store.version, m: new Map() }
    columnStatsCache.set(store, entry)
  }
  let st = entry.m.get(ci)
  if (st) return st
  const counts = new Map()
  for (const r of store.rows) {
    if (!r) continue                       // 未加载行（稀疏洞）
    const k = cellKey(r[ci])
    counts.set(k, (counts.get(k) || 0) + 1)
  }
  const kind = kindOfKeys(counts.keys())
  const list = [...counts.keys()].sort((a, b) => compareValueKeys(kind, a, b))
  st = { list, counts, kind }
  entry.m.set(ci, st)
  return st
}

/** 值清单顺序：NULL 最前、空串其次；数字/日期按值，其余忽略大小写升序。 */
function compareValueKeys(kind, a, b) {
  const na = a === NULL_KEY, nb = b === NULL_KEY
  if (na || nb) return na && nb ? 0 : na ? -1 : 1
  if (!a.length || !b.length) return !a.length && !b.length ? 0 : a.length ? 1 : -1
  if (kind === 'number') {
    const x = numValue(a), y = numValue(b)
    if (x !== null && y !== null) return x === y ? ciCompare(a, b) : x - y
  } else if (kind === 'date') {
    const x = dateValue(a), y = dateValue(b)
    if (x !== null && y !== null) return x === y ? ciCompare(a, b) : x - y
  }
  return ciCompare(a, b)
}

function compareCellText(a, b) {
  const x = numValue(a), y = numValue(b)
  if (x !== null && y !== null) return x === y ? 0 : x < y ? -1 : 1
  const dx = dateValue(a), dy = dateValue(b)
  if (dx !== null && dy !== null) return dx === dy ? 0 : dx < dy ? -1 : 1
  return ciCompare(a, b)
}
/** 值感知排序比较：空串（含 NULL）升降序都沉底——负号翻到空值上会浮顶，必须单独判。 */
function compareSortValues(a, b, desc) {
  const ea = !a, eb = !b
  if (ea || eb) return ea && eb ? 0 : ea ? 1 : -1
  const c = compareCellText(a, b)
  return desc ? -c : c
}

const OPS_BY_KIND = {
  number: ['eq', 'ne', 'gt', 'ge', 'lt', 'le', 'between', 'topn', 'aboveavg', 'belowavg', 'isnull', 'isnotnull'],
  text: ['eq', 'ne', 'contains', 'notcontains', 'beginswith', 'endswith', 'isnull', 'isnotnull'],
  date: ['eq', 'ne', 'lt', 'gt', 'between', 'today', 'yesterday', 'last7days', 'thismonth', 'thisyear', 'isnull', 'isnotnull'],
}
const KIND_MENU = { number: '数字筛选', date: '日期筛选', text: '文本筛选' }
const NO_VALUE_OPS = new Set(['isnull', 'isnotnull', 'aboveavg', 'belowavg', 'today', 'yesterday', 'last7days', 'thismonth', 'thisyear'])

function opShort(op, kind) {
  if (kind === 'date' && op === 'gt') return '晚于'
  if (kind === 'date' && op === 'lt') return '早于'
  return {
    eq: '等于', ne: '不等于', gt: '大于', ge: '大于或等于', lt: '小于', le: '小于或等于', between: '介于',
    contains: '包含', notcontains: '不包含', beginswith: '开头是', endswith: '结尾是',
    isnull: '为空', isnotnull: '不为空', topn: '前 N 项', aboveavg: '大于平均值', belowavg: '小于平均值',
    today: '今天', yesterday: '昨天', last7days: '最近 7 天', thismonth: '本月', thisyear: '今年',
  }[op]
}
function opGroup(op) {
  if (op === 'contains' || op === 'notcontains' || op === 'beginswith' || op === 'endswith') return '文本匹配'
  if (op === 'topn' || op === 'aboveavg' || op === 'belowavg') return '统计'
  if (op === 'today' || op === 'yesterday' || op === 'last7days' || op === 'thismonth' || op === 'thisyear') return '常用日期'
  if (op === 'isnull' || op === 'isnotnull') return '空值'
  return '比较'
}
function conditionValid(c) {
  if (!c) return false
  if (NO_VALUE_OPS.has(c.op)) return true
  if (c.op === 'topn') return /^\d+$/.test(c.a) && Number(c.a) > 0
  if (c.op === 'between') return !!c.a && !!c.b
  return !!c.a
}
const shorten = (s) => (!s ? '' : s.length <= 14 ? s : s.slice(0, 13) + '…')
function conditionSummary(c) {
  const a = shorten(c.a)
  switch (c.op) {
    case 'eq': return '= ' + a
    case 'ne': return '<> ' + a
    case 'gt': return '> ' + a
    case 'ge': return '>= ' + a
    case 'lt': return '< ' + a
    case 'le': return '<= ' + a
    case 'between': return a + ' ~ ' + shorten(c.b)
    case 'contains': return '包含 ' + a
    case 'notcontains': return '不包含 ' + a
    case 'beginswith': return '开头 ' + a
    case 'endswith': return '结尾 ' + a
    case 'isnull': return '为空'
    case 'isnotnull': return '不为空'
    case 'topn': return '前 ' + a + ' 项'
    case 'aboveavg': return '大于平均值'
    case 'belowavg': return '小于平均值'
    case 'today': return '今天'
    case 'yesterday': return '昨天'
    case 'last7days': return '最近 7 天'
    case 'thismonth': return '本月'
    default: return '今年'
  }
}



/** 前 N 项/平均值阈值：按整列数值（已加载行，不受其它筛选影响）现算一次；全量加载推进时重算。 */
function computeMetric(c, store, ci) {
  const nums = []
  for (const r of store.rows) {
    if (!r) continue                       // 未加载行（稀疏洞）
    const n = numValue(cellKey(r[ci]))
    if (n !== null) nums.push(n)
  }
  if (!nums.length) return null
  if (c.op !== 'topn') return nums.reduce((s, n) => s + n, 0) / nums.length
  const n = parseInt(c.a, 10)
  if (!(n > 0)) return null
  nums.sort((x, y) => x - y)
  return nums[Math.max(0, nums.length - Math.min(n, nums.length))]
}
function prepareCondition(cond, store, ci, kind) {
  const c = { ...cond }
  if (TEXT_OPS.has(c.op) && c.a && /[*?%]/.test(c.a)) c.pattern = textPattern(c.op, c.a, c.matchCase)
  if (c.op === 'topn' || c.op === 'aboveavg' || c.op === 'belowavg') c.metric = computeMetric(c, store, ci)
  return c
}

/** 每个结果集各留一份筛选/排序状态（切结果页签回来原样恢复）——弱引用随结果集回收。 */
const viewCache = new WeakMap()
const EMPTY_VIEW = { sort: null, filters: {} }
const loadView = (set) => viewCache.get(set) ?? EMPTY_VIEW
function buildChips(set, filters) {
  const chips = []
  for (const ci of Object.keys(filters).map(Number).sort((a, b) => a - b)) {
    const f = filters[ci]
    if (!filterActive(f)) continue
    const parts = []
    if (f.values) parts.push(f.values.size + ' 值')
    if (f.search) parts.push('搜索 "' + shorten(f.search) + '"')
    if (f.condition) parts.push(conditionSummary(f.condition))
    chips.push({ ci, text: `${set.columns[ci]?.name ?? ''}: ${parts.join(' · ')}` })
  }
  return chips
}

/** 当前网格筛选 → 可序列化导出口径（宿主 CSV/XLSX 流式导出按同一谓词筛行）；无生效筛选返回 null。 */
export function exportFilterSpec(filters, quick) {
  const columns = []
  for (const k of Object.keys(filters ?? {})) {
    const fv = filters[k]
    if (!filterActive(fv)) continue
    columns.push({
      ci: Number(k),
      values: fv.values ? [...fv.values] : null,
      search: fv.search || null,
      condition: fv.condition
        ? { op: fv.condition.op, a: fv.condition.a ?? '', b: fv.condition.b ?? '', matchCase: !!fv.condition.matchCase }
        : null,
    })
  }
  const q = String(quick ?? '').trim()
  return columns.length || q ? { quick: q, columns } : null
}

/** 行内容与绝对行号绑定；滚动窗口平移时 key 不变、props 不变，memo 直接跳过，
 *  只有新进窗口的少量行建 DOM。列也按横窗渲染（from/to），宽表每帧的单元格重排量只与可见列数相关。
 *  data=null 为落盘分页未加载行——渲染占位（同时由上层触发该块拉取）。
 *  sel=当前选区 {mode:'cell'|'row',r0,r1,c0,c1}（展示行号/逻辑列号）：整行选中走 tr 底色，
 *  单元格区域逐格标 .sel；只有选区元组变化才重渲染可见行。 */
const Row = memo(function Row({ data, ri, from, to, clips, colCount, sel }) {
  const inRows = !!sel && ri >= sel.r0 && ri <= sel.r1
  const rowSel = inRows && sel.mode === 'row'
  const selC0 = inRows && sel.mode === 'cell' ? sel.c0 : 1
  const selC1 = inRows && sel.mode === 'cell' ? sel.c1 : 0
  if (!data) {
    return (
      <tr className={'dbw-grow dbw-row-loading' + (rowSel ? ' rowsel' : '')} data-ri={ri}>
        <td className="dbw-rownum">{ri + 1}</td>
        <td colSpan={Math.max(1, colCount - 1)} style={{ color: 'var(--dbw-dim, #888)' }}>…</td>
      </tr>
    )
  }
  const cells = []
  for (let ci = from; ci < to; ci++) {
    const v = data[ci]
    const selCls = ci >= selC0 && ci <= selC1 ? ' sel' : ''
    if (v === null) {
      cells.push(<td key={ci} className={'null' + selCls}>NULL</td>)
      continue
    }
    const s = String(v)
    cells.push(s.length > clips[ci]
      ? <td key={ci} className={selCls ? 'sel' : undefined} title={s}>{s.slice(0, clips[ci])}</td>
      : <td key={ci} className={selCls ? 'sel' : undefined}>{s}</td>)
  }
  return (
    <tr className={'dbw-grow' + (rowSel ? ' rowsel' : '')} data-ri={ri}>
      <td className="dbw-rownum">{ri + 1}</td>
      {from > 0 ? <td className="dbw-colpad" /> : null}
      {cells}
      {to < data.length ? <td className="dbw-colpad" /> : null}
    </tr>
  )
})

const ICON_PROPS = {
  width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round',
}
// 列头动作钮用更小的字形，整组更紧凑
const TH_ICON_PROPS = { ...ICON_PROPS, width: 11, height: 11 }
const IconAsc = () => <svg {...TH_ICON_PROPS}><path d="M6 10.5V2M2.6 5.4 6 2l3.4 3.4" /></svg>
const IconDesc = () => <svg {...TH_ICON_PROPS}><path d="M6 1.5V10M2.6 6.6 6 10l3.4-3.4" /></svg>
const IconFunnel = () => <svg {...TH_ICON_PROPS}><path d="M1.8 2.4h8.4L6.9 6.4v3.2L5.1 10.8V6.4z" /></svg>
const IconClose = () => <svg {...TH_ICON_PROPS}><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg>
const IconChevron = () => <svg {...ICON_PROPS}><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
const IconSearch = () => <svg {...ICON_PROPS}><circle cx="5.2" cy="5.2" r="3.2" /><path d="M7.6 7.6 10.4 10.4" /></svg>
const IconCheck = () => <svg {...ICON_PROPS}><path d="M2.5 6.2 5 8.7l4.5-5" /></svg>

/** 值清单（固定行高窗口化）：5 万行结果里 distinct 值可能上千，只渲染可视区 ±6 行。 */
function ValueList({ items, isChecked, onToggle }) {
  const ref = useRef(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(260)
  const ROW_H = 24
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setViewH(el.clientHeight)
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // 搜索收窄后旧滚动位作废：绘制前归零（渲染期也把窗口夹回新内容高度，避免首帧切出空列表）
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = 0
    setScrollTop(0)
  }, [items])
  const top = Math.min(scrollTop, Math.max(0, items.length * ROW_H - viewH))
  const start = Math.max(0, Math.floor(top / ROW_H) - 6)
  const end = Math.min(items.length, Math.ceil((top + viewH) / ROW_H) + 6)
  return (
    <div className="dbw-fp-list" ref={ref} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
      <div className="dbw-fp-listspace" style={{ height: items.length * ROW_H }}>
        {items.slice(start, end).map((it, i) => (
          <div key={it.key} className="dbw-fp-item" style={{ top: (start + i) * ROW_H }}
            onClick={() => onToggle(it.key)}>
            <span className={'dbw-fp-checkbox' + (isChecked(it.key) ? ' on' : '')}>
              {isChecked(it.key) ? <IconCheck /> : null}
            </span>
            <span className="dbw-fp-item-label">{it.label}</span>
            <span className="dbw-fp-item-count">{it.count}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** 表头漏斗弹层：值清单 + 自定义条件（Excel 式，行为对照 SqlResultGrid.OpenFilterPopup）。
 *  值勾选/操作数输入即刻生效；选算子即收起值清单（条件接管，值通道归全选）；
 *  NULL 与空串分开列出；外点/Esc 关闭，Esc 先收算子清单。 */
function FilterPopup({ ci, filter, stats, anchor, areaRef, onApplyColumn, onClearColumn, onClose }) {
  const shellRef = useRef(null)
  const searchRef = useRef(null)
  const valueARef = useRef(null)
  const [pos, setPos] = useState(null)
  const [search, setSearch] = useState(filter?.search ?? '')
  const [opFlyout, setOpFlyout] = useState(false)
  const [op, setOp] = useState(filter?.condition?.op ?? null)
  const [a, setA] = useState(filter?.condition?.a ?? '')
  const [b, setB] = useState(filter?.condition?.b ?? '')
  const [matchCase, setMatchCase] = useState(!!filter?.condition?.matchCase)
  const kind = stats.kind
  const between = op === 'between'
  const noValue = !!op && NO_VALUE_OPS.has(op)
  const hintA = between ? '下界' : op === 'topn' ? 'N' : kind === 'date' ? 'yyyy-MM-dd' : kind === 'number' ? '数值' : '值'

  // 弹层右缘对齐锚点（漏斗），优先落在下方；放不下翻到上方，整体夹在结果区里
  useLayoutEffect(() => {
    const el = shellRef.current
    const area = areaRef.current
    if (!el || !area) return
    const place = () => {
      const w = el.offsetWidth, h = el.offsetHeight
      const aw = area.clientWidth, ah = area.clientHeight
      const left = Math.max(4, Math.min(anchor.right - w, aw - w - 4))
      let top = anchor.bottom + 2
      if (top + h > ah - 4) top = Math.max(4, anchor.top - h - 2)
      if (top + h > ah - 4) top = Math.max(4, ah - h - 4)
      setPos((p) => (p && Math.abs(p.left - left) < 0.5 && Math.abs(p.top - top) < 0.5 ? p : { left, top }))
    }
    place()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(place)
    ro.observe(el)
    ro.observe(area)
    return () => ro.disconnect()
  }, [anchor, areaRef])

  // 外点关闭（窗口内任意处）：弹层不是 Popup，直接监听文档按下
  useEffect(() => {
    const onDown = (e) => {
      if (shellRef.current && !shellRef.current.contains(e.target)) onClose()
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [onClose])
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (opFlyout) setOpFlyout(false)
      else onClose()
      e.stopPropagation()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [opFlyout, onClose])

  // 条件联动：算子/操作数/大小写任何变化即重算；操作数不齐只撤条件，不碰值通道
  useEffect(() => {
    if (!op) return
    const cond = { op, a: a.trim(), b: b.trim(), matchCase }
    onApplyColumn(ci, (f) => {
      if (conditionValid(cond)) return { ...f, values: null, condition: cond, search: null }
      return f.condition ? { ...f, condition: null } : f
    })
  }, [op, a, b, matchCase, ci, onApplyColumn])

  useEffect(() => {
    if (filter?.condition) valueARef.current?.focus()
    else if (searchRef.current) searchRef.current.focus()
  }, [])   // 只在打开时定焦点：搜索框（值清单模式）或首个操作数（条件模式）

  const items = useMemo(() => stats.list.map((k) => ({ key: k, label: keyLabel(k), count: stats.counts.get(k) })), [stats])
  const shown = useMemo(() => {
    const t = search.trim().toLowerCase()
    return t ? items.filter((it) => it.label.toLowerCase().includes(t)) : items
  }, [items, search])
  const checkedValues = filter?.values ?? null
  const isChecked = (k) => !checkedValues || checkedValues.has(k)
  const checkedCount = items.reduce((n, it) => n + (isChecked(it.key) ? 1 : 0), 0)
  const baseAll = shown.length ? shown : items
  const allChecked = baseAll.every((it) => isChecked(it.key))
  const condNow = op ? { op, a: a.trim(), b: b.trim(), matchCase } : null
  const footerText = op
    ? (conditionValid(condNow) ? checkedCount + ' / ' + items.length + ' · 条件' : '条件')
    : checkedCount + ' / ' + items.length
  const groups = []
  for (const o of OPS_BY_KIND[kind] ?? OPS_BY_KIND.text) {
    const g = opGroup(o)
    if (!groups.length || groups[groups.length - 1].name !== g) groups.push({ name: g, ops: [] })
    groups[groups.length - 1].ops.push(o)
  }

  const toggleValue = (key) => {
    onApplyColumn(ci, (f) => {
      const cur = f.values ? new Set(f.values) : new Set(stats.list)
      if (cur.has(key)) cur.delete(key)
      else cur.add(key)
      return { ...f, values: cur.size === stats.list.length ? null : cur }
    })
  }
  const toggleAll = () => {
    const target = !allChecked
    onApplyColumn(ci, (f) => {
      const cur = f.values ? new Set(f.values) : new Set(stats.list)
      for (const it of baseAll) {
        if (target) cur.add(it.key)
        else cur.delete(it.key)
      }
      return { ...f, values: cur.size >= stats.list.length ? null : cur }
    })
  }
  const clearAll = () => {
    setOp(null); setA(''); setB(''); setMatchCase(false); setOpFlyout(false); setSearch('')
    onClearColumn(ci)
  }
  // 搜索词即列筛选的一部分：键入当下就落进筛选状态，结果区同步收窄；清空即撤除。
  // 中文输入法组合期间只过滤值清单（对照 LegacySQL TextChanged），提交字符后再过滤结果区。
  const applySearch = (v) => {
    const term = v.trim()
    onApplyColumn(ci, (f) => ((f.search ?? '') === term ? f : { ...f, search: term || null }))
  }
  const onSearchChange = (e) => {
    setSearch(e.target.value)
    if (!e.nativeEvent.isComposing) applySearch(e.target.value)
  }
  const onInputKey = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); onClose() }
  }

  return (
    <div ref={shellRef} className="dbw-fp" tabIndex={-1}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}>
      <div className="dbw-fp-cond">
        <button type="button" className="dbw-fp-opbtn" title="自定义条件：大于、小于、介于、包含……"
          onClick={() => setOpFlyout((v) => !v)}>
          <span className={'dbw-fp-optext' + (op ? ' on' : '')}>{op ? opShort(op, kind) : KIND_MENU[kind]}</span>
          <IconChevron />
        </button>
        {op && !noValue ? (
          <>
            <span className="dbw-fp-inputwrap" style={{ marginLeft: 4 }}>
              <input ref={valueARef} className="dbw-fp-input" value={a} placeholder={hintA}
                onChange={(e) => setA(e.target.value)} onKeyDown={onInputKey} />
            </span>
            {between ? <span className="dbw-fp-and">和</span> : null}
            {between ? (
              <span className="dbw-fp-inputwrap">
                <input className="dbw-fp-input" value={b} placeholder="上界"
                  onChange={(e) => setB(e.target.value)} onKeyDown={onInputKey} />
              </span>
            ) : null}
          </>
        ) : null}
        {noValue ? <span className="dbw-fp-novalue">无需输入值</span> : null}
      </div>
      {op && kind === 'text' && TEXT_OPS.has(op) ? (
        <div className="dbw-fp-texthint">
          <span className="dbw-fp-check" onClick={() => setMatchCase((v) => !v)}>
            <span className={'dbw-fp-checkbox' + (matchCase ? ' on' : '')}>{matchCase ? <IconCheck /> : null}</span>
            区分大小写
          </span>
          <span title="文本条件支持通配符：* 或 % 匹配任意串，? 匹配单个字符（_ 按字面量）。例：A* 以 A 开头；*x* 含 x">通配符 * ? %</span>
        </div>
      ) : null}
      {op ? null : (
        <>
          <label className="dbw-fp-searchrow">
            <IconSearch />
            <input ref={searchRef} className="dbw-fp-search" aria-label="搜索列值" placeholder="输入关键词搜索值…" value={search}
              onChange={onSearchChange} onCompositionEnd={(e) => applySearch(e.currentTarget.value)}
              onKeyDown={onInputKey} />
          </label>
          <div className="dbw-fp-all">
            <span className="dbw-fp-check" onClick={toggleAll}>
              <span className={'dbw-fp-checkbox' + (allChecked ? ' on' : '')}>{allChecked ? <IconCheck /> : null}</span>
              (全选)
            </span>
          </div>
          <ValueList items={shown} isChecked={isChecked} onToggle={toggleValue} />
        </>
      )}
      <div className="dbw-fp-footer">
        <button type="button" className="dbw-fp-clear" onClick={clearAll}>清除筛选</button>
        <span>{footerText}</span>
      </div>
      {opFlyout ? (
        <div className="dbw-fp-ops">
          {groups.map((g) => (
            <div key={g.name}>
              <div className="dbw-fp-opgroup">{g.name}</div>
              {g.ops.map((o) => (
                <div key={o} className="dbw-fp-oprow" onClick={() => { setOp(o); setOpFlyout(false) }}>
                  <span className={'dbw-fp-opcheck' + (o === op ? ' on' : '')}>{o === op ? <IconCheck /> : null}</span>
                  <span className={'dbw-fp-oplabel' + (o === op ? ' on' : '')}>{opShort(o, kind)}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/* ── 落盘分页数据源 ──
   大结果：宿主已全量落盘，网格按滚动窗口分块拉取（BLOCK 行/块，稀疏数组填洞）；
   筛选/排序需要全量语义时后台整段加载（ensureAll），加载期间对已加载行即时生效。 */

const BLOCK = 256
const FULL_STEP = 5000

function createStore(set, tabId, setIndex) {
  return {
    set, tabId, setIndex,
    paged: !!set.runId && (set.totalRows ?? set.rows.length) > set.rows.length,
    rows: set.rows.slice(),        // 稀疏：内联首屏 + 按需填入的分块
    total: set.totalRows ?? set.rows.length,
    loaded: set.rows.length,
    blocks: new Set(),
    version: 0,
    fullLoading: false,
    bump: null,                    // GridBody 渲染后注入（触发重渲染）
  }
}

function blockCovered(store, b) {
  const s = b * BLOCK, e = Math.min(store.total, s + BLOCK)
  for (let i = s; i < e; i++) if (store.rows[i] === undefined) return false
  return true
}

function fillRows(store, offset, arr) {
  let added = 0
  for (let i = 0; i < arr.length; i++) {
    const idx = offset + i
    if (idx >= store.total) break
    if (store.rows[idx] === undefined) { store.loaded++; added++ }
    store.rows[idx] = arr[i]
  }
  return added
}

function fetchBlock(store, b) {
  if (!store.paged || store.blocks.has(b) || blockCovered(store, b)) return
  store.blocks.add(b)
  api.resultPage(store.tabId, store.set.runId, store.setIndex, b * BLOCK, BLOCK)
    .then((r) => {
      if (r.stale || !Array.isArray(r.rows) || !r.rows.length) return
      if (fillRows(store, b * BLOCK, r.rows)) { store.version++; store.bump?.() }
    })
    .catch(() => { store.blocks.delete(b) })
}

function ensureWindow(store, from, to) {
  if (!store.paged) return
  const b0 = Math.floor(Math.max(0, from) / BLOCK)
  const b1 = Math.floor(Math.min(store.total, Math.max(0, to)) / BLOCK)
  for (let b = b0; b <= b1; b++) fetchBlock(store, b)
}

/** 后台整段加载全量（筛选/排序前触发）：加载期间网格/筛选对已加载行即时生效并渐进更新。 */
async function ensureAll(store) {
  if (!store.paged || store.fullLoading || store.loaded >= store.total) return
  store.fullLoading = true
  store.bump?.()
  try {
    for (let off = 0; off < store.total; off += FULL_STEP) {
      const r = await api.resultPage(store.tabId, store.set.runId, store.setIndex, off, FULL_STEP)
      if (r.stale) break
      if (Array.isArray(r.rows)) fillRows(store, off, r.rows)
      store.version++
      store.bump?.()
    }
  } catch { /* 网络失败：保留已加载部分，可重试（再次筛选/排序触发） */ }
  store.fullLoading = false
  store.bump?.()
}

function GridBody({ set, tabId, index: setIndex, filter, gridApi, onGridState }) {
  const wrapRef = useRef(null)
  const areaRef = useRef(null)
  const dragRef = useRef(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(0)
  const [scrollH, setScrollH] = useState(0)
  const [viewW, setViewW] = useState(0)
  const [scrollW, setScrollW] = useState(0)
  const [scrollLeft, setScrollLeft] = useState(0)
  const [rowH, setRowH] = useState(21)
  const [hoverCi, setHoverCi] = useState(null)
  const [popupCi, setPopupCi] = useState(null)
  const [popupAnchor, setPopupAnchor] = useState(null)
  // 选区（展示行号 × 逻辑列号，闭区间；mode='row' 为行号整行选中）与右键菜单/提示条
  const [selection, setSelection] = useState(null)
  const [cellMenu, setCellMenu] = useState(null)
  const [toast, setToast] = useState(null)
  const anchorRef = useRef(null)
  const selDragRef = useRef(null)
  const toastTimerRef = useRef(null)

  // 分页数据源（大结果落盘按需拉取；set 更换即重建）
  const storeRef = useRef(null)
  if (!storeRef.current || storeRef.current.set !== set) storeRef.current = createStore(set, tabId, setIndex)
  const store = storeRef.current
  const [, forceRender] = useState(0)
  if (!store.bump) store.bump = () => forceRender((v) => v + 1)
  const version = store.version

  // 每个结果集各留一份排序/筛选状态（切结果页签回来原样恢复）；set 变即换到该集的状态
  const [viewSet, setViewSet] = useState(set)
  const [view, setView] = useState(() => loadView(set))
  if (viewSet !== set) {
    setViewSet(set)
    setView(loadView(set))
  }
  useEffect(() => { viewCache.set(set, view) }, [set, view])
  const updateView = useCallback((fn) => { setView(fn) }, [])
  const closePopup = useCallback(() => setPopupCi(null), [])
  const applyColumn = useCallback((ci, mutate) => {
    updateView((v) => {
      const prev = v.filters[ci] ?? { values: null, condition: null }
      const next = mutate(prev)
      if (next === prev) return v
      const filters = { ...v.filters }
      if (filterActive(next)) filters[ci] = next
      else delete filters[ci]
      return { ...v, filters }
    })
  }, [updateView])
  const clearColumn = useCallback((ci) => {
    updateView((v) => {
      if (!v.filters[ci]) return v
      const filters = { ...v.filters }
      delete filters[ci]
      return { ...v, filters }
    })
  }, [updateView])
  const clearAllFilters = useCallback(() => {
    closePopup()
    updateView((v) => (Object.keys(v.filters).length ? { ...v, filters: {} } : v))
  }, [updateView, closePopup])
  // 表头 ↑/↓ 钮：直接指方向；再点同向=取消排序
  const setSortDir = useCallback((ci, desc) => {
    updateView((v) => (v.sort && v.sort.ci === ci && v.sort.desc === desc ? { ...v, sort: null } : { ...v, sort: { ci, desc } }))
  }, [updateView])
  const openFilter = useCallback((ci, ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    const area = areaRef.current
    if (!area) return
    const r = ev.currentTarget.getBoundingClientRect()
    const ar = area.getBoundingClientRect()
    setPopupAnchor({ right: r.right - ar.left, top: r.top - ar.top, bottom: r.bottom - ar.top })
    setPopupCi(ci)
  }, [])

  const f = (filter ?? '').trim().toLowerCase()
  // 导出取当前筛选口径（ref 供命令口读取，避免 gridApi effect 闭包过期）
  const filterRef = useRef(null)
  filterRef.current = { filters: view.filters, quick: f }
  // 活跃列筛选：值清单集合 + 条件（条件按列形态预编译通配符正则/统计阈值）
  const preparedFilters = useMemo(() => {
    const out = []
    for (const k of Object.keys(view.filters)) {
      const fv = view.filters[k]
      if (!filterActive(fv)) continue
      const ci = Number(k)
      const kind = columnStats(store, ci).kind
      out.push({
        ci,
        values: fv.values,
        search: fv.search ? fv.search.toLowerCase() : '',
        cond: fv.condition ? prepareCondition(fv.condition, store, ci, kind) : null,
        kind,
      })
    }
    return out
  }, [store, version, view.filters])

  // 展示行：未筛选未排序=直接窗口读稀疏 store.rows（count=全量 total）；
  // 有筛选/排序=稠密数组（洞跳过——全量加载推进时渐进精确）。
  const display = useMemo(() => {
    const dense = () => { const a = []; for (const r of store.rows) if (r) a.push(r); return a }
    const sorter = view.sort
      ? (ra, rb) => compareSortValues(sortKeyOf(ra[view.sort.ci]), sortKeyOf(rb[view.sort.ci]), view.sort.desc)
      : null
    if (f || preparedFilters.length) {
      const day0 = new Date()
      day0.setHours(0, 0, 0, 0)
      const dayMs = day0.getTime()
      const out = []
      for (const r of store.rows) {
        if (!r) continue                     // 未加载行（稀疏洞）
        if (f && !r.some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(f))) continue
        let hit = true
        for (const fl of preparedFilters) {
          const key = cellKey(r[fl.ci])
          if (fl.search && !keyLabel(key).toLowerCase().includes(fl.search)) { hit = false; break }
          if (fl.values && !fl.values.has(key)) { hit = false; break }
          if (fl.cond && !matchesCondition(key, fl.cond, fl.kind, dayMs)) { hit = false; break }
        }
        if (hit) out.push(r)
      }
      if (sorter) out.sort(sorter)
      return { list: out, count: out.length }
    }
    if (view.sort) {
      const out = dense()
      out.sort(sorter)
      return { list: out, count: out.length }
    }
    return { list: null, count: store.total }
  }, [store, version, f, preparedFilters, view.sort])
  const count = display.list ? display.list.length : display.count
  const widths = useMemo(() => view.widths ?? colWidths(set), [set, view.widths])
  const { clips, xs } = useMemo(() => {
    const xs = [0]
    for (const w of widths) xs.push(xs[xs.length - 1] + w)
    return { clips: widths.slice(1).map((w) => Math.max(8, Math.ceil((w - COL_PAD) / 6.5) + 2)), xs }
  }, [widths])
  const nCols = set.columns.length
  const resizeCleanupRef = useRef(null)
  const lastResizeClickRef = useRef(null)
  useEffect(() => () => resizeCleanupRef.current?.(), [set])
  useEffect(() => () => selDragRef.current?.(), [set])
  useEffect(() => () => clearTimeout(toastTimerRef.current), [])
  // 筛选/排序/快速筛选/结果集切换后行号语义变化，选区与右键菜单一并作废
  useEffect(() => {
    setSelection(null)
    setCellMenu(null)
    anchorRef.current = null
  }, [set, f, view.filters, view.sort])

  // 双击列宽手柄：表头 + 当前可见行内容一次量到合适宽度（行号列按行数），采样口径同自动列宽
  const autoFitColumn = useCallback((index) => {
    let width
    if (index === 0) {
      width = Math.max(40, Math.round(textWidth(String(count), GRID_FONT)) + COL_PAD)
    } else {
      const ci = index - 1
      let w = textWidth(set.columns[ci]?.name ?? '', GRID_HEAD_FONT) + TH_SORT_RESERVE
      const rows = display.list ?? store.rows
      const step = rows.length > 300 ? Math.ceil(rows.length / 300) : 1
      for (let i = 0; i < rows.length; i += step) {
        const r = rows[i]
        if (!r) continue
        const v = r[ci]
        if (v === null || v === undefined) continue
        const s = String(v)
        const sw = textWidth(s.length > 200 ? s.slice(0, 200) : s, GRID_FONT)
        if (sw > w) w = sw
      }
      width = Math.round(Math.min(COL_MAX, Math.max(COL_MIN, w))) + COL_PAD
    }
    closePopup()
    flushSync(() => updateView((v) => {
      const current = v.widths ?? widths
      if (current[index] === width) return v
      const next = current.slice()
      next[index] = width
      return { ...v, widths: next }
    }))
  }, [set, count, display, store, widths, closePopup, updateView])

  const startColumnResize = useCallback((index, e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    // 同一手柄 500ms 内二次按下（未拖动）= 双击 → 自适应列宽（pointerdown 已被 preventDefault，
    // 原生 dblclick 不可靠，这里自行判定）
    const now = Date.now()
    const prevClick = lastResizeClickRef.current
    if (prevClick && prevClick.index === index && now - prevClick.at < 500
      && Math.abs(e.clientX - prevClick.x) <= 3 && Math.abs(e.clientY - prevClick.y) <= 3) {
      lastResizeClickRef.current = null
      autoFitColumn(index)
      return
    }
    lastResizeClickRef.current = { index, at: now, x: e.clientX, y: e.clientY }
    resizeCleanupRef.current?.()
    closePopup()
    const startX = e.clientX
    const startWidth = widths[index]
    const pointerId = e.pointerId
    document.documentElement.classList.add('dbw-resizing-columns')
    const move = (ev) => {
      if (ev.pointerId !== pointerId) return
      if (ev.buttons === 0) { stop(); return }
      if (Math.abs(ev.clientX - startX) > 3) lastResizeClickRef.current = null
      const width = Math.max(index === 0 ? 40 : COL_MIN + COL_PAD, Math.round(startWidth + ev.clientX - startX))
      flushSync(() => updateView((v) => {
        const current = v.widths ?? widths
        if (current[index] === width) return v
        const next = current.slice()
        next[index] = width
        return { ...v, widths: next }
      }))
    }
    const stop = (ev) => {
      if (ev?.pointerId != null && ev.pointerId !== pointerId) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      document.documentElement.classList.remove('dbw-resizing-columns')
      resizeCleanupRef.current = null
    }
    resizeCleanupRef.current = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
  }, [widths, autoFitColumn, closePopup, updateView])

  // 列窗口：只渲染水平视口附近的列（宽表 40+ 列时每帧单元格重排量降一个数量级）；
  // 300px 预取两侧，盖住滚轮等异步滚动在窗口失效前的位移。
  const COL_OVERSCAN = 300
  const { from, to } = useMemo(() => {
    const total = xs[nCols + 1]
    const lo = Math.min(Math.max(xs[1], scrollLeft - COL_OVERSCAN), total - 1)
    const hi = Math.min(total, scrollLeft + Math.max(viewW, 400) + COL_OVERSCAN)
    let a = 0
    while (a < nCols && xs[a + 2] <= lo) a++
    let b = a
    while (b < nCols && xs[b + 1] < hi) b++
    if (b === a) b = Math.min(nCols, a + 1)
    return { from: a, to: b }
  }, [xs, nCols, scrollLeft, viewW])
  const leftPadW = xs[from + 1] - xs[1]
  const rightPadW = xs[nCols + 1] - xs[to + 1]
  const colCount = 1 + (from > 0 ? 1 : 0) + (to - from) + (to < nCols ? 1 : 0)

  // 表头动作钮显隐跟随「悬浮列」（表头或该列任意单元格，复刻 LegacySQL SetHoverColumn）
  const ciAtCellIndex = (cellIndex) => {
    if (cellIndex === 0) return -1        // 行号列
    let idx = cellIndex - 1
    if (from > 0) {
      if (idx === 0) return null          // 左侧列占位
      idx -= 1
    }
    const ci = from + idx
    return ci >= from && ci < to ? ci : null
  }
  const ciOfCell = (cell) => {
    if (!cell || (cell.tagName !== 'TH' && cell.tagName !== 'TD')) return null
    const ci = ciAtCellIndex(cell.cellIndex)
    return ci === -1 ? null : ci
  }
  const onGridOver = (e) => {
    const cell = e.target && e.target.closest ? e.target.closest('th,td') : null
    setHoverCi(ciOfCell(cell))
  }

  /* ── 选区与复制（对照 LegacySQL CellOrRowHeader 选区 / 角钮·Ctrl+A 全选 / 右键复制）──
     选区坐标 = 展示行号（排序/筛选后仍稳定）× 逻辑列号；虚拟窗口只给可见格标类。
     行号列按下 = 整行选中；数据格按下 = 单元格，拖拽/Shift+点击扩展为矩形区域。 */
  const selRows = (a, b) => ({ mode: 'row', r0: Math.min(a, b), r1: Math.max(a, b), c0: 0, c1: Math.max(0, nCols - 1) })
  const selRect = (r1, c1, r2, c2) => ({
    mode: 'cell',
    r0: Math.min(r1, r2), r1: Math.max(r1, r2),
    c0: Math.min(c1, c2), c1: Math.max(c1, c2),
  })
  const selectAll = useCallback(() => {
    if (count <= 0 || nCols <= 0) return
    setSelection({ mode: 'cell', r0: 0, r1: count - 1, c0: 0, c1: nCols - 1 })
    anchorRef.current = null
    wrapRef.current?.focus?.({ preventScroll: true })
  }, [count, nCols])
  const showToast = (text, bad) => {
    clearTimeout(toastTimerRef.current)
    setToast({ text, bad: !!bad })
    toastTimerRef.current = setTimeout(() => setToast(null), bad ? 4000 : 1800)
  }
  const copySelection = async (includeHeader) => {
    const s = selection
    if (!s) return
    const r0 = Math.max(0, s.r0)
    const r1 = Math.min(count - 1, s.r1)
    const c0 = Math.max(0, s.c0)
    const c1 = Math.min(nCols - 1, s.c1)
    if (r1 < r0 || c1 < c0) return
    // 落盘分页：选区内还有未加载行时先整段拉取（与筛选/排序共用同一全量通道）
    if (store.paged && !display.list) {
      let unloaded = false
      for (let r = r0; r <= r1; r++) if (!store.rows[r]) { unloaded = true; break }
      if (unloaded) {
        showToast('正在加载选中行…')
        await ensureAll(store)
        for (let r = r0; r <= r1; r++) if (!store.rows[r]) {
          showToast('复制失败：选中行未加载完成', true)
          return
        }
      }
    }
    const rows = []
    for (let r = r0; r <= r1; r++) rows.push((display.list ? display.list[r] : store.rows[r]) ?? [])
    try {
      await copyText(buildClipText(set.columns, rows, c0, c1, includeHeader))
      showToast(`已复制 ${r1 - r0 + 1} 行 × ${c1 - c0 + 1} 列${includeHeader ? '（含标题）' : ''}`)
    } catch (err) {
      showToast('复制失败：' + (err?.message ?? err), true)
    }
  }
  // 事件目标 → { ri: 展示行号, row: 行号列?, ci: 逻辑列号 }
  const hitOf = (target) => {
    const cell = target && target.closest ? target.closest('td') : null
    if (!cell) return null
    const tr = cell.closest('tr')
    if (!tr || tr.classList.contains('dbw-grid-spacer')) return null
    const ri = Number(tr.dataset.ri)
    if (!Number.isFinite(ri)) return null
    const ci = ciAtCellIndex(cell.cellIndex)
    if (ci === null) return null
    return { ri, row: ci === -1, ci: ci === -1 ? null : ci }
  }
  const hitAtPoint = (x, y) => {
    const el = document.elementFromPoint(x, y)
    return el ? hitOf(el) : null
  }
  const onBodyPointerDown = (e) => {
    if (e.button !== 0) return
    const hit = hitOf(e.target)
    if (!hit) return
    e.preventDefault()
    const anchor = anchorRef.current
    if (e.shiftKey && anchor && anchor.row === hit.row) {
      setSelection(hit.row ? selRows(anchor.ri, hit.ri) : selRect(anchor.ri, anchor.ci, hit.ri, hit.ci))
    } else {
      anchorRef.current = hit
      setSelection(hit.row ? selRows(hit.ri, hit.ri) : selRect(hit.ri, hit.ci, hit.ri, hit.ci))
    }
    wrapRef.current?.focus?.({ preventScroll: true })
    const origin = hit
    const extend = (ev) => {
      if (ev.buttons === 0) { stop(); return }
      const h = hitAtPoint(ev.clientX, ev.clientY)
      if (!h || h.row !== origin.row) return
      setSelection(origin.row ? selRows(origin.ri, h.ri) : selRect(origin.ri, origin.ci, h.ri, h.ci))
    }
    const stop = () => {
      window.removeEventListener('pointermove', extend)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      document.documentElement.classList.remove('dbw-selecting-cells')
      selDragRef.current = null
    }
    selDragRef.current?.()
    selDragRef.current = stop
    document.documentElement.classList.add('dbw-selecting-cells')
    window.addEventListener('pointermove', extend)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
  }
  // 右键落在选区外先落选中（对照 OnRightButtonDown），菜单含复制/含标题/全选
  const onGridContextMenu = (e) => {
    e.preventDefault()
    const hit = hitOf(e.target)
    const cur = selection
    if (hit) {
      const inSel = !!cur && hit.ri >= cur.r0 && hit.ri <= cur.r1 &&
        (hit.row ? cur.mode === 'row' : cur.mode === 'row' || (hit.ci >= cur.c0 && hit.ci <= cur.c1))
      if (!inSel) {
        anchorRef.current = hit
        setSelection(hit.row ? selRows(hit.ri, hit.ri) : selRect(hit.ri, hit.ci, hit.ri, hit.ci))
      }
    }
    wrapRef.current?.focus?.({ preventScroll: true })
    setCellMenu(contextPoint(e, wrapRef.current))
  }
  const onGridKeyDown = (e) => {
    if (e.altKey) return
    const k = String(e.key || '').toLowerCase()
    if ((e.ctrlKey || e.metaKey) && k === 'a') {
      e.preventDefault()
      selectAll()
      return
    }
    if ((e.ctrlKey || e.metaKey) && k === 'c') {
      if (selection) {
        e.preventDefault()
        copySelection(false)
      }
      return
    }
    if (e.key === 'Escape' && selection) {
      if (cellMenu) return   // 右键菜单开着时 Esc 只收菜单
      e.preventDefault()
      setSelection(null)
      anchorRef.current = null
    }
  }

  // 状态条回传：已加载/可见/全量行数 + 加载态 + 生效中的列筛选 chips（key 供上层对账当前结果集）
  const chips = useMemo(() => buildChips(set, view.filters), [set, view.filters])
  const stateRef = useRef(onGridState)
  stateRef.current = onGridState
  useEffect(() => {
    stateRef.current?.({
      key: `${set.runId ?? 'x'}:${setIndex}`,
      runId: set.runId ?? null,
      setIndex,
      total: store.loaded,
      visible: display.list ? display.list.length : store.total,
      fullTotal: store.total,
      loading: store.fullLoading,
      paged: store.paged,
      truncated: !!set.truncated,
      filtered: !!(f || preparedFilters.length),
      chips,
    })
  }, [set, setIndex, store, version, display, chips])
  // 筛选/排序需全量语义：分页未加载完时后台整段加载（加载期间对已加载行即时生效）
  useEffect(() => {
    if ((f || preparedFilters.length || view.sort) && store.paged && store.loaded < store.total) {
      ensureAll(store)
    }
  }, [f, preparedFilters, view.sort, store, version])
  useEffect(() => () => { stateRef.current?.(null) }, [])
  useEffect(() => {
    if (!gridApi) return
    gridApi.current = {
      clearAll: clearAllFilters,
      clearColumn,
      getExportFilter: () => exportFilterSpec(filterRef.current.filters, filterRef.current.quick),
    }
    return () => { gridApi.current = null }
  }, [gridApi, clearAllFilters, clearColumn])

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => { setViewH(el.clientHeight); setScrollH(el.scrollHeight); setViewW(el.clientWidth); setScrollW(el.scrollWidth) }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 虚拟滚动以展示行数为准（未筛选=全量 total——落盘大结果滚动条直达任意行）。
  // 注意：须声明在下方行高校准/内容高度两个 useLayoutEffect 之前（其依赖数组引用 start/end 等）。
  const top = Math.min(scrollTop, Math.max(0, count * rowH - viewH))
  const start = Math.max(0, Math.floor(top / rowH) - OVERSCAN_ROWS)
  const end = Math.min(count, Math.ceil((top + viewH) / rowH) + OVERSCAN_ROWS)
  const before = start * rowH
  const after = Math.max(0, (count - end) * rowH)
  // 滚动窗口落盘分块拉取（fire-and-forget；到货后 bump 重渲染占位行）
  useEffect(() => { ensureWindow(store, start, end) }, [store, start, end])

  // 用真实渲染高度校准行距，占位高度按同一值算
  useLayoutEffect(() => {
    const tr = wrapRef.current?.querySelector('tbody tr.dbw-grow')
    if (!tr) return
    const h = tr.getBoundingClientRect().height
    if (h > 8 && Math.abs(h - rowH) > 0.5) setRowH(h)
  }, [start, end, rowH, viewH])

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    setScrollH(el.scrollHeight)
    setScrollW(el.scrollWidth)
    setScrollLeft(el.scrollLeft)
  }, [count, rowH, viewH, before, after, widths])

  useEffect(() => {
    const el = wrapRef.current
    if (el) el.scrollTop = 0
    setScrollTop(0)
  }, [set, f, view.filters])

  // 滚动是连续事件（默认异步批量提交），快速拖滚动条时旧行先被卷走、新窗口未挂载会露白；
  // flushSync 让新窗口在事件内同步提交，浏览器绘制本帧时行已就位。
  const onScroll = (e) => {
    const el = e.currentTarget
    if (popupCi !== null && el.scrollLeft !== scrollLeft) closePopup()   // 横滚把列头挪走，弹层锚点失效
    flushSync(() => {
      setScrollTop(el.scrollTop)
      setScrollLeft(el.scrollLeft)
    })
  }

  // 原生滚动条（纵/横）拖拽都走合成线程，快速拖动会先露空帧；
  // 两条都改覆盖式自绘：常显浅色、hover 加深、拖拽在 pointermove 内同步提交。
  const sbRef = useRef(null)
  const sbhRef = useRef(null)
  const hsRef = useRef(null)
  const SB_LANE = 12
  const canScroll = scrollH > viewH + 1
  const canScrollX = scrollW > viewW + 1
  const vLaneH = viewH
  const trackH = Math.max(0, vLaneH - 8)
  const thumbH = canScroll ? Math.min(trackH, Math.max(40, Math.round(trackH * viewH / scrollH))) : 0
  const maxScroll = Math.max(1, scrollH - viewH)
  const thumbTop = 4 + Math.min(1, Math.max(0, scrollTop) / maxScroll) * Math.max(0, trackH - thumbH)
  const hLaneW = Math.max(0, viewW - 2 - (canScroll ? SB_LANE + 2 : 2))
  const hTrackW = Math.max(0, hLaneW - 8)
  const thumbW = canScrollX ? Math.min(hTrackW, Math.max(40, Math.round(hTrackW * viewW / scrollW))) : 0
  const maxHScroll = Math.max(1, scrollW - viewW)
  const thumbLeft = 4 + Math.min(1, Math.max(0, scrollLeft) / maxHScroll) * Math.max(0, hTrackW - thumbW)

  // 自绘条常显后盖住滚动容器边缘，滚轮落在条上会失去滚动（条不是 wrap 的祖先），手动转发
  useEffect(() => {
    const targets = [sbRef.current, sbhRef.current, hsRef.current].filter(Boolean)
    if (targets.length === 0) return
    const onWheel = (e) => {
      const el = wrapRef.current
      if (!el) return
      const k = e.deltaMode === 1 ? rowH : 1
      e.preventDefault()
      el.scrollTop += e.deltaY * k
      el.scrollLeft += e.deltaX * k
      flushSync(() => {
        setScrollTop(el.scrollTop)
        setScrollLeft(el.scrollLeft)
      })
    }
    for (const t of targets) t.addEventListener('wheel', onWheel, { passive: false })
    return () => { for (const t of targets) t.removeEventListener('wheel', onWheel) }
  }, [canScroll, canScrollX, rowH])

  const onThumbDown = (e) => {
    e.preventDefault()
    const el = wrapRef.current
    if (!el) return
    dragRef.current = { y: e.clientY, scroll: el.scrollTop, ratio: maxScroll / Math.max(1, trackH - thumbH) }
    const move = (ev) => {
      const d = dragRef.current
      if (!d) return
      if (ev.buttons === 0) { up(); return }   // 在窗口外松开时收不到 pointerup，避免“粘住”
      const y = Math.max(0, Math.min(maxScroll, d.scroll + (ev.clientY - d.y) * d.ratio))
      el.scrollTop = y
      flushSync(() => setScrollTop(y))
    }
    const up = () => {
      dragRef.current = null
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const onHThumbDown = (e) => {
    e.preventDefault()
    const el = wrapRef.current
    if (!el) return
    const start = { x: e.clientX, scroll: el.scrollLeft, ratio: maxHScroll / Math.max(1, hTrackW - thumbW) }
    const move = (ev) => {
      if (ev.buttons === 0) { up(); return }   // 在窗口外松开时收不到 pointerup，避免“粘住”
      const x = Math.max(0, Math.min(maxHScroll, start.scroll + (ev.clientX - start.x) * start.ratio))
      el.scrollLeft = x
      flushSync(() => setScrollLeft(x))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const colgroup = useMemo(() => (
    <colgroup>
      <col style={{ width: widths[0] }} />
      {from > 0 ? <col style={{ width: leftPadW }} /> : null}
      {Array.from({ length: to - from }, (_, k) => <col key={from + k} style={{ width: widths[from + k + 1] }} />)}
      {to < nCols ? <col style={{ width: rightPadW }} /> : null}
    </colgroup>
  ), [widths, leftPadW, rightPadW, from, to, nCols])

  // 表头/列宽只在结果集、横窗、排序/筛选或悬浮列变化时重建；纵向滚动时 React 直接复用同一元素
  const head = useMemo(() => (
    <thead>
      <tr>
        <th className="dbw-rownum" title="全选（Ctrl+A）" onClick={selectAll}>
          <span className="dbw-corner" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 2.5h7l-7 7z" fill="currentColor" /></svg>
          </span>
          <span className="dbw-col-resize" role="separator" aria-orientation="vertical" aria-label="调整行号列宽"
            title="拖动调整行号列宽" onPointerDown={(e) => startColumnResize(0, e)}
            onClick={(e) => e.stopPropagation()} />
        </th>
        {from > 0 ? <th className="dbw-colpad" /> : null}
        {set.columns.slice(from, to).map((c, k) => {
          const ci = from + k
          const fv = view.filters[ci]
          const filtered = filterActive(fv)
          const sorted = !!view.sort && view.sort.ci === ci
          const sortedDesc = sorted && view.sort.desc
          const hover = hoverCi === ci || popupCi === ci
          // 显隐规则照抄 LegacySQL UpdateHeaderActions：漏斗=悬浮/已筛选；↑↓=悬浮时两个都给，
          // 平时只留当前方向那一个；清除 ×=已筛选且悬浮；整层未显形时不占列名宽度。
          const buttons = []
          if (hover || (sorted && !sortedDesc)) {
            buttons.push(
              <button key="asc" type="button" className={'dbw-th-btn' + (sorted && !sortedDesc ? ' on' : '')}
                title="升序排序（再点取消）"
                onClick={(e) => { e.stopPropagation(); setSortDir(ci, false) }}><IconAsc /></button>
            )
          }
          if (hover || (sorted && sortedDesc)) {
            buttons.push(
              <button key="desc" type="button" className={'dbw-th-btn' + (sortedDesc ? ' on' : '')}
                title="降序排序（再点取消）"
                onClick={(e) => { e.stopPropagation(); setSortDir(ci, true) }}><IconDesc /></button>
            )
          }
          if (hover || filtered) {
            const tip = filtered
              ? '已筛选：' + [fv.values ? fv.values.size + ' 个值' : '', fv.search ? '搜索 "' + fv.search + '"' : '', fv.condition ? conditionSummary(fv.condition) : ''].filter(Boolean).join(' · ')
              : '筛选该列（值清单 + 自定义条件）'
            buttons.push(
              <button key="filter" type="button" className={'dbw-th-btn' + (filtered ? ' on' : '')}
                title={tip} onClick={(e) => openFilter(ci, e)}><IconFunnel /></button>
            )
          }
          if (hover && filtered) {
            buttons.push(
              <button key="clear" type="button" className="dbw-th-btn" title="清除该列筛选"
                onClick={(e) => {
                  e.stopPropagation()
                  clearColumn(ci)
                  if (popupCi === ci) closePopup()
                }}><IconClose /></button>
            )
          }
          return (
            <th key={ci} title={`${c.name} ${c.type ?? ''}`}>
              {/* 动作钮显形时不加省略号：文字直接裁切（列头点击排序已移除） */}
              <span className="dbw-grid-colname" style={buttons.length ? { paddingRight: buttons.length * TH_BTN_W + TH_ACT_PAD, textOverflow: 'clip' } : null}>{c.name}</span>
              {buttons.length ? <span className="dbw-th-actions">{buttons}</span> : null}
              <span className="dbw-col-resize" role="separator" aria-orientation="vertical" aria-label={`调整 ${c.name} 列宽`}
                title="拖动调整列宽" onPointerDown={(e) => startColumnResize(ci + 1, e)}
                onClick={(e) => e.stopPropagation()} />
            </th>
          )
        })}
        {to < nCols ? <th className="dbw-colpad" /> : null}
      </tr>
    </thead>
  ), [set, from, to, nCols, view.sort, view.filters, hoverCi, popupCi, setSortDir, openFilter, clearColumn, closePopup, startColumnResize, selectAll])

  return (
    <div className="dbw-grid-area" ref={areaRef}>
      <div className="dbw-grid-wrap" ref={wrapRef} tabIndex={0} onScroll={onScroll}
        onKeyDown={onGridKeyDown} onContextMenu={onGridContextMenu}
        onMouseOver={onGridOver} onMouseLeave={() => setHoverCi(null)}>
        <table className="dbw-grid" style={{ tableLayout: 'fixed', width: xs[nCols + 1] + 1, boxSizing: 'border-box' }}>
          {colgroup}
          {head}
          <tbody onPointerDown={onBodyPointerDown}>
            {before > 0 ? <tr key="sp-before" className="dbw-grid-spacer" aria-hidden="true"><td colSpan={colCount} style={{ height: before }} /></tr> : null}
            {display.list
              ? display.list.slice(start, end).map((r, i) => (
                <Row key={start + i} data={r} ri={start + i} from={from} to={to} clips={clips} colCount={colCount} sel={selection} />
              ))
              : Array.from({ length: end - start }, (_, i) => start + i).map((ri) => (
                <Row key={ri} data={store.rows[ri] ?? null} ri={ri} from={from} to={to} clips={clips} colCount={colCount} sel={selection} />
              ))}
            {after > 0 ? <tr key="sp-after" className="dbw-grid-spacer" aria-hidden="true"><td colSpan={colCount} style={{ height: after }} /></tr> : null}
            {display.list && display.list.length === 0 ? <tr key="empty"><td className="dbw-rownum" colSpan={colCount} style={{ textAlign: 'center' }}>（无匹配行）</td></tr> : null}
          </tbody>
        </table>
      </div>
      {canScrollX ? <div className="dbw-grid-hspace" ref={hsRef} aria-hidden="true" /> : null}
      {canScroll ? (
        <div className="dbw-grid-sb" ref={sbRef} aria-hidden="true" style={{ height: vLaneH }}>
          <div className="dbw-grid-sb-thumb"
            style={{ height: thumbH, transform: `translateY(${thumbTop}px)` }}
            onPointerDown={onThumbDown} />
        </div>
      ) : null}
      {canScrollX ? (
        <div className="dbw-grid-sb-h" ref={sbhRef} aria-hidden="true" style={{ right: canScroll ? SB_LANE + 2 : 2 }}>
          <div className="dbw-grid-sb-h-thumb"
            style={{ width: thumbW, transform: `translateX(${thumbLeft}px)` }}
            onPointerDown={onHThumbDown} />
        </div>
      ) : null}
      {popupCi !== null && popupAnchor ? (
        <FilterPopup key={popupCi} ci={popupCi} filter={view.filters[popupCi] ?? null}
          stats={columnStats(store, popupCi)} anchor={popupAnchor} areaRef={areaRef}
          onApplyColumn={applyColumn} onClearColumn={clearColumn} onClose={closePopup} />
      ) : null}
      {cellMenu ? (
        <ContextMenu x={cellMenu.x} y={cellMenu.y} onClose={() => setCellMenu(null)} items={[
          { label: '复制', hint: 'Ctrl+C', disabled: !selection, onClick: () => copySelection(false) },
          { label: '复制（含标题）', disabled: !selection, onClick: () => copySelection(true) },
          { sep: true },
          { label: '全选', hint: 'Ctrl+A', onClick: selectAll },
        ]} />
      ) : null}
      {toast ? <div className={'dbw-grid-toast' + (toast.bad ? ' bad' : '')}>{toast.text}</div> : null}
    </div>
  )
}

function Grid({ set, tabId, index, filter, gridApi, onGridState }) {
  if (!set || set.columns.length === 0) return <div className="dbw-hint">（空结果集 {index > 0 ? index + 1 : ''}）</div>
  return <GridBody set={set} tabId={tabId} index={index} filter={filter} gridApi={gridApi} onGridState={onGridState} />
}

function csvEscape(v) {
  if (v === null || v === undefined) return ''
  const s = String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** 单元格 → 制表符文本（Excel 口径）：含制表/换行/引号才包双引号、内部引号翻倍；NULL 记空。 */
function tsvCell(v) {
  if (v === null || v === undefined) return ''
  const s = String(v)
  return /[\t\r\n"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}

/** 选区矩形 → 剪贴板文本（对照 LegacySQL BuildSelectionText）：CRLF 行、TAB 列、无尾行；
 *  可选首行列名。rowArrays 为按选中行序的行值数组。 */
export function buildClipText(columns, rowArrays, c0, c1, includeHeader) {
  const lines = []
  if (includeHeader) {
    const head = []
    for (let c = c0; c <= c1; c++) head.push(tsvCell(columns[c]?.name ?? ''))
    lines.push(head.join('\t'))
  }
  for (const row of rowArrays) {
    const cells = []
    for (let c = c0; c <= c1; c++) cells.push(tsvCell(row ? row[c] : ''))
    lines.push(cells.join('\t'))
  }
  return lines.join('\r\n')
}

export function downloadCsv(set, name) {
  if (!set) return
  const lines = [set.columns.map((c) => csvEscape(c.name)).join(',')]
  for (const r of set.rows) lines.push(r.map(csvEscape).join(','))
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${name || 'result'}.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}

/** 结果集 → XLSX 字节（单表；数字保持数值类型，其余按文本）。 */
export function xlsxBytes(set, name) {
  if (!set) return null
  const aoa = [set.columns.map((c) => c.name)].concat(set.rows)
  const wb = XLSX.utils.book_new()
  const sheet = String(name || '结果1').replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || '结果1'
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), sheet)
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
}

export function downloadXlsx(set, name) {
  const bytes = xlsxBytes(set, name)
  if (!bytes) return
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${name || 'result'}.xlsx`
  a.click()
  URL.revokeObjectURL(a.href)
}

/** 结果区是否只剩「（尚无结果——执行查询后显示）」占位：没有网格/消息/计划/错误可显示，也不在执行中。
 *  与 ResultsPane 的渲染分支同口径（下面任一成立即非占位）——工作台据此决定自动展开的结果区是否收回。 */
export function resultsPaneEmpty(result, planResult, error, running) {
  if (error || running || planResult || result?.view === 'messages') return false   // 错误 / 执行中 / 计划页 / 强制消息页（分析）
  return !result?.sets?.length && !result?.messages?.length                            // 否则：无结果集且无消息 = 占位
}

/** result: {sets, messages, durationMs} | planResult | error | filter/onFilter（底部筛选条上提合并）| onSetChange
 *  gridApi/onGridState：状态条 clear-all/chips/行数 ↔ 网格筛选状态（可选） */
export function ResultsPane({ result, planResult, error, running, onClear, maximized = false, onToggleMax, filter, onFilter, onSetChange, onOpenQuery, quoteFiles, tabTitle, tabId, gridApi, onGridState }) {
  const [tab, setTab] = useState('result0')   // result0..n | messages | plan

  // 计划返回/清空时自动切页签：出计划即置前（vscode-mssql 口径）；执行出错或无结果集时落消息页；
  // view:'messages'（分析按钮）强制落消息页——即使网格还留着上次结果/计划页在前（SSMS 分析口径）
  useEffect(() => {
    const msgs = result?.messages ?? []
    const hasError = msgs.some((m) => m && typeof m === 'object' && m.isError)
    if (result?.view === 'messages') { setTab('messages'); return }
    if (planResult) { setTab('plan'); return }
    setTab(hasError || (!result?.sets?.length && msgs.length) ? 'messages' : 'result0')
  }, [result, planResult])

  const setCount = result?.sets?.length ?? 0
  const curSet = tab.startsWith('result') && setCount ? result.sets[Number(tab.slice(6)) || 0] : null
  const curIndex = tab.startsWith('result') ? (Number(tab.slice(6)) || 0) : 0
  if (onSetChange) onSetChange(curIndex)

  return (
    <div className="dbw-results">
      <div className="dbw-results-tabs">
        {(result?.sets ?? []).map((s, i) => (
          <button key={i} className={'dbw-rtab' + (tab === `result${i}` ? ' active' : '')}
            onClick={() => setTab(`result${i}`)}>{`结果${i + 1}`}</button>
        ))}
        {result?.messages?.length ? (
          <button className={'dbw-rtab' + (tab === 'messages' ? ' active' : '')}
            onClick={() => setTab('messages')}>消息</button>
        ) : null}
        {planResult ? (
          <button className={'dbw-rtab' + (tab === 'plan' ? ' active' : '')}
            onClick={() => setTab('plan')}>执行计划</button>
        ) : null}
        <span style={{ flex: 1 }} />
        <button className="dbw-mini" title={maximized ? '还原结果区' : '最大化结果区'}
          onClick={() => onToggleMax?.()}>{maximized ? '❐' : '▣'}</button>
        <button className="dbw-mini" title="关闭结果区" onClick={() => onClear?.()}>✕</button>
      </div>
      <div className="dbw-results-body">
        {error ? <pre className="dbw-error-pre">{String(error)}</pre>
          : running ? null
          : tab === 'messages' ? (
            <div className="dbw-msg-list">
              {(result?.messages ?? []).map((m, i) => {
                const row = typeof m === 'string' ? { text: m } : (m ?? {})
                return (
                  <div className="dbw-msg-row" key={i}>
                    <span className="dbw-msg-time">{row.time ?? ''}</span>
                    <span className={'dbw-msg-text' + (row.isError ? ' err' : '')}>{row.text ?? ''}</span>
                  </div>
                )
              })}
            </div>
          )
          : tab === 'plan' && planResult ? <PlanView {...planResult} onOpenQuery={onOpenQuery} quoteFiles={quoteFiles} tabTitle={tabTitle} tabId={tabId} />
          : curSet ? (
            <div className="dbw-grid-pages">
              <Grid set={curSet} tabId={tabId} index={curIndex} filter={filter} gridApi={gridApi} onGridState={onGridState} />
            </div>
          )
          : <div className="dbw-hint">（尚无结果——执行查询后显示）</div>}
      </div>
    </div>
  )
}
