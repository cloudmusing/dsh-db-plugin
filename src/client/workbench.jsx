// 工作台主面板（对齐原 SqlPane 形态）：
//   页签条 30px + 命令栏 34px（★服务器▾ · 库▾ ——每页签独立连接/库）+ 左树 230 可折叠
//   + 编辑器:结果 = 2:3 + 常驻状态条。
// 页签连接模型：每页签持 {profileId, database, connected, databases[]}——页签不自动连接，
//   只有用户手动连接（选档案/连接对话框/重连/左树新建查询）才建立连接（密码随档案落盘）。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { api } from './api.js'
import { SqlEditor } from './editor.jsx'
import { ConnectionPanel } from './tree.jsx'
import { ResultsPane, resultsPaneEmpty, downloadCsv, downloadXlsx } from './results.jsx'
import { PromptDialog, ExportDialog, SqlFileDialog } from './dialog.jsx'
import { SqlSettingsDialog } from './settingsdialog.jsx'
import { useSettings, updateSettings, editorFontStack } from './settings.js'
import { ENGINES, ENGINE_ORDER, engineOf, normalizeProfile } from './engines.js'
import { buildModelFromPlanDocs } from './planir.js'
import { SHORTCUT_ACTIONS, eventToCombo } from './shortcuts.js'
import { buildExecMessages, errorMessageOf, lineAt } from './messages.js'
import { filterRows } from '../shared/gridfilter.js'
import { makeQuoteFile, quotePrefix } from './quote.js'
import { UID_RE, newUid, ensureUid, profileTarget, targetHashOf } from './profile-identity.js'
import {
  IconPlay, IconStop, IconPlan, IconPlanActual, IconResults, IconUndo, IconRedo, IconComment, IconUncomment,
  IconRefresh, IconPlug, IconSidebar, IconPlus, IconChevronDown,
  IconStarFull, IconStarEmpty, IconSsmsOpen, IconSsmsSave, IconSsmsParse,
} from './icons.jsx'

/** 错误边界：渲染异常不再炸掉整棵 React 树（变白），改为面板内可见的错误文案。 */
import { Component } from 'react'
export class DbwBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null } }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error, info) { console.error('[dsh-db-plugin]', error, info) }
  render() {
    if (this.state.error) {
      return <div style={{ padding: 12, color: '#FF8A7A', fontSize: 12, whiteSpace: 'pre-wrap' }}>
        ⚠ {this.props.label ?? '工作台'} 渲染异常：{String(this.state.error?.message ?? this.state.error)}
      </div>
    }
    return this.props.children
  }
}

let tabSeq = 2   // 原版页签名从「查询 2」起步的观感；首个页签同样命名
// resultVisible/resultMax：每页签独立的结果区显隐/最大化（对齐原 2026-10-28 裁定：
// 默认不显示，执行出结果自动重开；切页签各回各的状态）
// resultManual：结果区是用户手动点开的（命令栏按钮/快捷键）——没内容也保持展开；执行自动重开的不记，
// 内容没了（重开面板后结果不恢复、切库清空）即收回，不留「尚无结果」占位（实际显示见 resultsShown）
const newTab = () => ({ id: `t${tabSeq++}`, title: `查询 ${tabSeq - 1}`, filePath: null, dirty: false, text: '', profileId: null, database: null, connected: false, databases: [], resultVisible: false, resultMax: false, resultManual: false })

// 结果槽全默认形态：写口回写后若仍是它则不落键（见 setSlotPart）——槽表不随页签历史虚胖
const EMPTY_SLOT = { result: null, planResult: null, error: null, setIdx: 0, filter: '' }

// 档案 uid / 目标指纹口径见 profile-identity.js（与宿主 access.targetHashOf 同口径）。

const LS_KEY = 'dsh-db-plugin.tabs.v2'
const LS_PROFILES = 'dsh-db-plugin.profiles.v1'
const LS_TREE_HIDDEN = 'dsh-db-plugin.treeHidden.v1'
const LS_TREE_WIDTH = 'dsh-db-plugin.treeWidth.v1'       // 左栏拖宽（px）
const LS_RESULT_SHARE = 'dsh-db-plugin.resultShare.v1'   // 结果区高度占比
const readLSNumber = (key, min, max, def) => {
  try {
    const v = Number(localStorage.getItem(key))
    return Number.isFinite(v) && v >= min && v <= max ? v : def
  } catch { return def }
}
const saveLSNumber = (key, v) => {
  try { localStorage.setItem(key, String(v)) } catch { /* 忽略 */ }
}
const EXPORT_PREF_KEY = 'dsh-db-plugin.export.v1'   // 上次导出的文件夹/类型（对话框预填）
const loadExportPrefs = () => {
  try { return JSON.parse(localStorage.getItem(EXPORT_PREF_KEY)) ?? {} } catch { return {} }
}
const OPEN_PREF_KEY = 'dsh-db-plugin.openSql.v1'   // 上次打开脚本所在文件夹（保存对话框的兜底预填）
const loadOpenPrefs = () => {
  try { return JSON.parse(localStorage.getItem(OPEN_PREF_KEY)) ?? {} } catch { return {} }
}
const SAVE_PREF_KEY = 'dsh-db-plugin.saveSql.v1'   // 上次保存脚本的文件夹（对话框预填）
const loadSavePrefs = () => {
  try { return JSON.parse(localStorage.getItem(SAVE_PREF_KEY)) ?? {} } catch { return {} }
}

/** 原生「打开文件」：系统文件对话框直选 .sql，取消返回 null。
 *  桌面宿主 preload 暴露 __DSH_HOST_PATHS__.pathFor（webUtils.getPathForFile）取绝对路径，
 *  页签据此绑定真实文件；浏览器预览等无此能力时 path 为 null，只用 File.text() 读文本。 */
function pickFileNative(accept = '.sql,text/plain,application/sql') {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.style.display = 'none'
    let settled = false
    const finish = (v) => { if (settled) return; settled = true; input.remove(); resolve(v) }
    input.addEventListener('change', () => {
      const f = input.files?.[0]
      if (!f) return finish(null)
      let path = null
      try { path = window.__DSH_HOST_PATHS__?.pathFor?.(f) || null } catch { path = null }
      finish({ name: f.name, path, file: f })
    }, { once: true })
    input.addEventListener('cancel', () => finish(null), { once: true })
    document.body.appendChild(input)
    input.click()
  })
}
const CATALOG_TTL = 20_000   // 补全目录快照有效期：过期后由补全请求在后台重拉

// ── 页签连接状态广播（右侧栏 tab 与全屏主面板两个实例共享）──
const sharedConn = { value: {}, listeners: new Set() }   // tabId → {profileId, database, connected, databases, error}
function setTabConn(tabId, patch) {
  sharedConn.value = { ...sharedConn.value, [tabId]: { ...(sharedConn.value[tabId] ?? {}), ...patch } }
  for (const l of sharedConn.listeners) l()
}
function dropTabConn(tabId) {
  const next = { ...sharedConn.value }
  delete next[tabId]
  sharedConn.value = next
  for (const l of sharedConn.listeners) l()
}
function useConnMap() {
  const subscribe = useCallback((cb) => {
    sharedConn.listeners.add(cb)
    return () => { sharedConn.listeners.delete(cb) }
  }, [])
  return useSyncExternalStore(subscribe, () => sharedConn.value)
}

// ── 布局预设广播（右栏页签与全屏主面板两个实例共享；实际切换在 entry.applyLayout）──
// 值：'chat-workbench' | 'three-col' | 'workbench' | null（null=非预设的自定义布局）
const sharedLayout = { value: null, listeners: new Set() }
function setLayoutMode(v) {
  if (sharedLayout.value === v) return
  sharedLayout.value = v
  for (const l of sharedLayout.listeners) l()
}
function useLayoutMode() {
  const subscribe = useCallback((cb) => {
    sharedLayout.listeners.add(cb)
    return () => { sharedLayout.listeners.delete(cb) }
  }, [])
  return useSyncExternalStore(subscribe, () => sharedLayout.value)
}

const LAYOUT_OPTIONS = [
  { mode: 'chat-workbench', label: '会话 + 数据库工作台', glyph: 'split' },
  { mode: 'three-col', label: '会话列表 + 会话 + 数据库工作台', glyph: 'three' },
  { mode: 'workbench', label: '数据库工作台', glyph: 'single' },
]

/** 布局示意字形：split=两栏 · three=三栏 · single=单栏全宽 */
function LayoutGlyph({ kind }) {
  const st = { stroke: 'currentColor', strokeWidth: 1.1, fill: 'none' }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {kind === 'three' ? (
        <>
          <rect x="1.2" y="3" width="2.6" height="10" rx="0.8" {...st} />
          <rect x="5.2" y="3" width="5.4" height="10" rx="0.8" {...st} />
          <rect x="12.2" y="3" width="2.6" height="10" rx="0.8" {...st} />
        </>
      ) : kind === 'split' ? (
        <>
          <rect x="1.2" y="3" width="8" height="10" rx="0.8" {...st} />
          <rect x="10.4" y="3" width="4.4" height="10" rx="0.8" {...st} />
        </>
      ) : (
        <rect x="1.2" y="3" width="13.6" height="10" rx="0.8" {...st} />
      )}
    </svg>
  )
}

/** 悬浮菜单定位：贴按钮下方右对齐，越界回夹；下方放不下时翻到按钮上方 */
function menuPosBelow(btn, el) {
  const br = btn.getBoundingClientRect()
  const mr = el.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const left = Math.max(8, Math.min(br.right - mr.width, vw - mr.width - 8))
  let top = br.bottom + 4
  if (top + mr.height > vh - 8) top = Math.max(8, br.top - mr.height - 4)
  return { left: Math.round(left), top: Math.round(top) }
}

function loadTabs() {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (raw) {
      const doc = JSON.parse(raw)
      if (Array.isArray(doc.tabs) && doc.tabs.length) {
        tabSeq = doc.seq ?? doc.tabs.length + 1
        // 恢复页签不自动连接（只有用户手动连接才连）——connected 一律 false
        return { tabs: doc.tabs.map((t) => ({ ...t, connected: false, databases: t.databases ?? [] })), activeId: doc.activeId ?? doc.tabs[0].id }
      }
    }
  } catch { /* 损坏即重来 */ }
  const t = newTab()
  return { tabs: [t], activeId: t.id }
}

// ── 页签状态共享仓（逻辑单实例：右栏页签与全屏主面板两个挂载共享同一份页签状态）──
// 此前 tabs 是各实例独立 useState：AI 写回队列破坏性读取 + 双实例轮询竞争，
// 导致"谁先拉到编辑谁独享新建页签"，另一实例页签表永久缺失（下拉列表/页签条都看不到）。
// 现在与 sharedConn 同款：唯一仓 + useSyncExternalStore，两实例永远看到同一份页签表。
const sharedTabsStore = { value: null, listeners: new Set() }
function getSharedTabs() {
  if (!sharedTabsStore.value) sharedTabsStore.value = loadTabs()   // 唯一装载点：localStorage → {tabs, activeId}
  return sharedTabsStore.value
}
// 落盘防抖：页签正文全在内存态里，localStorage 只是快照。大文件页签下每次击键
// 同步 JSON.stringify+setItem（3MB 文本约 25ms×每键）会直接卡输入，改为停手 500ms
// 后一次写入；关闭/刷新时 pagehide 兜底刷一次。
let persistTimer = null
function persistTabsNow() {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
  try {
    const s = sharedTabsStore.value
    if (s) localStorage.setItem(LS_KEY, JSON.stringify({ tabs: s.tabs, activeId: s.activeId, seq: tabSeq }))
  } catch { /* 容量满等场景忽略——内存态仍然一致 */ }
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', persistTabsNow)
}
function setSharedTabs(update) {
  const next = typeof update === 'function' ? update(sharedTabsStore.value) : update
  if (!next || next === sharedTabsStore.value) return
  sharedTabsStore.value = next
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(persistTabsNow, 500)
  for (const l of sharedTabsStore.listeners) l()
}
function useSharedTabs() {
  const subscribe = useCallback((cb) => {
    sharedTabsStore.listeners.add(cb)
    return () => { sharedTabsStore.listeners.delete(cb) }
  }, [])
  return useSyncExternalStore(subscribe, getSharedTabs, getSharedTabs)
}

function loadProfiles() {
  try {
    const arr = JSON.parse(localStorage.getItem(LS_PROFILES) ?? '[]')
    // 归一：旧档案补 engine 缺省（'mssql'）与 uid（凭据/授权的稳定身份）
    if (Array.isArray(arr)) {
      let changed = false
      const next = arr.map((p) => {
        const n = normalizeProfile(p)
        if (!UID_RE.test(String(n?.uid ?? ''))) { changed = true; return { ...n, uid: newUid() } }
        return n
      })
      if (changed) saveProfiles(next)
      return next
    }
  } catch { /* 损坏即重来 */ }
  return []
}

// ── 两枚连接胶囊的固定总宽布局（移植 SqlPane.cs:5949-6020，Web 版放宽：
// 原版 147/56/28 在 Web 原生 select 下库名 4 字母都显示不全——总宽 200、
// 库装饰 44（select 自带下拉箭头）、库下限 96，保证常规库名完整显示）──
const CONN_PILLS_TOTAL = 180        // 两枚固定总宽（原版 147；Web 版放宽保库名）
const CONN_PILL_GAP = 4             // 两枚间空隙（各 2px 右外边距）
const CONN_ENDPOINT_MIN = 84        // 端点压缩下限
const CONN_DB_MIN = 84              // 库压缩下限
const CONN_ENDPOINT_CHROME = 44     // 端点装饰宽
const CONN_DB_CHROME = 40           // 库装饰宽（原生 select 箭头较宽）

let pillMeasureCtx = null
/** 胶囊文字自然宽（canvas measureText，与胶囊同字号；对应 MeasurePillTextWidth）。 */
function measurePillText(text) {
  if (!text) return 0
  if (!pillMeasureCtx) {
    const canvas = document.createElement('canvas')
    pillMeasureCtx = canvas.getContext('2d')
  }
  if (!pillMeasureCtx) return 0
  pillMeasureCtx.font = '12px system-ui, "Segoe UI", "Microsoft YaHei", sans-serif'
  return Math.ceil(pillMeasureCtx.measureText(text).width)
}

/** 固定总宽的两枚胶囊分配（纯函数，移植 SplitConnPillWidths）：有余量两枚均分富余；
 * 超宽按「自然宽-下限」比例压缩；都到下限仍超则按 floors 等比退化——总宽守住。 */
export function splitConnPillWidths(endpointDesired, dbDesired, available) {
  endpointDesired = Math.max(0, endpointDesired)
  dbDesired = Math.max(0, dbDesired)
  available = Math.max(0, available)
  const endpointFloor = Math.min(endpointDesired, CONN_ENDPOINT_MIN)
  const dbFloor = Math.min(dbDesired, CONN_DB_MIN)
  const sum = endpointDesired + dbDesired
  if (sum <= available) {
    // 富余全给库（库名优先保证完整显示），端点保持自然宽不浪费；总宽不变右侧不跳动
    return [endpointDesired, available - endpointDesired]
  }
  const over = sum - available
  const endpointSlack = endpointDesired - endpointFloor
  const dbSlack = dbDesired - dbFloor
  const slack = endpointSlack + dbSlack
  if (over >= slack) {
    const floors = endpointFloor + dbFloor
    if (floors <= 0) return [available / 2, available / 2]
    const k = available / floors
    return [endpointFloor * k, dbFloor * k]
  }
  const endpointTake = slack <= 0 ? 0 : over * endpointSlack / slack
  return [endpointDesired - endpointTake, dbDesired - (over - endpointTake)]
}
function saveProfiles(profiles) {
  localStorage.setItem(LS_PROFILES, JSON.stringify(profiles))
}

