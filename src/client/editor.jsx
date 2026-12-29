// SQL 编辑器：CodeMirror 6（MSSQL 方言高亮）+ 目录感知补全 + 页签 + 脏标记 + Ctrl+S 保存/打开。

import { useEffect, useMemo, useRef, useState } from 'react'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, hoverTooltip } from '@codemirror/view'
import { EditorState, Compartment } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo, selectAll } from '@codemirror/commands'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, currentCompletions, setSelectedCompletion, selectedCompletionIndex, acceptCompletion } from '@codemirror/autocomplete'
import { bracketMatching, indentOnInput, foldGutter, foldKeymap, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { linter } from '@codemirror/lint'
import { tags as t } from '@lezer/highlight'
import { sql, MSSQL, MySQL, MariaSQL, PostgreSQL, SQLite, PLSQL, StandardSQL } from '@codemirror/lang-sql'
import { makeCompletionSource } from './complete.js'
import { tsqlLintExtensions } from './lint.js'
import { buildHoverCard, hoverMetadataRefresh, renderHoverCard } from './hover.js'
import { createParamHint } from './paramhint.js'
import { formatSql } from './format.js'
import { planLineComments } from './linecomment.js'
import { ContextMenu, contextPoint } from './contextmenu.jsx'
import { copyText, readClipboardText } from './clipboard.js'
import { IconPlus, IconFolder, IconSave } from './icons.jsx'
import { useSettings } from './settings.js'
import { advanceSnippet, clearSnippet, snippetSession } from './snippets.js'
import { makeChunkLinter, chunkFormat } from './langservice/index.js'
import { makeUnifiedCompletion } from './completion/index.js'
import { familyOfEngine } from './engines.js'

// 主题走 .dbw-root CSS 令牌（styles.js 双套亮暗表），这里只挂结构类。
const theme = EditorView.theme({})

// SSMS 复刻语法色（SqlTheme 高亮色板）：关键字蓝/注释绿/串暗红/运算符灰——
// 亮暗两套色值经 --dbw-hl-* 令牌随主题切换。数字/括号名/类型 SSMS 不着色=正文色。
const ssmsHighlight = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--dbw-hl-key)' },
  { tag: t.comment, color: 'var(--dbw-hl-comment)' },
  { tag: t.string, color: 'var(--dbw-hl-string)' },
  { tag: t.special(t.string), color: 'var(--dbw-hl-string)' },
  { tag: t.operator, color: 'var(--dbw-hl-op)' },
  { tag: t.punctuation, color: 'var(--dbw-hl-op)' },
  { tag: t.bool, color: 'var(--dbw-hl-key)' },
  { tag: t.null, color: 'var(--dbw-hl-key)' },
  { tag: t.typeName, color: 'var(--dbw-text)' },
  { tag: t.number, color: 'var(--dbw-text)' },
  { tag: t.name, color: 'var(--dbw-text)' },
  { tag: t.variableName, color: 'var(--dbw-text)' },
  { tag: t.function(t.variableName), color: 'var(--dbw-hl-sysfunc)' },
])

// 超长行不启用折行：CM 折行排版把视口内每条「视觉行」都测一遍宽度，一条几 MB 的
// 单行大 INSERT dump（整篇只有一行）首屏排版接近 1 秒；这时横向滚动的代价小得多。
// 20000 字符/行以内折行排版仍是毫秒级（3MB 常规脚本 33ms）。
const WRAP_MAX_LINE = 20_000

function hasHugeLine(text) {
  let from = 0
  for (;;) {
    const nl = text.indexOf('\n', from)
    const end = nl < 0 ? text.length : nl
    if (end - from > WRAP_MAX_LINE) return true
    if (nl < 0) return false
    from = nl + 1
  }
}

const wrapExt = (text) => (hasHugeLine(text) ? [] : EditorView.lineWrapping)

