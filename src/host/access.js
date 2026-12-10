// 宿主安全底座（二）：档案级 AI 访问授权 + 审计。
// 授权键 = 连接档案 uid × 连接目标指纹（targetHash），跨 DSH 会话持久、默认拒绝。
// 审计追加 ~/.dsh-db-plugin/audit.jsonl：只记 SQL 摘要（SHA-256）与元数据，不记原文。
// 文件损坏时授权按空库处理（默认拒绝）；写入前严格解析，绝不静默覆盖。
// 旧版（v1，按会话授权）不迁移：会话授权升格为档案级会放大授权面，宁可让用户对新模型重新授一次。

import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appDir } from './appdir.js'

const LEVELS = new Set(['read', 'write'])
const UID_RE = /^[A-Za-z0-9_-]{8,64}$/
const HASH_RE = /^[a-f0-9]{16}$/
const AUDIT_MAX_BYTES = 5 * 1024 * 1024
const MAX_PROFILES = 200

export function sha256Hex(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex')
}

/** 连接目标指纹：档案"连到哪、以谁连"的摘要（不含 database/schema——切库不失效授权）。 */
export function targetHashOf(profile) {
  if (!profile || typeof profile !== 'object') return ''
  const engine = String(profile.engine ?? 'mssql').toLowerCase().trim()
  const server = String(profile.filePath ?? profile.server ?? '').trim().toLowerCase()
  const port = profile.port == null || profile.port === '' ? '' : String(Number(profile.port) || profile.port)
  const auth = String(profile.authType ?? '').toLowerCase().trim()
  const user = String(profile.user ?? '').trim()
  const domain = String(profile.domain ?? '').trim().toLowerCase()
  const cs = String(profile.connectString ?? '')
  const parts = [engine, server, port, auth, user, domain, cs]
  if (engine === 'oracle') {
    parts.push(String(profile.connectType ?? '').toLowerCase().trim(), String(profile.database ?? '').trim())
  }
  return sha256Hex(parts.join('\u0000')).slice(0, 16)
}

export function validUid(uid) {
  return typeof uid === 'string' && UID_RE.test(uid)
}

function atomicWrite(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  writeFileSync(tmp, text, { mode: 0o600 })
  try {
    const fd = openSync(tmp, 'r+')
    try { fsyncSync(fd) } finally { closeSync(fd) }
  } catch { /* 部分文件系统不支持 fsync */ }
  renameSync(tmp, file)
  try { chmodSync(file, 0o600) } catch { /* Windows ACL 继承 */ }
}

const REDACTORS = [
  [/\b(password|pwd)\s*=\s*[^;,\s]+/gi, (_m, p1) => `${p1}=***`],
  [/(\/\/|@)[^/\s:@]+:[^@\s/]+@/g, (_m, p1) => `${p1}***:***@`],
]
export function redactText(text, max = 200) {
  let s = String(text ?? '')
  for (const [re, repl] of REDACTORS) s = s.replace(re, repl)
  s = s.replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max) + '…' : s
}

