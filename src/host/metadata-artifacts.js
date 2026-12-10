import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, open, rename, rm, stat, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { appDir } from './appdir.js'

const MIB = 1024 * 1024
const DEFAULT_LIMITS = Object.freeze({
  maxArtifactBytes: 16 * MIB,
  maxTabArtifacts: 10,
  maxTabBytes: 64 * MIB,
  maxArtifacts: 200,
  maxTotalBytes: 128 * MIB,
})

const ERROR_MESSAGES = Object.freeze({
  'artifact-too-large': 'Metadata artifact exceeds the size limit.',
  'artifact-capacity-exceeded': 'Metadata artifact capacity is exhausted.',
  'artifact-not-found': 'Metadata artifact was not found.',
  'artifact-expired': 'Metadata artifact has expired.',
  'artifact-out-of-range': 'Metadata artifact offset is out of range.',
  'invalid-offset': 'Metadata artifact offset must be an aligned chunk boundary.',
  'invalid-chunk-limit': 'Metadata artifact chunk limit must be between 1 and 3.',
  'invalid-input': 'Metadata artifact input is invalid.',
  'artifact-disposed': 'Metadata artifact was disposed before it could be saved.',
  'artifact-storage-error': 'Metadata artifact storage operation failed.',
})

function artifactError(code) {
  const error = new Error(ERROR_MESSAGES[code])
  error.code = code
  return error
}

function publicError(error) {
  return Object.hasOwn(ERROR_MESSAGES, error?.code)
    ? artifactError(error.code)
    : artifactError('artifact-storage-error')
}