// 字符串形式的 insert 交给 CodeMirror 时会按 /\r\n?|\n/ 重新切行（\r\n、\r 全部归一成 \n，
// 见 @codemirror/state ChangeSet.of），实际插入长度 < 原串长度。凡是「changes + 显式 selection」
// 同时给出的事务，锚点必须按归一后的长度算——否则从 Windows 程序复制（剪贴板带 \r\n）的文本
// 贴在文档末尾附近时，锚点越过文档尾，CodeMirror 抛 "Selection points outside of document"。
const normalizeInsert = (text) => text.replace(/\r\n?/g, '\n')

// 方言 → lang-sql 内置方言（高亮零成本切换）；T-SQL 之外的深度语言能力按分期提供
const DIALECTS = {
  mssql: MSSQL, azuresql: MSSQL,
  mysql: MySQL, mariadb: MariaSQL, tidb: MySQL, oceanbase: MySQL,
  postgres: PostgreSQL, kingbase: PostgreSQL, opengauss: PostgreSQL,
  sqlite: SQLite, oracle: PLSQL, clickhouse: StandardSQL, trino: StandardSQL,
}
const dialectOf = (engine) => DIALECTS[engine] ?? DIALECTS[familyOfEngine(engine)] ?? MSSQL
const isTsqlEngine = (engine) => familyOfEngine(engine) === 'mssql'

/** 格式化：有选区只排选区，否则整篇（SSMS 口径）；键盘与右键菜单共用。
 *  mssql=LegacySQL 口径（同步）；MySQL/PG=语言服务 chunk（sql-formatter，异步；失败保持原文）。 */
function makeFormatView(engineRef) {
  return (view) => {
    const engine = engineRef.current
    const sel = view.state.selection.main
    const target = sel.empty ? { from: 0, to: view.state.doc.length } : sel
    const src = view.state.sliceDoc(target.from, target.to)
    const apply = (formatted) => {
      if (formatted !== src) {
        view.dispatch({ changes: { from: target.from, to: target.to, insert: formatted } })
      }
      view.focus()
    }
    if (isTsqlEngine(engine)) {
      const docNl = view.state.doc.toString().includes('\r\n') ? '\r\n' : '\n'
      apply(formatSql(src, docNl))
      return
    }
    chunkFormat(engine, src).then(apply, () => view.focus())
  }
}

/** 行注释/反注释（SSMS 口径）：光标行或选区整行；工具图标与 Ctrl+/ 共用。
 *  注释符按页签方言：mssql/postgres='--'，mysql='#'（MySQL 的 -- 必须后跟空格才算注释）。 */
function makeCommentView(engineRef) {
  return (view, mode) => {
    const sel = view.state.selection.main
    const plan = planLineComments(view.state.doc.toString(), sel.from, sel.to, mode, engineRef.current)
    if (plan) {
      view.dispatch({
        changes: view.state.changes(plan.edits),
        selection: { anchor: plan.from, head: plan.to },
      })
    }
    view.focus()
  }
}

/** 元数据就绪后刷新仍开着的补全弹窗（LegacySQL ScheduleCompletionRetrigger 口径：
 * 只刷新开着的弹窗（Esc/已选定后不重开）；非 explicit 重启——explicit 会强制刷新目录。
 * pending 条目解决值=true 表示本次加载带来了候选；逐条就绪即刷新（列先到先并入，
 * 不等全库外键等最慢的一项）。 */
function scheduleCompletionRefresh(ctx2, promises) {
  const view = ctx2.view
  if (!view) return
  for (const p of promises) {
    Promise.resolve(p).then((hasData) => {
      if (hasData !== true) return
      if (view.destroyed || !currentCompletions(view.state).length) return
      view.dispatch({ userEvent: 'input.type' })
    }, () => {})
  }
}

/** 单个编辑器实例（每页签一个，卸载即销毁）。engine 随页签连接档案（缺省 mssql）：
 *  高亮按方言即时切换（lang Compartment）；T-SQL 专属的补全/lint/悬停/参数提示/格式化
 *  仅 mssql 引擎启用，其余引擎静默降级（方言语言服务 P3 随 chunk 提供）。 */
