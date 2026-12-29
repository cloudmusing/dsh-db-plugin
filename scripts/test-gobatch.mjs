// GO 分批执行回归（2026-12-03）：工作台执行器此前把整篇文本当**一个**批发给 SQL Server，
// 而 GO 只是客户端工具的批分隔符——含 GO 的脚本必然报 Msg 102（与 vscode-mssql 行为不一致）。
// 本测试锁定：分批器词法（串/注释/括号名/GO n）、宿主逐批 execSqlBatch、首错即停、
// 错误行号回填原文、分析路径同口径、只读闸按批判定。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { splitGoBatches, hasGoBatches } from '../src/shared/gobatch.js'
import { streamToRun } from '../src/host/streamquery.js'
import { analyzeSql } from '../src/host/plandispatch.js'
import { checkReadOnly } from '../src/host/gate.js'
import { disposeAll } from '../src/host/spill.js'

// ── ① 分批器词法 ──
{
  const noGo = splitGoBatches('SELECT 1 AS a\nSELECT 2 AS b')
  assert.deepEqual(noGo.map((b) => b.line), [1], '无 GO：单批、起始行 1')
  assert.equal(noGo[0].text, 'SELECT 1 AS a\nSELECT 2 AS b')

  const three = splitGoBatches('SET ANSI_NULLS ON\nGO\nSET QUOTED_IDENTIFIER OFF\nGO\nALTER PROC dbo.p AS\n  SELECT 1\nGO\n')
  assert.deepEqual(three.map((b) => b.line), [1, 3, 5], '三批起始行 = 1/3/5（GO 行不计入批文本）')
  assert.equal(three[0].text.trim(), 'SET ANSI_NULLS ON')
  assert.equal(three[1].text.trim(), 'SET QUOTED_IDENTIFIER OFF')
  assert.match(three[2].text, /ALTER PROC dbo\.p AS/)

  // GO 藏在各种词法结构里都不是批界
  assert.equal(splitGoBatches("SELECT 'GO' AS x\nGO\nSELECT 2").length, 2, '串里的 GO 不切')
  assert.equal(splitGoBatches("SELECT 'a\nGO\nb' AS x").length, 1, '跨行串里的独立 GO 行不切')
  assert.equal(splitGoBatches('SELECT "GO" AS x\nGO\nSELECT 2').length, 2, '双引号串里的 GO 不切')
  assert.equal(splitGoBatches('SELECT * FROM dbo.[GO]\nGO\nSELECT 2').length, 2, '括号名 [GO] 不切')
  assert.equal(splitGoBatches('-- GO\nSELECT 1').length, 1, '行注释里的 GO 不切')
  assert.equal(splitGoBatches('/* a\nGO\nb */\nSELECT 1').length, 1, '块注释里的 GO 不切')
  assert.equal(splitGoBatches('/* a /* nested GO */ b */\nSELECT 1').length, 1, '嵌套块注释里的 GO 不切')
  assert.equal(splitGoBatches('SELECT 1 -- GO').length, 1, '行尾注释里的 GO 不切')
  assert.equal(splitGoBatches('SELECT 1 GO').length, 1, 'GO 不独占一行不切')
  assert.equal(splitGoBatches('SELECT 1 AS GO_VALUE').length, 1, 'GO_ 不是 GO')

  // 大小写 / 行尾注释 / 空白
  assert.deepEqual(splitGoBatches('SELECT 1\ngo\nSELECT 2').map((b) => b.line), [1, 3], '小写 go 同样切')
  assert.deepEqual(splitGoBatches('SELECT 1\n  GO   -- 批界\nSELECT 2').map((b) => b.line), [1, 3], 'GO + 行尾注释')
  assert.deepEqual(splitGoBatches('SELECT 1\nGO /* c */\nSELECT 2').map((b) => b.line), [1, 3], 'GO + 行内块注释')
  assert.deepEqual(splitGoBatches('SELECT 1\nGO /* c */ 2\nSELECT 2').map((b) => b.line), [1, 1, 3], 'GO n 中间可有注释（重复前一批）')

  // GO n：前一批重复 n 次
  const rep = splitGoBatches('INSERT INTO #t VALUES (1)\nGO 3\nSELECT 1')
  assert.equal(rep.length, 4, 'GO 3 → 前一批 3 份 + 尾批')
  assert.ok(rep.slice(0, 3).every((b) => b.text === rep[0].text), '重复的是同一批文本')
  assert.equal(rep[3].text.trim(), 'SELECT 1')
  assert.ok(splitGoBatches(`SELECT 1\nGO 999999\nSELECT 2`).length <= 1001, 'GO n 有上限（防误写天文数字）')

  // 纯注释批/空白批丢弃
  assert.equal(splitGoBatches('-- head\nGO\nSELECT 1').length, 1, '纯注释批丢弃（只留 SELECT 批）')
  assert.equal(splitGoBatches('GO\nGO\n').length, 0, '全空批 → 无执行单元')
  assert.equal(splitGoBatches('   \n\t\n').length, 0, '空白 → 无执行单元')

  assert.equal(hasGoBatches('SELECT 1\nGO\nSELECT 2'), true)
  assert.equal(hasGoBatches("SELECT 'GO'"), false)
}

