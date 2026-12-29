// 流式限额执行（引擎无关共享层）：宿主每结果集只物化前 keepRows 行（另受全局 charsBudget
// 字符预算约束），totalRows 仍为精确全量计数——超出部分只计数不存行（truncated=true）。
// 驱动差异在 drivers/<engine>/connection.js 的 impl.stream（统一流钩子 onSet/onRow/onRowsAffected/
// onError）；本层只做限额/截断/落盘。mssql 兼容回落：无 impl 的裸 entry（测试假件）直接走
// drivers/mssql 的 tedious 事件装配（wireTediousStream——与 mssql impl.stream 同一函数，无双份）。
//
// mssql 族的 GO 分批在这里收口（2026-12-03）：GO 是客户端工具的批分隔符，服务器不认——
// 原样发送就是 Msg 102。整篇/选区按 GO 切批后，**每批单独一个 execSqlBatch 请求**（同一
// 连接、同一 runExclusive、同一 RunSpill）：这样模块 DDL 是批首语句（Msg 111 不再触发），
// 会话级 SET（QUOTED_IDENTIFIER / ANSI_NULLS…）对后续批真正生效（sp_executesql 作用域会吃掉
// 它们，见 plan.js 的同一实证）。首错即停（SSMS 口径），错误行号按批起始行回填成原文行号。
//
// 缘起：缓冲模式下 mssql 驱动把整个结果集拉进宿主内存（recordsets），37.8 万行 × 多列的
// 结果在「驱动缓冲 → 网格转换 → JSON 序列化」三处产生全量拷贝，宿主进程直接 OOM 崩溃。
// 流式逐行消费后宿主内存与结果集总行数无关，只与 keepRows / charsBudget 相关。

import { clip } from './grid.js'
import { RunSpill } from './spill.js'
import { wireTediousStream } from './drivers/mssql/connection.js'
import { familyOf } from '../shared/engines.js'
import { splitGoBatches } from '../shared/gobatch.js'

const MAX_SETS = 20            // 保留的结果集上限（超出整集丢弃，与快照口径一致）
const DEFAULT_MAX_CELL = 2000  // 单元格截断（同原 toGrid 预览口径）

/** 统一流执行入口：骨架 entry 走 impl.stream；裸 entry（测试）回落 tedious 装配。 */
function runStream(entry, sql, opts, hooks) {
  if (entry.impl?.stream) return entry.impl.stream(entry, sql, opts, hooks)
  return wireTediousStream(entry, sql, opts, hooks)
}

/** 执行单元：mssql 族按 GO 切批（服务器不认 GO）；其余引擎原样单批。 */
function executionBatches(entry, sql) {
  const text = String(sql ?? '')
  if (familyOf(entry) !== 'mssql') return [{ text, line: 1 }]
  return splitGoBatches(text)
}

/** 批内行号 → 原文行号（delta = 批起始行 - 1）；同一个错误对象只平移一次。 */
function shiftErrorLines(errors, delta) {
  if (!delta) return
  const seen = new Set()
  const shift = (item) => {
    if (!item || typeof item !== 'object' || seen.has(item)) return
    seen.add(item)
    const n = Number(item.lineNumber)
    if (Number.isFinite(n) && n > 0) item.lineNumber = n + delta
  }
  for (const e of errors) {
    shift(e)
    if (Array.isArray(e?.allErrors)) for (const inner of e.allErrors) shift(inner)
  }
}

/**
 * 流式限额执行。返回 { sets: [{columns, rows, totalRows, truncated}], rowsAffected: number[] }。opts：
 *  - keepRows    每结果集保留行数（默认 500）
 *  - charsBudget 全执行保留单元格字符总量预算（默认 2MB；超出后所有集停止存行）
 *  - maxSets     结果集上限（默认 20）
 *  - batch       mssql 专用：走 execSqlBatch（会话级 SET 批次必须走它，如 STATISTICS XML）
 *  - maxCell     单元格截断上限：数值或 (names)=>数值（计划路径对单列集放大截断）
 * 调用方须在 entry.runExclusive 内执行（流式期间同样独占连接）。
 */
