// 应用内对话框：桌面宿主 webview 不支持 window.prompt/confirm（宿主直接拒绝调用），
// 路径输入与破坏性确认一律走这里（portal 到 body；mask 带 .dbw-theme，配色跟随插件主题）。

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export function PromptDialog({ title, label, initial = '', placeholder = '', okText = '确定', onBrowse, onOk, onCancel }) {
  const [value, setValue] = useState(initial)
  const [picking, setPicking] = useState(false)
  const [browseErr, setBrowseErr] = useState('')
  const inputRef = useRef(null)
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    el.select()   // 预填路径整段选中：直接输入即替换
  }, [])
  const canOk = !!value.trim()
  const submit = (e) => { e.preventDefault(); if (canOk) onOk(value.trim()) }

  /** 选目录后只替换目录部分，保留当前文件名。 */
  const browse = async () => {
    if (picking) return
    setPicking(true); setBrowseErr('')
    try {
      const dir = await onBrowse()
      if (dir) {
        const folder = String(dir).replace(/[\\/]+$/, '')
        const cur = value.trim()
        const name = !cur || /[\\/]$/.test(cur) ? '' : (cur.match(/[^\\/]+$/)?.[0] ?? '')
        setValue(name ? `${folder}\\${name}` : `${folder}\\`)
      }
    } catch (e) {
      setBrowseErr(`无法打开文件夹选择器：${e?.message ?? e}`)
    } finally {
      setPicking(false)
    }
  }

  return createPortal(
    <div className="dbw-modal-mask dbw-theme" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel() }}>
      <form className="dbw-modal" onSubmit={submit}>
        <div className="dbw-modal-title">{title}</div>
        <label className="dbw-field">
          {label ? <span>{label}</span> : null}
          <span className="dbw-field-row">
            <input ref={inputRef} value={value} placeholder={placeholder} spellCheck={false}
              onChange={(e) => setValue(e.target.value)} />
            {onBrowse ? (
              <button type="button" className="dbw-btn" disabled={picking} onClick={browse}>
                {picking ? '选择中…' : '浏览…'}
              </button>
            ) : null}
          </span>
          {browseErr ? <span className="dbw-field-err">{browseErr}</span> : null}
        </label>
        <div className="dbw-modal-actions">
          <span style={{ flex: 1 }} />
          <button type="button" className="dbw-btn" onClick={onCancel}>取消</button>
          <button type="submit" className="dbw-btn primary" disabled={!canOk}>{okText}</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}

/** 统一导出对话框：文件夹（可浏览选择）+ 文件名 + 类型（CSV/XLSX）。
 *  hostExport=false（结果无宿主运行）时隐藏文件夹，浏览器下载到默认目录。
 *  filtered=网格有生效筛选：行数按筛后计，导出也只含筛后行。 */
export function ExportDialog({ total, paged = false, filtered = false, hostExport = true, initialFolder = '', initialName = '', initialType = 'csv', onBrowse, onOk, onCancel }) {
  const [folder, setFolder] = useState(initialFolder)
  const [name, setName] = useState(initialName)
  const [type, setType] = useState(initialType)
  const [picking, setPicking] = useState(false)
  const [browseErr, setBrowseErr] = useState('')
  const nameRef = useRef(null)
  useEffect(() => {
    const el = nameRef.current
    if (!el) return
    el.focus()
    el.select()   // 预填文件名整段选中
  }, [])

  const cleanName = name.trim().replace(/\.(csv|xlsx)$/i, '')   // 用户自带后缀则去重
  const nameBad = /[\\/:*?"<>|]/.test(cleanName)
  const canOk = !!cleanName && !nameBad && (!hostExport || !!folder.trim())

  const browse = async () => {
    if (picking) return
    setPicking(true); setBrowseErr('')
    try {
      const dir = await onBrowse()
      if (dir) setFolder(String(dir))
    } catch (e) {
      setBrowseErr(`无法打开文件夹选择器：${e?.message ?? e}`)
    } finally {
      setPicking(false)
    }
  }

  const submit = (e) => {
    e.preventDefault()
    if (canOk) onOk({ folder: folder.trim(), name: cleanName, type })
  }

  return createPortal(
    <div className="dbw-modal-mask dbw-theme" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel() }}>
      <form className="dbw-modal dbw-export" onSubmit={submit}>
        <div className="dbw-modal-title">导出结果</div>
        {hostExport ? (
          <label className="dbw-field">
            <span>文件夹</span>
            <span className="dbw-field-row">
              <input value={folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false} />
              {onBrowse ? (
                <button type="button" className="dbw-btn" disabled={picking} onClick={browse}>
                  {picking ? '选择中…' : '浏览…'}
                </button>
              ) : null}
            </span>
            {browseErr ? <span className="dbw-field-err">{browseErr}</span> : null}
          </label>
        ) : null}
        <label className="dbw-field">
          <span>文件名</span>
          <span className="dbw-field-row">
            <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
            <span className="dbw-export-ext">.{type}</span>
          </span>
          {nameBad ? <span className="dbw-field-err">{'文件名不能包含 \\ / : * ? " < > |'}</span> : null}
        </label>
        <label className="dbw-field">
          <span>文件类型</span>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="csv">CSV（逗号分隔，*.csv）</option>
            <option value="xlsx">Excel 工作簿（*.xlsx）</option>
          </select>
        </label>
        <div className="dbw-export-hint">
          共 {total} 行{filtered ? '（筛选后）' : ''}{!filtered && paged ? '（宿主全量导出）' : ''}{hostExport ? '' : ' · 浏览器下载到默认下载目录'}
        </div>
        <div className="dbw-modal-actions">
          <span style={{ flex: 1 }} />
          <button type="button" className="dbw-btn" onClick={onCancel}>取消</button>
          <button type="submit" className="dbw-btn primary" disabled={!canOk}>导出</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}