// ── ② 宿主逐批执行：execSqlBatch、同一 run、结果合并 ──
// 真实驱动每次执行都新建 Request（事件监听不跨批复用），假件同样按次新建——否则监听器叠加会重复计数。
function mkRecorder() {
  return { calls: [], usedBatch: 0 }
}
function mkReq(plans, rec) {
  const req = new EventEmitter()
  req.stream = false
  req.arrayRowMode = false
  const emit = (p) => {
    for (const item of p ?? []) {
      if (item?.__set) req.emit('recordset', item.__set)
      else if (item instanceof Error) req.emit('error', item)
      else req.emit('row', item)
    }
  }
  req.batch = async (sql) => { rec.usedBatch++; rec.calls.push(sql); emit(plans(sql)) }
  req.query = async (sql) => { rec.calls.push(sql); emit(plans(sql)) }
  req.cancel = () => {}
  return req
}
const col = [{ name: 'v', type: { name: 'Int' } }]
const mssqlEntry = (plans, rec) => ({
  cancelPending: false,
  activeRequest: null,
  profile: { engine: 'mssql', profileUid: null, targetHash: null },
  request: async () => mkReq(plans, rec),
})

{
  const rec = mkRecorder()
  const out = await streamToRun(mssqlEntry((sql) => {
    if (/^SET ANSI_NULLS/.test(sql.trim())) return [{ __set: col }, [1]]
    if (/^SET QUOTED_IDENTIFIER/.test(sql.trim())) return [{ __set: col }, [2]]
    return [{ __set: col }, [3]]
  }, rec), `__gobatch_ok_${process.pid}`, [
    'SET ANSI_NULLS ON',
    'SET QUOTED_IDENTIFIER OFF',
    'ALTER PROC dbo.p AS SELECT 3',
  ].join('\nGO\n'), 10_000)
  assert.equal(rec.calls.length, 3, '三批三次请求')
  assert.equal(rec.usedBatch, 3, '每批都走 execSqlBatch（会话级 SET 才生效）')
  assert.deepEqual(rec.calls.map((s) => s.trim()), ['SET ANSI_NULLS ON', 'SET QUOTED_IDENTIFIER OFF', 'ALTER PROC dbo.p AS SELECT 3'])
  assert.equal(out.sets.length, 3, '三批结果集合并进同一次运行')
  assert.equal(out.sets[0].runId, out.sets[2].runId, '同一 runId（面板一次执行一张结果页）')
  assert.deepEqual(out.sets.map((s) => s.rows[0][0]), [1, 2, 3])
}

// 单批照旧：不开 GO 也走 execSqlBatch 且只发一次
{
  const rec = mkRecorder()
  const out = await streamToRun(mssqlEntry(() => [{ __set: col }, [7]], rec), `__gobatch_single_${process.pid}`, 'SELECT 7', 10_000)
  assert.equal(rec.calls.length, 1)
  assert.equal(rec.usedBatch, 1)
  assert.equal(out.sets[0].rows[0][0], 7)
}

// ── ③ 首错即停 + 行号回填 ──
{
  const err = Object.assign(new Error('列名无效'), { number: 207, class: 16, state: 1, lineNumber: 2 })
  const rec = mkRecorder()
  const text = 'SET ANSI_NULLS ON\nGO\nALTER PROC dbo.p AS\n  SELECT missing\nGO\nSELECT 9'
  let thrown = null
  try {
    await streamToRun(mssqlEntry((sql) => (/^SET ANSI_NULLS/.test(sql.trim()) ? [{ __set: col }, [1]] : [err]), rec), `__gobatch_err_${process.pid}`, text, 10_000)
  } catch (e) { thrown = e }
  assert.ok(thrown, '必须抛出')
  assert.equal(thrown.number, 207)
  assert.equal(rec.calls.length, 2, '第二批失败后不再发第三批（SSMS 口径）')
  // 批起始行 3，批内第 2 行 → 原文第 4 行
  assert.equal(thrown.lineNumber, 4, '错误行号回填成原文行号')
  assert.equal(thrown.batchIndex, 2)
  assert.equal(thrown.batchStartLine, 3)
}

