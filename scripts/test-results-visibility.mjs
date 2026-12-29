// 结果区显隐：自动重开只对内容有效——内容没了（重开面板后结果不恢复、切库清空）即收回，不再留一块
// 「（尚无结果——执行查询后显示）」占位；用户手动点开的（命令栏按钮 / 快捷键）不收。
// 内容按页签分槽：切页签各回各的结果/收回，别页签的内容与执行态都不替本页签撑开结果区。
// 两层对账，全部走真实源码（esbuild 转 JSX → 桩 React 直调组件函数）：
//   ① resultsPaneEmpty ↔ ResultsPane 真实渲染树：逐态断言「判空 ⟺ 树里出现占位文案」；
//   ② WorkbenchPage 真实渲染（子组件不展开，只看宿主 data-hidden / 命令栏按钮 data-on）走查场景：
//      重开恢复（含上次最大化、上次手动点开）、手动点开/收起（按钮 + 快捷键）、执行出结果、执行中不闪、
//      ✕ 后再执行自动重开、切库清空、分析/计划出错、工具回显、AI 新建页签、双页签切换跟切换——
//      每步核对「显示 ⟺ 开关位 ∧（本页签有内容 ∨ 手动点开）」，且占位可见时必然是手动点开。
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { transformSync } from 'esbuild'
import * as XLSX from 'xlsx'

const CLIENT = fileURLToPath(new URL('../src/client/', import.meta.url))
const PLACEHOLDER = '（尚无结果——执行查询后显示）'
const TABS_KEY = 'dsh-db-plugin.tabs.v2'

// ── 桩 React：钩子槽按调用序落位（同一组件各次渲染调用序稳定）──
let hooks
function fakeReact() {
  // memo 钩子保引用：依赖不变时沿用上次结果（否则依赖它们的 effect 每次渲染都重跑，渲染不收敛）
  const keep = (make) => (fn, deps) => {
    const i = hooks.cursor++, prev = hooks.slots[i]
    if (prev && deps && prev.deps?.every((d, k) => d === deps[k])) return prev.value   // 空依赖 = 永远保引用
    const entry = { deps, value: make(fn) }
    hooks.slots[i] = entry
    return entry.value
  }
  return {
    Component: class { constructor(props) { this.props = props } },   // 错误边界只作元素出现，不实例化
    memo: (fn) => fn,
    forwardRef: (fn) => fn,
    useCallback: keep((fn) => fn),
    useMemo: keep((fn) => fn()),
    useLayoutEffect() {},
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    useRef(value) {
      const i = hooks.cursor++
      return hooks.slots[i] ??= { current: value }
    },
    useState(value) {
      const owner = hooks, i = owner.cursor++
      if (!(i in owner.slots)) owner.slots[i] = typeof value === 'function' ? value() : value
      return [owner.slots[i], (next) => {
        const prev = owner.slots[i]
        owner.slots[i] = typeof next === 'function' ? next(prev) : next
        owner.dirty ||= owner.slots[i] !== prev
      }]
    },
    useEffect(fn, deps) {
      const i = hooks.cursor++, prev = hooks.slots[i]
      if (prev && deps?.every((dep, k) => dep === prev.deps?.[k])) return
      const entry = { deps, cleanup: null }
      hooks.slots[i] = entry
      hooks.effects.push(() => { prev?.cleanup?.(); entry.cleanup = fn() })
    },
  }
}
let owner
const jsx = (type, props, key) => ({ type, props, key })

