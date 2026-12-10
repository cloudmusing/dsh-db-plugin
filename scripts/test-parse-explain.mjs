// 分析路由的 mysql 口径（P1）：impl.validate = EXPLAIN 编译校验。假连接（复用 test-stream-mysql
// 的 fake mysql2 形态）：①DML 放行且 EXPLAIN 前缀同行拼接（1064 行号与原文对齐）②首词白名单外
// 给明确提示且不发查询 ③语法错透传 code/errno/行号（"at line N" 回填）④EXPLAIN 不执行语句本体
// （只观察到 EXPLAIN 查询、无其它语句）。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createImpl } from '../src/host/drivers/mysql/connection.js'

function fakeConn(script) {
  // script: { sql: RegExp → {err} | {rows} }，缓冲形态全部命中；流式形态不使用
  const conn = new EventEmitter()
  conn.connect = (cb) => setTimeout(() => cb(null), 0)
  conn.pause = () => {}; conn.resume = () => {}
  conn.destroy = () => {}; conn.end = (cb) => cb?.()
  conn.seen = []
  conn.query = (a, b) => {
    const sql = typeof a === 'string' ? a : a?.sql ?? ''
    if (typeof b === 'function') {
      conn.seen.push(sql)
      if (/^SELECT @@SESSION\.sql_mode/i.test(sql)) {
        return setTimeout(() => b(null, [{ sql_mode: '' }], []), 0)
      }
      for (const [re, out] of Object.entries(script)) {
        if (new RegExp(re.slice(1, -1)).test(sql)) {
          return setTimeout(() => (out.err ? b(out.err) : b(null, out.rows ?? [], [])), 0)
        }
      }
      return setTimeout(() => b(new Error('unexpected: ' + sql)), 0)
    }
    return new EventEmitter()
  }
  return conn
}

const impl = (conn) => createImpl({ engine: 'mysql', server: 'h', user: 'u' }, {}, { loadMysql: () => ({ createConnection: () => conn }) })

// ── ① SELECT 放行：EXPLAIN 前缀同行 ──
{
  const conn = fakeConn({
    '^SELECT CONNECTION_ID': { rows: [[9]] },
    '^EXPLAIN ': { rows: [{ id: 1, select_type: 'SIMPLE' }] },
  })
  const r = await impl(conn).validate('SELECT * FROM orders WHERE x = 1')
  assert.equal(r.mode, 'explain')
  assert.ok(r.durationMs >= 0)
  const explain = conn.seen.find((s) => s.startsWith('EXPLAIN'))
  assert.ok(explain.startsWith('EXPLAIN SELECT'), 'EXPLAIN 与语句同行拼接')
}

// ── ② 首词白名单外：明确提示、不发查询 ──
{
  const conn = fakeConn({
    '^SELECT CONNECTION_ID': { rows: [[9]] },
  })
  await assert.rejects(impl(conn).validate('CREATE TABLE t (id int)'), /仅支持 SELECT\/WITH\/INSERT\/UPDATE\/DELETE\/REPLACE\/TABLE/)
  assert.ok(!conn.seen.some((s) => s.startsWith('EXPLAIN')), '白名单外不发 EXPLAIN')
}

// ── ③ 语法错：code/errno 透传 + "at line N" 回填 ──
{
  const conn = fakeConn({
    '^SELECT CONNECTION_ID': { rows: [[9]] },
    '^EXPLAIN ': { err: Object.assign(new Error("You have an error in your SQL syntax near 'FORM t' at line 2"), { code: 'ER_PARSE_ERROR', errno: 1064 }) },
  })
  await assert.rejects(impl(conn).validate('SELECT 1\nFROM t\nCROSS FORM t'), (e) => {
    assert.equal(e.code, 'ER_PARSE_ERROR')
    assert.equal(e.errno, 1064)
    assert.equal(e.lineNumber, 2)
    return true
  })
}

// ── ④ WITH/INSERT 等白名单成员放行；多行 WITH 行号语义（前缀同行=不漂移）──
{
  const conn = fakeConn({
    '^SELECT CONNECTION_ID': { rows: [[9]] },
    '^EXPLAIN ': { rows: [] },
  })
  await impl(conn).validate('WITH c AS (\n  SELECT 1\n)\nSELECT * FROM c')
  await impl(conn).validate('INSERT INTO t VALUES (1)')
  assert.equal(conn.seen.filter((s) => s.startsWith('EXPLAIN')).length, 2)
}

console.log('test-parse-explain: ok')
