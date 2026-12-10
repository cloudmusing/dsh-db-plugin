// 结果网格筛选口径（客户端网格与宿主流式导出共用同一套语义，避免两套实现分叉）。
// 结果值一律按字符串处理：NULL 与空串分开（NULL_KEY）；数字/日期/文本形态由整列内容推断；
// 条件比较数字优先、其次日期、最后忽略大小写文本；通配符 * 或 % 任意串、? 单字符。

export const NULL_KEY = '\u0000NULL'
export const cellKey = (v) => (v === null || v === undefined ? NULL_KEY : String(v))
export const keyLabel = (k) => (k === NULL_KEY ? '(NULL)' : k === '' ? '(空字符串)' : k)

const NUM_RE = /^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
export function numValue(s) {
  const t = String(s).trim()
  if (!t || !NUM_RE.test(t)) return null
  const n = Number(t.replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}
const DATE_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(.*)$/
/** 日期只在明确形态上认（纯数字交给数字分支）；无时刻按本地日解析，避免时区把日期推前一天。 */
export function dateValue(s) {
  const t = String(s).trim()
  const m = DATE_RE.exec(t)
  if (!m) return null
  if (!m[4].trim()) return new Date(+m[1], +m[2] - 1, +m[3]).getTime()
  const ms = Date.parse(t.replace(' ', 'T'))
  return Number.isFinite(ms) ? ms : null
}
export function ciCompare(a, b) {
  const x = a.toLowerCase(), y = b.toLowerCase()
  return x === y ? 0 : x < y ? -1 : 1
}

/** 列值形态（LegacySQL ColumnKind）：非空值全是数字=数字列，否则全是日期=日期列，其余文本。 */
export function kindOfKeys(keys) {
  let any = false, allNumber = true, allDate = true
  for (const k of keys) {
    if (!k || k === NULL_KEY) continue
    any = true
    if (allNumber && numValue(k) === null) allNumber = false
    if (allDate && dateValue(k) === null) allDate = false
    if (!allNumber && !allDate) break
  }
  if (!any) return 'text'
  return allNumber ? 'number' : allDate ? 'date' : 'text'
}

export const TEXT_OPS = new Set(['eq', 'ne', 'contains', 'notcontains', 'beginswith', 'endswith'])

/** 通配符口径 = * 或 % 任意串、? 单字符（_ 按字面量）；按算子锚定，忽略大小写可选。 */
export function textPattern(op, a, matchCase) {
  let body = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  body = body.replace(/\\\*/g, '.*').replace(/\\\?/g, '.').replace(/%/g, '.*')
  const src = op === 'beginswith' ? '^' + body
    : op === 'endswith' ? body + '$'
      : op === 'contains' || op === 'notcontains' ? body
        : '^' + body + '$'
  return new RegExp(src, matchCase ? 's' : 'is')
}
export function textHit(text, operand, where, pattern, matchCase) {
  if (pattern) return pattern.test(text)
  const t = matchCase ? text : text.toLowerCase()
  const o = matchCase ? operand : operand.toLowerCase()
  if (where === 'start') return t.startsWith(o)
  if (where === 'end') return t.endsWith(o)
  return t.includes(o)
}
export function textEquals(text, operand, matchCase) {
  return matchCase ? text === operand : text.toLowerCase() === operand.toLowerCase()
}
/** 单元格文本 vs 操作数：数字优先、其次日期、最后忽略大小写文本；类型对不上=null 不可比。 */
export function compareCell(text, operand) {
  const on = numValue(operand)
  if (on !== null) {
    const cn = numValue(text)
    return cn === null ? null : cn === on ? 0 : cn < on ? -1 : 1
  }
  const od = dateValue(operand)
  if (od !== null) {
    const cd = dateValue(text)
    return cd === null ? null : cd === od ? 0 : cd < od ? -1 : 1
  }
  return ciCompare(text, operand)
}

/** 单元格键 vs 条件：除「为空」外 NULL 一律不命中；文本算子按大小写/通配符；
 *  数字/日期按数值口径；不可比 == 不等于，大于/小于类不命中（复刻 LegacySQL）。 */
export function matchesCondition(key, c, kind, day0) {
  const isNull = key === NULL_KEY
  if (c.op === 'isnull') return isNull
  if (c.op === 'isnotnull') return !isNull
  if (isNull) return false
  const text = key
  switch (c.op) {
    case 'contains': return textHit(text, c.a, 'any', c.pattern, c.matchCase)
    case 'notcontains': return !textHit(text, c.a, 'any', c.pattern, c.matchCase)
    case 'beginswith': return textHit(text, c.a, 'start', c.pattern, c.matchCase)
    case 'endswith': return textHit(text, c.a, 'end', c.pattern, c.matchCase)
    case 'topn':
    case 'aboveavg':
    case 'belowavg': {
      const d = numValue(text)
      if (d === null || c.metric == null) return false
      return c.op === 'topn' ? d >= c.metric : c.op === 'aboveavg' ? d > c.metric : d < c.metric
    }
    case 'today':
    case 'yesterday':
    case 'last7days':
    case 'thismonth':
    case 'thisyear': {
      const ms = dateValue(text)
      if (ms === null) return false
      if (c.op === 'today') return ms >= day0 && ms < day0 + 864e5
      if (c.op === 'yesterday') return ms >= day0 - 864e5 && ms < day0
      if (c.op === 'last7days') return ms >= day0 - 6 * 864e5 && ms < day0 + 864e5
      const d = new Date(ms), t0 = new Date(day0)
      if (c.op === 'thismonth') return d.getFullYear() === t0.getFullYear() && d.getMonth() === t0.getMonth()
      return d.getFullYear() === t0.getFullYear()
    }
  }
  // 文本列的等/不等走字符串（尊重区分大小写与通配符）；数字/日期列仍按数值口径
  if (kind === 'text' && (c.op === 'eq' || c.op === 'ne')) {
    const eq = c.pattern ? c.pattern.test(text) : textEquals(text, c.a, c.matchCase)
    return c.op === 'eq' ? eq : !eq
  }
  if (c.op === 'between') {
    const lo = compareCell(text, c.a), hi = compareCell(text, c.b)
    return lo !== null && hi !== null && lo >= 0 && hi <= 0
  }
  const cmp = compareCell(text, c.a)
  if (cmp === null) return c.op === 'ne'
  switch (c.op) {
    case 'eq': return cmp === 0
    case 'ne': return cmp !== 0
    case 'gt': return cmp > 0
    case 'ge': return cmp >= 0
    case 'lt': return cmp < 0
    case 'le': return cmp <= 0
  }
  return true
}

export const filterActive = (f) => !!(f && (f.values || f.search || f.condition))

/** 导出口径筛选运行时：spec = { quick, columns: [{ ci, values[]|null, search|null,
 *  condition:{op,a,b,matchCase}|null }] }（由客户端网格序列化）。
 *  统计类条件（前 N 项/平均值）与 eq/ne 的文本口径依赖整列：先 scan 全量行，再 ready() 取谓词。 */
export function createFilterRuntime(spec) {
  const quick = String(spec?.quick ?? '').trim().toLowerCase()
  const cols = []
  for (const raw of Array.isArray(spec?.columns) ? spec.columns : []) {
    const ci = Number(raw?.ci)
    if (!Number.isInteger(ci) || ci < 0) continue
    const values = Array.isArray(raw.values) ? new Set(raw.values.map(String)) : null
    const search = raw.search ? String(raw.search).toLowerCase() : ''
    const condition = raw.condition && raw.condition.op
      ? {
          op: String(raw.condition.op),
          a: String(raw.condition.a ?? ''),
          b: String(raw.condition.b ?? ''),
          matchCase: !!raw.condition.matchCase,
        }
      : null
    if (!values && !search && !condition) continue
    cols.push({
      ci, values, search, condition, kind: 'text', metric: null,
      kindAny: false, allNumber: true, allDate: true, nums: null, sum: 0, n: 0,
    })
  }
  const active = !!quick || cols.length > 0
  const scanCols = cols.filter((c) => c.condition)
  let predicate = null
  return {
    active,
    needsScan: scanCols.length > 0,
    scan(row) {
      if (predicate) return
      const arr = Array.isArray(row) ? row : []
      for (const c of scanCols) {
        const key = cellKey(arr[c.ci])
        if (key && key !== NULL_KEY) {
          c.kindAny = true
          if (c.allNumber && numValue(key) === null) c.allNumber = false
          if (c.allDate && dateValue(key) === null) c.allDate = false
        }
        const n = numValue(key)
        if (n === null) continue
        if (c.condition.op === 'topn') (c.nums ||= []).push(n)
        else if (c.condition.op === 'aboveavg' || c.condition.op === 'belowavg') { c.sum += n; c.n++ }
      }
    },
    ready() {
      if (predicate) return predicate
      const day0 = new Date()
      day0.setHours(0, 0, 0, 0)
      const dayMs = day0.getTime()
      for (const c of cols) {
        if (!c.condition) continue
        const cond = c.condition
        if (TEXT_OPS.has(cond.op) && cond.a && /[*?%]/.test(cond.a)) {
          cond.pattern = textPattern(cond.op, cond.a, cond.matchCase)
        }
        if (cond.op === 'topn') {
          const n = parseInt(cond.a, 10)
          if (c.nums?.length && n > 0) {
            c.nums.sort((x, y) => x - y)
            c.metric = c.nums[Math.max(0, c.nums.length - Math.min(n, c.nums.length))]
          }
        } else if (cond.op === 'aboveavg' || cond.op === 'belowavg') {
          c.metric = c.n ? c.sum / c.n : null
        }
        cond.metric = c.metric
        c.kind = !c.kindAny ? 'text' : c.allNumber ? 'number' : c.allDate ? 'date' : 'text'
      }
      predicate = (row) => {
        const arr = Array.isArray(row) ? row : []
        if (quick) {
          let hit = false
          for (const v of arr) {
            if (v !== null && v !== undefined && String(v).toLowerCase().includes(quick)) { hit = true; break }
          }
          if (!hit) return false
        }
        for (const c of cols) {
          const key = cellKey(arr[c.ci])
          if (c.search && !keyLabel(key).toLowerCase().includes(c.search)) return false
          if (c.values && !c.values.has(key)) return false
          if (c.condition && !matchesCondition(key, c.condition, c.kind, dayMs)) return false
        }
        return true
      }
      return predicate
    },
  }
}

/** 已知全量行（浏览器内联结果/测试）按筛选口径取行；无生效筛选原样返回。 */
export function filterRows(rows, spec) {
  const rt = createFilterRuntime(spec)
  if (!rt.active) return rows
  if (rt.needsScan) for (const r of rows) rt.scan(r)
  return rows.filter(rt.ready())
}
