import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMetadataArtifactStore } from '../src/host/metadata-artifacts.js'

const tempRoot = await mkdtemp(join(tmpdir(), 'dsh-db-metadata-artifact-'))
const root = join(tempRoot, 'nested')
let now = 1_000
const store = createMetadataArtifactStore({
  dir: root,
  now: () => now,
  ttlMs: 100,
  chunkBytes: 16,
  autoCleanup: false,
  limits: { maxArtifactBytes: 128, maxTabArtifacts: 2, maxTabBytes: 180, maxArtifacts: 3, maxTotalBytes: 240 },
})

try {
  const text = '甲🙂Z'.repeat(10)
  const created = await store.create({ tabId: '../unsafe', text, profileUid: 'profile', targetHash: 'target', engine: 'mssql' })
  assert.match(created.artifactId, /^md_[a-f0-9]{32}$/)
  assert.equal(created.totalBytes, Buffer.byteLength(text))
  assert.ok(created.totalChunks > 2)
  assert.equal(Object.hasOwn(created, 'file'), false)
  assert.equal(Object.hasOwn(store.peek(created.artifactId), 'file'), false)

  const first = await store.read(created.artifactId, { byteOffset: 0, chunkLimit: 2 })
  assert.ok(Buffer.from(first.content, 'utf8').length <= 32, 'chunkLimit=2 最多读取两个 16KB 目标块')
  assert.ok(Buffer.from(text).subarray(0, Buffer.byteLength(first.content)).equals(Buffer.from(first.content)))
  const all = [first.content]
  let next = first.nextChunkOffset
  while (next !== null) {
    const page = await store.read(created.artifactId, { byteOffset: next })
    all.push(page.content)
    next = page.nextChunkOffset
  }
  assert.equal(all.join(''), text, '所有 UTF-8 分页无损重组')
  await assert.rejects(store.read(created.artifactId, { byteOffset: 1 }), (error) => error?.code === 'invalid-offset')
  await assert.rejects(store.read(created.artifactId, { byteOffset: created.totalBytes }), (error) => error?.code === 'artifact-out-of-range')
  await assert.rejects(store.read(created.artifactId, { chunkLimit: 4 }), (error) => error?.code === 'invalid-chunk-limit')

  now += 90
  const before = store.peek(created.artifactId).expiresAt
  await store.read(created.artifactId)
  assert.ok(store.peek(created.artifactId).expiresAt > before, '读取后续期')
  now += 99
  assert.ok(store.peek(created.artifactId))
  now += 2
  assert.equal(store.peek(created.artifactId), null)
  await assert.rejects(store.read(created.artifactId), (error) => error?.code === 'artifact-expired')

  const a = await store.create({ tabId: 'tab', text: 'a'.repeat(40), profileUid: 'p', targetHash: 't', engine: 'mssql' })
  const b = await store.create({ tabId: 'tab', text: 'b'.repeat(40), profileUid: 'p', targetHash: 't', engine: 'mssql' })
  now += 1
  await store.read(a.artifactId)
  const c = await store.create({ tabId: 'tab', text: 'c'.repeat(20), profileUid: 'p', targetHash: 't', engine: 'mssql' })
  assert.equal(store.peek(b.artifactId), null, 'tab LRU 淘汰最旧未读项')
  assert.ok(store.peek(a.artifactId))
  assert.ok(store.peek(c.artifactId))

  const disposing = store.disposeTab('tab')
  const pending = store.create({ tabId: 'tab', text: 'disposed', profileUid: 'p', targetHash: 't', engine: 'mssql' })
  await Promise.allSettled([disposing, pending])
  assert.equal(store.peek(c.artifactId), null, '页签清理后既有 artifact 不可读')
  const recreated = await store.create({ tabId: 'tab', text: 'new', profileUid: 'p', targetHash: 't', engine: 'mssql' })
  assert.ok(store.peek(recreated.artifactId), '同页签可重新创建 artifact')

  const raceText = 'race-content'
  const race = await store.create({ tabId: 'race', text: raceText, profileUid: 'p', targetHash: 't', engine: 'mssql' })
  const raceRead = store.read(race.artifactId)
  const raceDispose = store.disposeTab('race')
  await assert.rejects(raceRead, (error) => error?.code === 'artifact-disposed')
  await raceDispose
  assert.equal(store.peek(race.artifactId), null)

  await assert.rejects(store.create({ tabId: 'big', text: 'x'.repeat(129), profileUid: 'p', targetHash: 't', engine: 'mssql' }), (error) => error?.code === 'artifact-too-large')
  await assert.rejects(store.create({ tabId: '', text: 'x', profileUid: 'p', targetHash: 't', engine: 'mssql' }), (error) => error?.code === 'invalid-input')
  assert.equal(JSON.stringify(await store.read(a.artifactId).catch((error) => ({ code: error.code, message: error.message }))).includes(root), false)
  await store.disposeAll()
  await assert.rejects(store.read(a.artifactId), (error) => error?.code === 'artifact-not-found')
  console.log('test-metadata-artifacts: ok')
} finally {
  store.stopCleanup()
  await rm(tempRoot, { recursive: true, force: true })
}
