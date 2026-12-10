// 悬停卡片：LegacySQL SqlHoverModel / SqlHoverPopup 的 Web 移植。
// 悬停词 → 变量/列/表/视图/过程/函数卡片；目录元数据走 peek 同步出卡，
// 缺料由 hoverMetadataRefresh 异步补拉后由调用方就地重渲染（不设加载态）。

import { parseAt, scopeFromTree, MAX_TREE_DOC } from './treescope.js'

const KIND_ZH = {
  table: '表', view: '视图', proc: '存储过程', func: '函数', tvf: '表值函数',
  synonym: '同义词', cte: 'CTE', derived: '派生表', values: 'VALUES',
  column: '列', variable: '变量', alias: '表别名',
}
function kindZh(kind) { return KIND_ZH[kind] ?? '对象' }

// ── 悬停词定位（LegacySQL IsTokenChar + 括号名） ──

const TOKEN_RE = /[\p{L}\p{N}_@#$\[\]]/u
function isTokenChar(ch) { return !!ch && TOKEN_RE.test(ch) }

function skipString(text, i) {
  let j = i + 1
  while (j < text.length) {
    if (text[j] === "'") {
      if (text[j + 1] === "'") { j += 2; continue }
      return j
    }
    j++
  }
  return text.length
}
function skipLineComment(text, i) {
  let j = i
  while (j < text.length && text[j] !== '\n' && text[j] !== '\r') j++
  return j
}
function skipBlockComment(text, i) {
  let depth = 1
  let j = i + 2
  while (j < text.length && depth > 0) {
    if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; continue }
    if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; continue }
    j++
  }
  return j
}

/** 光标是否落在字符串/注释内（LegacySQL InsideStringOrComment 同口径）。 */
export function insideStringOrComment(text, pos) {
  let i = 0
  while (i <= pos && i < text.length) {
    const ch = text[i]
    if (ch === "'") {
      const end = skipString(text, i)
      if (pos >= i && pos <= end) return true
      i = end + 1
      continue
    }
    if (ch === '-' && text[i + 1] === '-') {
      const end = skipLineComment(text, i)
      if (pos >= i && pos <= end) return true
      i = end + 1
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = skipBlockComment(text, i)
      if (pos >= i && pos <= end) return true
      i = end + 1
      continue
    }
    i++
  }
  return false
}

/** pos 所在（或右括号紧邻）的括号名 [a b] 跨度；不在括号名内 → null。 */
function bracketSpanAt(text, pos) {
  let open = -1
  let i = 0
  while (i <= pos && i < text.length) {
    const ch = text[i]
    if (ch === "'") { i = skipString(text, i) + 1; continue }
    if (ch === '-' && text[i + 1] === '-') { i = skipLineComment(text, i) + 1; continue }
    if (ch === '/' && text[i + 1] === '*') { i = skipBlockComment(text, i) + 1; continue }
    if (ch === '[') open = i
    else if (ch === ']') {
      if (text[i + 1] === ']') { i += 2; continue }   // ]] 转义
      open = -1
    }
    i++
  }
  if (open < 0) return null
  for (let j = open + 1; j < text.length; j++) {
    if (text[j] === ']') {
      if (text[j + 1] === ']') { j++; continue }
      return { text: text.slice(open, j + 1), start: open, end: j + 1 }
    }
  }
  return null
}

function tokenAt(text, pos) {
  if (pos >= text.length) pos = text.length - 1   // 文档末尾偏移回退（LegacySQL 同）
  if (pos < 0) return null
  const br = bracketSpanAt(text, pos) ?? bracketSpanAt(text, Math.max(0, pos - 1))
  if (br) return br
  if (!isTokenChar(text[pos])) {
    if (pos > 0 && isTokenChar(text[pos - 1])) pos--
    else return null
  }
  let s = pos
  while (s > 0 && isTokenChar(text[s - 1])) s--
  let e = pos + 1
  while (e < text.length && isTokenChar(text[e])) e++
  return { text: text.slice(s, e), start: s, end: e }
}

