// 档案级授权 + 审计单元测试：目标指纹、默认拒绝、级别/过期、撤销、档案数上限、
// 旧会话格式不迁移、授权文件损坏 fail-closed、审计追加/读取/脱敏/不落 SQL 原文。
// 用法：node scripts/test-access.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAccess, redactText, sha256Hex, targetHashOf, validUid } from '../src/host/access.js'

// ── 目标指纹 ──
const base = { engine: 'mssql', server: 'DB01', port: 1433, authType: 'sql', user: 'sa' }
const h1 = targetHashOf(base)
assert.match(h1, /^[a-f0-9]{16}$/)
assert.equal(h1, targetHashOf({ ...base, server: 'db01 ' }), '大小写/空白归一')
assert.equal(h1, targetHashOf({ ...base, database: 'master' }), '切库不改变指纹')
assert.notEqual(h1, targetHashOf({ ...base, user: 'other' }), '换用户必须换指纹')
assert.notEqual(h1, targetHashOf({ ...base, server: 'DB02' }))
assert.notEqual(h1, targetHashOf({ ...base, filePath: 'D:\\a.db' }), 'filePath 优先于 server')
assert.equal(targetHashOf(null), '')
const oracleBase = { engine: 'oracle', server: 'DB01', authType: 'oracle', user: 'scott', connectType: 'service', database: 'ORCL' }
assert.notEqual(targetHashOf(oracleBase), targetHashOf({ ...oracleBase, connectType: 'sid' }), 'Oracle 连接类型变化必须失效授权')
assert.notEqual(targetHashOf(oracleBase), targetHashOf({ ...oracleBase, database: 'ORCLPDB1' }), 'Oracle 服务/SID 变化必须失效授权')
assert.equal(validUid('0123456789abcdef'), true)
assert.equal(validUid('bad'), false)
assert.equal(sha256Hex('abc').length, 64)

// ── 授权（档案级，跨 DSH 会话持久）──
const dir = mkdtempSync(join(tmpdir(), 'dsh-db-access-'))
const acc = createAccess({ dir })
const uid = '0123456789abcdef0123456789abcdef'
const uid2 = 'fedcba9876543210fedcba9876543210'
const tA = 'a'.repeat(16)
const tB = 'b'.repeat(16)

assert.deepEqual(acc.check(uid, tA), { ok: false, code: 'denied', level: 'off' }, '默认拒绝')
assert.deepEqual(acc.check('bad', tA), { ok: false, code: 'no-profile' })
assert.deepEqual(acc.check(uid, 'zz'), { ok: false, code: 'no-profile' })

await acc.set(uid, 'read', tA)
assert.deepEqual(acc.check(uid, tA), { ok: true, level: 'read' })
assert.deepEqual(acc.check(uid, tB), { ok: false, code: 'stale', level: 'stale' }, '目标变更 → stale')
assert.deepEqual(acc.list(), { [uid]: { level: 'read', targetHash: tA } })

await acc.set(uid, 'write', tA)
assert.equal(acc.check(uid, tA).level, 'write', '升级为读写')
await assert.rejects(() => acc.set(uid, 'admin', tA), /授权级别/)
await assert.rejects(() => acc.set('short', 'read', tA), /档案标识/)

// 权限文件内容（v2 档案级格式）
const raw = JSON.parse(readFileSync(join(dir, 'grants.json'), 'utf8'))
assert.equal(raw.v, 2)
assert.equal(raw.profiles[uid].level, 'write')
assert.equal(raw.sessions, undefined)

// 旧会话级文件不迁移：按空库（默认拒绝），避免把某会话授权升格为全局授权
const legacyDir = mkdtempSync(join(tmpdir(), 'dsh-db-access-legacy-'))
writeFileSync(join(legacyDir, 'grants.json'), JSON.stringify({
  v: 1,
  sessions: { s1: { updatedAt: 1, profiles: { [uid]: { level: 'write', targetHash: tA } } } },
}), 'utf8')
const legacy = createAccess({ dir: legacyDir })
assert.deepEqual(legacy.check(uid, tA), { ok: false, code: 'denied', level: 'off' }, '会话级旧授权不得升格为档案级')
await legacy.set(uid2, 'read', tB)
assert.deepEqual(legacy.check(uid, tA), { ok: false, code: 'denied', level: 'off' })
assert.equal(JSON.parse(readFileSync(join(legacyDir, 'grants.json'), 'utf8')).v, 2)

