// Oracle 执行计划：预估 EXPLAIN PLAN + DBMS_XPLAN.DISPLAY；实际执行 SELECT 后 DISPLAY_CURSOR。
// 实际计划会执行语句本体——只允许 SELECT/WITH；预估也只接受可 EXPLAIN 的查询/DML。

import { splitStatementsOracle } from './splitter.js'

const EXPLAINABLE = /^\s*(SELECT|WITH|INSERT|UPDATE|DELETE|MERGE)\b/i

const q = (s) => "'" + String(s).replace(/'/g, "''") + "'"

function textOf(rows) {
  return (rows ?? []).map((r) => String(r.plan_table_output ?? Object.values(r)[0] ?? '')).join('\n')
}

async function runEstimated(entry, sql) {
  const stmts = splitStatementsOracle(sql)
  if (!stmts.length) throw new Error('空语句。')
  const docs = []
  let seq = 0
  for (const stmt of stmts) {
    if (!EXPLAINABLE.test(stmt)) throw new Error('Oracle 执行计划仅支持查询/DML 语句。')
    const id = `DSH${Date.now().toString(36)}${seq++}`.slice(0, 30)
    await entry.impl.queryRows(`EXPLAIN PLAN SET STATEMENT_ID = ${q(id)} FOR ${stmt}`)
    const rows = await entry.impl.queryRows(
      `SELECT PLAN_TABLE_OUTPUT FROM TABLE(DBMS_XPLAN.DISPLAY('PLAN_TABLE', :1, 'TYPICAL'))`, [id])
    docs.push(textOf(rows))
    await entry.impl.queryRows(`DELETE FROM PLAN_TABLE WHERE statement_id = :1`, [id]).catch(() => {})
  }
  return { planDocs: docs, stmts, messages: [] }
}

export async function estimatedPlan(entry, sql) {
  return entry.runExclusive(() => runEstimated(entry, sql))
}

export async function actualPlan(entry, sql) {
  return entry.runExclusive(async () => {
    const stmts = splitStatementsOracle(sql)
    if (!stmts.length) throw new Error('空语句。')
    const docs = []
    for (const stmt of stmts) {
      if (!/^\s*(SELECT|WITH)\b/i.test(stmt)) {
        throw new Error('Oracle 实际计划只允许 SELECT/WITH（EXPLAIN ANALYZE 会执行语句本体）。')
      }
      await entry.impl.queryRows('ALTER SESSION SET statistics_level = ALL')
      try {
        await entry.impl.stream(entry, stmt, {}, { onSet() {}, onRow() {}, onRowsAffected() {}, onError() {} })
        const rows = await entry.impl.queryRows(
          `SELECT PLAN_TABLE_OUTPUT FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR(NULL, NULL, 'ALLSTATS LAST'))`)
        docs.push(textOf(rows))
      } finally {
        await entry.impl.queryRows('ALTER SESSION SET statistics_level = TYPICAL').catch(() => {})
      }
    }
    return { planDocs: docs, stmts, messages: [] }
  })
}

export function docsToText(docs) {
  return (docs ?? []).join('\n\n')
}
