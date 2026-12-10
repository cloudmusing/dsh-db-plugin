// MySQL 流式适配（假 mysql2 连接，免库）：EventEmitter 事件（fields/result/end/error）→
// 统一流钩子 → 共享限额层（streamCapped/streamToRun）。覆盖：多结果集/列元数据（TypeCode→显示名）、
// DML OkPacket→rowsAffected、keepRows/charsBudget 截断、pause/resume 背压、批内首错即止、
// KILL QUERY 取消通路（CONNECTION_ID 捕获 + 短连接发 KILL）、缓冲查询 rowsAsArray 覆盖。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createImpl } from '../src/host/drivers/mysql/connection.js'
import { splitStatementsMysql } from '../src/host/drivers/mysql/plan.js'
import { streamCapped, streamToRun } from '../src/host/streamquery.js'
import { disposeAll } from '../src/host/spill.js'

/** 假 mysql2 连接：connect/query(缓冲)/query(sql 流式) 三形态 + pause/resume/end/destroy。 */
function makeFakeConn({ idRows = [[42]] } = {}) {
  const conn = new EventEmitter()
  conn.pauseCalls = 0
  conn.resumeCalls = 0
  conn.paused = false
  conn.destroyed = false
  conn.connect = (cb) => setTimeout(() => cb(null), 0)
  conn.pause = () => { conn.pauseCalls++; conn.paused = true }
  conn.resume = () => { conn.resumeCalls++; conn.paused = false }
  conn.destroy = () => { conn.destroyed = true }
  conn.end = (cb) => { cb?.() }
  // 缓冲形态：query(opts, cb)——按 sql 内容分派剧本
  conn.bufferedScript = (sql) => {
    if (/CONNECTION_ID/i.test(sql)) return { rows: idRows }
    if (/@@hostname/i.test(sql)) return { rows: [{ server_name: 'myhost', login: 'u@%', current_db: 'shop' }] }
    return { rows: [] }
  }
  conn.query = (a, b) => {
    if (typeof b === 'function') {
      const { rows } = conn.bufferedScript(typeof a === 'string' ? a : a?.sql ?? '')
      setTimeout(() => b(null, rows, []), 0)
      return
    }
    // 流式形态：query(sql) → 测试驱动的 EventEmitter（勿 await——同真实驱动）
    conn.lastStream = new EventEmitter()
    return conn.lastStream
  }
  return conn
}

function makeFakeMysql(conn) {
  return { createConnection: () => conn }
}

const mkEntry = (impl) => ({
  tabId: 'tMySQL',
  profile: { engine: 'mysql', server: 'h', user: 'u', database: 'shop' },
  impl,
  cancelPending: false,
  _active: null,
  _registerActive(fn) { this._active = fn },
  _unregisterActive() { this._active = null },
  runExclusive: (fn) => fn(),
})

/** 按剧本驱动一次流式查询：seq 为 [字段数组 | 行数组 | OkPacket | 错误] 序列。
 *  impl.stream 先 ensure（建连+CONNECTION_ID 各一拍）再 query(sql)——轮询等流对象落地。
 *  带 after 回调时流不自动 'end'（取消等场景由回调自行驱动错误/收尾，模拟服务器行为）。 */
function playStream(conn, seq, { after } = {}) {
  const start = () => {
    const q = conn.lastStream
    if (!q) { setTimeout(start, 2); return }
    for (const item of seq) {
      if (item === 'end') break
      if (Array.isArray(item) && item[0] === '__fields') q.emit('fields', item[1])
      else if (item && item.__ok) q.emit('result', { affectedRows: item.affectedRows, insertId: 0 })
      else if (item instanceof Error) q.emit('error', item)
      else q.emit('result', item)
    }
    if (after) { after(); return }
    q.emit('end')
  }
  setTimeout(start, 0)
  return null
}
const F = (...fs) => ['__fields', fs]
const field = (name, type) => ({ name, type })

