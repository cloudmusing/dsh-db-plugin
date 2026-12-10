// Oracle 语句切分：SQL 分号；PL/SQL 块按 BEGIN/IF/LOOP/CASE 栈配对，块内分号不切；
// 独立一行 `/` 也是终止符（SQL*Plus 习惯）；q'[...]'/nq'{...}' 按自定义定界符整体跳过。
// 包/包体（CREATE ... PACKAGE [BODY]）内部结构无法靠 END 配对可靠界定——只认 `/` 或文末。

export function isPlsqlStatement(stmt) {
  const s = String(stmt ?? '').trim()
  if (/^(BEGIN|DECLARE)\b/i.test(s)) return true
  return /^CREATE\s+(OR\s+REPLACE\s+)?(EDITIONABLE\s+|NONEDITIONABLE\s+)?(PROCEDURE|FUNCTION|TRIGGER|PACKAGE|TYPE)\b/i.test(s)
}

function readWord(text, i) {
  let j = i + 1
  while (j < text.length && /[A-Za-z0-9_$#]/.test(text[j])) j++
  return { word: text.slice(i, j).toUpperCase(), end: j }
}

function skipQQuote(text, i) {
  // i 指向 q/Q（可能前面是 N/n）；返回结束下标；不是 q 引号返回 -1
  let qPos = i
  if ((text[i] === 'n' || text[i] === 'N') && (text[i + 1] === 'q' || text[i + 1] === 'Q')) qPos = i + 1
  if ((text[qPos] !== 'q' && text[qPos] !== 'Q') || text[qPos + 1] !== "'") return -1
  const open = text[qPos + 2]
  if (!open) return text.length
  const close = open === '[' ? ']' : open === '{' ? '}' : open === '(' ? ')' : open === '<' ? '>' : open
  const end = text.indexOf(close + "'", qPos + 3)
  return end < 0 ? text.length : end + 2
}

function skipQuoted(text, i, quote) {
  let j = i + 1
  while (j < text.length) {
    if (text[j] === quote) {
      if (text[j + 1] === quote) { j += 2; continue }
      return j + 1
    }
    j++
  }
  return j
}

export function splitStatementsOracle(sql) {
  const text = String(sql ?? '')
  const out = []
  const n = text.length
  let i = 0
  let start = 0
  let lineStart = true
  let stack = []
  let prevEnd = false
  let packageLike = false

  const push = (end) => {
    let seg = text.slice(start, end).trim()
    seg = seg.replace(/\/\s*$/, '').trim()
    if (seg) out.push(seg)
  }

  while (i < n) {
    const c = text[i]

    if (c === '\n') { lineStart = true; i++; continue }
    if (lineStart && (c === ' ' || c === '\t' || c === '\r')) { i++; continue }

    if (lineStart && c === '/' && (i + 1 >= n || /[\s]/.test(text[i + 1]))) {
      push(i)
      while (i < n && text[i] !== '\n') i++
      start = i
      stack = []
      prevEnd = false
      packageLike = false
      continue
    }
    lineStart = false

    if (c === '-' && text[i + 1] === '-') { while (i < n && text[i] !== '\n') i++; continue }
    if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (c === "'") { i = skipQuoted(text, i, "'"); continue }
    if (c === '"') { i = skipQuoted(text, i, '"'); continue }
    if (c === 'q' || c === 'Q' || c === 'n' || c === 'N') {
      const qEnd = skipQQuote(text, i)
      if (qEnd >= 0) { i = qEnd; continue }
    }

    if (/[A-Za-z_]/.test(c)) {
      const { word, end } = readWord(text, i)
      if (word === 'END') {
        const top = stack[stack.length - 1]
        if (top === 'IF' || top === 'LOOP' || top === 'CASE') stack.pop()
        else if (top === 'BEGIN') stack.pop()
        prevEnd = true
      } else if (prevEnd && (word === 'IF' || word === 'LOOP' || word === 'CASE' || word === 'WHILE')) {
        prevEnd = false
      } else {
        prevEnd = false
        if (word === 'BEGIN' || word === 'IF' || word === 'LOOP' || word === 'CASE') stack.push(word)
        if (word === 'PACKAGE' || word === 'TYPE') {
          const head = text.slice(start, end).toUpperCase()
          if (/^\s*CREATE\s+(OR\s+REPLACE\s+)?(EDITIONABLE\s+|NONEDITIONABLE\s+)?(PACKAGE|TYPE)\b/.test(head)) packageLike = true
        }
      }
      i = end
      continue
    }

    if (c === ';') {
      if (stack.length === 0 && !packageLike) {
        push(i)
        start = i + 1
        prevEnd = false
      }
      i++
      continue
    }
    i++
  }
  push(n)
  return out
}

/** 交给 OCI 的语句：PL/SQL 块补回结尾分号，普通 SQL 去掉尾分号。 */
export function normalizeOracleStatement(stmt) {
  let text = String(stmt ?? '').trim()
  if (isPlsqlStatement(text)) {
    if (!text.endsWith(';')) text += ';'
    return text
  }
  return text.replace(/;\s*$/, '')
}
