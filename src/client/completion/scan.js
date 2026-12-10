// 方言词法（统一补全）：注释/字符串/引用标识符/美元引号/分号/括号深度。
// 只处理语句窗口，不扫全文；上下文检测与作用域解析共用同一套 token 判定。

const OP_CHARS = '=<>!~|&^+-*/%:?#'
const OP_MASK = new Uint8Array(128)
for (let k = 0; k < OP_CHARS.length; k++) OP_MASK[OP_CHARS.charCodeAt(k)] = 1
const isOpCode = (c) => c < 128 && OP_MASK[c] === 1

/** 无分配大小写不敏感关键字比较（热路径：避免每个词 toUpperCase 生成临时串）。 */
export function equalsWord(t, word) {
  const s = t?.text
  if (s == null || s.length !== word.length) return false
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i)
    if (c >= 97 && c <= 122) c -= 32
    if (c !== word.charCodeAt(i)) return false
  }
  return true
}

// 逐字符判定用 charCode（热路径：512KB 窗口 ~16 万 token，正则 test 是主要开销）
const isWsCode = (c) => c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12 || c === 160
const isDigitCode = (c) => c >= 48 && c <= 57
const isWordStartCode = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
  || c === 95 || c === 64 || c === 36 || c >= 128
const isWordCode = (c) => isWordStartCode(c) || isDigitCode(c)
const isHexCode = (c) => isDigitCode(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)

