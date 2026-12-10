// 宿主安全底座（一）：凭据保险库。
// 档案密码由客户端一次性送入，宿主以 AES-256-GCM 整体加密落盘（~/.dsh-db-plugin/secrets.enc），
// 密钥在 secrets.key（0600）。浏览器 localStorage 不再保留密码；连接时宿主解密后直接交给驱动。
// 诚实边界：密钥与密文同目录，只防明文泄漏/备份直读，不防同用户恶意进程。
// 密钥/密文损坏一律 fail-closed（抛错），绝不用空库覆盖原文件。

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmodSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appDir } from './appdir.js'

export { appDir }

export const VAULT_AAD = 'dsh-db-plugin:secrets:v1'
const UID_RE = /^[A-Za-z0-9_-]{8,64}$/
const HASH_RE = /^[a-f0-9]{16}$/

export class VaultError extends Error {
  constructor(message, code = 'vault-error') {
    super(message)
    this.code = code
  }
}

function readKey(keyFile) {
  if (!existsSync(keyFile)) {
    const hex = randomBytes(32).toString('hex')
    try {
      writeFileSync(keyFile, hex + '\n', { mode: 0o600, flag: 'wx' })
    } catch (e) {
      if (e?.code !== 'EEXIST') throw new VaultError(`无法创建密钥文件：${e.message}`, 'vault-key-write')
    }
  }
  let raw
  try {
    raw = readFileSync(keyFile, 'utf8').trim()
    chmodSync(keyFile, 0o600)
  } catch (e) {
    throw new VaultError(`无法读取密钥文件：${e.message}`, 'vault-key-read')
  }
  if (!/^[a-f0-9]{64}$/i.test(raw)) {
    throw new VaultError('密钥文件格式异常（应为 64 位十六进制）。已保存的密码无法解密。', 'vault-key-invalid')
  }
  return Buffer.from(raw, 'hex')
}

function atomicWrite(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  try {
    writeFileSync(tmp, text, { mode: 0o600 })
    try {
      const fd = openSync(tmp, 'r+')
      try { fsyncSync(fd) } finally { closeSync(fd) }
    } catch { /* 部分文件系统不支持 fsync，忽略 */ }
    renameSync(tmp, file)
    try { chmodSync(file, 0o600) } catch { /* Windows ACL 由用户目录继承 */ }
  } catch (e) {
    throw new VaultError(`写入失败：${e.message}`, 'vault-write')
  }
}

