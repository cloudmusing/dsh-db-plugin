// 流式限额执行（引擎无关共享层）：宿主每结果集只物化前 keepRows 行（另受全局 charsBudget
// 字符预算约束），totalRows 仍为精确全量计数——超出部分只计数不存行（truncated=true）。
// 驱动差异在 drivers/<engine>/connection.js 的 impl.stream（统一流钩子 onSet/onRow/onRowsAffected/
// onError）；本层只做限额/截断/落盘。mssql 兼容回落：无 impl 的裸 entry（测试假件）直接走
// drivers/mssql 的 tedious 事件装配（wireTediousStream——与 mssql impl.stream 同一函数，无双份）。
//
// 缘起：缓冲模式下 mssql 驱动把整个结果集拉进宿主内存（recordsets），37.8 万行 × 多列的
// 结果在「驱动缓冲 → 网格转换 → JSON 序列化」三处产生全量拷贝，宿主进程直接 OOM 崩溃。
// 流式逐行消费后宿主内存与结果集总行数无关，只与 keepRows / charsBudget 相关。

import { clip } from './grid.js'
import { RunSpill } from './spill.js'
import { wireTediousStream } from './drivers/mssql/connection.js'

const MAX_SETS = 20            // 保留的结果集上限（超出整集丢弃，与快照口径一致）
const DEFAULT_MAX_CELL = 2000  // 单元格截断（同原 toGrid 预览口径）

/** 统一流执行入口：骨架 entry 走 impl.stream；裸 entry（测试）回落 tedious 装配。 */
function runStream(entry, sql, opts, hooks) {
  if (entry.impl?.stream) return entry.impl.stream(entry, sql, opts, hooks)
  return wireTediousStream(entry, sql, opts, hooks)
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

  let streamErr = null
  try {
    await runStream(entry, sql, { timeoutMs }, hooks)
  } catch (e) {
    streamErr = e   // 停止早于执行（ECANCEL/ER_QUERY_INTERRUPTED 等）：清理落盘再抛
  }
  if (streamErr) {
    await run.discard().catch(() => {})
    // 批内多错全量保留（面板按 Msg 逐条回显——vscode-mssql 口径）；共享层收集在 hooks 里
    if (errors.length > 1) streamErr.allErrors = errors
    throw streamErr
  }
  const sets = await run.finish()
  return { runId: run.runId, sets, rowsAffected }
}
