import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAccess } from '../src/host/access.js'
import { registerTools } from '../src/host/tools.js'
import { analyzeSql } from '../src/host/plandispatch.js'

const uid = '0123456789abcdef0123456789abcdef'
const target = 'a'.repeat(16)
const root = await mkdtemp(join(tmpdir(), 'dsh-db-tools-analyze-'))
const access = createAccess({ dir: root })
const batches = []
const pushed = []
let failSql = ''
let afterAnalysis = null
let syncTarget = 'analyze-tab'
let duringSync = null
let trinoFailure = null

const entry = {
  tabId: 'analyze-tab',
  alive: true,
  connected: true,
  profile: { engine: 'mssql', server: 'DB01', database: 'app', schema: 'dbo', profileUid: uid, targetHash: target, profileLabel: '分析档案' },
  currentDatabase: 'app',
  runExclusive: async (fn) => {
    const result = await fn()
    await afterAnalysis?.(result)
    return result
  },
  request: async () => {
    const req = new EventEmitter()
    req.cancel = () => {}
    req.batch = async (sql) => {
      batches.push(sql)
      if (sql === failSql) {
        const error = Object.assign(new Error('private_driver_detail'), {
          number: 208,
          class: 16,
          state: 1,
          lineNumber: 2,
        })
        req.emit('error', error)
        throw error
      }
    }
    return req
  },
}
const trinoEntry = {
  tabId: 'trino-analyze',
  alive: true,
  connected: true,
  profile: { engine: 'trino', server: 'TRINO', database: 'iceberg', profileUid: uid, targetHash: target, profileLabel: '分析档案' },
  currentDatabase: 'iceberg',
  runExclusive: async (fn) => fn(),
  impl: { validate: async () => {
    if (trinoFailure) throw trinoFailure
    return { mode: 'validate', compile: true, durationMs: 7 }
  } },
}
const entries = new Map([['analyze-tab', entry], ['trino-analyze', trinoEntry]])
const manager = { get: (id) => entries.get(id) ?? null, state: () => [...entries.values()], lastProfiles: new Map() }
const editorStates = new Map([['analyze-tab', { text: 'old', selection: { from: 0, to: 0 }, updatedAt: 1 }]])
const tabMeta = { tabs: [], activeTabId: 'analyze-tab', updatedAt: 1 }
let fresh = true
const bridge = {
  waitForFreshSync: async () => {
    if (!fresh) return { fresh: false, waitedMs: 2500 }
    await duringSync?.()
    const text = 'header\nSELECT\nprivate_selected_sql'
    const from = text.indexOf('SELECT')
    editorStates.set(syncTarget, { text, selection: { from, to: text.length, text: text.slice(from) }, updatedAt: Date.now() })
    tabMeta.updatedAt = Date.now()
    return { fresh: true, waitedMs: 1 }
  },
  pushResult: (tabId, result) => pushed.push({ tabId, result }),
}
const registry = new Map()
const ctx = {
  tools: { register: (def) => registry.set(def.name, def) },
  get: () => null,
  logger: { warn() {} },
}
registerTools(ctx, manager, editorStates, bridge, tabMeta, access)
const tool = registry.get('db_analyze')
const exec = { agent: { id: 'analyze-session' }, callId: 'call-1' }

