// SQL 设置弹窗（左侧类别导航 + 右侧细行设置面板）：
// 编辑器字体族/字号（选择即预览、即生效）+ 回显/内置补全 + 补全增强四开关。
// 所有改动即时写入设置存储（workbench 订阅），无「确定/取消」。
// 标题栏可拖动移动窗口（限制在视口内）；末页「关于」为插件介绍。

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { editorFontStack, updateSettings, useSettings } from './settings.js'
import { SHORTCUT_ACTIONS, eventToCombo, normalizeCombo, comboConflict, DEFAULT_SHORTCUTS } from './shortcuts.js'
import { api } from './api.js'
import { targetHashOf, profileTarget } from './profile-identity.js'

const PLUGIN_VERSION = typeof __DBW_VERSION__ === 'string' ? __DBW_VERSION__ : ''

const FONT_PRESETS = [
  'Consolas', 'Cascadia Mono', 'Courier New', 'Lucida Console',
  '新宋体', '宋体', '微软雅黑', 'Segoe UI', 'Arial',
]

const fmtSize = (v) => String(Math.round(v * 10) / 10)

function Switch({ on, onChange }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="dbw-set-switch"
      data-on={on ? '1' : '0'} onClick={() => onChange(!on)}>
      <span className="dbw-set-knob" />
    </button>
  )
}

function Row({ label, tip, children }) {
  const labelRef = useRef(null)
  const [pos, setPos] = useState(null)
  const show = () => {
    const r = labelRef.current.getBoundingClientRect()
    let x = r.right + 8
    if (x + 260 > window.innerWidth - 8) x = Math.max(8, r.right - 260)
    const y = Math.min(Math.max(r.top + r.height / 2, 30), window.innerHeight - 30)
    setPos({ x, y })
  }
  return (
    <div className="dbw-set-row">
      <span ref={labelRef} className={tip ? 'dbw-set-label dbw-set-tiplabel' : 'dbw-set-label'}
        onMouseEnter={tip ? show : undefined} onMouseLeave={tip ? () => setPos(null) : undefined}>
        {label}
        {pos ? createPortal(
          <div className="dbw-set-tip dbw-theme" role="tooltip" style={{ left: pos.x, top: pos.y }}>{tip}</div>,
          document.body,
        ) : null}
      </span>
      <span className="dbw-set-ctrl">{children}</span>
    </div>
  )
}

