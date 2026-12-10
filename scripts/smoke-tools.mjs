// 宿主工具冒烟测试（无数据库依赖）：假 manager/editorStates/tabMeta 直接调 registerTools
// 注册出的工具体，验证页签发现（缺省=活动页签/序号/标题/未知页签）与结果预览压缩口径。
// 用法：node scripts/smoke-tools.mjs
import { registerTools } from '../src/host/tools.js'

const now = Date.now()
const reg = []
const ctx = { tools: { register: (t) => { reg.push(t); return () => {} } } }
const entry8 = { profile: { server: 'srv', database: 'db', authType: 'sql', profileUid: 'smoke-uid-0001', targetHash: '0123456789abcdef', profileLabel: '冒烟档案' }, pool: { connected: true }, busy: false }
const manager = {
  get: (id) => (id === 't8' ? entry8 : null),
  state: () => [{ tabId: 't8', connected: true, busy: false, server: 'srv', database: 'db', user: null }],
}
const editorStates = new Map([
  ['t8', { text: 'select 1', selection: null, updatedAt: now }],
  ['t4', { text: 'select 2', selection: null, updatedAt: now - 5000 }],
])
const tabMeta = {
  tabs: [{ tabId: 't4', title: '查询 4', chars: 9 }, { tabId: 't8', title: '查询 5', chars: 8 }],
  activeTabId: 't8',
  updatedAt: now,
}
const calls = []
const bridge = {
  saveSnapshot: (tab, payload) => calls.push(['saveSnapshot', tab, payload.sets.length]),
  pushResult: () => {},
  resultSnapshot: () => null,
  pushEditorWrite: (tab, text, opts) => calls.push(['pushEditorWrite', tab, text.length, opts ?? {}]),
  requestExecute: async () => ({}),
}
// 冒烟只验证页签发现/预览口径：授权与审计用放行桩（强制口径见 test-tools-auth.mjs）
const access = { check: () => ({ ok: true, level: 'write' }), audit: () => ({ ok: true }), canAudit: () => true }
const exec = { agent: { id: 'smoke-session' }, callId: 'smoke-call' }
registerTools(ctx, manager, editorStates, bridge, tabMeta, access)
const by = (name) => reg.find((t) => t.name === name)
const head = async (name, args, n = 2) => (await by(name).execute(args)).split('\n').slice(0, n).join(' ⏎ ')

console.log('== db_get_state 缺省（应解析到活动页签 t8） ==')
console.log(await head('db_get_state', {}, 3))
console.log('== db_get_state tab=1（序号 → t4「查询 4」） ==')
console.log(await head('db_get_state', { tab: '1' }, 3))
console.log('== db_get_state tab=查询 4（标题 → t4） ==')
console.log(await head('db_get_state', { tab: '查询 4' }, 3))
console.log('== db_get_state tab=zzz（未知 → 仅页签清单） ==')
console.log(await by('db_get_state').execute({ tab: 'zzz' }, exec))
console.log('== db_editor_read 缺省（活动页签 t8 内容） ==')
console.log(await by('db_editor_read').execute({}, exec))
console.log('== db_editor_write 缺省目标（应写 t8） ==')
console.log(await by('db_editor_write').execute({ text: 'select 3' }, exec))
console.log('== db_editor_write 未知页签 t77（应升级为新建并写入） ==')
console.log(await by('db_editor_write').execute({ text: 'select 4', tab: 't77' }, exec))
console.log('== db_editor_write tab=new（应自动分配 t9=最大序号 8+1） ==')
console.log(await by('db_editor_write').execute({ text: 'select 5', tab: 'new' }, exec))
console.log('== db_new_tab 缺省 id（应 t9）+ 标题 + 不激活 ==')
console.log(await by('db_new_tab').execute({ text: 'select 6', title: 'AI 草稿', activate: false }, exec))
console.log('== db_new_tab 指定已存在 id t8（应拒绝并列清单） ==')
console.log((await by('db_new_tab').execute({ tab: 't8' })).split('\n')[0])
console.log('== previewTable 截断口径（25 行网格 → 前 20 行 + 指针） ==')
const preview = await by('db_result_read').execute({ tab: 't8' }, exec)
console.log(preview.split('\n')[0])
console.log('saveSnapshot 调用记录:', JSON.stringify(calls))
