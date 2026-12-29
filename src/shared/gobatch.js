// T-SQL GO 批界切分（GO 是**客户端工具**的批分隔符，服务器不认——原样发过去就是
// Msg 102 “GO”附近有语法错误）。语义对齐 SSMS / sqlcmd / vscode-mssql：
//   · GO 必须独占一行（前后可有空白），可带整数次数（GO 5 = 前一批跑 5 次）与行尾 -- 注释；
//   · 单引号串 '…'（'' 转义）、双引号串/标识符 "…"（QUOTED_IDENTIFIER OFF 时是字符串）、
//     括号名 […]]]、行注释 --、块注释 /* */（T-SQL 可嵌套）里的 GO 都不是批界。
// 返回 [{ text, line }]：line 是该批在**入参文本**里的 1 基起始行——错误行号按它回填成
// 原文行号（面板/工具再叠加选区起始行，口径与 vscode-mssql 一致）。
// 空白批/纯注释批直接丢弃（服务器收到空批什么也不做，SSMS 也不回显）。

const GO_LINE = /^GO(?:\s+(\d+))?$/i
const MAX_REPEAT = 1000   // GO n 次数上限：批量重复是客户端便利功能，防误写 GO 99999999

/** 逐字符标记「代码位」（1=代码，0=字符串/注释/括号名内部）——GO 识别只在代码位上做。 */
function codeMask(sql) {
  const n = sql.length
  const mask = new Uint8Array(n)
  let i = 0
  while (i < n) {
    const c = sql[i]
    if (c === '-' && sql[i + 1] === '-') {          // 行注释：整段到行尾（换行本身仍是代码位）
      i += 2
      while (i < n && sql[i] !== '\n') i++
      continue
    }
    if (c === '/' && sql[i + 1] === '*') {          // 块注释：T-SQL 支持嵌套
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2 }
        else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2 }
        else i++
      }
      continue
    }
    if (c === "'" || c === '"') {                   // 单/双引号串：'' 与 "" 都是转义
      const quote = c
      i++
      while (i < n) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) i += 2
          else { i++; break }
        } else i++
      }
      continue
    }
    if (c === '[') {                                // 括号名：]] 转义
      i++
      while (i < n) {
        if (sql[i] === ']') {
          if (sql[i + 1] === ']') i += 2
          else { i++; break }
        } else i++
      }
      continue
    }
    mask[i] = 1
    i++
  }
  return mask
}

/** 区间内是否含代码位上的非空白字符（纯注释/纯空白批视为空批）。 */
function hasCode(sql, mask, from, to) {
  for (let i = from; i < to; i++) {
    if (mask[i] && !/\s/.test(sql[i])) return true
  }
  return false
}

/**
 * 按 GO 切批。
 * @param {string} sql
 * @returns {{ text: string, line: number }[]}
 */
export function splitGoBatches(sql) {
  const text = String(sql ?? '')
  if (!text.trim()) return []
  const mask = codeMask(text)
  const n = text.length
  const out = []
  let batchStart = 0
  let batchLine = 1
  let lineNo = 1
  let lineStart = 0

  const pushBatch = (from, to, line, repeat = 1) => {
    if (!hasCode(text, mask, from, to)) return
    const body = text.slice(from, to)
    const times = Math.max(1, Math.min(MAX_REPEAT, Number(repeat) || 1))
    for (let k = 0; k < times; k++) out.push({ text: body, line })
  }

  while (lineStart <= n) {
    let lineEnd = text.indexOf('\n', lineStart)
    if (lineEnd < 0) lineEnd = n
    // 该行的纯代码投影（注释/串内容被抹掉）：`GO -- x` → "GO "，`SELECT 'GO'` → "SELECT "
    let proj = ''
    for (let i = lineStart; i < lineEnd; i++) if (mask[i]) proj += text[i]
    const m = GO_LINE.exec(proj.trim())
    if (m) {
      pushBatch(batchStart, lineStart, batchLine, m[1] ? Number(m[1]) : 1)
      batchStart = lineEnd < n ? lineEnd + 1 : n
      batchLine = lineNo + 1
    }
    if (lineEnd >= n) break
    lineStart = lineEnd + 1
    lineNo++
  }
  pushBatch(batchStart, n, batchLine)
  return out
}

/** 文本里是否真的按 GO 切出了多个批（面板/工具提示用）。 */
export function hasGoBatches(sql) {
  const text = String(sql ?? '')
  if (!/\bGO\b/i.test(text)) return false   // 廉价预筛：绝大多数脚本连 GO 字样都没有
  return splitGoBatches(text).length > 1
}
