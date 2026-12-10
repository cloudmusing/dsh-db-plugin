// SQLite 语句切分：单引号（'' 转义）、双引号/反引号/方括号标识符、-- 与 /* */ 注释、分号。
// node:sqlite 的 prepare 只接受单条语句——整批必须先切分。

export function splitStatementsSqlite(sql) {
  const text = String(sql ?? '')
  const out = []
  const n = text.length
  let i = 0
  let start = 0

  const push = (end) => {
    const seg = text.slice(start, end).trim()
    if (seg) out.push(seg)
  }
  const skipQuoted = (quote, doubled, backslash = false) => {
    i++
    while (i < n) {
      const c = text[i]
      if (backslash && c === '\\') { i += 2; continue }
      if (c === quote) {
        if (doubled && text[i + 1] === quote) { i += 2; continue }
        i++
        return
      }
      i++
    }
  }

  while (i < n) {
    const c = text[i]
    if (c === '-' && text[i + 1] === '-') { while (i < n && text[i] !== '\n') i++; continue }
    if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (c === "'") { skipQuoted("'", true); continue }
    if (c === '"') { skipQuoted('"', true); continue }
    if (c === '`') { skipQuoted('`', true); continue }
    if (c === '[') {
      i++
      while (i < n && text[i] !== ']') i++
      i++
      continue
    }
    if (c === ';') { push(i); i++; start = i; continue }
    i++
  }
  push(n)
  return out
}
