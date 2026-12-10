// JOIN ON 连接条件补全（移植自 LegacySQL SqlJoinPlanner.cs +
// SqlCompletionEngine AppendJoinConditions/EmitJoinPairs 语义）：
//   ON 条件位按作用域表对外键（复合键 AND 连接）与同名列配对生成整词条件；
//   方向规则＝显示左表在前；成员位（on a.）把已打出的左限定词从插入文本省掉；
//   FK 版按规范化条件文本去重并置顶，同名列版副标题「连接条件（同名列）」。
// 分类扫描（joinOnWordStart/wordBeforeOn/onWordStartBeforeConnective）两通道共用。

import { allowedAt, isTableSourceGate, GATE_AFTER_ON_EXPR } from './keywordgate.js'

const WORD_SEPARATORS = /[_\s.[\]]/g

/** 候选匹配：精确前缀；否则分隔符透明模糊（剥除后连续包含；大小写不敏感）。 */
export function match(name, prefix) {
  if (!prefix) return true
  const p = prefix.startsWith('[') ? prefix.slice(1) : prefix
  if (!name) return false
  if (name.toUpperCase().startsWith(p.toUpperCase())) return true
  return stripSeparators(name).toUpperCase().includes(stripSeparators(p).toUpperCase())
}
function stripSeparators(s) { return (s ?? '').replace(WORD_SEPARATORS, '') }

/** 命中区间（与 match 同口径）：扁平 [from, to]（CM getMatch 口径），供候选标签加粗。 */
export function matchRanges(name, prefix) {
  if (!prefix || !name) return []
  const p = prefix.startsWith('[') ? prefix.slice(1) : prefix
  if (name.toUpperCase().startsWith(p.toUpperCase())) return [0, p.length]
  const sp = stripSeparators(p)
  if (!sp) return []
  const map = []   // 剥除分隔符后的字符 → 原文下标
  let stripped = ''
  for (let i = 0; i < name.length; i++) {
    if (/[_\s.[\]]/.test(name[i])) continue
    stripped += name[i]
    map.push(i)
  }
  const idx = stripped.toUpperCase().indexOf(sp.toUpperCase())
  if (idx < 0) return []
  return [map[idx], map[idx + sp.length - 1] + 1]
}

/** 条件文本规范化（去空白/小写——FK 与同名列去重判据）。 */
export function normalizeCondition(condition) {
  return String(condition ?? '').replace(/\s+/g, '').toLowerCase()
}

// ── 分类扫描（ON 条件位）──

/** 光标（pos=词根起点）前是否为 JOIN ON 条件首位：[空白]ON 紧邻其前且 ON 处于
 * JOIN 表源刚结束位；或紧邻 AND/OR 且处于 ON 谓词区（WHERE 区的 and 不算）。
 * 返回 ON 词起点，非该位返回 -1。 */
export function joinOnWordStart(text, pos) {
  let i = pos - 1
  while (i >= 0 && /\s/.test(text[i])) i--
  const end = i
  while (i >= 0 && /[A-Za-z0-9_]/.test(text[i])) i--
  if (i >= end) return -1
  const w = text.slice(i + 1, end + 1).toUpperCase()
  if (w === 'ON') {
    return isTableSourceGate(allowedAt(text, i + 1)) ? i + 1 : -1
  }
  if (w === 'AND' || w === 'OR') {
    if (allowedAt(text, i + 1) === GATE_AFTER_ON_EXPR) return onWordStartBeforeConnective(text, i + 1)
  }
  return -1
}

const CLAUSE_ANCHORS = new Set([
  'WHERE', 'GROUP', 'ORDER', 'HAVING', 'SELECT', 'FROM', 'JOIN', 'INNER', 'LEFT', 'RIGHT',
  'FULL', 'CROSS', 'OUTER', 'APPLY', 'UNION', 'EXCEPT', 'INTERSECT', 'WHEN', 'THEN', 'ELSE',
  'CASE', 'OPTION', 'SET', 'VALUES',
])