/** 紧邻 token 前的限定词（t.col 的 t；支持括号名与点两侧空白）。 */
function qualifierAt(text, tokenStart) {
  let i = tokenStart - 1
  while (i >= 0 && /\s/.test(text[i])) i--
  if (i < 0 || text[i] !== '.') return null
  i--
  while (i >= 0 && /\s/.test(text[i])) i--
  if (i < 0) return null
  if (text[i] === ']') return bracketSpanAt(text, i)
  if (!isTokenChar(text[i])) return null
  const end = i + 1
  while (i >= 0 && isTokenChar(text[i])) i--
  return { text: text.slice(i + 1, end), start: i + 1, end }
}

function unbracket(s) {
  let x = String(s ?? '')
  if (x.startsWith('[') && x.endsWith(']')) x = x.slice(1, -1)
  return x.replace(/]]/g, ']')
}

// ── 卡片模型 ──

function isSameDb(db, catalog) {
  if (!db) return true
  const cur = catalog?.database
  if (!cur) return true
  return String(db).toLowerCase() === String(cur).toLowerCase()
}
function sameName(a, b) { return String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase() }

function findCatalog(catalog, schema, name) {
  const objs = catalog?.objects ?? []
  const nl = String(name ?? '').toLowerCase()
  if (!nl) return null
  if (schema !== null && schema !== undefined) {
    const sl = String(schema).toLowerCase()
    return objs.find((o) => o.name.toLowerCase() === nl && String(o.schema_name ?? '').toLowerCase() === sl) ?? null
  }
  return objs.find((o) => o.name.toLowerCase() === nl) ?? null
}
function catalogTarget(obj) {
  return { schema: obj.schema_name ?? null, table: obj.name, kind: obj.kind, db: null }
}
function findInScope(scope, name) {
  const lower = String(name ?? '').toLowerCase()
  if (!lower) return null
  return scope?.tables?.find((t) => String(t.alias ?? '').toLowerCase() === lower)
    ?? scope?.tables?.find((t) => String(t.table ?? '').toLowerCase() === lower)
    ?? null
}
function scopeOf(text, pos) {
  const info = parseAt(text, pos)
  return info ? scopeFromTree(info) : null
}

function columnType(col) {
  if (col?.type) return String(col.type)
  const t = col?.type_name ?? ''
  if (!t) return '—'
  const len = Number(col.max_length)
  if (/^(n?varchar|n?char|varbinary|binary)$/i.test(t) && len > 0) {
    return `${t}(${len > 8000 ? 'max' : len})`
  }
  return t
}
function trimDefault(def) {
  let s = String(def ?? '').trim()
  for (;;) {
    if (!s.startsWith('(') || !s.endsWith(')')) break
    let depth = 0
    let whole = true
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++
      else if (s[i] === ')') {
        depth--
        if (depth === 0 && i !== s.length - 1) { whole = false; break }
      }
    }
    if (!whole || depth !== 0) break
    s = s.slice(1, -1).trim()
  }
  return s.length > 40 ? s.slice(0, 39) + '…' : s
}
function truncateText(s, n) { return s.length > n ? s.slice(0, n - 1) + '…' : s }
function fmtInt(n) {
  const v = Number(n)
  return Number.isFinite(v) ? v.toLocaleString('en-US') : String(n)
}
function insertFieldAfter(rows, label, row) {
  const i = rows.findIndex((r) => r.kind === 'field' && r.label === label)
  if (i < 0) rows.push(row)
  else rows.splice(i + 1, 0, row)
}