// 撤销单个 / 全部
await acc.set(uid2, 'read', tB)
assert.equal((await acc.revoke(uid)).removed, 1)
assert.equal(acc.check(uid, tA).code, 'denied')
assert.equal((await acc.revoke()).removed, 1)
assert.deepEqual(acc.list(), {})

// 档案数上限：按最近更新时间裁剪
const smallDir = mkdtempSync(join(tmpdir(), 'dsh-db-access-cap-'))
const small = createAccess({ dir: smallDir, maxProfiles: 2 })
const u1 = 'a'.repeat(32)
const u2 = 'b'.repeat(32)
const u3 = 'c'.repeat(32)
await small.set(u1, 'read', tA)
await new Promise((r) => setTimeout(r, 5))
await small.set(u2, 'read', tA)
await new Promise((r) => setTimeout(r, 5))
await small.set(u3, 'read', tA)
assert.equal(small.list()[u1], undefined, '超上限时淘汰最旧档案')
assert.deepEqual(small.list()[u3], { level: 'read', targetHash: tA })

// 授权文件损坏：读按空库（默认拒绝），写拒绝覆盖
const brokenDir = mkdtempSync(join(tmpdir(), 'dsh-db-access-broken-'))
const broken = createAccess({ dir: brokenDir })
writeFileSync(join(brokenDir, 'grants.json'), '{oops', 'utf8')
assert.deepEqual(broken.check(uid, tA), { ok: false, code: 'denied', level: 'off' })
await assert.rejects(() => broken.set(uid, 'read', tA), /损坏/)
assert.equal(readFileSync(join(brokenDir, 'grants.json'), 'utf8'), '{oops', '损坏文件不得被覆盖')

// ── 审计 ──
assert.equal(redactText('server=1;password=hunter2;user=sa'), 'server=1;password=***;user=sa')
assert.equal(redactText('mssql://sa:toor@host/db'), 'mssql://***:***@host/db')
assert.equal(redactText('x'.repeat(50), 10), 'xxxxxxxxxx…')

const auditDir = mkdtempSync(join(tmpdir(), 'dsh-db-audit-'))
const acc2 = createAccess({ dir: auditDir })
assert.equal(acc2.canAudit(), true)
assert.deepEqual(acc2.readAudit(), [])
const sql = 'SELECT * FROM Users WHERE name = 1'
const S1 = 'session-one'   // 审计仍记录会话 id（仅溯源，不参与授权）
const r1 = acc2.audit({ tool: 'db_query', sessionId: S1, result: 'ok', sqlSha256: sha256Hex(sql), sqlBytes: sql.length, profileLabel: '生产库', error: null })
assert.deepEqual(r1, { ok: true })
acc2.audit({ tool: 'db_execute', sessionId: S1, result: 'error', error: 'Login failed for user sa; password=abc123', profileLabel: 'x'.repeat(100) })
const rows = acc2.readAudit(10)
assert.equal(rows.length, 2)
assert.equal(rows[0].tool, 'db_execute', '最新在前')
assert.ok(!rows[0].error.includes('abc123'), '错误信息必须脱敏')
assert.ok(rows[0].profileLabel.length <= 81)
assert.equal(rows[1].sqlSha256, sha256Hex(sql))
assert.equal(JSON.stringify(rows).includes(sql), false, '审计不得包含 SQL 原文')
const auditText = readFileSync(join(auditDir, 'audit.jsonl'), 'utf8')
assert.ok(!auditText.includes('abc123'), '落盘审计同样脱敏')
assert.equal(auditText.trim().split('\n').length, 2)
assert.equal(acc2.canAudit(), true)

rmSync(dir, { recursive: true, force: true })
rmSync(legacyDir, { recursive: true, force: true })
rmSync(smallDir, { recursive: true, force: true })
rmSync(brokenDir, { recursive: true, force: true })
rmSync(auditDir, { recursive: true, force: true })
console.log('test-access ok: 指纹/默认拒绝/stale/撤销/上限/旧格式不迁移/损坏 fail-closed/审计脱敏 全部通过')
