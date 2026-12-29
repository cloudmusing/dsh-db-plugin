// 「停止执行」：取消路由 + 流式执行的 activeRequest 跟踪/pending 消费（假 Request，无需数据库）。
import assert from 'node:assert/strict'
import { registerRoutes } from '../src/host/routes.js'
import { streamToRun } from '../src/host/streamquery.js'

const registered = []
const ctx = {
  logger: { warn() {} },
  connection: { fetch: { register(spec) { registered.push(spec) } } },
}
const entries = new Map()
const manager = {
  get: (tabId) => entries.get(tabId) ?? null,
  state: () => [],
}
registerRoutes(ctx, manager, new Map(), { tabs: [], activeTabId: null, updatedAt: 0 })

const spec = registered.find((s) => s.path === '/api/db/query/cancel')
assert.ok(spec, 'cancel route registered')
const call = async (tabId) => {
  const res = await spec.fetch(new Request('http://x/api/db/query/cancel', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tabId }),
  }))
  return res.json()
}

// 1) 无连接：no-op
assert.deepEqual(await call('nope'), { ok: true, cancelled: false })

// 2) 有连接、无活动请求（建连窗口）：记 pending，请求落地后自取消
const entry = { cancelPending: false, activeRequest: null }
entries.set('t1', entry)
assert.deepEqual(await call('t1'), { ok: true, cancelled: false })
assert.equal(entry.cancelPending, true)

// 3) 有活动请求：调用 cancel()
let cancelCalls = 0
entry.activeRequest = { cancel() { cancelCalls++ } }
assert.deepEqual(await call('t1'), { ok: true, cancelled: true })
assert.equal(cancelCalls, 1)

// 4) cancel() 抛错（请求刚好结束）：不炸路由，返回 cancelled:false
entry.activeRequest = { cancel() { throw new Error('已结束') } }
assert.deepEqual(await call('t1'), { ok: true, cancelled: false })

// ── 流式执行：activeRequest 跟踪 / pending 消费 ──
function fakeEntry({ pending = false } = {}) {
  const cancelErr = () => Object.assign(new Error('Canceled.'), { code: 'ECANCEL' })
  let canceled = false
  let rejectQuery = null
  const e = {
    cancelPending: pending,
    activeRequest: null,
    cancelCalls: 0,
    request: async () => ({
      stream: false, arrayRowMode: false, on() {},
      cancel() {
        canceled = true
        e.cancelCalls++
        rejectQuery?.(cancelErr())
      },
      query() {
        if (canceled) return Promise.reject(cancelErr())
        return new Promise((_, reject) => { rejectQuery = reject })
      },
      // mssql 执行走 execSqlBatch（GO 分批后同口径）
      batch() {
        if (canceled) return Promise.reject(cancelErr())
        return new Promise((_, reject) => { rejectQuery = reject })
      },
    }),
  }
  return e
}

// 5) 执行中：activeRequest 可取消，取消后清空
{
  const e = fakeEntry()
  const run = streamToRun(e, 't_cancel_test_1', 'select 1', 5_000)
  for (let i = 0; i < 500 && !e.activeRequest; i++) await new Promise((r) => setTimeout(r, 2))
  assert.ok(e.activeRequest, 'activeRequest set while running')
  e.activeRequest.cancel()
  await assert.rejects(run, /Canceled/)
  assert.equal(e.activeRequest, null)
}

// 6) 停止早于请求落地：pending 意向在请求创建后自动取消
{
  const e = fakeEntry({ pending: true })
  await assert.rejects(streamToRun(e, 't_cancel_test_2', 'select 1', 5_000), /Canceled/)
  assert.equal(e.cancelCalls, 1)
  assert.equal(e.cancelPending, false)
  assert.equal(e.activeRequest, null)
}

// 7) 正常结束：activeRequest 不残留
{
  const e = fakeEntry()
  e.request = async () => ({
    stream: false, arrayRowMode: false, on() {},
    cancel() {},
    query: async () => {},
    batch: async () => {},
  })
  const r = await streamToRun(e, 't_cancel_test_3', 'select 1', 5_000)
  assert.deepEqual(r.sets, [])
  assert.equal(e.activeRequest, null)
}

console.log('test-querycancel: ok')