// ── ① 多结果集 + DML + 列元数据 ──
{
  const conn = makeFakeConn()
  const impl = createImpl({ engine: 'mysql', server: 'h', user: 'u' }, {}, { loadMysql: () => makeFakeMysql(conn) })
  const entry = mkEntry(impl)
  const p = streamCapped(entry, 'SELECT 3; INSERT t; SELECT 1', 5_000)
  playStream(conn, [
    F(field('id', 0x03), field('name', 0xfd)),
    [1, 'a'], [2, 'b'],
    { __ok: true, affectedRows: 7 },
    F(field('x', 0x0c)),
    ['2026-11-18 10:00:00'],
  ])
  const r = await p
  assert.equal(r.sets.length, 2)
  assert.equal(r.sets[0].columns.map((c) => c.type).join('|'), 'int|varchar', 'TypeCode → 显示名')
  assert.deepEqual(r.sets[0].rows, [[1, 'a'], [2, 'b']])
  assert.ok(!('dateTypes' in r.sets[0]), 'dateTypes 不下发响应（dateStrings 口径：内部全 null）')
  assert.deepEqual(r.rowsAffected, [7], 'OkPacket.affectedRows → rowsAffected')
  assert.equal(r.sets[0].totalRows, 2)
  assert.ok(!r.sets[0].truncated)
  // dateStrings：日期已是字符串，clip 直通
  assert.equal(r.sets[1].rows[0][0], '2026-11-18 10:00:00')
  assert.ok(conn.pauseCalls >= 2 && conn.resumeCalls >= 2, '数据行 pause/resume 背压')
}

// ── ② keepRows 限额：totalRows 精确、rows 截断、truncated ──
{
  const conn = makeFakeConn()
  const impl = createImpl({ engine: 'mysql', server: 'h', user: 'u' }, {}, { loadMysql: () => makeFakeMysql(conn) })
  const entry = mkEntry(impl)
  const p = streamCapped(entry, 'SELECT big', 5_000, { keepRows: 2 })
  playStream(conn, [F(field('n', 0x03)), [1], [2], [3], [4], [5]])
  const r = await p
  assert.equal(r.sets[0].rows.length, 2)
  assert.equal(r.sets[0].totalRows, 5)
  assert.ok(r.sets[0].truncated)
}

// ── ③ 批内首错即止：首错抛出（其后无事件——服务器语义），错误归一挂 code ──
{
  const conn = makeFakeConn()
  const impl = createImpl({ engine: 'mysql', server: 'h', user: 'u' }, {}, { loadMysql: () => makeFakeMysql(conn) })
  const entry = mkEntry(impl)
  const p = streamCapped(entry, 'SELECT bad', 5_000)
  playStream(conn, [
    F(field('n', 0x03)), [1],
    Object.assign(new Error("You have an error in your SQL syntax near 'bad' at line 3"), { code: 'ER_PARSE_ERROR', errno: 1064 }),
  ])
  await assert.rejects(p, (e) => {
    assert.equal(e.code, 'ER_PARSE_ERROR')
    assert.equal(e.errno, 1064)
    assert.equal(e.lineNumber, 3, '1064 文本 "at line N" 回填行号')
    return true
  })
}

// ── ④ KILL QUERY 取消：_registerActive 捕获 → KILL 经缓冲通路发到（假）连接 ──
{
  const conn = makeFakeConn({ idRows: [[777]] })
  const killConn = makeFakeConn()
  killConn.query = (a, b) => {
    if (typeof b === 'function') {
      killConn.lastKill = typeof a === 'string' ? a : a?.sql
      setTimeout(() => b(null, [], []), 0)
      return
    }
    return new EventEmitter()
  }
  const conns = [conn, killConn]
  const fakeMysql = { createConnection: () => conns.shift() }   // 页签连接先建，KILL 用第二条
  const impl = createImpl({ engine: 'mysql', server: 'h', user: 'u' }, {}, { loadMysql: () => fakeMysql })
  const entry = mkEntry(impl)
  const p = streamCapped(entry, 'SELECT sleep(100)', 5_000)
  playStream(conn, [F(field('n', 0x03))], {
    after: () => {
      // 首批数据到达后触发「停止」：KILL QUERY 777 → 行流被杀（ER_QUERY_INTERRUPTED）
      entry._active()
      setTimeout(() => {
        conn.lastStream.emit('error', Object.assign(new Error('Query execution was interrupted'), { code: 'ER_QUERY_INTERRUPTED', errno: 1317 }))
        conn.lastStream.emit('end')
      }, 5)
    },
  })
  await assert.rejects(p, (e) => {
    assert.equal(killConn.lastKill, 'KILL QUERY 777', 'KILL QUERY <CONNECTION_ID> 经短连接发出')
    assert.equal(e.code, 'ER_QUERY_INTERRUPTED')
    return true
  })
}