export function createAccess({ dir, maxProfiles = MAX_PROFILES } = {}) {
  const root = dir ?? appDir()
  const file = join(root, 'grants.json')
  const auditFile = join(root, 'audit.jsonl')
  const auditOldFile = join(root, 'audit.1.jsonl')
  let cache = null   // { mtimeMs, size, profiles: Map<uid, {level, targetHash, updatedAt}> }
  let queue = Promise.resolve()
  const enqueue = (fn) => {
    const run = queue.then(fn, fn)
    queue = run.then(() => {}, () => {})
    return run
  }

  const parseState = (raw) => {
    const profiles = new Map()
    for (const [uid, g] of Object.entries(raw?.profiles ?? {})) {
      if (!UID_RE.test(uid) || !g || typeof g !== 'object') continue
      const level = String(g.level ?? '')
      const targetHash = String(g.targetHash ?? '')
      if (!LEVELS.has(level) || !HASH_RE.test(targetHash)) continue
      profiles.set(uid, { level, targetHash, updatedAt: Number(g.updatedAt) || 0 })
    }
    return profiles
  }

  const read = (strict = false) => {
    if (!existsSync(file)) {
      if (strict) return new Map()
      return cache?.profiles ?? new Map()
    }
    let st
    try { st = statSync(file) } catch { return cache?.profiles ?? new Map() }
    if (cache && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.profiles
    try {
      const profiles = parseState(JSON.parse(readFileSync(file, 'utf8')))
      cache = { mtimeMs: st.mtimeMs, size: st.size, profiles }
      return profiles
    } catch (e) {
      if (strict) throw new Error(`授权文件损坏，拒绝写入以免覆盖（${e.message}）。`)
      return new Map()
    }
  }

  const write = (profiles) => {
    let list = [...profiles.entries()]
    if (list.length > maxProfiles) {
      list = list.sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, maxProfiles)
    }
    const payload = {
      v: 2,
      profiles: Object.fromEntries(list.map(([uid, g]) => [uid, {
        level: g.level,
        targetHash: g.targetHash,
        updatedAt: g.updatedAt,
      }])),
    }
    atomicWrite(file, JSON.stringify(payload))
    const st = statSync(file)
    cache = { mtimeMs: st.mtimeMs, size: st.size, profiles: new Map(list) }
  }

  const levelOf = (uid, targetHash) => {
    if (!validUid(uid)) return 'off'
    const g = read().get(uid)
    if (!g) return 'off'
    if (!targetHash || g.targetHash !== targetHash) return 'stale'
    return g.level
  }

  return {
    /** 当前授权级别；targetHash 不符返回 'stale'（需要重新授权）。 */
    levelOf,
    check(uid, targetHash) {
      if (!validUid(uid) || !HASH_RE.test(String(targetHash ?? ''))) return { ok: false, code: 'no-profile' }
      const level = levelOf(uid, targetHash)
      if (level === 'stale') return { ok: false, code: 'stale', level }
      if (level === 'off') return { ok: false, code: 'denied', level }
      return { ok: true, level }
    },
    set(uid, level, targetHash) {
      return enqueue(() => {
        if (!validUid(uid)) throw new Error('档案标识无效。')
        if (level !== 'off' && !LEVELS.has(level)) throw new Error('授权级别无效。')
        if (level !== 'off' && !HASH_RE.test(String(targetHash ?? ''))) throw new Error('连接目标指纹无效。')
        const profiles = read(true)
        if (level === 'off') profiles.delete(uid)
        else profiles.set(uid, { level, targetHash: String(targetHash), updatedAt: Date.now() })
        write(profiles)
        return { ok: true }
      })
    },
    revoke(uid) {
      return enqueue(() => {
        const profiles = read(true)
        let removed = 0
        if (uid != null) {
          if (profiles.delete(String(uid))) removed = 1
        } else {
          removed = profiles.size
          profiles.clear()
        }
        write(profiles)
        return { ok: true, removed }
      })
    },
    /** 等待已排队的授权写入落盘，供读取返回前消除撤销竞态。 */
    settled() { return queue },
    /** 全部档案授权表（uid → {level,targetHash}），供客户端展示。 */
    list() {
      return Object.fromEntries([...read()].map(([uid, g]) => [uid, { level: g.level, targetHash: g.targetHash }]))
    },
    /** 审计文件可写性预检：写类工具在执行前调用，不可写则 fail-closed（不追加内容）。 */
    canAudit() {
      try {
        appendFileSync(auditFile, '', { mode: 0o600 }); return true
      } catch { return false }
    },
    /** 追加审计；返回 {ok}，绝不抛。写类调用方应在 ok=false 时 fail-closed。 */
    audit(event = {}) {
      try {
        if (existsSync(auditFile)) {
          try {
            if (statSync(auditFile).size > AUDIT_MAX_BYTES) renameSync(auditFile, auditOldFile)
          } catch { /* 轮转失败不阻断 */ }
        }
        const allowed = new Set([
          'ts', 'sessionId', 'tool', 'profileUid', 'targetHash', 'engine', 'server', 'database',
          'need', 'level', 'tabId', 'durationMs', 'detail', 'approval', 'result', 'sqlSha256', 'sqlBytes', 'error',
        ])
        const safe = {}
        for (const [key, value] of Object.entries(event)) if (allowed.has(key)) safe[key] = value
        const line = JSON.stringify({
          ts: Number(event.ts) || Date.now(),
          ...safe,
          profileLabel: event.profileLabel ? redactText(event.profileLabel, 80) : null,
          error: event.error ? redactText(event.error, 200) : null,
        }) + '\n'
        appendFileSync(auditFile, line, { mode: 0o600 })
        try { chmodSync(auditFile, 0o600) } catch { /* ignore */ }
        return { ok: true }
      } catch (e) {
        return { ok: false, error: e?.message ?? String(e) }
      }
    },
    readAudit(limit = 200) {
      const n = Math.max(1, Math.min(500, Number(limit) || 200))
      try {
        if (!existsSync(auditFile)) return []
        const lines = readFileSync(auditFile, 'utf8').split('\n').filter(Boolean)
        const out = []
        for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
          try { out.push(JSON.parse(lines[i])) } catch { /* 跳过坏行 */ }
        }
        return out
      } catch { return [] }
    },
  }
}

export const access = createAccess()
