// 左栏：SQL SERVER 连接面板（对齐原 SqlServerTree 形态）：
//   头行「SQL SERVER」+ 刷新/新增连接/打开文件/折叠 图标组
//   服务器列表（连接档案）→ 展开拉库列表 → 库展开拉对象 → 对象展开拉列（双击插入编辑器）
//   底部：执行历史（✓/✗ + 时间 + SQL 摘要 + 清空）与 设置。
// 浏览连接独立于页签连接（tabId = browse:<profileId>，宿主按页签持连接——同原「档案→浏览连接」）。

import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api.js'
import { flattenTree, ROW_H, OVERSCAN } from './treemodel.js'
import { ENGINES, engineOf } from './engines.js'
import { ContextMenu, contextPoint } from './contextmenu.jsx'
import { ConfirmDialog } from './dialog.jsx'
import { copyText } from './clipboard.js'
import { IconRefresh, IconAddConnection, IconFolder, IconSidebar, IconTrash, IconChevronDown, IconChevronRight } from './icons.jsx'
import {
  IconMssqlServer, IconMssqlDatabase, IconMssqlFolder,
  IconMssqlTable, IconMssqlView, IconMssqlProcedure, IconMssqlFunction,
  IconMssqlTvf, IconMssqlSynonym, IconMssqlColumn, IconMssqlKey,
} from './objectIcons.jsx'

const KIND_ICON = {
  table: IconMssqlTable,
  view: IconMssqlView,
  matview: IconMssqlView,
  sequence: IconMssqlKey,
  proc: IconMssqlProcedure,
  func: IconMssqlFunction,
  tvf: IconMssqlTvf,
  synonym: IconMssqlSynonym,
}

const INDENT = 6
const rowIndent = (depth) => ({ paddingLeft: 8 + (depth ?? 0) * INDENT })

// 浏览连接参数：Oracle 的 database 槽位是服务名（连接不可变），树上的“库”是 owner——换 owner 只改 schema；
// 其余引擎常规切库（Trino 的库=CataLog，SQLite/ClickHouse 同理走 database 槽位）。
function browseArgs(p, db) {
  if (ENGINES[engineOf(p)].dbIsOwner) return { ...p, schema: db || p.schema }
  return { ...p, database: db }
}
function rootArgs(p) {
  return ENGINES[engineOf(p)].dbIsOwner ? { ...p } : { ...p, database: undefined }
}
// 新建查询的“库”槽：Oracle 传架构（owner），其余传档案 database
function queryDbOf(p) {
  return ENGINES[engineOf(p)].dbIsOwner ? (p.schema ?? null) : (p.database || null)
}

