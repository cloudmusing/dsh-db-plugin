// 路由级安全测试（假 ctx/manager/vault，不连数据库）：
// /api/db/connect 从保险库取密码、连成功后落库、目标不符 fail-closed、保存失败不阻断连接；
// secrets/grants/audit 路由；审批队列元数据与批准时的连接绑定校验。
// 用法：node scripts/test-routes-auth.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAccess, targetHashOf } from '../src/host/access.js'
import { registerRoutes } from '../src/host/routes.js'

const uid = '0123456789abcdef0123456789abcdef'
const tA = 'a'.repeat(16)
const tB = 'b'.repeat(16)
const dir = mkdtempSync(join(tmpdir(), 'dsh-db-routes-'))
const access = createAccess({ dir })

const routes = new Map()
const ctx = {
  connection: {
    fetch: {
      register: (spec) => {
        assert.ok(!routes.has(spec.path), `重复注册路径 ${spec.path}（DSH 精确路由按 pathname 唯一）`)
        routes.set(spec.path, spec)
        return () => routes.delete(spec.path)
      },
    },
  },
  logger: { warn: () => {}, info: () => {} },
}
const entries = new Map()
const manager = {
  connect: async (tabId, profile) => {
    entries.set(tabId, {
      profile, busy: false,
      info: async () => ({ serverName: 'SRV01', login: 'sa', currentDb: 'master' }),
      runExclusive: async (fn) => fn(),
    })
  },
  get: (id) => entries.get(id) ?? null,
  state: () => [],
  lastProfiles: new Map(),
  disconnect: async () => {},
}

const vaultCalls = []
let vaultGet = async () => null
let vaultSetError = null
const vault = {
  get: (u, h) => { vaultCalls.push(['get', u, h]); return vaultGet(u, h) },
  set: async (u, rec) => { vaultCalls.push(['set', u, rec]); if (vaultSetError) throw vaultSetError },
  listUids: async () => ['uid-listed'],
  delete: async (u) => { vaultCalls.push(['delete', u]); return true },
  migrate: async (items) => { vaultCalls.push(['migrate', items]); return { saved: items.map((i) => i.uid), failed: [] } },
}

