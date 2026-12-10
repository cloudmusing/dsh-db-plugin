// ClickHouse 执行计划：EXPLAIN（编译不执行），文本树。
// 无运行时统计（EXPLAIN ANALYZE 不在稳定口径内）——实际计划明确拒绝。

import { splitStatementsClickhouse } from './splitter.js'

function explainable(stmt) {
  const w = (/^\s*([A-Za-z_]+)/.exec(stmt) || [])[1]?.toUpperCase() ?? ''
  return ['SELECT', 'WITH', 'EXPLAIN'].includes(w)
}

async function runEstimated(entry, sql) {
  const stmts = splitStatementsClickhouse(sql)
  if (!stmts.length) throw new Error('空语句。')
  const docs = []
  for (const stmt of stmts) {
    if (!explainable(stmt)) throw new Error('ClickHouse 执行计划仅支持 SELECT/WITH 查询。')
    const rows = await entry.impl.queryRows(`EXPLAIN ${stmt}`)
    docs.push(rows.map((r) => r.explain ?? Object.values(r)[0] ?? '').join('\n'))
  }
  return { planDocs: docs, stmts, messages: [] }
}

export async function estimatedPlan(entry, sql) {
  return entry.runExclusive(() => runEstimated(entry, sql))
}

export async function actualPlan() {
  throw new Error('ClickHouse 没有运行时执行计划统计；请使用预估计划。')
}

export function docsToText(docs) {
  return (docs ?? []).join('\n\n')
}