/** 「保存 SQL 文件」对话框：文件夹（可浏览选择）+ 该文件夹下的 .sql 列表（仅作文件名参照，
 *  双击不落盘，避免误覆盖）+ 文件名。文件名也支持直接粘贴宿主机绝对路径（此时忽略文件夹）。
 *  目标已存在时提示将覆盖；文件夹不存在不阻断（宿主保存时自动建目录）。
 *  打开脚本走系统文件对话框（workbench.pickFileNative），不经此对话框。 */
export function SqlFileDialog({ initialFolder = '', initialName = '', onBrowse, onList, onOk, onCancel }) {
  const [folder, setFolder] = useState(initialFolder)
  const [name, setName] = useState(initialName)
  const [files, setFiles] = useState([])
  const [listState, setListState] = useState('idle')   // idle | loading | ready | error
  const [listErr, setListErr] = useState('')
  const [missingDir, setMissingDir] = useState(false)   // 文件夹不存在不阻断（宿主保存时自动建目录）
  const [truncated, setTruncated] = useState(false)
  const [picking, setPicking] = useState(false)
  const [browseErr, setBrowseErr] = useState('')
  const nameRef = useRef(null)
  useEffect(() => {
    const el = nameRef.current
    if (!el) return
    el.focus()
    el.select()
  }, [])

  // 文件夹变更（浏览或手输）→ 防抖拉取 .sql 列表；过期响应/卸载后不落地
  useEffect(() => {
    const dir = folder.trim()
    setListErr('')
    if (!dir) { setFiles([]); setTruncated(false); setListState('idle'); return }
    let alive = true
    setListState('loading')
    const timer = setTimeout(async () => {
      try {
        const r = await onList(dir)
        if (!alive) return
        setFiles(Array.isArray(r?.files) ? r.files : [])
        setTruncated(!!r?.truncated)
        setMissingDir(false)
        setListState('ready')
      } catch (e) {
        if (!alive) return
        setFiles([])
        setTruncated(false)
        setListState('error')
        const msg = String(e?.message ?? e)
        const missing = msg === '文件夹不存在。'
        setMissingDir(missing)
        setListErr(msg === 'HTTP 404' ? '目录列表接口不可用（请重启 DeepSeek Harness）'
          : missing ? '文件夹不存在，保存时将自动创建' : msg)
      }
    }, 220)
    return () => { alive = false; clearTimeout(timer) }
  }, [folder, onList])

  const rawName = name.trim()
  const abs = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(rawName)   // 直接粘贴绝对路径
  const nameBad = !abs && /[\\/:*?"<>|]/.test(rawName)
  const canOk = !!rawName && !nameBad && (abs || !!folder.trim())
  const targetPath = !rawName ? '' : abs ? rawName : joinPath(folder.trim(), rawName)
  // Windows 路径大小写不敏感：目标与列表条目一致即视为将覆盖已存在文件
  const overwrite = listState === 'ready' && !!targetPath
    && files.some((f) => f.path.toLowerCase() === targetPath.toLowerCase())

  const browse = async () => {
    if (picking) return
    setPicking(true); setBrowseErr('')
    try {
      const dir = await onBrowse()
      if (dir) setFolder(String(dir))
    } catch (e) {
      setBrowseErr(`无法打开文件夹选择器：${e?.message ?? e}`)
    } finally {
      setPicking(false)
    }
  }

  const submit = (e) => {
    e.preventDefault()
    if (canOk) onOk({ path: targetPath, folder: abs ? folderOf(targetPath) : folder.trim() })
  }

  return createPortal(
    <div className="dbw-modal-mask dbw-theme" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel() }}>
      <form className="dbw-modal dbw-export dbw-open" onSubmit={submit}>
        <div className="dbw-modal-title">保存 SQL 文件</div>
        <label className="dbw-field">
          <span>文件夹</span>
          <span className="dbw-field-row">
            <input value={folder} placeholder="D:\queries" spellCheck={false}
              onChange={(e) => setFolder(e.target.value)} />
            {onBrowse ? (
              <button type="button" className="dbw-btn" disabled={picking} onClick={browse}>
                {picking ? '选择中…' : '浏览…'}
              </button>
            ) : null}
          </span>
          {browseErr ? <span className="dbw-field-err">{browseErr}</span> : null}
        </label>
        <div className="dbw-open-list" role="listbox" aria-label="文件夹中的 SQL 文件">
          {listState === 'idle' ? <div className="dbw-open-empty">选择文件夹后列出其中的 .sql 文件</div>
            : listState === 'loading' ? <div className="dbw-open-empty">读取中…</div>
            : listState === 'error' ? <div className={`dbw-open-empty ${missingDir ? 'dbw-open-note' : 'dbw-open-err'}`}>{listErr}</div>
            : !files.length ? <div className="dbw-open-empty">该文件夹下没有 .sql 文件（保存将新建）</div>
            : files.map((f) => (
              <button key={f.path} type="button" role="option" aria-selected={f.name === rawName}
                className="dbw-open-item" data-active={f.name === rawName ? '1' : '0'} title={f.path}
                onClick={() => setName(f.name)}>
                <span className="dbw-open-name">{f.name}</span>
                <span className="dbw-open-meta">{fmtFileTime(f.mtime)}</span>
              </button>
            ))}
        </div>
        <label className="dbw-field">
          <span>文件名</span>
          <span className="dbw-field-row">
            <input ref={nameRef} value={name} placeholder="query.sql" spellCheck={false}
              onChange={(e) => setName(e.target.value)} />
          </span>
          {nameBad ? <span className="dbw-field-err">{'文件名不能包含 \\ / : * ? " < > |（也可直接粘贴完整路径）'}</span> : null}
        </label>
        <div className="dbw-export-hint dbw-open-path" title={targetPath}>
          {listState === 'ready' ? `共 ${files.length} 个 .sql 文件${truncated ? '（仅显示前 500 个）' : ''}` : ''}
          {canOk ? `${listState === 'ready' ? ' · ' : ''}将保存到 ${targetPath}` : ''}
          {overwrite ? <span className="dbw-open-warn">（已存在，保存将覆盖）</span> : null}
        </div>
        <div className="dbw-modal-actions">
          <span style={{ flex: 1 }} />
          <button type="button" className="dbw-btn" onClick={onCancel}>取消</button>
          <button type="submit" className="dbw-btn primary" disabled={!canOk}>保存</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}