// ── 真实源码装载：每个 .js/.jsx 现转现评（单 realm）；重依赖与子组件按导入名替换成桩 ──
async function loadClient(apiOverrides = {}) {
  const listeners = new Map()
  const on = (type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) }
  const off = (type, fn) => listeners.get(type)?.delete(fn)
  const store = new Map()
  // 连接档案（id=1，SQL Server 口径）：场景里由连接下拉 onPick('1') 选用
  store.set('dsh-db-plugin.profiles.v1', JSON.stringify([
    { id: 1, name: 'Mock', engine: 'mssql', server: 'mock', authType: 'sql', user: 'sa' },
  ]))
  const target = () => ({ style: {}, appendChild() {}, remove() {} })
  class Element { closest() { return null } }
  const document = {
    createElement: (tag) => (tag === 'canvas' ? { getContext: () => ({ measureText: (text) => ({ width: text.length * 7 }) }) } : target()),
    addEventListener: on, removeEventListener: off,
    documentElement: { classList: { add() {}, remove() {} } },
    body: target(),
    visibilityState: 'visible',
  }
  const window = { addEventListener: on, removeEventListener: off, innerWidth: 1280, innerHeight: 800 }
  const context = createContext({
    console, document, window, Element,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)) },
      removeItem: (k) => { store.delete(k) },
    },
    // 定时器一律不触发：轮询/防抖/落盘不干扰断言，落盘由 pagehide 兜底显式触发
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    performance: { now: () => Date.now() },
  })
  // 未列出的 api 一律回空对象（各调用点本就按可选字段取值）
  const api = new Proxy({
    history: async () => ({ items: [] }),
    connect: async () => ({ serverName: 'MOCK', login: 'sa', currentDb: 'master' }),
    databases: async () => ({ databases: ['master', 'other'] }),
    ...apiOverrides,
  }, { get: (target, k) => (k in target ? target[k] : async () => ({})) })
  const stubs = {
    'react': fakeReact(),
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    'react-dom': { createPortal: (children) => children, flushSync: (fn) => fn() },
    'xlsx': XLSX,
    './api.js': { api },
    './editor.jsx': { SqlEditor() {} },
    './tree.jsx': { ConnectionPanel() {} },
    './dialog.jsx': { PromptDialog() {}, ExportDialog() {}, SqlFileDialog() {} },
    './settingsdialog.jsx': { SqlSettingsDialog() {} },
    './planview.jsx': { PlanView() {} },
    './contextmenu.jsx': { ContextMenu() {}, contextPoint: () => ({ x: 0, y: 0 }) },
    './clipboard.js': { copyText: async () => {} },
  }
  const cache = new Map()
  const load = (spec, from) => {
    const file = [spec, `${spec}.js`, `${spec}.jsx`].map((p) => resolve(from, p)).find((p) => existsSync(p))
    assert.ok(file, `Unexpected import: ${spec} (from ${from})`)
    if (cache.has(file)) return cache.get(file)
    const module = { exports: {} }
    cache.set(file, module.exports)
    const { code } = transformSync(readFileSync(file, 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'cjs' })
    const require = (id) => (stubs[id] ?? (id.startsWith('.') ? load(id, dirname(file)) : assert.fail(`Unexpected import: ${id} (from ${file})`)))
    runInContext(`(function (module, exports, require) {\n${code}\n})`, context)(module, module.exports, require)
    cache.set(file, module.exports)
    return module.exports
  }
  const client = load('./workbench.jsx', CLIENT)
  const results = load('./results.jsx', CLIENT)   // 与工作台导入的是同一模块实例（走同一缓存）
  return {
    ...client,
    ResultsPane: results.ResultsPane,
    resultsPaneEmpty: results.resultsPaneEmpty,
    store, Element,
    emit: (type, ev = {}) => { for (const fn of [...(listeners.get(type) ?? [])]) fn(ev) },
  }
}

function mount(fn, props) {
  owner = { slots: [], cursor: 0, effects: [], dirty: false }
  const self = { slots: owner.slots }
  return {
    render(next = props) {
      let tree
      for (let guard = 0; guard < 200; guard++) {
        hooks = owner
        owner.cursor = 0; owner.dirty = false
        tree = fn(next)
        while (owner.dirty) { owner.cursor = 0; owner.dirty = false; tree = fn(next) }
        const effects = owner.effects.splice(0)
        if (!effects.length) return tree
        for (const effect of effects) effect()   // effect 内的 setState 置脏 → 再渲染一轮
      }
      assert.fail('render did not settle')
    },
    unmount() { for (const slot of self.slots) slot?.cleanup?.() },
  }
}

function nodes(tree, match) {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap((child) => nodes(child, match))
  return [...(match(tree) ? [tree] : []), ...nodes(tree.props?.children, match)]
}
const one = (tree, pred, label) => {
  const found = nodes(tree, pred)
  assert.equal(found.length, 1, `expected exactly one ${label}, got ${found.length}`)
  return found[0]
}
const tick = () => new Promise((r) => setImmediate(r))
// 挂载/交互后的异步落地（api 桩、微任务链）→ 渲染到稳
async function settle(app) { for (let i = 0; i < 6; i++) { await tick(); app.render() } }

