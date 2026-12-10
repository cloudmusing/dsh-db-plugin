// 命令栏图标的键盘快捷键：动作表 + 组合键解析/规范化 + 冲突校验。
// 原则：
//  1. 默认组合全部走 Ctrl+Alt / Ctrl+Enter 这类宿主与编辑器都不占用的键位；
//  2. 用户自定义时校验两类冲突——系统/编辑器已占用（RESERVED）与本插件动作间重复；
//  3. 必须含 Ctrl 或 Alt 修饰键，避免吞掉普通打字；
//  4. 快捷键只在插件面板（.dbw-root）内生效，且不抢已被处理的键（defaultPrevented 跳过），
//     宿主全局快捷键与 CodeMirror 键位不受影响。

// 命令栏图标 → 动作（label 用于设置界面与冲突提示；tip 为设置页悬停说明）
export const SHORTCUT_ACTIONS = [
  { id: 'execute',      label: '执行 / 停止',      def: 'Ctrl+Enter',        hint: '有选区时只执行选区',
    tip: '执行 SQL：无选区时执行整篇，有选区时只执行选区；执行中再按一次停止。' },
  { id: 'parse',        label: '分析（语法检查）', def: 'Ctrl+Alt+F5',       hint: 'SSMS 为 Ctrl+F5（浏览器里是强制刷新，故默认避开）',
    tip: '语法检查，不执行语句本体；「行为」页开「分析含编译」后连带编译检查（可查出表名/列名错误）。SSMS 默认是 Ctrl+F5，浏览器里会强制刷新，故默认避开。' },
  { id: 'planEstimate', label: '预估执行计划',     def: 'Ctrl+Alt+E',
    tip: '打开当前语句的预估执行计划，不执行语句本体。' },
  { id: 'planActual',   label: '实际执行计划',     def: 'Ctrl+Alt+A',
    tip: '执行当前语句并打开实际执行计划（含运行时行数与统计）。' },
  { id: 'resultsToggle',label: '结果区显隐',       def: 'Ctrl+Alt+R',
    tip: '显示 / 隐藏下方结果区。' },
  { id: 'echoToggle',   label: '回显开关',         def: 'Ctrl+Alt+I',
    tip: '切换工具执行回显：开 = AI 的 db_query / db_execute 运行结果显示在结果区。' },
  { id: 'undo',         label: '撤销',             def: 'Ctrl+Alt+Z',
    tip: '编辑器撤销。' },
  { id: 'redo',         label: '重做',             def: 'Ctrl+Alt+Y',
    tip: '编辑器重做。' },
  { id: 'comment',      label: '注释',             def: 'Ctrl+Alt+/',
    tip: '注释选中行；无选区时注释当前行。' },
  { id: 'uncomment',    label: '反注释',           def: 'Ctrl+Alt+Shift+/',
    tip: '取消选中行的注释。' },
  { id: 'save',         label: '保存',             def: 'Ctrl+Alt+S',
    tip: '保存当前页签到宿主机 .sql 文件（首次保存会询问路径）。' },
  { id: 'openFile',     label: '打开 .sql 文件',   def: 'Ctrl+Alt+O',
    tip: '打开宿主机 .sql 文件到新页签。' },
]

export const DEFAULT_SHORTCUTS = Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a.id, a.def]))

// 系统（宿主/浏览器）与编辑器（CodeMirror 键位/内置保存注释）已占用的组合，不允许分配。
const RESERVED_LIST = [
  'Ctrl+S', 'Ctrl+/', 'Ctrl+Shift+/', 'Ctrl+Space', 'Ctrl+Shift+Space',
  'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+A', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+Shift+Z',
  'Ctrl+N', 'Ctrl+T', 'Ctrl+W', 'Ctrl+P', 'Ctrl+F', 'Ctrl+R', 'Ctrl+L', 'Ctrl+O',
  'Ctrl+Shift+N', 'Ctrl+Shift+T', 'Ctrl+Shift+W', 'Ctrl+Shift+P', 'Ctrl+K',
]
export const RESERVED_COMBOS = new Set(RESERVED_LIST)

const MOD_ORDER = ['Ctrl', 'Alt', 'Shift']

/** 把事件规范化为 'Ctrl+Alt+Shift+Key' 字符串；纯修饰键按下返回 null。 */
export function eventToCombo(e) {
  if (!e || e.key == null) return null
  const k = e.key
  if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta' || k === 'Dead') return null
  const parts = []
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  const key = k === ' ' ? 'Space' : (k.length === 1 ? k.toUpperCase() : k)
  parts.push(key)
  return parts.join('+')
}

/** 规范化用户输入/存储的组合串；不合法（无 Ctrl/Alt、空主键）返回 null。 */
export function normalizeCombo(str) {
  if (typeof str !== 'string') return null
  const parts = str.split('+').map((p) => p.trim()).filter(Boolean)
  if (!parts.length) return null
  const mods = new Set()
  const keys = []
  for (const p of parts) {
    const lp = p.toLowerCase()
    if (lp === 'ctrl' || lp === 'cmd' || lp === 'meta' || lp === 'mod') mods.add('Ctrl')
    else if (lp === 'alt') mods.add('Alt')
    else if (lp === 'shift') mods.add('Shift')
    else keys.push(p.length === 1 ? p.toUpperCase() : p)
  }
  if (keys.length !== 1) return null
  if (!mods.has('Ctrl') && !mods.has('Alt')) return null   // 必须含 Ctrl/Alt，避免吞打字
  const out = []
  for (const m of MOD_ORDER) if (mods.has(m)) out.push(m)
  out.push(keys[0])
  return out.join('+')
}

/**
 * 冲突检测：'reserved'（系统/编辑器占用）| 动作 id（本插件内重复）| null（可用）。
 * ownId 是正在分配的动作自身，检测重复时跳过它。
 */
export function comboConflict(combo, ownId, shortcuts) {
  if (RESERVED_COMBOS.has(combo)) return 'reserved'
  for (const a of SHORTCUT_ACTIONS) {
    if (a.id === ownId) continue
    if (shortcuts?.[a.id] === combo) return a.id
  }
  return null
}

/** 规范化整表：空串=显式禁用；非法回落默认；动作间重复者回落默认（默认表本身无重复）。 */
export function normalizeShortcuts(raw) {
  const out = {}
  const seen = new Set()
  for (const a of SHORTCUT_ACTIONS) {
    const rawV = raw?.[a.id]
    if (rawV === '') { out[a.id] = ''; continue }   // 用户显式禁用
    let c = normalizeCombo(rawV) ?? a.def
    if (comboConflict(c, a.id, out) !== null) c = a.def   // 与已收录的重复 → 回默认
    if (seen.has(c)) c = ''                                // 默认也被占（极端配置）→ 置空禁用
    if (c) seen.add(c)
    out[a.id] = c
  }
  return out
}
