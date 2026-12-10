// 光标 → PositionContext：token 倒扫找最近子句锚词；点链/引号/操作数位在同一层判定。
// 坐标全部为窗口内坐标，index.js 在返回值上平移到文档坐标。

import { depthAt, equalsWord } from './scan.js'

const PRED_CONNECT = new Set(['AND', 'OR', 'NOT', 'BETWEEN', 'LIKE', 'ILIKE', 'IN', 'IS', 'EXISTS', 'ANY', 'ALL', 'SOME'])
const STMT_WORDS = new Set(['BEGIN', 'COMMIT', 'ROLLBACK', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'SHOW', 'DESCRIBE', 'USE', 'EXPLAIN'])
const SUBQUERY_HEADS = new Set(['FROM', 'JOIN', 'IN', 'EXISTS', 'AS', 'USING', 'UNION', 'ALL'])

const upper = (t) => (t?.text ?? '').toUpperCase()
const isWord = (t) => t?.type === 'word' || t?.type === 'quoted'

function prevSig(sig, idx) {
  for (let i = idx - 1; i >= 0; i--) if (sig[i].type !== 'comment') return i
  return -1
}
function nextSig(sig, idx) {
  for (let i = idx + 1; i < sig.length; i++) if (sig[i].type !== 'comment') return i
  return -1
}

function literalAt(tokens, pos) {
  let lo = 0
  let hi = tokens.length - 1
  let idx = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (tokens[mid].from < pos) { idx = mid; lo = mid + 1 }
    else hi = mid - 1
  }
  if (idx < 0) return false
  const t = tokens[idx]
  if (t.type !== 'string' && t.type !== 'comment') return false
  return pos < t.to || (t.unterminated && pos === t.to)
}

function findInsertColumns(sig, pos) {
  for (let i = 0; i < sig.length; i++) {
    if (sig[i].from >= pos) break
    if (!isWord(sig[i]) || upper(sig[i]) !== 'INSERT') continue
    const depth = sig[i].depth
    let j = nextSig(sig, i)
    let into = -1
    for (let k = 0; k < 6 && j >= 0; k++, j = nextSig(sig, j)) {
      if (sig[j].depth !== depth) break
      if (isWord(sig[j]) && upper(sig[j]) === 'INTO') { into = j; break }
    }
    if (into < 0) continue
    j = nextSig(sig, into)
    if (j < 0 || !isWord(sig[j]) || sig[j].depth !== depth) continue
    j = nextSig(sig, j)
    while (j >= 0 && sig[j].type === 'punct' && sig[j].text === '.' && sig[j].depth === depth) {
      const seg = nextSig(sig, j)
      if (seg < 0 || !isWord(sig[seg])) { j = -1; break }
      j = nextSig(sig, seg)
    }
    if (j < 0 || sig[j].type !== 'punct' || sig[j].text !== '(' || sig[j].depth !== depth) continue
    const open = sig[j]
    const close = sig.find((t, k) => k > j && t.type === 'punct' && t.text === ')' && t.depth === depth)
    if (close ? open.from < pos && pos <= close.from : open.from < pos) return { lastAnchor: 'INTO' }
  }
  return null
}

function usingIsJoinColumn(sig, idx) {
  const depth = sig[idx].depth
  for (let i = idx - 1; i >= 0; i--) {
    if (sig[i].depth !== depth || !isWord(sig[i])) continue
    const w = upper(sig[i])
    if (w === 'JOIN') return true
    if (w === 'FROM' || w === 'DELETE') return false
  }
  return false
}

function findUsingColumns(sig, pos) {
  for (let i = 0; i < sig.length; i++) {
    if (sig[i].from >= pos) break
    if (!isWord(sig[i]) || upper(sig[i]) !== 'USING') continue
    if (!usingIsJoinColumn(sig, i)) continue
    const openIdx = nextSig(sig, i)
    const open = sig[openIdx]
    if (!open || open.type !== 'punct' || open.text !== '(' || open.depth !== sig[i].depth) continue
    const close = sig.find((t, k) => k > openIdx && t.type === 'punct' && t.text === ')' && t.depth === open.depth)
    if (close ? open.from < pos && pos <= close.from : open.from < pos) return { lastAnchor: 'USING' }
  }
  return null
}