function Chevron() {
  return (
    <svg width="9" height="6" viewBox="0 0 9 6" fill="none" aria-hidden="true">
      <path d="M1 1l3.5 3.5L8 1" stroke="currentColor" strokeWidth="1.3"
        strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function FontPicker({ value }) {
  const [text, setText] = useState(value)
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => { setText(value) }, [value])
  useEffect(() => {
    if (!open) return
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  const commit = () => {
    const v = text.trim()
    if (!v) { setText(value); return }
    if (v !== value) updateSettings({ fontFamily: v })
    else setText(v)
  }

  return (
    <div className="dbw-set-combo" ref={ref}>
      <input value={text} spellCheck={false} title="编辑器字体（可输入已安装字体名）"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit() }
          else if (e.key === 'Escape') setOpen(false)
        }} />
      <button type="button" className="dbw-set-combo-btn" title="预设字体"
        onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen((v) => !v)}>
        <Chevron />
      </button>
      {open ? (
        <div className="dbw-set-menu">
          {FONT_PRESETS.map((name) => (
            <div key={name} className="dbw-set-menu-item" data-on={name === value ? '1' : '0'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { updateSettings({ fontFamily: name }); setText(name); setOpen(false) }}>
              {name}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function SizeStepper({ value }) {
  const set = (v) => updateSettings({ fontSize: v })
  return (
    <>
      <button type="button" className="dbw-set-step" title="减小字号"
        onClick={() => set(Math.max(9, value - 0.5))}>−</button>
      <input type="range" className="dbw-set-slider" min="9" max="28" step="0.5"
        value={value} title={`字号：${fmtSize(value)}`}
        onChange={(e) => set(parseFloat(e.target.value))} />
      <button type="button" className="dbw-set-step" title="增大字号"
        onClick={() => set(Math.min(28, value + 0.5))}>+</button>
      <span className="dbw-set-value">{fmtSize(value)}</span>
    </>
  )
}

/** 快捷键录入按钮：点击进入捕获态，直接按键录入；Esc 取消，Backspace 清空（禁用该动作）。 */
function ShortcutPicker({ actionId, label, value, shortcuts }) {
  const [capture, setCapture] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => {
    if (!capture) return undefined
    // 捕获期接管所有按键：阻断弹窗自身的 Esc 关闭与页面默认行为
    const onKey = (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') { setCapture(false); setErr(''); return }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        updateSettings({ shortcuts: { ...shortcuts, [actionId]: '' } })
        setCapture(false); setErr('')
        return
      }
      const combo = eventToCombo(e)
      if (!combo) { setErr('需包含 Ctrl 或 Alt（如 Ctrl+Alt+E）'); return }
      const norm = normalizeCombo(combo)
      const conflict = comboConflict(norm, actionId, shortcuts)
      if (conflict === 'reserved') { setErr('与系统/编辑器快捷键冲突'); return }
      if (conflict) { setErr(`与「${SHORTCUT_ACTIONS.find((a) => a.id === conflict)?.label ?? conflict}」冲突`); return }
      updateSettings({ shortcuts: { ...shortcuts, [actionId]: norm } })
      setCapture(false); setErr('')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capture, actionId, shortcuts])
  return (
    <div className="dbw-set-shortcut" data-err={err ? '1' : '0'}>
      <button type="button" className="dbw-keycap" data-capture={capture ? '1' : '0'}
        title={`${label}——点击后按下新组合键；Backspace 清空禁用；Esc 取消`}
        onClick={() => { setErr(''); setCapture((v) => !v) }}>
        {capture ? '按下组合键…' : (value || '未设置')}
      </button>
      {err ? <span className="dbw-set-shortcut-err">{err}</span> : null}
    </div>
  )
}

const TABS = [
  { id: 'editor', label: '编辑器' },
  { id: 'behavior', label: '行为' },
  { id: 'completion', label: '补全增强' },
  { id: 'shortcuts', label: '键盘快捷键' },
  { id: 'ai', label: 'AI 访问' },
  { id: 'audit', label: '审计日志' },
  { id: 'about', label: '关于' },
]

const LEVEL_TEXT = { read: '只读', write: '读写' }
const RESULT_TEXT = { ok: '成功', denied: '拒绝', 'approval-denied': '审批拒绝', error: '错误' }

const ENGINES = [
  'SQL Server', 'Azure SQL', 'MySQL', 'MariaDB', 'TiDB', 'OceanBase (MySQL)',
  'PostgreSQL', 'KingbaseES', 'SQLite', 'ClickHouse', 'Oracle', 'Trino',
]

function AboutPane() {
  return (
    <div className="dbw-about">
      <div className="dbw-about-hero">
        <span className="dbw-about-logo" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <ellipse cx="12" cy="5.5" rx="7" ry="2.8" />
            <path d="M5 5.5v6c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-6" />
            <path d="M5 11.5v6c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-6" />
          </svg>
        </span>
        <div>
          <div className="dbw-about-name">dsh-db-plugin</div>
          <div className="dbw-about-sub">DeepSeek Harness · 多数据库 SQL 工作台</div>
        </div>
        {PLUGIN_VERSION ? <span className="dbw-about-ver">v{PLUGIN_VERSION}</span> : null}
      </div>

      <div className="dbw-about-desc">
        把专业的 SQL 客户端体验带到 DeepSeek Harness：左侧对象树、多页签 SQL 编辑器与目录感知补全、结果网格、执行计划，并把同一套能力开放给 AI 模型工具。宿主侧负责连接与执行，浏览器侧只做展示与交互。
      </div>

      <div className="dbw-about-sec">
        <h4>项目地址</h4>
        <ul className="dbw-about-list">
          <li>
            <a href="https://github.com/cloudmusing/dsh-db-plugin" target="_blank" rel="noopener noreferrer"
              title="在浏览器中打开" style={{ color: '#3B82F6', textDecoration: 'underline', wordBreak: 'break-all' }}>
              https://github.com/cloudmusing/dsh-db-plugin
            </a>
          </li>
          <li>
            <a href="https://github.com/cloudmusing/dsh-db-plugin/issues" target="_blank" rel="noopener noreferrer"
              title="在浏览器中打开" style={{ color: '#3B82F6', textDecoration: 'underline' }}>
              问题反馈（Issues）
            </a>
          </li>
        </ul>
      </div>

      <div className="dbw-about-sec">
        <h4>支持的数据库</h4>
        <div className="dbw-about-tags">
          {ENGINES.map((name) => <span key={name} className="dbw-about-tag">{name}</span>)}
        </div>
      </div>

      <div className="dbw-about-sec">
        <h4>工作台</h4>
        <ul className="dbw-about-list">
          <li>对象树：服务器 → 数据库 → 表 / 视图 / 存储过程 / 函数 → 列，主键与自增徽标；右键可新建查询、前 1000 行、生成 CREATE / DROP、复制连接串。</li>
          <li>编辑器：多页签、按方言高亮、脏标记，Ctrl+S 保存 / 打开宿主机 .sql；目录感知补全（语法树通道 + 正则兜底竞争择优）、JOIN … ON 连接条件、代码片段、悬停信息与静态检查。</li>
          <li>执行与结果：整篇或选区执行；网格单元格 / 整行 / 全选，右键与 Ctrl+C 复制；CSV / XLSX 导出按当前筛选口径；大结果分级驻留内存或落盘，滚动分页，断开连接后仍可翻阅、导出。</li>
          <li>执行计划：SQL Server 可交互计划图（成本热区、行数偏差、缺失索引建议）；MySQL / PostgreSQL 计划图；SQLite / ClickHouse / Trino / Oracle 为 EXPLAIN 文本树。</li>
        </ul>
      </div>

      <div className="dbw-about-sec">
        <h4>AI 模型工具</h4>
        <ul className="dbw-about-list">
          <li><code>db_query</code> 只读闸（单条查询，或 SQL Server #临时表 / @表变量工作区脚本——可用 DECLARE / IF 组织多语句，首个结果集返回）；<code>db_execute</code> 的写操作需该档案的读写授权（跨会话生效）+ 原生审批，可在面板批准或拒绝；只读查询与 #临时表工作区脚本按只读授权直接执行。</li>
          <li><code>db_schema</code> 目录与列清单；<code>db_metadata</code> 搜索/描述对象并获取驱动原生 CREATE 定义；<code>db_metadata_read</code> 分页读取超过 32KB 的大定义文件；<code>db_analyze</code> 语法 / 语法+编译检查（不执行）；<code>db_plan</code> 预估 / 实际执行计划文本树；<code>db_result_read</code> 分页读取结果全量。</li>
          <li><code>db_get_state</code> / <code>db_new_tab</code> / <code>db_editor_read</code> / <code>db_editor_write</code>：查看工作台状态、打开页签、读写编辑器内容。</li>
        </ul>
      </div>

      <div className="dbw-about-sec">
        <h4>本机数据与安全</h4>
        <ul className="dbw-about-list">
          <li>连接档案保存在本机；保存的密码以 AES-256-GCM 加密存放在 <code>~/.dsh-db-plugin/secrets.enc</code>（密钥 <code>secrets.key</code> 仅本机用户可读），浏览器存储不再保留明文。</li>
          <li>AI 工具默认无数据访问权：按连接档案在设置 → AI 访问中授予只读 / 读写（跨 DSH 会话生效），改动服务器或账号后授权自动失效。</li>
          <li>AI 数据面操作写入 <code>~/.dsh-db-plugin/audit.jsonl</code>（SQL 只记 SHA-256，不含原文/密码），可用于事后核查。</li>
          <li>超大结果超出内存预算时暂存到 <code>~/.dsh-db-plugin/spill/</code>，磁盘预算 2GB，插件启停或 DSH 重启时清理。</li>
          <li>设置与快捷键保存在本机浏览器存储，工作台各面板实例共享。</li>
        </ul>
      </div>

      <div className="dbw-about-foot">
        实现基于 CodeMirror 6、Lezer、dt-sql-parser 与 sql-formatter；交互与布局参照 SSMS 与 vscode-mssql。
      </div>
    </div>
  )
}

/** AI 访问：连接档案授权表（跨 DSH 会话持久，默认全部拒绝）。 */
function AiAccessPane({ profiles = [], secretUids = new Set(), vaultReady = true }) {
  const [levels, setLevels] = useState({})
  const [hashes, setHashes] = useState({})
  const [busyUid, setBusyUid] = useState('')
  const [err, setErr] = useState('')

  const refresh = useCallback(async () => {
    try {
      const r = await api.grants()
      setLevels(r.levels ?? {})
      setErr('')
    } catch (e) {
      setErr(`读取授权失败：${e.message}`)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  useEffect(() => {
    let alive = true
    ;(async () => {
      const out = {}
      for (const p of profiles) {
        if (!p?.uid) continue
        try { out[p.uid] = await targetHashOf(p) } catch { /* 无 WebCrypto 时省略失效提示 */ }
      }
      if (alive) setHashes(out)
    })()
    return () => { alive = false }
  }, [profiles])

  const setLevel = async (p, level) => {
    setBusyUid(p.uid)
    try {
      await api.grantSet(p.uid, level, profileTarget(p))
      setLevels((prev) => {
        const next = { ...prev }
        if (level === 'off') delete next[p.uid]
        else next[p.uid] = { level, targetHash: hashes[p.uid] ?? next[p.uid]?.targetHash ?? '' }
        return next
      })
      setErr('')
    } catch (e) {
      setErr(`授权失败：${e.message}`)
    } finally {
      setBusyUid('')
    }
  }

  const revokeAll = async () => {
    try { await api.grantRevoke(); setLevels({}); setErr('') } catch (e) { setErr(`撤销失败：${e.message}`) }
  }

  const current = (p) => {
    const g = levels[p.uid]
    if (!g) return 'off'
    const now = hashes[p.uid]
    return now && g.targetHash !== now ? 'stale' : g.level
  }

  return (
    <div className="dbw-sec">
      <div className="dbw-sec-note">
        授权按<b>连接档案</b>持久保存（跨 DSH 会话生效），默认全部拒绝：AI 工具只有获得档案的「只读 / 读写」授权后才能访问数据；
        <b>读写</b>还会有逐次执行审批。连接目标（服务器 / 账号 / 认证方式）改动后授权自动失效。
        <br />SQL Server 的 <code>#</code> 临时表 / <code>@</code> 表变量属于会话内临时工作区：<b>只读</b>授权即可建表 / 写入 / 删表，并可用 DECLARE / SET NOCOUNT / IF 组织多语句、多结果脚本；只影响本次连接的 tempdb，永久表仍受写授权限制。
      </div>
      {!vaultReady ? (
        <div className="dbw-sec-warn">宿主尚未重启：连接密码仍在本机浏览器（明文），重启 DSH 后自动迁移到加密保险库。</div>
      ) : null}
      {err ? <div className="dbw-sec-err">{err}</div> : null}
      {profiles.length === 0 ? <div className="dbw-sec-empty">还没有连接档案。</div> : null}
      <div className="dbw-sec-list">
        {profiles.map((p) => {
          const lv = current(p)
          const hasSecret = typeof secretUids?.has === 'function' && secretUids.has(p.uid)
          return (
            <div key={p.uid} className="dbw-sec-row">
              <div className="dbw-sec-meta">
                <div className="dbw-sec-name">
                  {p.name || p.server || p.filePath || `档案 ${p.id}`}
                  {hasSecret ? <span className="dbw-sec-badge" title="密码已加密保存在本机保险库">已存密码</span> : null}
                  {lv === 'stale' ? <span className="dbw-sec-badge warn" title="连接目标已变更，原授权不再生效，请重新授权">目标已变更</span> : null}
                </div>
                <div className="dbw-sec-sub">
                  {String(p.engine ?? 'mssql').toUpperCase()} · {p.filePath || `${p.server ?? ''}${p.port ? `:${p.port}` : ''}`}
                  {p.database ? ` / ${p.database}` : ''}
                </div>
              </div>
              <div className="dbw-sec-levels" role="group" aria-label="访问级别">
                {['off', 'read', 'write'].map((v) => (
                  <button key={v} type="button" className="dbw-sec-level"
                    data-on={(v === 'off' ? (lv === 'off' || lv === 'stale') : lv === v) ? '1' : '0'}
                    disabled={busyUid === p.uid}
                    title={v === 'write' ? '允许读取与写入（写入仍需逐次审批）' : v === 'read' ? '只允许读取与 #临时表/@表变量读写（查询/目录/结果/预估计划）' : '撤销该档案的 AI 访问'}
                    onClick={() => setLevel(p, v)}>
                    {v === 'off' ? '未授权' : LEVEL_TEXT[v]}
                  </button>
                ))}
              </div>
            </div>
          )
        })}
      </div>
      <div className="dbw-sec-actions">
        <button type="button" className="dbw-btn" onClick={refresh}>刷新</button>
        <button type="button" className="dbw-btn danger" onClick={revokeAll}>撤销全部授权</button>
      </div>
    </div>
  )
}

/** 审计日志：最近 200 条 AI 数据面操作（SQL 仅存 SHA-256，不含原文/密码）。 */
function AuditPane() {
  const [items, setItems] = useState([])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await api.audit(200)
      setItems(Array.isArray(r.items) ? r.items : [])
      setErr('')
    } catch (e) {
      setErr(`读取审计失败：${e.message}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const fmtTime = (ts) => {
    try { return new Date(Number(ts)).toLocaleString('zh-CN', { hour12: false }) } catch { return '' }
  }

  return (
    <div className="dbw-sec">
      <div className="dbw-sec-note">
        仅记录 AI 工具的数据面操作（查询 / 目录 / 结果分页 / 执行 / 计划 / 自动建连）。SQL 只保存 SHA-256 摘要与字节数；
        不记录密码与连接串。日志文件：<code>~/.dsh-db-plugin/audit.jsonl</code>（5 MB 轮转一份）。
      </div>
      {err ? <div className="dbw-sec-err">{err}</div> : null}
      <div className="dbw-sec-actions">
        <button type="button" className="dbw-btn" disabled={loading} onClick={load}>{loading ? '读取中…' : '刷新'}</button>
      </div>
      {items.length === 0 && !loading ? <div className="dbw-sec-empty">暂无审计记录。</div> : null}
      <div className="dbw-sec-audit">
        {items.map((it, i) => (
          <div key={`${it.ts}-${i}`} className="dbw-sec-auditrow" data-result={it.result ?? ''}>
            <span className="dbw-sec-at">{fmtTime(it.ts)}</span>
            <span className="dbw-sec-atool">{it.tool}</span>
            <span className="dbw-sec-ares" data-result={it.result ?? ''}>{RESULT_TEXT[it.result] ?? it.result}</span>
            <span className="dbw-sec-aprof" title={`session ${it.sessionId ?? ''}`}>
              {it.profileLabel || it.profileUid || '—'}{it.level ? ` · ${LEVEL_TEXT[it.level] ?? it.level}` : ''}
            </span>
            <span className="dbw-sec-adec" title={it.error || it.detail || ''}>
              {it.error || it.detail || ''}{it.sqlBytes ? ` · ${it.sqlBytes}B` : ''}{it.durationMs ? ` · ${it.durationMs}ms` : ''}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function SqlSettingsDialog({ onClose, profiles = [], secretUids = new Set(), vaultReady = true }) {
  const s = useSettings()
  const [tab, setTab] = useState('editor')
  const modalRef = useRef(null)
  const dragRef = useRef(null)
  const [offset, setOffset] = useState(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const startDrag = (e) => {
    if (e.button !== 0 || e.target.closest('button')) return
    const rect = modalRef.current.getBoundingClientRect()
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: offset?.x ?? 0, oy: offset?.y ?? 0, rect }
    setDragging(true)
    e.preventDefault()
  }

  useEffect(() => {
    if (!dragging) return undefined
    const onMove = (e) => {
      const d = dragRef.current
      if (!d) return
      // 以拖动起点为基准增量平移，夹在视口内（整窗可见）
      const nx = Math.min(
        d.ox + (window.innerWidth - d.rect.right),
        Math.max(d.ox - d.rect.left, d.ox + e.clientX - d.sx),
      )
      const ny = Math.min(
        d.oy + (window.innerHeight - d.rect.bottom),
        Math.max(d.oy - d.rect.top, d.oy + e.clientY - d.sy),
      )
      setOffset({ x: nx, y: ny })
    }
    const onUp = () => setDragging(false)
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  }, [dragging])

  return createPortal(
    <div className="dbw-modal-mask dbw-theme"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={modalRef} className="dbw-set-modal" role="dialog" aria-modal="true" aria-label="SQL 设置"
        data-dragging={dragging ? '1' : '0'}
        style={offset ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : undefined}>
        <div className="dbw-set-caption" title="拖动标题栏移动窗口" onMouseDown={startDrag}>
          <div className="dbw-set-title">SQL 设置</div>
          <button type="button" className="dbw-set-close" title="关闭" onClick={onClose}>
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M1 1l10 10M11 1L1 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="dbw-set-body">
          <div className="dbw-set-nav" role="tablist" aria-label="设置类别">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
                className="dbw-set-navitem" data-on={tab === t.id ? '1' : '0'}
                onClick={() => setTab(t.id)}>{t.label}</button>
            ))}
          </div>

          <div className="dbw-set-pane" role="tabpanel">
            {tab === 'editor' ? (
              <>
                <Row label="字体类型" tip="编辑器字体：可直接输入本机已安装的字体名，或从右侧 ▾ 预设中选择；仅作用于 SQL 编辑器。">
                  <FontPicker value={s.fontFamily} />
                </Row>
                <Row label="字号" tip="编辑器字号（9–28px，步进 0.5）；下方预览与所有页签的编辑器实时生效。">
                  <SizeStepper value={s.fontSize} />
                </Row>
                <div className="dbw-set-preview"
                  style={{ fontFamily: editorFontStack(s.fontFamily), fontSize: `${s.fontSize}px` }}>
                  {'SELECT TOP (100) *\nFROM dbo.Orders\nWHERE Status = N\'open\''}
                </div>
              </>
            ) : null}

            {tab === 'behavior' ? (
              <>
                <Row label="回显" tip="工具执行回显：开 = AI 通过 db_query / db_execute 运行的结果会显示在结果区；关 = 只在聊天里返回，结果区保持不动。">
                  <Switch on={s.echo} onChange={(v) => updateSettings({ echo: v })} />
                </Row>
                <Row label="内置补全" tip="内置补全：关 = 打字与 Ctrl+Space 都不再弹出补全列表。">
                  <Switch on={s.completion} onChange={(v) => updateSettings({ completion: v })} />
                </Row>
                <Row label="分析含编译" tip="分析按钮深度：开 = 语法 + 编译检查（SET NOEXEC 编译但不执行，可查出表名/列名错误，稍慢）；关 = 仅语法检查（SSMS 分析按钮口径）。">
                  <Switch on={s.parseCompile} onChange={(v) => updateSettings({ parseCompile: v })} />
                </Row>
              </>
            ) : null}

            {tab === 'completion' ? (
              <>
                <Row label="常用对象优先" tip="按执行历史里对象 / 列的使用频度排序补全候选。">
                  <Switch on={s.rankByUsage} onChange={(v) => updateSettings({ rankByUsage: v })} />
                </Row>
                <Row label="悬停信息" tip="鼠标悬停对象 / 列时显示元数据卡片（类型、主外键、注释等）。">
                  <Switch on={s.hover} onChange={(v) => updateSettings({ hover: v })} />
                </Row>
                <Row label="代码片段" tip="输入 ssf / sel / ins / upd / del / join / cte 弹出片段模板，Tab 依次停靠占位符。">
                  <Switch on={s.snippets} onChange={(v) => updateSettings({ snippets: v })} />
                </Row>
                <Row label="静态检查" tip="语法 / 语义静态检查：问题处以红色波浪线与行号槽标记提示。">
                  <Switch on={s.lint} onChange={(v) => updateSettings({ lint: v })} />
                </Row>
              </>
            ) : null}

            {tab === 'shortcuts' ? (
              <>
                {SHORTCUT_ACTIONS.map((a) => (
                  <Row key={a.id} label={a.label} tip={a.tip}>
                    <ShortcutPicker actionId={a.id} label={a.label}
                      value={s.shortcuts?.[a.id] ?? ''} shortcuts={s.shortcuts ?? {}} />
                  </Row>
                ))}
                <div className="dbw-set-row">
                  <span className="dbw-set-label" />
                  <span className="dbw-set-ctrl">
                    <button type="button" className="dbw-set-resetkeys"
                      title="把所有快捷键恢复为默认组合"
                      onClick={() => updateSettings({ shortcuts: { ...DEFAULT_SHORTCUTS } })}>恢复默认</button>
                  </span>
                </div>
                <div className="dbw-set-shortcut-hint">
                  点击按键位后直接按新组合键（须含 Ctrl 或 Alt）；Backspace 清空禁用；Esc 取消。
                  系统与编辑器已占用的组合（Ctrl+S/C/V/Z、Ctrl+/ 等）不可分配。
                </div>
              </>
            ) : null}

            {tab === 'ai' ? <AiAccessPane profiles={profiles} secretUids={secretUids} vaultReady={vaultReady} /> : null}
            {tab === 'audit' ? <AuditPane /> : null}
            {tab === 'about' ? <AboutPane /> : null}
          </div>
        </div>

        {['editor', 'behavior', 'completion', 'shortcuts'].includes(tab) ? <div className="dbw-set-hint">更改即时生效</div> : null}
      </div>
    </div>,
    document.body,
  )
}
