// PositionContext × ScopeMap × Catalog × 关键字组 → 内部候选（title/subtitle/kind）。
// 同步列直接入列；目录未热的表列产出 pending（index.js 决定等待/重触发）。

import { match } from '../joincond.js'
import { familyOfEngine } from '../engines.js'
import { SNIPPETS } from './dialect-data.js'

const KIND_ZH = {
  table: '表', view: '视图', matview: '物化视图', proc: '存储过程', func: '函数',
  tvf: '返回集合函数', sequence: '序列', cte: 'CTE', derived: '派生表',
}
const lower = (s) => String(s ?? '').toLowerCase()

export function normalizeKind(kind) {
  if (kind === 'matview') return 'view'
  if (kind === 'sequence') return 'seq'
  if (kind === 'tvf') return 'func'
  return kind
}

function columnSubtitle(c, entry) {
  if (entry?.kind === 'cte') return 'CTE 列'
  const type = String(c.type_name ?? '')
  const len = c.max_length > 0 ? `(${c.max_length > 8000 ? 'MAX' : c.max_length})` : ''
  const head = `${type}${len}` || '列'
  const nullable = c.is_nullable ? 'NULL' : 'NOT NULL'
  return `${head} · ${nullable}${c.is_identity ? ' · IDENTITY' : ''}${c.is_primary_key ? ' · PK' : ''}`
}

/** 异步列落定后的候选（index.js explicit 等待路径复用）。 */
export function columnCandidates(entry, cols, prefix) {
  const out = []
  const seen = new Set()
  for (const c of cols ?? []) {
    const name = c?.name
    if (!name || seen.has(lower(name)) || !match(name, prefix)) continue
    seen.add(lower(name))
    out.push({ title: name, subtitle: columnSubtitle(c, entry), kind: 'column', rankBoost: 30 })
  }
  return out
}

export function mergeCandidates(...lists) {
  const out = []
  const seen = new Set()
  for (const list of lists) {
    for (const c of list ?? []) {
      const key = String(c.title ?? '').toUpperCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push(c)
    }
  }
  return out
}

