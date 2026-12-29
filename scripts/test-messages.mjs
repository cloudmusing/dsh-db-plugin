import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { buildExecMessages, errorMessageOf, fmtElapsed, lineAt } from '../src/client/messages.js'
import { streamToRun } from '../src/host/streamquery.js'

assert.equal(fmtElapsed(10), '00:00:00.010')
assert.equal(fmtElapsed(3723456), '01:02:03.456')
assert.equal(fmtElapsed(0), '00:00:00.000')

assert.equal(lineAt('a\nb\nc', 0), 1)
assert.equal(lineAt('a\nb\nc', 2), 2)
assert.equal(lineAt('a\nb\nc', 4), 3)
assert.equal(lineAt('', 0), 1)

const startedAt = new Date(2026, 0, 1, 10, 56, 42).getTime()
const okRows = buildExecMessages({
  startedAt, endedAt: startedAt + 123, lineStart: 3,
  messages: ['(2 行受影响)'], elapsedMs: 123,
})
assert.equal(okRows.length, 3)
assert.equal(okRows[0].text, 'Started executing query at Line 3')
assert.match(okRows[0].time, /\d{2}:\d{2}:\d{2}/)
assert.equal(okRows[1].text, '(2 行受影响)')
assert.equal(okRows[1].time, '')
assert.equal(okRows[2].text, 'Total execution time: 00:00:00.123')
assert.match(okRows[2].time, /\d{2}:\d{2}:\d{2}/)

const sqlError = {
  message: "关键字 'SELECT' 附近有语法错误。",
  number: 156, class: 15, state: 1, lineNumber: 8,
}
assert.deepEqual(errorMessageOf(sqlError, 1), {
  time: '',
  text: "Msg 156, Level 15, State 1, Line 8\n关键字 'SELECT' 附近有语法错误。",
  isError: true,
})
assert.equal(errorMessageOf(sqlError, 10).text.split('\n')[0], 'Msg 156, Level 15, State 1, Line 17')

const errRows = buildExecMessages({
  startedAt, endedAt: startedAt + 10, lineStart: 1,
  error: { message: 'first', number: 102, class: 15, state: 1, lineNumber: 2, errors: [
    { message: 'first', number: 102, class: 15, state: 1, lineNumber: 2 },
    { message: 'second', number: 319, class: 15, state: 1, lineNumber: 3 },
  ] },
  elapsedMs: 10,
})
assert.equal(errRows.length, 4)
assert.equal(errRows[1].text, 'Msg 102, Level 15, State 1, Line 2\nfirst')
assert.equal(errRows[2].text, 'Msg 319, Level 15, State 1, Line 3\nsecond')
assert.ok(errRows[1].isError && errRows[2].isError)

const plain = buildExecMessages({
  startedAt, endedAt: startedAt + 5, lineStart: 1,
  error: new Error('连接已断开'), elapsedMs: 5,
})
assert.deepEqual(plain[1], { time: '', text: '连接已断开', isError: true })

// 宿主流式执行：多条 SQL 错误全部保留（含行号/级别/状态），随首错一起抛出
const req = new EventEmitter()
const mkErr = (message, number, lineNumber) => Object.assign(new Error(message), {
  number, class: 15, state: 1, lineNumber,
})
const replay = async () => {
  req.emit('error', mkErr('first', 102, 2))
  req.emit('error', mkErr('second', 319, 3))
}
req.query = replay
req.batch = replay   // mssql 执行走 execSqlBatch（GO 分批后同口径）
let thrown = null
try {
  await streamToRun({ request: async () => req }, `__msg_test_${process.pid}`, 'select 1', 1000)
} catch (e) {
  thrown = e
}
assert.equal(thrown?.message, 'first')
assert.equal(thrown.allErrors.length, 2)
assert.equal(thrown.allErrors[1].number, 319)
assert.equal(thrown.allErrors[1].lineNumber, 3)

console.log('test-messages: ok')

