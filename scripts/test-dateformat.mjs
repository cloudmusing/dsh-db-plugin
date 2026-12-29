// 日期列显示格式：Date 值按列类型出 SSMS/vscode-mssql 风格钟点串（替代 toISOString 的
// T/Z 机器标记）。① 类型识别与兜底 ② formatDate/clip 各类型口径 ③ 流式两条路径
// （streamCapped/streamToRun）按列位透传类型（假 Request，无需数据库）。
import assert from 'node:assert/strict'
import { clip, formatDate, dateTypeInfo } from '../src/host/grid.js'
import { streamCapped, streamToRun } from '../src/host/streamquery.js'
import { disposeAll } from '../src/host/spill.js'

const T = (y, mo, d, h = 0, mi = 0, s = 0, ms = 0) => new Date(Date.UTC(y, mo - 1, d, h, mi, s, ms))
const D = T(2026, 11, 14, 11, 32, 19, 207)

// ① 列类型识别：metadata.scale 缺失按类型兜底；非日期列/原型链属性名不误判
assert.deepEqual(dateTypeInfo({ type: { name: 'DateTime2' }, scale: 7 }), { name: 'DateTime2', scale: 7 })
assert.deepEqual(dateTypeInfo({ type: { name: 'DateTime' } }), { name: 'DateTime', scale: 3 })
assert.deepEqual(dateTypeInfo({ type: { name: 'SmallDateTime' } }), { name: 'SmallDateTime', scale: 0 })
assert.equal(dateTypeInfo({ type: { name: 'VarChar' }, scale: 7 }), null)
assert.equal(dateTypeInfo({ type: { name: 'constructor' } }), null)
assert.equal(dateTypeInfo(undefined), null)

// ② formatDate / clip：datetime 'YYYY-MM-DD HH:mm:ss.SSS'，小数位 min(scale,3)、scale≤0 无小数
assert.equal(formatDate(D, { name: 'DateTime', scale: 3 }), '2026-11-14 11:32:19.207')
assert.equal(formatDate(D, { name: 'DateTimeN' }), '2026-11-14 11:32:19.207')          // 可空变体无 scale→兜底 3 位
assert.equal(formatDate(D, { name: 'DateTime2', scale: 7 }), '2026-11-14 11:32:19.207') // 声明 7 位→Date 只有毫秒，封顶 3 位
assert.equal(formatDate(D, { name: 'DateTime2', scale: 0 }), '2026-11-14 11:32:19')
assert.equal(formatDate(D, { name: 'DateTime2', scale: 2 }), '2026-11-14 11:32:19.20')
assert.equal(formatDate(D, { name: 'DateTimeOffset', scale: 7 }), '2026-11-14 11:32:19.207') // 偏移驱动已丢，只剩钟点
assert.equal(formatDate(D, { name: 'Date' }), '2026-11-14')                              // date 纯日期
assert.equal(formatDate(D, { name: 'Time', scale: 7 }), '11:32:19.207')                  // time 纯时刻（不再带 1970-01-01 前缀）
assert.equal(formatDate(D, { name: 'Time', scale: 0 }), '11:32:19')
assert.equal(formatDate(T(2026, 11, 14, 11, 32), { name: 'SmallDateTime' }), '2026-11-14 11:32')
assert.equal(formatDate(D, null), '2026-11-14 11:32:19.207')                             // 类型未知：通用钟点串
assert.equal(formatDate(T(2026, 11, 14), { name: 'DateTime', scale: 3 }), '2026-11-14 00:00:00.000') // 午夜也带满 3 位（SSMS 口径）
const Y1 = new Date(Date.UTC(2000, 0, 1)); Y1.setUTCFullYear(1)   // 0001：两位年份规则下 Date.UTC(1,…) 会成 1901
assert.equal(formatDate(Y1, { name: 'DateTime2', scale: 7 }), '0001-01-01 00:00:00.000')              // 年份补足 4 位
assert.equal(formatDate(new Date(NaN), null), 'Invalid Date')
assert.equal(clip(D, 2000, { name: 'DateTime', scale: 3 }), '2026-11-14 11:32:19.207')
assert.equal(clip(null, 2000), null)

// ③ 流式路径：recordset 列描述 → 行值按列位格式化（假 Request）
function fakeEntry(columns, rows) {
  const handlers = {}
  return {
    cancelPending: false,
    activeRequest: null,
    request: async () => ({
      stream: false, arrayRowMode: false,
      on(ev, fn) { (handlers[ev] ??= []).push(fn) },
      cancel() {},
      async query() {
        for (const fn of handlers.recordset ?? []) fn(columns)
        for (const fn of handlers.row ?? []) for (const r of rows) fn(r)
      },
      // mssql 执行走 execSqlBatch（GO 分批后同口径）
      async batch() {
        for (const fn of handlers.recordset ?? []) fn(columns)
        for (const fn of handlers.row ?? []) for (const r of rows) fn(r)
      },
    }),
  }
}
const cols = [
  { name: 'd2', type: { name: 'DateTime2' }, scale: 7, length: 8 },
  { name: 'd2_0', type: { name: 'DateTime2' }, scale: 0 },
  { name: 'dt', type: { name: 'DateTime' }, scale: 3 },
  { name: 'd', type: { name: 'Date' } },
  { name: 't', type: { name: 'Time' }, scale: 7 },
  { name: 'sm', type: { name: 'SmallDateTime' } },
  { name: 'vc', type: { name: 'VarChar' }, length: 50 },
]
const expect = '2026-11-14 11:32:19.207|2026-11-14 11:32:19|2026-11-14 11:32:19.207|2026-11-14|11:32:19.207|2026-11-14 11:32|x'
const rows = [[D, T(2026, 11, 14, 11, 32, 19), D, T(2026, 11, 14), D, T(2026, 11, 14, 11, 32), 'x']]

const r1 = await streamCapped(fakeEntry(cols, rows), 'select 1', 5_000)
assert.equal(r1.sets[0].rows[0].join('|'), expect)
assert.equal(r1.sets[0].columns[0].type, 'DateTime2(8)')           // 列元数据显示口径不变
assert.ok(!('dateTypes' in r1.sets[0]), 'dateTypes 不应下发响应')

const r2 = await streamToRun(fakeEntry(cols, rows), 't_datefmt', 'select 1', 5_000)
assert.equal(r2.sets[0].rows[0].join('|'), expect)
disposeAll()

console.log('test-dateformat: ok')

