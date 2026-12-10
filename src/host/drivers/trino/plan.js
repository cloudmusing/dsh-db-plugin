// Trino 执行计划：预估 EXPLAIN (TYPE DISTRIBUTED)，实际 EXPLAIN ANALYZE（会执行 SELECT）。
// 写语句不进实际计划——EXPLAIN ANALYZE 会执行语句本体，这里只放行 SELECT/WITH。

import { splitStatementsTrino } from './splitter.js'

const QUERY_RE = /^\s*(SELECT|WITH)\b/i

function planText(rows) {
  return (rows ?? []).map((r) => String(Object.values(r)[0] ?? '')).join('\n')
}

async function runPerStmt(entry, sql, wrap) {
  const stmts = splitStatementsTrino(sql)
  if (!stmts.length) throw new Error('空语句。')
  const docs = []
  for (const stmt of stmts) {
    if (!QUERY_RE.test(stmt)) throw new Error('Trino 执行计划仅支持 SELECT/WITH 查询。')
    docs.push(planText(await entry.impl.queryRows(`${wrap} ${stmt}`)))
  }
  return { planDocs: docs, stmts, messages: [] }
}

export async function estimatedPlan(entry, sql) {
  return entry.runExclusive(() => runPerStmt(entry, sql, 'EXPLAIN (TYPE DISTRIBUTED)'))
}

export async function actualPlan(entry, sql) {
  return entry.runExclusive(() => runPerStmt(entry, sql, 'EXPLAIN ANALYZE'))
}

export function docsToText(docs) {
  return (docs ?? []).join('\n\n')
}