export function buildCandidates({ ctx, scope, catalog, dialect, engine }) {
  const list = []
  const seen = new Set()
  const pending = []
  const pendingKeys = new Set()
  const prefix = ctx.prefix ?? ''

  const push = (c) => {
    const key = String(c.title ?? '').toUpperCase()
    if (!key || seen.has(key)) return
    seen.add(key)
    list.push(c)
  }

  const addObjects = ({ schema = null, updatableOnly = false, plainTitle = false } = {}) => {
    for (const o of catalog?.objects ?? []) {
      if (o.kind !== 'table' && o.kind !== 'view' && o.kind !== 'matview') continue
      if (updatableOnly && o.kind === 'matview') continue
      if (schema && lower(o.schema_name) !== lower(schema)) continue
      // MySQL/ClickHouse/Oracle 树已在库（架构）层，候选名不带前缀；SQLite 同理
      const bare = familyOfEngine(engine) === 'mysql' || familyOfEngine(engine) === 'sqlite'
        || familyOfEngine(engine) === 'clickhouse' || familyOfEngine(engine) === 'oracle'
      const title = plainTitle || bare ? o.name : `${o.schema_name}.${o.name}`
      if (!match(title, prefix)) continue
      const zh = KIND_ZH[o.kind] ?? '表'
      const subtitle = o.schema_name ? `${o.schema_name} · ${zh}` : zh
      push({ title, subtitle, kind: normalizeKind(o.kind), rankBoost: 20 })
    }
  }

  const addCtes = () => {
    for (const e of scope) {
      if (e.role !== 'cte' || !match(e.table, prefix)) continue
      push({
        title: e.table,
        subtitle: e.columnsKnown ? 'CTE · 列清单' : 'CTE',
        kind: 'cte',
        rankBoost: 100,
      })
    }
  }

  const addColumns = (entries) => {
    for (const e of entries) {
      if (!e.columnsKnown || !Array.isArray(e.columnData)) continue
      for (const c of e.columnData) {
        if (!c?.name || !match(c.name, prefix)) continue
        push({ title: c.name, subtitle: columnSubtitle(c, e), kind: 'column', rankBoost: 30 })
      }
    }
  }

  const queueAsync = (entries) => {
    for (const e of entries) {
      if (!e.needsAsync || typeof catalog?.columnsOf !== 'function') continue
      const key = `${lower(e.schema)}.${lower(e.table)}`
      if (pendingKeys.has(key) || pending.length >= 4) continue
      pendingKeys.add(key)
      const promise = Promise.resolve()
        .then(() => catalog.columnsOf(e.schema, e.table))
        .then((cols) => (Array.isArray(cols) ? cols : []))
        .catch(() => [])
      pending.push({ entry: e, promise, key })
    }
  }

  const addFunctions = () => {
    for (const fn of dialect?.functions ?? []) {
      if (!match(fn, prefix)) continue
      push({ title: fn, subtitle: '函数', kind: 'func', rankBoost: 0 })
    }
  }

  const addKeywords = (names) => {
    for (const kw of names ?? []) {
      if (!kw || !match(kw, prefix)) continue
      push({ title: kw, subtitle: '关键字', kind: 'keyword', rankBoost: 0 })
    }
  }

  const addSnippets = () => {
    if (catalog?.features?.snippets === false) return
    const p = lower(prefix)
    if (p.length < 2) return
    for (const s of SNIPPETS[engine] ?? []) {
      if (s.prefix.toLowerCase() !== p) continue
      push({
        title: `${s.prefix}  ${s.description}`,
        subtitle: '片段（Tab 停靠）',
        kind: 'snippet',
        rankBoost: 0,
        snippet: { body: s.body, title: s.description },
      })
    }
  }

  const targetsForSet = () => {
    const upd = scope.filter((e) => e.role === 'update_target')
    if (upd.length) return upd
    return scope.filter((e) => e.role === 'insert_target')
  }

  const operandDefaults = () => addKeywords(['DEFAULT', 'NULL'])
  const allScope = () => scope

  switch (ctx.type) {
    case 'member_access': {
      const q = lower(ctx.qualifier)
      const entry = scope.find((e) => e.alias && lower(e.alias) === q)
        ?? scope.find((e) => lower(e.table) === q)
      if (entry) {
        if (entry.columnsKnown) addColumns([entry])
        else queueAsync([entry])
        break
      }
      const isSchema = (catalog?.objects ?? []).some((o) => lower(o.schema_name) === q)
      if (isSchema) addObjects({ schema: ctx.qualifier, plainTitle: true })
      break
    }
    case 'insert_columns': {
      const targets = ctx.lastAnchor === 'USING'
        ? allScope()
        : scope.filter((e) => e.role === 'insert_target')
      addColumns(targets.length ? targets : allScope())
      queueAsync(targets.length ? targets : allScope())
      if (ctx.lastAnchor !== 'USING') addKeywords(['DEFAULT'])
      break
    }
    case 'from_source':
      addCtes()
      addObjects()
      addKeywords(dialect?.keywordGroups?.afterTable)
      break
    case 'dml_target':
      addObjects({ updatableOnly: true })
      addKeywords(dialect?.keywordGroups?.afterDmlTarget)
      break
    case 'select_list':
      addColumns(allScope())
      addFunctions()
      queueAsync(allScope())
      addKeywords(dialect?.keywordGroups?.selectListTail)
      break
    case 'predicate':
      if (ctx.operand) {
        addColumns(allScope())
        addFunctions()
        queueAsync(allScope())
        operandDefaults()
      } else if (ctx.afterOperand) {
        addKeywords(dialect?.keywordGroups?.afterPredicate)
      } else {
        addColumns(allScope())
        addFunctions()
        queueAsync(allScope())
        addKeywords(dialect?.keywordGroups?.afterPredicate)
      }
      break
    case 'group_by':
      addColumns(allScope())
      addFunctions()
      queueAsync(allScope())
      addKeywords(dialect?.keywordGroups?.afterGroup)
      break
    case 'order_by':
      addColumns(allScope())
      addFunctions()
      queueAsync(allScope())
      addKeywords(dialect?.keywordGroups?.afterOrder)
      break
    case 'set_value': {
      if (ctx.operand) {
        addFunctions()
        operandDefaults()
      } else if (ctx.afterOperand) {
        addKeywords(dialect?.keywordGroups?.afterSet)
      } else {
        const targets = targetsForSet()
        addColumns(targets)
        queueAsync(targets)
        addKeywords(dialect?.keywordGroups?.afterSet)
      }
      break
    }
    case 'values_list':
      if (ctx.valuesInParen !== false) {
        addFunctions()
        operandDefaults()
      } else {
        addKeywords(dialect?.keywordGroups?.afterValues)
      }
      break
    case 'limit_clause':
      addKeywords(dialect?.keywordGroups?.afterLimit)
      break
    case 'stmt_start':
      addObjects()
      addKeywords(dialect?.keywordGroups?.stmtStart)
      addSnippets()
      break
    default:
      addObjects()
      addCtes()
      addColumns(allScope())
      addFunctions()
      queueAsync(allScope())
      addKeywords(dialect?.keywordList)
      break
  }

  return { list, pending }
}