// ══ ① 判空 ↔ ResultsPane 真实渲染树 ══
{
  const client = await loadClient()
  const { ResultsPane, resultsPaneEmpty } = client
  const hasPlaceholder = (tree) => nodes(tree, (n) => n.props?.className === 'dbw-hint')
    .some((n) => n.props.children === PLACEHOLDER)
  const SET = { columns: [{ name: 'n' }], rows: [[1]] }
  const results = [
    ['null', null],
    ['空对象', {}],
    ['无结果集无消息', { sets: [], messages: [] }],
    ['仅消息', { sets: [], messages: ['(3 行受影响)'] }],
    ['仅结果集', { sets: [SET], messages: [] }],
    ['结果集+消息', { sets: [SET], messages: ['x'] }],
    ['分析强制消息页（空）', { sets: [], messages: [], view: 'messages' }],
    ['分析强制消息页（留着网格）', { sets: [SET], messages: [], view: 'messages' }],
    ['错误消息', { sets: [], messages: [{ text: 'boom', isError: true }] }],
  ]
  let placeholders = 0
  for (const [label, result] of results) {
    for (const planResult of [null, { planXmls: ['<ShowPlanXML />'] }]) {
      for (const error of [null, 'boom']) {
        for (const running of [false, true]) {
          const name = `${label}｜计划${planResult ? '有' : '无'}｜错误${error ? '有' : '无'}｜执行${running ? '中' : '完'}`
          const tree = mount(ResultsPane, { result, planResult, error, running }).render()
          const shown = hasPlaceholder(tree)
          assert.equal(resultsPaneEmpty(result, planResult, error, running), shown, `${name}：判空须与渲染树一致`)
          placeholders += shown
        }
      }
    }
  }
  // 只有「无结果集且无消息、无计划/错误、未在执行、非强制消息页」才是占位（null / {} / 空集空消息）
  assert.equal(placeholders, 3, 'placeholder state count')
  assert.equal(resultsPaneEmpty(null, null, null, false), true)
  assert.equal(resultsPaneEmpty({ sets: [SET], messages: [] }, null, null, false), false)
  console.log(`Results pane empty-check: ${results.length * 2 * 2 * 2} states agree with the rendered tree`)
}

// ══ ② WorkbenchPage 场景走查 ══
const SET = { columns: [{ name: 'n' }], rows: [[1]] }
const tab = (extra = {}) => ({
  id: 't2', title: '查询 2', filePath: null, dirty: false, text: 'select 1', profileId: null, database: null,
  connected: false, databases: [], resultVisible: false, resultMax: false, ...extra,
})
const seed = (client, extra) => client.store.set(TABS_KEY, JSON.stringify({ tabs: [tab(extra)], activeId: 't2', seq: 3 }))
const open = async (client, extra) => {
  seed(client, extra)
  const app = mount(client.WorkbenchPage, {})
  await settle(app)
  return app
}

/** 读当前显隐 + 落盘的页签开关位；shown=期望结果区显示。占位可见 ⇒ 必然是手动点开。 */
function check(app, client, label, shown) {
  const tree = app.render()
  const host = one(tree, (n) => n.props?.className === 'dbw-results-host', '.dbw-results-host')
  const editor = one(tree, (n) => n.props?.className === 'dbw-editor-host', '.dbw-editor-host')
  const toggle = one(tree, (n) => n.type === 'button' && n.props.className === 'dbw-icon dbw-cmd-results', 'results toggle')
  const pane = one(tree, (n) => n.type === client.ResultsPane, 'ResultsPane')
  client.emit('pagehide')   // 落盘兜底：读页签原始开关位（resultVisible / resultManual / resultMax）
  const doc = JSON.parse(client.store.get(TABS_KEY))
  const t = doc.tabs.find((x) => x.id === doc.activeId)
  const empty = client.resultsPaneEmpty(pane.props.result, pane.props.planResult, pane.props.error, pane.props.running)
  const rule = !!t.resultVisible && (!!t.resultManual || !empty)
  assert.equal(host.props['data-hidden'] === '0', rule, `${label}：结果区显示须等于「开关位 ∧（有内容 ∨ 手动点开）」`)
  assert.equal(toggle.props['data-on'] === '1', rule, `${label}：命令栏按钮高亮须与结果区一致`)
  assert.equal(rule, shown, `${label}：期望结果区${shown ? '显示' : '收起'}`)
  assert.equal(editor.props['data-hidden'] === '1', rule && !!t.resultMax, `${label}：编辑器只在结果区实际显示且最大化时让位`)
  assert.ok(toggle.props.title.startsWith(rule ? '结果区：显示中' : '结果区：已隐藏'), `${label}：按钮提示须与显隐一致`)
  if (rule && empty) assert.equal(t.resultManual, true, `${label}：占位可见时必须是手动点开`)
  return { tree, toggle, t, empty, pane }
}

