// 语句窗口 → ScopeMap：FROM/JOIN/USING、UPDATE/INSERT/DELETE 目标、CTE、派生表。
// 已知近似（方案 §3.3）：子查询与外表混在同一语句窗口（多建议不错杀）；
// 无列清单的 CTE/派生表不做 SELECT 列表推导。

import { isWordToken, equalsWord } from './scan.js'

const upper = (t) => (t?.text ?? '').toUpperCase()
const lower = (s) => String(s ?? '').toLowerCase()
const SOURCE_SKIP = new Set(['ONLY', 'LATERAL'])

export function resolveScope({ tokens, stmtStart, stmtEnd, catalog, dialect }) {
  const sig = []
  let hasWith = false
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.from < stmtStart || t.from >= stmtEnd || t.type === 'comment' || t.type === 'string') continue
    sig.push(t)
    if (!hasWith && t.text.length === 4 && (t.type === 'word' || t.type === 'quoted')
      && (t.text.charCodeAt(0) | 32) === 119 && equalsWord(t, 'WITH')) hasWith = true
  }
  const reserved = dialect?.reserved ?? new Set()
  const objects = catalog?.objects ?? []
  const entries = []

  const objectFor = (table, schema) => {
    const t = lower(table)
    return objects.find((o) => lower(o.name) === t
      && (!schema || lower(o.schema_name) === lower(schema))) ?? null
  }

  const matchParen = (openIdx) => {
    const depth = sig[openIdx]?.depth
    for (let i = openIdx + 1; i < sig.length; i++) {
      if (sig[i].type === 'punct' && sig[i].text === ')' && sig[i].depth === depth) return i
    }
    return -1
  }

  const readName = (i) => {
    if (!isWordToken(sig[i])) return null
    const segs = [sig[i]]
    let j = i + 1
    while (j + 1 < sig.length
      && sig[j].type === 'punct' && sig[j].text === '.'
      && isWordToken(sig[j + 1])) {
      segs.push(sig[j + 1])
      j += 2
    }
    // 正在输入的限定名（`FROM db.`）：不是完整表源，避免挡住 schema 点链
    if (sig[j]?.type === 'punct' && sig[j].text === '.') return null
    return {
      segs,
      next: j,
      table: segs[segs.length - 1].text,
      schema: segs.length > 1 ? segs[segs.length - 2].text : null,
      from: segs[0].from,
      to: segs[segs.length - 1].to,
    }
  }

  const readAlias = (i) => {
    let j = i
    if (isWordToken(sig[j]) && upper(sig[j]) === 'AS') j++
    if (!isWordToken(sig[j])) return { alias: null, next: i }
    if (sig[j].type === 'word' && reserved.has(upper(sig[j]))) return { alias: null, next: i }
    return { alias: sig[j].text, next: j + 1 }
  }

  const columnState = (schemaName, table) => {
    if (!schemaName || typeof catalog?.peekColumns !== 'function') {
      return { columnsKnown: false, columns: null, columnData: null, needsAsync: false }
    }
    let cols
    try { cols = catalog.peekColumns(schemaName, table) } catch { cols = undefined }
    if (Array.isArray(cols)) {
      return {
        columnsKnown: true,
        columns: new Set(cols.map((c) => lower(c.name))),
        columnData: cols,
        needsAsync: false,
      }
    }
    const canFetch = !!objectFor(table, schemaName) && typeof catalog?.columnsOf === 'function'
      && catalog?.connected !== false
    return { columnsKnown: false, columns: null, columnData: null, needsAsync: canFetch }
  }

  const addTable = (ref, role) => {
    const obj = objectFor(ref.table, ref.schema)
    const schema = ref.schema ?? obj?.schema_name ?? null
    const cs = columnState(schema, ref.table)
    entries.push({
      role,
      alias: ref.alias ?? null,
      table: ref.table,
      schema,
      kind: obj?.kind ?? 'table',
      ...cs,
      from: ref.from,
      to: ref.to,
    })
  }

  const parseSource = (i, role, tableFunction = true) => {
    while (isWordToken(sig[i]) && SOURCE_SKIP.has(upper(sig[i]))) i++
    if (i >= sig.length) return i
    if (sig[i].type === 'punct' && sig[i].text === '(') {
      const close = matchParen(i)
      if (close < 0) return i + 1
      const al = readAlias(close + 1)
      if (al.alias) {
        entries.push({
          role: 'derived', alias: al.alias, table: al.alias, schema: null, kind: 'derived',
          columnsKnown: false, columns: null, columnData: null, needsAsync: false,
          from: sig[i].from, to: sig[close].to,
        })
      }
      return al.alias ? al.next : close + 1
    }
    const ref = readName(i)
    if (!ref) return i + 1
    // FROM 位表函数（generate_series(...)）：只登记别名，防止点链误判为 schema。
    // INSERT/UPDATE 目标后的 `(` 是列清单，不是表函数。
    if (tableFunction && sig[ref.next]?.type === 'punct' && sig[ref.next].text === '(') {
      const close = matchParen(ref.next)
      if (close < 0) return ref.next + 1
      const al = readAlias(close + 1)
      if (al.alias) {
        entries.push({
          role: 'derived', alias: al.alias, table: al.alias, schema: null, kind: 'derived',
          columnsKnown: false, columns: null, columnData: null, needsAsync: false,
          from: ref.from, to: sig[close].to,
        })
      }
      return al.alias ? al.next : close + 1
    }
    const al = readAlias(ref.next)
    addTable({ ...ref, alias: al.alias }, role)
    return al.alias ? al.next : ref.next
  }

  // CTE：WITH [RECURSIVE] name [(cols)] AS (body) [, ...]
  const parseCtes = () => {
    for (let i = 0; i < sig.length; i++) {
      if (!isWordToken(sig[i]) || upper(sig[i]) !== 'WITH') continue
      let j = i + 1
      if (isWordToken(sig[j]) && upper(sig[j]) === 'RECURSIVE') j++
      for (;;) {
        const nameTok = sig[j]
        if (!isWordToken(nameTok)) break
        j++
        let columnData = null
        if (sig[j]?.type === 'punct' && sig[j].text === '(') {
          const close = matchParen(j)
          if (close < 0) break
          columnData = sig.slice(j + 1, close)
            .filter((t) => isWordToken(t))
            .map((t) => ({ name: t.text }))
          j = close + 1
        }
        if (!isWordToken(sig[j]) || upper(sig[j]) !== 'AS') break
        j++
        if (!(sig[j]?.type === 'punct' && sig[j].text === '(')) break
        const close = matchParen(j)
        if (close < 0) break
        entries.push({
          role: 'cte', alias: null, table: nameTok.text, schema: null, kind: 'cte',
          columnsKnown: !!columnData,
          columns: columnData ? new Set(columnData.map((c) => lower(c.name))) : null,
          columnData,
          needsAsync: false,
          from: nameTok.from, to: sig[close].to,
        })
        j = close + 1
        if (!(sig[j]?.type === 'punct' && sig[j].text === ',')) break
        j++
      }
    }
  }

  if (hasWith) parseCtes()

  for (let i = 0; i < sig.length; i++) {
    const t = sig[i]
    if (t.type !== 'word' && t.type !== 'quoted') continue
    const c0 = t.text.charCodeAt(0) | 32
    if (c0 !== 102 && c0 !== 106 && c0 !== 117 && c0 !== 105) continue
    const isFrom = c0 === 102 && equalsWord(t, 'FROM')
    const isJoin = c0 === 106 && equalsWord(t, 'JOIN')
    const isUsing = c0 === 117 && equalsWord(t, 'USING')
    const isUpdate = c0 === 117 && equalsWord(t, 'UPDATE')
    const isInsert = c0 === 105 && equalsWord(t, 'INSERT')
    if (!isFrom && !isJoin && !isUsing && !isUpdate && !isInsert) continue
    const w = isFrom ? 'FROM' : isJoin ? 'JOIN' : isUsing ? 'USING' : isUpdate ? 'UPDATE' : 'INSERT'

    if (w === 'FROM' || w === 'JOIN' || w === 'USING') {
      if (w === 'USING' && sig[i + 1]?.type === 'punct' && sig[i + 1].text === '(') continue
      const p = i > 0 ? sig[i - 1] : null
      const role = w === 'FROM' && p && isWordToken(p) && upper(p) === 'DELETE' ? 'delete_target' : 'from'
      let j = parseSource(i + 1, role)
      while (sig[j]?.type === 'punct' && sig[j].text === ',') {
        j = parseSource(j + 1, role)
      }
      continue
    }

    if (w === 'UPDATE') {
      const p1 = i > 0 ? sig[i - 1] : null
      const p2 = i > 1 ? sig[i - 2] : null
      // MySQL ON DUPLICATE KEY UPDATE / PG ON CONFLICT ... DO UPDATE SET：
      // UPDATE 后是 SET，不存在更新目标表
      const inDupKey = p1 && isWordToken(p1) && ['KEY', 'DO'].includes(upper(p1))
        || p2 && isWordToken(p2) && upper(p2) === 'DUPLICATE'
        || isWordToken(sig[i + 1]) && upper(sig[i + 1]) === 'SET'
      if (inDupKey) continue
      let j = parseSource(i + 1, 'update_target', false)
      while (sig[j]?.type === 'punct' && sig[j].text === ',') {
        j = parseSource(j + 1, 'update_target', false)
      }
      continue
    }

    if (w === 'INSERT') {
      let j = i + 1
      let into = -1
      for (let k = 0; k < 6 && j < sig.length; k++, j++) {
        if (isWordToken(sig[j]) && upper(sig[j]) === 'INTO') { into = j; break }
      }
      if (into < 0) continue
      parseSource(into + 1, 'insert_target', false)
    }
  }

  return entries
}