function nonNegativeInteger(value, fallback) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function positiveInteger(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function finiteNumber(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

function tabDirectoryName(tabId) {
  return createHash('sha256').update(tabId).digest('hex').slice(0, 32)
}

function isCodepointBoundary(buffer, offset) {
  return offset === 0 || offset === buffer.length || (buffer[offset] & 0xc0) !== 0x80
}

function nextCodepointBoundary(buffer, offset) {
  const lead = buffer[offset]
  const width = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4
  return Math.min(offset + width, buffer.length)
}

function chunkOffsets(buffer, chunkBytes) {
  const offsets = [0]
  let start = 0
  while (start < buffer.length) {
    let end = Math.min(start + chunkBytes, buffer.length)
    while (end > start && !isCodepointBoundary(buffer, end)) end--
    // 极小的测试分块也必须完整容纳一个 UTF-8 码点。
    if (end === start) end = nextCodepointBoundary(buffer, start)
    offsets.push(end)
    start = end
  }
  return offsets
}

function descriptorOf(entry) {
  return {
    artifactId: entry.artifactId,
    totalBytes: entry.totalBytes,
    totalChunks: entry.totalChunks,
    chunkBytes: entry.chunkBytes,
    sha256: entry.sha256,
    expiresAt: entry.expiresAt,
  }
}

export function createMetadataArtifactStore(options = {}) {
  const rootDir = resolve(options.dir ?? join(appDir(), 'metadata'))
  const clock = typeof options.now === 'function' ? options.now : Date.now
  const ttlMs = finiteNumber(options.ttlMs, 2 * 60 * 60 * 1000)
  const chunkBytes = positiveInteger(options.chunkBytes, 16 * 1024)
  const suppliedLimits = options.limits ?? {}
  const limits = {
    maxArtifactBytes: nonNegativeInteger(suppliedLimits.maxArtifactBytes, DEFAULT_LIMITS.maxArtifactBytes),
    maxTabArtifacts: nonNegativeInteger(suppliedLimits.maxTabArtifacts, DEFAULT_LIMITS.maxTabArtifacts),
    maxTabBytes: nonNegativeInteger(suppliedLimits.maxTabBytes, DEFAULT_LIMITS.maxTabBytes),
    maxArtifacts: nonNegativeInteger(
      suppliedLimits.maxArtifacts ?? suppliedLimits.maxGlobalArtifacts,
      DEFAULT_LIMITS.maxArtifacts,
    ),
    maxTotalBytes: nonNegativeInteger(
      suppliedLimits.maxTotalBytes ?? suppliedLimits.maxGlobalBytes,
      DEFAULT_LIMITS.maxTotalBytes,
    ),
  }

  const registry = new Map()
  const tabGenerations = new Map()
  let generation = 0
  let queue = Promise.resolve()
  let cleanupTimer = null

  const now = () => {
    const value = clock()
    return value instanceof Date ? value.getTime() : value
  }

  const safePath = (...parts) => {
    const file = resolve(rootDir, ...parts)
    const rel = relative(rootDir, file)
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw artifactError('artifact-storage-error')
    }
    return file
  }

  const tabDir = (tabId) => safePath(tabDirectoryName(tabId))
  const artifactPath = (tabId, artifactId) => safePath(tabDirectoryName(tabId), `${artifactId}.sql`)
  const tempPath = (tabId) => safePath(tabDirectoryName(tabId), `.${randomBytes(12).toString('hex')}.tmp`)

  const enqueue = (operation) => {
    const result = queue.then(operation)
    queue = result.catch(() => {})
    return result
  }

  const removeFile = async (file) => {
    try { await unlink(file) } catch { /* 清理是幂等的，文件可能已被移除 */ }
  }

  const removeEntry = async (entry) => {
    registry.delete(entry.artifactId)
    await removeFile(entry.file)
  }

  const clearExpired = async (at) => {
    for (const entry of [...registry.values()]) {
      if (entry.status === 'ready' && entry.expiresAt <= at) await removeEntry(entry)
    }
  }

  const oldestReady = (tabId) => [...registry.values()]
    .filter((entry) => entry.status === 'ready' && (tabId === undefined || entry.tabId === tabId))
    .sort((a, b) => a.lastAccessAt - b.lastAccessAt)[0]

  const reserveCapacity = async (tabId, totalBytes, at) => {
    await clearExpired(at)
    if (totalBytes > limits.maxTabBytes || limits.maxTabArtifacts < 1
      || totalBytes > limits.maxTotalBytes || limits.maxArtifacts < 1) {
      throw artifactError('artifact-capacity-exceeded')
    }

    let tabCount = 0
    let tabBytes = 0
    for (const entry of registry.values()) {
      if (entry.tabId === tabId) {
        tabCount++
        tabBytes += entry.totalBytes
      }
    }
    while (tabCount + 1 > limits.maxTabArtifacts || tabBytes + totalBytes > limits.maxTabBytes) {
      const oldest = oldestReady(tabId)
      if (!oldest) throw artifactError('artifact-capacity-exceeded')
      await removeEntry(oldest)
      tabCount--
      tabBytes -= oldest.totalBytes
    }

    let totalCount = registry.size
    let usedBytes = [...registry.values()].reduce((sum, entry) => sum + entry.totalBytes, 0)
    while (totalCount + 1 > limits.maxArtifacts || usedBytes + totalBytes > limits.maxTotalBytes) {
      const oldest = oldestReady()
      if (!oldest) throw artifactError('artifact-capacity-exceeded')
      await removeEntry(oldest)
      totalCount--
      usedBytes -= oldest.totalBytes
    }
  }

  const newArtifactId = () => {
    let artifactId
    do { artifactId = `md_${randomBytes(16).toString('hex')}` } while (registry.has(artifactId))
    return artifactId
  }

  const create = (input = {}) => {
    const { tabId, text, profileUid, targetHash, engine } = input ?? {}
    if (typeof tabId !== 'string' || tabId.length === 0 || typeof text !== 'string' || text.length === 0) {
      return Promise.reject(artifactError('invalid-input'))
    }
    const totalBytes = Buffer.byteLength(text, 'utf8')
    if (totalBytes > limits.maxArtifactBytes) {
      return Promise.reject(artifactError('artifact-too-large'))
    }

    // 必须在入队前取样；随后同步发生的 dispose 会使这次创建失效。
    const createGeneration = generation
    const tabGeneration = tabGenerations.get(tabId) ?? 0
    return enqueue(async () => {
      let entry = null
      let temporary = null
      let temporaryCreated = false
      let renamed = false
      try {
        if (createGeneration !== generation || tabGeneration !== (tabGenerations.get(tabId) ?? 0)) {
          throw artifactError('artifact-disposed')
        }
        const data = Buffer.from(text, 'utf8')
        const at = now()
        await reserveCapacity(tabId, data.length, at)
        const artifactId = newArtifactId()
        const file = artifactPath(tabId, artifactId)
        temporary = tempPath(tabId)
        const offsets = chunkOffsets(data, chunkBytes)
        entry = {
          artifactId,
          tabId,
          file,
          profileUid,
          targetHash,
          engine,
          totalBytes: data.length,
          totalChunks: offsets.length - 1,
          chunkBytes,
          sha256: createHash('sha256').update(data).digest('hex'),
          expiresAt: at + ttlMs,
          lastAccessAt: at,
          offsets,
          status: 'pending',
          generation: createGeneration,
          tabGeneration,
        }

        // 预留先入注册表；pending 项对 peek/read 不可见，失败时释放。
        registry.set(artifactId, entry)
        await mkdir(tabDir(tabId), { recursive: true, mode: 0o700 })
        let handle = null
        try {
          handle = await open(temporary, 'wx', 0o600)
          temporaryCreated = true
          await handle.writeFile(data)
          await handle.sync()
          await handle.close()
          handle = null
          await chmod(temporary, 0o600)
          await rename(temporary, file)
          renamed = true
          temporary = null
          temporaryCreated = false
        } finally {
          if (handle) await handle.close().catch(() => {})
        }

        const info = await stat(file)
        if (info.size !== entry.totalBytes) throw artifactError('artifact-storage-error')
        if (createGeneration !== generation || tabGeneration !== (tabGenerations.get(tabId) ?? 0)) {
          throw artifactError('artifact-disposed')
        }
        entry.status = 'ready'
        return descriptorOf(entry)
      } catch (error) {
        if (entry) registry.delete(entry.artifactId)
        if (temporaryCreated) await removeFile(temporary)
        if (renamed && entry) await removeFile(entry.file)
        throw publicError(error)
      }
    })
  }

  const peek = (artifactId) => {
    const entry = registry.get(artifactId)
    if (!entry || entry.status !== 'ready' || entry.expiresAt <= now()
      || entry.generation !== generation
      || entry.tabGeneration !== (tabGenerations.get(entry.tabId) ?? 0)) return null
    return {
      artifactId: entry.artifactId,
      profileUid: entry.profileUid,
      targetHash: entry.targetHash,
      engine: entry.engine,
      totalBytes: entry.totalBytes,
      totalChunks: entry.totalChunks,
      expiresAt: entry.expiresAt,
    }
  }

  const read = (artifactId, options = {}) => enqueue(async () => {
    try {
      const { byteOffset = 0, chunkLimit = 1 } = options ?? {}
      const entry = registry.get(artifactId)
      if (!entry || entry.status !== 'ready') throw artifactError('artifact-not-found')
      if (entry.generation !== generation || entry.tabGeneration !== (tabGenerations.get(entry.tabId) ?? 0)) {
        throw artifactError('artifact-disposed')
      }
      if (entry.expiresAt <= now()) throw artifactError('artifact-expired')
      if (!Number.isSafeInteger(byteOffset) || byteOffset < 0) throw artifactError('invalid-offset')
      if (!Number.isSafeInteger(chunkLimit) || chunkLimit < 1 || chunkLimit > 3) {
        throw artifactError('invalid-chunk-limit')
      }

      const chunkStart = entry.offsets.indexOf(byteOffset)
      if (chunkStart < 0) {
        throw artifactError(byteOffset >= entry.totalBytes
          ? 'artifact-out-of-range'
          : 'invalid-offset')
      }
      if (chunkStart >= entry.totalChunks) throw artifactError('artifact-out-of-range')
      const chunkEnd = Math.min(chunkStart + chunkLimit, entry.totalChunks)
      const start = entry.offsets[chunkStart]
      const end = entry.offsets[chunkEnd]
      const length = end - start
      const buffer = Buffer.allocUnsafe(length)
      let handle = null
      try {
        handle = await open(entry.file, 'r')
        const info = await handle.stat()
        if (info.size !== entry.totalBytes) throw artifactError('artifact-storage-error')
        let actual = 0
        while (actual < length) {
          const { bytesRead } = await handle.read(buffer, actual, length - actual, start + actual)
          if (bytesRead === 0) throw artifactError('artifact-storage-error')
          actual += bytesRead
        }
        if (actual !== length) throw artifactError('artifact-storage-error')
      } finally {
        if (handle) await handle.close().catch(() => {})
      }

      const at = now()
      if (entry.generation !== generation || entry.tabGeneration !== (tabGenerations.get(entry.tabId) ?? 0)) {
        throw artifactError('artifact-disposed')
      }
      entry.lastAccessAt = at
      entry.expiresAt = at + ttlMs
      return {
        artifactId: entry.artifactId,
        content: buffer.toString('utf8'),
        chunkStart,
        chunkEnd,
        nextChunkOffset: chunkEnd < entry.totalChunks ? entry.offsets[chunkEnd] : null,
        totalChunks: entry.totalChunks,
        totalBytes: entry.totalBytes,
        sha256: entry.sha256,
        expiresAt: entry.expiresAt,
      }
    } catch (error) {
      throw publicError(error)
    }
  })

  const discard = (artifactId) => enqueue(async () => {
    const entry = registry.get(artifactId)
    if (entry) await removeEntry(entry)
  })

  const disposeTab = (tabId) => {
    const key = String(tabId ?? '')
    tabGenerations.set(key, (tabGenerations.get(key) ?? 0) + 1)
    return enqueue(async () => {
      for (const entry of [...registry.values()]) {
        if (entry.tabId === key) registry.delete(entry.artifactId)
      }
      try { await rm(tabDir(key), { recursive: true, force: true }) } catch { /* 页签可能尚未落盘 */ }
    })
  }

  const disposeAll = () => {
    generation++
    for (const tabId of tabGenerations.keys()) tabGenerations.set(tabId, tabGenerations.get(tabId) + 1)
    return enqueue(async () => {
      registry.clear()
      try { await rm(rootDir, { recursive: true, force: true }) } catch { /* 根目录可能不存在 */ }
    })
  }

  const startCleanup = () => {
    if (cleanupTimer) return
    const intervalMs = Math.max(10, Math.min(60_000, ttlMs / 2))
    cleanupTimer = setInterval(() => {
      enqueue(() => clearExpired(now())).catch(() => {})
    }, intervalMs)
    cleanupTimer.unref?.()
  }

  const stopCleanup = () => {
    if (!cleanupTimer) return
    clearInterval(cleanupTimer)
    cleanupTimer = null
  }

  if (options.autoCleanup ?? true) startCleanup()

  return {
    create,
    peek,
    read,
    discard,
    disposeTab,
    disposeAll,
    startCleanup,
    stopCleanup,
  }
}

export const metadataArtifacts = createMetadataArtifactStore()