function joinPath(dir, name) {
  if (/^[A-Za-z]:[\\/]?$/.test(dir)) return `${dir.slice(0, 2)}\\${name}`   // D: / D:\ 都是盘根
  const sep = /^[A-Za-z]:/.test(dir) || dir.includes('\\') ? '\\' : '/'
  return `${dir.replace(/[\\/]+$/, '')}${sep}${name}`
}

function folderOf(path) {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  if (cut < 0) return ''
  const dir = path.slice(0, cut)
  return /^[A-Za-z]:$/.test(dir) ? `${dir}\\` : dir || path.slice(0, cut + 1)
}

function fmtFileTime(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function ConfirmDialog({ title, message, okText = '确定', danger = false, onOk, onCancel }) {
  return createPortal(
    <div className="dbw-modal-mask dbw-theme" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}
      onKeyDown={(e) => { if (e.key === 'Escape') onCancel() }}>
      <div className="dbw-modal" style={{ width: 340 }}>
        <div className="dbw-modal-title">{title}</div>
        <div className="dbw-modal-msg">{message}</div>
        <div className="dbw-modal-actions">
          <span style={{ flex: 1 }} />
          <button type="button" className="dbw-btn" onClick={onCancel}>取消</button>
          <button type="button" className={'dbw-btn ' + (danger ? 'danger' : 'primary')} autoFocus
            onClick={onOk}>{okText}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