/** ON 谓词区 and/or 位回找本 ON 词起点：逐词回扫，跳字符串字面量（'' 转义）/
 * 块注释/行注释/括号名；撞上其他子句锚词即弃（门已保证 ON 区，防御式）。 */
function onWordStartBeforeConnective(text, from) {
  let i = from - 1
  while (i >= 0) {
    const c = text[i]
    if (/\s/.test(c)) { i--; continue }
    if (c === '/' && i - 1 >= 0 && text[i - 1] === '*') {   // 块注释 */…/* 回跳
      i -= 2
      while (i >= 1 && !(text[i - 1] === '/' && text[i] === '*')) i--
      i -= 2
      continue
    }
    if (c === '-' && i - 1 >= 0 && text[i - 1] === '-') { i -= 2; continue }   // 行注释两杆
    if (c === "'") {   // 字符串 '…'——从闭引号回找配对开引号（'' 转义）
      let j = i - 1
      while (j >= 0) {
        if (text[j] === "'") {
          if (j - 1 >= 0 && text[j - 1] === "'") { j -= 2; continue }
          break
        }
        j--
      }
      i = j - 1
      continue
    }
    if (/[A-Za-z0-9_]/.test(c)) {
      const e = i
      while (i >= 0 && /[A-Za-z0-9_]/.test(text[i])) i--
      if (e + 1 < text.length && text[e + 1] === ']') {   // [on] 括号名内含词——整段跳过
        while (i >= 0 && text[i] !== '[') i--
        i--
        continue
      }
      const w = text.slice(i + 1, e + 1).toUpperCase()
      if (w === 'ON') return i + 1
      if (CLAUSE_ANCHORS.has(w)) return -1
      continue
    }
    i--   // 标点（. = ( ) , 等）
  }
  return -1
}

/** ON 词前紧邻的标识符（刚 JOIN 表源的别名/表名）：跳空白；紧邻 ')' 则配平回跳括号段
 * 并要求其前是 WITH（表提示）再取 WITH 前的词；括号名剥壳（]] 反转义）。
 * null=提取不到（刚 JOIN 表回退作用域末位非 CTE 表）。 */
export function wordBeforeOn(text, onStart) {
  let i = onStart - 1
  while (i >= 0 && /\s/.test(text[i])) i--
  if (i < 0) return null
  if (text[i] === ')') {
    let depth = 0
    let j = i
    while (j >= 0) {
      const c = text[j]
      if (c === ')') depth++
      else if (c === '(') { depth--; if (depth === 0) break }
      j--
    }
    if (j < 0) return null
    i = j - 1
    while (i >= 0 && /\s/.test(text[i])) i--
    const e = i
    while (i >= 0 && /[A-Za-z0-9_]/.test(text[i])) i--
    if (i >= e) return null
    if (text.slice(i + 1, e + 1).toUpperCase() !== 'WITH') return null
    while (i >= 0 && /\s/.test(text[i])) i--
    if (i < 0) return null
  }
  if (text[i] === ']') {
    let j = i - 1
    while (j >= 0 && text[j] !== '[') j--
    return j + 1 < i ? text.slice(j + 1, i).replace(/]]/g, ']') : null
  }
  const end = i
  while (i >= 0 && /[A-Za-z0-9_]/.test(text[i])) i--
  if (i >= end) return null
  return text.slice(i + 1, end + 1)
}

/** 成员位若处于 ON 条件首位（词根整体紧邻 ON / ON 区 AND/OR 后）→ 返回 ON 前紧邻词。 */
export function onConditionHeadAt(text, rootStart) {
  const onAt = joinOnWordStart(text, rootStart)
  return onAt >= 0 ? wordBeforeOn(text, onAt) : null
}

// ── 作用域表回查 ──

const equalName = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase()

