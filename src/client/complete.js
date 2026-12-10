// 补全引擎（移植自 LegacySQL SqlCompletionEngine.cs 核心语义）：
//   Classify：词根回扫（含点链/括号名）→ 上下文位分类（tableHint / member /
//   objectAfterFrom / joinOn / targetColumns / general+关键字门+EXEC 位）。
//   Build：各模式候选集（关键字门滤位、短语整词、短语吸收单词、目录对象双口径匹配、
//   系统架构内置清单、作用域列混入、EXEC 位只出过程）+ OrderAndCap 完整排序链（精确档 /
//   前缀档 / KeyFirst / KeywordTop / 短名优先）+ MaxItems 200。
//   Match：精确前缀命中，否则分隔符透明模糊（_ - 空格 . [ ] 剥除后连续包含）。

import { KEYWORDS, FUNCTIONS, PHRASES, TABLE_HINTS, SYSTEM_SCHEMA_OBJECTS } from './sqlkeywords.js'
import {
  tokenize, allowedAt, isAfterTableSourceAt, isTableSourceGate, isJoinContinuationGate,
  relaxAtStatementBoundary, expectationAt, statementStartBefore, tailWord, EXPECT,
  GATE_AFTER_TABLE_SOURCE, GATE_AFTER_ON_EXPR, GATE_SELECT_EXPR, GATE_AFTER_WHERE_EXPR,
  GATE_AFTER_GROUP_ORDER, GATE_STATEMENT,
  GATE_PRED_TAIL, GATE_PRED_TAIL_ON, GATE_PRED_CONNECTIVE, GATE_PRED_CONNECTIVE_ON, GATE_PRED_OPERAND,
  GATE_SUBQUERY_START, GATE_GROUP_OPERAND, GATE_STMT_CONT,
} from './keywordgate.js'
import {
  parseAt, classifyTree, gateFromTree, scopeFromTree, pickScope, MAX_TREE_DOC,
} from './treescope.js'
import { SNIPPETS, snippetCandidates, insertSnippet } from './snippets.js'
import {
  match, matchRanges, joinOnWordStart, wordBeforeOn, onConditionHeadAt, findByAliasOrName, planJoinConditions,
} from './joincond.js'

// 通道开关（方案 §3.3-6）：识别层（classify/gate）与作用域层（scope 择优）独立可关。
export const TREE_CLASSIFY_ENABLED = true
export const TREE_SCOPE_ENABLED = true

let lastTreeWarn = 0
function warnTree(e) {
  const now = Date.now()
  if (now - lastTreeWarn > 5000) {
    lastTreeWarn = now
    console.warn('[treescope]', e?.message ?? e)
  }
}

export const MaxItems = 200

const JOIN_PHRASE_HEADS = new Set(['INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER'])
const HINT_PHRASE_HEADS = new Set(['WITH'])
const PHRASE_SHADOW_ALWAYS = new Set(['INNER', 'OUTER', 'FULL', 'CROSS', 'GROUP', 'ORDER', 'WITH'])
const PHRASE_SHADOW_FROM_SOURCE = new Set(['LEFT', 'RIGHT'])

const KIND_ZH = { table: '表', view: '视图', synonym: '同义词', proc: '存储过程', func: '函数', tvf: '表值函数', seq: '序列', column: '列', schema: '架构', keyword: '关键字', join: '连接条件', cte: 'CTE', derived: '派生表', values: 'VALUES 表', temp: '临时表', variable: '变量' }
const SYS_SCHEMAS = new Set(['sys', 'INFORMATION_SCHEMA'])

// ── 语义位感知排序（SSMS 口径：光标处的语法位决定候选类型优先级）──
// rankBoost 分层：3=位最想要 / 2=次优 / 1=有关但非首选 / 0=兜底
const POS = {
  SELECT_LIST: 'selectList',       // SELECT 列表位：列名 > 对象 > 关键字/函数
  FROM_OBJECTS: 'fromObjects',     // FROM/JOIN 后：表/视图/TVF/CTE > 关键字
  WHERE_EXPR: 'whereExpr',         // WHERE/HAVING/ON 表达式位：列名 > 谓词关键字 > 对象
  GROUP_ORDER: 'groupOrder',       // GROUP BY/ORDER BY 位：列名 > BY/DESC/ASC
  EXEC_NAME: 'execName',           // EXEC 后：存储过程 > 同义词
  GENERAL: 'general',              // 兜底：平衡混排
}

/** 从 classify 结果推导语义位提示（rankBoost 赋值依据）。 */
function derivePositionHint(ctx) {
  if (!ctx) return POS.GENERAL
  if (ctx.mode === 'tableHint') return POS.GENERAL
  if (ctx.mode === 'joinOn') return POS.WHERE_EXPR
  if (ctx.mode === 'objectAfterFrom') return POS.FROM_OBJECTS
  if (ctx.mode === 'member') return POS.GENERAL   // 成员位由 appendMembers 内部排序
  if (ctx.execPosition) return POS.EXEC_NAME
  const gate = ctx.keywordGate
  if (gate === GATE_SELECT_EXPR) return POS.SELECT_LIST
  if (gate === GATE_AFTER_WHERE_EXPR) return POS.WHERE_EXPR
  if (gate === GATE_AFTER_GROUP_ORDER) return POS.GROUP_ORDER
  return POS.GENERAL
}

/** 位感知 rankBoost 矩阵：candidate kind × position → boost。 */
function boostFor(kind, pos) {
  switch (pos) {
    case POS.SELECT_LIST:
      if (kind === 'column') return 3
      if (kind === 'table' || kind === 'view') return 1
      return 0   // keyword/func 等
    case POS.FROM_OBJECTS:
      if (kind === 'table' || kind === 'view' || kind === 'tvf' || kind === 'synonym') return 3
      if (kind === 'cte') return 3
      return 0
    case POS.WHERE_EXPR:
      if (kind === 'column') return 3
      return 0
    case POS.GROUP_ORDER:
      if (kind === 'column') return 3
      return 0
    case POS.EXEC_NAME:
      if (kind === 'proc' || kind === 'synonym') return 3
      return 0
    default:
      if (kind === 'column') return 2
      if (kind === 'table' || kind === 'view') return 1
      return 0
  }
}

