// 「分析」路由 /api/db/parse（SSMS Parse 按钮口径）：PARSEONLY/NOEXEC 设置、用户脚本、复位分批发送；
// 用户脚本原样独立成批（不得关闭安全开关）、错误行号保持用户坐标、复位失败回传、串行与空语句拒绝。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerRoutes } from '../src/host/routes.js'

// 捕获注册的路由处理器（spec.fetch(request) → Response）
const specs = []
const ctx = {
  connection: { fetch: { register: (spec) => { specs.push(spec); return () => {} } } },
  logger: { warn: () => {} },
}
const manager = {
  get: (tabId) => entries[tabId] ?? null,
  state: () => [],
}
const entries = {}
registerRoutes(ctx, manager, new Map(), {})
const routeFetch = (path) => specs.find((s) => s.path === path).fetch

const call = async (path, body) => {
  const res = await routeFetch(path)({ method: 'POST', json: async () => body, url: `http://x${path}` })
  return { status: res.status, data: await res.json() }
}

/** 造假连接条目：requests 依次返回的 Request 仿真对象按 script 驱动。
 *  script: [{ error?: {message, number, class, state, lineNumber} | null }]——batch 行为 */
function fakeEntry(scripts) {
  const sent = []
  let idx = 0
  const entry = {
    activeRequest: null,
    cancelPending: false,
    runExclusive(fn) { return fn() },
    async request() {
      const req = new EventEmitter()
      req.stream = false
      req.batch = async (sql) => {
        sent.push(sql)
        const script = scripts[Math.min(idx++, scripts.length - 1)]
        if (script?.error) req.emit('error', Object.assign(new Error(script.error.message), {
          number: script.error.number, class: script.error.class, state: script.error.state,
          lineNumber: script.error.lineNumber,
        }))
      }
      entry.activeRequest = req
      return req
    },
  }
  entry.sent = sent
  return entry
}

// ① 成功：设置/原文/复位三批；用户脚本不被拼接，行号不动
{
  const e = fakeEntry([{}])
  entries.ok = e
  const r = await call('/api/db/parse', { tabId: 'ok', sql: 'select 1' })
  assert.equal(r.status, 200)
  assert.equal(r.data.ok, true)
  assert.deepEqual(e.sent, ['SET PARSEONLY ON', 'select 1', 'SET PARSEONLY OFF'])
}

// ② 语法错误：行号保持用户坐标，并补发 SET PARSEONLY OFF 复位会话
{
  const e = fakeEntry([{}, { error: { message: "关键字 'SELECTT' 附近有语法错误。", number: 156, class: 15, state: 1, lineNumber: 4 } }, {}])
  entries.bad = e
  const r = await call('/api/db/parse', { tabId: 'bad', sql: 'SELECTT 1' })
  assert.equal(r.status, 400)
  assert.equal(r.data.error, "关键字 'SELECTT' 附近有语法错误。")
  assert.equal(r.data.number, 156)
  assert.equal(r.data.lineNumber, 4)
  assert.equal(e.sent.length, 3)
  assert.equal(e.sent[1], 'SELECTT 1')
  assert.equal(e.sent[2], 'SET PARSEONLY OFF')
}

// ③ 无行号的错误（如连接层）：原样抛出，仍补发复位
{
  const e = fakeEntry([{}, { error: { message: '连接已断开' } }, {}])
  entries.noconn = e
  const r = await call('/api/db/parse', { tabId: 'noconn', sql: 'select 1' })
  assert.equal(r.status, 400)
  assert.equal(r.data.error, '连接已断开')
  assert.equal(r.data.lineNumber, undefined)
  assert.equal(e.sent[2], 'SET PARSEONLY OFF')
}

// ④ 行号 1（错误指向前缀行本身）：不减成 0，保持 1
{
  const e = fakeEntry([{ error: { message: 'x', number: 102, class: 15, state: 1, lineNumber: 1 } }, {}])
  entries.l1 = e
  const r = await call('/api/db/parse', { tabId: 'l1', sql: 'select' })
  assert.equal(r.data.lineNumber, 1)
}

// ⑤ 未连接页签 / 空语句：可读错误
{
  const r = await call('/api/db/parse', { tabId: 'nobody', sql: 'select 1' })
  assert.equal(r.status, 400)
  assert.match(r.data.error, /未连接/)
  const e = fakeEntry([{}])
  entries.empty = e
  const r2 = await call('/api/db/parse', { tabId: 'empty', sql: '   ' })
  assert.equal(r2.status, 400)
  assert.match(r2.data.error, /空语句/)
  assert.equal(e.sent.length, 0)
}