export async function streamCapped(entry, sql, timeoutMs, opts = {}) {
  const keepRows = opts.keepRows ?? 500
  const maxSets = opts.maxSets ?? MAX_SETS
  const charsBudget = opts.charsBudget ?? 2_000_000
  const maxCellOf = typeof opts.maxCell === 'function'
    ? opts.maxCell
    : () => (typeof opts.maxCell === 'number' ? opts.maxCell : DEFAULT_MAX_CELL)

  const sets = []
  const rowsAffected = []
  const errors = []
  let chars = 0            // 全局保留字符预算（所有结果集合计）
  let cur = null

  const hooks = {
    onSet(meta, names, dateTypes) {
      if (sets.length >= maxSets) { cur = null; return }   // 集数超限：后续集整集丢弃
      cur = { names, columns: meta, rows: [], totalRows: 0, maxCell: maxCellOf(names), dateTypes }
      sets.push(cur)
    },
    onRow(row) {
      if (!cur) return
      cur.totalRows++
      if (cur.rows.length >= keepRows || chars >= charsBudget) return
      const out = []
      let rowChars = 0
      for (let i = 0; i < cur.names.length; i++) {
        const v = clip(row[i], cur.maxCell, cur.dateTypes[i])
        if (typeof v === 'string') rowChars += v.length
        out.push(v)
      }
      chars += rowChars
      cur.rows.push(out)
    },
    onRowsAffected(n) { rowsAffected.push(n) },
    onError(err) { if (errors.length < 20) errors.push(err) },
  }

  await runStream(entry, sql, { timeoutMs, batch: opts.batch }, hooks)
  return {
    sets: sets.map(({ names, maxCell, dateTypes, ...grid }) => ({
      ...grid,
      truncated: grid.totalRows > grid.rows.length,
    })),
    rowsAffected,
  }
}

/**
 * 流式执行并把结果写入落盘运行（spill）：宿主内存只与内联首屏相关，总行数不受限——
 * 面板/工具经 /api/db/result-page 或 spill.getPage 按需分页读取全部行。
 * 返回 { runId, sets:[{columns, rows(内联首屏≤500|小结果全量), totalRows(精确),
 *  spilled, truncated, diskRows, runId}], rowsAffected }。调用方须在 entry.runExclusive 内执行。
 * opts：maxSets 结果集上限（默认 50；超出整集丢弃）。
 * mssql 族按 GO 切批逐批执行（同一 run/同一连接），首错即停、行号回填原文行号。
 */
export async function streamToRun(entry, tabId, sql, timeoutMs, opts = {}) {
  const maxSets = opts.maxSets ?? 50
  const run = new RunSpill(tabId, { profileUid: entry?.profile?.profileUid ?? null, targetHash: entry?.profile?.targetHash ?? null })
  const rowsAffected = []
  const errors = []
  let cur = null

  const hooks = {
    onSet(meta, names, dateTypes) {
      if (run.writers.length >= maxSets) { cur = null; return }
      cur = run.addSet(meta, names)
      cur.dateTypes = dateTypes   // SetWriter 行处理按位置取（不下发响应）
    },
    onRow(row) {
      if (!cur) return
      const out = []
      let chars = 0
      for (let i = 0; i < cur.names.length; i++) {
        const v = clip(row[i], undefined, cur.dateTypes[i])
        if (typeof v === 'string') chars += v.length
        out.push(v)
      }
      cur.addRow(out, chars)   // 同步入队，写盘串行化在 writer 内部链上
    },
    onRowsAffected(n) { rowsAffected.push(n) },
    onError(err) { if (errors.length < 20) errors.push(err) },
  }

  const batches = executionBatches(entry, sql)
  const batchApi = familyOf(entry) === 'mssql'   // execSqlBatch：会话级 SET 只有它认
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0)

  let streamErr = null
  let failedLine = 1
  let failedIndex = 1
  for (let i = 0; i < batches.length; i++) {
    const b = batches[i]
    // 总预算跨批复用：多批时按剩余时间给每批（单批口径与原来完全一致）
    const budget = batches.length > 1 ? Math.max(3_000, deadline - Date.now()) : timeoutMs
    try {
      await runStream(entry, b.text, { timeoutMs: budget, batch: batchApi }, hooks)
    } catch (e) {
      streamErr = e   // 停止早于执行（ECANCEL/ER_QUERY_INTERRUPTED 等）：清理落盘再抛
    }
    // 驱动未抛但已报错（个别引擎只走 onError）同样按首错停——SSMS 口径不再发后续批
    if (!streamErr && errors.length) streamErr = errors[0]
    if (streamErr) { failedLine = b.line; failedIndex = i + 1; break }
  }

  if (streamErr) {
    await run.discard().catch(() => {})
    // 批内多错全量保留（面板按 Msg 逐条回显——vscode-mssql 口径）；共享层收集在 hooks 里
    if (errors.length > 1) streamErr.allErrors = errors
    // 行号：批内 1 基 → 原文 1 基（面板/工具再叠加选区起始行）
    shiftErrorLines([streamErr, ...errors], failedLine - 1)
    if (batches.length > 1) {
      streamErr.batchIndex = failedIndex
      streamErr.batchStartLine = failedLine
    }
    throw streamErr
  }
  const sets = await run.finish()
  return { runId: run.runId, sets, rowsAffected }
}
