// 工具层授权/审批/审计联调测试（纯内存假宿主，不连数据库）：
// 无授权/级别不足/stale 拒绝；档案级授权跨会话生效；写类审批元数据与绑定变更 TOCTOU；
// 结果按自身档案授权；审计 fail-closed；db_new_tab(connect) 门禁；审计不含 SQL 原文。
// 用法：node scripts/test-tools-auth.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAccess } from '../src/host/access.js'
import { registerTools } from '../src/host/tools.js'

const uid = '0123456789abcdef0123456789abcdef'
const uid2 = 'fedcba9876543210fedcba9876543210'
const uid3 = 'aaaabbbbccccddddeeeeffff00001111'
const tA = 'a'.repeat(16)
const tB = 'b'.repeat(16)
const tC = 'c'.repeat(16)
const dir = mkdtempSync(join(tmpdir(), 'dsh-db-tools-auth-'))
const access = createAccess({ dir })

const entryFor = (tabId, profileUid, targetHash, label) => ({
  tabId,
  connected: true,
  busy: false,
  profile: { engine: 'mssql', server: 'DB01', database: 'master', authType: 'sql', profileUid, targetHash, profileLabel: label },
  runExclusive: async (fn) => fn(),
  query: async () => { throw new Error('测试不应真正执行查询') },
})
const entries = new Map([
  ['t8', entryFor('t8', uid, tA, '冒烟档案')],
  ['t9', entryFor('t9', uid2, tB, '另一档案')],
])
const manager = { get: (id) => entries.get(id) ?? null, state: () => [...entries.values()], lastProfiles: new Map() }
const editorStates = new Map([['t8', { text: 'SELECT 1', selection: { from: 0, to: 0 } }]])
const tabMeta = { tabs: [], activeTabId: null, updatedAt: 0 }

const calls = { execute: [], approval: [], snapshots: [], results: [], writes: [] }
let snap = null
let approvalHook = null
const bridge = {
  requestExecute: async (tabId, sql, timeoutMs, meta) => {
    calls.execute.push({ tabId, sql, meta })
    return { approved: false, note: '冒烟拒绝' }
  },
  requestApproval: async (tabId, sql, timeoutMs, meta) => {
    calls.approval.push({ tabId, sql, meta })
    const override = approvalHook ? approvalHook() : null
    return override ?? { approved: false, note: '冒烟拒绝' }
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
const S1 = { agent: { id: 'session-one' }, callId: 'call-1' }
const S2 = { agent: { id: 'session-two' }, callId: 'call-2' }
const audits = () => access.readAudit(500)
const lastAudit = (toolName, result) => audits().find((a) => a.tool === toolName && (!result || a.result === result))

// ── 1. 无授权（档案级默认拒绝，无需会话）──
let out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't8' })
assert.match(out, /授权不足/)
assert.equal(lastAudit('db_query', 'denied').detail, 'denied')

out = await tool('db_query').execute({ sql: 'SELECT 1', tab: 't8' }, S1)
assert.match(out, /授权不足/)
assert.deepEqual(access.list(), {})

// ── 2. 只读授权 + 只读闸 ──
await access.set(uid, 'read', tA)
out = await tool('db_query').execute({ sql: 'DELETE FROM Users', tab: 't8' }, S1)
assert.match(out, /只读闸拒绝/)
assert.equal(lastAudit('db_query', 'denied').detail, 'readonly-gate')