function findDeclaredType(text, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${esc}\\s+([A-Za-z_][A-Za-z0-9_]*(?:\\s*\\([^)]*\\))?)`, 'g')
  let m
  while ((m = re.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 300), m.index)
    const semi = before.lastIndexOf(';')
    if (before.toLowerCase().lastIndexOf('declare') > semi) {
      return m[1].replace(/\s+/g, ' ').trim()
    }
  }
  return null
}

/** 派生表/CTE/VALUES 引用卡片。 */
function setCard(hit, tok) {
  const label = hit.kind === 'cte' ? 'CTE' : hit.kind === 'derived' ? '派生表' : 'VALUES'
  const rows = []
  if (hit.columns?.length) rows.push({ kind: 'field', label: '列', value: hit.columns.join(', ') })
  return {
    kind: hit.kind,
    title: hit.alias ?? hit.table,
    subtitle: label,
    rows,
    start: tok.start, end: tok.end,
    db: null, schema: null, table: hit.table, need: {},
  }
}

/** 限定位成员：qualifier.col → 列卡片。 */
function memberCard(catalog, target, name, tok) {
  if (['cte', 'derived', 'values'].includes(target.kind)) {
    const cols = target.columns ?? []
    const col = cols.find((c) => String(c).toLowerCase() === name.toLowerCase())
    if (!col) return null
    const label = target.kind === 'cte' ? 'CTE' : target.kind === 'derived' ? '派生表' : 'VALUES'
    return {
      kind: 'column',
      title: `${target.alias ?? target.table}.${col}`,
      subtitle: '列',
      sub: `${label} · 类型未知`,
      rows: [],
      start: tok.start, end: tok.end,
      db: null, schema: null, table: target.table, need: {},
    }
  }
  // FROM 未带架构（FROM t m）时按目录名解析架构——缓存键依赖架构，不能用空架构直查
  const obj = findCatalog(catalog, target.schema, target.table)
    ?? (target.schema == null ? findCatalog(catalog, null, target.table) : null)
  const schema = target.schema ?? obj?.schema_name ?? null
  const sameDb = isSameDb(target.db, catalog)
  const cols = catalog?.peekColumns?.(schema, target.table)
  if (cols === undefined) {
    // 未缓存：踢一次拉取，本次不出卡（避免误报列名）
    if (sameDb && catalog?.connected !== false) {
      Promise.resolve(catalog?.columnsOf?.(schema, target.table)).catch(() => {})
    }
    return null
  }
  const col = (cols ?? []).find((c) => c.name.toLowerCase() === name.toLowerCase())
  if (!col) return null
  const rows = [
    { kind: 'field', label: '类型', value: columnType(col) },
    { kind: 'field', label: '可空', value: col.is_nullable ? 'NULL' : 'NOT NULL' },
  ]
  if (col.default_definition) rows.push({ kind: 'field', label: '默认', value: trimDefault(col.default_definition) })
  if (col.remarks) rows.push({ kind: 'field', label: '说明', value: String(col.remarks) })
  const badges = [
    col.is_identity ? 'IDENTITY' : null,
    col.is_computed ? '计算列' : null,
    col.is_primary_key ? '主键' : null,
  ].filter(Boolean)
  if (badges.length) rows.push({ kind: 'note', text: badges.join(' · ') })
  return {
    kind: 'column',
    title: `${schema ? schema + '.' : ''}${target.table}.${col.name}`,
    subtitle: '列',
    sub: target.alias && target.alias !== target.table
      ? `别名 ${target.alias} → ${schema ? schema + '.' : ''}${target.table}`
      : null,
    rows,
    start: tok.start, end: tok.end,
    db: target.db ?? null, schema, table: target.table, need: {},
  }
}

function appendForeignKeys(card, fks, schema, table) {
  const own = []
  const inc = []
  for (const fk of fks) {
    if (sameName(fk.schema_name, schema) && sameName(fk.table_name, table)) own.push(fk)
    else if (sameName(fk.ref_schema_name, schema) && sameName(fk.ref_table_name, table)) inc.push(fk)
  }
  if (!own.length && !inc.length) return
  card.rows.push({ kind: 'section', text: `外键（${own.length + inc.length}）` })
  const rows = [
    ...own.map((fk) => ({
      dir: 'out',
      text: `${fk.column_name} → ${fk.ref_schema_name}.${fk.ref_table_name}.${fk.ref_column_name}`,
    })),
    ...inc.map((fk) => ({
      dir: 'in',
      text: `${fk.ref_column_name} ← ${fk.schema_name}.${fk.table_name}.${fk.column_name}`,
    })),
  ]
  for (const r of rows.slice(0, 3)) card.rows.push({ kind: 'fk', dir: r.dir, text: r.text })
  if (rows.length > 3) card.rows.push({ kind: 'note', text: `…另有 ${rows.length - 3} 个外键` })
}

/** 帧内同名 CTE 解析：FROM c x（NamedTable 记 table=c）的成员位落到 CTE 定义列。 */
function resolveScopeTarget(scope, hit) {
  if (hit && hit.kind === 'table' && !hit.schema) {
    const cte = (scope?.tables ?? []).find((t) => t.kind === 'cte' && t.table.toLowerCase() === hit.table.toLowerCase())
    if (cte) return { ...cte, alias: hit.alias }
  }
  return hit
}

/** 无受限定的列名：在帧内各表已缓存列中找（命中即列卡片）。 */
function findScopeColumn(catalog, scope, name, tok) {
  const lower = name.toLowerCase()
  for (const t of scope?.tables ?? []) {
    if (['cte', 'derived', 'values'].includes(t.kind)) {
      if ((t.columns ?? []).some((c) => String(c).toLowerCase() === lower)) return memberCard(catalog, t, name, tok)
      continue
    }
    const obj = findCatalog(catalog, t.schema, t.table) ?? findCatalog(catalog, null, t.table)
    const cols = catalog?.peekColumns?.(t.schema ?? obj?.schema_name ?? null, t.table)
    if (cols?.some((c) => c.name.toLowerCase() === lower)) return memberCard(catalog, t, name, tok)
  }
  return null
}

/** 表/视图/过程/函数对象卡片（含别名入口）。 */
function objectCard(catalog, o, tok, { viaAlias = false } = {}) {
  const kind = o.kind ?? 'table'
  const schema = o.schema ?? null
  const table = o.table
  const sameDb = isSameDb(o.db, catalog)
  const connected = catalog?.connected !== false
  const schemaTable = `${schema ? schema + '.' : ''}${table}`
  const card = {
    kind: viaAlias ? 'alias' : 'object',
    title: viaAlias ? o.alias : schemaTable,
    subtitle: viaAlias ? '表别名' : kindZh(kind),
    sub: viaAlias
      ? `${o.alias} → ${schemaTable}`
      : (o.alias && o.alias !== table ? `别名 ${o.alias}` : null),
    rows: [],
    start: tok.start, end: tok.end,
    db: o.db ?? null, schema, table, objectName: table, objectKind: kind,
    need: {},
  }

  if (kind === 'proc' || kind === 'func' || kind === 'tvf') {
    const ps = catalog?.peekParameters?.(schema, table)
    if (ps === undefined) {
      if (sameDb && connected) card.need.parameters = true
      return card
    }
    const params = (ps ?? []).filter((p) => !p.ret)
    const ret = (ps ?? []).find((p) => p.ret)
    card.rows.push({ kind: 'field', label: '参数', value: String(params.length) })
    if (params.length) {
      card.rows.push({ kind: 'section', text: '参数' })
      for (const p of params.slice(0, 16)) {
        card.rows.push({ kind: 'code', text: `${p.name} ${p.type ?? ''}${p.out ? ' OUT' : ''}`.trim() })
      }
      if (params.length > 16) card.rows.push({ kind: 'note', text: `…另有 ${params.length - 16} 个参数` })
    }
    if (ret?.type) card.rows.push({ kind: 'field', label: '返回', value: ret.type })
    return card
  }

  if (kind === 'synonym') {
    card.rows.push({ kind: 'hint', text: '同义词（目标对象未展开）' })
    return card
  }

  // 表/视图：列数 → 行数估算 → 主键 → 列 → 外键
  let cols = o.columnsKnown ? o.columns : catalog?.peekColumns?.(schema, table)
  if (cols === undefined) {
    if (sameDb && connected) {
      card.need.columns = true
      if (kind === 'table' && catalog?.peekRowEstimate?.(schema, table) === undefined) card.need.rowEstimate = true
      if (catalog?.peekForeignKeys?.() === undefined) card.need.foreignKeys = true
    }
    return card
  }
  cols = cols ?? []
  card.rows.push({ kind: 'field', label: '列数', value: String(cols.length) })
  if (kind === 'table') {
    const n = catalog?.peekRowEstimate?.(schema, table)
    if (n === undefined) {
      if (sameDb && connected) card.need.rowEstimate = true
    } else if (n !== null && Number.isFinite(Number(n))) {
      insertFieldAfter(card.rows, '列数', { kind: 'field', label: '行数', value: `${fmtInt(n)}（估算）` })
    }
  }
  const pk = cols.filter((c) => c.is_primary_key).map((c) => c.name)
  if (pk.length) card.rows.push({ kind: 'field', label: '主键', value: pk.join(', ') })
  if (cols.length) {
    card.rows.push({ kind: 'section', text: '列' })
    for (const c of cols.slice(0, 80)) {
      card.rows.push({
        kind: 'column',
        name: c.name,
        type: columnType(c),
        pk: !!c.is_primary_key,
        identity: !!c.is_identity,
        computed: !!c.is_computed,
        remark: c.remarks ? truncateText(String(c.remarks), 30) : null,
      })
    }
    if (cols.length > 80) card.rows.push({ kind: 'note', text: `…另有 ${cols.length - 80} 列` })
  }
  const fks = catalog?.peekForeignKeys?.()
  if (fks === undefined) {
    if (sameDb && connected) card.need.foreignKeys = true
  } else {
    appendForeignKeys(card, fks, schema, table)
  }
  return card
}

/**
 * 悬停位置 → 卡片（null=无信息）。全部同步（只读 peek 缓存），
 * 缺料标志放在 card.need，由 hoverMetadataRefresh 异步补齐。
 */
export function buildHoverCard(text, pos, catalog) {
  if (!text || text.length > MAX_TREE_DOC || pos < 0 || pos > text.length) return null
  if (insideStringOrComment(text, pos)) return null
  const tok = tokenAt(text, pos)
  if (!tok?.text) return null
  const name = unbracket(tok.text)
  if (!name) return null

  // 变量：@x（@@系统变量不出卡）
  if (name.startsWith('@') && !name.startsWith('@@')) {
    const type = findDeclaredType(text, name)
    if (!type) return null
    return {
      kind: 'variable',
      title: name,
      subtitle: '变量',
      rows: [{ kind: 'code', text: `DECLARE ${name} ${type}` }],
      start: tok.start, end: tok.end,
      db: null, schema: null, table: null, need: {},
    }
  }

  const scope = scopeOf(text, Math.min(tok.start + 1, text.length))
  const q = qualifierAt(text, tok.start)

  if (q) {
    const qname = unbracket(q.text)
    if (!qname) return null
    const q2 = qualifierAt(text, q.start)   // 三段 db.schema.table 的库段
    const dbPart = q2 ? unbracket(q2.text) : null
    const target = resolveScopeTarget(scope, findInScope(scope, qname))
    if (target) return memberCard(catalog, target, name, tok)
    // qualifier 当 schema 段（dbo.tbl 的 tbl）——带出帧内别名/跨库段
    const asSchema = findCatalog(catalog, qname, name)
    if (asSchema) {
      const obj = catalogTarget(asSchema)
      if (dbPart) obj.db = dbPart
      const inScope = (scope?.tables ?? []).find((t) =>
        t.table.toLowerCase() === obj.table.toLowerCase()
        && String(t.schema ?? 'dbo').toLowerCase() === String(obj.schema ?? 'dbo').toLowerCase())
      if (inScope?.alias) obj.alias = inScope.alias
      return objectCard(catalog, obj, tok)
    }
    // qualifier 当表名直查（t.col，t 不在 FROM 里）
    const asTable = findCatalog(catalog, null, qname)
    if (asTable && !['proc', 'func'].includes(asTable.kind)) {
      return memberCard(catalog, catalogTarget(asTable), name, tok)
    }
    return null
  }

  const hit = findInScope(scope, name)
  if (hit) {
    if (['cte', 'derived', 'values'].includes(hit.kind)) return setCard(hit, tok)
    const obj = findCatalog(catalog, hit.schema, hit.table) ?? findCatalog(catalog, null, hit.table)
    const viaAlias = !!hit.alias && hit.alias !== hit.table && hit.alias.toLowerCase() === name.toLowerCase()
    return objectCard(catalog, {
      schema: hit.schema ?? obj?.schema_name ?? null,
      table: hit.table,
      kind: obj?.kind ?? hit.kind,
      db: hit.db ?? null,
      alias: hit.alias,
    }, tok, { viaAlias })
  }
  const obj = findCatalog(catalog, null, name)
  if (obj) return objectCard(catalog, catalogTarget(obj), tok)
  return findScopeColumn(catalog, scope, name, tok)
}

/** 卡片缺料 → 异步拉取（Promise.all）；无缺料返回 null。 */
export function hoverMetadataRefresh(card, catalog) {
  const need = card?.need
  if (!need || !catalog) return null
  const jobs = []
  if (need.columns && catalog.columnsOf) jobs.push(catalog.columnsOf(card.schema, card.table))
  if (need.parameters && catalog.parametersOf) jobs.push(catalog.parametersOf(card.schema, card.objectName))
  if (need.foreignKeys && catalog.foreignKeysOf) jobs.push(catalog.foreignKeysOf())
  if (need.rowEstimate && catalog.rowEstimateOf) jobs.push(catalog.rowEstimateOf(card.schema, card.table))
  if (!jobs.length) return null
  return Promise.all(jobs.map((p) => Promise.resolve(p).catch(() => {})))
}

// ── 卡片 DOM（SqlHoverPopup 同结构：头/分隔线/滚动体） ──

function el(tag, cls, text) {
  const d = document.createElement(tag)
  if (cls) d.className = cls
  if (text != null) d.textContent = text
  return d
}

function renderRow(r) {
  switch (r.kind) {
    case 'field': {
      const d = el('div', 'dbw-hover-field')
      d.appendChild(el('span', 'dbw-hover-flabel', r.label))
      d.appendChild(el('span', 'dbw-hover-fval', r.value))
      return d
    }
    case 'section': return el('div', 'dbw-hover-section', r.text)
    case 'column': {
      const d = el('div', 'dbw-hover-col')
      const name = el('span', 'dbw-hover-cname')
      name.appendChild(document.createTextNode(r.name))
      if (r.pk) name.appendChild(el('span', 'dbw-hover-badge dbw-hover-badge-pk', 'PK'))
      if (r.identity) name.appendChild(el('span', 'dbw-hover-badge', 'IDENTITY'))
      if (r.computed) name.appendChild(el('span', 'dbw-hover-badge', '计算列'))
      d.appendChild(name)
      d.appendChild(el('span', 'dbw-hover-ctype', r.type ?? ''))
      d.appendChild(el('span', 'dbw-hover-cremark', r.remark ?? ''))
      return d
    }
    case 'fk': {
      const d = el('div', 'dbw-hover-fk')
      d.appendChild(el('span', 'dbw-hover-fkarrow', r.dir === 'in' ? '←' : '→'))
      d.appendChild(el('span', 'dbw-hover-fktext', r.text))
      return d
    }
    case 'note': return el('div', 'dbw-hover-note', r.text)
    case 'code': return el('div', 'dbw-hover-code', r.text)
    case 'hint': return el('div', 'dbw-hover-hint', r.text)
    default: return el('div', 'dbw-hover-text', r.text ?? '')
  }
}

/** 渲染卡片；root 传入时清空重建（异步刷新复用同一 DOM 节点）。 */
export function renderHoverCard(card, root) {
  const box = root ?? document.createElement('div')
  box.className = 'dbw-hover-card'
  box.textContent = ''

  const head = el('div', 'dbw-hover-head')
  const titleRow = el('div', 'dbw-hover-titlerow')
  titleRow.appendChild(el('span', 'dbw-hover-title', card.title))
  if (card.subtitle) titleRow.appendChild(el('span', 'dbw-hover-pill', card.subtitle))
  head.appendChild(titleRow)
  if (card.sub) head.appendChild(el('div', 'dbw-hover-subrest', card.sub))
  box.appendChild(head)
  box.appendChild(el('div', 'dbw-hover-rule'))

  const body = el('div', 'dbw-hover-body')
  for (const r of card.rows ?? []) body.appendChild(renderRow(r))
  box.appendChild(body)
  return box
}

/** 纯文本（测试/兜底）。 */
export function hoverCardText(card) {
  if (!card) return ''
  const out = [`${card.title}${card.subtitle ? `（${card.subtitle}）` : ''}`]
  if (card.sub) out.push(card.sub)
  for (const r of card.rows ?? []) {
    if (r.kind === 'field') out.push(`${r.label}: ${r.value}`)
    else if (r.kind === 'column') out.push([r.name, r.type, r.remark].filter(Boolean).join('  '))
    else if (r.kind === 'fk') out.push(`${r.dir === 'in' ? '←' : '→'} ${r.text}`)
    else if (r.text) out.push(r.text)
  }
  return out.join('\n')
}