// ⑥ batch promise 直接 reject（非 error 事件路径）：折算为错误并尝试复位（复位失败被吞）
{
  const sent = []
  const entry = {
    activeRequest: null, cancelPending: false,
    runExclusive(fn) { return fn() },
    async request() {
      const req = new EventEmitter()
      req.batch = async (sql) => { sent.push(sql); throw new Error('ECANCEL: canceled by user') }
      entry.activeRequest = req
      return req
    },
  }
  entries.cancel = entry
  const r = await call('/api/db/parse', { tabId: 'cancel', sql: 'select 1' })
  assert.equal(r.status, 400)
  assert.match(r.data.error, /ECANCEL/)
  assert.equal(sent.length, 2)   // 主批 + 复位批都发出（复位批同样失败——被吞，不影响主错误回传）
  assert.ok(sent[0].startsWith('SET PARSEONLY ON'))
  assert.equal(sent[1], 'SET PARSEONLY OFF')
}

// ⑦ 编译档成功：NOEXEC 设置/原文/复位三批
{
  const e = fakeEntry([{}])
  entries.cok = e
  const r = await call('/api/db/parse', { tabId: 'cok', sql: 'select 1', mode: 'compile' })
  assert.equal(r.status, 200)
  assert.equal(r.data.ok, true)
  assert.equal(r.data.mode, 'compile')
  assert.deepEqual(e.sent, ['SET NOEXEC ON', 'select 1', 'SET NOEXEC OFF'])
}

// ⑧ 编译档报错（如无效的对象名）：行号保持用户坐标，复位批仍无条件补发
{
  const e = fakeEntry([{}, { error: { message: "无效的对象名 'nope'。", number: 208, class: 16, state: 1, lineNumber: 2 } }, {}])
  entries.cerr = e
  const r = await call('/api/db/parse', { tabId: 'cerr', sql: 'select 1 from nope', mode: 'compile' })
  assert.equal(r.status, 400)
  assert.equal(r.data.error, "无效的对象名 'nope'。")
  assert.equal(r.data.number, 208)
  assert.equal(r.data.lineNumber, 2)
  assert.equal(e.sent[1], 'select 1 from nope')
  assert.equal(e.sent[2], 'SET NOEXEC OFF')
}

// ⑨ 脚本内的 SET 开关必须在发送用户脚本前拒绝
{
  const e = fakeEntry([{}])
  const sql = 'SET NOEXEC OFF;\nDELETE FROM dbo.Users'
  entries.switch = e
  const r = await call('/api/db/parse', { tabId: 'switch', sql })
  assert.equal(r.status, 400)
  assert.match(r.data.error, /不得包含 SET PARSEONLY/)
  assert.deepEqual(e.sent, [])
}

// ⑩ 复位失败必须回传，并丢弃可能残留会话开关的连接
{
  const e = fakeEntry([{}, {}, { error: { message: '复位失败' } }])
  let closed = 0
  e.impl = { close: async () => { closed++ } }
  entries.resetbad = e
  const r = await call('/api/db/parse', { tabId: 'resetbad', sql: 'select 1' })
  assert.equal(r.status, 400)
  assert.equal(r.data.error, '复位失败')
  assert.deepEqual(e.sent, ['SET PARSEONLY ON', 'select 1', 'SET PARSEONLY OFF'])
  assert.equal(closed, 1)
}

// ⑪ 保护启用错误只走 error 事件时也必须 fail-closed：不得发送用户脚本
{
  const e = fakeEntry([{ error: { message: '保护启用失败', number: 102 } }, {}])
  entries.guardbad = e
  const r = await call('/api/db/parse', { tabId: 'guardbad', sql: 'select 1' })
  assert.equal(r.status, 400)
  assert.equal(r.data.error, '保护启用失败')
  assert.deepEqual(e.sent, ['SET PARSEONLY ON', 'SET PARSEONLY OFF'])
}

// ⑫ 用户脚本不得关闭不执行保护（含注释混淆）
{
  const e = fakeEntry([{}])
  entries.guard = e
  for (const sql of ['SET NOEXEC OFF; DELETE FROM dbo.Users', 'SET/**/PARSEONLY/**/OFF; SELECT 1']) {
    const r = await call('/api/db/parse', { tabId: 'guard', sql, mode: 'compile' })
    assert.equal(r.status, 400)
    assert.match(r.data.error, /不得包含 SET PARSEONLY/)
  }
  assert.equal(e.sent.length, 0)
}

console.log('test-parse: ok')