const connect = async (app) => {
  const picker = one(app.render(), (n) => n.type?.name === 'ConnDropdown', 'ConnDropdown')
  await picker.props.onPick('1')
  await settle(app)
}
// ── 双页签场景（结果跟着页签切换）：tA 活动在前，tB 备用；开关位可分别种入 ──
const mkTab = (id, title, extra = {}) => ({
  id, title, filePath: null, dirty: false, text: 'select 1', profileId: null, database: null,
  connected: false, databases: [], resultVisible: false, resultMax: false, resultManual: false, ...extra,
})
const seed2 = (client, aExtra = {}, bExtra = {}) => client.store.set(TABS_KEY, JSON.stringify({
  tabs: [mkTab('tA', '查询 A', aExtra), mkTab('tB', '查询 B', bExtra)], activeId: 'tA', seq: 5,
}))
const open2 = async (client, aExtra = {}, bExtra = {}) => {
  seed2(client, aExtra, bExtra)
  const app = mount(client.WorkbenchPage, {})
  await settle(app)
  return app
}
const tabBtn = (tree, id) => one(tree, (n) => n.props?.['data-tab-id'] === id, `tab ${id}`)
/** 活动页签槽里的结果首行首列：断言内容确实跟着页签走（mock 按页签 id 回数据） */
const firstCell = (client, tree) => {
  const pane = one(tree, (n) => n.type === client.ResultsPane, 'ResultsPane')
  return pane.props.result?.sets?.[0]?.rows?.[0]?.[0]
}
const queryApiByTab = () => ({
  query: async (tabId) => ({ sets: [{ columns: [{ name: 't' }], rows: [[String(tabId)]] }], messages: [], durationMs: 4 }),
})
const execButton = (tree) => one(tree, (n) => n.type === 'button' && n.props.className === 'dbw-icon exec', 'exec button')
const dbPicker = (tree) => one(tree, (n) => n.type?.name === 'DbDropdown', 'DbDropdown')
const queryApi = (sets = [SET]) => ({ query: async () => ({ sets, messages: [], durationMs: 4 }) })