/** CTE 定义项（引用项在 treescope 里带 cteRef 标记，不是定义项）。 */
function isCteDef(t) { return t?.kind === 'cte' && !t?.cteRef }

/** CTE 定义项是否被同名引用项代表（引用项带查询里的真别名，定义项不再单独配对）。 */
function isShadowedCteDef(scope, t) {
  if (!isCteDef(t)) return false
  return scope.some((x) => x !== t && !isCteDef(x) && equalName(x.table, t.table))
}

/** 按别名→名回查作用域表（CTE 定义项不参与——引用项在前必先命中）。 */
export function findByAliasOrName(scope, name) {
  if (!scope || !name) return null
  for (const t of scope) if (!isCteDef(t) && equalName(t.alias, name)) return t
  for (const t of scope) if (!isCteDef(t) && equalName(t.table, name)) return t
  return null
}

/** 刚 JOIN 的表：ON 前紧邻词按别名→名回查；提取不到/失配回退作用域最后一个非 CTE 表。 */
function justJoinedTable(ctx, scope) {
  const hit = findByAliasOrName(scope, ctx?.joinOnHead)
  if (hit) return hit
  for (let i = scope.length - 1; i >= 0; i--) if (!isCteDef(scope[i])) return scope[i]
  return null
}

/** 条件显示名：别名优先，无别名用表名/CTE 名。 */
function displayName(t) { return t?.alias || t?.table || '' }

function resolveSchemaByName(catalog, table) {
  const hit = (catalog?.objects ?? []).find((o) => equalName(o.name, table))
  return hit?.schema_name ?? null
}

// ── 外键数据 ──

/** 宿主任外键行（按 object_id + constraint_column_id 排序）→ FK 对象清单。 */
export function groupForeignKeys(rows) {
  const out = []
  let cur = null
  let curId = null
  for (const r of rows ?? []) {
    if (!r) continue
    const id = String(r.object_id ?? '')
    if (id !== curId) {
      cur = {
        name: r.name,
        schema: r.schema_name, table: r.table_name,
        refSchema: r.ref_schema_name, refTable: r.ref_table_name,
        onDelete: r.on_delete, onUpdate: r.on_update,
        disabled: r.is_disabled === 1 || r.is_disabled === true || r.is_disabled === '1',
        pairs: [],
      }
      out.push(cur)
      curId = id
    }
    if (r.column_name && r.ref_column_name) {
      cur.pairs.push({ column: r.column_name, refColumn: r.ref_column_name })
    }
  }
  return out
}

/** 已缓存的外键行：只读缓存、绝不等待（LegacySQL GetForeignKeys 口径）。
 * 未就绪时后台预取（promise 收进 pending，解决值=是否带来候选），宿主就绪后重触发并入。 */
function cachedForeignKeyRows(catalog, pending) {
  const peek = catalog?.peekForeignKeys?.()
  if (peek !== undefined) return peek ?? []
  if (typeof catalog?.foreignKeysOf === 'function') {
    try {
      const p = catalog.foreignKeysOf()
      if (p && typeof p.then === 'function') {
        pending?.push(Promise.resolve(p).then((rows) => !!(rows?.length), () => false))
      }
    } catch { /* 预取失败：同名列版照常，下次击键重试 */ }
  }
  return []
}

// ── 连接条件生成 ──

function columnType(col) {
  if (!col) return ''
  return String(col.type ?? col.type_name ?? '')
}
function typeOf(metas, name) {
  return columnType((metas ?? []).find((c) => equalName(c.name, name)))
}
function condTooltip(lName, lc, lMetas, rName, rc, rMetas) {
  const lt = typeOf(lMetas, lc)
  const rt = typeOf(rMetas, rc)
  return `${lName}.${lc}${lt ? ' : ' + lt : ''}\n${rName}.${rc}${rt ? ' : ' + rt : ''}`
}
function isKeyCol(metas, name) {
  const m = (metas ?? []).find((c) => equalName(c.name, name))
  return !!(m && (m.is_primary_key || m.is_identity))
}