function findAnchor(sig, startIdx, depth) {
  const atDepth = (t) => depth == null || t.depth === depth
  for (let i = startIdx; i >= 0; i--) {
    const t = sig[i]
    if (!atDepth(t) || !isWord(t)) continue
    const w = upper(t)
    if (w === 'BY') {
      const p = prevSig(sig, i)
      if (p >= 0 && atDepth(sig[p]) && isWord(sig[p])) {
        const pw = upper(sig[p])
        if (pw === 'GROUP') return { anchor: 'GROUP BY', type: 'group_by' }
        if (pw === 'ORDER') return { anchor: 'ORDER BY', type: 'order_by' }
      }
      continue
    }
    if (w === 'FROM') {
      const p = prevSig(sig, i)
      const del = p >= 0 && atDepth(sig[p]) && upper(sig[p]) === 'DELETE'
      return { anchor: del ? 'DELETE FROM' : 'FROM', type: 'from_source' }
    }
    if (w === 'JOIN') return { anchor: 'JOIN', type: 'from_source' }
    if (w === 'USING') return { anchor: 'USING', type: 'from_source' }
    if (w === 'INTO') {
      for (let k = i - 1, n = 0; k >= 0 && n < 5; k--, n++) {
        if (!atDepth(sig[k]) || !isWord(sig[k])) continue
        const kw = upper(sig[k])
        if (kw === 'INSERT') return { anchor: 'INTO', type: 'dml_target' }
        if (kw === 'SELECT') return { anchor: 'INTO', type: 'select_list' }
      }
      return { anchor: 'INTO', type: 'dml_target' }
    }
    if (w === 'UPDATE') {
      // MySQL `ON DUPLICATE KEY UPDATE` / PG `DO UPDATE SET`：赋值列位，不是 DML 目标位
      const p1 = prevSig(sig, i)
      const p2 = p1 >= 0 ? prevSig(sig, p1) : -1
      const dup = (p1 >= 0 && isWord(sig[p1]) && ['KEY', 'DO'].includes(upper(sig[p1])))
        || (p2 >= 0 && isWord(sig[p2]) && upper(sig[p2]) === 'DUPLICATE')
      return { anchor: 'UPDATE', type: dup ? 'set_value' : 'dml_target' }
    }
    if (w === 'INSERT') return { anchor: 'INSERT', type: 'dml_target' }
    if (w === 'SET') return { anchor: 'SET', type: 'set_value' }
    if (w === 'VALUES') return { anchor: 'VALUES', type: 'values_list' }
    if (w === 'SELECT') return { anchor: 'SELECT', type: 'select_list' }
    if (w === 'RETURNING') return { anchor: 'RETURNING', type: 'select_list' }
    if (w === 'WITH' || w === 'RECURSIVE') return { anchor: w, type: 'stmt_start' }
    if (w === 'WHERE' || w === 'HAVING' || w === 'ON' || w === 'AND' || w === 'OR') {
      return { anchor: w, type: 'predicate' }
    }
    if (w === 'GROUP') return { anchor: 'GROUP', type: 'group_by' }
    if (w === 'ORDER') return { anchor: 'ORDER', type: 'order_by' }
    if (w === 'LIMIT' || w === 'OFFSET') return { anchor: w, type: 'limit_clause' }
    if (w === 'UNION' || w === 'INTERSECT' || w === 'EXCEPT') return { anchor: w, type: 'stmt_start' }
    if (w === 'DELETE') return { anchor: 'DELETE', type: 'dml_target' }
    if (STMT_WORDS.has(w)) return { anchor: w, type: 'stmt_start' }
  }
  return null
}

function subqueryStart(sig, startIdx) {
  const p = startIdx
  if (p < 0 || sig[p].type !== 'punct' || sig[p].text !== '(') return false
  const b = prevSig(sig, p)
  if (b < 0 || !isWord(sig[b])) return false
  const head = upper(sig[b])
  if (!SUBQUERY_HEADS.has(head)) return false
  // IN/ANY/ALL/SOME 后多是值列表（IN (1, 2)）：只有紧跟 SELECT/WITH 才当子查询
  if (['IN', 'ANY', 'ALL', 'SOME'].includes(head)) {
    const after = nextSig(sig, p)
    return after >= 0 && isWord(sig[after]) && ['SELECT', 'WITH'].includes(upper(sig[after]))
  }
  return true
}

function valuesInParen(sig, anchorIdx, pos) {
  const depth = sig[anchorIdx].depth
  for (let i = anchorIdx + 1; i < sig.length; i++) {
    const t = sig[i]
    if (t.depth !== depth) continue
    if (t.type === 'punct' && t.text === '(') {
      const close = sig.find((x, k) => k > i && x.type === 'punct' && x.text === ')' && x.depth === depth)
      if (close ? t.from < pos && pos <= close.from : t.from < pos) return true
      if (t.from >= pos) break
    }
    if (isWord(t) && upper(t) === 'SELECT') break
  }
  return false
}