// S1 重开面板：上次执行自动展开过（开关位随页签恢复，结果只是内存态不恢复）→ 收回，不留占位
{
  const client = await loadClient(queryApi())
  const app = await open(client, { resultVisible: true })
  check(app, client, '重开恢复（上次执行自动展开）', false)
  app.unmount()
}
// S1b 上次还是最大化：结果区收回的同时编辑器必须露出来（不能两块都藏 = 整块空白）
{
  const client = await loadClient(queryApi())
  const app = await open(client, { resultVisible: true, resultMax: true })
  check(app, client, '重开恢复（上次最大化）', false)
  app.unmount()
}
// S1c 上次是用户手动点开的：没内容也照旧展开（例外口径），且按钮高亮
{
  const client = await loadClient(queryApi())
  const app = await open(client, { resultVisible: true, resultManual: true })
  const { empty } = check(app, client, '重开恢复（上次手动点开）', true)
  assert.equal(empty, true, '手动点开的重开态显示的正是占位')
  app.unmount()
}
// S2 手动点开 / 收起：命令栏按钮与快捷键（Ctrl+Alt+R）同源；点开记手动、收起清手动
{
  const client = await loadClient(queryApi())
  const app = await open(client)
  check(app, client, '新页签默认', false)
  check(app, client, '点开前', false).toggle.props.onClick()
  const opened = check(app, client, '手动点开', true)
  assert.equal(opened.t.resultManual, true, '点开须记手动')
  // 快捷键：rootRef 在桩里不会被赋值（React 的 ref 协议不走），手动接上根节点
  const root = one(opened.tree, (n) => n.props?.className === 'dbw-root', '.dbw-root')
  root.props.ref.current = { contains: () => true, querySelector: () => null }
  const key = (k, mods) => client.emit('keydown', {
    key: k, repeat: false, defaultPrevented: false, target: new client.Element(), preventDefault() {}, stopPropagation() {}, ...mods,
  })
  key('r', { ctrlKey: true, altKey: true })
  const closed = check(app, client, '快捷键收起', false)
  assert.equal(closed.t.resultManual, false, '收起须清手动')
  key('r', { ctrlKey: true, altKey: true })
  check(app, client, '快捷键点开', true)
  key('r', { ctrlKey: false, altKey: false })   // 无修饰键不触发
  check(app, client, '无修饰键不触发', true).toggle.props.onClick()
  check(app, client, '按钮收起', false)
  app.unmount()
}
// S3 执行出结果自动展开 → ✕ 收起 → 再执行照旧自动重开（原裁定不变）
{
  const client = await loadClient(queryApi())
  const app = await open(client)
  await connect(app)
  check(app, client, '连接后未执行', false)
  await execButton(app.render()).props.onClick()
  const ran = check(app, client, '执行出结果', true)
  assert.equal(ran.empty, false, '执行后有内容')
  assert.ok(!ran.t.resultManual, '自动展开不记手动')
  one(ran.tree, (n) => n.type === client.ResultsPane, 'ResultsPane').props.onClear()
  const cleared = check(app, client, '✕ 收起', false)
  assert.ok(!cleared.t.resultManual)
  await execButton(app.render()).props.onClick()
  check(app, client, '✕ 后再执行自动重开', true)
  app.unmount()
}
// S4 执行中不闪：结果区原样保持（已展开的不收回、未展开的不抢开），落地后按内容开
{
  const slow = () => {
    let release
    const promise = new Promise((r) => { release = r })
    return { promise, release }
  }
  for (const before of [false, true]) {
    const gate = slow()
    const client = await loadClient({ query: async () => await gate.promise })
    const app = await open(client, before ? { resultVisible: true, resultManual: true } : {})
    await connect(app)
    const pending = execButton(app.render()).props.onClick()
    await settle(app)
    one(app.render(), (n) => n.props?.className === 'dbw-progress' && n.props['data-on'] === '1', 'running progress bar')
    const during = check(app, client, `执行中（此前${before ? '已展开' : '未展开'}）`, before)
    assert.equal(during.empty, false, '执行中不算占位（已展开的不收回）')
    assert.equal(during.pane.props.result, null, '执行中的确没有结果')
    gate.release({ sets: [SET], messages: [], durationMs: 4 })
    await pending
    check(app, client, `执行落地（此前${before ? '已展开' : '未展开'}）`, true)
    app.unmount()
  }
}
// S5 切库清空结果：自动展开的结果区随之收回；手动点开的不收
{
  const client = await loadClient(queryApi())
  const app = await open(client)
  await connect(app)
  await execButton(app.render()).props.onClick()
  check(app, client, '执行出结果', true)
  await dbPicker(app.render()).props.onPick('other')
  const switched = check(app, client, '切库清空结果', false)
  assert.equal(switched.empty, true, '切库后结果已清空')
  assert.ok(!switched.t.resultManual)
  check(app, client, '切库后', false).toggle.props.onClick()
  check(app, client, '切库后手动点开', true)
  await dbPicker(app.render()).props.onPick('master')
  const manual = check(app, client, '手动点开后再切库', true)
  // ✕ 清掉手动标记：之后的自动展开仍是「内容绑定」，再切库照旧收回
  manual.pane.props.onClear()
  check(app, client, '✕ 收起手动点开的', false)
  await execButton(app.render()).props.onClick()
  check(app, client, '✕ 后执行自动展开', true)
  await dbPicker(app.render()).props.onPick('other')
  check(app, client, '✕ 过后的自动展开再切库', false)
  app.unmount()
}
// S6 分析 / 计划出错 / 工具回显 / AI 新建页签：各有内容（或消息），照旧自动展开；新页签默认收起
{
  const client = await loadClient({
    parse: async () => ({}),
    plan: async () => { throw new Error('plan boom') },
  })
  const app = await open(client)
  await connect(app)
  const planButtons = nodes(app.render(), (n) => n.type === 'button' && n.props.className === 'dbw-icon dbw-cmd-plan')
  assert.equal(planButtons.length, 2, 'plan buttons')
  await planButtons[0].props.onClick()
  const failed = check(app, client, '计划出错', true)
  assert.equal(failed.empty, false, '错误算内容（错误必须可见）')
  const parseButton = one(failed.tree, (n) => n.type === 'button' && n.props.className === 'dbw-icon dbw-cmd-parse', 'parse button')
  await parseButton.props.onClick()
  const parsed = check(app, client, '分析', true)
  assert.equal(parsed.empty, false)
  app.unmount()
}
{
  const client = await loadClient({ pendingResults: async () => ({ result: { id: 'e1', sets: [SET], messages: [], durationMs: 3 } }) })
  const app = await open(client)
  check(app, client, '工具回显到达', true)
  app.unmount()
}
{
  const client = await loadClient({ editorPending: async () => ({ edits: [{ tabId: 't9', title: 'AI', text: 'select 2' }], cursor: 1 }) })
  const app = await open(client, { resultVisible: true })
  check(app, client, 'AI 新建页签', false)
  const doc = JSON.parse(client.store.get(TABS_KEY))
  assert.deepEqual([doc.activeId, doc.tabs.length], ['t9', 2])
  const created = doc.tabs.find((x) => x.id === 't9')
  assert.deepEqual([created.resultVisible, created.resultMax, created.resultManual], [false, false, false], '新页签三项开关位缺省全关')
  app.unmount()
}
// S7 双页签各回各的结果：切到无结果的页签收回、切回原页签内容照旧；两页签都执行过后互不串台
// （各显示各自的数据，而不是工作台级全局最后一份——回归：结果区不跟着页签切换）
{
  const client = await loadClient(queryApiByTab())
  const app = await open2(client)
  await connect(app)
  await execButton(app.render()).props.onClick()
  check(app, client, 'A 执行出结果', true)
  assert.equal(firstCell(client, app.render()), 'tA', 'A 显示 A 的数据')
  tabBtn(app.render(), 'tB').props.onClick()
  check(app, client, '切到无结果页签收回', false)
  tabBtn(app.render(), 'tA').props.onClick()
  const back = check(app, client, '切回 A 显示', true)
  assert.equal(firstCell(client, back.tree), 'tA', '切回内容不丢')
  tabBtn(app.render(), 'tB').props.onClick()
  await connect(app)
  await execButton(app.render()).props.onClick()
  const bres = check(app, client, 'B 执行出结果', true)
  assert.equal(firstCell(client, bres.tree), 'tB', 'B 显示 B 自己的数据')
  tabBtn(app.render(), 'tA').props.onClick()
  const a = check(app, client, '切回 A', true)
  assert.equal(firstCell(client, a.tree), 'tA', 'A 不被 B 的结果串台')
  app.unmount()
}
// S8 重开残留开关位的页签（报修主场景）：上次会话 B 执行过（开关位 true 随页签落盘），重开后结果
// 不恢复、结果区收回；此时在 A 执行出新结果，切到 B 不得把 A 的内容当 B 的显示而撑开结果区
{
  const client = await loadClient(queryApiByTab())
  const app = await open2(client, {}, { resultVisible: true })
  tabBtn(app.render(), 'tB').props.onClick()
  check(app, client, '重开残留开关位页签收回', false)
  tabBtn(app.render(), 'tA').props.onClick()
  await connect(app)
  await execButton(app.render()).props.onClick()
  check(app, client, 'A 执行出结果', true)
  tabBtn(app.render(), 'tB').props.onClick()
  check(app, client, 'A 的结果不替残留开关位的 B 撑开结果区', false)
  app.unmount()
}
// S9 执行归发起页签：A 执行中切到 B，B 不亮执行态、不借「执行中」撑开结果区（残留开关位也不行）；
// 落地后切回 A 照常出结果（结果仍落发起页签的槽）
{
  let release
  const client = await loadClient({
    query: async (tabId) => await new Promise((r) => { release = () => r({ sets: [{ columns: [{ name: 't' }], rows: [[String(tabId)]] }], messages: [], durationMs: 4 }) }),
  })
  const app = await open2(client, {}, { resultVisible: true })
  await connect(app)
  const pending = execButton(app.render()).props.onClick()
  await settle(app)
  tabBtn(app.render(), 'tB').props.onClick()
  check(app, client, '执行中切到残留开关位的 B：不亮执行态不撑开', false)
  release()
  await pending
  tabBtn(app.render(), 'tA').props.onClick()
  const done = check(app, client, '执行落地切回 A', true)
  assert.equal(firstCell(client, done.tree), 'tA', '结果落回发起页签 A')
  app.unmount()
}
console.log('Results visibility: all checks passed')