/** 作用域表列源：cte/derived/values 用自备列；其余按当前库读缓存（peekColumns）、
 * 未就绪后台预取并入 pending——补全不等待列元数据（LegacySQL TryGetColumns 口径）。
 * 目录无 peek 接口时保持等待口径（旧桩/测试）。
 * 跨库（db 段≠当前库）不取列——目录查的是当前库，宁缺勿错。 */
function tableColumns(t, catalog, pending) {
  if (['cte', 'derived', 'values'].includes(t?.kind)) {
    return t.columnsKnown ? { names: t.columns ?? [], metas: null } : null
  }
  if (t?.db && catalog?.database && !equalName(t.db, catalog.database)) return null
  const schema = t?.schema || resolveSchemaByName(catalog, t?.table) || null
  if (typeof catalog?.peekColumns === 'function') {
    const cols = catalog.peekColumns(schema, t?.table)
    if (cols?.length) return { names: cols.map((c) => c.name), metas: cols }
    prefetchColumns(t?.table, schema, catalog, pending)
    return null
  }
  return Promise.resolve()
    .then(() => catalog?.columnsOf?.(schema, t.table))
    .then((cols) => (cols?.length ? { names: cols.map((c) => c.name), metas: cols } : null))
    .catch(() => null)
}

/** 背景预取（失败静默，下次击键重试）；pending 条目解决值=是否带来候选。 */
function prefetchColumns(table, schema, catalog, pending) {
  if (!table) return
  try {
    const p = catalog?.columnsOf?.(schema, table)
    if (p && typeof p.then === 'function') {
      pending?.push(Promise.resolve(p).then((cols) => !!(cols?.length), () => false))
    }
  } catch { /* 静默 */ }
}

/** 作用域表与 FK 端点匹配（名字必等；schema 空时经目录反查，查不到按名匹配——降级口径同参照系）。 */
function matchesTable(t, catalog, schema, table) {
  if (!t?.table || !table) return false
  if (!equalName(t.table, table)) return false
  if (t.schema) return equalName(t.schema, schema)
  const resolved = resolveSchemaByName(catalog, t.table)
  return !resolved || equalName(resolved, schema)
}

/**
 * 构建 ON 条件位连接条件候选（FK 版 + 同名列版）。
 * fixedLeft 非空=成员位形态（on a. / on a.Em）：该表固定为显示左表、插入文本省掉
 * 已打出的左限定词；对侧=刚 JOIN 表（限定词即刚 JOIN 表时=其余各表）。
 * pending：缓存未命中时收进后台预取 promise（解决值=是否带来候选），补全不等待。
 */