const { dispose, bridge } = registerRoutes(ctx, manager, new Map(), { tabs: [], activeTabId: null, updatedAt: 0 }, access, vault)
const call = async (method, path, body) => {
  const spec = routes.get(path.split('?')[0])
  assert.ok(spec, `缺少路由 ${path}`)
  assert.ok(spec.methods.includes(method), `路由 ${path} 未声明方法 ${method}`)
  const req = new Request(`http://host${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const res = await spec.fetch(req)
  return { status: res.status, body: await res.json() }
}

const base = { tabId: 't1', engine: 'mssql', server: 'DB01', port: 1433, authType: 'sql', user: 'sa', profileUid: uid, profileLabel: '档案A' }
const hashA = targetHashOf(base)

// ── 1. 显式密码连接成功 → 落库 ──
vaultGet = async () => { throw new Error('不应读取保险库') }
let r = await call('POST', '/api/db/connect', { ...base, password: 'pw-1' })
assert.equal(r.status, 200)
assert.equal(r.body.ok, true)
assert.equal(r.body.secretSaved, true)
assert.equal(manager.get('t1').profile.password, 'pw-1')
assert.equal(manager.get('t1').profile.targetHash, hashA)
assert.deepEqual(vaultCalls.find(([op]) => op === 'set'), ['set', uid, { password: 'pw-1', targetHash: hashA }])
assert.equal(manager.get('t1').profile.profileUid, uid)

// ── 2. 无密码连接 → 宿主从保险库解出；secretSaved=null ──
vaultCalls.length = 0
vaultGet = async (u, h) => (u === uid && h === hashA ? 'pw-saved' : null)
r = await call('POST', '/api/db/connect', { ...base })
assert.equal(r.status, 200)
assert.equal(r.body.secretSaved, null)
assert.equal(manager.get('t1').profile.password, 'pw-saved')
assert.deepEqual(vaultCalls, [['get', uid, hashA]])
assert.equal(vaultCalls.some(([op]) => op === 'set'), false, '未输入新密码不重复写库')

// ── 3. 目标不符 → fail-closed，连接不建立 ──
entries.clear()
vaultCalls.length = 0
vaultGet = async () => { const e = new Error('保存的密码属于另一个连接目标'); e.code = 'secret-identity-mismatch'; throw e }
r = await call('POST', '/api/db/connect', { ...base, server: 'DB02' })
assert.equal(r.status, 400)
assert.match(r.body.error, /另一个连接目标/)
assert.equal(r.body.code, 'secret-identity-mismatch')
assert.equal(manager.get('t1'), null, '密码不可解时不得连接')

// ── 4. 落库失败不阻断已成功的连接 ──
entries.clear()
vaultSetError = new Error('磁盘只读')
r = await call('POST', '/api/db/connect', { ...base, password: 'pw-2' })
assert.equal(r.status, 200)
assert.equal(r.body.ok, true)
assert.equal(r.body.secretSaved, false)
vaultSetError = null

// ── 5. 凭据/授权/审计路由 ──
r = await call('GET', '/api/db/secrets')
assert.deepEqual(r.body, { uids: ['uid-listed'] })
r = await call('POST', '/api/db/secrets', { uid, password: 'p', target: { engine: 'mssql', server: 'DB01', port: 1433, authType: 'sql', user: 'sa' } })
assert.equal(r.body.ok, true)
assert.deepEqual(vaultCalls.findLast(([op]) => op === 'set'), ['set', uid, { password: 'p', targetHash: hashA }])
r = await call('POST', '/api/db/secrets/migrate', { items: [{ uid, password: 'p', target: base }, { uid: 'x', password: 'y', target: null }] })
assert.equal(vaultCalls.findLast(([op]) => op === 'migrate')[1][0].targetHash, hashA)
assert.equal(vaultCalls.findLast(([op]) => op === 'migrate')[1][1].targetHash, '')
r = await call('POST', '/api/db/secrets/delete', { uid })
assert.equal(r.body.removed, true)

r = await call('POST', '/api/db/grants', { profileUid: uid, level: 'read', target: base })
assert.equal(r.body.ok, true)
r = await call('GET', '/api/db/grants')
assert.deepEqual(r.body.levels, { [uid]: { level: 'read', targetHash: hashA } })
r = await call('POST', '/api/db/grants/revoke', {})
assert.equal(r.body.removed, 1)
r = await call('POST', '/api/db/grants', { profileUid: uid, level: 'read', target: null })
assert.equal(r.status, 400)

access.audit({ tool: 'db_query', result: 'ok', sessionId: 's1', sqlSha256: 'f'.repeat(64) })
r = await call('GET', '/api/db/audit?limit=5')
assert.equal(r.body.items[0].tool, 'db_query')

// ── 6. 面板审批：元数据 + 批准时绑定校验 + approveOnly ──
entries.set('t1', { profile: { ...manager.get('t1').profile, targetHash: tB }, busy: false })
const p1 = bridge.requestExecute('t1', 'DELETE FROM X', 60_000, { profileLabel: '档案A', toolName: 'db_execute', expectUid: uid, expectTargetHash: tA })
r = await call('GET', '/api/db/pending-executes')
assert.equal(r.body.pending[0].profileLabel, '档案A')
assert.equal(r.body.pending[0].toolName, 'db_execute')
r = await call('POST', '/api/db/execute-decision', { id: r.body.pending[0].id, approve: true })
assert.deepEqual(await p1, { approved: false, note: '连接已在审批期间变更，已拒绝执行。' })

const okEntry = { profile: { ...manager.get('t1').profile, targetHash: tA }, busy: false }
entries.set('t1', okEntry)
const p2 = bridge.requestApproval('t1', 'UPDATE X', 60_000, { toolName: 'db_plan', expectUid: uid, expectTargetHash: tA })
r = await call('GET', '/api/db/pending-executes')
r = await call('POST', '/api/db/execute-decision', { id: r.body.pending[0].id, approve: true })
assert.deepEqual(await p2, { approved: true })
assert.equal(okEntry.busy, false, 'approveOnly 不得执行语句')

dispose?.()
rmSync(dir, { recursive: true, force: true })
console.log('test-routes-auth ok: 保险库解析/落库/目标不符/保存失败/档案授权审计路由/审批绑定 全部通过')
process.exit(0)   // 审批队列的 300s 兜底计时器会拦住事件循环，测试显式退出