// ── 2b. db_execute 只读批次（含 #临时表脚本）：只读授权直通、不触发写审批 ──
entries.set('tx', {
  ...entryFor('tx', uid, tA, '冒烟档案'),
  impl: {
    stream: async (entry, sql, opts, hooks) => {
      hooks.onSet([{ name: 'n', type: 'int' }], ['n'], [])
      hooks.onRow([7])
      hooks.onRowsAffected(1)
    },
  },
})
out = await tool('db_execute').execute({ sql: 'SELECT n INTO #t FROM src; SELECT n FROM #t; DROP TABLE #t', tab: 'tx' }, S1)
assert.match(out, /## 结果集 1/)
assert.match(out, /\| 7 \|/)
assert.equal(calls.approval.length, 0, '只读批次不得触发写审批')
assert.equal(calls.execute.length, 0, '只读批次不得走原生/面板执行审批')
assert.equal(lastAudit('db_execute', 'ok').need, 'read')
assert.match(lastAudit('db_execute', 'ok').detail, /只读批次/)
entries.delete('tx')

// ── 3. 写类需要 write ──
out = await tool('db_execute').execute({ sql: 'UPDATE Users SET role=1', tab: 't8' }, S1)
assert.match(out, /需要读写/)
assert.equal(calls.execute.length, 0, '授权不足不得进入审批')

await access.set(uid, 'write', tA)
out = await tool('db_execute').execute({ sql: 'UPDATE Users SET role=1', tab: 't8' }, S1)
assert.match(out, /用户未批准执行（冒烟拒绝）/)
assert.equal(calls.execute.length, 1)
assert.deepEqual(calls.execute[0].meta, {
  profileLabel: '冒烟档案', toolName: 'db_execute', expectUid: uid, expectTargetHash: tA,
})
const apDenied = lastAudit('db_execute', 'approval-denied')
assert.equal(apDenied.approval, 'panel-denied')
assert.equal(apDenied.sqlSha256.length, 64)
assert.notEqual(apDenied.sqlSha256, 'UPDATE Users SET role=1')
assert.equal(JSON.stringify(audits()).includes('UPDATE Users SET role=1'), false, '审计不得包含 SQL 原文')

// ── 4. 审计不可写 → 写类 fail-closed ──
const blockedAccess = { ...access, canAudit: () => false }
const ctx2 = makeCtx()
registerTools(ctx2, manager, editorStates, bridge, tabMeta, blockedAccess)
out = await ctx2.registry.get('db_execute').execute({ sql: 'DELETE FROM Users', tab: 't8' }, S1)
assert.match(out, /审计文件不可写/)
assert.equal(calls.execute.length, 1, '审计不可写时不得进入审批/执行')

// ── 5. 目标指纹变更 → stale ──
entries.set('t7', entryFor('t7', uid, tB, '冒烟档案'))
out = await tool('db_execute').execute({ sql: 'SELECT 1', tab: 't7' }, S1)
assert.match(out, /连接目标已变更/)
assert.equal(lastAudit('db_execute', 'denied').detail, 'stale')
entries.delete('t7')

// ── 6. db_plan actual：审批 + 绑定变更 TOCTOU ──
out = await tool('db_plan').execute({ sql: 'UPDATE Users SET role=1', mode: 'actual', tab: 't8' }, S1)
assert.match(out, /用户未批准执行/)
assert.equal(calls.approval.length, 1)
assert.equal(calls.approval[0].meta.toolName, 'db_plan')
assert.equal(lastAudit('db_plan', 'approval-denied').approval, 'panel-denied')
approvalHook = () => {
  entries.set('t8', entryFor('t8', uid, tA, '冒烟档案'))   // 审批期间重连
  return { approved: true }
}
out = await tool('db_plan').execute({ sql: 'UPDATE Users SET role=1', mode: 'actual', tab: 't8' }, S1)
assert.match(out, /连接已在审批期间变更/)
assert.equal(lastAudit('db_plan', 'error').detail, 'binding-changed')
approvalHook = null

// ── 7. db_result_read：按结果自身档案授权 ──
snap = { sets: [{ columns: [{ name: 'id' }], rows: [[1], [2]], totalRows: 2 }], messages: [] }
out = await tool('db_result_read').execute({ tab: 't8' }, S1)
assert.match(out, /没有档案身份/)
assert.equal(lastAudit('db_result_read', 'denied').detail, 'no-identity')

snap = { sets: [{ columns: [{ name: 'id' }], rows: [[1], [2]], totalRows: 2 }], messages: [], profileUid: uid2, targetHash: tB }
out = await tool('db_result_read').execute({ tab: 't8' }, S1)
assert.match(out, /结果属于当时执行查询的档案/)
assert.match(out, /授权不足/)
assert.equal(lastAudit('db_result_read', 'denied').detail, 'denied')

await access.set(uid2, 'read', tB)
out = await tool('db_result_read').execute({ tab: 't8' }, S1)
assert.match(out, /id/)
assert.match(out, /1 \| 2?|\b1\b/)
assert.equal(lastAudit('db_result_read', 'ok').detail, 'snapshot set 0 rows 0..2')

out = await tool('db_result_read').execute({ tab: 't8' }, S2)
assert.match(out, /id/, '档案级授权跨会话生效：另一会话也可读同档案结果')

// ── 8. db_new_tab(connect) 门禁 + 无 connect 不检查 ──
out = await tool('db_new_tab').execute({ text: 'SELECT 1', tab: 'ta1' }, null)
assert.match(out, /已请求面板新建/)
assert.equal(calls.writes.length, 1)
entries.set('tu', entryFor('tu', uid3, tC, '未授权档案'))
out = await tool('db_new_tab').execute({ text: '', tab: 'ta2', inherit: 'tu', connect: true }, S2)
assert.match(out, /需要 AI 访问授权/)
assert.equal(calls.writes.length, 1, '被拒的 connect 不得触发新建')
entries.delete('tu')
out = await tool('db_new_tab').execute({ text: '', tab: 'ta3', inherit: 't8', connect: true }, S1)
assert.match(out, /已请求面板新建/)
assert.equal(calls.writes[1].opts.connect, true)
assert.equal(calls.writes[1].opts.inheritFrom, 't8')
assert.equal(lastAudit('db_new_tab', 'ok').detail, 'connect ta3')

// ── 9. 审计落盘行数与脱敏 ──
const lines = readFileSync(join(dir, 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
assert.ok(lines.length >= 12)
assert.ok(lines.every((l) => !('sql' in l)))
assert.ok(lines.every((l) => l.sqlSha256 === null || /^[a-f0-9]{64}$/.test(l.sqlSha256)))
assert.ok(lines.some((l) => l.tool === 'db_execute' && l.detail === 'readonly-gate' || l.tool === 'db_query' && l.detail === 'readonly-gate'))

rmSync(dir, { recursive: true, force: true })
console.log('test-tools-auth ok: 授权/级别/stale/审批元数据/TOCTOU/结果身份/审计 fail-closed 全部通过')
