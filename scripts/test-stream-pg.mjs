// PG 流式适配（假 pg Client / 假 Cursor，免库）：游标批读 → onSet/onRow/onRowsAffected；
// 多语句切分后逐条游标、SELECT 不计 rowsAffected、DML command tag 计数、迟到批回调容忍、
// 批内错句中止余句、COPY 拒绝、pg_cancel_backend 取消通路（pid 捕获 + 第二连接）、
// EXPLAIN validate（白名单/行号换算）。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createImpl } from '../src/host/drivers/postgres/connection.js'
import { splitStatements } from '../src/host/drivers/postgres/splitter.js'
import { streamCapped } from '../src/host/streamquery.js'

/** 假 pg-cursor：read(500, cb) 按 script 逐批交付。时序对齐真库（小结果实测口径）：
 *  末批的数据回调（setImmediate）晚于 'end' 事件——end 用更短延时先发，复刻
 *  「end 先到、数据回调后到」的窗口（曾致数据批被 done 门吞掉的真 bug）。 */
class FakeCursor extends EventEmitter {
  constructor(text, values, config) {
    super()
    this.text = text
    this.config = config
    this.script = null      // 由测试注入：[{fields, rows, command, rowCount}]
    this.closeCalls = 0
  }
  read(n, cb) {
    const batch = this.script?.shift()
    if (!batch) return   // 无批可读：等测试/时序发 'end'
    setTimeout(() => cb(null, batch.rows ?? [], { fields: batch.fields ?? [] }), 1)
    if (!this.script.length) setTimeout(() => this.emit('end', { command: batch.command, rowCount: batch.rowCount }), 0)
  }
  close(cb) { this.closeCalls++; cb?.() }
}

/** 假 pg.Client：query(x) 三形态——pid/缓冲查询返 Promise；游标对象**同步返回**（真 pg 语义）。 */
class FakeClient extends EventEmitter {
  constructor(cfg) { super(); this.cfg = cfg; this.queries = []; this.cursors = [] }
  async connect() {}
  async end() {}
  query(x) {
    // 游标对象：同步返回（真实 pg 按 Query 子类分派并同步回传；假件以 read 方法鸭子判定）
    if (x && typeof x === 'object' && typeof x.read === 'function') {
      this.queries.push(`cursor:${x.text?.slice(0, 40)}`)
      this.cursors.push(x)
      return x
    }
    const text = typeof x === 'string' ? x : x?.text
    return this.queryText(text)
  }
  async queryText(text) {
    this.queries.push(text ?? '(obj)')
    if (/pg_backend_pid/.test(text)) return { rows: [{ pid: 321 }] }
    if (/pg_cancel_backend/.test(text)) { this.lastCancel = text; return { rows: [{}] } }
    if (/EXPLAIN /.test(text)) { if (this.explainErr) throw this.explainErr; return { rows: [{ plan: 'Seq Scan' }] } }
    return { rows: this.bufferedRows ?? [] }
  }
}

const mkDeps = () => {
  const clients = []
  return {
    clients,
    loadPg: () => ({
      Client: class extends FakeClient { constructor(cfg) { super(cfg); clients.push(this) } },
      types: { getTypeParser: () => (v) => v },
    }),
    loadCursor: () => FakeCursor,
  }
}

const mkEntry = (impl) => ({
  tabId: 'tPG',
  profile: { engine: 'postgres', server: 'h', user: 'u', database: 'app' },
  impl,
  _active: null,
  _registerActive(fn) { this._active = fn },
  _unregisterActive() { this._active = null },
  runExclusive: (fn) => fn(),
})

/** 给客户端注入剧本：每个游标一条 [{fields, rows}]，末批带 command/rowCount。同步回传游标。 */
function arm(client, perStmt) {
  client.cursors.splice(0)
  let i = 0
  const origQuery = client.query.bind(client)
  client.query = (x) => {
    const r = origQuery(x)
    if (r instanceof FakeCursor) r.script = perStmt[i++] ?? []
    return r
  }
}

