import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAccess } from '../src/host/access.js'
import { createMetadataArtifactStore } from '../src/host/metadata-artifacts.js'
import { registerTools } from '../src/host/tools.js'

const uid = '0123456789abcdef0123456789abcdef'
const otherUid = 'fedcba9876543210fedcba9876543210'
const target = 'a'.repeat(16)
const otherTarget = 'b'.repeat(16)
const root = await mkdtemp(join(tmpdir(), 'dsh-db-tools-metadata-'))
const access = createAccess({ dir: root })
const store = createMetadataArtifactStore({ dir: join(root, 'artifacts'), autoCleanup: false })
let definition = 'CREATE PROCEDURE [dbo].[p] AS SELECT 1'
const rows = [
  { schema_name: 'dbo', name: 'p', kind: 'proc' },
  { schema_name: 'sales', name: 'private_search_term', kind: 'table' },
]
const recordset = (values) => Object.assign(values, {
  columns: Object.fromEntries(values.flatMap((row) => Object.keys(row).map((key) => [key, {}]))),
})
const entry = {
  tabId: 'meta-tab',
  alive: true,
  cacheGeneration: 1,
  profile: { engine: 'mssql', server: 'DB01', database: 'app', schema: 'dbo', profileUid: uid, targetHash: target, profileLabel: '元数据档案' },
  currentDatabase: 'app',
  runExclusive: (fn) => fn(),
  request: async () => ({
    input() { return this },
    async query(sql) {
      if (/sys\.sql_modules/i.test(sql)) return { recordset: recordset([{ definition, uses_ansi_nulls: true, uses_quoted_identifier: true }]) }
      if (/sys\.objects/i.test(sql)) return { recordset: recordset(rows) }
      throw new Error(`unexpected sql: ${sql}`)
    },
  }),
}
const entries = new Map([['meta-tab', entry]])
const manager = { get: (id) => entries.get(id) ?? null, state: () => [...entries.values()], lastProfiles: new Map() }
const editorStates = new Map([['meta-tab', { text: '', updatedAt: 1 }]])
const tabMeta = { tabs: [], activeTabId: 'meta-tab', updatedAt: 1 }
const registry = new Map()
const ctx = {
  tools: { register: (def) => registry.set(def.name, def) },
  get: () => null,
  logger: { warn() {} },
}
registerTools(ctx, manager, editorStates, {}, tabMeta, access, store)
const tool = (name) => registry.get(name)
const exec = { agent: { id: 'metadata-session' }, callId: 'call-1' }

try {
  await access.set(uid, 'read', target)
  let out = await tool('db_metadata').execute({ operation: 'search', query: 'private_search_term' }, exec)
  assert.match(out, /private_search_term/)
  assert.match(out, /不可信数据/)
  assert.match(out, /\n\[页签\] meta-tab = 用户当前活动页签$/, '输出收尾带页签语境行（数据信封之后，计入 60KB 上限）')

  definition = 'CREATE PROCEDURE [dbo].[p] AS SELECT ```inline_definition_secret'
  out = await tool('db_metadata').execute({ operation: 'definition', name: 'p', kind: 'proc' }, exec)
  assert.match(out, /````sql\nCREATE PROCEDURE/)
  assert.match(out, /inline_definition_secret/)

  const originalExclusive = entry.runExclusive
  entry.runExclusive = async (fn) => {
    const result = await originalExclusive(fn)
    entry.currentDatabase = 'other'
    return result
  }
  out = await tool('db_metadata').execute({ operation: 'definition', name: 'p', kind: 'proc' }, exec)
  assert.match(out, /binding-changed/, '同条目切库也必须使读取结果失效')
  entry.currentDatabase = 'app'
  entry.runExclusive = originalExclusive

  definition = `CREATE PROCEDURE [dbo].[p] AS\n${'`'.repeat(48 * 1024)}`
  out = await tool('db_metadata').execute({ operation: 'definition', name: 'p', kind: 'proc' }, exec)
  const artifactId = out.match(/md_[a-f0-9]{32}/)?.[0]
  assert.ok(artifactId, '大定义应返回 artifactId')
  assert.match(out, /db_metadata_read/)

  out = await tool('db_metadata_read').execute({ artifactId, chunkLimit: 3 }, exec)
  assert.match(out, /"chunkEnd":1/, '多块响应超限时应回退到单块')
  assert.match(out, /nextChunkOffset/)

  entries.set('meta-tab', {
    ...entry,
    profile: { ...entry.profile, profileUid: otherUid, targetHash: otherTarget, profileLabel: '另一档案' },
  })
  out = await tool('db_metadata_read').execute({ artifactId }, exec)
  assert.match(out, /不可信数据/, '切换当前档案后仍按 artifact 原档案授权')
  assert.equal(access.readAudit(1)[0].profileUid, uid)
  await access.set(otherUid, 'read', otherTarget)
  await access.revoke(uid)
  out = await tool('db_metadata_read').execute({ artifactId }, exec)
  assert.match(out, /artifact 属于原连接档案/)
  assert.match(out, /授权不足/)
  entries.set('meta-tab', entry)
  await access.set(uid, 'read', target)

  const revokingStore = {
    ...store,
    read: async (...args) => {
      const page = await store.read(...args)
      void access.revoke(uid)
      return page
    },
  }
  const revokeRegistry = new Map()
  registerTools({ ...ctx, tools: { register: (def) => revokeRegistry.set(def.name, def) } }, manager, editorStates, {}, tabMeta, access, revokingStore)
  out = await revokeRegistry.get('db_metadata_read').execute({ artifactId }, exec)
  assert.match(out, /db_metadata_read 失败（revoked）/, '读取期间排队的撤销必须阻断返回')

  await access.set(uid, 'read', target)
  const failedArtifacts = []
  const failingStore = {
    ...store,
    create: async (input) => {
      const descriptor = await store.create(input)
      failedArtifacts.push(descriptor.artifactId)
      return descriptor
    },
  }
  const failingRegistry = new Map()
  registerTools({ ...ctx, tools: { register: (def) => failingRegistry.set(def.name, def) } }, manager, editorStates, {}, tabMeta, { ...access, audit: () => ({ ok: false }) }, failingStore)
  out = await failingRegistry.get('db_metadata').execute({ operation: 'definition', name: 'p', kind: 'proc' }, exec)
  assert.match(out, /audit-failed/)
  assert.equal(failedArtifacts.length, 1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(store.peek(failedArtifacts[0]), null, '审计失败后必须丢弃新 artifact')

  out = await tool('db_metadata_read').execute({ artifactId, chunkLimit: 4 }, exec)
  assert.match(out, /invalid-input/)
  const auditText = await readFile(join(root, 'audit.jsonl'), 'utf8')
  assert.equal(auditText.includes('private_search_term'), false)
  assert.equal(auditText.includes('inline_definition_secret'), false)
  assert.equal(auditText.includes(join(root, 'artifacts')), false)
  console.log('test-tools-metadata: ok')
} finally {
  store.stopCleanup()
  await store.disposeAll()
  await rm(root, { recursive: true, force: true })
}