// ── ④ 非 mssql 引擎不按 GO 切（GO 是 T-SQL 方言特性）──
{
  const calls = []
  const entry = {
    profile: { engine: 'mysql' },
    runExclusive: (fn) => fn(),
    impl: {
      stream: async (_e, sql) => { calls.push(sql) },
    },
  }
  await streamToRun(entry, `__gobatch_mysql_${process.pid}`, 'SELECT 1\nGO\nSELECT 2', 10_000)
  assert.equal(calls.length, 1, 'mysql 原样单批')
  assert.match(calls[0], /GO/)
}

// ── ⑤ 分析路径同口径：逐批 PARSEONLY/NOEXEC + 行号回填 ──
{
  const batches = []
  const entry = {
    profile: { engine: 'mssql' },
    runExclusive: (fn) => fn(),
    request: async () => {
      const req = new EventEmitter()
      req.cancel = () => {}
      req.batch = async (sql) => {
        batches.push(sql)
        if (sql === 'ALTER PROC dbo.p AS\n  SELECT missing') {
          const error = Object.assign(new Error('bad'), { number: 208, class: 16, state: 1, lineNumber: 2 })
          req.emit('error', error)
          throw error
        }
      }
      return req
    },
  }
  const ok = await analyzeSql(entry, 'SET ANSI_NULLS ON\nGO\nSET QUOTED_IDENTIFIER OFF', 'compile')
  assert.equal(ok.ok, true)
  assert.deepEqual(batches.map((s) => s.trim()), ['SET NOEXEC ON', 'SET ANSI_NULLS ON', 'SET QUOTED_IDENTIFIER OFF', 'SET NOEXEC OFF'], '逐批分析 + 复位')

  batches.length = 0
  let thrown = null
  try {
    await analyzeSql(entry, 'SET ANSI_NULLS ON\nGO\nALTER PROC dbo.p AS\n  SELECT missing', 'compile')
  } catch (e) { thrown = e }
  assert.ok(thrown)
  assert.equal(thrown.lineNumber, 4, '分析错误行号回填原文（批起始行 3 + 批内 2 - 1）')
  assert.deepEqual(batches.map((s) => s.trim()), ['SET NOEXEC ON', 'SET ANSI_NULLS ON', 'ALTER PROC dbo.p AS\n  SELECT missing', 'SET NOEXEC OFF'], '失败后不再发后续批（复位照发）')
}

// ── ⑥ 分析：no-op 批次（纯注释）不发给服务器 ──
{
  const batches = []
  const entry = {
    profile: { engine: 'mssql' },
    runExclusive: (fn) => fn(),
    request: async () => {
      const req = new EventEmitter()
      req.cancel = () => {}
      req.batch = async (sql) => { batches.push(sql) }
      return req
    },
  }
  await analyzeSql(entry, '-- 只有注释\nGO\nSELECT 1', 'syntax')
  assert.deepEqual(batches.map((s) => s.trim()), ['SET PARSEONLY ON', 'SELECT 1', 'SET PARSEONLY OFF'])
}

// ── ⑦ 只读闸按批判定 ──
{
  assert.equal(checkReadOnly('SELECT 1\nGO\nSELECT 2').ok, true, '多批只读脚本放行')
  assert.equal(checkReadOnly('SELECT 1\nGO\nSELECT 2').batches, 2)
  const bad = checkReadOnly('SELECT 1\nGO\nDELETE FROM t')
  assert.equal(bad.ok, false)
  assert.match(bad.reason, /第 2 批（原文第 3 行）/, '拒绝理由标明批次与原文行')
  assert.equal(checkReadOnly("SELECT 'GO' AS x").ok, true, '串里的 GO 不影响')
  assert.equal(checkReadOnly('SELECT * FROM #t WHERE a = 1\nGO\nSELECT * FROM #t').ok, true, '临时表多批放行')
  assert.equal(checkReadOnly('SELECT 1\nGO\nDROP TABLE t').ok, false, 'DDL 批仍拒')
}

disposeAll()
console.log('test-gobatch: ok')