function ExecutionStatus({ stopping }) {
  const [elapsedMs, setElapsedMs] = useState(0)

  useEffect(() => {
    const started = performance.now()
    const timer = setInterval(() => setElapsedMs(performance.now() - started), 100)
    return () => clearInterval(timer)
  }, [])

  return <span className="dbw-st-running">{stopping ? '正在取消…' : '执行中…'} 已用时 {(elapsedMs / 1000).toFixed(1)} 秒</span>
}

export function WorkbenchPage({ quoteFiles, pickDirectory, openSelf, layoutMenu } = {}) {
  // 页签状态来自共享仓（逻辑单实例）；setTabs/setActiveId 保持原签名，全部调用点零改动
  const shared = useSharedTabs()
  const tabs = shared.tabs
  const activeId = shared.activeId
  const setTabs = useCallback((update) => setSharedTabs((s) => ({ ...s, tabs: typeof update === 'function' ? update(s.tabs) : update })), [])
  const setActiveId = useCallback((id) => setSharedTabs((s) => ({ ...s, activeId: id })), [])
  const connMap = useConnMap()
  const layoutMode = useLayoutMode()
  const [layoutOpen, setLayoutOpen] = useState(false)
  const [layoutHost, setLayoutHost] = useState(null)
  const [layoutPos, setLayoutPos] = useState({ left: -9999, top: -9999 })
  const focusBtnRef = useRef(null)
  const layoutMenuRef = useRef(null)
  const layoutCloseTimer = useRef(null)
  const tabScrollRef = useRef(null)
  const tabElsRef = useRef(new Map())
  const tabListBtnRef = useRef(null)
  const tabMenuRef = useRef(null)
  const tabCloseTimer = useRef(null)
  const [tabMenuOpen, setTabMenuOpen] = useState(false)
  const [tabMenuHost, setTabMenuHost] = useState(null)
  const [tabMenuPos, setTabMenuPos] = useState({ left: -9999, top: -9999 })
  const [tabStripOverflow, setTabStripOverflow] = useState(false)

  // 页签条溢出判定：只有放不下时才出现「全部页签」按钮（右栏拖窄/新开页签/关页签都会重算）
  useEffect(() => {
    const cont = tabScrollRef.current
    if (!cont) return
    const update = () => setTabStripOverflow(cont.scrollWidth > cont.clientWidth + 2)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(cont)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    const cont = tabScrollRef.current
    if (cont) setTabStripOverflow(cont.scrollWidth > cont.clientWidth + 2)
  }, [tabs, activeId])
  useEffect(() => { if (!tabStripOverflow) setTabMenuOpen(false) }, [tabStripOverflow])

  // 页签条隐藏了滚动条：滚轮纵向手势改为横向滚动，页签满了一屏时仍可逐个翻看
  useEffect(() => {
    const el = tabScrollRef.current
    if (!el) return
    const onWheel = (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      if (el.scrollWidth <= el.clientWidth + 1) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // 切换/新建页签后把目标页签滚进可视区（新页签可能在条外）；末个页签直接滚到底，
  // 它的「＋」跟在后面一起露出（滚动区外还有「全部页签」▾）
  const revealTab = (id) => {
    const cont = tabScrollRef.current
    const el = tabElsRef.current.get(id)
    if (!cont || !el) return
    if (el.nextElementSibling?.classList.contains('dbw-addtab')) { cont.scrollLeft = cont.scrollWidth; return }
    const cr = cont.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    if (r.left < cr.left) cont.scrollLeft -= cr.left - r.left + 6
    else if (r.right > cr.right) cont.scrollLeft += r.right - cr.right + 6
  }
  useEffect(() => { revealTab(activeId) }, [activeId, tabStripOverflow])

  // 悬停弹「全部页签」下拉（与布局按钮同一套手势），选中即切换并滚到该页签
  const clearTabClose = () => {
    if (tabCloseTimer.current) { clearTimeout(tabCloseTimer.current); tabCloseTimer.current = null }
  }
  useEffect(() => clearTabClose, [])
  const openTabMenu = () => {
    clearTabClose()
    setLayoutOpen(false)
    const btn = tabListBtnRef.current
    if (!btn) return
    setTabMenuHost(btn.closest('.dbw-root') ?? document.body)
    // 重新悬停时菜单已开着：保留现位置，只重置首次打开的占位坐标
    if (!tabMenuOpen) setTabMenuPos({ left: -9999, top: -9999 })
    setTabMenuOpen(true)
  }
  const scheduleTabClose = () => {
    clearTabClose()
    tabCloseTimer.current = setTimeout(() => setTabMenuOpen(false), 160)
  }
  const pickTab = (id) => {
    clearTabClose()
    setTabMenuOpen(false)
    setActiveId(id)
  }
  useLayoutEffect(() => {
    if (!tabMenuOpen) return
    const el = tabMenuRef.current
    const btn = tabListBtnRef.current
    if (!el || !btn) return
    setTabMenuPos(menuPosBelow(btn, el))
    const item = el.querySelector('.dbw-tabmenu-item[data-active="1"]')
    if (item) {
      const mr = el.getBoundingClientRect()
      const ir = item.getBoundingClientRect()
      if (ir.top < mr.top) el.scrollTop -= mr.top - ir.top + 4
      else if (ir.bottom > mr.bottom) el.scrollTop += ir.bottom - mr.bottom + 4
    }
  }, [tabMenuOpen])
  useEffect(() => {
    if (!tabMenuOpen) return
    const onDown = (e) => {
      if (tabMenuRef.current?.contains(e.target)) return
      if (tabListBtnRef.current?.contains(e.target)) return
      setTabMenuOpen(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setTabMenuOpen(false) }
    const onBlur = () => setTabMenuOpen(false)
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [tabMenuOpen])

  // 悬停弹布局下拉：鼠标离开按钮/菜单后留 160ms 宽限，便于跨过 4px 间隙
  const clearLayoutClose = () => {
    if (layoutCloseTimer.current) { clearTimeout(layoutCloseTimer.current); layoutCloseTimer.current = null }
  }
  const openLayoutMenu = () => {
    clearLayoutClose()
    clearTabClose()
    setTabMenuOpen(false)
    const btn = focusBtnRef.current
    if (!btn) return
    let cur = null
    try { cur = layoutMenu?.read?.() ?? null } catch { /* ignore */ }
    setLayoutMode(cur)
    setLayoutHost(btn.closest('.dbw-root') ?? document.body)
    setLayoutOpen(true)
  }
  const scheduleLayoutClose = () => {
    clearLayoutClose()
    layoutCloseTimer.current = setTimeout(() => setLayoutOpen(false), 160)
  }
  const syncLayoutFromDom = () => {
    try { setLayoutMode(layoutMenu?.read?.() ?? null) } catch { /* 宿主无 layout 服务则忽略 */ }
  }
  const pickLayout = (mode) => {
    clearLayoutClose()
    setLayoutOpen(false)
    setLayoutMode(mode)
    try { layoutMenu?.apply?.(mode) } catch { /* 宿主无 layout 服务则忽略 */ }
    // 宿主渲染异步且 entry.applyLayout 220ms 后还会复核补位：乐观值可能落空，
    // 以实际 DOM 落位为准复核回显（两拍：初落位 + 复核补位后）
    setTimeout(syncLayoutFromDom, 320)
    setTimeout(syncLayoutFromDom, 900)
  }
  useEffect(() => clearLayoutClose, [])
  // 菜单开着时持续对齐实际界面：用户用宿主自身控件（侧栏开关/右栏关闭/主面板切换）
  // 改了布局，或窄窗下判定随窗口尺寸变化，✓ 都要跟着实际显示走
  useEffect(() => {
    if (!layoutOpen) return
    const timer = setInterval(syncLayoutFromDom, 400)
    return () => clearInterval(timer)
  }, [layoutOpen, layoutMenu])
  // 打开时按按钮位置右对齐摆放，越界回夹（空间不足则翻到按钮上方）
  useLayoutEffect(() => {
    if (!layoutOpen) return
    const el = layoutMenuRef.current
    const btn = focusBtnRef.current
    if (!el || !btn) return
    setLayoutPos(menuPosBelow(btn, el))
  }, [layoutOpen])
  useEffect(() => {
    if (!layoutOpen) return
    const onDown = (e) => {
      if (layoutMenuRef.current?.contains(e.target)) return
      if (focusBtnRef.current?.contains(e.target)) return
      setLayoutOpen(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setLayoutOpen(false) }
    const onBlur = () => setLayoutOpen(false)
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [layoutOpen])
  // 悬停保存按钮弹「保存 / 另存为」菜单（与布局/页签下拉同一套手势；按钮点击仍是直接保存）
  const [saveMenuOpen, setSaveMenuOpen] = useState(false)
  const [saveMenuHost, setSaveMenuHost] = useState(null)
  const [saveMenuPos, setSaveMenuPos] = useState({ left: -9999, top: -9999 })
  const saveBtnRef = useRef(null)
  const saveMenuRef = useRef(null)
  const saveCloseTimer = useRef(null)
  const clearSaveClose = () => {
    if (saveCloseTimer.current) { clearTimeout(saveCloseTimer.current); saveCloseTimer.current = null }
  }
  useEffect(() => clearSaveClose, [])
  const openSaveMenu = () => {
    clearSaveClose()
    setLayoutOpen(false)
    setTabMenuOpen(false)
    const btn = saveBtnRef.current
    if (!btn) return
    setSaveMenuHost(btn.closest('.dbw-root') ?? document.body)
    if (!saveMenuOpen) setSaveMenuPos({ left: -9999, top: -9999 })
    setSaveMenuOpen(true)
  }
  const scheduleSaveClose = () => {
    clearSaveClose()
    saveCloseTimer.current = setTimeout(() => setSaveMenuOpen(false), 160)
  }
  const pickSave = () => {
    clearSaveClose()
    setSaveMenuOpen(false)
    doSave(activeId)
  }
  const pickSaveAs = () => {
    clearSaveClose()
    setSaveMenuOpen(false)
    doSaveAs(activeId)
  }
  useLayoutEffect(() => {
    if (!saveMenuOpen) return
    const el = saveMenuRef.current
    const btn = saveBtnRef.current
    if (!el || !btn) return
    setSaveMenuPos(menuPosBelow(btn, el))
  }, [saveMenuOpen])
  useEffect(() => {
    if (!saveMenuOpen) return
    const onDown = (e) => {
      if (saveMenuRef.current?.contains(e.target)) return
      if (saveBtnRef.current?.contains(e.target)) return
      setSaveMenuOpen(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setSaveMenuOpen(false) }
    const onBlur = () => setSaveMenuOpen(false)
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [saveMenuOpen])
  const [showConnect, setShowConnect] = useState(false)
  const [dialogProfile, setDialogProfile] = useState(null)
  const [pathAsk, setPathAsk] = useState(null)   // {title,label,initial,placeholder,okText,resolve}——桌面 webview 无 window.prompt
  const [exportAsk, setExportAsk] = useState(null)   // 统一导出对话框 {total,paged,hostExport,initialFolder,initialName,initialType,onBrowse,resolve}
  const [saveAsk, setSaveAsk] = useState(null)       // 保存 SQL 对话框（页签尚无文件路径时）
  const [profiles, setProfiles] = useState(useMemo(loadProfiles, []))
  const [secretUids, setSecretUids] = useState(() => new Set())   // 保险库中已有密码的档案 uid
  const [vaultReady, setVaultReady] = useState(true)              // 探测完成前按可用处理，避免闪现旧宿主提示
  const profilesRef = useRef(profiles)
  profilesRef.current = profiles
  // ── 结果内容按页签分槽（内存态）──
  // result/planResult/error/结果集页签/网格筛选都归各页签所有：切页签各回各的结果（SSMS 口径，
  // 与 resultVisible 系开关位「切页签各回各的状态」的裁定同源）。此前三者是工作台级单槽——
  // A 页签执行后唯一一份内容挂在工作台上，切到开关位还开着的 B 页签会把 A 的结果当 B 的显示
  // （结果区不跟着页签切换）。大结果本就落盘宿主侧（runId 分页拉回），内存只留分页窗口，
  // 多页签共存可承受；页签关闭随槽清空（closeTab），重开面板后槽为空、按既有规则收回。
  const [resSlots, setResSlots] = useState({})   // tabId → {result, planResult, error, setIdx, filter}
  const slot = resSlots[activeId] ?? EMPTY_SLOT
  const result = slot.result
  const planResult = slot.planResult
  const error = slot.error
  const curSetIdx = slot.setIdx
  const gridFilter = slot.filter
  // 页签作用域写口（沿用旧名，调用点零改动）：闭包绑定当次渲染的活动页签——doExecute/doPlan/doParse
  // 从发起那刻就持有同一页签的写口，执行中切页签后结果仍落回发起页签（runTabRef 同思路）；
  // 回显轮询/导出/保存等落在动作时刻的活动页签。
  const setSlotPart = (id, key, value) => setResSlots((prev) => {
    const cur = prev[id] ?? EMPTY_SLOT
    const v = typeof value === 'function' ? value(cur[key]) : value
    if (cur[key] === v) return prev   // 同值沿用旧对象（React 以引用判等）：ResultsPane 每次渲染都回传集序，不兜底会渲染循环
    const next = { ...cur, [key]: v }
    if (next.result == null && next.planResult == null && next.error == null && next.setIdx === 0 && next.filter === '') {
      const rest = { ...prev }
      delete rest[id]   // 全默认不落键
      return rest
    }
    return { ...prev, [id]: next }
  })
  const setResult = (v) => setSlotPart(activeId, 'result', v)
  const setPlanResult = (v) => setSlotPart(activeId, 'planResult', v)
  const setError = (v) => setSlotPart(activeId, 'error', v)
  const setCurSetIdx = (v) => setSlotPart(activeId, 'setIdx', v)
  const setGridFilter = (v) => setSlotPart(activeId, 'filter', v)
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)   // 已点停止、等待请求收尾（按钮禁用防重复）
  const stopRef = useRef(false)      // 本次执行是否点了停止——catch 里据此区分「已取消」与真错误
  const runTabRef = useRef(null)     // 本次执行所属页签（执行中切页签后停止仍取消原页签）
  const [selection, setSelection] = useState(null)
  const [quoteNotice, setQuoteNotice] = useState('')
  const quoteTimerRef = useRef(0)
  const gridApiRef = useRef(null)          // 网格列筛选/排序的命令口（状态条 clear-all/chips 用）
  const [gridStats, setGridStats] = useState(null)
  const [history, setHistory] = useState([])
  const [treeHidden, setTreeHidden] = useState(() => {
    try { return localStorage.getItem(LS_TREE_HIDDEN) !== '0' } catch { return true }   // 默认收起左栏（更多编辑空间）
  })
  const [pendingExec, setPendingExec] = useState([])
  // 设置（外部存储，跨面板实例共享）：回显=工具执行回显总闸（LegacySQL 口径：回显=总闸∧工具 echo 参数）
  const settings = useSettings()
  const [showSettings, setShowSettings] = useState(false)
  const echoResults = settings.echo
  const echoResultsRef = useRef(echoResults)
  echoResultsRef.current = echoResults
  // 已应用的回显项 id（回显项由服务端保留、可重复取回，需去重避免重复渲染/重置筛选）
  const lastEchoIdRef = useRef(null)
  const toggleEchoResults = () => updateSettings({ echo: !settings.echo })
  useEffect(() => () => clearTimeout(quoteTimerRef.current), [])
  // 左栏显隐持久化（默认收起；用户展开后跨页签/重开保持）
  useEffect(() => {
    try { localStorage.setItem(LS_TREE_HIDDEN, treeHidden ? '1' : '0') } catch { /* 忽略 */ }
  }, [treeHidden])
  // 内部栏位占比持久化（跨页签/重开 DSH 均保留）：结果区高度占比 + 左栏宽度
  const [resultShare, setResultShare] = useState(() => readLSNumber(LS_RESULT_SHARE, 0.15, 0.85, 0.6))   // 默认 2:3
  const hDragRef = useRef(null)
  const startHDrag = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    const col = e.currentTarget.parentElement   // dbw-rightcol
    hDragRef.current = { top: col.getBoundingClientRect().top, height: col.getBoundingClientRect().height, share: resultShare }
    // 拖拽期间禁用选区：光标略过编辑器文字时不再选中内容
    document.documentElement.classList.add('dbw-resizing-rows')
    const move = (ev) => {
      const d = hDragRef.current
      if (!d || ev.buttons === 0) return
      const share = Math.min(0.85, Math.max(0.15, (d.height - (ev.clientY - d.top)) / d.height))
      d.share = share
      setResultShare(share)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', up)
      document.documentElement.classList.remove('dbw-resizing-rows')
      if (hDragRef.current) saveLSNumber(LS_RESULT_SHARE, hDragRef.current.share)
      hDragRef.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', up)
  }
  const editorApiRef = useRef(null)
  const lastTreeWidth = useRef(readLSNumber(LS_TREE_WIDTH, 160, 480, 230))
  // 右栏页签和全屏主面板可能同时挂载：宽度只贴回本实例的 .dbw-left
  const rootRef = useRef(null)
  const localLeft = () => rootRef.current?.querySelector('.dbw-left') ?? null
  // 重开面板时把记住的左栏宽度贴回 DOM（宽度是命令式写在 .dbw-left 上的，不走 React 状态）
  useEffect(() => {
    if (treeHidden) return
    const el = localLeft()
    if (el) el.style.width = `${lastTreeWidth.current}px`
  }, [])

  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0]
  // 执行归发起页签：执行中切页签，别的页签不亮执行态、也不借「执行中」抢开结果区
  const runningHere = running && runTabRef.current === activeId
  // 结果区实际显示 = 页签开关位 ∧（本页签有内容 ∨ 手动点开）。开关位随页签落盘、结果只是内存态：重开面板后
  // 开关位还在而结果已空，切库也会清空结果——这两种情形结果区只剩「（尚无结果——执行查询后显示）」占位，
  // 没必要占着编辑器空间，收回（手动点开的不收；之后再执行照旧自动重开）。
  // 内容按页签分槽后判空看的是本页签的槽：别页签执行出的内容不会再替本页签撑开结果区。
  const resultsShown = !!activeTab?.resultVisible
    && (!!activeTab?.resultManual || !resultsPaneEmpty(result, planResult, error, runningHere))
  const curSet = result?.sets?.[curSetIdx] ?? null
  const curRows = curSet?.rows.length ?? 0
  const curTotalRows = curSet?.totalRows ?? curRows
  // 大结果已落盘：网格按需分页拉取（totalRows 为精确全量计数）；plan 路径无 runId 的截断集仍提示截断
  const curPaged = !!curSet?.runId && curTotalRows > curRows
  const curTruncated = !!curSet?.truncated && !curPaged
  // 行数/chips 只在状态属于当前结果集时采信（runId+集序对账；切页签/新执行后旧状态不串台）
  const curGridKey = curSet ? `${curSet.runId ?? 'x'}:${curSetIdx}` : null
  const gridStatsCur = gridStats && gridStats.key === curGridKey ? gridStats : null
  const shownTotal = gridStatsCur?.fullTotal ?? curTotalRows
  const conn = connMap[activeId] ?? null

  useEffect(() => { api.history().then((r) => setHistory(r.items ?? [])).catch(() => {}) }, [])

  // ── 凭据保险库探测 + 一次性迁移 ──
  // 旧档案的明文密码只在本机浏览器；宿主确认加密保存成功（saved）后才从档案删除，
  // 任何失败都保留原样可重试。旧宿主无 /secrets 路由 → legacy：不清密码、不显示保险库 UI。
  const migrateRanRef = useRef(false)
  useEffect(() => {
    if (migrateRanRef.current) return
    migrateRanRef.current = true
    let alive = true
    ;(async () => {
      let list
      try { list = await api.secrets() } catch {
        if (alive) setVaultReady(false)
        return
      }
      if (!alive || !Array.isArray(list?.uids)) { if (alive) setVaultReady(false); return }
      setVaultReady(true)
      setSecretUids(new Set(list.uids))
      if (list.error) return   // 保险库损坏：不动档案，连接时宿主会给出明确错误
      const pending = profilesRef.current.filter((p) => p?.uid && typeof p.password === 'string')
      if (!pending.length) return
      try {
        const r = await api.secretsMigrate(pending.map((p) => ({ uid: p.uid, password: p.password, target: profileTarget(p) })))
        const saved = new Set(r.saved ?? [])
        if (!alive || !saved.size) return
        setSecretUids((prev) => new Set([...prev, ...saved]))
        const next = profilesRef.current.map((p) => (saved.has(p.uid) ? { ...p, password: undefined } : p))
        setProfiles(next)
        saveProfiles(next)
      } catch { /* 迁移失败：保留明文，下次启动重试 */ }
    })()
    return () => { alive = false }
  }, [])

  // 页签持久化：已随共享仓写入（setSharedTabs 内统一落 localStorage，双实例天然一致）

  const patchTab = useCallback((id, patch) => {
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)))
  }, [])

  const onText = useCallback((text) => { patchTab(activeId, { text, dirty: true }) }, [activeId, patchTab])

  // ── 编辑器内容同步到宿主（db_get_state / db_editor_read / db_execute 用）──
  // 宿主的 editorStates 只能由浏览器侧推送（/api/db/editor-sync）；无此推送工具端永远"无记录"。
  // 随行携带完整页签表+活动页签（LegacySQL SqlTabRegistry 口径）——工具端据此做页签发现：
  // AI 不传 tab 即打活动页签，db_get_state 永远能列出全部页签，无需翻 .debug.log 猜 tabId。
  // 打字/选区变化防抖 400ms（大文件全文 POST 每键一次会卡）；切页签立即推，并把
  // 防抖窗口内离开的页签补推一次（工具端不因切页签拿到旧文本）。
  const lastSyncRef = useRef({ tabId: null })
  // 宿主"敲门"时（db_get_state fresh=true → /api/db/state-request 返回 since>0）
  // 立即补推一次当前活动页签——不等 400ms 防抖，面板空闲时工具也能拿到"此刻"状态。
  const syncNowRef = useRef(null)
  useEffect(() => {
    const tab = tabs.find((t) => t.id === activeId)
    if (!tab) return
    const meta = {
      activeTabId: activeId,
      tabs: tabs.map((t) => ({ tabId: t.id, title: t.title ?? t.id, chars: (t.text ?? '').length })),
    }
    const push = (t, sel) => api.editorSync(t.id, t.text ?? '', sel, meta).catch(() => {})
    syncNowRef.current = () => push(tab, selection)
    const last = lastSyncRef.current
    if (last.tabId !== activeId) {
      const prevTab = last.tabId ? tabs.find((t) => t.id === last.tabId) : null
      if (prevTab) push(prevTab, null)
      last.tabId = activeId
      push(tab, selection)
      return
    }
    const timer = setTimeout(() => push(tab, selection), 400)
    return () => clearTimeout(timer)
  }, [activeId, tabs, selection])

  // ── 敲门轮询：宿主置 since 标志后，见到即补推（见上方 syncNowRef）。
  // 1.2s 轮询 + 宿主侧 2.5s 等待 ⇒ fresh 请求最坏 ~3.7s 内落地，通常 <1.5s。──
  useEffect(() => {
    let alive = true
    const tick = async () => {
      try {
        const r = await api.stateRequest()
        if (alive && Number(r?.since ?? 0) > 0) syncNowRef.current?.()
      } catch { /* 宿主不可达时静默 */ }
    }
    const id = setInterval(tick, 1200)
    return () => { alive = false; clearInterval(id) }
  }, [])

  // ── 页签连接（独立连接/库；全部由用户手动触发——页签激活/启动不自动连接）──
  // 登录类失败（18456）附可行动提示：密码错/密码过期(MUST_CHANGE)/账号被策略锁定三种态
  // 客户端报文难以精确区分，且反复重试本身会触发/加深锁定——必须明确劝阻（2026-11-16 事故）。
  const loginFailHint = (e) => {
    const msg = String(e?.message ?? e)
    if (!/ELOGIN|登录失败|login failed/i.test(msg)) return msg
    return msg + '。可能原因：密码错误、密码已过期（MUST_CHANGE）或账号因连续失败被服务器策略锁定——请勿反复重试；'
      + '锁定后需 DBA 解锁：ALTER LOGIN ... WITH PASSWORD=N\'新密码\' UNLOCK'
  }
  const doConnectTab = useCallback(async (tabId, profileId, database, fresh = null) => {
    // fresh：刚在对话框里存下的档案（profiles state 尚未回流，查表会落空）
    const profile = fresh ?? profiles.find((p) => String(p.id) === String(profileId))
    if (!profile) return { ok: false, error: '连接档案不存在。' }
    setTabConn(tabId, { connected: false, connecting: true, error: null })
    // Oracle 的 database 槽位是服务名：树/选择器传下来的“库”是架构（owner），只能换 schema
    const ownerMode = !!ENGINES[engineOf(profile)].dbIsOwner
    const args = ownerMode
      ? { ...profile, schema: database || profile.schema || undefined }
      : { ...profile, database: database ?? profile.database ?? undefined }
    try {
      const r = await api.connect(tabId, args)
      let databases = []
      try { databases = (await api.databases(tabId)).databases ?? [] } catch { /* 不阻塞 */ }
      const dbSlot = ownerMode ? (database || profile.schema || r.currentDb || null) : (database ?? r.currentDb ?? null)
      const info = { ok: true, serverName: r.serverName ?? profile.server, login: r.login ?? null, database: dbSlot }
      setTabConn(tabId, { profileId: String(profileId), database: info.database, connected: true, connecting: false, databases, serverName: r.serverName, login: r.login })
      // 宿主已把本次输入的密码加密保存 → 档案里不再保留明文
      if (r.secretSaved === true) {
        const uid = (fresh ?? profile)?.uid
        if (uid) {
          setSecretUids((prev) => (prev.has(uid) ? prev : new Set([...prev, uid])))
          setProfiles((prev) => {
            if (!prev.some((p) => p.uid === uid && p.password !== undefined)) return prev
            const next = prev.map((p) => (p.uid === uid ? { ...p, password: undefined } : p))
            saveProfiles(next)
            return next
          })
        }
      }
      return info
    } catch (e) {
      const msg = loginFailHint(e)
      setTabConn(tabId, { connected: false, connecting: false, error: msg })
      return { ok: false, error: msg }
    }
  }, [profiles])

  const doSwitchTabConn = async (profileId) => {
    if (!profileId) return
    patchTab(activeId, { profileId: String(profileId) })
    await doConnectTab(activeId, profileId, null)
    setTabs((prev) => prev.map((t) => (t.id === activeId ? { ...t, database: null } : t)))
  }
  const doSwitchTabDb = async (database) => {
    const c = connMap[activeId]
    if (!c?.profileId) return
    const profile = profiles.find((p) => String(p.id) === String(c.profileId))
    const eng = ENGINES[engineOf(profile)]
    // PG 跨库策略（方案 §3）：单连接只见本库，切库=静默弃会话与对象语境——拦截并提示
    if (eng.crossDb === 'blocked' && database && database !== (c.database ?? profile.database)) {
      setTabConn(activeId, { connecting: false, error: 'PostgreSQL 跨库不可查（单连接只见本库）——请新建连接档案直达目标库。' })
      return
    }
    setTabConn(activeId, { connecting: true })
    try {
      // Oracle 下拉里列的是架构（owner）：换 schema，服务名不变
      await api.connect(activeId, eng.dbIsOwner
        ? { ...profile, schema: database || undefined }
        : { ...profile, database: database ?? profile.database ?? undefined })
      setTabConn(activeId, { database, connected: true, connecting: false })
      patchTab(activeId, { database })
      setResult(null); setPlanResult(null)
    } catch (e) {
      setTabConn(activeId, { connecting: false, error: loginFailHint(e) })
    }
  }
  const doDisconnectTab = async () => {
    await api.disconnect(activeId).catch(() => {})
    dropTabConn(activeId)
    patchTab(activeId, { connected: false })
    // 断开保留结果视图（SSMS 口径）：网格已加载行与分页/导出继续可用（宿主侧结果未清理）
  }

  const tabConn = connMap[activeId] ?? null

  const patchProfiles = (updater) => {
    setProfiles((prev) => {
      const next = updater(prev)
      saveProfiles(next)
      return next
    })
  }
  const doSaveProfile = async (profile) => {
    let next = { ...profile, uid: ensureUid(profile) }
    if (vaultReady && typeof next.password === 'string') {
      try {
        await api.secretSave(next.uid, next.password, profileTarget(next))
        setSecretUids((prev) => new Set([...prev, next.uid]))
        next = { ...next, password: undefined }
      } catch (e) {
        setError(`密码加密保存失败（仍留在本机档案中）：${e.message}`)
      }
    }
    patchProfiles((prev) => (next.id
      ? prev.map((p) => (String(p.id) === String(next.id) ? { ...p, ...next } : p))
      : [...prev, { ...next, id: prev.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1 }]))
  }
  const doDeleteProfile = (id) => {
    const target = profiles.find((p) => String(p.id) === String(id))
    patchProfiles((prev) => prev.filter((p) => String(p.id) !== String(id)))
    if (target?.uid) {
      api.secretDelete(target.uid).catch(() => {})
      setSecretUids((prev) => { const n = new Set(prev); n.delete(target.uid); return n })
    }
    api.disconnect(`browse:${id}`).catch(() => {})
  }
  const doDeleteSecret = async (uid) => {
    try {
      await api.secretDelete(uid)
      setSecretUids((prev) => { const n = new Set(prev); n.delete(uid); return n })
      return true
    } catch (e) {
      setError(`清除已保存密码失败：${e.message}`)
      return false
    }
  }

  const sqlToRun = () => {
    const text = activeTab?.text ?? ''
    return selection?.text || text
  }

  const doExecute = async () => {
    if (!tabConn?.connected || running) return
    const sql = sqlToRun()
    if (!sql.trim()) return
    setRunning(true); setStopping(false)
    stopRef.current = false; runTabRef.current = activeId
    setError(null); setResult(null); setPlanResult(null)
    const started = Date.now()
    const lineStart = selection?.text ? lineAt(activeTab?.text, selection.from) : 1
    try {
      const r = await api.query(activeId, sql, 300_000)
      const elapsed = Date.now() - started
      setResult({
        ...r,
        messages: buildExecMessages({
          startedAt: started, endedAt: started + elapsed, lineStart,
          messages: r.messages ?? [], elapsedMs: r.durationMs ?? elapsed,
        }),
      })
      setGridFilter('')   // 新执行清空筛选
      setGridStats(null)
      setCurSetIdx(0)
      patchTab(activeId, { resultVisible: true, resultMax: false })   // F5 出结果自动重开（原裁定）
      // DDL 后对象集可能变化（新建函数/表要立即可补全）——强制重拉目录
      if (/\b(CREATE|ALTER|DROP)\b/i.test(sql) || /\bsp_rename\b/i.test(sql)) {
        columnsCache.current.clear()   // ALTER/DROP TABLE 的列变化——列缓存不清会误报"未知列"（vscode-mssql #19632 同款）
        catalogCtlRef.current?.load({ force: true })
      }
      api.pushHistory(true, sql, Date.now() - started).then(() => api.history().then((h) => setHistory(h.items ?? [])).catch(() => {})).catch(() => {})
      // 快照回传宿主（AI 工具分页读）：只发前 500 行，totalRows 保留全量计数——宿主会再裁到 200
      api.resultSync(activeId, (r.sets ?? []).map((s) => ({
        columns: s.columns, rows: (s.rows ?? []).slice(0, 500), totalRows: s.totalRows ?? (s.rows ?? []).length,
      })), r.messages ?? [], r.durationMs).catch(() => {})
    } catch (e) {
      const elapsed = Date.now() - started
      const cancelled = stopRef.current
      setResult({
        sets: [], durationMs: elapsed,
        messages: buildExecMessages({
          startedAt: started, endedAt: started + elapsed, lineStart,
          messages: cancelled ? ['已取消执行。'] : [], error: cancelled ? null : e, elapsedMs: elapsed,
        }),
      })
      patchTab(activeId, { resultVisible: true, resultMax: false })   // 错误必须可见（结果区隐藏时也强制重开）
      if (!cancelled) {
        api.pushHistory(false, sql, Date.now() - started).then(() => api.history().then((h) => setHistory(h.items ?? [])).catch(() => {})).catch(() => {})
      }
    } finally {
      stopRef.current = false; runTabRef.current = null
      setStopping(false); setRunning(false)
    }
  }

  const doPlan = async (mode) => {
    if (!tabConn?.connected || running) return
    const sql = sqlToRun()
    if (!sql.trim()) return
    setRunning(true); setStopping(false)
    stopRef.current = false; runTabRef.current = activeId
    setError(null); setResult(null); setPlanResult(null)
    try {
      const r = await api.plan(activeId, sql, mode, 300_000)
      // 实际计划会附带结果集（STATISTICS XML 同批返回），与计划页签并存
      if (r.sets?.length || r.messages?.length) setResult({ sets: r.sets ?? [], messages: r.messages ?? [], durationMs: r.durationMs })
      // MySQL/PG 族 planKind=docs：EXPLAIN JSON/文本 → planir 模型（图形/树双档）；
      // SQLite/ClickHouse/Trino/Oracle planKind=text：宿主已给缩进文本树，直接落树档。
      if (r.planKind === 'docs') {
        if (!r.planDocs?.length) {
          throw new Error('宿主未返回计划文档（planDocs）——插件宿主与浏览器端版本不一致：请重装插件（install_bundle）并刷新 DSH 页面后重试。')
        }
        let planModel = null
        try {
          planModel = buildModelFromPlanDocs(r.planDocs, r.planStmts ?? [], engineOf({ engine: r.engine }), r.mode === 'actual')
        } catch (e) {
          throw new Error(`计划解析失败（${r.engine}）：${e?.message ?? e}——请把该语句发维护者，planir 适配将补上此形态。`)
        }
        setPlanResult({ ...r, sql, planModel, planTreeText: planModel?.treeTextAll })
      } else if (r.planKind === 'text') {
        setPlanResult({ ...r, sql, planText: r.text ?? (r.planDocs ?? []).join('\n\n') })
      } else {
        setPlanResult({ ...r, sql })
      }
      patchTab(activeId, { resultVisible: true, resultMax: false })
    } catch (e) {
      if (stopRef.current) {
        setResult({ sets: [], durationMs: 0, messages: [{ time: new Date().toLocaleTimeString(), text: '已取消执行计划。' }] })
      } else {
        setError(e.message)
      }
      patchTab(activeId, { resultVisible: true, resultMax: false })
    } finally {
      stopRef.current = false; runTabRef.current = null
      setStopping(false); setRunning(false)
    }
  }

  /** 分析（SSMS Parse 按钮口径，深度随设置）：默认 SET PARSEONLY 只查语法；
   *  开「分析含编译」后 SET NOEXEC 编译不执行——可查出表名/列名错误。
   *  结果只落消息页（成功「命令已成功完成。」/ 失败 Msg 错误），并保留当前网格
   *  结果——SSMS 分析不动已出的结果页签；也不入执行历史/宿主结果快照（不是执行）。 */
  const doParse = async () => {
    if (!tabConn?.connected || running) return
    const sql = sqlToRun()
    if (!sql.trim()) return
    const compile = !!settings.parseCompile
    setRunning(true); setStopping(false)
    stopRef.current = false; runTabRef.current = activeId
    setError(null)
    const lineStart = selection?.text ? lineAt(activeTab?.text, selection.from) : 1
    try {
      await api.parse(activeId, sql, 30_000, compile ? 'compile' : 'syntax')
      setResult((prev) => ({
        sets: prev?.sets ?? [],
        durationMs: prev?.durationMs ?? 0,
        view: 'messages',
        messages: [{ time: new Date().toLocaleTimeString(), text: compile ? '分析（语法+编译）完成，未执行。' : '命令已成功完成。' }],
      }))
    } catch (e) {
      const cancelled = stopRef.current
      setResult((prev) => ({
        sets: prev?.sets ?? [],
        durationMs: prev?.durationMs ?? 0,
        view: 'messages',
        messages: cancelled
          ? [{ time: new Date().toLocaleTimeString(), text: '已取消分析。' }]
          : [errorMessageOf(e, lineStart)],
      }))
    } finally {
      stopRef.current = false; runTabRef.current = null
      setStopping(false); setRunning(false)
    }
    patchTab(activeId, { resultVisible: true, resultMax: false })   // 消息必须可见（结果区隐藏时也强制重开）
  }

  /** 停止执行：取消宿主当前请求（建连窗口内点击由宿主记下意图，请求落地即自取消）。 */
  const doStop = async () => {
    if (!running || stopping) return
    setStopping(true)
    stopRef.current = true
    try {
      await api.cancelQuery(runTabRef.current ?? activeId)
    } catch (e) {
      stopRef.current = false
      setStopping(false)
      setError(`停止失败：${e.message === 'HTTP 404' ? '宿主未加载停止接口（请重启 DeepSeek Harness）' : e.message}`)
    }
  }

  /** 宿主机路径输入（应用内对话框——桌面 webview 拒绝 window.prompt）。取消返回 null。 */
  const askPath = (opts) => new Promise((resolve) => setPathAsk({ ...opts, resolve }))
  const askExport = (opts) => new Promise((resolve) => setExportAsk({ ...opts, resolve }))
  const askSave = (opts) => new Promise((resolve) => setSaveAsk({ ...opts, resolve }))

  /** 统一导出：文件夹 + 文件名 + 类型（CSV/XLSX）。有宿主运行→宿主写文件；无→浏览器下载。
   *  网格有生效筛选时只导出筛后行：内联集客户端过滤，宿主集把筛选口径交给宿主流式筛行。 */
  const doExport = async () => {
    const s = result?.sets?.[curSetIdx]
    if (!s) return
    const expFilter = gridApiRef.current?.getExportFilter?.() ?? null
    const filtered = !!expFilter
    const total = filtered
      ? (gridStatsCur?.visible ?? s.rows.length)
      : (s.totalRows ?? s.rows.length)
    const choice = await askExport({
      total,
      filtered,
      paged: !filtered && !!s.runId && total > s.rows.length,
      hostExport: !!s.runId,
      initialFolder: loadExportPrefs().folder || 'D:\\queries',
      initialName: `结果${curSetIdx + 1}`,
      initialType: loadExportPrefs().type === 'xlsx' ? 'xlsx' : 'csv',
      onBrowse: pickDirectory,
    })
    if (!choice) return
    try { localStorage.setItem(EXPORT_PREF_KEY, JSON.stringify({ folder: choice.folder, type: choice.type })) } catch { /* 忽略 */ }
    if (!s.runId) {
      const outSet = filtered ? { ...s, rows: filterRows(s.rows, expFilter) } : s
      if (choice.type === 'xlsx') downloadXlsx(outSet, choice.name)
      else downloadCsv(outSet, choice.name)
      return
    }
    const xlsx = choice.type === 'xlsx'
    const path = `${choice.folder.replace(/[\\/]+$/, '')}\\${choice.name}${xlsx ? '.xlsx' : '.csv'}`
    try {
      const r = xlsx
        ? await api.resultXlsx(activeId, s.runId, curSetIdx, path, expFilter)
        : await api.resultCsv(activeId, s.runId, curSetIdx, path, expFilter)
      const tag = (r.filtered ? '（筛选后）' : '')
        + (r.truncated ? (xlsx ? '（超出 Excel 行数上限，已截断）' : '（落盘预算截断）') : '')
      showQuoteNotice(`已导出 ${r.rows} / ${r.totalRows} 行 → ${r.path}${tag}`)
    } catch (e) {
      setError(`${xlsx ? 'XLSX' : 'CSV'} 导出失败：${e.message}`)
    }
  }

  // 保存对话框预填：已有文件路径 → 沿用其文件夹/文件名；否则上次保存/打开/导出的文件夹
  const askSaveTarget = (tab) => {
    const cur = tab.filePath || ''
    const folder = cur ? cur.replace(/[\\/][^\\/]*$/, '') : ''
    return askSave({
      initialFolder: folder || loadSavePrefs().folder || loadOpenPrefs().folder || loadExportPrefs().folder || 'D:\\queries',
      initialName: cur ? cur.split(/[\\/]/).pop() : 'new-query.sql',
      onBrowse: pickDirectory,
      onList: (dir) => api.listFiles(dir),
    })
  }

  // 写盘后再解脏：对话框开着期间继续敲的文本也按最新落盘
  const writeTabFile = async (tabId, path, folder) => {
    const tab = tabs.find((t) => t.id === tabId)
    if (!tab) return
    try {
      await api.saveFile(path, tab.text ?? '')
      patchTab(tabId, { filePath: path, dirty: false, title: path.split(/[\\/]/).pop() })
      if (folder) {
        try { localStorage.setItem(SAVE_PREF_KEY, JSON.stringify({ folder })) } catch { /* 忽略 */ }
      }
    } catch (e) {
      setError(`保存失败：${e.message}`)
    }
  }

  const doSave = async (tabId = activeId) => {
    const tab = tabs.find((t) => t.id === tabId)
    if (!tab) return
    if (tab.filePath) { await writeTabFile(tabId, tab.filePath, null); return }
    const choice = await askSaveTarget(tab)
    if (!choice) return
    await writeTabFile(tabId, choice.path, choice.folder)
  }

  const doSaveAs = async (tabId = activeId) => {
    const tab = tabs.find((t) => t.id === tabId)
    if (!tab) return
    const choice = await askSaveTarget(tab)
    if (!choice) return
    await writeTabFile(tabId, choice.path, choice.folder)
  }

  const doOpen = async () => {
    const picked = await pickFileNative()
    if (!picked) return
    const { name, path, file } = picked
    try {
      showQuoteNotice(`正在打开 ${name}…`)
      let text = null
      if (path) {
        // 宿主读文件（utf8，与保存同口径）；读不到就退回渲染层读同一份 File
        try { text = (await api.openFile(path)).text } catch { text = null }
      }
      if (text == null) text = await file.text()
      const t = { ...newTab(), title: name, filePath: path, dirty: false, text }
      setTabs((prev) => [...prev, t])
      setActiveId(t.id)
      showQuoteNotice(`已打开 ${name}（${Math.max(1, Math.round(text.length / 1024))} KB）`)
      const folder = path ? path.replace(/[\\/][^\\/]*$/, '') : ''
      if (folder) {
        try { localStorage.setItem(OPEN_PREF_KEY, JSON.stringify({ folder })) } catch { /* 忽略 */ }
      }
    } catch (e) {
      setError(`打开失败：${e.message}`)
    }
  }

  const openQueryInTab = (text) => {
    const t = { ...newTab(), text: text ?? '' }
    setTabs((prev) => [...prev, t])
    setActiveId(t.id)
  }

  // 左树右键「新建查询 / 编写为…」：用户显式选了服务器/库，新页签绑定档案并直接连接
  const openQueryFor = (profile, database, text) => {
    const t = {
      ...newTab(),
      profileId: profile?.id != null ? String(profile.id) : null,
      database: database || null,
      text: text ?? '',
    }
    setTabs((prev) => [...prev, t])
    setActiveId(t.id)
    if (t.profileId) doConnectTab(t.id, t.profileId, t.database)
  }

  const closeTab = (id) => {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id)
      const next = prev.filter((t) => t.id !== id)
      if (!next.length) { const t = newTab(); setActiveId(t.id); return [t] }
      if (id === activeId) setActiveId(next[Math.max(0, idx - 1)].id)
      return next
    })
    // 关闭页签：断开连接并清理宿主侧结果（落盘/注册表/快照）——closing 标记区别于单纯断开
    api.disconnect(id, { closing: true }).catch(() => {})
    dropTabConn(id)
    setResSlots((prev) => { const rest = { ...prev }; delete rest[id]; return rest })   // 结果内容随页签清空
  }

  // 补全目录：跟随活动页签的连接/库（切页签、切档案、切库都刷新）。
  // 快照不能只在连接时拉一次——面板开着期间新建的函数/表会一直补不出来；
  // 过期由补全请求经 ensureFresh 后台重拉，DDL 执行后强制刷新。
  const [catalogObjects, setCatalogObjects] = useState([])
  const columnsCache = useRef(new Map())
  const columnsInflight = useRef(new Map())   // `${schema}.${name}` → 在途 Promise（单飞）
  const paramsCache = useRef(new Map())    // `${schema}.${name}` → 参数清单（空清单=零参成功态）
  const fkCache = useRef(new Map())        // db → 全库外键行
  const fkInflight = useRef(new Map())     // db → 在途 Promise（单飞）
  const rowEstCache = useRef(new Map())    // `${schema}.${table}` → 行数估算
  const catalogFreshAt = useRef(0)      // 最近一次成功拉取时刻（0=本页签尚未拉取）
  const catalogCtlRef = useRef(null)    // { load({force}), freshAt }——按当前页签重建
  useEffect(() => {
    if (!tabConn?.connected) {
      setCatalogObjects([]); columnsCache.current.clear(); columnsInflight.current.clear(); paramsCache.current.clear(); fkCache.current.clear(); fkInflight.current.clear(); rowEstCache.current.clear()
      catalogFreshAt.current = 0; catalogCtlRef.current = null
      return
    }
    let alive = true
    let busy = null
    const triedColumns = new Set()
    setCatalogObjects([])   // 先清旧库目录，避免补全串库
    columnsCache.current.clear(); columnsInflight.current.clear(); paramsCache.current.clear(); fkCache.current.clear(); fkInflight.current.clear(); rowEstCache.current.clear()
    catalogFreshAt.current = 0

    const prefetchColumns = (objects) => {
      // 后台预取表的列（列补全即点即出；小并发防压库；失败/已试过不重试）。
      // 熔断（2026-11-16 事故）：连接已失效（切档案失败/改密码/断网）时，每次失败重试都是
      // 一次全新登录握手——曾 18 秒重放 4855 次失败登录把账号锁死。规则：effect 已卸载
      // （alive=false）停泵；登录类错误首次即停；连续 3 次失败清空剩余队列。
      const queue = objects.filter((o) => (o.kind === 'table' || o.kind === 'view')
        && !triedColumns.has(`${o.schema_name}.${o.name}`.toLowerCase()))
      for (const o of queue) triedColumns.add(`${o.schema_name}.${o.name}`.toLowerCase())
      let inflight = 0
      let failStreak = 0
      const isLoginErr = (e) => /ELOGIN|登录失败|login failed/i.test(String(e?.message ?? e))
      const pump = () => {
        if (!alive) { queue.length = 0; return }
        while (inflight < 4 && queue.length) {
          const o = queue.shift()
          inflight++
          api.columns(activeId, o.schema_name, o.name)
            .then((c) => { failStreak = 0; columnsCache.current.set(`${o.schema_name}.${o.name}`.toLowerCase(), c.columns) })
            .catch((e) => {
              failStreak++
              if (isLoginErr(e) || failStreak >= 3) queue.length = 0   // 熔断：弃剩余队列
            })
            .finally(() => { inflight--; pump() })
        }
      }
      pump()
    }

    const ctl = {
      nextAt: 0,   // 失败退避截止（防补全每次击键重试风暴）
      freshAt: () => catalogFreshAt.current,
      load: ({ force = false } = {}) => {
        if (!alive) return Promise.resolve(null)
        if (busy) return busy
        busy = (async () => {
          try {
            if (force) await api.refreshCatalog(activeId).catch(() => {})   // 先清宿主目录缓存（含 USE 切库漂移）
            const t0 = Date.now()
            const r = await api.objects(activeId)
            if (!alive) return null
            const objects = r.objects ?? []
            setCatalogObjects(objects)
            catalogFreshAt.current = Date.now()
            console.debug(`[dbw] 目录就绪: ${objects.length} 对象，${Date.now() - t0}ms${force ? '（刷新）' : ''}`)
            prefetchColumns(objects)
            return objects
          } catch (e) {
            ctl.nextAt = Date.now() + 10_000
            if (alive) console.debug('[dbw] 目录拉取失败:', e.message)
            return null
          } finally { busy = null }
        })()
        return busy
      },
    }
    catalogCtlRef.current = ctl
    ctl.load()
    return () => { alive = false; catalogCtlRef.current = null }
  }, [activeId, tabConn?.connected, tabConn?.profileId, tabConn?.database])

  /** 补全请求调用：过期→后台重拉并返回新对象数组（TTL 内返回 null，零开销）。
   *  force=true（Ctrl+Space 显式补全）无视 TTL——"刚建的对象现在就要补出来"。 */
  const ensureCatalogFresh = useCallback(({ force = false, ttlMs = CATALOG_TTL } = {}) => {
    const ctl = catalogCtlRef.current
    if (!ctl || Date.now() < ctl.nextAt) return Promise.resolve(null)
    if (!force && Date.now() - ctl.freshAt() < ttlMs) return Promise.resolve(null)
    return ctl.load({ force: true })
  }, [])

  // 常用对象优先：宿主执行历史（成功条目，最近 200 条）分词计频，作为补全排序权重
  const usageRank = useMemo(() => {
    const counts = new Map()
    for (const h of history.slice(0, 200)) {
      if (h?.ok === false || !h?.sql) continue
      for (const m of String(h.sql).matchAll(/[A-Za-z_@#][A-Za-z0-9_@$#]*/g)) {
        const k = m[0].toUpperCase()
        counts.set(k, (counts.get(k) ?? 0) + 1)
      }
    }
    return (title) => counts.get(String(title ?? '').toUpperCase()) ?? 0
  }, [history])

  const catalog = useMemo(() => {
    const key2 = (a, b) => `${a ?? ''}.${b}`.toLowerCase()
    return {
      objects: catalogObjects,
      ensureFresh: ensureCatalogFresh,
      connected: !!tabConn?.connected,
      database: tabConn?.database ?? null,
      // 设置开关下发补全引擎（rankByUsage→频度权重；snippets→general 位片段候选）
      features: { rankByUsage: settings.rankByUsage, snippets: settings.snippets },
      usageRank,
      peekColumns(schema, table) {
        return columnsCache.current.get(key2(schema, table))
      },
      async columnsOf(schema, table) {
        const key = key2(schema, table)
        if (columnsCache.current.has(key)) {
          const cached = columnsCache.current.get(key)
          if (cached?.length || cached === undefined) return cached ?? []
          console.warn(`[dbw] columnsOf(${schema}, ${table}) 命中空缓存（早期调用失败遗留）——绕过缓存重试`)
          columnsCache.current.delete(key)
        }
        // 单飞：补全每次击键触发的后台预取/重触发共用同一请求，不压库
        const flying = columnsInflight.current.get(key)
        if (flying) return flying
        const p = api.columns(activeId, schema ?? 'dbo', table)
          .then((r) => {
            if (r.columns?.length) {
              columnsCache.current.set(key, r.columns)   // 只缓存非空结果（空结果可重试）
              return r.columns
            }
            console.warn(`[dbw] columnsOf(${schema}, ${table}) 返回空——检查连接/架构/权限`)
            return r.columns ?? []
          })
          .catch((e) => {
            console.warn(`[dbw] columnsOf(${schema}, ${table}) 失败:`, e.message)
            return []
          })
          .finally(() => {
            if (columnsInflight.current.get(key) === p) columnsInflight.current.delete(key)
          })
        columnsInflight.current.set(key, p)
        return p
      },
      peekParameters(schema, name) {
        return paramsCache.current.get(key2(schema, name))
      },
      async parametersOf(schema, name) {
        const key = key2(schema, name)
        if (paramsCache.current.has(key)) return paramsCache.current.get(key)
        try {
          const r = await api.parameters(activeId, schema ?? '', name)
          const list = r.parameters ?? []
          paramsCache.current.set(key, list)   // 零参过程=合法空清单（成功态，不是未就绪）
          return list
        } catch (e) {
          console.warn(`[dbw] parametersOf(${schema}, ${name}) 失败:`, e.message)
          return []
        }
      },
      peekForeignKeys() {
        return fkCache.current.get(tabConn?.database ?? '')
      },
      async foreignKeysOf() {
        const key = tabConn?.database ?? ''
        if (fkCache.current.has(key)) return fkCache.current.get(key)
        const flying = fkInflight.current.get(key)
        if (flying) return flying
        const p = api.foreignKeys(activeId)
          .then((r) => {
            const rows = r.foreignKeys ?? []
            fkCache.current.set(key, rows)
            return rows
          })
          .catch((e) => {
            console.warn('[dbw] foreignKeysOf 失败:', e.message)
            return []
          })
          .finally(() => {
            if (fkInflight.current.get(key) === p) fkInflight.current.delete(key)
          })
        fkInflight.current.set(key, p)
        return p
      },
      peekRowEstimate(schema, table) {
        return rowEstCache.current.get(key2(schema, table))
      },
      async rowEstimateOf(schema, table) {
        const key = key2(schema, table)
        if (rowEstCache.current.has(key)) return rowEstCache.current.get(key)
        try {
          const r = await api.rowEstimate(activeId, schema ?? 'dbo', table)
          const n = Number(r.rows)
          if (Number.isFinite(n)) { rowEstCache.current.set(key, n); return n }
          return null
        } catch (e) {
          console.warn(`[dbw] rowEstimateOf(${schema}, ${table}) 失败:`, e.message)
          return null
        }
      },
    }
  }, [catalogObjects, activeId, ensureCatalogFresh, tabConn?.connected, tabConn?.database, usageRank, settings.rankByUsage, settings.snippets])

  const insertAtCursor = (text) => { editorApiRef.current?.insert?.(text) }

  // 轮询/回调共用的当前值（避免轮询闭包读到陈旧 tabs/activeId）
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  // AI 写回广播的游标（每实例独立：都从 0 起步补齐保留期内的全部编辑，互不干扰）
  const editCursorRef = useRef(0)

  // ── AI 写回应用（LegacySQL ToolNewTab 口径）──
  // 活动页签=编辑器整替换（CodeMirror 单 undo）；已知非活动页签=直改 tab.text（挂载时装载）；
  // 未知页签=新建：默认空白页签、不继承任何连接档案；只有 edit.inheritFrom 显式指向来源页签
  // （id/'active'）才复制其档案；edit.connect=true 且来源已连接时随其连接直接连上（同库）。
  // t<N> id 抬升 seq 防将来撞号。
  const applyEditorEdit = useCallback((edit) => {
    const tabId = String(edit.tabId ?? '')
    if (!tabId) return
    const text = String(edit.text ?? '')
    if (tabId === activeIdRef.current) {
      editorApiRef.current?.replaceAll?.(text)
      return
    }
    if (tabsRef.current.some((t) => t.id === tabId)) {
      patchTab(tabId, { text, dirty: true })
      return
    }
    const m = /^t(\d+)$/.exec(tabId)
    if (m) tabSeq = Math.max(tabSeq, Number(m[1]) + 1)
    // 档案来源：仅显式 inheritFrom（非 none）时继承该页签；缺省不继承
    const inheritArg = edit.inheritFrom != null ? String(edit.inheritFrom) : ''
    const srcId = inheritArg && !/^(none|无|不继承)$/i.test(inheritArg) ? inheritArg : null
    const src = srcId ? tabsRef.current.find((t) => t.id === srcId) : null
    const srcConn = srcId ? sharedConn.value[srcId] : null
    const srcProfileId = src?.profileId ?? srcConn?.profileId ?? null
    const srcDatabase = src?.database ?? srcConn?.database ?? null
    const canAutoConnect = !!edit.connect && !!srcConn?.connected && !!srcProfileId
    setTabs((prev) => [...prev, {
      id: tabId,
      title: edit.title || (m ? `查询 ${m[1]}` : '新查询'),
      filePath: null,
      dirty: !!text,
      text,
      profileId: srcProfileId,
      database: srcDatabase,
      connected: false,
      databases: [],
      resultVisible: false,
      resultMax: false,
      resultManual: false,
    }])
    if (edit.activate !== false) setActiveId(tabId)
    // 随来源页签的连接直连（同档案同库）；失败不回滚——页签保留为未连接态，错误落在 tabConn
    if (canAutoConnect) {
      doConnectTab(tabId, srcProfileId, srcDatabase)
    }
  }, [patchTab, doConnectTab])

  // ── 轮询：AI 强审批执行请求 + AI 编辑器写回（含新建页签）+ AI 工具执行回显（2s 兜底）──
  // 切换页签 / 页面重新可见时立即轮询一次，避免最多 2s 的间隙延迟
  useEffect(() => {
    let stopped = false
    let inFlight = false
    const poll = async () => {
      if (stopped || inFlight) return
      inFlight = true
      try {
        const pe = await api.pendingExecutes()
        if (!stopped) setPendingExec(pe.pending ?? [])
      } catch { /* 静默 */ }
      try {
        // 游标式拉取：服务端不再清空队列，各实例带自己的 after 增量取、幂等应用
        const ep = await api.editorPending(editCursorRef.current)
        if (!stopped) {
          for (const edit of ep.edits ?? []) applyEditorEdit(edit)
          if (typeof ep.cursor === 'number' && ep.cursor > editCursorRef.current) editCursorRef.current = ep.cursor
        }
      } catch { /* 同上 */ }
      try {
        // 回显总闸（LegacySQL 口径：回显=面板总闸∧工具 echo 参数——echo=false 的运行不会入队）
        // 总闸关闭时以 take=0 轮询：服务端不取走，回显项保留，开闸后仍能取到
        const pr = await api.pendingResults(activeId, echoResultsRef.current)
        const item = pr.result
        if (!stopped && item && echoResultsRef.current && item.id !== lastEchoIdRef.current) {
          lastEchoIdRef.current = item.id
          // 执行回显到达时自动把工作台页签带到右栏前台（已在本页签时无害）
          if (item.sets?.length || item.messages?.length || item.planXmls?.length) {
            try { openSelf?.() } catch { /* 宿主无 sidebarRight 服务则忽略 */ }
          }
          // 回显也补 SSMS 口径的消息页（Started executing query / Total execution time…）：
          // 宿主只回传「(N 行受影响)」类原始消息，DDL 等无结果集执行原本整块不显示——
          // 只要有回显项（有耗时）就落结果区，起止时间按 durationMs 反推。
          if (item.durationMs != null || item.sets?.length || item.messages?.length) {
            const endedAt = Date.now()
            setResult({
              sets: item.sets ?? [],
              durationMs: item.durationMs ?? 0,
              messages: buildExecMessages({
                startedAt: endedAt - (item.durationMs ?? 0), endedAt, lineStart: 1,
                messages: item.messages ?? [], elapsedMs: item.durationMs ?? 0,
              }),
            })
            setGridFilter('')
            setCurSetIdx(0)
            patchTab(activeId, { resultVisible: true, resultMax: false })
          }
          if (item.planXmls?.length) setPlanResult({ planXmls: item.planXmls, sql: item.sql, sets: [], messages: [], durationMs: item.durationMs ?? 0 })
        }
      } catch { /* 同上 */ }
      inFlight = false
    }
    poll()
    const timer = setInterval(poll, 2000)
    const onVisible = () => { if (document.visibilityState === 'visible') poll() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      stopped = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [activeId, patchTab, applyEditorEdit, openSelf])

  const decideExec = async (id, approve) => {
    setPendingExec((prev) => prev.filter((p) => p.id !== id))
    try { await api.executeDecision(id, approve) } catch (e) { setError(`审批回传失败：${e.message}`) }
  }

  // ── 左栏折叠/拖宽 ──
  const dragRef = useRef(null)
  const startDrag = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    dragRef.current = { startX: e.clientX, startW: lastTreeWidth.current }
    document.documentElement.classList.add('dbw-resizing-columns')
    const move = (ev) => {
      if (!dragRef.current || ev.buttons === 0) return
      const w = Math.min(480, Math.max(160, dragRef.current.startW + (ev.clientX - dragRef.current.startX)))
      lastTreeWidth.current = w
      const el = localLeft()
      if (el) el.style.width = `${w}px`
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', up)
      document.documentElement.classList.remove('dbw-resizing-columns')
      dragRef.current = null
      saveLSNumber(LS_TREE_WIDTH, lastTreeWidth.current)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', up)
  }
  const expandTree = () => {
    setTreeHidden(false)
    requestAnimationFrame(() => {
      const el = localLeft()
      if (el) el.style.width = `${lastTreeWidth.current}px`
    })
  }

  const activeConn = connMap[activeId] ?? null
  const tabConnected = !!activeConn?.connected
  const activeProfile = profiles.find((p) => String(p.id) === String(activeConn?.profileId))

  // ── 两枚胶囊定宽结算（LayoutConnPills 移植）：未连接=端点独占 145；两枚按自然宽互补/压缩 ──
  const epText = tabConnected ? (activeProfile?.name || activeProfile?.server || '已连接') : '连接…'
  const dbText = tabConnected ? (activeConn.database || '默认库') : ''
  let pillW = CONN_PILLS_TOTAL - 2
  let dbW = 0
  if (tabConnected) {
    const [ew] = splitConnPillWidths(
      measurePillText(epText) + CONN_ENDPOINT_CHROME,
      measurePillText(dbText) + CONN_DB_CHROME,
      CONN_PILLS_TOTAL - CONN_PILL_GAP)
    pillW = Math.floor(ew)
    dbW = CONN_PILLS_TOTAL - CONN_PILL_GAP - pillW
  }
  // ── 命令栏图标快捷键（可在设置里改；详见 shortcuts.js）──
  // 只在面板内生效；已被宿主/编辑器处理的键（defaultPrevented）不抢；文本输入控件里不触发。
  const shortcuts = settings.shortcuts ?? {}
  const sk = (id) => shortcuts[id] ? ` (${shortcuts[id]})` : ''
  // 手动开/关结果区（命令栏按钮与快捷键同源）：点开记 resultManual——没有内容也保持展开。
  // 「显示中」按实际显示算——自动重开后内容没了（开关位仍为开、结果区已收回）时，点击即手动点开
  const toggleResults = () => patchTab(activeId, resultsShown
    ? { resultVisible: false, resultManual: false, resultMax: false }
    : { resultVisible: true, resultManual: true, resultMax: false })
  const shortcutActionsRef = useRef(null)
  shortcutActionsRef.current = {
    execute: doExecute,
    parse: doParse,
    planEstimate: () => doPlan('estimate'),
    planActual: () => doPlan('actual'),
    resultsToggle: toggleResults,
    echoToggle: toggleEchoResults,
    undo: () => editorApiRef.current?.undo?.(),
    redo: () => editorApiRef.current?.redo?.(),
    comment: () => editorApiRef.current?.comment?.(),
    uncomment: () => editorApiRef.current?.uncomment?.(),
    save: () => doSave(activeId),
    openFile: doOpen,
  }
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.repeat) return
      const root = rootRef.current
      if (!root || !root.contains(e.target)) return
      const t = e.target
      if (t instanceof Element && t.closest('input, textarea, select')
        && !t.closest('.cm-editor')) return   // 面板内的下拉输入等不触发
      const combo = eventToCombo(e)
      if (!combo) return
      const id = SHORTCUT_ACTIONS.find((a) => shortcuts[a.id] === combo)?.id
      if (!id) return
      const fn = shortcutActionsRef.current?.[id]
      if (!fn) return
      e.preventDefault()
      e.stopPropagation()
      fn()
    }
    document.addEventListener('keydown', onKey)   // 冒泡阶段：CodeMirror 先处理并标记 defaultPrevented
    return () => document.removeEventListener('keydown', onKey)
  }, [shortcuts])

  return (
    <DbwBoundary label="工作台">
    <div className="dbw-root" ref={rootRef}
      style={{ '--dbw-editor-font': editorFontStack(settings.fontFamily), '--dbw-editor-size': `${settings.fontSize}px` }}>
      {/* 左栏：数据连接面板（贯穿全高，对齐原版） */}
      <div className="dbw-left" data-hidden={treeHidden ? '1' : '0'}>
        <ConnectionPanel
          profiles={profiles}
          refreshSeq={0}
          onInsertText={insertAtCursor}
          onAddConnection={() => { setDialogProfile(null); setShowConnect(true) }}
          onOpenFile={doOpen}
          onCollapse={() => setTreeHidden(true)}
          onOpenSettings={() => setShowSettings(true)}
          onEditConnection={(p) => { setDialogProfile(p); setShowConnect(true) }}
          onNewQuery={openQueryFor}
          onRemoveConnection={doDeleteProfile}
          history={history}
          onClearHistory={() => { api.clearHistory().then(() => setHistory([])).catch(() => {}) }}
        />
      </div>
      <div className="dbw-vsplit" data-hidden={treeHidden ? '1' : '0'} onPointerDown={startDrag} />

      {/* 右列：页签头（左栏右侧顶部）+ 命令栏 + 编辑器/结果 + 状态条 */}
      <div className="dbw-rightcol">
      {/* 页签条 30px */}
      <div className="dbw-tabstrip">
        {treeHidden ? <button className="dbw-treeshow" title="显示左栏" onClick={expandTree}><IconSidebar /></button> : null}
        <button ref={focusBtnRef} className="dbw-focusbtn"
          aria-haspopup="menu" aria-expanded={layoutOpen} aria-label="布局切换"
          onMouseEnter={openLayoutMenu} onMouseLeave={scheduleLayoutClose}
          onClick={openLayoutMenu}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="4.4" stroke="currentColor" strokeWidth="1.2" />
            <circle cx="8" cy="8" r="1.6" fill="currentColor" />
            <path d="M8 1v2.1M8 12.9V15M1 8h2.1M12.9 8H15" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
        <div className="dbw-tabstrip-scroll" ref={tabScrollRef}>
          {tabs.map((t) => {
            const c = connMap[t.id]
            return (
              <button key={t.id} data-tab-id={t.id}
                ref={(el) => { if (el) tabElsRef.current.set(t.id, el); else tabElsRef.current.delete(t.id) }}
                className={'dbw-tab' + (t.id === activeId ? ' active' : '')} onClick={() => setActiveId(t.id)}>
                <span className="dbw-tab-dot" data-dirty={t.dirty ? '1' : '0'} />
                {t.title}
                <span className="dbw-tab-conn" data-on={c?.connected ? '1' : '0'}>●</span>
                {c?.error ? <span className="dbw-tab-err" title={c.error}>⚠</span> : null}
                <span className="dbw-tab-x" title="关闭" onClick={(e) => { e.stopPropagation(); closeTab(t.id) }}>×</span>
              </button>
            )
          })}
          {/* 新建查询：跟在最后一个页签头后面就地排布；页签铺满一屏时靠 sticky right:0
              钉在滚动区右缘——视觉上固定在「全部页签」▾ 左侧，且不随页签滚走 */}
          <button className="dbw-addtab" title="新建查询" onClick={() => { const t = newTab(); setTabs((p) => [...p, t]); setActiveId(t.id) }}><IconPlus /></button>
        </div>
        {tabStripOverflow ? (
          <button ref={tabListBtnRef} className="dbw-tablist" data-open={tabMenuOpen ? '1' : '0'}
            aria-haspopup="menu" aria-expanded={tabMenuOpen} aria-label="全部页签"
            onMouseEnter={openTabMenu} onMouseLeave={scheduleTabClose} onClick={openTabMenu}>
            <IconChevronDown />
          </button>
        ) : null}
        {tabMenuOpen && tabMenuHost ? createPortal(
          <div ref={tabMenuRef} className="dbw-tabmenu" role="menu"
            style={{ left: tabMenuPos.left, top: tabMenuPos.top }}
            onMouseEnter={clearTabClose} onMouseLeave={scheduleTabClose}>
            {tabs.map((t) => {
              const c = connMap[t.id]
              const active = t.id === activeId
              return (
                <div key={t.id} className="dbw-tabmenu-item" role="menuitemradio" aria-checked={active}
                  data-active={active ? '1' : '0'} onClick={() => pickTab(t.id)}>
                  <span className="dbw-tab-dot" data-dirty={t.dirty ? '1' : '0'} />
                  <span className="dbw-tabmenu-title">{t.title}</span>
                  {c?.connected ? <span className="dbw-tabmenu-conn">●</span> : null}
                  {c?.error ? <span className="dbw-tabmenu-err">⚠</span> : null}
                  <span className="dbw-tabmenu-check">{active ? '✓' : ''}</span>
                </div>
              )
            })}
          </div>,
          tabMenuHost,
        ) : null}
        {saveMenuOpen && saveMenuHost ? createPortal(
          <div ref={saveMenuRef} className="dbw-filemenu" role="menu"
            style={{ left: saveMenuPos.left, top: saveMenuPos.top }}
            onMouseEnter={clearSaveClose} onMouseLeave={scheduleSaveClose}>
            <button type="button" role="menuitem" className="dbw-filemenu-item" onClick={pickSave}>
              <span>保存</span>
              {shortcuts.save ? <span className="dbw-filemenu-key">{shortcuts.save}</span> : null}
            </button>
            <button type="button" role="menuitem" className="dbw-filemenu-item" onClick={pickSaveAs}>
              <span>另存为…</span>
            </button>
          </div>,
          saveMenuHost,
        ) : null}
        {layoutOpen && layoutHost ? createPortal(
          <div ref={layoutMenuRef} className="dbw-focusmenu" role="menu"
            style={{ left: layoutPos.left, top: layoutPos.top }}
            onMouseEnter={clearLayoutClose} onMouseLeave={scheduleLayoutClose}>
            {LAYOUT_OPTIONS.map((opt) => (
              <div key={opt.mode} className="dbw-focusmenu-item" role="menuitemradio"
                aria-checked={layoutMode === opt.mode}
                data-active={layoutMode === opt.mode ? '1' : '0'}
                onClick={() => pickLayout(opt.mode)}>
                <span className="dbw-focusmenu-glyph"><LayoutGlyph kind={opt.glyph} /></span>
                <span className="dbw-focusmenu-label">{opt.label}</span>
                <span className="dbw-focusmenu-check">{layoutMode === opt.mode ? '✓' : ''}</span>
              </div>
            ))}
          </div>,
          layoutHost,
        ) : null}
      </div>
      <div className="dbw-progress" data-on={running ? '1' : '0'} />

      {/* 命令栏 30px（与页签条同高）：端点管理下拉（每页签独立）· 库▾ + 动作图标组 + 右端 */}
      <div className="dbw-cmdbar">
        <ConnDropdown
          pillWidth={pillW}
          profiles={profiles}
          connMap={connMap}
          tabs={tabs}
          activeTab={activeTab}
          activeConn={activeConn}
          onPick={(profileId) => doSwitchTabConn(profileId)}
          onDisconnectTab={doDisconnectTab}
          onReconnectTab={(tabId) => {
            const c = connMap[tabId]
            const t = tabs.find((x) => x.id === tabId)
            const pid = c?.profileId ?? t?.profileId
            if (pid) doConnectTab(tabId, pid, c?.database ?? t?.database ?? null)
          }}
          onNewConnection={() => { setDialogProfile(null); setShowConnect(true) }}
          onDisconnectAll={() => {
            for (const t of tabs) {
              if (connMap[t.id]?.connected) {
                api.disconnect(t.id).catch(() => {})
                dropTabConn(t.id)
              }
            }
          }}
          onGoTab={(tabId) => setActiveId(tabId)}
        />
        {tabConnected ? (
          <DbDropdown
            width={dbW}
            databases={activeConn?.databases ?? []}
            current={activeConn?.database ?? null}
            onPick={(db) => doSwitchTabDb(db)}
          />
        ) : null}
        <span className="dbw-cmdsep" />
        <button className="dbw-icon exec" data-running={running ? '1' : '0'} data-stopping={stopping ? '1' : '0'}
          disabled={!tabConnected || stopping}
          title={stopping ? '正在取消…' : running ? '停止执行' : '执行（有选区时只执行选区）' + sk('execute')}
          onClick={running ? doStop : doExecute}>{running ? <IconStop /> : <IconPlay />}</button>
        {/* 分析（SSMS Parse 同款对勾，执行钮之后）：语法检查（设置开「分析含编译」后含编译），不执行 */}
        <button className="dbw-icon dbw-cmd-parse" disabled={!tabConnected || running}
          title={'分析（' + (settings.parseCompile ? '语法+编译' : '语法') + '检查，不执行——有选区时只分析选区）' + sk('parse')}
          onClick={doParse}><IconSsmsParse /></button>
        <span className="dbw-cmdsep dbw-sep-plan" />
        <button className="dbw-icon dbw-cmd-plan" disabled={!tabConnected || running} title={'显示预估执行计划' + sk('planEstimate')} onClick={() => doPlan('estimate')}><IconPlan /></button>
        <button className="dbw-icon dbw-cmd-plan" disabled={!tabConnected || running} title={'执行并显示实际执行计划' + sk('planActual')} onClick={() => doPlan('actual')}><IconPlanActual /></button>
        {/* 结果区显隐开关（执行组末位；accent=显示中；✕/自动重开同源，每页签独立） */}
        <button className="dbw-icon dbw-cmd-results" data-on={resultsShown ? '1' : '0'} title={(resultsShown ? '结果区：显示中。点击隐藏（出结果自动重开）' : '结果区：已隐藏。点击显示') + sk('resultsToggle')}
          onClick={toggleResults}><IconResults /></button>
        {/* 工具执行回显总闸（LegacySQL 口径：回显=此总闸∧工具 echo 参数） */}
        <button className="dbw-icon" data-on={echoResults ? '1' : '0'}
          title={'设置——工具执行回显：' + (echoResults ? '开（AI 的 db_query/db_execute 运行会显示在结果区）' : '关（AI 运行只在聊天里返回，结果区保持不动）') + sk('echoToggle')}
          onClick={toggleEchoResults}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4S1.5 8 1.5 8z" stroke="currentColor" strokeWidth="1.2" />
            <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
        <button className="dbw-icon dbw-cmd-undo" title={'撤销' + sk('undo')} onClick={() => editorApiRef.current?.undo?.()}><IconUndo /></button>
        <button className="dbw-icon dbw-cmd-undo" title={'重做' + sk('redo')} onClick={() => editorApiRef.current?.redo?.()}><IconRedo /></button>
        <button className="dbw-icon dbw-cmd-comment" title={'注释 (Ctrl+/)' + sk('comment') + '——光标行/选区行首插 --'} onClick={() => editorApiRef.current?.comment?.()}><IconComment /></button>
        <button className="dbw-icon dbw-cmd-comment" title={'反注释 (Ctrl+/)' + sk('uncomment') + '——去掉光标行/选区行首的 --'} onClick={() => editorApiRef.current?.uncomment?.()}><IconUncomment /></button>
        <span style={{ flex: 1 }} />
        <button className="dbw-icon dbw-fileico" title={'打开 .sql 文件' + sk('openFile')} onClick={doOpen}><IconSsmsOpen /></button>
        <button ref={saveBtnRef} className="dbw-icon dbw-fileico" aria-label="保存" aria-haspopup="menu"
          aria-expanded={saveMenuOpen}
          onMouseEnter={openSaveMenu} onMouseLeave={scheduleSaveClose} onClick={pickSave}><IconSsmsSave /></button>
      </div>

      {pendingExec.length ? (
        <div className="dbw-approve">
          {pendingExec.map((p) => (
            <div key={p.id} className="dbw-approve-card">
              <div className="dbw-approve-title">
                AI 请求执行（需批准）{p.profileLabel ? `— 档案「${p.profileLabel}」` : `— 页签 ${p.tabId}`}
                {p.toolName ? <span className="dbw-approve-tool">{p.toolName}</span> : null}
              </div>
              <pre className="dbw-approve-sql">{p.sql}</pre>
              <div className="dbw-approve-actions">
                <button className="dbw-btn primary" onClick={() => decideExec(p.id, true)}>✓ 批准执行</button>
                <button className="dbw-btn danger" onClick={() => decideExec(p.id, false)}>✕ 拒绝</button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* 最大化只在结果区实际显示时才让位（重开面板后开关位/最大化恢复而结果为空时，编辑器必须露出来） */}
      <div className="dbw-editor-host" data-hidden={resultsShown && activeTab?.resultMax ? '1' : '0'}
        style={{ flexGrow: (1 - resultShare) * 100 }}>
        {activeTab ? <SqlEditor
          key={activeTab.id}
          doc={activeTab.text}
          engine={engineOf(profiles.find((p) => String(p.id) === String(tabConn?.profileId)))}
          onChange={onText}
          onSave={() => doSave(activeTab.id)}
          onSelection={syncSelection}
          onQuoteSelection={quoteSelection}
          onStatus={showQuoteNotice}
          completionCatalog={catalog}
          registerInsert={(fn) => { editorApiRef.current = fn }}
        /> : null}
      </div>
      <div className="dbw-hsplit" onPointerDown={startHDrag} title="拖动调整结果区高度" />
      <div className="dbw-results-host" data-hidden={!resultsShown ? '1' : '0'}
        style={{ flexGrow: resultShare * 100 }}>
        <ResultsPane result={result} planResult={planResult} error={error} running={runningHere}
          filter={gridFilter} onFilter={setGridFilter} onSetChange={setCurSetIdx}
          tabId={activeId}
          gridApi={gridApiRef} onGridState={setGridStats}
          onOpenQuery={openQueryInTab}
          quoteFiles={quoteFiles}
          tabTitle={activeTab?.title}
          onClear={() => patchTab(activeId, { resultVisible: false, resultManual: false, resultMax: false })}   // ✕：先还原最大化再隐藏（原守卫顺序）
          maximized={!!activeTab?.resultMax}
          onToggleMax={() => patchTab(activeId, { resultMax: !activeTab?.resultMax })} />
      </div>

      {/* 底部一条（合并原版筛选/行数/CSV 与连接信息）：结果区显示中=筛选条；隐藏=仅连接信息 */}
      <div className="dbw-statusbar">
        {resultsShown && result?.sets?.length ? (
          <>
            <input className="dbw-gridfilter" placeholder="筛选所有列…" value={gridFilter}
              onChange={(e) => setGridFilter(e.target.value)} />
            <span className={'dbw-st-count' + ((gridStatsCur && gridStatsCur.visible !== shownTotal) || curTruncated ? ' on' : '')}
              title={curPaged
                ? `结果共 ${shownTotal} 行：宿主已全量保留（超阈值自动落盘），滚动按需分页，筛选/排序前自动全量加载。`
                : curTruncated
                  ? `结果共 ${curTotalRows} 行：磁盘预算/写入受限，仅加载前 ${curRows} 行；请收窄查询。`
                  : undefined}>
              {gridStatsCur && gridStatsCur.visible !== shownTotal
                ? `${gridStatsCur.visible} / ${shownTotal} 行`
                : `${shownTotal} 行`}
              {curTruncated ? `（截断：仅前 ${curRows} 行）` : ''}
              {gridStatsCur?.loading ? ' · 全量加载中…' : ''}
            </span>
            {gridStatsCur?.chips?.length ? (
              <button className="dbw-fp-link" onClick={() => gridApiRef.current?.clearAll()}>清除全部</button>
            ) : null}
            {gridStatsCur?.chips?.length ? (
              <span className="dbw-fchips">
                {gridStatsCur.chips.map((chip) => (
                  <span key={chip.ci} className="dbw-fchip" title={chip.text}>
                    <span className="dbw-fchip-text">{chip.text}</span>
                    <button className="dbw-fchip-x" title="清除该筛选"
                      onClick={() => gridApiRef.current?.clearColumn(chip.ci)}>
                      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor"
                        strokeWidth="1.4" strokeLinecap="round"><path d="M3 3l6 6M9 3l-6 6" /></svg>
                    </button>
                  </span>
                ))}
              </span>
            ) : null}
            <button className="dbw-footbtn"
              title={gridStatsCur?.filtered ? '仅导出筛选后的行（CSV / XLSX）' : curPaged ? '大结果：宿主全量导出（CSV / XLSX）' : '导出结果（CSV / XLSX）'}
              onClick={doExport}>导出…</button>
          </>
        ) : null}
        {running ? <ExecutionStatus stopping={stopping} /> : null}
        <span className="dbw-st-grow">
          {activeConn?.error ? <span className="dbw-st-err">{activeConn.error}</span> : (error ? <span className="dbw-st-err">{String(error).split('\n')[0]}</span> : '')}
          {quoteNotice ? <span className={/失败|不能|不支持|没有|为空/.test(quoteNotice) ? 'dbw-st-err' : 'dbw-st-ok'}>{quoteNotice}</span> : ''}
        </span>
        <span>{tabConnected && activeProfile ? `${activeProfile.server}` : '未连接'}</span>
      </div>
      </div>

      {showConnect ? createPortal(
        <DbwBoundary label="连接对话框">
          <ConnectDialog
            onConnect={async (profile) => {
              const saved = doSaveProfileConnect(profile)
              // 结果交回弹窗直显（成功短暂展示后自动关，失败保持打开可改凭据重试）
              // Oracle 的“库”是架构（owner）：第三个参数传 schema，服务名留在 profile.database 供连接
              const ownMode = !!ENGINES[engineOf(profile)].dbIsOwner
              return await doConnectTab(activeId, saved.id, ownMode ? (profile.schema ?? null) : profile.database, saved)
            }}
            onCancel={() => { setShowConnect(false); setDialogProfile(null) }}
            profiles={profiles}
            onSaveProfile={doSaveProfile}
            onDeleteProfile={doDeleteProfile}
            onDeleteSecret={doDeleteSecret}
            secretUids={secretUids}
            vaultReady={vaultReady}
            initial={dialogProfile}
          />
        </DbwBoundary>,
        document.body,
      ) : null}

      {pathAsk ? (
        <DbwBoundary label="路径对话框">
          <PromptDialog title={pathAsk.title} label={pathAsk.label} initial={pathAsk.initial}
            placeholder={pathAsk.placeholder} okText={pathAsk.okText} onBrowse={pathAsk.onBrowse}
            onOk={(v) => { pathAsk.resolve(v); setPathAsk(null) }}
            onCancel={() => { pathAsk.resolve(null); setPathAsk(null) }} />
        </DbwBoundary>
      ) : null}

      {exportAsk ? (
        <DbwBoundary label="导出对话框">
          <ExportDialog total={exportAsk.total} paged={exportAsk.paged} filtered={exportAsk.filtered}
            hostExport={exportAsk.hostExport}
            initialFolder={exportAsk.initialFolder} initialName={exportAsk.initialName}
            initialType={exportAsk.initialType} onBrowse={exportAsk.onBrowse}
            onOk={(v) => { exportAsk.resolve(v); setExportAsk(null) }}
            onCancel={() => { exportAsk.resolve(null); setExportAsk(null) }} />
        </DbwBoundary>
      ) : null}

      {saveAsk ? (
        <DbwBoundary label="保存对话框">
          <SqlFileDialog initialFolder={saveAsk.initialFolder} initialName={saveAsk.initialName}
            onBrowse={saveAsk.onBrowse} onList={saveAsk.onList}
            onOk={(v) => { saveAsk.resolve(v); setSaveAsk(null) }}
            onCancel={() => { saveAsk.resolve(null); setSaveAsk(null) }} />
        </DbwBoundary>
      ) : null}

      {showSettings ? (
        <DbwBoundary label="设置对话框">
          <SqlSettingsDialog onClose={() => setShowSettings(false)}
            profiles={profiles} secretUids={secretUids} vaultReady={vaultReady} />
        </DbwBoundary>
      ) : null}
    </div>
    </DbwBoundary>
  )

  /** 连接对话框「连接」：先存档案（含密码）再连接本页签。 */
  function doSaveProfileConnect(profile) {
    const fileBased = !!ENGINES[engineOf(profile)].fileBased
    const defaultName = fileBased
      ? String(profile.filePath ?? profile.server ?? '').split(/[\\/]/).pop()
      : profile.server
    const saved = profile.id
      ? { ...profiles.find((p) => String(p.id) === String(profile.id)), ...profile }
      : { ...profile, id: profiles.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1, name: profile.name || defaultName }
    saved.uid = ensureUid(saved)
    patchProfiles((prev) => (profile.id
      ? prev.map((p) => (String(p.id) === String(profile.id) ? saved : p))
      : [...prev, saved]))
    return saved
  }

  function syncSelection(sel) { setSelection(sel) }

  /** 引用操作结果落在状态条（成功 4s 自动消退；失败保留到下次操作）。 */
  function showQuoteNotice(msg) {
    clearTimeout(quoteTimerRef.current)
    setQuoteNotice(msg)
    if (msg && !/失败|不能|不支持|没有|为空/.test(msg)) {
      quoteTimerRef.current = setTimeout(() => setQuoteNotice(''), 4000)
    }
  }

  async function quoteSelection(text) {
    const body = String(text ?? '')
    if (!body.trim()) return
    if (!quoteFiles) { showQuoteNotice('当前宿主不支持引用到会话（宿主版本过旧）'); return }
    const title = quotePrefix(activeTab?.title) + '选中代码'
    const r = await quoteFiles([makeQuoteFile(title, 'sql', body)])
    showQuoteNotice(r?.ok
      ? (r.via === 'workspace' ? '已引用选中代码到会话（工作区·' + (r.method ?? '') + '，' : '已引用选中代码到会话（') + body.length + ' 字符）' + (r.detail ? '｜工作区通道: ' + r.detail : '')
      : (r?.message ?? '引用失败'))
  }
}

/** 数据库下拉：与端点胶囊同款的自定义胶囊 + 下拉卡片（原生 select 菜单样式不随主题）。 */
function DbDropdown({ width, databases, current, onPick }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  const list = current && !databases.includes(current) ? [current, ...databases] : databases
  return (
    <div className="dbw-cdropdown" ref={ref} style={{ width: `${width + 2}px` }}>
      <button className="dbw-pill" style={{ width: `${width}px`, maxWidth: 'none' }}
        title="本页签的数据库（页签间相互独立）" onClick={() => setOpen((v) => !v)}>
        <span className="dbw-pill-text" data-state="on">{current || '默认库'}</span>
        <span className="dbw-pill-arrow"><IconChevronDown /></span>
      </button>
      {open ? (
        <div className="dbw-cdd-panel dbw-cdd-dbpanel">
          <div className="dbw-cdd-list">
            {list.map((db) => (
              <div key={db} className="dbw-cdd-row" onClick={() => { onPick(db); setOpen(false) }}>
                <span className="dbw-cdd-star" data-on={db === current ? '1' : '0'}>
                  {db === current ? <IconStarFull /> : <IconStarEmpty />}
                </span>
                {db}
              </div>
            ))}
            {list.length === 0 ? <div className="dbw-cdd-empty">（无数据库）</div> : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** 页签连接管理下拉（复刻原插件：档案列表/断开本页/新建连接/查询页签+全部断开/单页签重连）。 */
function ConnDropdown({ profiles, connMap, tabs, activeTab, activeConn, onPick, onDisconnectTab, onReconnectTab, onNewConnection, onDisconnectAll, onGoTab, pillWidth }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  const cur = activeConn?.connected ? String(activeConn.profileId) : null
  const connProfile = activeConn?.profileId
    ? profiles.find((x) => String(x.id) === String(activeConn.profileId))
    : null
  const pillState = activeConn?.connected ? 'on' : (activeConn?.error ? 'broken' : 'off')
  const pillLabel = pillState === 'on'
    ? (connProfile?.name || connProfile?.server || '已连接')
    : pillState === 'broken'
      ? (connProfile?.name || connProfile?.server || '连接已断开')
      : '未连接'
  const pillTitle = pillState === 'on' ? '本页签的连接（页签间相互独立）'
    : pillState === 'broken' ? '连接已断开——点击选择档案重连'
      : '未连接——点击选择连接档案'
  const connLine = (tabId) => {
    const c = connMap[tabId]
    if (!c?.connected) return null
    const p = profiles.find((x) => String(x.id) === String(c.profileId))
    if (!p) return '已连接'
    const port = p.port ? `:${p.port}` : ''
    return `${p.server}${port}/${c.database ?? '默认库'}`
  }

  return (
    <div className="dbw-cdropdown" ref={ref} style={pillWidth ? { width: `${pillWidth + 2}px` } : undefined}>
      <button className="dbw-pill" title={pillTitle} onClick={() => setOpen((v) => !v)}
        style={pillWidth ? { width: `${pillWidth}px`, maxWidth: 'none' } : undefined}>
        <span className="dbw-pill-conn" data-state={pillState}>{pillState === 'on' ? <IconStarFull /> : <IconPlug />}</span>
        <span className="dbw-pill-text" data-state={pillState}>{pillLabel}</span>
        <span className="dbw-pill-arrow"><IconChevronDown /></span>
      </button>
      {open ? (
        <div className="dbw-cdd-panel">
          <div className="dbw-cdd-list">
            {profiles.map((p) => (
              <div key={p.id} className="dbw-cdd-row" title={p.server} onClick={() => { onPick(String(p.id)); setOpen(false) }}>
                <span className="dbw-cdd-star" data-on={cur === String(p.id) ? '1' : '0'}>{cur === String(p.id) ? <IconStarFull /> : <IconStarEmpty />}</span>
                {p.name || p.server}
              </div>
            ))}
            {profiles.length === 0 ? <div className="dbw-cdd-empty">（无连接档案——先「新建连接…」）</div> : null}
          </div>
          <div className="dbw-cdd-sep" />
          <div className="dbw-cdd-action" data-red="1" onClick={() => { onDisconnectTab(); setOpen(false) }}>断开本页连接</div>
          <div className="dbw-cdd-action" onClick={() => { onNewConnection(); setOpen(false) }}>新建连接…</div>
          <div className="dbw-cdd-sep" />
          <div className="dbw-cdd-tabshead"><span>查询页签</span><span className="dbw-cdd-alldisc" onClick={() => { onDisconnectAll(); setOpen(false) }}>全部断开</span></div>
          <div className="dbw-cdd-tablist">
            {tabs.map((t) => {
              const line = connLine(t.id)
              return (
                <div key={t.id} className="dbw-cdd-tab" onClick={() => { onGoTab(t.id); setOpen(false) }}>
                  <span className="dbw-cdd-tabtitle">{t.title}</span>
                  <span className="dbw-cdd-tabstate" data-on={line ? '1' : '0'}>{line ?? '未连接'}</span>
                  {line ? <span className="dbw-cdd-reconn" title="重连" onClick={(e) => { e.stopPropagation(); onReconnectTab(t.id) }}><IconRefresh /></span> : null}
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** 连接对话框（对齐原 SqlConnectionDialog：引擎/档案下拉/服务器/端口/验证方式/SSL/账号/库 + 保存/删除档案）。
 *  字段按引擎描述表（shared/engines.js）显隐：SQLite 走文件+只读；Oracle 的库槽是服务名/SID、另有架构；
 *  Trino 的库槽是 Catalog 且带 schema；端口预填/鉴权方式/SSL 档位全部取自描述表。 */
const defaultSslFor = (def) => {
  const vals = (def?.ssl ?? []).map(([v]) => v)
  if (vals.includes('preferred')) return 'preferred'
  if (vals.includes('prefer')) return 'prefer'
  return vals[0] ?? ''
}

function ConnectDialog({ onConnect, onCancel, profiles = [], onSaveProfile, onDeleteProfile, onDeleteSecret, secretUids = new Set(), vaultReady = true, initial = null }) {
  const initEngine = engineOf(initial)
  const [engine, setEngine] = useState(initEngine)
  const [server, setServer] = useState(initial?.server ?? 'localhost')
  const [filePath, setFilePath] = useState(initial?.filePath ?? initial?.server ?? '')
  const [readOnly, setReadOnly] = useState(initial?.readOnly !== false)
  const [port, setPort] = useState(initial?.port ? String(initial.port) : '')
  const [authType, setAuthType] = useState(initial?.authType ?? 'sql')
  const [user, setUser] = useState(initial?.user ?? '')
  const [password, setPassword] = useState(initial?.password ?? '')
  const [domain, setDomain] = useState(initial?.domain ?? '')
  const [database, setDatabase] = useState(initial?.database ?? '')
  const [schema, setSchema] = useState(initial?.schema ?? '')
  const [connectType, setConnectType] = useState(initial?.connectType ?? 'service')
  const [encrypt, setEncrypt] = useState(initial?.encrypt ?? !!ENGINES[initEngine]?.encryptDefault)
  const [name, setName] = useState(initial?.name ?? '')
  const [ssl, setSsl] = useState(initial?.ssl ?? defaultSslFor(ENGINES[initEngine]))
  const [profileId, setProfileId] = useState(initial?.id ?? null)
  const [uid, setUid] = useState(() => UID_RE.test(String(initial?.uid ?? '')) ? initial.uid : newUid())
  // AI 访问：按档案 uid × 连接目标指纹授权（跨会话持久，默认拒绝）。aiTouched 为真才在
  // 「连接 / 存为档案」时写授权——仅编辑连接目标不会静默把旧授权重绑到新目标。
  const [grant, setGrant] = useState({ loaded: false, supported: true, level: 'off', targetHash: null, error: '' })
  const [aiChoice, setAiChoice] = useState('off')
  const [aiTouched, setAiTouched] = useState(false)
  const [grantErr, setGrantErr] = useState('')
  const [grantOk, setGrantOk] = useState('')
  const [curHash, setCurHash] = useState('')
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const [result, setResult] = useState(null)   // 连接结果弹窗内直显：{ok,...信息} | {ok:false,error}
  const closeTimer = useRef(null)
  useEffect(() => () => clearTimeout(closeTimer.current), [])

  const eng = ENGINES[engine]
  const fileBased = !!eng.fileBased
  const isMssql = eng.family === 'mssql'
  const isOracle = eng.family === 'oracle'
  const hasSchema = isOracle || !!eng.hasSchema || eng.family === 'postgres'
  const needServer = fileBased ? !filePath.trim() : !server.trim()
  const secretSaved = !fileBased && !!uid && typeof secretUids?.has === 'function' && secretUids.has(uid)

  const changeEngine = (next) => {
    const nd = ENGINES[next]
    setEngine(next)
    setPort('')                                  // 端口随引擎预填重置
    setSsl(defaultSslFor(nd))
    setEncrypt(!!nd.encryptDefault)
    setDatabase(''); setSchema(''); setConnectType('service')
    if (nd.family !== 'mssql') setAuthType('sql')   // Windows 验证仅 SQL Server
  }

  const formProfile = () => {
    const path = filePath.trim()
    return {
      ...(profileId ? { id: profileId } : {}),
      uid,
      ...(name.trim() ? { name: name.trim() } : {}),
      engine,
      server: fileBased ? path : server.trim(),
      ...(fileBased ? { filePath: path, readOnly } : {}),
      ...(Number(port) ? { port: Number(port) } : {}),
      authType: isMssql ? authType : (eng.authTypes?.[0]?.[0] ?? 'sql'),
      user: fileBased ? undefined : (user || undefined),
      password: fileBased ? undefined : (password || undefined),
      domain: isMssql && authType === 'windows' ? (domain || undefined) : undefined,
      database: fileBased ? undefined : (database || undefined),
      ...(hasSchema ? { schema: schema || undefined } : {}),
      ...(isOracle ? { connectType } : {}),
      ...(isMssql ? { encrypt } : {}),
      ...(eng.ssl ? { ssl } : {}),
    }
  }

  const browseFile = async () => {
    setPicking(true)
    try {
      const f = await pickFileNative('.db,.sqlite,.sqlite3,.db3')
      if (f) setFilePath(f.path || f.name)
    } finally {
      setPicking(false)
    }
  }

  // 当前档案的授权（uid 变化时重读：载入其他已保存档案也跟随）。
  useEffect(() => {
    let alive = true
    setGrant((prev) => ({ ...prev, loaded: false }))
    setGrantErr(''); setGrantOk(''); setAiTouched(false)
    ;(async () => {
      try {
        const r = await api.grants()
        if (!alive) return
        const g = r?.levels?.[uid] ?? null
        setGrant({ loaded: true, supported: true, level: g?.level ?? 'off', targetHash: g?.targetHash ?? null, error: '' })
      } catch (e) {
        if (alive) setGrant({ loaded: true, supported: false, level: 'off', targetHash: null, error: e?.message ?? '未知错误' })
      }
    })()
    return () => { alive = false }
  }, [uid])

  // 表单当前连接目标的指纹（与宿主同口径），用于提示「改动目标后旧授权失效」。
  useEffect(() => {
    let alive = true
    setGrantOk('')
    targetHashOf(formProfile())
      .then((h) => { if (alive) setCurHash(h) })
      .catch(() => { if (alive) setCurHash('') })
    return () => { alive = false }
  }, [engine, server, filePath, port, authType, user, domain])

  const storedStale = grant.loaded && grant.supported && !!grant.targetHash && !!curHash && grant.targetHash !== curHash
  const aiLevel = !grant.loaded ? 'off' : aiTouched ? aiChoice : (storedStale ? 'off' : grant.level)
  const grantBlocked = !grant.supported

  const applyAiGrant = async (profile) => {
    if (grantBlocked || !aiTouched) return true
    if (aiChoice !== 'off' && !String(profileTarget(profile).filePath ?? profileTarget(profile).server ?? '').trim()) {
      setGrantErr('AI 授权未保存：请先填写服务器 / 数据库文件。')
      return false
    }
    try {
      if (aiChoice === 'off') await api.grantRevoke(uid)
      else await api.grantSet(uid, aiChoice, profileTarget(profile))
      setGrant({ loaded: true, supported: true, level: aiChoice, targetHash: aiChoice === 'off' ? null : await targetHashOf(profile), error: '' })
      setAiTouched(false)
      setGrantErr('')
      setGrantOk(aiChoice === 'off' ? 'AI 授权已撤销：AI 工具不再访问该连接。' : `AI 授权已保存：该档案${aiChoice === 'read' ? '只读' : '读写'}，跨会话生效（写入仍需逐次审批）。`)
      return true
    } catch (e) {
      setGrantErr(`AI 授权未保存：${e.message}`)
      return false
    }
  }

  const grantHintWarn = !grant.supported
    ? `AI 授权不可用：${grant.error || '当前宿主版本过旧'}。`
    : grantErr
      ? grantErr
      : storedStale && !aiTouched
        ? '连接目标已修改：原授权已失效，如需 AI 访问请重新选择级别。'
        : ''
  const grantHint = grantHintWarn || grantOk || (!grant.loaded
    ? '正在读取该档案的授权…'
    : aiTouched
      ? (aiChoice === 'off' ? '保存后生效：AI 工具不再访问该连接。' : '保存后按当前连接目标授权给该档案；AI 写入仍需逐次审批。')
      : aiLevel === 'off'
        ? '默认不授权：AI 工具无法通过本连接访问数据，可在这里为档案授予只读或读写（跨会话生效）。'
        : `该档案当前已${aiLevel === 'read' ? '只读' : '读写'}授权（跨会话生效）；修改服务器 / 账号后需重新授权。`)

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setResult(null)
    try {
      const profile = formProfile()
      let r
      let grantSaved = true
      // 连接前父级已保存档案（doSaveProfileConnect）：授权在保存后随同生效，
      // 连接失败也不影响已选的 AI 访问授权。
      try { r = await onConnect(profile) } finally { grantSaved = await applyAiGrant(profile) }
      setResult(r && typeof r === 'object' ? r : (r === true ? { ok: true } : { ok: false, error: '未获取到连接结果。' }))
      // 成功：短暂展示「已连接」后自动关窗；失败保持打开——改完凭据可直接重试
      // （AI 授权写入失败同样保持打开，让用户看到提示）。
      if ((r?.ok === true || r === true) && grantSaved) closeTimer.current = setTimeout(() => onCancel(), 1500)
    } finally {
      setBusy(false)
    }
  }

  const pickProfile = (value) => {
    if (!value) return
    const p = profiles.find((x) => String(x.id) === value)
    if (!p) return
    const e = engineOf(p)
    setProfileId(p.id); setName(p.name ?? '')
    setUid(ensureUid(p))
    setEngine(e); setServer(p.server); setAuthType(p.authType ?? 'sql')
    setUser(p.user ?? ''); setDomain(p.domain ?? ''); setDatabase(p.database ?? '')
    setPort(p.port ? String(p.port) : ''); setSsl(p.ssl ?? defaultSslFor(ENGINES[e]))
    setFilePath(p.filePath ?? p.server ?? ''); setReadOnly(p.readOnly !== false)
    setSchema(p.schema ?? ''); setConnectType(p.connectType ?? 'service')
    setEncrypt(p.encrypt ?? !!ENGINES[e]?.encryptDefault)
    setPassword(p.password ?? '')   // 密码随档案落盘（用户裁定）：载入即回填
  }

  const saveAs = async () => {
    const base = formProfile()
    await onSaveProfile?.({ ...base, ...(profileId ? { id: profileId } : {}) })
    await applyAiGrant(base)
  }

  return (
    <div className="dbw-modal-mask dbw-theme" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}>
      <form className="dbw-modal" onSubmit={submit}>
        <div className="dbw-modal-title">连接到 {eng.label}</div>
        <label className="dbw-field">
          <span>数据库类型</span>
          <select value={engine} onChange={(e) => changeEngine(e.target.value)}>
            {ENGINE_ORDER.map((k) => <option key={k} value={k}>{ENGINES[k].label}</option>)}
            {ENGINE_ORDER.includes(engine) ? null : <option value={engine}>{eng.label}</option>}
          </select>
        </label>
        {profiles.length ? (
          <label className="dbw-field">
            <span>已保存的连接</span>
            <select value="" onChange={(e) => pickProfile(e.target.value)}>
              <option value="">选择…（载入表单）</option>
              {profiles.map((p) => <option key={p.id} value={p.id} title={p.server}>{(p.name || p.server) + (engineOf(p) !== 'mssql' ? `（${ENGINES[engineOf(p)].label}）` : '')}</option>)}
            </select>
          </label>
        ) : null}
        {fileBased ? (
          <label className="dbw-field">
            <span>{eng.serverLabel ?? '数据库文件'}</span>
            <span className="dbw-field-row">
              <input value={filePath} onChange={(e) => setFilePath(e.target.value)} placeholder="D:\\data\\app.db" spellCheck={false} autoFocus />
              <button type="button" className="dbw-btn" disabled={picking} onClick={browseFile}>{picking ? '选择中…' : '浏览…'}</button>
            </span>
          </label>
        ) : (
          <label className="dbw-field">
            <span>{eng.serverLabel ?? '服务器名称'}</span>
            <input value={server} onChange={(e) => setServer(e.target.value)}
              placeholder={isMssql ? 'localhost 或 主机\\实例,端口' : 'localhost'} autoFocus />
          </label>
        )}
        {fileBased ? (
          <label className="dbw-field">
            <span>打开方式</span>
            <span className="dbw-field-check">
              <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
              <span>只读打开（推荐；关闭后允许写库）</span>
            </span>
          </label>
        ) : null}
        {!fileBased && eng.defaultPort != null ? (
          <label className="dbw-field">
            <span>端口（默认 {eng.defaultPort}{eng.portHint ? `；${eng.portHint}` : ''}）</span>
            <input value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder={String(eng.defaultPort)} inputMode="numeric" />
          </label>
        ) : null}
        {isMssql && (eng.authTypes?.length ?? 0) > 1 ? (
          <label className="dbw-field">
            <span>身份验证</span>
            <select value={authType} onChange={(e) => setAuthType(e.target.value)}>
              <option value="sql">SQL Server 身份验证</option>
              <option value="windows">Windows 身份验证（NTLM，需域账号密码）</option>
            </select>
          </label>
        ) : null}
        {!fileBased && (eng.authTypes?.length ?? 0) > 0 ? (
          <>
            <label className="dbw-field"><span>登录名{isMssql && authType === 'windows' ? '（域\\账号 或 填域+账号）' : ''}</span>
              <input value={user} onChange={(e) => setUser(e.target.value)}
                placeholder={isMssql && authType === 'windows' ? 'sa 或 DOMAIN\\user'
                  : { postgres: 'postgres', clickhouse: 'default', oracle: 'system', trino: 'trino' }[eng.family] ?? 'root'} /></label>
            <label className="dbw-field"><span>{secretSaved ? '密码（已加密保存，留空=沿用）' : '密码（加密保存于本机）'}</span>
              <span className="dbw-field-row">
                <input type="password" value={password} placeholder={secretSaved ? '••••••（已保存）' : undefined}
                  onChange={(e) => setPassword(e.target.value)} />
                {secretSaved ? (
                  <button type="button" className="dbw-btn" title="删除本机保险库中该档案的密码"
                    onClick={async () => { if (await onDeleteSecret?.(uid)) setPassword('') }}>清除</button>
                ) : null}
              </span></label>
            {secretSaved ? (
              <div className="dbw-field-hint">密码以 AES-256-GCM 加密保存在本机；修改服务器 / 账号 / 认证方式后需重新输入。</div>
            ) : null}
            {!vaultReady ? (
              <div className="dbw-field-hint">当前宿主尚未重启：密码仍暂存在本机浏览器存储（明文），重启 DSH 后自动迁移到加密保险库。</div>
            ) : null}
            {isMssql && authType === 'windows' ? (
              <label className="dbw-field"><span>域（账号已含 DOMAIN\\ 时可空）</span>
                <input value={domain} onChange={(e) => setDomain(e.target.value)} /></label>
            ) : null}
          </>
        ) : null}
        {eng.ssl ? (
          <label className="dbw-field">
            <span>SSL/TLS</span>
            <select value={ssl} onChange={(e) => setSsl(e.target.value)}>
              {eng.ssl.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
          </label>
        ) : null}
        {isMssql ? (
          <label className="dbw-field">
            <span>连接加密</span>
            <span className="dbw-field-check">
              <input type="checkbox" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} />
              <span>Encrypt=True（Azure SQL 必须）</span>
            </span>
          </label>
        ) : null}
        {!fileBased ? (
          <label className="dbw-field">
            <span>{eng.databaseLabel ?? `${eng.dbLabel ?? '数据库'}（可空=默认库）`}</span>
            <input value={database} onChange={(e) => setDatabase(e.target.value)}
              placeholder={isOracle ? 'ORCLPDB1 / XEPDB1' : undefined} />
          </label>
        ) : null}
        {!fileBased && isOracle ? (
          <label className="dbw-field">
            <span>连接标识</span>
            <select value={connectType} onChange={(e) => setConnectType(e.target.value)}>
              <option value="service">服务名（Service Name）</option>
              <option value="sid">SID</option>
            </select>
          </label>
        ) : null}
        {!fileBased && hasSchema ? (
          <label className="dbw-field">
            <span>{isOracle ? '架构 / 用户（可空=登录用户）' : '默认架构（可空）'}</span>
            <input value={schema} onChange={(e) => setSchema(e.target.value)}
              placeholder={isOracle ? 'SCOTT' : 'public'} />
          </label>
        ) : null}
        <label className="dbw-field">
          <span>档案名称（保存用，可空=服务器名）</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="如：生产库 / 本机开发" />
        </label>
        <label className="dbw-field">
          <span>AI 访问（跟随连接档案，跨会话生效）</span>
          <select value={aiLevel} disabled={!grant.loaded || grantBlocked || busy}
            onChange={(e) => { setAiTouched(true); setAiChoice(e.target.value); setGrantErr(''); setGrantOk('') }}>
            <option value="off">未授权（默认）— AI 无法访问本连接</option>
            <option value="read">{isMssql ? '只读 — 查询、元数据、#临时表/变量与预估计划' : '只读 — 查询、元数据、结果与预估计划'}</option>
            <option value="write">读写 — 写入仍需逐次人工审批</option>
          </select>
        </label>
        <div className={`dbw-field-hint${grantHintWarn ? ' warn' : ''}`}>{grantHint}</div>
        {result ? (
          <div className="dbw-conn-result" data-ok={result.ok ? '1' : '0'}>
            {result.ok
              ? `✓ 已连接：${result.serverName ?? (fileBased ? filePath : server)}${result.login ? ` · ${result.login}` : ''}${result.database ? ` · ${result.database}` : ''}`
                + (result.secretSaved === true ? ' · 密码已加密保存' : (result.secretSaved === false ? ' · 密码未能保存' : ''))
              : `✗ ${result.error}`}
          </div>
        ) : null}
        <div className="dbw-modal-actions">
          {profileId ? (
            <button type="button" className="dbw-btn danger" title="删除当前选中的档案"
              onClick={() => { onDeleteProfile?.(profileId); setProfileId(null); onCancel() }}>🗑 删除档案</button>
          ) : null}
          <span style={{ flex: 1 }} />
          <button type="button" className="dbw-btn" onClick={saveAs} title="把当前表单存为连接档案">💾 存为档案</button>
          <button type="button" className="dbw-btn" onClick={onCancel}>取消</button>
          <button type="submit" className="dbw-btn primary" disabled={busy || needServer}>{busy ? '连接中…' : '连接'}</button>
        </div>
      </form>
    </div>
  )
}