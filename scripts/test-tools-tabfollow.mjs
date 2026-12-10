// 工具层页签跟随测试（纯内存假宿主，不连数据库）——对应用户反馈"切了页签，AI 还以为我在以前的页签"：
// ① 每个带 tab 的工具结果以页签语境行收尾（模型感知"用户此刻停在哪个页签"的唯一通道）；
// ② 执行/写回类工具显式打到非活动页签 → 拦截（什么都不做），须带 "<tab>@<active>" 确认令牌；
//    确认按「会话 × 工具」记入台账（同工具后续调用免令牌、读类结果改用"已确认"措辞、只读确认不放行写回/写库）；
//    用户再切页签 → 旧令牌与台账确认一并作废；读类工具不拦；tab 缺省/"active"/活动页签未知时不拦；
// ③ routes：editor-sync 的页签表/活动页签先于 512KB 正文校验落库，activeSince 首次观测不计切换。
// 用法：node scripts/test-tools-tabfollow.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAccess } from '../src/host/access.js'
import { registerTools } from '../src/host/tools.js'
import { registerRoutes } from '../src/host/routes.js'

const uid = '0123456789abcdef0123456789abcdef'
const tA = 'a'.repeat(16)
const dir = mkdtempSync(join(tmpdir(), 'dsh-db-tools-tabfollow-'))
const access = createAccess({ dir })
await access.set(uid, 'write', tA)

const entryFor = (tabId) => ({
  tabId,
  connected: true,
  busy: false,
  profile: { engine: 'mssql', server: 'DB01', database: 'master', authType: 'sql', profileUid: uid, targetHash: tA, profileLabel: '订单库' },
  runExclusive: async (fn) => fn(),
  impl: {
    stream: async (entry, sql, opts, hooks) => {
      hooks.onSet([{ name: 'n', type: 'int' }], ['n'], [])
      hooks.onRow([tabId === 't9' ? 9 : 8])
    },
  },
})
const entries = new Map([['t8', entryFor('t8')], ['t9', entryFor('t9')], ['t10', entryFor('t10')]])
const manager = { get: (id) => entries.get(id) ?? null, state: () => [...entries.values()], lastProfiles: new Map() }
const editorStates = new Map([
  ['t8', { text: 'SELECT 8', selection: { from: 0, to: 0 }, updatedAt: 3 }],
  ['t9', { text: 'SELECT 9', selection: { from: 0, to: 0 }, updatedAt: 2 }],
  ['t10', { text: 'SELECT 10', selection: { from: 0, to: 0 }, updatedAt: 1 }],
])
// t8=活动页签（用户正在看）；t9/t10=后台页签。activeSince=0 → 首次同步，不带"切过来"时长。
const tabMeta = {
  tabs: [{ tabId: 't8', title: '订单查询', chars: 8 }, { tabId: 't9', title: '库存', chars: 8 }, { tabId: 't10', title: '', chars: 9 }],
  activeTabId: 't8',
  activeSince: 0,
  activeSeen: true,
  updatedAt: 3,
}

const calls = { execute: [], approval: [], snapshots: [], results: [], writes: [] }
let snap = null
const bridge = {
  requestExecute: async (tabId, sql, timeoutMs, meta) => {
    calls.execute.push({ tabId, sql, meta })
    return { approved: true, sets: [{ columns: [{ name: 'n' }], rows: [[1]], totalRows: 1 }], messages: ['(1 行受影响)'], durationMs: 4 }
  },
  requestApproval: async (tabId, sql, timeoutMs, meta) => {
    calls.approval.push({ tabId, sql, meta })
    return { approved: false, note: '冒烟拒绝' }
  },
  saveSnapshot: (tabId, s) => calls.snapshots.push({ tabId, ...s }),
  pushResult: (tabId, r) => calls.results.push({ tabId, ...r }),
  pushEditorWrite: (tabId, text, opts) => calls.writes.push({ tabId, text, opts }),
  resultSnapshot: () => snap,
  waitForFreshSync: async () => ({ fresh: true, waitedMs: 1 }),
}