// ── ⑤ streamToRun 落盘口径：sets/runId 可分页、rowsAffected 透传 ──
{
  const conn = makeFakeConn()
  const impl = createImpl({ engine: 'mysql', server: 'h', user: 'u' }, {}, { loadMysql: () => makeFakeMysql(conn) })
  const entry = mkEntry(impl)
  const p = streamToRun(entry, 't_mysql_run', 'SELECT 1; UPDATE t', 5_000)
  playStream(conn, [
    F(field('a', 0x03), field('b', 0xfd)),
    [1, 'x'], [2, 'y'],
    { __ok: true, affectedRows: 3 },
  ])
  const r = await p
  assert.ok(r.runId)
  assert.equal(r.sets[0].columns.length, 2)
  assert.equal(r.sets[0].totalRows, 2)
  assert.deepEqual(r.rowsAffected, [3])
  disposeAll()
}

// ── ⑥ queryRows 缓冲口径（目录用）：rowsAsArray=false 对象行 + ? 参数占位 ──
{
  const conn = makeFakeConn()
  conn.bufferedScript = (sql) => {
    if (/information_schema\.columns/i.test(sql)) return { rows: [{ name: 'id', type_name: 'int', type: 'int', is_primary_key: 1 }] }
    if (/CONNECTION_ID/i.test(sql)) return { rows: [[5]] }
    return { rows: [] }
  }
  const impl = createImpl({ engine: 'mysql', server: 'h', user: 'u' }, {}, { loadMysql: () => makeFakeMysql(conn) })
  await impl.ensure()
  const rows = await impl.queryRows('SELECT * FROM information_schema.columns WHERE table_schema = ?', ['shop'])
  assert.equal(rows[0].name, 'id')
  assert.equal(rows[0].is_primary_key, 1)
}

// ── ⑦ infoRow：连接信息查询 ──
{
  const conn = makeFakeConn()
  const impl = createImpl({ engine: 'mysql', server: 'h', user: 'u' }, {}, { loadMysql: () => makeFakeMysql(conn) })
  const info = await impl.infoRow()
  assert.equal(info.serverName, 'myhost')
  assert.equal(info.login, 'u@%')
  assert.equal(info.currentDb, 'shop')
}

// ── ⑧ validate：逐句 EXPLAIN，禁止只包首句让后续 DDL 获得执行机会 ──
{
  const conn = makeFakeConn()
  const explains = []
  conn.bufferedScript = (sql) => {
    if (/^EXPLAIN /i.test(sql)) explains.push(sql)
    return { rows: [] }
  }
  const impl = createImpl({ engine: 'mysql', server: 'h', user: 'u' }, {}, { loadMysql: () => makeFakeMysql(conn) })
  const r = await impl.validate("SELECT ';' AS x; DELETE FROM t")
  assert.equal(r.mode, 'explain')
  assert.deepEqual(explains, ["EXPLAIN SELECT ';' AS x", 'EXPLAIN DELETE FROM t'])
  await assert.rejects(impl.validate('SELECT 1; DROP TABLE t'), /仅支持/)
  assert.equal(explains.length, 2, '白名单预检失败时不得发出部分 EXPLAIN')
  await assert.rejects(impl.validate('SELECT 1; /*! DELETE FROM t */'), /可执行注释/)

  assert.deepEqual(splitStatementsMysql('SELECT 1--1; DELETE FROM t'), ['SELECT 1--1', 'DELETE FROM t'])
  assert.deepEqual(splitStatementsMysql('SELECT 1-- comment; DELETE FROM t'), ['SELECT 1-- comment; DELETE FROM t'])
  assert.deepEqual(splitStatementsMysql('SELECT 1-- comment\r; DELETE FROM t'), ['SELECT 1-- comment', 'DELETE FROM t'])
  assert.deepEqual(splitStatementsMysql("SELECT 'a\\'; DELETE FROM t; -- '", { backslashStrings: false }).filter((s) => /[A-Za-z]/.test(s)), [
    "SELECT 'a\\'",
    "DELETE FROM t",
  ])
}

console.log('test-stream-mysql: ok')