export function SqlEditor({ doc, engine = 'mssql', onChange, onSave, onSelection, onQuoteSelection, onStatus, completionCatalog, registerInsert }) {
  const hostRef = useRef(null)
  const viewRef = useRef(null)
  const engineRef = useRef(engine)
  engineRef.current = engine
  const [menu, setMenu] = useState(null)   // {x, y, text}
  const quoteRef = useRef(onQuoteSelection)
  quoteRef.current = onQuoteSelection
  const saveRef = useRef(onSave)
  saveRef.current = onSave
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const selectionRef = useRef(onSelection)
  selectionRef.current = onSelection
  const statusRef = useRef(onStatus)
  statusRef.current = onStatus
  const insertRef = useRef(registerInsert)
  insertRef.current = registerInsert
  // 目录透传 ref：补全源读最新目录（effect 只跑一次，闭包捕获会永远停在首帧空目录）
  const catalogRef = useRef(completionCatalog)
  catalogRef.current = completionCatalog
  const editorApiRef = useRef(null)   // { insert(text), replaceAll(text) }
  // 设置（外部存储）：开关经 Compartment 动态重配置，不重建编辑器（保住文档/撤销栈）
  const settings = useSettings()
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  const mkCompletion = () => autocompletion({
    override: [(ctx2) => {
      const res = makeCompletionSource(catalogRef.current)(ctx2)
      return res.then((r) => {
        if (r?.pending?.length) scheduleCompletionRefresh(ctx2, r.pending)
        return r
      })
    }],
    activateOnTyping: true,
    icons: true,
    maxRenderedOptions: 60,
    closeOnBlur: false,   // 允许拖补全列表自身滚动条（默认 true：mousedown 即关闭）
  })
  // MySQL/PG：统一补全源（lang-sql 只保留高亮；override 关掉其内置补全）
  const mkUnifiedCompletion = () => autocompletion({
    override: [(ctx2) => {
      const res = makeUnifiedCompletion(engineRef.current, () => catalogRef.current)(ctx2)
      return res.then((r) => {
        if (r?.pending?.length) scheduleCompletionRefresh(ctx2, r.pending)
        return r
      })
    }],
    activateOnTyping: true,
    icons: true,
    maxRenderedOptions: 60,
    closeOnBlur: false,
  })
  const mkHover = () => hoverTooltip((view, pos) => {
    const card = buildHoverCard(view.state.doc.toString(), pos, catalogRef.current)
    if (!card) return null
    return {
      pos: card.start,
      end: card.end,
      create: () => {
        const dom = renderHoverCard(card)
        // 缺料补拉后就地重渲染（LegacySQL prefetch 口径）；位置/标题变了说明已换词，放弃
        const pending = hoverMetadataRefresh(card, catalogRef.current)
        if (pending) {
          pending.then(() => {
            if (!dom.isConnected) return
            const next = buildHoverCard(view.state.doc.toString(), card.start, catalogRef.current)
            if (!next || next.start !== card.start || next.title !== card.title) return
            renderHoverCard(next, dom)
          }).catch(() => {})
        }
        return { dom }
      },
    }
  }, { hoverTimeDelay: 400 })
  const mkLint = () => tsqlLintExtensions(() => catalogRef.current)
  const compartmentsRef = useRef(null)

  useEffect(() => {
    if (!hostRef.current) return
    const saveKeymap = keymap.of([{
      key: 'Mod-s',
      preventDefault: true,
      run: () => { saveRef.current?.(); return true },
    }])
    // 格式化（Shift-Alt-F）：整篇或选区（SSMS 口径）——run 回调收 view 参数
    const formatKeymap = keymap.of([{
      key: 'Shift-Alt-f',
      preventDefault: true,
      run: (v) => { formatView(v); return true },
    }])
    // Ctrl+/ 行注释切换（SSMS / VS Code 同款）；布局需 Shift 打 "/" 的键盘一并接受
    const commentKeymap = keymap.of([
      { key: 'Mod-/', preventDefault: true, run: (v) => { commentView(v, 'toggle'); return true } },
      { key: 'Mod-Shift-/', preventDefault: true, run: (v) => { commentView(v, 'toggle'); return true } },
    ])
    const isTsql = isTsqlEngine(engineRef.current)
    const paramHint = createParamHint(() => catalogRef.current)
    const comp = {
      completion: new Compartment(),
      hover: new Compartment(),
      lint: new Compartment(),
      wrap: new Compartment(),
      lang: new Compartment(),
    }
    compartmentsRef.current = comp
    const on = settingsRef.current
    const state = EditorState.create({
      doc,
      extensions: [
        theme,
        lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(), foldGutter(),
        history(), indentOnInput(), bracketMatching(), closeBrackets(), highlightSelectionMatches(),
        snippetSession,
        comp.completion.of(on.completion ? (isTsql ? mkCompletion() : mkUnifiedCompletion()) : []),
        keymap.of([
          // 参数提示优先于补全：Esc 在补全未开时吃掉并锁定当前签名；Ctrl+Shift+Space 强制重开
          // 片段停靠会话中的 Esc 同时退出会话（参数提示仅 mssql，其余引擎直落 false 不拦截）
          { key: 'Escape', run: (v) => { clearSnippet(v); return isTsqlEngine(engineRef.current) ? paramHint.escape(v) : false } },
          { key: 'Ctrl-Shift-Space', run: (v) => (isTsqlEngine(engineRef.current) ? paramHint.force(v) : false) },
        ]),
        commentKeymap,   // 必须排在 defaultKeymap 前：后者自带 Mod-/（会插 "-- " 且规则不同）
        keymap.of([
          // Tab = 片段停靠位优先，其次接受当前补全（SSMS 口径）；都没有则落回缩进
          { key: 'Tab', run: (v) => advanceSnippet(v) || acceptCompletion(v) },
          ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab,
        ]),
        saveKeymap,
        formatKeymap,
        comp.lint.of(on.lint ? (isTsql ? mkLint() : linter(makeChunkLinter(engineRef.current, undefined, () => catalogRef.current))) : []),
        comp.hover.of(isTsql && on.hover ? mkHover() : []),
        comp.lang.of(sql({ dialect: dialectOf(engineRef.current) })),
        syntaxHighlighting(ssmsHighlight),
        comp.wrap.of(wrapExt(doc)),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) onChangeRef.current?.(u.state.doc.toString())
          if (u.docChanged || u.selectionSet) {
            setMenu(null)   // 键盘/编辑动作后收起右键菜单
            const sel = u.state.selection.main
            selectionRef.current?.({
              from: sel.from, to: sel.to,
              text: sel.empty ? '' : u.state.sliceDoc(sel.from, sel.to),
            })
            if (isTsqlEngine(engineRef.current)) paramHint.update(u.view)
          }
          if (u.focusChanged && !u.view.hasFocus) {
            if (isTsqlEngine(engineRef.current)) paramHint.blur()
            // 片段会话不跨焦点存活；updateListener 内不能同步 dispatch，排到下一拍
            const v = u.view
            setTimeout(() => { try { clearSnippet(v) } catch { /* 视图已销毁 */ } }, 0)
          }
        }),
      ],
    })
    const view = new EditorView({ state, parent: hostRef.current })
    viewRef.current = view
    paramHint.update(view)
    // 悬停即选中（键盘/鼠标同一行高亮）。CM 的 domEventHandlers 只挂 contentDOM，
    // 补全弹窗是其兄弟节点，需在编辑器根节点上原生监听；索引取 li.id 尾号，
    // 避免列表滚动后按渲染行序号算错（渲染的是 options 的一个窗口）。
    const hoverSelect = (event) => {
      const li = event.target?.closest?.('li')
      if (!li || !li.closest('.cm-tooltip-autocomplete')) return
      const m = /-(\d+)$/.exec(li.id)
      if (!m) return
      const idx = +m[1]
      if (selectedCompletionIndex(view.state) === idx) return
      view.dispatch({ effects: setSelectedCompletion(idx) })
    }
    view.dom.addEventListener('mousemove', hoverSelect)
    // 右键菜单：无选区时把光标落到点击处（粘贴/格式化以此为插入点）；点在选区内保留选区
    const onContextMenu = (event) => {
      if (event.target?.closest?.('.cm-tooltip')) return
      event.preventDefault()
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      const sel = view.state.selection.main
      if (pos != null && (sel.empty || pos < sel.from || pos > sel.to)) {
        view.dispatch({ selection: { anchor: pos } })
      }
      const cur = view.state.selection.main
      const text = cur.empty ? '' : view.state.sliceDoc(cur.from, cur.to)
      setMenu({ ...contextPoint(event, view.contentDOM), text })
    }
    view.dom.addEventListener('contextmenu', onContextMenu)
    editorApiRef.current = {
      insert: (text) => {
        const pos = view.state.selection.main.head
        const ins = normalizeInsert(String(text ?? ''))
        view.dispatch({ changes: { from: pos, insert: ins }, selection: { anchor: pos + ins.length } })
        view.focus()
      },
      replaceAll: (text) => {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
      },
      undo: () => { undo(view) },
      redo: () => { redo(view) },
      comment: () => commentView(view, 'comment'),
      uncomment: () => commentView(view, 'uncomment'),
    }
    insertRef.current?.(editorApiRef.current)
    return () => {
      view.dom.removeEventListener('mousemove', hoverSelect)
      view.dom.removeEventListener('contextmenu', onContextMenu)
      paramHint.destroy()
      view.destroy(); viewRef.current = null; editorApiRef.current = null
    }
  }, [])   // 每页签一实例：不随 doc 属性重建

  // 跨表面正文同步：页签文本已入共享仓（侧边/全屏两表面同一份），另一表面打字或
  // AI 写入都会改变本组件收到的 doc 属性；挂载视图不随属性重建（见上），这里显式对齐——
  // 内容一致时跳过（不打断本地光标），不一致时整篇替换。替换触发的 onChange 会把
  // 同值写回共享仓（幂等），不会形成回环。
  useEffect(() => {
    const v = viewRef.current
    const incoming = doc ?? ''
    if (!v || incoming === v.state.doc.toString()) return
    const comp = compartmentsRef.current
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: incoming },
      // 跨表面替换可能换成/换离超长行文本（如 AI 整篇写入）：折行策略跟着重定
      effects: comp ? comp.wrap.reconfigure(wrapExt(incoming)) : undefined,
    })
  }, [doc])

  // 设置开关/引擎切换 即时生效：Compartment 重配置，文档/撤销栈/滚动位置原样保留。
  // MySQL/PG 用统一补全引擎（自研，目录变化由 catalogRef 现读，无需重配置）；
  // mssql 用自研补全引擎；lang-sql 只负责高亮。
  useEffect(() => {
    const v = viewRef.current
    const comp = compartmentsRef.current
    if (!v || !comp) return
    const isTsql = isTsqlEngine(engine)
    v.dispatch({
      effects: [
        comp.completion.reconfigure(settings.completion ? (isTsql ? mkCompletion() : mkUnifiedCompletion()) : []),
        comp.hover.reconfigure(isTsql && settings.hover ? mkHover() : []),
        comp.lint.reconfigure(settings.lint ? (isTsql ? mkLint() : linter(makeChunkLinter(engine, undefined, () => catalogRef.current))) : []),
        comp.lang.reconfigure(sql({ dialect: dialectOf(engine) })),
      ],
    })
  }, [engine, settings.completion, settings.hover, settings.lint])

  // 字体/字号改的是根节点 CSS 变量，CodeMirror 需重量测字符宽度（行高、折行重排）
  useEffect(() => {
    viewRef.current?.requestMeasure()
  }, [settings.fontFamily, settings.fontSize])

  /** 右键复制：菜单打开时已锁定选区文本。 */
  const doCopy = async (text) => {
    try {
      await copyText(text)
      statusRef.current?.(`已复制 ${text.length} 字符`)
      viewRef.current?.focus()
    } catch (e) {
      statusRef.current?.(`复制失败：${e.message}`)
    }
  }

  /** 右键粘贴：在光标/选区处插入剪贴板文本。 */
  const doPaste = async () => {
    const v = viewRef.current
    if (!v) return
    const text = await readClipboardText()
    if (text == null) {
      statusRef.current?.('粘贴失败：无法读取剪贴板（请用 Ctrl+V）')
      v.focus()
      return
    }
    if (text) {
      const sel = v.state.selection.main
      // navigator.clipboard.readText() 原样返回 Windows 剪贴板的 \r\n；先归一再按其长度定锚点
      const insert = normalizeInsert(text)
      v.dispatch({
        changes: { from: sel.from, to: sel.to, insert },
        selection: { anchor: sel.from + insert.length },
      })
    }
    v.focus()
  }

  /** 右键全选（SSMS 口径）：整篇选中，焦点回编辑器，便于接着 Ctrl+C 或整篇执行。 */
  const doSelectAll = () => {
    const v = viewRef.current
    if (!v) return
    selectAll(v)
    v.focus()
  }

  // 格式化入口（右键菜单/命令栏共用）：非 mssql 引擎内部静默跳过（方言格式化器 P3 提供）
  const formatView = useMemo(() => makeFormatView(engineRef), [])
  const commentView = useMemo(() => makeCommentView(engineRef), [])
  const doFormat = () => { if (viewRef.current) formatView(viewRef.current) }

  return (
    <>
      <div className="dbw-editor" ref={hostRef} />
      {menu ? (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}
          items={[
            {
              label: '复制', hint: 'Ctrl+C',
              disabled: !menu.text,
              title: menu.text ? undefined : '请先选中要复制的代码',
              onClick: () => doCopy(menu.text),
            },
            { label: '粘贴', hint: 'Ctrl+V', onClick: doPaste },
            { label: '全选', hint: 'Ctrl+A', onClick: doSelectAll },
            {
              label: '格式化代码', hint: 'Shift+Alt+F',
              title: '有选区时只格式化选区，否则格式化整篇',
              onClick: doFormat,
            },
            { sep: true },
            {
              label: '引用选中代码到会话',
              disabled: !menu.text.trim(),
              title: menu.text.trim() ? undefined : '请先在编辑器中选中代码',
              onClick: () => quoteRef.current?.(menu.text),
            },
          ]} />
      ) : null}
    </>
  )
}

