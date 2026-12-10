import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transform } from 'esbuild'
import * as XLSX from 'xlsx'
import * as gridfilter from '../src/shared/gridfilter.js'

const source = readFileSync(new URL('../src/client/results.jsx', import.meta.url), 'utf8')
const { code } = await transform(source + '\nexport { GridBody }', { loader: 'jsx', jsx: 'automatic', format: 'cjs' })
const listeners = new Map()
const classes = new Set()
const window = {
  addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) },
  removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
}
let hooks
const react = {
  memo: (fn) => fn,
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useLayoutEffect() {},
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
const jsx = (type, props, key) => ({ type, props, key })
const module = { exports: {} }
runInNewContext(code, {
  module, exports: module.exports, window,
  setTimeout: () => 0, clearTimeout: () => {},
  document: {
    createElement: () => ({ getContext: () => ({ measureText: (text) => ({ width: text.length * 7 }) }) }),
    documentElement: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } },
  },
  require(id) {
    if (id === 'react') return react
    if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' }
    if (id === 'react-dom') return { flushSync: (fn) => fn() }
    if (id === 'xlsx') return XLSX
    if (id === './planview.jsx') return { PlanView() {} }
    if (id === './api.js') return { api: {} }
    if (id === './contextmenu.jsx') return { ContextMenu() {}, contextPoint: () => ({ x: 0, y: 0 }) }
    if (id === './clipboard.js') return { copyText: async () => {} }
    if (id === '../shared/gridfilter.js') return gridfilter
    throw new Error('Unexpected import: ' + id)
  },
})
const { GridBody, xlsxBytes, buildClipText, exportFilterSpec } = module.exports
function mount(set) {
  const owner = { slots: [], cursor: 0, effects: [], dirty: false }
  return {
    set,
    render() {
      let tree
      do {
        hooks = owner
        owner.cursor = 0; owner.dirty = false
        tree = GridBody({ set: this.set, index: 0, filter: '' })
      } while (owner.dirty)
      for (const effect of owner.effects.splice(0)) effect()
      return tree
    },
    unmount() { for (const slot of owner.slots) slot?.cleanup?.() },
  }
}
function nodes(tree, match) {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap((child) => nodes(child, match))
  return [...(match(tree) ? [tree] : []), ...nodes(tree.props?.children, match)]
}
function widths(tree) { return nodes(tree, (n) => n.type === 'col').map((n) => n.props.style.width) }
function handle(tree, index) { return nodes(tree, (n) => n.props?.className === 'dbw-col-resize')[index] }
function event(extra = {}) { return { clientX: 100, clientY: 100, pointerId: 1, button: 0, buttons: 1, preventDefault() {}, stopPropagation() {}, ...extra } }
function send(type, ev = event()) { for (const fn of [...(listeners.get(type) ?? [])]) fn(ev) }
function resize(app, index, delta) {
  const h = handle(app.render(), index)
  assert.ok(h, `Missing resize handle for column ${index}`)
  h.props.onPointerDown(event())
  send('pointermove', event({ clientX: 100 + delta }))
  send('pointerup')
  return app.render()
}
const set = { columns: [{ name: 'Id' }, { name: 'Description' }], rows: [[2, 'x'.repeat(60)], [1, 'short']] }
const app = mount(set)
const original = widths(app.render())
assert.deepEqual(Array.from(nodes(app.render(), (n) => n.props?.clips)[0].props.clips), original.slice(1).map((w) => Math.max(8, Math.ceil((w - 22) / 6.5) + 2)))
assert.ok(handle(app.render(), 0), 'Missing row-number resize handle')
assert.equal(handle(app.render(), 0).props['aria-label'], '调整行号列宽')
let tree = resize(app, 1, 100)
assert.deepEqual(widths(tree), [original[0], original[1] + 100, original[2]])
assert.equal(nodes(tree, (n) => n.props?.className === 'dbw-th-btn on').length, 0, 'Resizing must not sort')
tree = resize(app, 0, 80)
assert.deepEqual(widths(tree), [original[0] + 80, original[1] + 100, original[2]])
assert.equal(nodes(tree, (n) => n.type === 'table')[0].props.style.width, widths(tree).reduce((a, b) => a + b, 1))
tree = resize(app, 0, -1000)
assert.equal(widths(tree)[0], 40)
tree = resize(app, 1, -1000)
assert.equal(widths(tree)[1], 70)
// 列头点击排序已移除：th 不带 onClick / 排序光标类；排序只留 hover 显形的 ↑/↓ 钮
const titledTh = nodes(tree, (n) => n.type === 'th' && n.props?.title)
const headers = titledTh.filter((h) => h.props.className === undefined)
assert.equal(headers.length, 2)
for (const h of headers) {
  assert.equal(h.props.onClick, undefined, 'Header must not click-sort')
  assert.equal(h.props.className, undefined, 'Header must not carry the old sort-click class')
}
const cornerTh = titledTh.find((h) => h.props.className === 'dbw-rownum')
assert.ok(cornerTh, 'Missing select-all corner')
assert.equal(typeof cornerTh.props.onClick, 'function', 'Corner must select all')
assert.equal(tree.props.onClickCapture, undefined, 'Grid area must not intercept header clicks')
assert.equal(tree.props.onPointerDownCapture, undefined, 'Grid area must not track resize clicks')
// hover 显形动作钮时列名去掉省略号（裁切而非 ...）
const wrap = nodes(tree, (n) => n.props?.className === 'dbw-grid-wrap')[0]
const hoverCell = { tagName: 'TH', cellIndex: 2 }
wrap.props.onMouseOver({ target: { closest: () => hoverCell } })
tree = app.render()
const labels = nodes(tree, (n) => n.props?.className === 'dbw-grid-colname')
assert.equal(labels[1].props.style.textOverflow, 'clip', 'Hovered header must not ellipsize')
assert.equal(labels[1].props.style.paddingRight, 53, 'Three hover buttons reserve their width')
wrap.props.onMouseLeave()
tree = app.render()
assert.equal(nodes(tree, (n) => n.props?.className === 'dbw-grid-colname')[1].props.style, null, 'Idle header keeps default style')
// 选区：数据格单击/Shift 扩展、行号整行、角钮全选（对照 SqlResultGrid CellOrRowHeader）
const selElements = (t) => nodes(t, (n) => n.props && 'sel' in n.props)
const tdTarget = (ri, cellIndex) => {
  const tr = { dataset: { ri: String(ri) }, classList: { contains: () => false } }
  const td = { cellIndex, closest: (sel) => (sel === 'td' ? td : sel === 'tr' ? tr : null) }
  return td
}
const down = (ri, cellIndex, shiftKey = false) => {
  const tbody = nodes(app.render(), (n) => n.type === 'tbody')[0]
  tbody.props.onPointerDown({ button: 0, shiftKey, target: tdTarget(ri, cellIndex), preventDefault() {} })
  send('pointerup')
  return app.render()
}
let selTree = down(0, 1)
assert.deepEqual({ ...selElements(selTree)[0].props.sel }, { mode: 'cell', r0: 0, r1: 0, c0: 0, c1: 0 }, 'Cell click selects one cell')
assert.ok(!classes.has('dbw-selecting-cells'), 'Pointerup must release selection drag')
selTree = down(1, 2, true)
assert.deepEqual({ ...selElements(selTree)[0].props.sel }, { mode: 'cell', r0: 0, r1: 1, c0: 0, c1: 1 }, 'Shift-click must extend rectangle')
selTree = down(1, 0)
assert.deepEqual({ ...selElements(selTree)[1].props.sel }, { mode: 'row', r0: 1, r1: 1, c0: 0, c1: 1 }, 'Row header must select whole row')
nodes(selTree, (n) => n.type === 'th' && n.props?.className === 'dbw-rownum')[0].props.onClick()
selTree = app.render()
for (const rowEl of selElements(selTree)) {
  assert.deepEqual({ ...rowEl.props.sel }, { mode: 'cell', r0: 0, r1: 1, c0: 0, c1: 1 }, 'Corner must select all cells')
}
const clipsBefore = nodes(tree, (n) => n.props?.clips)[0].props.clips[1]
tree = resize(app, 2, 500)
assert.ok(nodes(tree, (n) => n.props?.clips)[0].props.clips[1] > clipsBefore, 'Expanded cells must reveal more text')
const saved = widths(tree)
app.unmount()
const restored = mount(set)
assert.deepEqual(widths(restored.render()), saved, 'Result remount must retain column widths')
restored.set = { ...set }
assert.deepEqual(widths(restored.render()), original, 'New result must use automatic widths')
restored.set = set
assert.deepEqual(widths(restored.render()), saved, 'Result switch must restore column widths')
let stopped = false
handle(restored.render(), 1).props.onClick({ stopPropagation() { stopped = true } })
assert.ok(stopped, 'Resize handle clicks must not reach column sorting')
for (const [k, type] of ['pointerup', 'pointercancel', 'blur'].entries()) {
  handle(restored.render(), 0).props.onPointerDown(event({ clientY: 140 + k * 10 }))
  assert.ok(classes.has('dbw-resizing-columns'))
  send(type, type === 'blur' ? {} : event())
  assert.ok(!classes.has('dbw-resizing-columns'), `${type} must restore cursor`)
  assert.equal([...listeners.values()].reduce((n, fns) => n + fns.size, 0), 0)
}
handle(restored.render(), 0).props.onPointerDown(event({ clientY: 180 }))
send('pointermove', event({ pointerId: 2, clientX: 500 }))
assert.deepEqual(widths(restored.render()), saved, 'Other pointers must not resize')
send('pointermove', event({ buttons: 0 }))
assert.ok(!classes.has('dbw-resizing-columns'))
handle(restored.render(), 0).props.onPointerDown(event({ clientY: 200 }))
restored.set = { ...set }
restored.render()
assert.ok(!classes.has('dbw-resizing-columns'), 'Switching results during drag must clean up')
handle(restored.render(), 0).props.onPointerDown(event({ clientY: 220 }))
restored.unmount()
assert.ok(!classes.has('dbw-resizing-columns'), 'Unmount must restore cursor')
assert.equal([...listeners.values()].reduce((n, fns) => n + fns.size, 0), 0)
// 双击列宽手柄（同位置 500ms 内二次按下）= 按表头+内容自适应列宽
const fitApp = mount(set)
let fitTree = fitApp.render()
handle(fitTree, 2).props.onPointerDown(event())
send('pointerup')
handle(fitApp.render(), 2).props.onPointerDown(event())
fitTree = fitApp.render()
assert.equal(widths(fitTree)[2], 442, 'Double-click must auto-fit to content width')
assert.equal(widths(fitTree)[0], original[0], 'Double-click only resizes its own column')
assert.ok(!classes.has('dbw-resizing-columns'), 'Auto-fit must not enter resize mode')
// 行号列双击：按行数计算（2 行 → 40 下限）
handle(fitTree, 0).props.onPointerDown(event())
send('pointerup')
handle(fitApp.render(), 0).props.onPointerDown(event())
assert.equal(widths(fitApp.render())[0], 40, 'Row-number double-click fits row count')
// 指针位移过的按下序列不算双击（拖拽后不触发自适应）
handle(fitApp.render(), 2).props.onPointerDown(event({ clientX: 200 }))
send('pointermove', event({ clientX: 260 }))
send('pointerup')
const draggedW = widths(fitApp.render())[2]
handle(fitApp.render(), 2).props.onPointerDown(event({ clientX: 200 }))
assert.equal(widths(fitApp.render())[2], draggedW, 'Drag sequence must not auto-fit')
assert.ok(classes.has('dbw-resizing-columns'), 'Drag sequence still enters resize mode')
send('pointerup')
fitApp.unmount()
// 自动列宽为排序后常显的 ↑/↓ 图标预留 25px（14 钮宽 + 11 留白）
const reserved = mount({ columns: [{ name: 'Amount' }], rows: [[1]] })
assert.deepEqual(widths(reserved.render()), [40, 89], 'Automatic width must reserve the sort icon')
reserved.unmount()
// XLSX：表头 + 数值/文本单元格按类型写出
const bytes = xlsxBytes({ columns: [{ name: 'a' }, { name: 'b' }], rows: [[1, 'x'], [2, null]] }, '结果1')
assert.ok(bytes && bytes.byteLength > 0, 'xlsxBytes must produce a workbook')
const wb = XLSX.read(bytes, { type: 'array' })
assert.equal(wb.SheetNames[0], '结果1')
const aoa = XLSX.utils.sheet_to_json(wb.Sheets['结果1'], { header: 1 })
assert.deepEqual(aoa[0], ['a', 'b'])
assert.deepEqual(aoa[1], [1, 'x'])
// 复制文本：TAB 列 + CRLF 行、无尾行；含标题首行；制表/换行/引号按 Excel 口径转义；NULL 记空
assert.equal(buildClipText([{ name: 'A' }, { name: 'B' }], [['1', 'a'], ['2', 'b']], 0, 1, false), '1\ta\r\n2\tb')
assert.equal(buildClipText([{ name: 'A' }, { name: 'B' }], [['1', 'a']], 0, 1, true), 'A\tB\r\n1\ta')
assert.equal(buildClipText([{ name: 'A' }], [['x\ty'], ['q"z'], [null]], 0, 0, false), '"x\ty"\r\n"q""z"\r\n')
// 导出口径：无生效筛选为 null；列筛选/快速筛选序列化（NULL 键原样、条件去派生字段）
assert.equal(exportFilterSpec({}, '  '), null)
assert.equal(exportFilterSpec({ 0: { values: null, search: null, condition: null } }, ''), null)
const spec = JSON.parse(JSON.stringify(exportFilterSpec({
  1: { values: new Set(['a', gridfilter.NULL_KEY]) },
  2: { search: 'x' },
  3: { condition: { op: 'gt', a: '5', b: '', matchCase: true } },
}, ' ab ')))
assert.deepEqual(spec, {
  quick: 'ab',
  columns: [
    { ci: 1, values: ['a', gridfilter.NULL_KEY], search: null, condition: null },
    { ci: 2, values: null, search: 'x', condition: null },
    { ci: 3, values: null, search: null, condition: { op: 'gt', a: '5', b: '', matchCase: true } },
  ],
})
// 筛选谓词（网格与宿主导出同源）：快速筛选不区分大小写；值/搜索/条件可叠加
const frows = [
  ['1', 'alpha', '10'],
  ['2', 'beta', '20'],
  ['3', 'alpha', '30'],
  [null, 'gamma', '40'],
]
assert.deepEqual(gridfilter.filterRows(frows, { quick: 'ALPHA', columns: [] }), [frows[0], frows[2]])
assert.deepEqual(gridfilter.filterRows(frows, { columns: [{ ci: 1, values: ['alpha'] }] }), [frows[0], frows[2]])
assert.deepEqual(gridfilter.filterRows(frows, { columns: [{ ci: 1, search: 'ph' }] }), [frows[0], frows[2]])
assert.deepEqual(gridfilter.filterRows(frows, { columns: [{ ci: 1, condition: { op: 'eq', a: 'beta' } }] }), [frows[1]])
assert.deepEqual(gridfilter.filterRows(frows, { columns: [{ ci: 2, condition: { op: 'ge', a: '30' } }] }), [frows[2], frows[3]])
assert.deepEqual(gridfilter.filterRows(frows, { columns: [{ ci: 0, condition: { op: 'isnull' } }] }), [frows[3]])
assert.deepEqual(gridfilter.filterRows(frows, { columns: [{ ci: 1, condition: { op: 'contains', a: '*mm*' } }] }), [frows[3]])
// 统计条件按整列算阈值：前 1 项=最大值；大于平均值=超过均值
assert.deepEqual(gridfilter.filterRows(frows, { columns: [{ ci: 2, condition: { op: 'topn', a: '1' } }] }), [frows[3]])
assert.deepEqual(gridfilter.filterRows(frows, { columns: [{ ci: 2, condition: { op: 'aboveavg' } }] }), [frows[2], frows[3]])
// 快速筛选 + 列条件叠加；无筛选原样返回同一数组
assert.deepEqual(gridfilter.filterRows(frows, { quick: 'a', columns: [{ ci: 2, condition: { op: 'le', a: '10' } }] }), [frows[0]])
assert.equal(gridfilter.filterRows(frows, null), frows)
console.log('Result column resize: all checks passed')