export function createSecretStore({ dir, keyFile, file } = {}) {
  const root = dir ?? appDir()
  const keyPath = keyFile ?? join(root, 'secrets.key')
  const encPath = file ?? join(root, 'secrets.enc')
  let cache = null   // { mtimeMs, size, profiles: Map<uid,{password,targetHash}> }
  let queue = Promise.resolve()

  const enqueue = (fn) => {
    const run = queue.then(fn, fn)
    queue = run.then(() => {}, () => {})
    return run
  }

  const decrypt = () => {
    if (!existsSync(encPath)) return new Map()
    let st
    try { st = statSync(encPath) } catch { return new Map() }
    if (cache && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.profiles
    let box
    try { box = JSON.parse(readFileSync(encPath, 'utf8')) } catch (e) {
      throw new VaultError(`凭据库损坏（无法解析）：${e.message}`, 'vault-corrupt')
    }
    if (box?.v !== 1 || box?.alg !== 'aes-256-gcm' || !box.iv || !box.tag || !box.data) {
      throw new VaultError('凭据库格式不支持。', 'vault-corrupt')
    }
    let plain
    try {
      const key = readKey(keyPath)
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'))
      d.setAAD(Buffer.from(VAULT_AAD))
      d.setAuthTag(Buffer.from(box.tag, 'base64'))
      plain = Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8')
    } catch (e) {
      if (e instanceof VaultError) throw e
      throw new VaultError('凭据库无法解密（密钥不匹配或文件被篡改）。请在连接对话框重新输入密码。', 'vault-decrypt')
    }
    let parsed
    try { parsed = JSON.parse(plain) } catch (e) {
      throw new VaultError(`凭据库内容损坏：${e.message}`, 'vault-corrupt')
    }
    const profiles = new Map()
    for (const [uid, rec] of Object.entries(parsed?.profiles ?? {})) {
      if (!UID_RE.test(uid) || typeof rec !== 'object' || rec === null) continue
      if (typeof rec.password !== 'string') continue
      const targetHash = typeof rec.targetHash === 'string' && HASH_RE.test(rec.targetHash) ? rec.targetHash : ''
      profiles.set(uid, { password: rec.password, targetHash })
    }
    cache = { mtimeMs: st.mtimeMs, size: st.size, profiles }
    return profiles
  }

  const encrypt = (profiles) => {
    const key = readKey(keyPath)
    const plain = JSON.stringify({ v: 1, profiles: Object.fromEntries(profiles) })
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', key, iv)
    c.setAAD(Buffer.from(VAULT_AAD))
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()])
    const box = { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }
    atomicWrite(encPath, JSON.stringify(box))
    const st = statSync(encPath)
    cache = { mtimeMs: st.mtimeMs, size: st.size, profiles }
  }

  const assertUid = (uid) => {
    if (!UID_RE.test(String(uid ?? ''))) throw new VaultError('档案标识无效。', 'vault-bad-uid')
    return String(uid)
  }
  const assertTarget = (targetHash) => {
    if (typeof targetHash !== 'string' || !HASH_RE.test(targetHash)) {
      throw new VaultError('档案连接目标指纹无效。', 'vault-bad-target')
    }
    return targetHash
  }

  return {
    /** 已保存密码的档案 uid 列表（解密失败会抛 VaultError）。 */
    listUids() { return enqueue(() => [...decrypt().keys()]) },
    /**
     * 取密码：无记录返回 null；targetHash 与记录不符抛 secret-identity-mismatch。
     * 空字符串是合法密码（明确保存过空密码时）。
     */
    get(uid, targetHash) {
      return enqueue(() => {
        const rec = decrypt().get(assertUid(uid))
        if (!rec) return null
        if (targetHash && rec.targetHash !== assertTarget(targetHash)) {
          throw new VaultError('档案连接目标已变更，已保存的密码不再匹配；请重新输入密码。', 'secret-identity-mismatch')
        }
        return rec.password
      })
    },
    set(uid, { password, targetHash } = {}) {
      return enqueue(() => {
        const id = assertUid(uid)
        if (typeof password !== 'string') throw new VaultError('密码必须是字符串。', 'vault-bad-password')
        const hash = assertTarget(targetHash)
        const profiles = decrypt()   // 解密失败时绝不覆盖
        profiles.set(id, { password, targetHash: hash })
        encrypt(profiles)
      })
    },
    delete(uid) {
      return enqueue(() => {
        const id = assertUid(uid)
        const profiles = decrypt()
        if (!profiles.delete(id)) return false
        encrypt(profiles)
        return true
      })
    },
    /** 批量迁移：条目 {uid,password,targetHash}；单条失败不影响其它条。 */
    migrate(items) {
      return enqueue(() => {
        if (!Array.isArray(items)) throw new VaultError('迁移条目无效。', 'vault-bad-migrate')
        if (items.length > 100) throw new VaultError('单次最多迁移 100 条。', 'vault-bad-migrate')
        const profiles = decrypt()
        const saved = []
        const failed = []
        for (const item of items) {
          try {
            const id = assertUid(item?.uid)
            if (typeof item.password !== 'string') throw new VaultError('密码必须是字符串。', 'vault-bad-password')
            const hash = assertTarget(item.targetHash)
            profiles.set(id, { password: item.password, targetHash: hash })
            saved.push(id)
          } catch (e) {
            failed.push({ uid: String(item?.uid ?? ''), error: e?.message ?? String(e) })
          }
        }
        if (saved.length) encrypt(profiles)
        return { saved, failed }
      })
    },
  }
}

export const secretStore = createSecretStore()
