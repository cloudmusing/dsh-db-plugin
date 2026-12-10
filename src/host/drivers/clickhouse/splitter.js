// ClickHouse 语句切分：-- / # / 块注释，单双引号与反引号、反斜杠转义。

export function splitStatementsClickhouse(sql) {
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
      const c = text[i]
      if (c === '\\') { i += 2; continue }
      if (c === quote) {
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
    if (c === '#') { while (i < n && text[i] !== '\n') i++; continue }
    if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (c === "'" || c === '"' || c === '`') { skipQuoted(c); continue }
    if (c === ';') { push(i); i++; start = i; continue }
    i++
  }
  push(n)
  return out
}