function isSysSchema(s) { return SYS_SCHEMAS.has((s ?? '').toUpperCase()) }
function phraseHead(ph) { return ph.split(/\s+|\(/)[0].toUpperCase() }

function keywordTop(title) {
  const u = (title ?? '').toUpperCase()
  return u === 'SELECT' || u === 'WHERE' || u === 'WITH(NOLOCK)' || u === 'INNER JOIN'
}

function isStatementWord(k) {
  return ['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'DECLARE', 'EXEC', 'EXECUTE', 'CREATE', 'ALTER', 'DROP']
    .includes(k.toUpperCase())
}

/** 短语在当前门位是否放行（首词过门 + JOIN 家族限连接位 + WITH( 提示限表源位）。 */
function phraseAllowedAt(phrase, head, gate) {
  if (gate && !gate.has(head)) return false
  if (JOIN_PHRASE_HEADS.has(head)) return gate == null || isJoinContinuationGate(gate)
  if (HINT_PHRASE_HEADS.has(head)) return gate == null || gate === GATE_AFTER_TABLE_SOURCE
  return true
}

/** 单词候选是否被整词短语吸收：恒吸收词任意位；LEFT/RIGHT 仅表源位；须同首词短语放行且命中前缀。 */
function shadowedByPhrase(k, prefix, gate) {
  const K = k.toUpperCase()
  const canShadow = PHRASE_SHADOW_ALWAYS.has(K) || (isTableSourceGate(gate) && PHRASE_SHADOW_FROM_SOURCE.has(K))
  if (!canShadow) return false
  for (const ph of PHRASES) {
    const head = phraseHead(ph)
    if (head !== K) continue
    if (!phraseAllowedAt(ph, head, gate)) continue
    if (match(ph, prefix)) return true
  }
  return false
}

/** 排序截断（OrderAndCap 完整链）。rankOf=历史使用频度（设置「常用对象优先」开启时提供）。 */
function orderAndCap(list, prefix, rankOf = null) {
  const usage = (o) => (rankOf && o.kind !== 'keyword' ? rankOf(o.title) : 0)
  let ordered
  if (prefix) {
    const p = (prefix.startsWith('[') ? prefix.slice(1) : prefix).toUpperCase()
    ordered = [...list].sort((a, b) => {
      const ta = (a.title ?? '').toUpperCase()
      const tb = (b.title ?? '').toUpperCase()
      let d
      d = (ta === p ? 0 : 1) - (tb === p ? 0 : 1); if (d) return d
      // ON 条件位整词连接条件置顶（LegacySQL「置顶档排前」）：on a. 续打列前缀时
      // 条件标题不以前缀开头（a.X = b.X），若按 StartsWith 排会被大量同前缀列淹没
      d = (a.kind === 'join' ? 0 : 1) - (b.kind === 'join' ? 0 : 1); if (d) return d
      d = (ta.startsWith(p) ? 0 : 1) - (tb.startsWith(p) ? 0 : 1); if (d) return d
      d = (a.kind === 'snippet' ? 0 : 1) - (b.kind === 'snippet' ? 0 : 1); if (d) return d
      d = (a.keyFirst ? 0 : 1) - (b.keyFirst ? 0 : 1); if (d) return d
      d = ((a.kind === 'keyword' && keywordTop(a.title)) ? 0 : 1) - ((b.kind === 'keyword' && keywordTop(b.title)) ? 0 : 1); if (d) return d
      const ra = a.kind === 'keyword' ? 0 : (a.rankBoost ?? 0)
      const rb = b.kind === 'keyword' ? 0 : (b.rankBoost ?? 0)
      d = rb - ra; if (d) return d
      d = usage(b) - usage(a); if (d) return d
      d = (a.title ?? '').length - (b.title ?? '').length; if (d) return d
      return ((a.kind === 'keyword') ? 1 : 0) - ((b.kind === 'keyword') ? 1 : 0)
    })
  } else {
    ordered = [...list].sort((a, b) => {
      const ga = a.kind === 'join' ? 0 : a.kind === 'keyword' ? 2 : 1
      const gb = b.kind === 'join' ? 0 : b.kind === 'keyword' ? 2 : 1
      if (ga !== gb) return ga - gb
      const d1 = (b.keyFirst ? 0 : 1) - (a.keyFirst ? 0 : 1)
      if (d1) return d1
      const ra = a.kind === 'keyword' ? 0 : (a.rankBoost ?? 0)
      const rb = b.kind === 'keyword' ? 0 : (b.rankBoost ?? 0)
      if (rb !== ra) return rb - ra
      const ua = usage(a)
      const ub = usage(b)
      if (ub !== ua) return ub - ua
      const ta = (a.title ?? '').toUpperCase()
      const tb = (b.title ?? '').toUpperCase()
      return ta < tb ? -1 : ta > tb ? 1 : 0
    })
  }
  return ordered.slice(0, MaxItems)
}


/** 排序截断（pending 项不参与截断——先取出，截断后追加；否则被 slice(0,MaxItems) 切掉
 * 导致异步列永远不解析）。 */
function orderAndCapKeepPending(list, prefix, rankOf = null) {
  const pendings = list.filter((o) => o.then)
  const visible = list.filter((o) => !o.then)
  return [...orderAndCap(visible, prefix, rankOf), ...pendings]
}
// ── Classify ──

/** 限定词形态判定：字母/_/@/#/[ 开头。 */
function isPlausibleQualifier(q) {
  if (!q) return false
  return /[A-Za-z_@#[\]]/.test(q[0]) || /[\u4e00-\u9fff]/.test(q[0])
}

/** 光标（pos）前是否为表提示 WITH(：[空白]'('[空白]WITH 且 WITH 处于表源刚结束位。 */
function isTableHintOpen(text, pos) {
  let i = pos - 1
  while (i >= 0 && /\s/.test(text[i])) i--
  if (i < 0 || text[i] !== '(') return false
  i--
  while (i >= 0 && /\s/.test(text[i])) i--
  const end = i
  while (i >= 0 && (/[A-Za-z0-9_]/.test(text[i]))) i--
  if (i >= end) return false
  if (text.slice(i + 1, end + 1).toUpperCase() !== 'WITH') return false
  return isAfterTableSourceAt(text, i + 1)
}

/** FROM/JOIN 对象位回看：跳过空白/逗号回读一词 = FROM/JOIN/APPLY/UPDATE/MERGE，或 INTO（前词 INSERT/MERGE）。 */
function isAfterFrom(text, wordStart) {
  let i = wordStart - 1
  while (i >= 0 && (/\s/.test(text[i]) || text[i] === ',')) i--
  if (i < 0) return false
  const end = i
  let s = i
  while (s >= 0 && /[A-Za-z0-9_]/.test(text[s])) s--
  const word = text.slice(s + 1, end + 1).toUpperCase()
  if (word === 'FROM' || word === 'JOIN' || word === 'APPLY') return true
  if (word === 'UPDATE' || word === 'MERGE') return true
  if (word === 'INTO') {
    let s2 = s
    s2--
    while (s2 >= 0 && /\s/.test(text[s2])) s2--
    const e2 = s2
    while (s2 >= 0 && /[A-Za-z0-9_]/.test(text[s2])) s2--
    if (s2 >= e2) return false
    const prev = text.slice(s2 + 1, e2 + 1).toUpperCase()
    return prev === 'INSERT' || prev === 'MERGE'
  }
  return false
}

/** 词根前是否 EXEC/EXECUTE 位（含 @ret = 承接）。 */
function isAfterExecWord(text, rootStart) {
  let i = rootStart - 1
  while (i >= 0 && /\s/.test(text[i])) i--
  if (i < 0) return false
  if (text[i] === '=') {
    i--
    while (i >= 0 && /\s/.test(text[i])) i--
    const ev = i
    while (i >= 0 && (/[A-Za-z0-9_@]/.test(text[i]))) i--
    if (i >= ev || text[i + 1] !== '@') return false
    i--
    while (i >= 0 && /\s/.test(text[i])) i--
    if (i < 0) return false
  }
  const end = i
  while (i >= 0 && /[A-Za-z0-9_]/.test(text[i])) i--
  if (i >= end) return false
  const w = text.slice(i + 1, end + 1).toUpperCase()
  return w === 'EXEC' || w === 'EXECUTE'
}

/** JOIN ON 条件位扫描（joinOnWordStart/wordBeforeOn/onConditionHeadAt）在 joincond.js
 * （与树通道共用；此处仅 consume）。 */

/**
 * 解析光标处的补全上下文。无词根且非特殊位返回 null（不弹）。
 * @returns {{mode, prefix, replaceStart, replaceEnd, qualifier?, execPosition?, keywordGate?, fromSource?}|null}
 */
export function classify(text, caret) {
  if (!text || caret <= 0 || caret > text.length) return null
  let i = caret - 1
  while (i >= 0) {
    const c = text[i]
    if (/[A-Za-z0-9_$#@.[\]]/.test(c)) i--
    else break
  }
  const start = i + 1
  const hasRoot = start < caret
  if (isTableHintOpen(text, hasRoot ? start : caret)) {
    return {
      mode: 'tableHint',
      prefix: hasRoot ? text.slice(start, caret) : '',
      replaceStart: hasRoot ? start : caret,
      replaceEnd: caret,
    }
  }
  if (!hasRoot) {
    // ON 条件位空词根（Ctrl+Space 出连接条件；打字自动弹由调用方抑制）
    const onAt = joinOnWordStart(text, caret)
    if (onAt >= 0) {
      return { mode: 'joinOn', prefix: '', replaceStart: caret, replaceEnd: caret, joinOnHead: wordBeforeOn(text, onAt) }
    }
    return null
  }
  const token = text.slice(start, caret)
  if (!token) return null

  const ctx = { replaceStart: start, replaceEnd: caret }

  // 成员位：token 以 '.' 结尾
  if (token.endsWith('.')) {
    ctx.mode = 'member'
    let q = token.slice(0, -1)
    const lastDot = q.lastIndexOf('.')
    if (lastDot >= 0) q = q.slice(lastDot + 1)
    ctx.qualifier = q
    ctx.prefix = ''
    ctx.replaceStart = caret
    const head = onConditionHeadAt(text, start)
    if (head != null) ctx.joinOnHead = head
    return ctx
  }

  const dot = token.lastIndexOf('.')
  if (dot >= 0) {
    // 带点词根（a.w / dbo.Or）＝成员位续打
    ctx.prefix = token.slice(dot + 1)
    ctx.replaceStart = start + dot + 1
    let q = token.slice(0, dot)
    const qDot = q.lastIndexOf('.')
    if (qDot >= 0) q = q.slice(qDot + 1)
    if (isPlausibleQualifier(q)) {
      ctx.mode = 'member'
      ctx.qualifier = q
      const head = onConditionHeadAt(text, start)
      if (head != null) ctx.joinOnHead = head
    } else {
      ctx.mode = 'general'
    }
  } else {
    ctx.prefix = token
    ctx.mode = 'general'
    const onAt = joinOnWordStart(text, start)
    if (onAt >= 0) {
      ctx.mode = 'joinOn'
      ctx.joinOnHead = wordBeforeOn(text, onAt)
      return ctx
    }
  }

  if (dot < 0 && isAfterFrom(text, start)) ctx.mode = 'objectAfterFrom'
  if (ctx.mode === 'general') {
    ctx.keywordGate = relaxAtStatementBoundary(text, start, ctx.prefix, allowedAt(text, start))
    ctx.execPosition = isAfterExecWord(text, start)
  }
  return ctx
}

/**
 * 构建候选集（Build 主流程）。
 * @param catalog {objects:[{schema_name,name,kind}], columnsOf(schema,table)→Promise<cols>}
 * @param pending 缓存未命中时收集后台预取 promise（解决值=是否带来候选；弹窗不等待）
 */
export function build(ctx, catalog, scopeTables, pending = []) {
  const list = []
  if (!ctx) return { ctx, options: [] }
  const prefix = ctx.prefix
  const pos = derivePositionHint(ctx)   // 语义位感知排序依据
  const rankOf = catalog?.features?.rankByUsage && typeof catalog.usageRank === 'function' ? catalog.usageRank : null

  // 表提示位
  if (ctx.mode === 'tableHint') {
    for (const h of TABLE_HINTS) {
      if (match(h, prefix)) list.push({ title: h, subtitle: '表提示', kind: 'keyword', insert: h })
    }
    return { ctx, options: orderAndCapKeepPending(list, prefix, rankOf) }
  }

  // JOIN ON 条件位：ON 谓词关键字（AfterOnExpr 门）+ 作用域列 + 连接条件（FK/同名列）
  if (ctx.mode === 'joinOn') {
    appendKeywords(list, prefix, { gate: GATE_AFTER_ON_EXPR })
    appendScopeColumns(list, scopeTables, catalog, prefix, pos, pending)
    pushJoinConditions(list, ctx, scopeTables, catalog, null, pending)
    return { ctx, options: orderAndCapKeepPending(list, prefix, rankOf) }
  }

  if (ctx.mode === 'member') {
    appendMembers(list, ctx, catalog, scopeTables, pending)
    // ON 条件首位成员位（on a. / ON … AND a.）：a 固定为显示左表，插入文本省左限定词
    if (ctx.joinOnHead) {
      const left = findByAliasOrName(scopeTables, ctx.qualifier)
      if (left) pushJoinConditions(list, ctx, scopeTables, catalog, left, pending)
    }
  } else if (ctx.mode === 'objectAfterFrom') {
    // FROM 后对象位不出短语（要的是表名/视图）；作用域 CTE 名并出（与目录同名不去重——参照系同款）
    appendKeywords(list, prefix, { gate: null, includePhrases: false })
    if (catalog.objects) {
      for (const o of catalog.objects) {
        if (!['table', 'view', 'synonym', 'tvf'].includes(o.kind)) continue
        if (isSysSchema(o.schema_name)) continue
        if (match(o.name, prefix) || (o.schema_name && match(`${o.schema_name}.${o.name}`, prefix))) {
          list.push({ title: o.name, subtitle: `${o.schema_name} · ${KIND_ZH[o.kind] ?? o.kind}`, kind: o.kind, rankBoost: boostFor(o.kind, pos) })
        }
      }
    }
    for (const t of scopeTables ?? []) {
      if ((t.kind === 'cte' || t.kind === 'temp') && match(t.table, prefix)) {
        list.push({ title: t.table, subtitle: KIND_ZH[t.kind] ?? t.kind, kind: 'table', rankBoost: boostFor('cte', pos) })
      }
    }
  } else {
    // general 位：按位期望抑制候选类型（方案 plan-expectation-completion §7）——
    // 语句起始/谓词尾/连接词不出列不出对象，表源/谓词位不出片段，操作数位不出对象
    const exp = ctx.expectation ?? EXPECT.GENERAL
    if (!ctx.execPosition) appendKeywords(list, prefix, keywordOptionsFor(ctx))
    // EXISTS( 组内容起始位只接受子查询头（列/对象/片段都非法）；一般组起始（IN ( 等）
    // 与操作数位同口径（不出对象/片段，列合法——IN (a.X, …) 值列表）
    const suppressObjects = isTableSourceGate(ctx.keywordGate ?? null)
      || exp === EXPECT.STATEMENT_START || exp === EXPECT.STMT_CONT || exp === EXPECT.PRED_OPERAND
      || exp === EXPECT.SUBQUERY_START || exp === EXPECT.GROUP_OPERAND
      || exp === EXPECT.PRED_TAIL || exp === EXPECT.PRED_CONNECTIVE
    const suppressColumns = exp === EXPECT.STATEMENT_START || exp === EXPECT.STMT_CONT || exp === EXPECT.SELECT_TAIL || exp === EXPECT.FROM_SOURCE
      || exp === EXPECT.SUBQUERY_START
      || exp === EXPECT.PRED_TAIL || exp === EXPECT.PRED_CONNECTIVE
    const suppressSnippets = exp === EXPECT.FROM_SOURCE || exp === EXPECT.STMT_CONT || exp === EXPECT.PRED_OPERAND
      || exp === EXPECT.SUBQUERY_START || exp === EXPECT.GROUP_OPERAND
      || exp === EXPECT.PRED_TAIL || exp === EXPECT.PRED_CONNECTIVE
    if (catalog.objects && !suppressObjects) {
      for (const o of catalog.objects) {
        if (isSysSchema(o.schema_name) || !match(o.name, prefix)) continue
        if (ctx.execPosition && o.kind !== 'proc' && o.kind !== 'synonym') continue
        list.push({ title: o.name, subtitle: `${o.schema_name} · ${KIND_ZH[o.kind] ?? o.kind}`, kind: o.kind, rankBoost: boostFor(o.kind, pos) })
      }
    }
    if (!suppressObjects && !ctx.execPosition) {
      for (const t of scopeTables ?? []) {
        if ((t.kind === 'cte' || t.kind === 'temp') && match(t.table, prefix)) {
          list.push({ title: t.table, subtitle: KIND_ZH[t.kind] ?? t.kind, kind: 'table', rankBoost: boostFor('cte', pos) })
        }
      }
    }
    // 变量候选（语料反馈 SET @tot = @s 零候选）：操作数位 rankBoost 3 最优先；
    // 不受 suppressObjects 门控——变量是谓词操作数的合法形态
    if (!ctx.execPosition) {
      for (const t of scopeTables ?? []) {
        if (t.kind === 'variable' && match(t.table, prefix)) {
          list.push({ title: t.table, subtitle: KIND_ZH.variable, kind: 'variable', rankBoost: exp === EXPECT.PRED_OPERAND ? 3 : 2 })
        }
      }
    }
    if (!ctx.execPosition && !suppressColumns) appendScopeColumns(list, scopeTables, catalog, prefix, pos, pending)
    // 代码片段（LegacySQL：仅 general 位、触发词精确相等；语句起始位保留——sel 等本就是语句起始片段）
    if (!ctx.execPosition && !suppressSnippets && catalog?.features?.snippets === true) {
      for (const sn of snippetCandidates(prefix)) {
        list.push({ title: `${sn.prefix}  ${sn.title}`, subtitle: sn.description, kind: 'snippet', snippet: sn, keyFirst: false })
      }
    }
  }
  return { ctx, options: orderAndCapKeepPending(list, prefix, rankOf) }
}

// 谓词尾位非法短语：NOT EXISTS 的 EXISTS 无左操作数（fGoodsID NOT EXISTS 非法），
// 仅在前置否定（WHERE/AND NOT …）合法——那由 PRED_OPERAND 的单词 EXISTS 承担
const PRED_TAIL_PHRASE_DENY = new Set(['NOT EXISTS'])

/** 期望 → 关键字出口径（门/短语/匹配方式；只影响出词，不替换 ctx.keywordGate）。 */
function keywordOptionsFor(ctx) {
  const on = ctx.keywordGate === GATE_AFTER_ON_EXPR
  switch (ctx.expectation) {
    case EXPECT.STATEMENT_START: return { gate: GATE_STATEMENT, includePhrases: false, strict: true }
    case EXPECT.PRED_OPERAND: return { gate: GATE_PRED_OPERAND, includePhrases: false, strict: true }
    case EXPECT.SUBQUERY_START: return { gate: GATE_SUBQUERY_START, includePhrases: false, strict: true }
    case EXPECT.STMT_CONT: return { gate: GATE_STMT_CONT, includePhrases: false, strict: true }
    case EXPECT.SELECT_TAIL: return { gate: ctx.keywordGate ?? GATE_SELECT_EXPR, includePhrases: true, strict: false }
    case EXPECT.GROUP_OPERAND: return { gate: GATE_GROUP_OPERAND, includePhrases: false, strict: true }
    case EXPECT.PRED_TAIL: {
      const gate = on ? GATE_PRED_TAIL_ON : GATE_PRED_TAIL
      // x NOT 后：NOT 已打出，NOT-* 短语全冗余（选中会变 NOT NOT …），只出单词 LIKE/IN/BETWEEN
      return { gate, includePhrases: !ctx.predTailNot, excludePhrases: PRED_TAIL_PHRASE_DENY, strict: true }
    }
    case EXPECT.PRED_CONNECTIVE: return { gate: on ? GATE_PRED_CONNECTIVE_ON : GATE_PRED_CONNECTIVE, includePhrases: true, strict: true }
    default: return { gate: ctx.keywordGate ?? null }
  }
}

/** 关键字 + 短语（门过滤 + 短语吸收单词）。strict=单词严格前缀匹配（期望位收紧口径，
 * 修掉 li→NULLIF 一类模糊误命中）；短语与短语吸收仍走 Match 模糊——NOT LIKE 随 li
 * 命中是既有行为，吸收与出词口径保持一致。excludePhrases=该位非法短语黑名单。 */
function appendKeywords(list, prefix, { gate = null, includePhrases = true, strict = false, excludePhrases = null } = {}) {
  // 短语先入（命中前缀且门放行）
  if (includePhrases) {
    for (const ph of PHRASES) {
      if (excludePhrases?.has(ph)) continue
      const head = phraseHead(ph)
      if (!phraseAllowedAt(ph, head, gate)) continue
      if (match(ph, prefix)) list.push({ title: ph, subtitle: KIND_ZH.keyword, kind: 'keyword', keyFirst: false, top: keywordTop(ph) })
    }
  }
  const p = (prefix.startsWith('[') ? prefix.slice(1) : prefix).toUpperCase()
  for (const k of KEYWORDS) {
    if (gate && !gate.has(k)) continue
    if (strict ? !k.toUpperCase().startsWith(p) : !match(k, prefix)) continue
    if (shadowedByPhrase(k, prefix, gate)) continue
    list.push({ title: k, subtitle: KIND_ZH.keyword, kind: 'keyword', keyFirst: false, top: keywordTop(k) })
  }
}

/** 成员位：别名命中（自备列 > 同名 CTE/派生定义 > 目录）> schema 位 > 系统架构内置。
 * CTE 遮蔽反转（方案 §3.3-5）：同名 CTE/派生定义项列已知时优先于目录——SQL 遮蔽语义。 */
function appendMembers(list, ctx, catalog, scopeTables, pending) {
  const q = ctx.qualifier
  if (!q) return
  const ql = q.toLowerCase()
  const matches = (scopeTables ?? []).filter((t2) => (t2.alias ?? '').toLowerCase() === ql)
  if (matches.length) {
    // 同别名跨语句遮蔽（语料实证）：单一最优绑定——①当前语句内绑定最优先（含
    // UPDATE a SET 的 FROM 在光标之后的形态，语句内取最早）；②跨语句取 ≤光标 最近；
    // ③仅未来绑定取最早（=当前语句的 FROM）；④裸 DML 目标（from=null，表名=别名，
    // 目录必空）仅兜底。ctx.stmtStart 由 makeCompletionSource 携带（B 通道无则 ∞）
    const withFrom = matches.filter((t2) => t2.from != null)
    const inStmt = withFrom.filter((t2) => t2.from >= (ctx.stmtStart ?? Infinity))
    const passed = withFrom.filter((t2) => t2.from <= ctx.replaceStart)
    const best = inStmt.length ? inStmt.reduce((x, y) => (y.from < x.from ? y : x), inStmt[0])
      : passed.length ? passed.reduce((x, y) => (y.from > x.from ? y : x), passed[0])
      : withFrom.length ? withFrom.reduce((x, y) => (y.from < x.from ? y : x), withFrom[0])
      : matches[0]
    // ① cte/derived/values 自备列已知 → 同步出（不拉库）
    if ((best.kind === 'cte' || best.kind === 'derived' || best.kind === 'values' || best.kind === 'temp') && (best.columnsKnown || best.columns?.length)) {
      pushKnownColumns(list, best.columns, ctx.prefix)
      return
    }
    // ①' 列未知 CTE → 内表 fallback 出列（SELECT * 体；限定名 dbo.abc 不受 CTE 遮蔽）
    if (best.kind === 'cte' && best.fallback) {
      pushColumnsAsync(list, catalog, best.fallback.schema, best.fallback.table, ctx.prefix, undefined, pending)
      return
    }
    // ② 引用项按名回查 CTE 定义（FROM abc z → z. 出 abc 的输出列；限定名 dbo.abc 不受 CTE 遮蔽）
    if (!best.schema && (!best.kind || best.kind === 'table' || best.kind === 'view')) {
      const cte = (scopeTables ?? []).find((x) => x.kind === 'cte' && x.columnsKnown
        && (x.table ?? '').toLowerCase() === (best.table ?? '').toLowerCase())
      if (cte) {
        pushKnownColumns(list, cte.columns, ctx.prefix)
        return
      }
    }
    // ③ 目录列（table/view/tvf 引用项；#临时表/表变量拉空=静默，现行为）
    pushColumnsAsync(list, catalog, best.schema, best.table, ctx.prefix, undefined, pending)
    return
  }
  // schema 位 → 该架构对象清单（前缀过滤——22000+ 对象不滤会拖慢每次击键）+ 系统架构内置兜底
  if (catalog.objects) {
    for (const o of catalog.objects) {
      if ((o.schema_name ?? '').toLowerCase() === ql && match(o.name, ctx.prefix ?? '')) {
        list.push({ title: o.name, subtitle: KIND_ZH[o.kind] ?? o.kind, kind: o.kind, rankBoost: 1 })
      }
    }
  }
  if (isSysSchema(ql)) {
    const seen = new Set(list.map((c) => c.title.toUpperCase()))
    for (const o of SYSTEM_SCHEMA_OBJECTS) {
      if (o.schema.toUpperCase() === ql.toUpperCase() && !seen.has(o.name.toUpperCase())) {
        list.push({ title: o.name, subtitle: KIND_ZH[o.kind] ?? o.kind, kind: o.kind })
      }
    }
  }
}

/** 自备列（CTE/派生/VALUES）：同步候选（无类型元数据）。seen=跨表去重（title 大写）。 */
function pushKnownColumns(list, columns, prefix, pos, seen = new Set()) {
  const boost = boostFor('column', pos)
  for (const c of columns ?? []) {
    if (!match(c, prefix ?? '')) continue
    const key = String(c).toUpperCase()
    if (seen.has(key)) continue
    seen.add(key)
    list.push({ title: c, subtitle: '', kind: 'column', rankBoost: boost })
  }
}

/** 作用域列混入：cte/derived/values 自备列同步出（known）；列未知不阻塞——后台预取
 * 收进 pending，就绪后由宿主重触发并入（其帧内兜底表已作为 kind=table 混入 tables）。
 * pos=语义位提示（rankBoost 赋值依据——SELECT 列表位列名最优先）。
 * 同一作用域共享 seen——自连接/多表同名列同步路径只出一次（与 pending 落定后
 * 统一去重同口径；成员位 appendMembers 单表无跨表语义，仍各自新 Set）。 */
function appendScopeColumns(list, scopeTables, catalog, prefix, pos, pending) {
  const seen = new Set()
  for (const t of scopeTables ?? []) {
    if (t.kind === 'cte' || t.kind === 'derived' || t.kind === 'values' || t.kind === 'temp') {
      if (t.columnsKnown) pushKnownColumns(list, t.columns, prefix, pos, seen)
      continue
    }
    pushColumnsAsync(list, catalog, t.schema, t.table, prefix, pos, pending, seen)
  }
}

let pendingSeq = 0
function pushColumnsAsync(list, catalog, schema, table, prefix, pos, pending = [], seen = new Set()) {
  pushColumnsAsyncDedup(list, catalog, schema, table, prefix, seen, pos, pending)
}
function pushColumnsAsyncDedup(list, catalog, schema, table, prefix, seen, pos, pending) {
  // schema=null 时从目录对象反查实际 schema（无前缀表可能在非 dbo 架构下）
  let effSchema = schema
  if (!effSchema && catalog.objects) {
    const obj = catalog.objects.find((o) => o.name.toLowerCase() === table.toLowerCase())
    if (obj?.schema_name) effSchema = obj.schema_name
  }
  // 有缓存窥视接口：命中即同步出（弹窗不等元数据；跨表 seen 查重——修自连接重复）；
  // 未命中后台预取，就绪后重触发并入
  if (typeof catalog.peekColumns === 'function') {
    const cached = catalog.peekColumns(effSchema, table)
    if (cached?.length) {
      for (const o of columnOptions(cached, pos, prefix)) {
        const key = o.title.toUpperCase()
        if (seen.has(key)) continue
        seen.add(key)
        list.push(o)
      }
      return
    }
    try {
      const p = catalog.columnsOf(effSchema, table)
      if (p && typeof p.then === 'function') {
        pending.push(Promise.resolve(p).then((cols) => !!(cols?.length), () => false))
      }
    } catch { /* 预取失败下次击键重试 */ }
    return
  }
  // 目录列异步拉取：completion source 返回 promise options（CM6 支持）
  const colsPromise = catalog.columnsOf(effSchema, table)
  if (colsPromise && typeof colsPromise.then === 'function') {
    // 占位：同步阶段先不加，异步结果直接由 makeCompletionSource 包装层替换 options
    const seq = ++pendingSeq
    list.push({
      title: `__pending_${seq}`,
      subtitle: '', kind: 'column', hidden: true,
      then: colsPromise,
      _posBoost: pos,   // 语义位提示传给异步解析层
    })
  }
}

/** 列元数据 → 候选（类型/长度/NULL/IDENTITY/PK 进副标题；键列置顶）。
 * 前缀过滤在此完成（LegacySQL AppendColumnItems 口径）：弹窗层不再二次过滤。 */
function columnOptions(cols, pos, prefix) {
  const boost = boostFor('column', pos)
  return (cols ?? [])
    .filter((c) => match(c.name, prefix ?? ''))
    .map((c) => ({
      title: c.name,
      subtitle: `${c.type_name ?? ''}${c.max_length > 0 ? `(${c.max_length > 8000 ? 'MAX' : c.max_length})` : ''} · ${c.is_nullable ? 'NULL' : 'NOT NULL'}${c.is_identity ? ' · IDENTITY' : ''}${c.is_primary_key ? ' · PK' : ''}`,
      kind: 'column',
      keyFirst: !!(c.is_primary_key || c.is_identity),
      rankBoost: boost,
    }))
}

/** ON 条件位连接条件（joincond.planJoinConditions）异步占位：结果本身即候选数组
 * （thenOptions 标记——与异步列的 then→行映射区分）。 */
function pushJoinConditions(list, ctx, scopeTables, catalog, fixedLeft = null, pending = []) {
  if (!scopeTables || scopeTables.length < 2) return
  const seq = ++pendingSeq
  list.push({
    title: `__pending_join_${seq}`,
    subtitle: '', kind: 'join', hidden: true,
    thenOptions: true,
    then: planJoinConditions({ ctx, scopeTables, catalog, fixedLeft, pending }).catch(() => []),
  })
}

export { orderAndCap }

/**
 * CM6 completion source（引擎包装层）：识别层（树优先→B 回退）→ 作用域双算择优 →
 * build → 异步列解析（落定后统一去重）→ 映射 CM 选项。
 * 坐标接缝：classifyTree 产批内坐标，此处统一 +treeInfo.start 平移到文档坐标。
 */
export function makeCompletionSource(catalog) {
  return async function sqlComplete(context) {
    const { state, pos } = context
    const docText = state.sliceDoc(0, state.doc.length)
    const explicit = context.explicit === true

    // 目录快照过期 → 刷新（面板连接后目录会冻结，新建的函数/表否则永远补不出来）。
    // 打字中的补全后台刷新（本次用旧快照，下一次击键即新）；Ctrl+Space 显式补全
    // 等刷新落地，当次就用新目录。
    let cat = catalog
    if (catalog?.ensureFresh) {
      try {
        const pending = catalog.ensureFresh({ force: explicit })
        if (explicit && pending) {
          const fresh = await pending
          if (fresh) cat = { ...catalog, objects: fresh }
        }
      } catch { /* 刷新失败不影响补全 */ }
    }

    // 通道 A：批内同步解析（异常/超限静默回退 B——"不许炸补全"）
    let treeInfo = null
    if ((TREE_CLASSIFY_ENABLED || TREE_SCOPE_ENABLED) && docText.length <= MAX_TREE_DOC) {
      try { treeInfo = parseAt(docText, pos) } catch (e) { warnTree(e) }
    }

    // classify：树优先 → B 回退
    let fromTree = false
    let ctx = null
    if (TREE_CLASSIFY_ENABLED && treeInfo) {
      try {
        ctx = classifyTree(treeInfo)
        if (ctx) {
          fromTree = true
          ctx.replaceStart += treeInfo.start   // 批内 → 文档坐标
          ctx.replaceEnd += treeInfo.start
        }
      } catch (e) { warnTree(e); ctx = null }
    }
    if (!ctx) ctx = classify(docText, pos)
    if (!ctx) {
      // 空词根：Ctrl+Space 强弹关键字（无门=不过滤）——保持 B 时序（先于串抑制）
      if (explicit) {
        const list = []
        appendKeywords(list, '', { gate: null })
        return { from: pos, options: toCm(orderAndCap(list, ''), catalog), filter: false }
      }
      return null
    }
    // 光标在串/注释内抑制（B 字符扫描版主判——树不可靠：@skip 注释不进树/未闭合串无节点）
    if (insideStringOrComment(docText, pos)) return null
    // ON 后空词根不自动弹（LegacySQL 口径：空格不触发；Ctrl+Space 显式才出连接条件）
    if (ctx.mode === 'joinOn' && !ctx.prefix && !explicit) return null

    // general 位关键字门：树优先（null=回落 B.allowedAt）
    if (ctx.mode === 'general' && fromTree) {
      let g = null
      try { g = gateFromTree(treeInfo) } catch (e) { warnTree(e) }
      ctx.keywordGate = g ?? allowedAt(docText, ctx.replaceStart)
    }
    // 隐式语句边界放宽（树/B 两通道统一，B 通道 classify 已算过——幂等）：上句无分号写完，
    // 新语句起始词不被上句子句门挡掉（种子案例：WHERE … = 123 后 SEl 不出 SELECT）
    if (ctx.mode === 'general') {
      ctx.keywordGate = relaxAtStatementBoundary(docText, ctx.replaceStart, ctx.prefix, ctx.keywordGate)
    }

    // 位期望：该语法位「应出现什么类型」（relax 之后、作用域竞争之前；方案 §6.4）。
    // 只在 general 位判定——member/joinOn/objectAfterFrom/tableHint/EXEC 位沿用各自口径。
    ctx.expectation = EXPECT.GENERAL
    if (ctx.mode === 'general' && !ctx.execPosition) {
      ctx.expectation = expectationAt({
        text: docText, wordStart: ctx.replaceStart, prefix: ctx.prefix, gate: ctx.keywordGate,
        snippetTriggers: SNIPPETS.map((s) => s.prefix),
      })
    }
    // 谓词尾细分：x NOT 后（后置否定）——短语全关，NOT-* 选中会插成 NOT NOT …
    ctx.predTailNot = ctx.expectation === EXPECT.PRED_TAIL && tailWord(docText, ctx.replaceStart) === 'NOT'

    // 作用域双算择优：A（结构树帧作用域）与 B（正则）竞争；A 异常/贫瘠让位。
    // B 先截到最近语句起点再扫——无分号新语句不是批界（scanBoundaries 只认 ;/GO），
    // 不截会把上一条语句的表混进新语句作用域（用户实录：SELECT *\nfr 出上句列）
    const stmtStart = statementStartBefore(docText, ctx.replaceStart)
    const textBefore = docText.slice(stmtStart, ctx.replaceStart)
    ctx.stmtStart = stmtStart   // 成员位绑定链用：当前语句内的表引用优先（appendMembers）
    let scopeTables
    if (TREE_SCOPE_ENABLED && treeInfo) {
      let modelA = null
      try { modelA = scopeFromTree(treeInfo) } catch (e) { warnTree(e) }
      const modelB = { tables: aliasMap(textBefore), caretInFrame: false, errors: -1, source: 'regex' }
      const winner = pickScope(modelA, modelB)
      scopeTables = winner ? winner.tables : []
    } else {
      scopeTables = aliasMap(textBefore)
    }
    // 批内临时表/表变量自采（不在目录，CREATE TABLE #t / DECLARE @t TABLE / SELECT INTO #t）；
    // 同名树引用（FROM #t a）列未知时原地升级（kind→temp + 列），既有别名绑定保留
    const temps = tempTables(docText.slice(0, ctx.replaceStart))
    for (const t of temps) {
      const k = t.table.toLowerCase()
      // SELECT * INTO 星号形态：FROM 内表经目录透传列（冷缓存列未知保持表名候选）
      if (!t.columnsKnown && t.fallback) {
        const cols = catalog.peekColumns?.(t.fallback.schema, t.fallback.table)
        if (cols?.length) { t.columns = cols.map((c) => c.name); t.columnsKnown = true }
      }
      const exist = scopeTables.find((x) => (x.table ?? '').toLowerCase() === k)
      if (exist) {
        if (!exist.columnsKnown && t.columnsKnown) {
          exist.columns = t.columns
          exist.columnsKnown = true
          if (k.startsWith('#') || k.startsWith('@')) exist.kind = 'temp'
        }
        continue
      }
      scopeTables.push(t)
    }
    // 批内标量变量合入（表变量已由 tempTables 登记，同名跳过）
    for (const v of batchVariables(docText.slice(0, ctx.replaceStart))) {
      if (scopeTables.some((x) => (x.table ?? '').toLowerCase() === v.table.toLowerCase())) continue
      scopeTables.push(v)
    }

    // 常用对象优先（设置开关）：宿主历史频率表作为排序权重
    const rankOf = cat?.features?.rankByUsage && typeof cat.usageRank === 'function' ? cat.usageRank : null

    const pending = []   // 后台预取（弹窗不等待；解决值=是否带来候选，宿主就绪后重触发）
    const built = build(ctx, cat, scopeTables, pending)
    let options = built.options
    const posHint = derivePositionHint(ctx)   // 语义位提示（异步列 rankBoost 赋值依据）
    // 异步列解析（pending 项）：等全部落定，与同步自备列统一去重（title 忽略大小写）后排序
    const pendings = options.filter((o) => o.then)
    if (pendings.length) {
      const resolved = await Promise.all(pendings.map(async (p) => {
        try {
          const res = await p.then
          if (p.thenOptions) return res ?? []
          return columnOptions(res, p._posBoost ?? posHint, ctx.prefix)
        } catch { return [] }
      }))
      const nonPending = options.filter((o) => !o.then)
      const seenT = new Set()
      const merged = []
      for (const o of [...nonPending, ...resolved.flat()]) {
        const k = (o.title ?? '').toUpperCase()
        if (seenT.has(k)) continue
        seenT.add(k)
        merged.push(o)
      }
      options = orderAndCap(merged, ctx.prefix, rankOf)
    }
    const cmOptions = toCm(options, cat)
    if (!cmOptions.length && pending.length) {
      // 零候选但有元数据在途：LegacySQL「目录加载中…」提示行——保持弹窗打开，
      // 就绪后宿主重触发把真实候选换进来（否则闭态零候选=弹窗永不出现）
      return { from: ctx.replaceStart, options: [loadingHint()], filter: false, pending }
    }
    // 引擎已按 Match 口径过滤并排好序（LegacySQL 同款）——关掉 CM6 二次过滤：
    // 其单字符规则只认开头（a.f 条件 a.fID = b.fID 会被滤掉），且会按自身匹配分重排。
    // 命中区间自备（filter:false 时 CM 不再算 match，需 getMatch 才有加粗）。
    return {
      from: ctx.replaceStart,
      options: cmOptions,
      filter: false,
      getMatch: (o) => matchRanges(o.label, ctx.prefix),
      pending: pending.length ? pending : undefined,
    }
  }
}

/** 元数据加载中提示行（LegacySQL 同名提示；不可插入，仅撑住弹窗等重触发）。 */
function loadingHint() {
  return { label: '目录加载中…', detail: '', type: cmType('keyword'), apply: () => {} }
}

function toCm(list, catalog) {
  const out = []
  let i = 0
  for (const o of list) {
    if (o.hidden) continue
    out.push({
      label: o.title,
      detail: o.subtitle ?? '',
      type: cmType(o.kind),
      // CM 会按自身匹配分重排（分差可达 ±2000）——引擎序即最终序，用序号 boost 压过匹配分
      boost: (list.length - i++) * 4000,
      apply: o.kind === 'snippet' && o.snippet
        ? (view, _c, from, to) => insertSnippet(view, from, to, o.snippet)
        : o.insert ?? undefined,
      info: o.info,
    })
  }
  return out
}

/** kind → CM 类型徽标（中文字，CSS ::before 渲染）——P3 chunk 通道复用同表。 */
export function cmType(kind) {
  // 类型徽标=中文字（与 LegacySQL SqlCompletionPopup.KindBadgeConverter 同表；CM icon span
  // 类名带该字，CSS ::before 渲染）
  switch (kind) {
    case 'table': case 'cte': case 'derived': case 'values': case 'temp': return '表'
    case 'variable': return '变'
    case 'view': return '视'
    case 'synonym': return '同'
    case 'proc': return '过'
    case 'func': case 'tvf': return '函'
    case 'seq': return '序'
    case 'column': return '列'
    case 'schema': return '架'
    case 'join': return '连'
    case 'keyword': return '键'
    case 'snippet': return '片'
    default: return '·'
  }
}

/** 光标是否在字符串/注释内（不弹窗）。 */
function insideStringOrComment(text, caret) {
  let i = 0
  let inLine = false
  let inBlock = 0
  let inStr = false
  let inBracket = false
  const n = Math.min(caret, text.length)
  while (i < n) {
    const c = text[i]
    if (inLine) { if (c === '\n') inLine = false; i++; continue }
    if (inBlock > 0) {
      if (c === '/' && text[i + 1] === '*') { inBlock++; i += 2; continue }
      if (c === '*' && text[i + 1] === '/') { inBlock--; i += 2; continue }
      i++; continue
    }
    if (inStr) {
      if (c === "'") { if (text[i + 1] === "'") i += 2; else { inStr = false; i++ } continue }
      i++; continue
    }
    if (inBracket) {
      if (c === ']') { if (text[i + 1] === ']') i += 2; else { inBracket = false; i++ } continue }
      i++; continue
    }
    if (c === '-' && text[i + 1] === '-') { inLine = true; i += 2; continue }
    if (c === '/' && text[i + 1] === '*') { inBlock = 1; i += 2; continue }
    if (c === "'") { inStr = true; i++; continue }
    if (c === '[') { inBracket = true; i++; continue }
    i++
  }
  return inLine || inBlock > 0 || inStr
}

// 建表列约束/表级约束起始词（列名甄别跳过）
const TEMP_CONSTRAINT_WORDS = new Set(['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK', 'DEFAULT'])

/** 顶层逗号分段（括号深度配平） */
function splitTopCommas(text) {
  const segs = []
  let d = 0
  let cur = ''
  for (const ch of text) {
    if (ch === '(') d++
    else if (ch === ')') d--
    if (ch === ',' && d === 0) { segs.push(cur); cur = '' } else cur += ch
  }
  if (cur.trim()) segs.push(cur)
  return segs
}

/** 建表列清单提取（列名 = 段首标识符，段首为约束词的段跳过） */
function tempColumns(colsText) {
  const cols = []
  for (const seg of splitTopCommas(colsText)) {
    const m = seg.match(/^\s*\[?([A-Za-z_][\w$]*)\]?\s+[A-Za-z]/)
    if (m && !TEMP_CONSTRAINT_WORDS.has(m[1].toUpperCase())) cols.push(m[1])
  }
  return cols
}

/** 配平括号终点（openIdx 指向 '('；失衡返回 -1） */
function balancedClose(text, openIdx) {
  let d = 0
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '(') d++
    else if (text[i] === ')') { d--; if (d === 0) return i }
  }
  return -1
}

/** 批内临时表/表变量自采（语料反馈：INSERT INTO # 不出 #tmpMoNo——临时表不在目录）：
 * CREATE TABLE #t (cols) / DECLARE @t TABLE (cols) / SELECT … INTO #t（列 best-effort
 * 取选择项末标识符，含 * 则列未知仅出表名）。扫注释剥离后的全文（动态串建表也算——
 * 批内同名先建者胜）。 */
export function tempTables(textBefore) {
  const out = []
  const seen = new Set()
  const push = (t) => {
    const k = t.table.toLowerCase()
    if (seen.has(k)) return
    seen.add(k)
    out.push(t)
  }
  const text = textBefore.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ')
  const add = (name, openIdx, mIdx) => {
    const close = balancedClose(text, openIdx)
    const columns = close > openIdx ? tempColumns(text.slice(openIdx + 1, close)) : []
    push({ schema: null, table: name, alias: name, kind: 'temp', columns, columnsKnown: columns.length > 0, from: mIdx })
  }
  let m
  const reCt = /create\s+table\s+([^;()]*?)\s*\(/gi
  while ((m = reCt.exec(text))) {
    const nm = (m[1].match(/[#@][\w$]+/) || [])[0]
    if (!nm) continue
    add(nm, m.index + m[0].length - 1, m.index)
  }
  const reDt = /declare\s+(@[\w$]+)\s+table\s*\(/gi
  while ((m = reDt.exec(text))) {
    add(m[1], m.index + m[0].length - 1, m.index)
  }
  const reInto = /\binto\s+(#[\w$]+)(?![\w$])/gi
  while ((m = reInto.exec(text))) {
    const before = text.slice(0, m.index).toLowerCase()
    const idx = before.lastIndexOf('select')
    if (idx < 0) continue
    const listText = text.slice(idx + 6, m.index)
    const star = listText.includes('*')
    const columns = star
      ? []
      : splitTopCommas(listText)
        .map((item) => { const ids = item.match(/[A-Za-z_][\w$]*/g); return ids ? ids[ids.length - 1] : null })
        .filter(Boolean)
    const entry = { schema: null, table: m[1], alias: m[1], kind: 'temp', columns, columnsKnown: columns.length > 0, from: m.index }
    if (star) {
      // SELECT * INTO：列未知，FROM 内表作 fallback（合入时经目录透传——语料实证）
      const fm = text.slice(m.index, m.index + 200).match(/\bfrom\s+((?:\[[^\]]+\]|[\w$]+)(?:\.(?:\[[^\]]+\]|[\w$]+))?)/i)
      if (fm) {
        const segs = fm[1].replace(/[[\]]/g, '').split('.')
        entry.fallback = { schema: segs.length >= 2 ? segs[segs.length - 2] : null, table: segs[segs.length - 1] }
      }
    }
    push(entry)
  }
  return out
}

/** 批内标量变量自采（语料反馈 SET @tot = @s 零候选）：剥注释与串后的一切 @ 词
 * （声明/赋值/使用位全算——SSMS 同款全批变量提示；表变量由 tempTables 承担，
 * 合入时同名跳过） */
export function batchVariables(textBefore) {
  const text = textBefore.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'((?:[^']|'')*)'/g, ' ')
  const out = []
  const seen = new Set()
  const re = /@[\w$]+/g
  let m
  while ((m = re.exec(text))) {
    const k = m[0].toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ schema: null, table: m[0], alias: m[0], kind: 'variable', columns: [], columnsKnown: false, from: m.index })
  }
  return out
}

/** 语句内 FROM/JOIN 表源 → {alias/schema/table}（容错扫描；别名>表名）。输入应为
 * 截断到最近语句起点后的文本（测试直接消费，导出）。 */
export function aliasMap(textBefore) {
  const src = textBefore
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'((?:[^']|'')*)'/g, ' ')
  const map = []
  const tokenRe = /(FROM|JOIN)\s+((?:\[[^\]]+\]|[\w#@$]+)(?:\.(?:\[[^\]]+\]|[\w#@$]+))?)(\s+(?:WITH\s*\([^)]*\)|AS\s+)?(?:\[[^\]]+\]|[\w#@$]+))?/gi
  let m
  while ((m = tokenRe.exec(src))) {
    const dotted = m[2].replace(/[[\]]/g, '')
    const tail = (m[3] ?? '').trim().replace(/^AS\s+/i, '').replace(/WITH\s*\([^)]*\)/gi, '').replace(/[[\]]/g, '').trim()
    const segs = dotted.split('.')
    let schema = null
    let table = null
    let alias = null
    if (segs.length === 2) { schema = segs[0]; table = segs[1] } else table = segs[0]
    if (tail && !KEYWORDS.has(tail.toUpperCase())) alias = tail
    if (table && !KEYWORDS.has(table.toUpperCase())) {
      if (!map.some((e) => e.table.toLowerCase() === table.toLowerCase() && (e.alias ?? '').toLowerCase() === (alias ?? '').toLowerCase())) {
        map.push({ schema, table, alias })
      }
    }
  }
  return map
}

// FUNCTIONS re-export kept for potential callers
export { FUNCTIONS }
