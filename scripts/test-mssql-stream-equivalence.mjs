// mssql 流装配接缝等价性（审核 B2 补偿）：wireTediousStream 自 streamquery.js 原事件消费段迁出，
// 本测试用假 Request 重放 tedious 事件序列，断言接缝拆分后产出的行集/rowsAffected/错误形状与
// 迁移前口径一致（对拍口径=原 streamCapped/streamToRun 行为，test-messages/test-dateformat 的
// 上游来源）。另覆盖：batch 通道（execSqlBatch）、cancelPending 裸 entry 消费。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { streamCapped, streamToRun } from '../src/host/streamquery.js'
import { wireTediousStream } from '../src/host/drivers/mssql/connection.js'
import { disposeAll } from '../src/host/spill.js'

const mkErr = (message, number, lineNumber) => Object.assign(new Error(message), { number, class: 15, state: 1, lineNumber })

/** 假 tedious Request：query()/batch() 解析后按剧本重放事件；cancel 计数。
 *  取消语义对齐 test-querycancel 假件：请求落地前已取消 → query() reject ECANCEL。 */
function fakeReq(script = []) {
  const req = new EventEmitter()
  req.stream = false
  req.arrayRowMode = false
  req.cancelCalls = 0
  req.canceled = false
  req.usedBatch = false
  const cancelErr = () => Object.assign(new Error('Canceled.'), { code: 'ECANCEL' })
  req.cancel = () => { req.cancelCalls++; req.canceled = true }
  req.query = async () => {
    replay(req, script)
    if (req.canceled) throw cancelErr()
  }
  req.batch = async () => { req.usedBatch = true; replay(req, script); if (req.canceled) throw cancelErr() }
  return req
}
function replay(req, script) {
  for (const item of script) {
    if (item.__set) req.emit('recordset', item.__set)
    else if (item.__affected != null) req.emit('rowsaffected', item.__affected)
    else if (item instanceof Error) req.emit('error', item)
    else req.emit('row', item)
  }
}
const SET = (cols) => ({ __set: cols })
const AFFECTED = (n) => ({ __affected: n })

const fakeEntry = (req, extra = {}) => ({
  cancelPending: false,
  activeRequest: null,
  request: async () => req,
  ...extra,
})

// ── ① wireTediousStream 直测：列描述/行/rowsAffected 透传，首错在批结束后抛 ──
{
  const cols = [
    { name: 'id', type: { name: 'Int' }, length: 4 },
    { name: 'vc', type: { name: 'VarChar' }, length: 50 },
    { name: 'd', type: { name: 'DateTime2' }, scale: 3 },
  ]
  const D = new Date(Date.UTC(2026, 10, 18, 9, 30, 0, 123))
  const req = fakeReq([
    SET(cols), [1, 'a', D], [2, 'b', D],
    AFFECTED(3),
  ])
  const e = fakeEntry(req)
  const got = { sets: [], affected: [], errors: [] }
  await wireTediousStream(e, 'select 1', { timeoutMs: 5_000 }, {
    onSet: (meta, names, dateTypes) => got.sets.push({ meta, names, dateTypes }),
    onRow: () => {},
    onRowsAffected: (n) => got.affected.push(n),
    onError: (err) => got.errors.push(err),
  })
  // 行走 streamCapped 更省一层断言——这里只验 onSet/onRowsAffected 形状与 tedious 标志
  assert.equal(req.stream, true, 'req.stream 置位')
  assert.equal(req.arrayRowMode, true, 'req.arrayRowMode 置位')
  assert.deepEqual(got.sets[0].names, ['id', 'vc', 'd'])
  assert.equal(got.sets[0].meta[1].type, 'VarChar(50)')
  assert.deepEqual(got.affected, [3])
  assert.equal(e.activeRequest, null, '结束清空 activeRequest')
}

// ── ② 多错收集：hooks.onError 全收，impl 抛首错（streamToRun 组装 allErrors）──
{
  const req = fakeReq([
    mkErr('first', 102, 2),
    mkErr('second', 319, 3),
  ])
  let thrown = null
  try {
    await streamToRun(fakeEntry(req), `__equiv_err_${process.pid}`, 'select 1', 5_000)
  } catch (err) { thrown = err }
  assert.equal(thrown?.message, 'first')
  assert.equal(thrown.allErrors.length, 2)
  assert.equal(thrown.allErrors[1].number, 319)
  assert.equal(thrown.allErrors[1].lineNumber, 3)
}

// ── ③ batch 通道：opts.batch 走 req.batch（STATISTICS XML 会话级 SET 依赖）──
{
  const req = fakeReq([SET([{ name: 'v', type: { name: 'Int' } }]), [7]])
  const r = await streamCapped(fakeEntry(req), 'SET STATISTICS XML ON; select 1', 5_000, { batch: true })
  assert.ok(req.usedBatch, 'batch:true 必须走 execSqlBatch')
  assert.equal(r.sets[0].rows[0][0], 7)
}

// ── ④ cancelPending 裸 entry（测试假件）原口径：请求落地即自取消 ──
{
  const req = fakeReq([])
  const e = fakeEntry(req, { cancelPending: true })
  await assert.rejects(
    streamCapped(e, 'select 1', 5_000),
    /Canceled/,
  )
  assert.equal(req.cancelCalls, 1, 'pending 意向在请求创建后消费')
  assert.equal(e.cancelPending, false)
}

// ── ⑤ maxSets 超限：后续集整集丢弃 ──
{
  const c1 = [{ name: 'a', type: { name: 'Int' } }]
  const req = fakeReq([
    SET(c1), [1],
    SET(c1), [2],
    SET(c1), [3],
  ])
  const r = await streamCapped(fakeEntry(req), 'select 1; select 2; select 3', 5_000, { maxSets: 2 })
  assert.equal(r.sets.length, 2, '第三集丢弃')
  assert.equal(r.sets[1].rows[0][0], 2)
}

// ── ⑥ streamCapped 截断口径（keepRows）：totalRows 精确 + truncated ──
{
  const c = [{ name: 'n', type: { name: 'Int' } }]
  const req = fakeReq([SET(c), [1], [2], [3], [4]])
  const r = await streamCapped(fakeEntry(req), 'select', 5_000, { keepRows: 3 })
  assert.equal(r.sets[0].rows.length, 3)
  assert.equal(r.sets[0].totalRows, 4)
  assert.ok(r.sets[0].truncated)
  assert.ok(!('dateTypes' in r.sets[0]), 'dateTypes 不应下发响应')
}

disposeAll()
console.log('test-mssql-stream-equivalence: ok')
