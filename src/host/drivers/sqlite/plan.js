// SQLite 执行计划：EXPLAIN QUERY PLAN（编译不执行），文本树。
// SQLite 没有运行时统计/EXPLAIN ANALYZE——实际计划明确拒绝，避免把预估冒充实际。

import { splitStatementsSqlite } from './splitter.js'

const EXPLAINABLE = /^\s*(SELECT|WITH|INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|PRAGMA|EXPLAIN)\b/i

function formatPlan(rows) {
  const list = rows ?? []
  if (!list.length) return '（无计划输出）'
  const byId = new Map()
  for (const r of list) byId.set(Number(r.id), r)
  const children = new Map()
  const roots = []
  for (const r of list) {
    const id = Number(r.id)
    const parent = Number(r.parent)
    const known = r.parent == null || parent === id || !byId.has(parent)
    if (known) roots.push(r)
    else {
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent).push(r)
    }
  }
  const lines = []
  const seen = new Set()
  const walk = (r, depth) => {
    const id = Number(r.id)
    if (seen.has(id)) return
    seen.add(id)
    lines.push(`${'  '.repeat(depth)}${r.detail ?? ''}`)
    for (const c of children.get(id) ?? []) walk(c, depth + 1)
  }
  for (const r of roots) walk(r, 0)
  for (const r of list) walk(r, 0)   // 孤环兜底：保证每个节点至少出现一次
  return lines.join('\n')
}

async function runEstimated(entry, sql) {
  const stmts = splitStatementsSqlite(sql)
  if (!stmts.length) throw new Error('空语句。')
  const docs = []
  for (const stmt of stmts) {
    if (!EXPLAINABLE.test(stmt)) throw new Error(`SQLite 执行计划不支持该语句（「${stmt.slice(0, 24)}…」）。`)
    const rows = await entry.impl.queryRows(`EXPLAIN QUERY PLAN ${stmt}`)
    docs.push(formatPlan(rows))
  }
  return { planDocs: docs, stmts, messages: [] }
}

export async function estimatedPlan(entry, sql) {
  return entry.runExclusive(() => runEstimated(entry, sql))
}

export async function actualPlan() {
  throw new Error('SQLite 没有运行时执行计划统计（无 EXPLAIN ANALYZE）；请使用预估计划。')
}

export function docsToText(docs) {
  return (docs ?? []).join('\n\n')
}