/** 检测光标位置。tokens 为窗口 token（scan.tokenize 产出）。 */
export function detectContext({ text, tokens, pos, stmtStart, stmtEnd }) {
  const base = {
    type: 'generic', from: pos, prefix: '', qualifier: null, lastAnchor: '',
    stmtStart, stmtEnd, inLiteral: false, predTail: false, operand: false, afterOperand: false,
  }
  if (literalAt(tokens, pos)) return { ...base, inLiteral: true }

  const sig = []
  let hasInsert = false
  let hasUsing = false
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.from < stmtStart || t.from >= stmtEnd || t.type === 'comment') continue
    sig.push(t)
    if (t.type === 'word' || t.type === 'quoted') {
      const c0 = t.text.charCodeAt(0) | 32
      if (c0 === 105 && !hasInsert && equalsWord(t, 'INSERT')) hasInsert = true
      else if (c0 === 117 && !hasUsing && equalsWord(t, 'USING')) hasUsing = true
    }
  }
  let curIdx = -1
  for (let i = 0; i < sig.length; i++) {
    if (sig[i].from < pos && pos <= sig[i].to) curIdx = i
    if (sig[i].from >= pos) break
  }
  const cur = curIdx >= 0 ? sig[curIdx] : null

  let prefix = ''
  let from = pos
  let replaceTo
  let prefixIdx = -1
  if (cur && isWord(cur)) {
    prefixIdx = curIdx
    if (cur.type === 'quoted') {
      const innerStart = cur.from + 1
      const innerEnd = cur.unterminated ? cur.to : cur.to - 1
      if (pos <= innerEnd) {
        prefix = text.slice(innerStart, pos)
        from = innerStart
      } else {
        prefix = cur.text
        from = cur.from
      }
      replaceTo = cur.to
    } else {
      prefix = text.slice(cur.from, pos)
      from = cur.from
      if (pos < cur.to) replaceTo = cur.to
    }
  }

  const beforePrefix = prefixIdx >= 0 ? prevSig(sig, prefixIdx) : prevSig(sig, sig.length)
  const lastBefore = (() => {
    for (let i = sig.length - 1; i >= 0; i--) if (sig[i].to <= pos) return i
    return -1
  })()

  // 点链：a. / schema. / \`a\`.
  let qualifier = null
  let member = false
  if (prefixIdx >= 0 && beforePrefix >= 0 && sig[beforePrefix].type === 'punct' && sig[beforePrefix].text === '.') {
    const q = prevSig(sig, beforePrefix)
    if (q >= 0 && isWord(sig[q])) { qualifier = sig[q].text; member = true }
  } else if (prefixIdx < 0 && lastBefore >= 0 && sig[lastBefore].type === 'punct' && sig[lastBefore].text === '.') {
    const q = prevSig(sig, lastBefore)
    if (q >= 0 && isWord(sig[q])) { qualifier = sig[q].text; member = true; from = pos }
  }

  // 操作数位：前一 token 是运算符/左括号/逗号/连接词；字面量之后是「已完成操作数」位。
  const db = prefixIdx >= 0 ? prevSig(sig, prefixIdx) : lastBefore
  const pt = db >= 0 ? sig[db] : null
  let operand = false
  let afterOperand = false
  if (pt) {
    if (pt.type === 'op') operand = true
    else if (pt.type === 'punct' && (pt.text === '(' || pt.text === ',')) operand = true
    else if (pt.type === 'string' || pt.type === 'number') afterOperand = true
    else if (pt.type === 'punct' && pt.text === ')') afterOperand = true
    else if (isWord(pt)) {
      const w = upper(pt)
      if (PRED_CONNECT.has(w)) operand = true
      else if (!['SET', 'WHERE', 'HAVING', 'ON', 'SELECT', 'FROM', 'JOIN', 'UPDATE', 'INSERT',
        'INTO', 'VALUES', 'BY', 'AS', 'LIMIT', 'OFFSET', 'RETURNING', 'WITH', 'UNION',
        'INTERSECT', 'EXCEPT', 'DELETE'].includes(w)) afterOperand = true
    }
  }

  const ctx = { ...base, prefix, from, replaceTo, qualifier, inLiteral: false, operand, afterOperand, predTail: operand }

  if (member) {
    return { ...ctx, type: 'member_access', lastAnchor: '.' }
  }

  const insertCols = hasInsert ? findInsertColumns(sig, pos) : null
  if (insertCols) return { ...ctx, type: 'insert_columns', lastAnchor: insertCols.lastAnchor }
  const usingCols = hasUsing ? findUsingColumns(sig, pos) : null
  if (usingCols) return { ...ctx, type: 'insert_columns', lastAnchor: usingCols.lastAnchor }

  const depth = depthAt(tokens, pos)
  const startIdx = prefixIdx >= 0 ? prevSig(sig, prefixIdx) : lastBefore
  let found = findAnchor(sig, startIdx, depth)
  if (!found) {
    if (subqueryStart(sig, startIdx)) found = { anchor: '(', type: 'stmt_start' }
    else found = findAnchor(sig, startIdx, null)
  }

  if (found) {
    ctx.type = found.type
    ctx.lastAnchor = found.anchor
    const target = found.anchor.split(/\s+/).pop()
    let anchorIdx = -1
    for (let i = startIdx; i >= 0; i--) {
      if (isWord(sig[i]) && upper(sig[i]) === target) { anchorIdx = i; break }
    }
    if (found.type === 'values_list') ctx.valuesInParen = anchorIdx >= 0 ? valuesInParen(sig, anchorIdx, pos) : false
    // SET 同层逗号 = 下一赋值列（不是操作数）：`SET a = 1, |` 应出列/关键字而非函数
    if (found.type === 'set_value' && anchorIdx >= 0
      && pt?.type === 'punct' && pt.text === ',' && pt.depth === sig[anchorIdx].depth) {
      ctx.operand = false
      ctx.afterOperand = false
      ctx.predTail = false
    }
    return ctx
  }

  const anyCode = sig.some((t) => t.from >= stmtStart && t.to <= pos && t !== cur)
  ctx.type = anyCode ? 'generic' : 'stmt_start'
  return ctx
}
