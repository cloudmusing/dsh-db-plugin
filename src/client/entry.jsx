// 客户端插件入口：
//   1) 右侧栏 tab（对齐原 LegacySQL 右栏工作台——与聊天并排）——主要入口；
//   2) 全屏主面板 + 侧栏图标（大屏看计划图用）——保留。
// 注册模式对齐 ui-sidebar-terminal / ui-plugin-manager。

import { useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { WorkbenchPage, DbwBoundary } from './workbench.jsx'
import { toolArgOf } from './approvaldetail.js'
import { stylesheet } from './styles.js'
import { quoteFilesToSession, quoteFilesToSessionWorkspace } from './quote.js'
import { api } from './api.js'

// （原 BoundedPage 双实例渲染已移除——工作台实例改为 apply() 内手动 createRoot 的单例，见 WorkbenchDock）

// ── 单实例 + 双停靠架构 ──
// 工作台只有一份 React 树（在 apply() 里手动 createRoot 到一个游离 div 上），
// 右栏页签和全屏主面板只是两个「停靠位」：把同一棵 DOM 树 appendChild 到当前前台容器。
// 切换入口时组件状态（结果集/编辑器/连接/滚动）全部原汁原味——不再有两实例、
// 不再有"右栏查了结果集、主面板看不到"的问题。
// React 安全性：停靠 div 不含任何 React 子节点（React 的 children 列表恒为空），
// 命令式 appendChild 进去的宿主节点不会被 React 协调删除。
// 热替换安全：window.__dbwTeardown 哨兵——rebuild 后新 apply 先卸掉旧实例的根，再建新实例。
function WorkbenchDock({ slot, onDock }) {
  const ref = useRef(null)
  useEffect(() => {
    onDock(slot, ref.current)
    return () => onDock(slot, null)
  }, [slot, onDock])
  return <div ref={ref} className="dbw-dock" style={{ height: '100%', minHeight: 0 }} />
}

// 原生审批卡的详情位（conversation.approval.detail，single 槽）：db 工具展示完整脚本，
// 其余工具沿用 chat 内建口径展示 args.command——本插件注册后内建渲染器被屏蔽，须自行兜底。
function ApprovalScript({ callId, useChat }) {
  return typeof useChat === 'function' ? <ApprovalScriptBody callId={callId} useChat={useChat} /> : null
}

function ApprovalScriptBody({ callId, useChat }) {
  const sql = useChat((snapshot) => toolArgOf(snapshot, callId, 'sql'))
  const command = useChat((snapshot) => toolArgOf(snapshot, callId, 'command'))
  if (sql) return <pre className="dbw-approval-sql">{sql}</pre>
  return command || null
}

const NS = 'dbWorkbench'
const PANEL_ID = 'db-workbench'
const TYPE_ID = 'dsh-db-plugin'
const KIND = 'db-workbench'

const zh = {
  panel: '数据库',
  guideTitle: '数据库工作台',
  guideDesc: 'SQL Server / MySQL 对象树 · SQL 编辑器 · 补全 · 结果 · 执行计划 · build v5(引用芯片)',
}
const en = {
  panel: 'Database',
  guideTitle: 'Database Workbench',
  guideDesc: 'SQL Server / MySQL object tree · SQL editor · completion · results · execution plans',
}

function DbPanelIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <ellipse cx="8" cy="3.5" rx="5.5" ry="2" stroke="currentColor" strokeWidth="1.2" />
      <path d="M2.5 3.5v9c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2v-9" stroke="currentColor" strokeWidth="1.2" />
      <path d="M2.5 8c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

export const name = 'dsh-db-plugin'
// sessions/conversation 不列入 inject（宿主版本可能未装会话 UI）：引用时用 ctx.get 懒取并降级。
// sidebarRight：右栏导航控制器（openTab 按 kind 激活页签），声明注入后方可直接使用。
export const inject = ['slots', 'locale', 'layout', 'sidebarRightTabs', 'sidebarRight']

export function apply(ctx) {
  // 全局异常哨兵（临时诊断）：任何层级的错误弹窗可见——不再"整页变白而无提示"
  let lastAlert = 0
  const shout = (msg) => {
    const now = Date.now()
    if (now - lastAlert < 4000) return
    lastAlert = now
    try { window.alert('[dsh-db-plugin] ' + msg) } catch { /* ignore */ }
    console.error('[dsh-db-plugin]', msg)
  }
  // ResizeObserver loop 是 Chromium 的良性竞态提示（不涉及任何功能错误），忽略之
  const benign = (msg) => typeof msg === 'string' && msg.includes('ResizeObserver loop')
  window.addEventListener('error', (e) => { if (!benign(e.message)) shout(`error: ${e.message}\n${e.filename ?? ''}:${e.lineno ?? ''}`) })
  window.addEventListener('unhandledrejection', (e) => { if (!benign(e.reason?.message ?? e.reason)) shout(`rejection: ${e.reason?.message ?? e.reason}`) })

  // 样式（一次性 <style>，data-plugin 标记，对齐 inspector 的 CSS 注入纪律）
  if (typeof document !== 'undefined' && !document.querySelector('style[data-plugin="dsh-db-plugin"]')) {
    const tag = document.createElement('style')
    tag.dataset.plugin = 'dsh-db-plugin'
    tag.textContent = stylesheet
    document.head.appendChild(tag)
  }

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-db-plugin: dictionaries')
  const t = ctx.locale.bind(NS)

  // 宿主原生文件夹选择（uiWorkspace 服务）：本地桌面弹系统目录对话框；宿主无此能力则
  // 抛错，由对话框内联提示（降级为手动输入路径）。取消返回 null。
  const pickDirectory = async () => {
    let uw = null
    try { uw = ctx.get('uiWorkspace') } catch { /* 宿主未装工作区 UI */ }
    if (!uw?.pickDirectory) throw new Error('当前宿主不支持文件夹选择，请直接输入路径')
    return await uw.pickDirectory()
  }

  // 调试日志（回显跳转链路）：window.__dbwOpenSelfLog + 控制台 [dsh-db-plugin echo]
  const stamp = (msg) => {
    try {
      ;(window.__dbwOpenSelfLog ??= []).push(`${new Date().toISOString()} ${msg}`)
      console.info('[dsh-db-plugin echo]', msg)
    } catch { /* ignore */ }
  }

  // 右栏导航：把本插件的工作台页签激活到右栏前台。
  // 文档口径 openTab(kind, options?)：页类型按 kind 打开，TYPE_ID 仅作兜底。
  const openSelf = () => {
    const sr = ctx.sidebarRight ?? ctx.get('sidebarRight')
    if (!sr?.openTab) { stamp(`no sidebarRight (sr=${String(sr)})`); return false }
    for (const id of [KIND, TYPE_ID]) {
      try {
        sr.openTab(id)
        stamp(`openTab('${id}') ok`)
        return true
      } catch (e) {
        stamp(`openTab('${id}') threw: ${e?.message ?? e}`)
      }
    }
    return false
  }

  // 专注模式右栏宽度占比：DSH layout 的 rightbar 只在本次运行内保留（重开 DSH 回默认 45%），
  // 这里按「右栏宽 ÷ 视口宽」自记一份，进入专注模式时按当前视口恢复。
  const FOCUS_RATIO_KEY = 'dsh-db-plugin.focusRightbarRatio.v1'
  const readFocusRatio = () => {
    try {
      const v = Number(localStorage.getItem(FOCUS_RATIO_KEY))
      return Number.isFinite(v) && v >= 0.2 && v <= 0.7 ? v : null
    } catch { return null }
  }
  // 宿主布局列的稳定标记是 data-rightbar-col（dsh-client-ui-layout ≥0.2）；
  // 旧版只有 CSS-module 类（哈希前缀随版本变，如 mP3x-q_rightbarCol），按类名后缀兜底匹配
  const RIGHTBAR_COL_SEL = '[data-rightbar-col], [class*="rightbarCol"]'
  const SIDEBAR_COL_SEL = '[data-sidebar-col], [class*="sidebarCol"]'
  const readRightbarWidth = () => {
    const w = document.querySelector(RIGHTBAR_COL_SEL)?.getBoundingClientRect().width ?? 0
    return w >= 300 ? Math.round(w) : 0
  }
  const rememberFocusRatio = () => {
    // 只记「会话 + 工作台」布局下的宽度（三栏/仅工作台时右栏宽度是另一套语义）
    if (readLayoutMode() !== 'chat-workbench') return
    const w = readRightbarWidth()
    const vw = window.innerWidth || 0
    if (!w || vw < 300) return
    const ratio = w / vw
    if (ratio < 0.2 || ratio > 0.7) return
    try { localStorage.setItem(FOCUS_RATIO_KEY, String(ratio)) } catch { /* 忽略 */ }
  }
  const applyFocusRatio = () => {
    const ratio = readFocusRatio()
    if (ratio === null) return
    let lay = null
    try { lay = ctx.layout ?? ctx.get('layout') } catch { /* ignore */ }
    // setRightbar 不在 layout 控制器的公开方法里，但挂在实例的 panels（store actions）上；
    // 失效时静默降级为 DSH 默认宽度。
    try {
      lay?.panels?.setRightbar?.(Math.round((window.innerWidth || 0) * ratio))
    } catch (e) { stamp(`setRightbar failed: ${e?.message ?? e}`) }
  }

  // ── 布局预设：悬停按钮弹下拉，由用户直接选三种布局之一（取代原二态专注开关）──
  //   chat-workbench  会话 + 数据库工作台（收起会话列表，右栏按记忆占比）
  //   three-col       会话列表 + 会话 + 数据库工作台
  //   workbench       仅数据库工作台（主面板全宽，左栏收起、右栏关闭）
  // 判定以「当前布局」为准而不是靠开关状态：外部手动改过栏位也能正确回显。
  let preFocus = null        // 最近一次看到的展开宽度，供三栏布局恢复
  let layoutToken = 0
  let layoutTimer = null
  const readSidebarCollapsed = () => !!document.querySelector('[data-sidebar-collapsed]')
  const readSidebarWidth = () => {
    const w = document.querySelector(SIDEBAR_COL_SEL)?.getBoundingClientRect().width ?? 0
    return w >= 264 ? Math.round(w) : 0
  }
  const colHasWorkbench = (sel) => {
    const col = document.querySelector(sel)
    if (!col) return false
    return [...col.querySelectorAll('.dbw-root')].some((r) => r.getBoundingClientRect().width >= 300)
  }
  // 右栏关闭时 keepMounted 的工作台仍在 DOM 里报宽度，必须同时看右栏列宽
  const rightbarHasWorkbench = () => readRightbarWidth() > 0 && colHasWorkbench(RIGHTBAR_COL_SEL)
  // 主面板的工作台在右栏列之外（按「不在右栏里的可见工作台」判定）
  const mainHasWorkbench = () => [...document.querySelectorAll('.dbw-root')]
    .some((r) => r.getBoundingClientRect().width >= 300 && !r.closest(RIGHTBAR_COL_SEL))
  const readLayoutMode = () => {
    if (rightbarHasWorkbench()) return readSidebarCollapsed() ? 'chat-workbench' : 'three-col'
    return mainHasWorkbench() ? 'workbench' : null
  }
  // 收左栏：setSidebar(0) 会被 clamp 到 264 不算收起，只能用 toggleSidebar（开关），按 DOM 属性定方向
  const toggleSidebarTo = (lay, collapsed) => {
    if (readSidebarCollapsed() === collapsed) return
    try { lay?.toggleSidebar?.() } catch { /* ignore */ }
  }
  // 展开只用 setSidebar：收起态下再追一次 toggleSidebar 会按尚未渲染的旧 DOM 判向，把刚展开的又收回去。
  const expandSidebar = (lay) => {
    const target = preFocus?.sidebarW || 280
    if (lay?.panels?.setSidebar) { try { lay.panels.setSidebar(target) } catch { /* ignore */ } }
    else toggleSidebarTo(lay, false)
  }
  const closeRightbarPanel = (lay) => {
    try { (lay?.panels?.closeRightbar ?? lay?.closeRightbar)?.() } catch { /* ignore */ }
  }
  const rememberExpanded = () => {
    const sw = readSidebarWidth()
    const rw = readRightbarWidth()
    preFocus = { sidebarW: sw || preFocus?.sidebarW || 0, rightbarW: rw || preFocus?.rightbarW || 0 }
  }
  const applyLayout = (mode) => {
    if (mode !== 'chat-workbench' && mode !== 'three-col' && mode !== 'workbench') return null
    let lay = null
    try { lay = ctx.layout ?? ctx.get('layout') } catch { /* ignore */ }
    const token = ++layoutToken
    if (layoutTimer) { clearTimeout(layoutTimer); layoutTimer = null }
    // 窄窗（<1024）下宿主把左栏收成图标条，data-sidebar-collapsed 不再是可靠状态源
    const narrow = (window.innerWidth || 0) < 1024
    // 只把「三栏布局下的宽度」记作基准；专注/仅工作台下的宽度不是三栏语义，不能污染基准
    if (readLayoutMode() === 'three-col') rememberExpanded()
    if (mode === 'chat-workbench') {
      if (lay?.selectPanel) { try { lay.selectPanel(null) } catch { /* ignore */ } }   // 主区回聊天
      toggleSidebarTo(lay, true)
      openSelf()
      applyFocusRatio()
    } else if (mode === 'three-col') {
      if (lay?.selectPanel) { try { lay.selectPanel(null) } catch { /* ignore */ } }
      if (readSidebarCollapsed()) expandSidebar(lay)
      openSelf()
      try { lay?.panels?.setRightbar?.(preFocus?.rightbarW || Math.round((window.innerWidth || 0) * 0.45)) } catch { /* ignore */ }
    } else {
      try { lay?.selectPanel?.(PANEL_ID) } catch { /* ignore */ }
      toggleSidebarTo(lay, true)
      closeRightbarPanel(lay)
    }
    stamp(`layout → ${mode}`)
    // 宿主渲染异步：下一拍复核一次，缺哪块补哪块
    layoutTimer = setTimeout(() => {
      if (token !== layoutToken) return
      if (mode === 'chat-workbench') {
        if (!narrow && !readSidebarCollapsed()) toggleSidebarTo(lay, true)
        if (!rightbarHasWorkbench()) openSelf()
      } else if (mode === 'three-col') {
        if (readSidebarCollapsed()) expandSidebar(lay)
        // 右栏关着时 openTab 会先按宿主默认宽打开，覆盖掉前面的 setRightbar——这里补一次目标宽度
        const target = preFocus?.rightbarW || Math.round((window.innerWidth || 0) * 0.45)
        if (Math.abs(readRightbarWidth() - target) > 8) {
          try { lay?.panels?.setRightbar?.(target) } catch { /* ignore */ }
        }
        if (!rightbarHasWorkbench()) openSelf()
      } else {
        if (!narrow && !readSidebarCollapsed()) toggleSidebarTo(lay, true)
        if (readRightbarWidth() > 0) closeRightbarPanel(lay)
        if (!mainHasWorkbench()) { try { lay?.selectPanel?.(PANEL_ID) } catch { /* ignore */ } }
      }
    }, 220)
    return mode
  }
  const layoutMenu = { apply: applyLayout, read: readLayoutMode }

  // ── 工作台单例：一份 React 树，多个停靠位 ──
  // 右栏页签是会话作用域：宿主切会话时旧面板不卸载只隐藏（每会话一个容器并存），
  // 所以停靠位按 slot 各存一个集合，且「是否可见」（有实际宽度）才是停靠依据——
  // 挂载状态不等于前台。没有可见停靠位时停到游离 parkEl（组件树保活不断连）。
  const wbDocks = { right: new Set(), main: new Set() }
  const parkEl = typeof document !== 'undefined' ? document.createElement('div') : null
  let wbHostEl = null
  let wbReactRoot = null
  const dockUsable = (el) => {
    // 可见性交给浏览器判定：checkVisibility 覆盖 display:none / visibility:hidden /
    // opacity:0 / content-visibility 全部隐藏方式；再要求有实际布局宽度。
    // （宽度 alone 不可靠：宿主隐藏面板未必是 display:none，宽度判据会把隐藏面板误判为前台）
    try {
      if (!el?.isConnected) return false
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
      return el.getBoundingClientRect().width >= 100
    } catch { return false }
  }
  const attachWorkbench = () => {
    if (!wbHostEl) return
    const visible = (slot) => [...wbDocks[slot]].filter(dockUsable)
    const cur = wbHostEl.parentElement
    let target
    if (cur && cur !== parkEl && dockUsable(cur)) {
      target = cur                                   // 当前位仍在前台 → 不动（避免无谓搬家/测量抖动）
    } else {
      const rights = visible('right')
      target = visible('main')[0] ?? rights[rights.length - 1] ?? parkEl   // 右栏取最新注册的可见位（=最近会话）
    }
    if (wbHostEl.parentElement !== target) {
      target.appendChild(wbHostEl)
      const where = target === parkEl ? 'park(保活)' : (wbDocks.main.has(target) ? 'main panel' : `right tab#${[...wbDocks.right].indexOf(target) + 1}`)
      stamp(`workbench docked → ${where}`)
      if (target !== parkEl) { nudgeMeasure(); restoreScrolls() }
    }
  }
  // ── 滚动位置记忆：搬家链路上真正致盲的是 scrollTop 钳制——旧面板隐藏瞬间滚动容器
  // 高度变 0，浏览器把真实 scrollTop 清零；而虚拟滚动 React 状态里的 scrollTop 还是
  // 旧值，行窗口按旧偏移渲染到视口外（DOM 有行、肉眼空白），滚动一下才"归位"。
  // 口径：wbHostEl 上挂捕获态 scroll 监听（scroll 不冒泡但捕获可达），记住每个滚动
  // 容器可见时的最后位置；搬家落地后把被钳零的容器恢复到记忆位置，并派发 scroll
  // 事件让 React 状态（onScroll 处理器）同步——滚动位置原汁原味跨会话保留。
  const scrollMem = new Map()   // el -> 可见期间最后 scrollTop
  const onScrollCapture = (e) => {
    const t = e.target
    if (t instanceof Element && t.scrollHeight > t.clientHeight + 1) scrollMem.set(t, t.scrollTop)
  }
  const restoreScrolls = () => {
    requestAnimationFrame(() => {
      for (const [el, st] of scrollMem) {
        if (!el.isConnected) { scrollMem.delete(el); continue }
        // 只修"被钳零"的：真实位置归零且此前有滚动记录；恢复后派发 scroll 同步 React 状态
        if (st > 0 && el.scrollTop === 0 && el.scrollHeight > el.clientHeight + 1) {
          el.scrollTop = st
          el.dispatchEvent(new Event('scroll'))
        }
      }
    })
  }
  // 搬家后强制重新测量：结果网格等虚拟滚动的可见窗口依赖 ResizeObserver 交付的容器尺寸，
  // 搬家瞬间若尺寸无变化（或测量落在隐藏/过渡帧），viewH 可能停留在 0 → 行窗口为空（白屏，
  // 滚动一下才恢复）。1px 抖动让 RO 下一帧必然交付真实尺寸，行窗口即刻重算。
  const nudgeMeasure = () => {
    requestAnimationFrame(() => {
      if (!wbHostEl || !wbHostEl.isConnected) return
      wbHostEl.style.height = 'calc(100% - 1px)'
      requestAnimationFrame(() => { try { if (wbHostEl) wbHostEl.style.height = '100%' } catch { /* ignore */ } })
    })
  }
  // 诊断探针：控制台执行 __dbwDebugDocks() 可看每个停靠位的可见性判定与当前停靠位置
  window.__dbwDebugDocks = () => ({
    dockedAt: wbHostEl?.parentElement === parkEl ? 'park(保活)' : (wbDocks.main.has(wbHostEl?.parentElement) ? 'main' : (wbDocks.right.has(wbHostEl?.parentElement) ? `right#${[...wbDocks.right].indexOf(wbHostEl?.parentElement) + 1}` : String(wbHostEl?.parentElement?.className ?? 'none'))),
    right: [...wbDocks.right].map((el, i) => ({
      idx: i + 1,
      connected: el.isConnected,
      checkVisibility: typeof el.checkVisibility === 'function' ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : null,
      width: Math.round(el.getBoundingClientRect().width),
      usable: dockUsable(el),
    })),
    main: [...wbDocks.main].map((el, i) => ({ idx: i + 1, connected: el.isConnected, usable: dockUsable(el) })),
  })
  const onDock = (slot, el) => {
    if (el) {
      wbDocks[slot].add(el)
    } else {
      wbDocks[slot].delete(el)
    }
    ensureWorkbenchInstance()
    attachWorkbench()
  }
  // 可见性变化（切会话/收右栏/开主面板）大多不经过挂载回调，300ms 轮询兜底重停靠；
  // parentElement 已相同时零动作，开销可忽略。
  const dockTimer = setInterval(attachWorkbench, 300)
  ctx.effect(() => () => clearInterval(dockTimer), 'dsh-db-plugin: dock visibility watcher')
  const ensureWorkbenchInstance = () => {
    if (wbReactRoot) return
    // 热替换防重：rebuild 后新 apply 先拆旧实例（旧闭包的根），避免双实例双高亮复发
    try { window.__dbwTeardown?.() } catch { /* ignore */ }
    wbHostEl = document.createElement('div')
    wbHostEl.style.cssText = 'height:100%;min-height:0'
    wbHostEl.addEventListener('scroll', onScrollCapture, true)   // scroll 不冒泡，捕获态才能收到后代滚动
    wbReactRoot = createRoot(wbHostEl)
    wbReactRoot.render(
      <DbwBoundary label="工作台面板">
        <WorkbenchPage quoteFiles={quoteFiles} pickDirectory={pickDirectory} openSelf={openSelf} layoutMenu={layoutMenu} />
      </DbwBoundary>
    )
    window.__dbwTeardown = () => {
      try { clearInterval(dockTimer) } catch { /* ignore */ }
      try { wbHostEl?.removeEventListener('scroll', onScrollCapture, true) } catch { /* ignore */ }
      try { wbReactRoot?.unmount() } catch { /* ignore */ }
      try { wbHostEl?.remove() } catch { /* ignore */ }
      scrollMem.clear()
      wbReactRoot = null
      wbHostEl = null
    }
    attachWorkbench()
  }

  // 只记住「拖动右栏分隔条」结束后的宽度，普通点击不覆盖：
  // 左栏展开时右栏会被网格挤窄，随手量宽会把用户设定的占比记坏。
  // 关闭窗口时兜底记一次当前值。
  ctx.effect(() => {
    const onPointerUp = (e) => {
      const t = e.target
      if (!(t instanceof Element) || !t.closest('[data-side="rightbar"]')) return
      requestAnimationFrame(() => rememberFocusRatio())   // 等拖动结果落到 DOM 再量
    }
    const save = () => rememberFocusRatio()
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pagehide', save)
    }
  }, 'dsh-db-plugin: remember focus width')

  // 全局回显信号轮询（1s，与工作台组件是否挂载无关）：
  // AI 执行回显入队后，无论用户当前停在哪个页签，都把工作台带到右栏前台。
  let lastEchoSeen = null
  const pollEchoSignal = async () => {
    let data
    try {
      data = await api.echoSignal()
    } catch (e) {
      if (!pollEchoSignal._errNoted) { pollEchoSignal._errNoted = e?.message ?? String(e); stamp(`echo-signal fetch failed: ${pollEchoSignal._errNoted}`) }
      return
    }
    if (pollEchoSignal._errNoted) { stamp(`echo-signal recovered (was: ${pollEchoSignal._errNoted})`); pollEchoSignal._errNoted = null }
    const at = Number(data?.at) || 0
    // null=未初始化；0 是合法水位（host 重启后尚无回显），不能用 0 兼作未初始化标记
    if (lastEchoSeen === null) {
      lastEchoSeen = at
      stamp(`watermark init at=${at}`)
      return
    }
    if (at > lastEchoSeen) {
      lastEchoSeen = at
      stamp(`signal at=${at} → openSelf`)
      openSelf()
    }
  }
  ctx.effect(() => {
    pollEchoSignal()
    const timer = setInterval(pollEchoSignal, 1000)
    return () => clearInterval(timer)
  }, 'dsh-db-plugin: echo signal poller')

  // ── 跨会话一致性 ──
  // 宿主右栏的已开页签/活动页签按会话各存一份（dsh-client-ui-sidebar-right：
  // sidebar.right.pane.tab scope:'session' + 每会话持久化 store）——切到一个从没开过
  // 数据库页签的会话，右栏就是空的。宿主没有「布局跨会话共享」的开关，这里做镜像：
  // uiSession.adapter.current.subscribe 在 React 渲染前回调（宿主同款口径），
  // 切走前工作台可见 → 渲染落定后新会话里还没回来 → openSelf() 补开。
  // openTab 结果按会话持久化，每个会话补过一次后即自洽；用户显式关掉后不复活。
  try {
    const current = ctx.get('uiSession')?.adapter?.current
    if (typeof current?.subscribe === 'function') {
      ctx.effect(() => {
        let timer = null
        const sync = () => {
          const wasVisible = rightbarHasWorkbench()
          if (timer) { clearTimeout(timer); timer = null }
          timer = setTimeout(() => {
            timer = null
            if (wasVisible && !rightbarHasWorkbench()) {
              stamp('session switched with workbench visible → openSelf')
              openSelf()
            }
          }, 240)   // 与 applyLayout 复核同拍：等宿主按新会话 store 渲染完
        }
        const unsubscribe = current.subscribe(sync)
        sync()
        return () => { unsubscribe(); if (timer) clearTimeout(timer) }
      }, 'dsh-db-plugin: workbench session continuity')
    }
  } catch { /* 宿主未装 uiSession（无右栏 UI），降级为不镜像 */ }

  // ── 右侧栏 tab 类型 + 正文（与聊天并排的主入口）──
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TYPE_ID,
    kind: KIND,
    priority: 'extension',
    // 后台保持挂载：切到其他页签时工作台仍存活（轮询不中断），
    // AI 执行回显到达时才能立即 openSelf 跳转前台并渲染结果
    keepMounted: true,
    title: () => t('panel'),
    guide: [{
      id: 'db',
      order: 30,
      title: () => t('guideTitle'),
      description: () => t('guideDesc'),
      icon: DbPanelIcon,
    }],
  }), 'dsh-db-plugin: right tab type')

  // 引用通道统一为单实例口径：记录最近一次右栏 inject 的会话，引用时按它落点。
  let currentQuoteSession = null
  const quoteFiles = async (files) => {
    const ws = await quoteFilesToSessionWorkspace(ctx, currentQuoteSession, files)
      .catch((e) => ({ ok: false, message: '引用失败: ' + (e?.message ?? e) }))
    if (ws.ok) return ws
    const fb = quoteFilesToSession(ctx, currentQuoteSession, files)
    if (fb.ok) return { ...fb, via: 'attachment', detail: ws.message }
    return { ...fb, message: fb.message || ws.message }
  }
  // 右栏 tab 是会话作用域：inject 收到 sessionId，引用直接落到该会话输入框。
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: TYPE_ID,
    locale: NS,
    inject: (sessionId) => {
      currentQuoteSession = sessionId
      return { pickDirectory, openSelf, layoutMenu }
    },
  }, (props) => <WorkbenchDock slot="right" onDock={onDock} {...props} />)), 'dsh-db-plugin: right tab body')

  // ── 全屏主面板 + 左侧栏图标：主面板是同一棵工作台树的第二个停靠位（谁在前台停谁）──
  ctx.effect(() => ctx.slots.inject('main', function* () {
    yield ctx.slots.register({
      name: 'main',
      key: PANEL_ID,
      locale: NS,
      inject: () => ({ pickDirectory, openSelf, layoutMenu }),
    }, (props) => <WorkbenchDock slot="main" onDock={onDock} {...props} />)
  }), 'dsh-db-plugin: main panel')

  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 80,
    label: () => t('panel'),
    locale: NS,
  }, DbPanelIcon)), 'dsh-db-plugin: sidebar entry')

  // 原生审批卡（db_execute 等）在 headline 下追加请求脚本，批准前无需另开面板核对。
  // single 槽要求优先级唯一（内建 chat 渲染器用默认 0），显式 -1 遮蔽且不触发注册冲突。
  ctx.effect(() => ctx.slots.inject('conversation.approval.detail', () => ctx.slots.register({
    name: 'conversation.approval.detail',
    priority: -1,
  }, ApprovalScript)), 'dsh-db-plugin: approval script detail')
}
