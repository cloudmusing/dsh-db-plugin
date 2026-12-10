// PostgreSQL 执行计划（P2）：EXPLAIN (FORMAT JSON) 预估 / EXPLAIN (ANALYZE, FORMAT JSON) 实际。
// 整批经 postgres splitter 切分逐语句；首词白名单外给明确提示。pg 把 json 列解析为 JS 对象，
// planDocs 以 JSON 字符串回传（客户端 planir 转 planmodel 同形模型）。

import { splitStatements } from './splitter.js'

const EXPLAINABLE = new Set(['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'VALUES', 'CREATE', 'DECLARE', 'EXECUTE'])

async function explainableOf(entry, sql) {
  const settingRows = await entry.impl.queryRows('SHOW standard_conforming_strings')
  const setting = String(settingRows?.[0]?.standard_conforming_strings ?? 'on').toLowerCase()
  const stmts = splitStatements(sql, { standardConformingStrings: setting !== 'off' }).filter((s) => /[A-Za-z]/.test(s))
  if (!stmts.length) throw new Error('空语句。')
  for (const s of stmts) {
    const w = (/^[\s(]*([A-Za-z_]+)/.exec(s) || [])[1]?.toUpperCase() ?? ''
    if (!EXPLAINABLE.has(w)) {
      throw new Error(`PostgreSQL 执行计划仅支持 ${[...EXPLAINABLE].join('/')} 语句（「${w || '(空)'}」不支持）。`)
    }
  }
  return stmts
}

async function runPerStmt(entry, sql, prefix) {
  const stmts = await explainableOf(entry, sql)
  const docs = []
  for (const stmt of stmts) {
    const rows = await entry.impl.queryRows(`${prefix} ${stmt}`)
    const r0 = rows?.[0] ?? {}
    const v = r0['QUERY PLAN'] ?? Object.values(r0)[0]
    docs.push(JSON.stringify(v ?? {}))
  }
  return { planDocs: docs, stmts, messages: [] }
}

/** 预估计划：EXPLAIN (FORMAT JSON)——不执行语句本体。 */
export async function estimatedPlan(entry, sql) {
  return entry.runExclusive(() => runPerStmt(entry, sql, 'EXPLAIN (FORMAT JSON)'))
}

/** 实际计划：EXPLAIN (ANALYZE, FORMAT JSON)——执行语句本体（写语句照常生效）。 */
export async function actualPlan(entry, sql) {
  return entry.runExclusive(() => runPerStmt(entry, sql, 'EXPLAIN (ANALYZE, FORMAT JSON, TIMING ON)'))
}

/** db_plan 工具输出：JSON 计划 → 缩进算子树（Node Type + 代价/行数/实际统计）。 */
export function docsToText(docs, actual) {
  const nodeLine = (nd) => {
    const bits = [nd['Node Type']]
    if (nd['Join Type']) bits.push(`(${nd['Join Type']} Join)`)
    if (nd['Relation Name']) bits.push(`on ${nd['Relation Name']}${nd['Alias'] && nd['Alias'] !== nd['Relation Name'] ? ` (${nd['Alias']})` : ''}`)
    if (nd['Total Cost'] != null) bits.push(`cost=${nd['Total Cost']}`)
    if (nd['Plan Rows'] != null) bits.push(`rows=${nd['Plan Rows']}`)
    if (nd['Actual Rows'] != null) bits.push(`actual rows=${nd['Actual Rows']} loops=${nd['Actual Loops'] ?? 1}`)
    return bits.join('  ')
  }
  const walk = (nd, depth, out) => {
    out.push('  '.repeat(depth) + '-> ' + nodeLine(nd))
    for (const c of nd.Plans ?? []) walk(c, depth + 1, out)
  }
  return docs.map((doc) => {
    try {
      const arr = JSON.parse(doc)
      const head = Array.isArray(arr) ? arr[0] : arr
      const lines = []
      if (head?.Plan) walk(head.Plan, 0, lines)
      if (head?.['Planning Time'] != null) lines.push(`Planning Time: ${head['Planning Time']} ms`)
      if (head?.['Execution Time'] != null) lines.push(`Execution Time: ${head['Execution Time']} ms`)
      return lines.join('\n')
    } catch { return doc }
  }).join('\n\n')
}