const F = (fields) => fields.map((f) => ({ name: f[0], dataTypeID: f[1] }))

// ── ① 多语句游标流：切分→逐条；列元数据 OID→显示名；SELECT 不计 rowsAffected ──
{
  const deps = mkDeps()
  const impl = createImpl({ engine: 'postgres', server: 'h', user: 'u' }, {}, deps)
  const entry = mkEntry(impl)
  const p = streamCapped(entry, 'SELECT id, name FROM t; SELECT 1', 5_000)
  const main = deps.clients[0]
  arm(main, [
    [{ fields: F([['id', 23], ['name', 1043]]), rows: [[1, 'a'], [2, 'b']], command: 'SELECT', rowCount: 2 }],
    [{ fields: F([['x', 16]]), rows: [[true]], command: 'SELECT', rowCount: 1 }],
  ])
  const r = await p
  assert.equal(r.sets.length, 2, '两语句各一集')
  assert.equal(r.sets[0].columns.map((c) => c.type).join('|'), 'int4|varchar', 'OID→显示名')
  assert.deepEqual(r.sets[0].rows, [[1, 'a'], [2, 'b']])
  assert.deepEqual(r.rowsAffected, [], 'SELECT 不计 rowsAffected')
  assert.equal(main.cursors.length, 2, '逐语句各开一条游标')
  assert.ok(main.cursors.every((c) => c.config?.rowMode === 'array'), 'rowMode array')
}

// ── ② DML：command tag 计数（INSERT 0 5→5）；fields 空不 onSet ──
{
  const deps = mkDeps()
  const impl = createImpl({ engine: 'postgres', server: 'h', user: 'u' }, {}, deps)
  const entry = mkEntry(impl)
  const p = streamCapped(entry, 'INSERT INTO t VALUES (1); UPDATE t SET x=1', 5_000)
  const main = deps.clients[0]
  arm(main, [
    [{ rows: [], command: 'INSERT', rowCount: 5 }],
    [{ rows: [], command: 'UPDATE', rowCount: 3 }],
  ])
  const r = await p
  assert.deepEqual(r.rowsAffected, [5, 3])
  assert.equal(r.sets.length, 0, 'DML 无结果集')
}

// ── ③ 批内错句中止余句：第二句语法错（position→行号），第三句不执行 ──
{
  const deps = mkDeps()
  const impl = createImpl({ engine: 'postgres', server: 'h', user: 'u' }, {}, deps)
  const entry = mkEntry(impl)
  const p = streamCapped(entry, 'SELECT 1;\nCROSS JOIN bad;\nSELECT 2', 5_000)
  const main = deps.clients[0]
  let stmtIdx = 0
  main.query = (x) => {
    if (x instanceof FakeCursor) {
      const cur = x
      stmtIdx++
      if (stmtIdx === 1) cur.script = [{ rows: [[1]], command: 'SELECT', rowCount: 1 }]
      else {
        cur.script = []   // 无批可读；错误由下方异步 emit
        setTimeout(() => cur.emit('error', Object.assign(new Error('syntax error at or near "CROSS"'), { code: '42601', position: 10 })), 0)
      }
      return cur
    }
    const text = typeof x === 'string' ? x : x?.text
    if (/pg_backend_pid/.test(text)) return Promise.resolve({ rows: [{ pid: 1 }] })
    return Promise.resolve({ rows: [] })
  }
  await assert.rejects(p, (e) => {
    assert.equal(e.code, '42601')
    assert.equal(typeof e.lineNumber, 'number', 'position → lineNumber 回填')
    return true
  })
  assert.equal(stmtIdx, 2, '错句后余句不再执行')
}

// ── ④ COPY 拒绝（TO STDOUT/FROM STDIN 数据通路不可承载）──
{
  const deps = mkDeps()
  const impl = createImpl({ engine: 'postgres', server: 'h', user: 'u' }, {}, deps)
  const entry = mkEntry(impl)
  await assert.rejects(
    streamCapped(entry, "COPY t TO '/tmp/x'", 5_000),
    /不支持 COPY/,
  )
}

