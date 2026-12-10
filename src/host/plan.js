// 执行计划：预估（SET SHOWPLAN_XML ON，不执行）与实际（SET STATISTICS XML ON，执行并取计划集）。
// 两个硬约束（vscode-mssql / SQL Tools Service 同款）：
//   1) SET SHOWPLAN_XML 必须是批次里唯一语句——只能单独一批 ON/OFF；
//   2) 必须走 execSqlBatch（Request.batch），query() 的 sp_executesql 作用域会让会话级 SET 失效。
// 计划 XML 原样返回，解析与展示在浏览器半侧（planview）。
// 计划结果集列名固定为 "Microsoft SQL Server 2005 XML Showplan"（vscode-mssql 按此列名识别）。

import { streamCapped } from './streamquery.js'

const PLAN_COLUMN = 'Microsoft SQL Server 2005 XML Showplan'
const ACTUAL_ROWS_CAP = 1000
const PLAN_MAX_CELL = 16_000_000   // 单列集（计划 XML 集必定单列）放宽截断：计划串常达数 MB

/** 网格化结果集里的计划 XML 列名；不是计划集返回 null。 */
function planColOfGrid(set) {
  if (!set?.columns?.length || !set.rows.length) return null
  if (set.columns.some((c) => c.name === PLAN_COLUMN)) return PLAN_COLUMN
  // 容错：部分驱动/版本列名为空——仅对单列结果集按内容判定，避免误伤普通宽结果集
  if (set.columns.length === 1) {
    const v = set.rows[0]?.[0]
    if (typeof v === 'string' && v.replace(/^\uFEFF/, '').trimStart().startsWith('<ShowPlanXML')) return set.columns[0].name
  }
  return null
}

function rowsAffectedMessage(rowsAffected) {
  if (!Array.isArray(rowsAffected)) return []
  const counts = rowsAffected.filter((n) => typeof n === 'number')
  return counts.length ? [`(${counts.join(' 行受影响 )(')} 行受影响)`] : []
}

/** 兜底关闭会话 SET；失败说明连接可能残留 SHOWPLAN 状态，弃用该连接（下次请求重建）。 */
async function turnOff(entry, statement) {
  try {
    const req = await entry.request(15_000)
    await req.batch(statement)
  } catch {
    await entry.close().catch(() => {})
  }
}

/** 预估计划：不执行语句（SHOWPLAN 输出为单行计划集，无行集放大，缓冲执行即可）。 */
export async function estimatedPlan(entry, sql, timeoutMs = 60_000) {
  return entry.runExclusive(async () => {
    entry.busy = true
    const req = await entry.request(timeoutMs)
    entry.activeRequest = req   // 面板「停止」取消目标（预估计划两批同 Request）
    if (entry.cancelPending) {
      entry.cancelPending = false
      try { req.cancel() } catch { /* 未进入执行即已结束 */ }
    }
    try {
      await req.batch('SET SHOWPLAN_XML ON')
      const res = await req.batch(sql)
      const planXmls = []
      for (const rs of res?.recordsets ?? []) {
        if (!rs?.length) continue
        const names = rs.columns ? Object.keys(rs.columns) : Object.keys(rs[0] ?? {})
        const col = names.includes(PLAN_COLUMN)
          ? PLAN_COLUMN
          : names.length === 1 && typeof rs[0]?.[names[0]] === 'string' && rs[0][names[0]].replace(/^\uFEFF/, '').trimStart().startsWith('<ShowPlanXML')
            ? names[0] : null
        if (!col) continue
        for (const row of rs) {
          const v = row?.[col]
          if (typeof v === 'string' && v.includes('<ShowPlanXML')) planXmls.push(v.replace(/^\uFEFF/, '').trimStart())
        }
      }
      if (!planXmls.length) throw new Error('未取到预估计划（SHOWPLAN_XML 无输出）。')
      return { planXmls }
    } finally {
      if (entry.activeRequest === req) entry.activeRequest = null
      await turnOff(entry, 'SET SHOWPLAN_XML OFF')
      entry.busy = false
    }
  })
}

/** 实际计划：执行语句并取 STATISTICS XML 计划集（语句照常生效——非只读路径专用）。
 *  语句自身的结果集可能巨大（曾 37.8 万行全量缓冲撑爆宿主）——流式限额：非计划集留前
 *  ACTUAL_ROWS_CAP 行；计划集单列，截断放宽到 PLAN_MAX_CELL（否则计划 XML 会被 2000 字符截坏）。 */
export async function actualPlan(entry, sql, timeoutMs = 120_000) {
  return entry.runExclusive(async () => {
    entry.busy = true
    let res
    try {
      res = await streamCapped(entry, `SET STATISTICS XML ON;\n${sql}`, timeoutMs, {
        batch: true,
        keepRows: ACTUAL_ROWS_CAP,
        charsBudget: 64_000_000,
        maxCell: (names) => (names.length === 1 ? PLAN_MAX_CELL : 2000),
      })
    } finally {
      await turnOff(entry, 'SET STATISTICS XML OFF')
      entry.busy = false
    }
    const planXmls = []
    const sets = []
    for (const s of res.sets) {
      const col = planColOfGrid(s)
      if (!col) { sets.push(s); continue }
      const ci = s.columns.findIndex((c) => c.name === col)
      for (const r of s.rows) {
        const v = r[ci]
        if (typeof v === 'string' && v.includes('<ShowPlanXML')) planXmls.push(v.replace(/^\uFEFF/, '').trimStart())
      }
    }
    if (!planXmls.length) throw new Error('未取到实际计划（STATISTICS XML 无输出）。')
    return { planXmls, sets, messages: rowsAffectedMessage(res.rowsAffected) }
  })
}