export function ConnectionPanel({ profiles, onInsertText, onAddConnection, onOpenFile, onCollapse, onOpenSettings,
  onEditConnection, onNewQuery, onRemoveConnection, history, onClearHistory, refreshSeq }) {
  const [expanded, setExpanded] = useState(() => new Set())
  const [databases, setDatabases] = useState(() => (new Map()))   // profileId → [db]
  const [curDbs, setCurDbs] = useState(() => (new Map()))         // profileId → 浏览连接实际所在库（PG 跨库策略用）
  const [objects, setObjects] = useState(() => (new Map()))       // "id|db" → objects
  const [columns, setColumns] = useState(() => (new Map()))       // "id|db|schema.table" → cols
  const [error, setError] = useState(() => (new Map()))           // key → msg
  const [filter, setFilter] = useState('')
  const [menu, setMenu] = useState(null)                          // {x, y, items}
  const [removing, setRemoving] = useState(null)                  // 待确认移除的档案（桌面 webview 无 window.confirm）
  const [notice, setNotice] = useState(null)                      // {text, kind}
  const [selectedId, setSelectedId] = useState(null)              // 当前选中行 key
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(480)
  const [sbHot, setSbHot] = useState(false)                       // 指针在右侧滚动条条带内
  const [sbDrag, setSbDrag] = useState(false)
  const noticeTimer = useRef(null)
  const bodyRef = useRef(null)
  const sbDragRef = useRef(null)

  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current) }, [])

  useEffect(() => {
    const el = bodyRef.current
    if (!el) return undefined
    const measure = () => setViewH(el.clientHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const showNotice = (text, kind = 'info') => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    setNotice({ text, kind })
    noticeTimer.current = setTimeout(() => setNotice(null), 3200)
  }

  const toggle = (key) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key); else next.add(key)
      return next
    })
  }

  // 展开服务器：确保浏览连接（默认库）→ 拉库列表
  const expandServer = async (p) => {
    const key = `srv:${p.id}`
    if (expanded.has(key)) { toggle(key); return }
    const firstLoad = !databases.get(p.id)
    const dbsKey = `dbs:${p.id}`
    toggle(key)
    if (firstLoad) {
      // 首次连接铺开“数据库”文件夹（对齐 VS Code：连接即见库列表）
      setExpanded((prev) => new Set(prev).add(dbsKey))
      const bid = `browse:${p.id}`
      try {
        const r0 = await api.connect(bid, rootArgs(p))
        // PG 跨库策略：记连接实际所在库，树上其它库渲染提示行（单连接只见本库）
        if (r0?.currentDb) setCurDbs((prev) => new Map(prev).set(p.id, r0.currentDb))
        const r = await api.databases(bid)
        setDatabases((prev) => new Map(prev).set(p.id, r.databases ?? []))
        setError((prev) => { const n = new Map(prev); n.delete(dbsKey); return n })
      } catch (e) {
        setError((prev) => new Map(prev).set(dbsKey, e.message))
      }
    }
  }

  // 展开库：浏览连接切库 → 拉对象
  const expandDb = async (p, db) => {
    const key = `db:${p.id}:${db}`
    const okey = `${p.id}|${db}`
    if (expanded.has(key)) { toggle(key); return }
    toggle(key)
    if (!objects.get(okey)) {
      const bid = `browse:${p.id}`
      try {
        await api.connect(bid, browseArgs(p, db))
        const r = await api.objects(bid, db)
        setObjects((prev) => new Map(prev).set(okey, r.objects ?? []))
        setError((prev) => { const n = new Map(prev); n.delete(key); return n })
      } catch (e) {
        setError((prev) => new Map(prev).set(key, e.message))
      }
    }
  }

  // 展开对象：拉列
  const expandObj = async (p, db, schema, table) => {
    const key = `obj:${p.id}:${db}:${schema}.${table}`
    const ckey = `${p.id}|${db}|${schema}.${table}`
    if (expanded.has(key)) { toggle(key); return }
    toggle(key)
    if (!columns.has(ckey)) {
      try {
        const r = await api.columns(`browse:${p.id}`, schema, table, db)
        setColumns((prev) => new Map(prev).set(ckey, r.columns ?? []))
      } catch {
        setColumns((prev) => new Map(prev).set(ckey, []))
      }
    }
  }

  // ── 右键动作 ──
  const openMenu = (e, items) => {
    e.preventDefault()
    e.stopPropagation()
    const { x, y } = contextPoint(e, e.currentTarget)
    setMenu({ x, y, items })
  }

  const scriptToTab = async (p, db, schema, name, kind, mode) => {
    try {
      const r = await api.script(`browse:${p.id}`, db, schema, name, kind, mode)
      if (!r?.text) throw new Error('未生成脚本。')
      onNewQuery?.(p, db, r.text)
    } catch (e) {
      showNotice(`生成脚本失败：${e.message}`, 'error')
    }
  }

  const copyAndNotify = async (text, label) => {
    try {
      await copyText(text)
      // 连接字符串含凭据，提示里不回显内容
      showNotice(label === '连接字符串' ? '已复制连接字符串' : `已复制${label}：${String(text).slice(0, 80)}`)
    } catch (e) {
      showNotice(`复制失败：${e.message}`, 'error')
    }
  }

  const forgetProfile = (p) => {
    setDatabases((prev) => { const n = new Map(prev); n.delete(p.id); return n })
    setObjects((prev) => new Map([...prev].filter(([k]) => !k.startsWith(`${p.id}|`))))
    setColumns((prev) => new Map([...prev].filter(([k]) => !k.startsWith(`${p.id}|`))))
    setExpanded((prev) => new Set([...prev].filter((k) => !belongsToProfile(k, p.id))))
    setError((prev) => {
      const n = new Map(prev)
      for (const k of [...n.keys()]) if (belongsToProfile(k, p.id)) n.delete(k)
      return n
    })
  }

  const disconnectServer = async (p) => {
    try { await api.disconnect(`browse:${p.id}`) } catch { /* 已断开 */ }
    forgetProfile(p)
    showNotice('已断开连接')
  }

  const removeServer = (p) => setRemoving(p)
  const doRemoveServer = () => {
    const p = removing
    setRemoving(null)
    if (!p) return
    onRemoveConnection?.(p.id)
    forgetProfile(p)
    showNotice('已移除连接')
  }

  const refreshServer = async (p) => {
    const bid = `browse:${p.id}`
    const key = `dbs:${p.id}`
    try {
      await api.connect(bid, rootArgs(p))
      await api.refreshCatalog(bid)
      const r = await api.databases(bid)
      setDatabases((prev) => new Map(prev).set(p.id, r.databases ?? []))
      setError((prev) => { const n = new Map(prev); n.delete(key); return n })
      showNotice('已刷新数据库列表')
    } catch (e) {
      setError((prev) => new Map(prev).set(key, e.message))
      showNotice(`刷新失败：${e.message}`, 'error')
    }
  }

  const refreshObjects = async (p, db) => {
    const bid = `browse:${p.id}`
    const okey = `${p.id}|${db}`
    const key = `db:${p.id}:${db}`
    try {
      await api.connect(bid, browseArgs(p, db))
      await api.refreshCatalog(bid)
      const r = await api.objects(bid, db)
      setObjects((prev) => new Map(prev).set(okey, r.objects ?? []))
      setColumns((prev) => new Map([...prev].filter(([k]) => !k.startsWith(`${okey}|`))))
      setExpanded((prev) => new Set([...prev].filter((k) => !k.startsWith(`obj:${p.id}:${db}:`))))
      setError((prev) => { const n = new Map(prev); n.delete(key); return n })
      showNotice('已刷新对象列表')
    } catch (e) {
      setError((prev) => new Map(prev).set(key, e.message))
      showNotice(`刷新失败：${e.message}`, 'error')
    }
  }

  const refreshColumns = async (p, db, schema, name) => {
    const ckey = `${p.id}|${db}|${schema}.${name}`
    try {
      await api.refreshCatalog(`browse:${p.id}`)
      const r = await api.columns(`browse:${p.id}`, schema, name, db)
      setColumns((prev) => new Map(prev).set(ckey, r.columns ?? []))
      showNotice('已刷新列')
    } catch (e) {
      showNotice(`刷新失败：${e.message}`, 'error')
    }
  }

  // 前 1000 行模板按引擎（TOP/ROWNUM vs LIMIT；引用符 [] / 反引号 / 双引号；Trino 需三段名）
  const top1000 = (p, db, schema, name) => ENGINES[engineOf(p)].top1000(schema, name, db)

  const serverMenu = (p) => [
    { label: '新建查询', onClick: () => onNewQuery?.(p, queryDbOf(p), '') },
    { sep: true },
    { label: '编辑连接…', onClick: () => onEditConnection?.(p) },
    { label: '断开连接', onClick: () => disconnectServer(p) },
    { label: '移除连接', onClick: () => removeServer(p) },
    { sep: true },
    { label: '复制连接字符串', onClick: () => copyAndNotify(connectionString(p), '连接字符串') },
    { label: '刷新', onClick: () => refreshServer(p) },
  ]

  const dbMenu = (p, db) => [
    { label: '新建查询', onClick: () => onNewQuery?.(p, db, '') },
    { sep: true },
    { label: '复制名称', onClick: () => copyAndNotify(db, '名称') },
    { label: '刷新', onClick: () => refreshObjects(p, db) },
  ]

  const folderMenu = (p) => [
    { label: '刷新', onClick: () => refreshServer(p) },
  ]

  const groupMenu = (p, db) => [
    { label: '刷新', onClick: () => refreshObjects(p, db) },
  ]

  const objectMenu = (p, db, schema, o) => {
    const label = ENGINES[engineOf(p)].objectLabel(o)   // mysql 不带库前缀（树已在库层）
    const copy = { label: '复制名称', onClick: () => copyAndNotify(label, '名称') }
    const refresh = { label: '刷新', onClick: () => refreshColumns(p, db, schema, o.name) }
    const script = (mode) => () => scriptToTab(p, db, schema, o.name, o.kind, mode)
    if (o.kind === 'table') {
      return [
        { label: '新建查询', onClick: () => onNewQuery?.(p, db, '') },
        { label: '选择前 1000 行', onClick: () => onNewQuery?.(p, db, top1000(p, db, schema, o.name)) },
        { sep: true },
        { label: '编写为 CREATE', onClick: script('create') },
        { label: '编写为 DROP', onClick: script('drop') },
        { sep: true }, copy, refresh,
      ]
    }
    if (o.kind === 'view') {
      return [
        { label: '选择前 1000 行', onClick: () => onNewQuery?.(p, db, top1000(p, db, schema, o.name)) },
        { sep: true },
        { label: '编写为 CREATE', onClick: script('create') },
        { label: '编写为 ALTER', onClick: script('alter') },
        { label: '编写为 DROP', onClick: script('drop') },
        { sep: true }, copy, refresh,
      ]
    }
    if (o.kind === 'proc') {
      return [
        { label: '编写为 CREATE', onClick: script('create') },
        { label: '编写为 ALTER', onClick: script('alter') },
        { label: '编写为 EXECUTE', onClick: script('execute') },
        { label: '编写为 DROP', onClick: script('drop') },
        { sep: true }, copy, refresh,
      ]
    }
    if (o.kind === 'func' || o.kind === 'tvf') {
      return [
        { label: '编写为 CREATE', onClick: script('create') },
        { label: '编写为 ALTER', onClick: script('alter') },
        { label: '编写为 DROP', onClick: script('drop') },
        { sep: true }, copy, refresh,
      ]
    }
    // synonym 等：仅复制/刷新（对齐扩展）
    return [copy, refresh]
  }

  const columnMenu = (p, db, schema, table, c) => [
    { label: '复制名称', onClick: () => copyAndNotify(c.name, '名称') },
    { label: '刷新', onClick: () => refreshColumns(p, db, schema, table) },
  ]

  // ── 扁平化行 + 虚拟滚动：只渲染视口内的行（万级对象不卡）──
  const rows = useMemo(
    () => flattenTree({ profiles, expanded, databases, objects, columns, error, filter, currentDbs: curDbs }),
    [profiles, expanded, databases, objects, columns, error, filter, curDbs],
  )
  const totalH = rows.length * ROW_H
  const top = Math.min(scrollTop, Math.max(0, totalH - viewH))
  const start = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN)
  const end = Math.min(rows.length, Math.ceil((top + viewH) / ROW_H) + OVERSCAN)
  const visibleRows = rows.slice(start, end)

  // ── 覆盖式滚动条：平时连轨道一起隐形，指针移到右缘才浮出（VS Code MSSQL 同款）──
  const contentH = totalH + 8                 // tree-body 上下各 4px padding
  const canScroll = contentH > viewH + 1
  const trackH = Math.max(0, viewH - 8)
  const thumbH = canScroll ? Math.min(trackH, Math.max(24, Math.round(trackH * viewH / contentH))) : 0
  const maxScroll = Math.max(1, contentH - viewH)
  const thumbTop = 4 + Math.min(1, Math.max(0, scrollTop) / maxScroll) * Math.max(0, trackH - thumbH)
  const sbVisible = canScroll && (sbHot || sbDrag)

  const onTreeMouseMove = (e) => {
    const right = e.currentTarget.getBoundingClientRect().right
    setSbHot(e.clientX >= right - 18)
  }
  const onTreeMouseLeave = () => { if (!sbDragRef.current) setSbHot(false) }
  const onThumbDown = (e) => {
    e.preventDefault()
    const el = bodyRef.current
    if (!el) return
    sbDragRef.current = { y: e.clientY, scroll: el.scrollTop, ratio: maxScroll / Math.max(1, trackH - thumbH) }
    setSbDrag(true)
    const move = (ev) => { el.scrollTop = sbDragRef.current.scroll + (ev.clientY - sbDragRef.current.y) * sbDragRef.current.ratio }
    const up = () => {
      sbDragRef.current = null
      setSbDrag(false)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const renderRow = (row) => {
    if (row.type === 'hint') {
      return <div className="dbw-hint-row" style={rowIndent(row.depth)} data-kind={row.error ? 'error' : undefined} title={row.text}>{row.text}</div>
    }
    const sel = selectedId === row.key ? '1' : undefined
    if (row.type === 'server') {
      const p = row.profile
      return (
        <div className="dbw-node server">
          <div className="dbw-row" data-selected={sel} style={rowIndent(row.depth)}
            onClick={() => { setSelectedId(row.key); expandServer(p) }}
            onContextMenu={(e) => { setSelectedId(row.key); openMenu(e, serverMenu(p)) }}
            title="展开：数据库；右键：连接操作">
            <span className="dbw-tw">{expanded.has(row.key) ? <IconChevronDown /> : <IconChevronRight />}</span>
            <span className="dbw-ic"><IconMssqlServer /></span>
            <span className="dbw-srvname" title={p.server}>{p.name || p.server}</span>
          </div>
        </div>
      )
    }
    if (row.type === 'dbfolder' || row.type === 'sysdbfolder') {
      const { profile: p } = row
      const eng = ENGINES[engineOf(p)]
      const label = row.type === 'dbfolder' ? eng.dbLabel : (eng.dbIsOwner ? '系统架构' : '系统数据库')
      return (
        <div className="dbw-node folder">
          <div className="dbw-row" data-selected={sel} style={rowIndent(row.depth)}
            onClick={() => { setSelectedId(row.key); toggle(row.key) }}
            onContextMenu={(e) => { setSelectedId(row.key); openMenu(e, folderMenu(p)) }}
            title="展开：数据库列表；右键：刷新">
            <span className="dbw-tw">{expanded.has(row.key) ? <IconChevronDown /> : <IconChevronRight />}</span>
            <span className="dbw-ic"><IconMssqlFolder /></span>{label}
          </div>
        </div>
      )
    }
    if (row.type === 'db') {
      const { profile: p, database: db, blocked } = row
      return (
        <div className="dbw-node db">
          <div className="dbw-row" data-selected={sel} style={rowIndent(row.depth)}
            onClick={() => {
              setSelectedId(row.key)
              if (blocked) { showNotice(`${ENGINES[engineOf(p)].label} 跨库不可查——请新建连接档案直达该库`, 'error'); return }
              expandDb(p, db)
            }}
            onContextMenu={(e) => { setSelectedId(row.key); openMenu(e, dbMenu(p, db)) }}
            title={blocked ? '跨库不可查（单连接只见本库）；右键：数据库操作' : '展开：对象分类；右键：数据库操作'}>
            <span className="dbw-tw">{!blocked && expanded.has(row.key) ? <IconChevronDown /> : <IconChevronRight />}</span>
            <span className="dbw-ic"><IconMssqlDatabase /></span>{db}
          </div>
        </div>
      )
    }
    if (row.type === 'group') {
      const { profile: p, database: db, label, count } = row
      return (
        <div className="dbw-node group">
          <div className="dbw-row" data-selected={sel} style={rowIndent(row.depth)}
            onClick={() => { setSelectedId(row.key); toggle(row.key) }}
            onContextMenu={(e) => { setSelectedId(row.key); openMenu(e, groupMenu(p, db)) }}
            title="展开：对象列表；右键：刷新">
            <span className="dbw-tw">{expanded.has(row.key) ? <IconChevronDown /> : <IconChevronRight />}</span>
            <span className="dbw-ic"><IconMssqlFolder /></span>{label} ({count})
          </div>
        </div>
      )
    }
    if (row.type === 'object') {
      const { profile: p, database: db, schema, object: o } = row
      const isTable = o.kind === 'table' || o.kind === 'view'
      const KindIcon = KIND_ICON[o.kind] ?? IconMssqlTable
      const qualified = ENGINES[engineOf(p)].objectLabel(o)
      return (
        <div className="dbw-node obj">
          <div className="dbw-row" data-selected={sel} style={rowIndent(row.depth)}
            onClick={() => { setSelectedId(row.key); if (isTable) expandObj(p, db, schema, o.name) }}
            onContextMenu={(e) => { setSelectedId(row.key); openMenu(e, objectMenu(p, db, schema, o)) }}
            onDoubleClick={() => onInsertText(`${qualified} `)}
            title="双击：插入名称；右键：对象操作">
            <span className="dbw-tw">{isTable ? (expanded.has(row.key) ? <IconChevronDown /> : <IconChevronRight />) : null}</span>
            <span className="dbw-ic"><KindIcon /></span>{qualified}
          </div>
        </div>
      )
    }
    const { profile: p, database: db, schema, table, column: c } = row
    return (
      <div className="dbw-node col">
        <div className="dbw-row" data-selected={sel} style={rowIndent(row.depth)}
          onClick={() => setSelectedId(row.key)}
          onContextMenu={(e) => { setSelectedId(row.key); openMenu(e, columnMenu(p, db, schema, table, c)) }}
          onDoubleClick={() => onInsertText(c.name)}
          title="双击：插入列名；右键：列操作">
          <span className="dbw-tw" />
          <span className="dbw-ic">{c.is_primary_key ? <IconMssqlKey /> : IconMssqlColumn}</span>
          {c.name}
          <span className="dbw-coltype">{c.type_name}</span>
        </div>
      </div>
    )
  }

  const historyBox = useMemo(() => (
    <div className="dbw-history">
      <div className="dbw-history-head">
        <span className="dbw-tw"><IconChevronDown /></span>
        <span>执行历史</span>
        <span className="dbw-history-count">·{history.length}</span>
        <span style={{ flex: 1 }} />
        <button className="dbw-mini" title="清空历史" onClick={onClearHistory}><IconTrash /></button>
      </div>
      <div className="dbw-history-body">
        {[...history].reverse().slice(0, 200).map((h, i) => (
          <div key={i} className="dbw-hrow" title={h.sql} onDoubleClick={() => onInsertText(h.sql)}>
            <span className="dbw-hicon" data-ok={h.ok ? '1' : '0'}>{h.ok ? '✓' : '✕'}</span>
            <span className="dbw-htime">{fmtTime(h.time)}</span>
            <span className="dbw-hsql">{(h.sql ?? '').replace(/\s+/g, ' ').slice(0, 40)}</span>
          </div>
        ))}
        {history.length === 0 ? <div className="dbw-hint">（暂无）</div> : null}
      </div>
    </div>
  ), [history, onClearHistory, onInsertText])

  return (
    <div className="dbw-left-inner">
      <div className="dbw-left-head">
        <span className="dbw-left-title">数据库</span>
        <span className="dbw-left-headbtns">
          <button className="dbw-mini" title="刷新目录" onClick={() => { setDatabases(new Map()); setObjects(new Map()); setColumns(new Map()); setExpanded(new Set()) }}><IconRefresh /></button>
          <button className="dbw-mini" title="新建连接" onClick={onAddConnection}><IconAddConnection /></button>
          <button className="dbw-mini" title="打开 .sql 文件" onClick={onOpenFile}><IconFolder /></button>
          <button className="dbw-mini" title="折叠左栏" onClick={onCollapse}><IconSidebar /></button>
        </span>
      </div>
      <div className="dbw-tree-filter">
        <input placeholder="筛选…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="dbw-tree-pane" onMouseMove={onTreeMouseMove} onMouseLeave={onTreeMouseLeave}>
        <div className="dbw-tree-body" ref={bodyRef} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
          {profiles.length === 0 ? <div className="dbw-hint">无连接档案。<br />点上方 ＋ 新建连接。</div> : (
            <div className="dbw-vlist" style={{ height: totalH }}>
              {visibleRows.map((row, i) => (
                <div className="dbw-vrow" key={row.key} style={{ top: (start + i) * ROW_H }}>
                  {renderRow(row)}
                </div>
              ))}
            </div>
          )}
        </div>
        {canScroll ? (
          <div className="dbw-tree-sb" data-on={sbVisible ? '1' : '0'} aria-hidden="true">
            <div className="dbw-tree-sb-thumb"
              style={{ height: thumbH, transform: `translateY(${thumbTop}px)` }}
              onPointerDown={onThumbDown} />
          </div>
        ) : null}
      </div>

      {historyBox}

      <div className="dbw-settings-row">
        <button className="dbw-settings-btn" onClick={onOpenSettings}>⚙ 设置</button>
      </div>

      {notice ? <div className="dbw-tree-toast" data-kind={notice.kind}>{notice.text}</div> : null}
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
      {removing ? (
        <ConfirmDialog title="移除连接"
          message={`移除连接“${removing.name || removing.server}”？\n服务器上的数据库不受影响。`}
          okText="移除" danger
          onOk={doRemoveServer} onCancel={() => setRemoving(null)} />
      ) : null}
    </div>
  )
}

function belongsToProfile(key, id) {
  return key === `srv:${id}`
    || key === `dbs:${id}`
    || key.startsWith(`dbs:${id}#`)
    || key === `sysdb:${id}`
    || key.startsWith(`db:${id}:`)
    || key.startsWith(`g:${id}:`)
    || key.startsWith(`obj:${id}:`)
}

function connectionString(p) {
  return ENGINES[engineOf(p)].connectionString(p)
}

function fmtTime(ts) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
