// MySQL 执行计划（P2）：预估 EXPLAIN FORMAT=JSON / 实际 EXPLAIN ANALYZE（8.0.18+，执行语句本体）。
// 整批先按 MySQL 词法切分（引号/反引号/# 与 -- 注释），逐语句 EXPLAIN——首词白名单外的语句
// 给明确提示（EXPLAIN 仅支持 DML 类）；返回 {planDocs(字符串档), stmts, messages}，
// planDocs[i] 为 JSON 串（预估）或缩进文本树（实际），客户端 planir 转 planmodel 同形模型。

const EXPLAINABLE = new Set(['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'TABLE'])

/** MySQL 语句切分（计划/分析路径专用；词法：''/``/"" 转义、-- 与 # 行注释、块注释）。 */
export function splitStatementsMysql(sql, { backslashStrings = true, ansiQuotes = false } = {}) {
  const text = String(sql ?? '')
  const out = []
  const n = text.length
  let i = 0, start = 0
  const push = (end) => {
    const seg = text.slice(start, end).trim()
    if (seg) out.push(seg)
  }
  const skipQuoted = (q) => {
    i++
    while (i < n) {
      if (text[i] === q) {
        if (text[i + 1] === q) { i += 2; continue }
        i++; return
      }
      // 反斜杠转义仅字符串引号；ANSI_QUOTES 下的双引号是标识符，不走此分支语义。
      if (q !== '`' && backslashStrings && (q !== '"' || !ansiQuotes) && text[i] === '\\') { i += 2; continue }
      i++
    }
  }
  while (i < n) {
    const c = text[i]
    if (c === '-' && text[i + 1] === '-'
      && (i + 2 >= n || /[\u0000-\u0020\u007f]/.test(text[i + 2]))) {
      while (i < n && text[i] !== '\n' && text[i] !== '\r') i++
      continue
    }
    if (c === '#') { while (i < n && text[i] !== '\n' && text[i] !== '\r') i++; continue }
    if (c === '/' && text[i + 1] === '*') {
      if (text[i + 2] === '!' || /^M!$/i.test(text.slice(i + 2, i + 4))) {
        throw new Error('MySQL 分析/计划不支持可执行注释（/*! 或 /*M!）。')
      }
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2; continue
    }
    if (c === '\'' || c === '"' || c === '`') { skipQuoted(c); continue }
    if (c === ';') { push(i); i++; start = i; continue }
    i++
  }
  push(n)
  return out
}

/** 首词白名单过滤 + 明确报错（EXPLAIN 不支持的语句类型）。 */
async function explainableOf(entry, sql) {
  const modeRows = await entry.impl.queryRows('SELECT @@SESSION.sql_mode AS sql_mode')
  const sqlMode = String(modeRows?.[0]?.sql_mode ?? '')
  const stmts = splitStatementsMysql(sql, {
    backslashStrings: !/(?:^|,)NO_BACKSLASH_ESCAPES(?:,|$)/i.test(sqlMode),
    ansiQuotes: /(?:^|,)ANSI_QUOTES(?:,|$)/i.test(sqlMode),
  }).filter((s) => /[A-Za-z]/.test(s))
  if (!stmts.length) throw new Error('空语句。')
  for (const s of stmts) {
    const w = (/^[\s(]*([A-Za-z_]+)/.exec(s) || [])[1]?.toUpperCase() ?? ''
    if (!EXPLAINABLE.has(w)) {
      throw new Error(`MySQL 执行计划仅支持 ${[...EXPLAINABLE].join('/')} 语句（「${w || '(空)'}」不支持）。`)
    }
  }
  return stmts
}

/** ≥8.0.18 判定（EXPLAIN ANALYZE 门槛）。 */
export function supportsAnalyze(version) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? ''))
  if (!m) return true   // 未知版本按支持尝试（错误信息可见）
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])]
  return a > 8 || (a === 8 && (b > 0 || c >= 18))
}

async function runPerStmt(entry, sql, wrap) {
  const stmts = await explainableOf(entry, sql)
  const docs = []
  for (const stmt of stmts) {
    const rows = await entry.impl.queryRows(`${wrap} ${stmt}`)
    const r0 = rows?.[0] ?? {}
    const v = r0.EXPLAIN ?? r0.explain ?? Object.values(r0)[0]
    docs.push(typeof v === 'string' ? v : JSON.stringify(v ?? {}))
  }
  return { planDocs: docs, stmts, messages: [] }
}

/** 预估计划：EXPLAIN FORMAT=JSON（不执行语句本体）。 */
export async function estimatedPlan(entry, sql) {
  return entry.runExclusive(() => runPerStmt(entry, sql, 'EXPLAIN FORMAT=JSON'))
}

/** 实际计划：EXPLAIN ANALYZE（执行语句本体；写语句照常生效）——8.0.18+。 */
export async function actualPlan(entry, sql) {
  const version = entry.serverVersion ?? entry.impl?.serverVersion
  if (!supportsAnalyze(version)) {
    throw new Error(`MySQL ${version || '未知版本'} 不支持 EXPLAIN ANALYZE（需 8.0.18+）；请使用预估计划。`)
  }
  return entry.runExclusive(() => runPerStmt(entry, sql, 'EXPLAIN ANALYZE'))
}

/** db_plan 工具输出：预估=JSON 缩进树；实际=原始 analyze 文本树。 */
export function docsToText(docs, actual) {
  if (actual) return docs.join('\n\n')
  return docs.map((doc) => {
    try { return JSON.stringify(JSON.parse(doc), null, 2) } catch { return doc }
  }).join('\n\n')
}
