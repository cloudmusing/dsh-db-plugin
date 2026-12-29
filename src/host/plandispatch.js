// 执行计划分派：非 mssql 族按 family 选 plan 模块；mssql 保留 SHOWPLAN_XML 通道（plan.js）。
// 返回板块统一 {planDocs, stmts, messages}，展示文本由各模块 docsToText 负责。

import { familyOf } from '../shared/engines.js'
import { tokenize } from './gate.js'
import { splitGoBatches } from '../shared/gobatch.js'
import * as mysql from './drivers/mysql/plan.js'
import * as postgres from './drivers/postgres/plan.js'
import * as sqlite from './drivers/sqlite/plan.js'
import * as clickhouse from './drivers/clickhouse/plan.js'
import * as trino from './drivers/trino/plan.js'
import * as oracle from './drivers/oracle/plan.js'

const PLANNERS = { mysql, postgres, sqlite, clickhouse, trino, oracle }

export function plannerFor(entry) {
  return PLANNERS[familyOf(entry)] ?? null
}

export async function runPlan(entry, sql, mode) {
  const mod = plannerFor(entry)
  if (!mod) throw new Error(`该引擎族没有 EXPLAIN 计划通道（${entry?.profile?.engine ?? '未知'}）。`)
  const r = mode === 'actual' ? await mod.actualPlan(entry, sql) : await mod.estimatedPlan(entry, sql)
  return { ...r, text: mod.docsToText(r.planDocs, mode === 'actual') }
}

/** 非 mssql 的「分析」统一走 impl.validate（各驱动自行选择 EXPLAIN / DBMS_SQL.PARSE 等）。 */
export async function validatePlanSql(entry, sql, { timeoutMs } = {}) {
  if (familyOf(entry) === 'mssql') return null
  if (typeof entry.impl?.validate !== 'function') {
    throw new Error(`该引擎尚未提供分析校验（${entry?.profile?.engine ?? '未知'}）。`)
  }
  const timeout = Math.min(600_000, Math.max(3_000, Number(timeoutMs) || 30_000))
  return entry.runExclusive(async () => {
    let rejectCancelled
    const cancelled = new Promise((_, reject) => { rejectCancelled = reject })
    let reason = null
    const cancel = (why) => {
      if (reason) return
      reason = why
      const error = new Error(why === 'timeout' ? `分析超时（${Math.round(timeout / 1000)} 秒）。` : '分析已取消。')
      error.code = why === 'timeout' ? 'ETIMEDOUT' : 'ECANCEL'
      if (typeof entry.impl?.close === 'function') void Promise.resolve(entry.impl.close()).catch(() => {})
      rejectCancelled(error)
    }
    const operation = Promise.resolve().then(() => entry.impl.validate(String(sql ?? ''), { timeoutMs: timeout }))
    const cancelFn = () => cancel('cancel')
    if (typeof entry._registerActive === 'function') entry._registerActive(cancelFn)
    else if (entry.cancelPending) { entry.cancelPending = false; cancel('cancel') }
    const timer = setTimeout(() => cancel('timeout'), timeout)
    if (timer.unref) timer.unref()
    try {
      return await Promise.race([operation, cancelled])
    } finally {
      clearTimeout(timer)
      entry._unregisterActive?.(cancelFn)
    }
  })
}

/** 批内行号 → 入参文本行号（delta = 批起始行 - 1）；allErrors 一并平移，同一对象只处理一次。 */
function shiftAnalysisLines(error, delta) {
  if (!delta || !error || typeof error !== 'object') return
  const seen = new Set()
  const shift = (item) => {
    if (!item || typeof item !== 'object' || seen.has(item)) return
    seen.add(item)
    const n = Number(item.lineNumber)
    if (Number.isFinite(n) && n > 0) item.lineNumber = n + delta
  }
  shift(error)
  if (Array.isArray(error.allErrors)) for (const e of error.allErrors) shift(e)
}

function assertMssqlAnalysisSafe(sql) {
  const tokens = tokenize(sql, 'mssql')
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i].u === 'SET' && (tokens[i + 1].u === 'PARSEONLY' || tokens[i + 1].u === 'NOEXEC')) {
      throw new Error('分析脚本不得包含 SET PARSEONLY / SET NOEXEC，以免改写不执行保护。')
    }
  }
}

/** 面板与 AI 共用的不执行分析：mssql 逐批 PARSEONLY/NOEXEC，其余引擎走各自 validate。 */
export async function analyzeSql(entry, sql, mode = 'syntax', timeoutMs = 30_000) {
  const text = String(sql ?? '')
  if (!text.trim()) throw new Error('空语句。')
  if (Buffer.byteLength(text, 'utf8') > 512 * 1024) throw new Error('待分析语句超过 512KB。')
  const requestedMode = mode === 'compile' ? 'compile' : 'syntax'
  if (familyOf(entry) !== 'mssql') {
    const started = Date.now()
    const r = await validatePlanSql(entry, text, { timeoutMs })
    return {
      ok: true,
      requestedMode,
      mode: r?.mode ?? 'explain',
      compile: true,
      durationMs: r?.durationMs ?? (Date.now() - started),
    }
  }

  assertMssqlAnalysisSafe(text)
  const compile = requestedMode === 'compile'
  const setting = compile ? 'NOEXEC' : 'PARSEONLY'
  const timeout = Math.min(600_000, Math.max(3_000, Number(timeoutMs) || 30_000))
  const started = Date.now()
  // GO 是客户端批界：分析也必须按批发给服务器（否则含 GO 的脚本分析永远报 Msg 102），
  // 且逐批才看得到与执行一致的“模块 DDL 是批首语句 / 会话 SET 生效”语义。
  const batches = splitGoBatches(text)
  if (!batches.length) throw new Error('空语句。')
  return entry.runExclusive(async () => {
    const req = await entry.request(timeout)
    req.stream = true
    entry.activeRequest = req
    if (entry.cancelPending) {
      entry.cancelPending = false
      try { req.cancel() } catch { /* 未进入执行即已结束 */ }
    }
    let firstError = null
    let resetError = null
    let resetFailed = false
    let resetting = false
    let failedLine = 1
    req.on('error', (err) => {
      if (resetting) resetError = err
      if (!firstError) firstError = err
    })
    try {
      await req.batch(`SET ${setting} ON`)
      if (firstError) throw firstError
      for (const b of batches) {
        failedLine = b.line
        await req.batch(b.text)
        if (firstError) throw firstError
      }
    } catch (e) {
      firstError = firstError ?? e
    } finally {
      resetting = true
      try {
        await req.batch(`SET ${setting} OFF`)
        if (resetError) {
          resetFailed = true
          firstError = firstError ?? resetError
        }
      } catch (e) {
        resetFailed = true
        firstError = firstError ?? e
      } finally {
        resetting = false
        if (entry.activeRequest === req) entry.activeRequest = null
        if (resetFailed && typeof entry.impl?.close === 'function') {
          await entry.impl.close().catch(() => {})
        }
      }
    }
    if (firstError) {
      // 批内行号 → 入参文本行号（工具/面板再叠加选区起始行）
      shiftAnalysisLines(firstError, failedLine - 1)
      throw firstError
    }
    return { ok: true, requestedMode, mode: requestedMode, compile, durationMs: Date.now() - started }
  })
}
