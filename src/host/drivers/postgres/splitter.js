// PostgreSQL 语句切分器：pg-cursor 走扩展协议（Parse/Bind/Describe/Execute），一条游标只容一条
// 语句（"cannot insert multiple commands into a prepared statement"）——整篇执行前必须客户端切分。
// 词法边界（方案 §2.4）：$$ 与 $tag$ 块串（嵌套以同 tag 闭合）、E'' 反斜杠转义串、U&'' Unicode 串、
// '' 普通串与 "" 标识符（均带双写转义）、-- 与 /* */ 注释；';' 为语句界。
// 歧义保守口径：$ 后无合法 tag 闭合（如 $1 占位、a$b 标识符）按普通字符处理，不整段吞。

/** 普通单引号串：'' 转义；standard_conforming_strings=off 时反斜杠也转义。 */
function skipString(sql, i, backslashEscapes = false) {
  const n = sql.length
  i++
  while (i < n) {
    if (backslashEscapes && sql[i] === '\\') { i += 2; continue }
    if (sql[i] === "'") {
      if (sql[i + 1] === "'") i += 2
      else return i + 1
    } else i++
  }
  return n
}

/** PG E'' 串：反斜杠转义存在（\' 不闭串）；'' 转义同在。i 指向 E。 */
function skipEString(sql, i) {
  const n = sql.length
  i += 2
  while (i < n) {
    if (sql[i] === '\\') { i += 2; continue }
    if (sql[i] === "'") {
      if (sql[i + 1] === "'") i += 2
      else return i + 1
    } else i++
  }
  return n
}

/** 双引号标识符："" 转义。 */
function skipQuotedIdent(sql, i) {
  const n = sql.length
  i++
  while (i < n) {
    if (sql[i] === '"') {
      if (sql[i + 1] === '"') i += 2
      else return i + 1
    } else i++
  }
  return n
}

const DOLLAR_TAG = /^\$[A-Za-z_][A-Za-z_0-9]*\$|^\$\$/
const PG_IDENT_PART = /[A-Za-z0-9_$\u0080-\uffff]/
const PG_IDENT_START = /[A-Za-z_\u0080-\uffff]/

function followsIdentifier(text, end) {
  let start = end - 1
  while (start >= 0 && PG_IDENT_PART.test(text[start])) start--
  return start + 1 < end && PG_IDENT_START.test(text[start + 1])
}

/** 段内是否有代码：剥掉注释/空白后还有内容（含字符串/块串）即算——纯注释段不产语句。 */
function hasCode(seg) {
  let i = 0
  const n = seg.length
  while (i < n) {
    const c = seg[i]
    if (c === '-' && seg[i + 1] === '-') { while (i < n && seg[i] !== '\n' && seg[i] !== '\r') i++; continue }
    if (c === '/' && seg[i + 1] === '*') {
      i += 2
      while (i < n && !(seg[i] === '*' && seg[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (!/\s/.test(c)) return true   // 字符串/块串/任意非空白都算代码
    i++
  }
  return false
}

/**
 * 按语句界切分（去空白/纯注释段；空结果剔除）。保守兜底：任何未闭合构造都吞到串尾——
 *宁可整段一条（服务器报错），绝不把一条语句劈成两半。
 * @param {string} sql
 * @returns {string[]}
 */
export function splitStatements(sql, { standardConformingStrings = true } = {}) {
  const text = String(sql ?? '')
  const out = []
  const n = text.length
  let i = 0
  let start = 0
  const push = (end) => {
    const seg = text.slice(start, end).trim()
    if (seg && hasCode(seg)) out.push(seg)
  }
  while (i < n) {
    const c = text[i]
    if (c === '-' && text[i + 1] === '-') { while (i < n && text[i] !== '\n' && text[i] !== '\r') i++; continue }
    if (c === '/' && text[i + 1] === '*') {
      let depth = 1; i += 2
      while (i < n && depth > 0) {
        if (text[i] === '/' && text[i + 1] === '*') { depth++; i += 2 }
        else if (text[i] === '*' && text[i + 1] === '/') { depth--; i += 2 }
        else i++
      }
      continue
    }
    if (c === "'") { i = skipString(text, i, !standardConformingStrings); continue }
    if (c === '"') { i = skipQuotedIdent(text, i); continue }
    const tokenStart = i === 0 || !PG_IDENT_PART.test(text[i - 1])
    if (tokenStart && (c === 'e' || c === 'E') && text[i + 1] === "'") { i = skipEString(text, i); continue }
    if (tokenStart && (c === 'u' || c === 'U') && text[i + 1] === '&' && text[i + 2] === "'") { i = skipString(text, i + 2); continue }
    if (c === '$') {
      const m = DOLLAR_TAG.exec(text.slice(i))
      const followsIdent = followsIdentifier(text, i)
      if (m && !followsIdent) {
        const end = text.indexOf(m[0], i + m[0].length)
        i = end < 0 ? n : end + m[0].length
        continue
      }
      i++   // $1 占位符 / 标识符内 $ —— 普通字符
      continue
    }
    if (c === ';') {
      push(i)
      i++
      start = i
      continue
    }
    i++
  }
  push(n)
  return out
}