export async function planJoinConditions({ ctx, scopeTables, catalog, fixedLeft = null, pending = [] }) {
  const scope = scopeTables ?? []
  if (!ctx || scope.length < 2) return []
  const right = justJoinedTable(ctx, scope)
  if (!right) return []

  const pairs = []
  if (fixedLeft) {
    if (fixedLeft === right) {
      for (const t of scope) {
        if (t === fixedLeft || isShadowedCteDef(scope, t)) continue
        pairs.push({ left: fixedLeft, right: t, typed: true })
      }
    } else {
      pairs.push({ left: fixedLeft, right, typed: true })
    }
  } else {
    for (const t of scope) {
      if (t === right || isShadowedCteDef(scope, t)) continue
      pairs.push({ left: t, right, typed: false })
    }
  }
  if (!pairs.length) return []

  const colCache = new Map()
  const colsOf = (t) => {
    if (!colCache.has(t)) colCache.set(t, tableColumns(t, catalog, pending))
    return Promise.resolve(colCache.get(t))
  }
  const out = []
  const seen = new Set()
  const push = (o) => {
    if (seen.has(normalizeCondition(o.title))) return
    seen.add(normalizeCondition(o.title))
    out.push(o)
  }

  // ── FK 版（恒置顶；只读缓存，未就绪后台预取）──
  const fks = groupForeignKeys(cachedForeignKeyRows(catalog, pending))
  if (fks.length) {
    for (const { left, right: r, typed } of pairs) {
      if (left.db || r.db) continue   // 不做跨库 FK
      const lName = displayName(left)
      const rName = displayName(r)
      for (const fk of fks) {
        if (fk.disabled || !fk.pairs.length) continue
        const leftIsChild = matchesTable(left, catalog, fk.schema, fk.table)
        const rightIsParent = matchesTable(r, catalog, fk.refSchema, fk.refTable)
        const leftIsParent = matchesTable(left, catalog, fk.refSchema, fk.refTable)
        const rightIsChild = matchesTable(r, catalog, fk.schema, fk.table)
        let childFirst
        if (leftIsChild && rightIsParent) childFirst = true        // 左子右父
        else if (leftIsParent && rightIsChild) childFirst = false  // 左父右子（取反）
        else continue

        const lMetas = (await colsOf(left))?.metas
        const rMetas = (await colsOf(r))?.metas
        const conds = []
        const inserts = []
        const tips = []
        for (const p of fk.pairs) {
          const lc = childFirst ? p.column : p.refColumn
          const rc = childFirst ? p.refColumn : p.column
          if (!lc || !rc) continue
          conds.push(`${lName}.${lc} = ${rName}.${rc}`)
          // 成员位：首段省已打出的左限定词（替换区间在点后），后续段仍带全限定
          inserts.push(inserts.length === 0 && typed
            ? `${lc} = ${rName}.${rc}`
            : `${lName}.${lc} = ${rName}.${rc}`)
          tips.push(condTooltip(lName, lc, lMetas, rName, rc, rMetas))
        }
        if (!conds.length) continue
        const title = conds.join(' AND ')
        if (!match(title, ctx.prefix)) continue
        let info = tips.join('\n') + '\n外键 : ' + fk.name
        if (fk.onDelete && fk.onDelete.toUpperCase() !== 'NO_ACTION') info += '\nON DELETE ' + fk.onDelete
        if (fk.onUpdate && fk.onUpdate.toUpperCase() !== 'NO_ACTION') info += '\nON UPDATE ' + fk.onUpdate
        push({
          title,
          subtitle: '外键 · ' + fk.name,
          kind: 'join',
          insert: inserts.join(' AND '),
          keyFirst: true,
          rankBoost: 3,
          info,
        })
      }
    }
  }

  // ── 同名列版（被 FK 版同条件去重）──
  for (const { left, right: r, typed } of pairs) {
    const lCols = await colsOf(left)
    const rCols = await colsOf(r)
    if (!lCols?.names.length || !rCols?.names.length) continue
    const lName = displayName(left)
    const rName = displayName(r)
    const seenCol = new Set()
    for (const lc of lCols.names) {
      const key = String(lc ?? '').toLowerCase()
      if (!key || seenCol.has(key)) continue
      seenCol.add(key)
      const rc = rCols.names.find((c) => String(c ?? '').toLowerCase() === key)
      if (!rc) continue
      const title = `${lName}.${lc} = ${rName}.${rc}`
      if (!match(title, ctx.prefix)) continue
      const lMetas = lCols.metas
      const rMetas = rCols.metas
      push({
        title,
        subtitle: '连接条件（同名列）',
        kind: 'join',
        insert: typed ? `${lc} = ${rName}.${rc}` : title,
        // 基主键/IDENTITY 列的条件置顶（同名列里键列才是真连接键）
        keyFirst: isKeyCol(lMetas, lc) || isKeyCol(rMetas, rc),
        rankBoost: 2,
        info: condTooltip(lName, lc, lMetas, rName, rc, rMetas),
      })
    }
  }
  return out
}
