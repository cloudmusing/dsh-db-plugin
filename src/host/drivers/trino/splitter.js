// Trino 语句切分：单引号（''）/双引号标识符、-- 与 /* */ 注释、分号。

export function splitStatementsTrino(sql) {
  const text = String(sql ?? '')
  const out = []
  const n = text.length
  let i = 0
  let start = 0
  const push = (end) => {
    const seg = text.slice(start, end).trim()
    if (seg) out.push(seg)
  }
  const skipQuoted = (quote) => {
    i++
    while (i < n) {
      if (text[i] === quote) {
        if (text[i + 1] === quote) { i += 2; continue }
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
    if (c === "'" || c === '"') { skipQuoted(c); continue }
    if (c === ';') { push(i); i++; start = i; continue }
    i++
  }
  push(n)
  return out
}
