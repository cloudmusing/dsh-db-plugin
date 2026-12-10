// 凭据保险库单元测试：加密落盘（密文不含明文）、解密取回、目标指纹不符、
// 批量迁移、删除、密钥丢失/文件损坏的 fail-closed 行为。
// 用法：node scripts/test-secretstore.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSecretStore, VAULT_AAD } from '../src/host/secretstore.js'

const dir = mkdtempSync(join(tmpdir(), 'dsh-db-secrets-'))
const uid = '0123456789abcdef0123456789abcdef'
const uid2 = 'fedcba9876543210fedcba9876543210'
const targetA = 'a'.repeat(16)
const targetB = 'b'.repeat(16)
const targetC = 'c'.repeat(16)

const store = createSecretStore({ dir })
assert.deepEqual(await store.listUids(), [], '新库应为空')
assert.equal(await store.get(uid, targetA), null, '未保存返回 null')

const password = 'p@ss=word;SECRET'
await store.set(uid, { password, targetHash: targetA })
assert.deepEqual(await store.listUids(), [uid])
assert.equal(await store.get(uid, targetA), password, 'roundtrip')

const enc = readFileSync(join(dir, 'secrets.enc'), 'utf8')
assert.ok(!enc.includes(password), '密文不得包含明文密码')
assert.ok(!enc.toLowerCase().includes(Buffer.from(password).toString('hex')), '密文不得包含明文 hex')
const box = JSON.parse(enc)
assert.equal(box.v, 1)
assert.equal(box.alg, 'aes-256-gcm')
assert.ok(box.iv && box.tag && box.data)
assert.ok(VAULT_AAD.includes('secrets'), 'AAD 常量存在')

await assert.rejects(() => store.get(uid, targetB), (e) => e.code === 'secret-identity-mismatch', '目标变更必须拒绝')

// 冷启动新实例读同一份文件
const store2 = createSecretStore({ dir })
assert.equal(await store2.get(uid, targetA), password, '冷启动解密')

// 迁移：逐条失败不阻断，空密码合法
const mig = await store.migrate([
  { uid: uid2, password: '', targetHash: targetC },
  { uid: 'bad', password: 'x', targetHash: targetA },
])
assert.deepEqual(mig.saved, [uid2])
assert.equal(mig.failed.length, 1)
assert.equal(await store2.get(uid2, targetC), '', '空密码是合法已保存值')

// 非法 uid / 非法目标 / 非字符串密码
await assert.rejects(() => store.set('short', { password: 'x', targetHash: targetA }), (e) => e.code === 'vault-bad-uid')
await assert.rejects(() => store.set(uid2, { password: 'x', targetHash: 'zz' }), (e) => e.code === 'vault-bad-target')
await assert.rejects(() => store.set(uid2, { password: 42, targetHash: targetC }), (e) => e.code === 'vault-bad-password')

// 删除
assert.equal(await store.delete(uid), true)
assert.equal(await store.get(uid, targetA), null)
assert.equal(await store.delete(uid), false)

// 密文损坏：读取与写入都必须抛错且不覆盖原文件
const before = readFileSync(join(dir, 'secrets.enc'), 'utf8')
writeFileSync(join(dir, 'secrets.enc'), '{not-json', 'utf8')
await assert.rejects(() => store2.get(uid2, targetC), (e) => e.code === 'vault-corrupt')
await assert.rejects(() => store2.set(uid2, { password: 'y', targetHash: targetC }), (e) => e.code === 'vault-corrupt')
assert.equal(readFileSync(join(dir, 'secrets.enc'), 'utf8'), '{not-json', '损坏文件不得被覆盖')
writeFileSync(join(dir, 'secrets.enc'), before, 'utf8')

// 密钥缺失：新建随机密钥后无法解密旧密文（fail-closed，不静默清空）
rmSync(join(dir, 'secrets.key'))
assert.equal(existsSync(join(dir, 'secrets.key')), false)
const store3 = createSecretStore({ dir })
await assert.rejects(() => store3.get(uid2, targetC), (e) => e.code === 'vault-decrypt')
assert.equal((await store3.listUids().catch((e) => e.code)), 'vault-decrypt')
assert.equal(existsSync(join(dir, 'secrets.key')), true, '缺失密钥会重建新密钥（但旧密文不可解）')

rmSync(dir, { recursive: true, force: true })
console.log('test-secretstore ok: 加密落盘/目标绑定/迁移/删除/损坏 fail-closed 全部通过')