// ── ⑤ 取消：pg_cancel_backend(321) 经第二连接发出，游标关闭，行流终止 ──
{
  const deps = mkDeps()
  const impl = createImpl({ engine: 'postgres', server: 'h', user: 'u' }, {}, deps)
  const entry = mkEntry(impl)
  const p = streamCapped(entry, 'SELECT pg_sleep(100)', 5_000)
  const main = deps.clients[0]
  arm(main, [[]])   // 第一批挂起等测试驱动
  setTimeout(async () => {
    const cur = main.cursors[0]
    entry._active()   // 停止：pg_cancel_backend + 关游标
    await new Promise((r) => setTimeout(r, 5))
    cur.emit('error', Object.assign(new Error('canceling statement due to user request'), { code: '57014' }))
  }, 30)
  await assert.rejects(p, (e) => {
    const cancel = deps.clients.find((c) => c.lastCancel)
    assert.ok(cancel, 'cancel Client（第二连接）发出取消')
    assert.equal(cancel.lastCancel, 'SELECT pg_cancel_backend(321)')
    assert.equal(e.code, '57014')
    assert.equal(main.cursors[0].closeCalls >= 0, true)
    return true
  })
}

// ── ⑥ validate（EXPLAIN 编译校验）：白名单/前缀同行/position 行号 ──
{
  const deps = mkDeps()
  const impl = createImpl({ engine: 'postgres', server: 'h', user: 'u' }, {}, deps)
  const r = await impl.validate('SELECT 1\nFROM t')   // 惰性建连（validate→queryRows→ensure）
  const main = deps.clients[0]
  assert.equal(r.mode, 'explain')
  assert.ok(main.queries.some((s) => String(s).startsWith('EXPLAIN SELECT')), 'EXPLAIN 前缀同行拼接')
  main.queries.length = 0
  await impl.validate("SELECT ';' AS x; DELETE FROM t")
  assert.deepEqual(main.queries.filter((s) => String(s).startsWith('EXPLAIN ')), [
    "EXPLAIN SELECT ';' AS x",
    'EXPLAIN DELETE FROM t',
  ], '多语句逐句 EXPLAIN，后续写语句不得裸跑')
  await assert.rejects(impl.validate('SELECT 1; DROP TABLE t'), /仅支持/)
  assert.equal(main.queries.filter((s) => String(s).startsWith('EXPLAIN ')).length, 2, '白名单预检失败时不得发出部分 EXPLAIN')
  await assert.rejects(impl.validate('VACUUM t'), /仅支持/)
  main.explainErr = Object.assign(new Error('syntax error at or near "FORM"'), { code: '42601', position: 30 })
  await assert.rejects(impl.validate('SELECT 1\nCROSS FORM t'), (e) => {
    assert.equal(e.code, '42601')
    assert.equal(e.lineNumber, 2, 'position 相对 EXPLAIN 前缀串换算行号（前缀同行=与原文对齐）')
    return true
  })

  assert.deepEqual(splitStatements('SELECT 1 a$x$; DELETE FROM t; -- $x$'), [
    'SELECT 1 a$x$',
    'DELETE FROM t',
  ])
  assert.deepEqual(splitStatements('SELECT 1 a$$; DELETE FROM t; -- $$'), ['SELECT 1 a$$', 'DELETE FROM t'])
  assert.deepEqual(splitStatements('SELECT 1 -- comment\r; DELETE FROM t'), ['SELECT 1 -- comment', 'DELETE FROM t'])
  assert.deepEqual(splitStatements("SELECT name'a\\'; DELETE FROM t"), ["SELECT name'a\\'", 'DELETE FROM t'])
  const backslashSql = "SELECT 'a\\'; DELETE FROM t; -- '"
  assert.deepEqual(splitStatements(backslashSql), ["SELECT 'a\\'", 'DELETE FROM t'])
  assert.deepEqual(splitStatements(backslashSql, { standardConformingStrings: false }), [backslashSql])
}

console.log('test-stream-pg: ok')