/** 词法窗口文本。config 见 dialects/{mysql,postgres}.js。 */
export function tokenize(text, config = {}) {
  const cfg = {
    lineComments: ['--'],
    hashComments: false,
    dashCommentNeedsSpace: false,
    nestedBlockComments: false,
    backslashEscapes: false,
    doubleQuote: 'string',   // 'string' | 'ident'
    backtick: false,
    dollarQuoted: false,
    ...config,
  }
  const tokens = []
  const n = text.length
  let i = 0

  const push = (type, from, to, value, extra) => {
    const t = { type, text: value, from, to, depth: 0 }
    if (extra) Object.assign(t, extra)
    tokens.push(t)
  }

  const readQuoted = (start, quote, type, doubled) => {
    let j = start + 1
    let value = ''
    let closed = false
    while (j < n) {
      const c = text[j]
      if (c === '\\' && cfg.backslashEscapes && quote === "'") { value += c + (text[j + 1] ?? ''); j += 2; continue }
      if (c === quote) {
        if (doubled && text[j + 1] === quote) { value += quote; j += 2; continue }
        closed = true
        j++
        break
      }
      value += c
      j++
    }
    push(type, start, j, value, { unterminated: !closed })
    return j
  }

  const readDollar = (start) => {
    const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(start, Math.min(n, start + 64)))
    if (!m) return -1
    const delim = m[0]
    const body = start + delim.length
    const close = text.indexOf(delim, body)
    const end = close < 0 ? n : close + delim.length
    push('string', start, end, text.slice(body, close < 0 ? n : close), { unterminated: close < 0, dollar: delim })
    return end
  }

  while (i < n) {
    const code = text.charCodeAt(i)
    if (isWsCode(code)) { i++; continue }
    const c = text[i]
    const next = text[i + 1]

    // 行注释
    if (cfg.hashComments && code === 35) {
      const nl = text.indexOf('\n', i + 1)
      const end = nl < 0 ? n : nl
      push('comment', i, end, text.slice(i + 1, end), { unterminated: nl < 0 })
      i = end
      continue
    }
    if (code === 45 && next === '-') {
      const after = text[i + 2]
      const isComment = !cfg.dashCommentNeedsSpace || after == null || isWsCode(after.charCodeAt(0)) || after < ' '
      if (isComment) {
        const nl = text.indexOf('\n', i + 2)
        const end = nl < 0 ? n : nl
        push('comment', i, end, text.slice(i + 2, end), { unterminated: nl < 0 })
        i = end
        continue
      }
    }

    // 块注释
    if (code === 47 && next === '*') {
      let j = i + 2
      let depth = 1
      let closed = false
      while (j < n) {
        if (cfg.nestedBlockComments && text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; continue }
        if (text[j] === '*' && text[j + 1] === '/') {
          depth--
          j += 2
          if (depth === 0) { closed = true; break }
          continue
        }
        j++
      }
      push('comment', i, j, text.slice(i + 2, closed ? j - 2 : j), { unterminated: !closed })
      i = j
      continue
    }

    // 字符串 / 引用标识符
    if (code === 39) { i = readQuoted(i, "'", 'string', true); continue }
    if (code === 34) { i = readQuoted(i, '"', cfg.doubleQuote === 'ident' ? 'quoted' : 'string', true); continue }
    if (cfg.backtick && code === 96) { i = readQuoted(i, '`', 'quoted', true); continue }
    if (cfg.dollarQuoted && code === 36) {
      const end = readDollar(i)
      if (end >= 0) { i = end; continue }
    }

    // 数字
    if (isDigitCode(code) || (code === 46 && isDigitCode(text.charCodeAt(i + 1)))) {
      let j = i
      const nextCode = text.charCodeAt(i + 1)
      if (code === 48 && (nextCode === 120 || nextCode === 88)) {
        j += 2
        while (j < n && isHexCode(text.charCodeAt(j))) j++
      } else {
        while (j < n && isDigitCode(text.charCodeAt(j))) j++
        if (text[j] === '.' && isDigitCode(text.charCodeAt(j + 1))) {
          j++
          while (j < n && isDigitCode(text.charCodeAt(j))) j++
        }
        if (text[j] === 'e' || text[j] === 'E') {
          let k = j + 1
          if (text[k] === '+' || text[k] === '-') k++
          if (isDigitCode(text.charCodeAt(k))) {
            j = k
            while (j < n && isDigitCode(text.charCodeAt(j))) j++
          }
        }
      }
      push('number', i, j, text.slice(i, j))
      i = j
      continue
    }

    // 标识符 / 关键字
    if (isWordStartCode(code)) {
      let j = i + 1
      while (j < n && isWordCode(text.charCodeAt(j))) j++
      push('word', i, j, text.slice(i, j))
      i = j
      continue
    }

    if (code === 59 || code === 40 || code === 41 || code === 44 || code === 46) {
      push('punct', i, i + 1, c)
      i++
      continue
    }

    if (isOpCode(code)) {
      let j = i + 1
      while (j < n && isOpCode(text.charCodeAt(j))) j++
      push('op', i, j, text.slice(i, j))
      i = j
      continue
    }

    // 未知字符按单字符标点吞掉，保证扫描前进
    push('punct', i, i + 1, c)
    i++
  }

  // 括号深度（token.depth）——配对下标不再物化（无消费者）
  const stack = []
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]
    if (t.type === 'punct' && t.text === '(') {
      t.depth = stack.length
      stack.push(k)
    } else if (t.type === 'punct' && t.text === ')') {
      t.depth = Math.max(0, stack.length - 1)
      stack.pop()
    } else {
      t.depth = stack.length
    }
  }
  return tokens
}

/** 光标所在语句的窗口边界（窗口内深度 0 的 `;` 切分）。 */
export function statementRangeAt(tokens, pos, windowEnd = 0) {
  let start = 0
  let end = Math.max(windowEnd, tokens.length ? tokens[tokens.length - 1].to : 0)
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type !== 'punct' || t.text !== ';' || t.depth !== 0) continue
    if (t.to <= pos) start = t.to
    else if (t.from >= pos) { end = t.from; break }
  }
  return { start, end }
}

/** pos 处的括号深度（`(` 已计入，`)` 尚未退出）。二分定位光标前最后一个 token。 */
export function depthAt(tokens, pos) {
  let lo = 0
  let hi = tokens.length - 1
  let idx = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (tokens[mid].to <= pos) { idx = mid; lo = mid + 1 }
    else hi = mid - 1
  }
  if (idx < 0) return 0
  const t = tokens[idx]
  return t.type === 'punct' && t.text === '(' ? t.depth + 1 : t.depth
}

export const isWordToken = (t) => t?.type === 'word' || t?.type === 'quoted'
export const isCommentToken = (t) => t?.type === 'comment'