try {
  let out = await tool.execute({ sql: 'SELECT 1', tab: 'analyze-tab' }, exec)
  assert.match(out, /授权不足/)
  assert.equal(batches.length, 0)

  await access.set(uid, 'read', target)
  out = await tool.execute({ sql: 'SELECT private_analyze_term', mode: 'compile', tab: 'analyze-tab' }, exec)
  assert.match(out, /分析通过（未执行）/)
  assert.match(out, /语法\+编译（NOEXEC）/)
  assert.match(out, /\[页签\] analyze-tab = 用户当前活动页签；省略 tab 同样落到活动页签/, '分析结果收尾带页签语境行')
  assert.deepEqual(batches, ['SET NOEXEC ON', 'SELECT private_analyze_term', 'SET NOEXEC OFF'])
  assert.equal(pushed.length, 0, '分析不得写面板结果快照')

  failSql = 'SELECT missing_object'
  out = await tool.execute({ sql: failSql, mode: 'compile', tab: 'analyze-tab' }, exec)
  assert.match(out, /分析未通过/)
  assert.match(out, /Msg 208, Level 16, State 1, Line 2/)
  assert.match(out, /private_driver_detail/)
  assert.match(out, /\[页签\] analyze-tab = 用户当前活动页签/, '失败结果同样带页签语境行')
  failSql = ''

  batches.length = 0
  out = await tool.execute({ tab: 'analyze-tab', fresh: true }, exec)
  assert.match(out, /编辑器选区（文档第 2 行起）/)
  assert.equal(batches[1], 'SELECT\nprivate_selected_sql')

  batches.length = 0
  fresh = false
  out = await tool.execute({ tab: 'analyze-tab', fresh: true }, exec)
  assert.match(out, /未分析可能过期的缓存/)
  assert.equal(batches.length, 0)
  fresh = true

  syncTarget = 'other-tab'
  out = await tool.execute({ tab: 'analyze-tab', fresh: true }, exec)
  assert.match(out, /未推送目标页签/)
  assert.equal(batches.length, 0)
  syncTarget = 'analyze-tab'

  duringSync = () => access.revoke(uid)
  out = await tool.execute({ tab: 'analyze-tab', fresh: true }, exec)
  assert.match(out, /需要 AI 访问授权/)
  assert.equal(batches.length, 0, 'fresh 等待期间撤销授权后不得开始分析')
  duringSync = null
  await access.set(uid, 'read', target)

  out = await tool.execute({ sql: 'SELECT 1', tab: 'trino-analyze' }, exec)
  assert.match(out, /分析通过（未执行）/)
  assert.match(out, /实际模式: 语法\+编译（validate）/)
  trinoFailure = new Error('trino validation failed')
  out = await tool.execute({ sql: 'SELECT 1', tab: 'trino-analyze' }, exec)
  assert.match(out, /分析未通过/)
  assert.match(out, /实际模式: 语法\+编译（validate）/)
  trinoFailure = null

  afterAnalysis = () => { entry.currentDatabase = 'other' }
  out = await tool.execute({ sql: 'SELECT 1', tab: 'analyze-tab' }, exec)
  assert.match(out, /binding-changed/)
  entry.currentDatabase = 'app'
  afterAnalysis = null

  afterAnalysis = () => { void access.revoke(uid) }
  out = await tool.execute({ sql: 'SELECT 1', tab: 'analyze-tab' }, exec)
  assert.match(out, /授权已失效/)
  afterAnalysis = null
  await access.set(uid, 'read', target)

  out = await tool.execute({ sql: 'SELECT 1', mode: 'parse', tab: 'analyze-tab' }, exec)
  assert.match(out, /mode 必须是/)

  let activeCancel = null
  let closed = 0
  const cancelEntry = {
    profile: { engine: 'trino' },
    runExclusive: (fn) => fn(),
    _registerActive: (fn) => { activeCancel = fn },
    _unregisterActive: (fn) => { if (activeCancel === fn) activeCancel = null },
    impl: {
      validate: () => new Promise(() => {}),
      close: async () => { closed++ },
    },
  }
  const pending = analyzeSql(cancelEntry, 'SELECT 1')
  activeCancel()
  await assert.rejects(pending, /分析已取消/)
  assert.equal(closed, 1)
  assert.equal(activeCancel, null)

  const audit = await readFile(join(root, 'audit.jsonl'), 'utf8')
  assert.equal(audit.includes('private_analyze_term'), false)
  assert.equal(audit.includes('private_selected_sql'), false)
  assert.equal(audit.includes('private_driver_detail'), false)
  assert.ok(registry.has('db_analyze'))
  console.log('test-tools-analyze: ok')
} finally {
  await rm(root, { recursive: true, force: true })
}