/** 页签条 + 编辑器 + 打开/保存。tab: {id,title,filePath,dirty,text,connected} */
export function EditorTabs({ tabs, activeId, onSelect, onClose, onText, onSaveTab, onOpenFile, onNewTab, connection }) {
  return (
    <div className="dbw-editor-col">
      <div className="dbw-tabbar">
        <div className="dbw-tabs">
          {tabs.map((t) => (
            <button key={t.id}
              className={'dbw-tab' + (t.id === activeId ? ' active' : '')}
              onClick={() => onSelect(t.id)}
          >
              <span className="dbw-tab-dot" data-dirty={t.dirty ? '1' : '0'} />
              {t.title}
              <span className="dbw-tab-conn" data-on={connection && connection.tabId === t.id && connection.connected ? '1' : '0'}>●</span>
              <span className="dbw-tab-x" onClick={(e) => { e.stopPropagation(); onClose(t.id) }}>×</span>
            </button>
          ))}
        </div>
        <div className="dbw-tabbar-actions">
          <button className="dbw-mini" title="新建查询" onClick={onNewTab}><IconPlus /></button>
          <button className="dbw-mini" title="打开 .sql 文件" onClick={onOpenFile}><IconFolder /></button>
          <button className="dbw-mini" title="保存 (Ctrl+S)" onClick={() => onSaveTab(activeId)}><IconSave /></button>
        </div>
      </div>
    </div>
  )
}