function makeCtx() {
  const registry = new Map()
  return {
    registry,
    tools: { register: (def) => { registry.set(def.name, def); return () => registry.delete(def.name) } },
    get: () => null,
    logger: { warn: () => {}, info: () => {} },
  }
}
const ctx = makeCtx()
registerTools(ctx, manager, editorStates, bridge, tabMeta, access)
const tool = (n) => ctx.registry.get(n)
const S = { agent: { id: 'tabfollow-session' }, callId: 'call-1' }
/** 工具结果的最后一行（页签语境行恒在收尾）。 */
const lastLine = (text) => text.trimEnd().split('\n').at(-1)
const sideEffects = () => calls.execute.length + calls.approval.length + calls.snapshots.length + calls.results.length + calls.writes.length
const ACT8 = '[页签] t8「订单查询」 = 用户当前活动页签'
const OFF9 = '[页签] ⚠ 本次操作的是 t9「库存」，而用户此刻停在活动页签 t8「订单查询」'

try {
  // ── 1. 读类工具：语境行收尾，不拦截 ──
  let out = await tool('db_editor_read').execute({}, S)
  assert.ok(out.includes('SELECT 8'))
  assert.ok(out.endsWith(ACT8), `tab 缺省 → 活动页签语境行：${out}`)

  out = await tool('db_editor_read').execute({ tab: 't9' }, S)
  assert.ok(out.includes('SELECT 9'), '读后台页签照常返回内容（不拦）')
  assert.ok(out.endsWith(`${OFF9}：用户说"当前页签 / 这段 SQL / 这里"时指的是活动页签——若用户指的是当前页签，请省略 tab 重做。`), out)

  out = await tool('db_editor_read').execute({ tab: 't8' }, S)
  assert.ok(out.endsWith(`${ACT8}；省略 tab 同样落到活动页签，且能自动跟随用户切换`), `显式命中活动页签：提示可省略：${out}`)

  out = await tool('db_get_state').execute({ tab: 't9' }, S)
  assert.ok(out.includes(OFF9), 'db_get_state 显式后台页签同样带 ⚠ 语境行')
  assert.ok(out.includes('[3] t10'), '无标题页签照常列出')

  snap = { sets: [{ columns: [{ name: 'id' }], rows: [[1], [2]], totalRows: 2 }], messages: [], profileUid: uid, targetHash: tA }
  out = await tool('db_result_read').execute({ tab: 't9' }, S)
  assert.ok(out.includes(OFF9), 'db_result_read 语境行')

  // ── 2. 执行/写回类：显式打到非活动页签 → 拦截，什么都不做 ──
  const before = sideEffects()
  for (const [name, args, label] of [
    ['db_editor_write', { tab: 't9', text: 'SELECT 999' }, 'db_editor_write'],
    ['db_query', { sql: 'SELECT 1', tab: 't9' }, 'db_query'],
    ['db_execute', { sql: 'SELECT 1', tab: 't9' }, 'db_execute'],
    ['db_execute', { sql: 'UPDATE Users SET role=1', tab: 't9' }, 'db_execute'],
    ['db_plan', { sql: 'SELECT 1', tab: 't9' }, 'db_plan'],
    ['db_plan', { sql: 'SELECT 1', mode: 'actual', tab: 't9' }, 'db_plan'],
  ]) {
    out = await tool(name).execute(args, S)
    assert.match(out, new RegExp(`^页签校验未通过（${label} 未执行）：你指定的页签是 t9「库存」，但用户当前活动页签是 t8「订单查询」。`), `${name} 应被拦截：${out}`)
    assert.ok(out.includes('- 属于用户正在看的页签（用户说"当前页签 / 这段 SQL / 这里"）→ 省略 tab 重试'), '拦截文案给出跟随用户的出路')
    assert.ok(out.includes('- 本就属于 t9「库存」（用户点名了它，或任务从开始就固定在它的连接上）→ 加参数 confirmTab: "t9@t8" 重试。'), `拦截文案给出确认令牌：${out}`)
    assert.ok(out.includes('每个页签持有独立连接'), '拦截文案提示页签各有独立连接，需判断操作属于哪个页签')
  }
  assert.equal(sideEffects(), before, '被拦截的调用不得产生任何副作用（无写回/执行/快照/回显/审批）')
  assert.equal(editorStates.get('t9').text, 'SELECT 9', '被拦截的写回不得改动编辑器')

  // 标题/序号解析后同样按 tabId 拦截
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: '库存' }, S)
  assert.match(out, /页签校验未通过/)
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: '2' }, S)
  assert.match(out, /页签校验未通过/)

  // 错误令牌一律不算确认
  for (const confirmTab of ['', 't9', 't9@t7', 't8@t8', 't9@t8@t8', '@t8', 't9@']) {
    out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't9', confirmTab }, S)
    assert.match(out, /页签校验未通过/, `令牌「${confirmTab}」不应通过`)
  }
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't9', confirmTab: 't8@t8' }, S)
  assert.match(out, /页签校验未通过/, '令牌的目标页签必须与 tab 一致')

  // ── 3. 正确令牌 → 放行并按「会话 × 工具」记入确认台账 ──
  const ACKED9 = '[页签] 本次操作的是已确认的后台页签 t9「库存」，用户此刻停在活动页签 t8「订单查询」'
  const HIDDEN9 = '；本次的编辑器写回/结果回显只出现在 t9「库存」，用户在 t8「订单查询」 里看不到'
  out = await tool('db_editor_write').execute({ tab: 't9', text: 'SELECT 909', confirmTab: 't9@t8' }, S)
  assert.match(out, /^已写回页签「t9」编辑器/)
  assert.equal(lastLine(out), ACKED9 + HIDDEN9, `确认后的写回：已确认措辞 + 用户在活动页签里看不到：${out}`)
  assert.equal(calls.writes.length, 1)
  assert.equal(calls.writes[0].tabId, 't9')

  // 确认按工具各记各的：整页替换编辑器的确认不放行查询/写库/计划，反之亦然
  for (const [name, args, label] of [
    ['db_query', { sql: 'SELECT 1', tab: 't9' }, 'db_query'],
    ['db_execute', { sql: 'UPDATE Users SET role=1', tab: 't9' }, 'db_execute'],
    ['db_plan', { sql: 'SELECT 1', tab: 't9' }, 'db_plan'],
  ]) {
    out = await tool(name).execute(args, S)
    assert.match(out, new RegExp(`^页签校验未通过（${label} 未执行）`), `${name} 需要自己的确认：${out}`)
  }

  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't9', confirmTab: ' t9@t8 ' }, S)
  assert.match(out, /## 结果集 1 · 1 列 × 1 行/)
  assert.equal(lastLine(out), ACKED9 + HIDDEN9)
  assert.equal(calls.results.at(-1).tabId, 't9', '回显落在实际执行的页签')
  assert.equal(calls.snapshots.at(-1).tabId, 't9')

  // 同会话、同工具、不再带令牌：台账有效（用户仍停在 t8）→ 直接放行
  const echoed = calls.results.length
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't9', echo: false }, S)
  assert.equal(calls.results.length, echoed, 'echo=false 不回显')
  assert.equal(lastLine(out), ACKED9, `不回显时不提"看不到"：${out}`)

  // 确认后翻页读同一页签的结果：不能又用 ⚠ 劝模型改投活动页签
  out = await tool('db_result_read').execute({ tab: 't9' }, S)
  assert.match(out, /^结果集 0: /, '结果页照常返回')
  assert.equal(lastLine(out), ACKED9, `读类工具对已确认页签同样用已确认措辞：${out}`)

  out = await tool('db_execute').execute({ sql: 'UPDATE Users SET role=1', tab: 't9', confirmTab: 't9@t8' }, S)
  assert.match(out, /## 结果集 1/)
  assert.equal(lastLine(out), ACKED9 + HIDDEN9)
  assert.equal(calls.execute.at(-1).tabId, 't9')
  assert.equal(calls.execute.at(-1).meta.profileLabel, '订单库 · 后台页签 t9「库存」（用户此刻停在 t8「订单查询」）', '面板审批卡注明目标不是用户正看着的页签')
  assert.deepEqual([calls.execute.at(-1).meta.expectUid, calls.execute.at(-1).meta.expectTargetHash], [uid, tA], '绑定校验字段不受注记影响')

  // 另一会话 / 无会话上下文：台账不串——照拦，读类照 ⚠
  const S2 = { agent: { id: 'tabfollow-session-2' }, callId: 'call-2' }
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't9' }, S2)
  assert.match(out, /^页签校验未通过（db_query 未执行）/, '确认按会话记忆，不跨会话')
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't9' })
  assert.match(out, /^页签校验未通过（db_query 未执行）/, '无会话上下文时令牌不可省')
  out = await tool('db_editor_read').execute({ tab: 't9' }, S2)
  assert.ok(lastLine(out).startsWith(OFF9), '另一会话读后台页签仍是 ⚠ 语境行')

  // ── 4. 用户再切页签 → 旧令牌与台账确认一并作废，按新活动页签重新对表 ──
  tabMeta.activeTabId = 't10'
  tabMeta.activeSince = Date.now() - 12_000
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't9', confirmTab: 't9@t8' }, S)
  assert.match(out, /^页签校验未通过（db_query 未执行）：你指定的页签是 t9「库存」，但用户当前活动页签是 t10（用户 \d+ 秒前切过来）。/, out)
  assert.ok(out.includes('加参数 confirmTab: "t9@t10" 重试。'), '给出绑定新活动页签的令牌')
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't9' }, S)
  assert.match(out, /^页签校验未通过（db_query 未执行）/, '用户切走后台账确认失效：不带令牌照样拦')
  out = await tool('db_editor_write').execute({ tab: 't9', text: 'SELECT 1' }, S)
  assert.match(out, /^页签校验未通过（db_editor_write 未执行）/, '写回的确认同样随用户切走而失效')
  out = await tool('db_result_read').execute({ tab: 't9' }, S)
  assert.ok(lastLine(out).startsWith('[页签] ⚠ 本次操作的是 t9「库存」，而用户此刻停在活动页签 t10'), '台账失效后读类回到 ⚠ 语境行')
  out = await tool('db_editor_read').execute({ tab: 't8' }, S)
  assert.ok(out.includes('而用户此刻停在活动页签 t10（用户'), '无标题页签只出 id；读类工具同样报告用户已切走')
  out = await tool('db_editor_read').execute({}, S)
  assert.ok(out.includes('SELECT 10') && /\[页签\] t10 = 用户当前活动页签（用户 \d+ 秒前切过来）$/.test(out), `tab 缺省自动跟到新活动页签：${out}`)

  // 刚切换（<5s）用"刚刚"
  tabMeta.activeSince = Date.now()
  out = await tool('db_editor_read').execute({}, S)
  assert.ok(out.endsWith('[页签] t10 = 用户当前活动页签（用户刚刚切过来）'), out)
  // db_get_state 清单的活动标记同步带时长
  out = await tool('db_get_state').execute({}, S)
  assert.match(out, /\(活动，用户刚刚切过来\)/)
  assert.ok(out.includes('tab 缺省=活动页签；用户会随时切页签，除非用户点名，不要沿用之前调用里的页签 id'))

  // ── 5. 不拦的情形：tab 缺省 / "active" / 显式命中活动页签 / 活动页签未知 / 新建页签 ──
  tabMeta.activeSince = 0
  let n = sideEffects()
  out = await tool('db_editor_write').execute({ text: 'SELECT 100' }, S)
  assert.equal(calls.writes.at(-1).tabId, 't10', 'tab 缺省 → 写回活动页签')
  assert.ok(out.endsWith('[页签] t10 = 用户当前活动页签'), out)
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 'active' }, S)
  assert.equal(calls.results.at(-1).tabId, 't10', '"active" 等同缺省')
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: '当前' }, S)
  assert.equal(calls.results.at(-1).tabId, 't10')
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't10' }, S)
  assert.equal(calls.results.at(-1).tabId, 't10', '显式命中活动页签不拦')
  assert.ok(out.endsWith('[页签] t10 = 用户当前活动页签；省略 tab 同样落到活动页签，且能自动跟随用户切换'), out)
  out = await tool('db_execute').execute({ sql: 'UPDATE Users SET role=1' }, S)
  assert.equal(calls.execute.at(-1).meta.profileLabel, '订单库', '活动页签上的审批卡不加注记')
  assert.ok(sideEffects() > n)

  // 活动页签未知（面板未同步）：无从判断，不拦；语境行如实说明无法确认
  const active = tabMeta.activeTabId
  tabMeta.activeTabId = null
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't9' }, S)
  assert.match(out, /## 结果集 1/)
  assert.ok(out.endsWith('[页签] t9「库存」（面板尚未同步活动页签，无法确认它是否为用户当前页签）'), out)
  tabMeta.activeTabId = active

  // 未知页签 id = 新建（不是"打到旧页签"），不拦
  out = await tool('db_editor_write').execute({ tab: 't99', text: 'SELECT 0' }, S)
  assert.match(out, /已请求面板新建该页签并写入/)
  assert.equal(calls.writes.at(-1).tabId, 't99')

  n = sideEffects()
  out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 'zzz' }, S)
  assert.match(out, /工作台未连接数据库/, '未知页签解析不到 → 不落到任何页签（沿用既有文案并列出页签清单）')
  assert.equal(sideEffects(), n, '未知页签不得执行')

  // ── 6. 工具声明：tab 缺省跟随用户；执行/写回类声明 confirmTab ──
  for (const name of ['db_get_state', 'db_editor_read', 'db_editor_write', 'db_analyze', 'db_query', 'db_schema', 'db_metadata', 'db_execute', 'db_result_read', 'db_plan']) {
    assert.match(tool(name).parameters.properties.tab.description, /Omit it to act on the user's ACTIVE tab/, `${name}.tab 应声明缺省跟随活动页签`)
  }
  for (const name of ['db_editor_write', 'db_query', 'db_execute', 'db_plan']) {
    assert.ok(tool(name).parameters.properties.confirmTab, `${name} 应声明 confirmTab`)
    assert.match(tool(name).description, /页签校验/, `${name} 描述应提到非活动页签会被拦一次`)
  }
  for (const name of ['db_get_state', 'db_editor_read', 'db_schema', 'db_metadata', 'db_result_read', 'db_analyze']) {
    assert.equal(tool(name).parameters.properties.confirmTab, undefined, `${name} 是读类工具，不应有 confirmTab`)
  }
  assert.doesNotMatch(tool('db_new_tab').description, /pass it as "tab"/, 'db_new_tab 不得再诱导把新页签 id 钉给后续调用')
  assert.match(tool('db_new_tab').description, /once the user switches to another tab, omit "tab" to follow them/)

  // ── 7. routes：editor-sync 页签表/活动页签先于 512KB 正文校验落库；activeSince 首次观测不计切换 ──
  const routes = new Map()
  const rctx = {
    connection: { fetch: { register: (spec) => { routes.set(spec.path, spec); return () => routes.delete(spec.path) } } },
    logger: { warn: () => {}, info: () => {} },
  }
  const rMeta = { tabs: [], activeTabId: null, activeSince: 0, activeSeen: false, updatedAt: 0 }
  const vault = { get: async () => null, set: async () => {}, listUids: async () => [], delete: async () => true, migrate: async () => ({ saved: [], failed: [] }) }
  registerRoutes(rctx, { get: () => null, state: () => [], lastProfiles: new Map(), connect: async () => {}, disconnect: async () => {} }, new Map(), rMeta, access, vault)
  const call = async (method, path, body) => {
    const req = new Request(`http://host${path}`, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
    const res = await routes.get(path).fetch(req)
    return { status: res.status, body: await res.json() }
  }
  const tabs = [{ tabId: 't1', title: 'A', chars: 1 }, { tabId: 't2', title: 'B', chars: 2 }]
  let r = await call('POST', '/api/db/editor-sync', { tabId: 't2', text: 'SELECT 2', activeTabId: 't2', tabs })
  assert.equal(r.status, 200)
  assert.equal(rMeta.activeTabId, 't2')
  assert.equal(rMeta.activeSince, 0, '面板首次同步只标记活动页签，不算"用户切换"')
  assert.equal(rMeta.activeSeen, true)
  assert.deepEqual(rMeta.tabs.map((t) => t.tabId), ['t1', 't2'])

  r = await call('POST', '/api/db/editor-sync', { tabId: 't2', text: 'SELECT 2', activeTabId: 't2', tabs })
  assert.equal(rMeta.activeSince, 0, '活动页签未变不计时')

  const t0 = Date.now()
  r = await call('POST', '/api/db/editor-sync', { tabId: 't1', text: 'SELECT 1', activeTabId: 't1', tabs })
  assert.ok(rMeta.activeSince >= t0, '活动页签变化时记录时刻')

  // 正文超 512KB：正文拒收（400），但页签表/活动页签必须已经跟上
  const activeSince = rMeta.activeSince
  r = await call('POST', '/api/db/editor-sync', { tabId: 't3', text: 'x'.repeat(512 * 1024 + 1), activeTabId: 't3', tabs: [...tabs, { tabId: 't3', title: '大文件', chars: 512 * 1024 + 1 }] })
  assert.equal(r.status, 400)
  assert.equal(rMeta.activeTabId, 't3', '超限正文的推送仍须更新活动页签')
  assert.ok(rMeta.activeSince > activeSince)
  assert.deepEqual(rMeta.tabs.map((t) => t.tabId), ['t1', 't2', 't3'], '超限正文的推送仍须更新页签表')

  rmSync(dir, { recursive: true, force: true })
  console.log('test-tools-tabfollow ok: 语境行收尾 / 非活动页签拦截与确认令牌 / 确认台账（会话×工具，用户切换即失效）/ 读类不拦 / tab 缺省跟随 / 审批卡注记 / editor-sync 页签元数据先落 全部通过')
} catch (e) {
  rmSync(dir, { recursive: true, force: true })
  throw e
}
process.exit(0)
