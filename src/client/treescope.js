// 通道 A：结构化语法树作用域（方案 内部设计文档 §3.2，v4）。
// 自研结构化 Lezer 文法（grammar/tsql.grammar）按批同步解析，产出层级树：
// 帧链 = SelectStmt 嵌套；UNION 对侧经 UnionTail 断链隔离；CTE = 所属 WithStmt 的 CteDef；
// 派生表/VALUES 自备列；孤儿目标（无帧位）兜底。坐标契约：**全部函数批内坐标进出**，
// 调用方（complete.js）在接缝处 ±batchStart。任何异常由调用方 try/catch 回退通道 B。

import { parser } from './grammar/tsql-parser.js'
import * as T from './grammar/tsql-parser.terms.js'
import {
  GATE_AFTER_WHERE_EXPR, GATE_AFTER_ON_EXPR, GATE_SELECT_EXPR, GATE_AFTER_GROUP_ORDER,
  GATE_CASE_EXPR, GATE_CASE_START, GATE_AFTER_TABLE_SOURCE, GATE_AFTER_TABLE_SOURCE_NO_WITH,
} from './keywordgate.js'
import { joinOnWordStart, wordBeforeOn, onConditionHeadAt } from './joincond.js'

export const MAX_TREE_DOC = 512 * 1024

// ── 批定位 ──

const isWordChar = (c) => /[A-Za-z0-9_@#$]/.test(c)

/** 批界扫描（; / GO 词 / 空行+语句头）；跳串/注释/括号名，深度 0 才有效。返回各批起点。 */
function scanBoundaries(text) {
  const b = []
  const n = text.length
  let i = 0
  let depth = 0
  while (i < n) {
    const c = text[i]
    if (c === '-' && i + 1 < n && text[i + 1] === '-') { while (i < n && text[i] !== '\n') i++; continue }
    if (c === '/' && i + 1 < n && text[i + 1] === '*') {
      // 嵌套计数——与 parser 的外部 BlockComment 扫描器同语义（批界不得切进注释中间）
      i += 2
      let depth = 1
      while (i < n && depth > 0) {
        if (text[i] === '/' && i + 1 < n && text[i + 1] === '*') { i += 2; depth++; continue }
        if (text[i] === '*' && i + 1 < n && text[i + 1] === '/') { i += 2; depth--; continue }
        i++
      }
      i = Math.min(n, i + 0)
      continue
    }
    if (c === "'") { i++; while (i < n) { if (text[i] === "'") { if (i + 1 < n && text[i + 1] === "'") i += 2; else { i++; break } } else i++ } continue }
    if (c === '"') { i++; while (i < n) { if (text[i] === '"') { if (i + 1 < n && text[i + 1] === '"') i += 2; else { i++; break } } else i++ } continue }
    if (c === '[') { i++; while (i < n) { if (text[i] === ']') { if (i + 1 < n && text[i + 1] === ']') i += 2; else { i++; break } } else i++ } continue }
    if (c === '(') { depth++; i++; continue }
    if (c === ')') { if (depth > 0) depth--; i++; continue }
    if (depth > 0) { i++; continue }
    if (c === ';') { b.push(i + 1); i++; continue }
    if (c === '\n') { i++; continue }   // 空行不切批（T-SQL 批界只有 GO 与 ;；空行是排版）
    if ((c === 'G' || c === 'g') && text.slice(i, i + 2).toUpperCase() === 'GO'
      && (i === 0 || !isWordChar(text[i - 1])) && (i + 2 >= n || !isWordChar(text[i + 2]))) {
      b.push(i + 2); i += 2; continue
    }
    i++
  }
  return b
}

/** 光标所在批；>MAX_TREE_DOC 或空文返回 null（全链回退 B）。 */
export function batchAt(text, caret) {
  if (!text || text.length > MAX_TREE_DOC) return null
  const b = scanBoundaries(text)
  let start = 0
  let end = text.length
  for (const p of b) {
    if (p <= caret && p > start) start = p
    if (p > caret && p < end) { end = p; break }
  }
  return { batchText: text.slice(start, end), batchStart: start }
}

/** 全文批区间列表（差分测试 / lint 全篇扫描用；批界=GO/;/空行，跳串/注释/括号名）。 */
export function batchRanges(text) {
  if (!text) return []
  const b = scanBoundaries(text)
  const out = []
  let prev = 0
  for (const p of b) {
    if (p <= prev) continue
    out.push({ start: prev, end: p })
    prev = p
  }
  if (prev < text.length) out.push({ start: prev, end: text.length })
  return out.filter((r) => r.end > r.start)
}

/** 解析光标批 → {tree, text, start, caret}（批内坐标）。 */
export function parseAt(text, caret) {
  const b = batchAt(text, caret)
  if (!b) return null
  const tree = parser.parse(b.batchText)
  return { tree, text: b.batchText, start: b.batchStart, caret: caret - b.batchStart }
}

// ── 节点助手 ──

const textOf = (n, text) => text.slice(n.from, n.to)

/** 标识符文本：剥 [ ]（]] 反转义）。 */
function idText(raw) {
  let s = raw
  if (s.startsWith('[')) s = s.slice(1)
  if (s.endsWith(']')) s = s.slice(0, -1)
  return s.replace(/]]/g, ']')
}
const nodeIdText = (n, text) => idText(textOf(n, text))

const isIdNode = (n) => n.type.id === T.Identifier || n.type.id === T.BracketName
const isDotSink = (n, text) => !!n && n.type.id === T.SinkAtom && textOf(n, text) === '.'

function childrenOf(n, id) {
  const out = []
  if (!n) return out
  for (let c = n.firstChild; c; c = c.nextSibling) if (c.type.id === id) out.push(c)
  return out
}
function childOf(n, id) {
  if (!n) return null
  for (let c = n.firstChild; c; c = c.nextSibling) if (c.type.id === id) return c
  return null
}
function hasAncestor(n, id) {
  for (let p = n.parent; p; p = p.parent) if (p.type.id === id) return true
  return false
}
function ancestorOf(n, id) {
  for (let p = n.parent; p; p = p.parent) if (p.type.id === id) return p
  return null
}
/** 自身或祖先中首个该类型节点（光标落在容器自身边界时 resolveInner 可能返回容器本身）。 */
function within(n, id) {
  for (let p = n; p; p = p.parent) if (p.type.id === id) return p
  return null
}
/** 位置等价（SyntaxNode 不保证实例恒等——按区间比对）。 */
const sameNode = (a, b) => !!a && !!b && a.from === b.from && a.to === b.to

/** sink 顶层的词元分类：{kind:'id',name} | {kind:'as'} | {kind:'dot'} | {kind:'other'}。
 * 匿名规则（parenGroup/listBody/exprBody）内联，括号与逗号 token 直接出现在 sink 顶层。 */
function sinkKind(n, text) {
  if (!n) return { kind: 'other' }
  if (n.type.id !== T.SinkAtom) {
    const s = textOf(n, text)
    return { kind: s === ',' ? 'comma' : s === '.' ? 'dot' : 'other' }
  }
  if (isDotSink(n, text)) return { kind: 'dot' }
  const atom = childOf(n, T.Atom)
  if (atom) {
    for (const idt of [T.Identifier, T.BracketName]) {
      const x = childOf(atom, idt)
      if (x) return { kind: 'id', name: nodeIdText(x, text) }
    }
    return { kind: 'other' }   // Number/String/Op/CaseExpr
  }
  if (childOf(n, T.kwAs)) return { kind: 'as' }
  const bn = childOf(n, T.BracketName)
  if (bn) return { kind: 'id', name: nodeIdText(bn, text) }
  return { kind: 'other' }
}

/** 遍历节点子树（不回调自身；跳过 SelectStmt 子树——不下钻子查询帧）。 */
function treeWalk(n, fn) {
  for (let c = n.firstChild; c; c = c.nextSibling) {
    if (c.type.id === T.SelectStmt) continue
    fn(c)
    treeWalk(c, fn)
  }
}
/** 全量遍历（含 SelectStmt 子树）。 */
function walkAll(n, fn) {
  for (let c = n.firstChild; c; c = c.nextSibling) {
    fn(c)
    walkAll(c, fn)
  }
}
function collectNodes(root, id, out) {
  const n = root.topNode ?? root   // Tree → topNode（Tree 无 firstChild 遍历）
  walkAll(n, (c) => { if (c.type.id === id) out.push(c) })
}
function depthOf(n) {
  let d = 0
  for (let p = n.parent; p; p = p.parent) d++
  return d
}

// ── 成员位 / 上下文分类（classifyTree）──

/**
 * 光标处补全上下文（结构树版，与 B 通道 classify 同形契约）。
 * 词根/限定链用 B 同口径文本回扫（关键字 token 被树省略——纯树定位不可靠）；
 * 树负责模式定位（objectAfterFrom/execPosition/joinOn/tableHint）与成员位判定增强。
 * @returns {{mode,prefix,replaceStart,replaceEnd,qualifier?,parents?,execPosition?}|null}
 */
export function classifyTree({ tree, text, caret }) {
  if (caret <= 0 || caret > text.length) return null
  // 词根回扫（B 同字符集：标识符/点/括号名）
  let i = caret - 1
  while (i >= 0 && /[A-Za-z0-9_$#@.[\]]/.test(text[i])) i--
  const start = i + 1
  if (start >= caret) {
    // ON 条件位空词根（Ctrl+Space 出连接条件；B 门失效时用 OnClause 结构兜底）
    const onAt = joinOnWordStart(text, caret)
    if (onAt >= 0) {
      return { mode: 'joinOn', prefix: '', replaceStart: caret, replaceEnd: caret, joinOnHead: wordBeforeOn(text, onAt) }
    }
    const node = tree.resolveInner(Math.max(0, caret - 1), -1)
    const on = node && within(node, T.OnClause)
    if (on && text.slice(on.from + 2, caret).trim() === '') {
      return { mode: 'joinOn', prefix: '', replaceStart: caret, replaceEnd: caret, joinOnHead: wordBeforeOn(text, on.from) }
    }
    return null
  }
  const token = text.slice(start, caret)
  const rootNode = tree.resolveInner(Math.max(start, caret - 1), -1)

  // 尾点成员位：dbo. / o. / a.b.
  if (token.endsWith('.')) {
    const segs = token.slice(0, -1).split('.').filter(Boolean)
    const qRaw = segs[segs.length - 1] ?? ''
    if (!isPlausibleQualifier(qRaw)) return null
    const parents = segs.map(idText)
    const ctx = {
      mode: 'member', prefix: '', replaceStart: caret, replaceEnd: caret,
      qualifier: idText(qRaw), parents,
    }
    const head = onHeadForMember(rootNode, text, start)
    if (head != null) ctx.joinOnHead = head
    return ctx
  }
  // 带点词根：dbo.Or / o.Id / db.s.t（B 逻辑：末点前一段=qualifier）
  const dot = token.lastIndexOf('.')
  if (dot >= 0) {
    const prefix = token.slice(dot + 1)
    const qsegs = token.slice(0, dot).split('.').filter(Boolean)
    const qRaw = qsegs[qsegs.length - 1] ?? ''
    if (isPlausibleQualifier(qRaw)) {
      const ctx = {
        mode: 'member', prefix, replaceStart: start + dot + 1, replaceEnd: caret,
        qualifier: idText(qRaw),
        parents: [...qsegs.map(idText), prefix],
      }
      const head = onHeadForMember(rootNode, text, start)
      if (head != null) ctx.joinOnHead = head
      return ctx
    }
    return { mode: 'general', prefix, replaceStart: start + dot + 1, replaceEnd: caret }
  }

  // 无点词根：模式由树定位（词根节点覆盖时才用其祖先——防"前一 token 的祖先"误导）。
  // 用词内位置 caret-1 解析：尾随零宽 ⚠（残缺点贴光标）不含词内字符，不会抢走词根节点。
  const prefix = token
  const node = rootNode
  const coversWord = !!node && node.from <= start && node.to >= caret

  if (node && within(node, T.Hint)) {
    return { mode: 'tableHint', prefix, replaceStart: start, replaceEnd: caret }
  }
  const on = node && within(node, T.OnClause)
  if (on) {
    // joinOn：ON 词后首词，或 ON 谓词区 AND/OR 续写位（B 扫词；门失效时结构兜底首词）
    const onAt = joinOnWordStart(text, start)
    if (onAt >= 0) {
      return { mode: 'joinOn', prefix, replaceStart: start, replaceEnd: caret, joinOnHead: wordBeforeOn(text, onAt) }
    }
    if (on.from + 2 <= start && text.slice(on.from + 2, start).trim() === '') {
      return { mode: 'joinOn', prefix, replaceStart: start, replaceEnd: caret, joinOnHead: wordBeforeOn(text, on.from) }
    }
  }
  if (coversWord) {
    if (within(node, T.ExecStmt) && ancestorOf(node, T.DottedName)) {
      return { mode: 'general', prefix, replaceStart: start, replaceEnd: caret, execPosition: true }
    }
    if (within(node, T.FromClause) && ancestorOf(node, T.DottedName)) {
      return { mode: 'objectAfterFrom', prefix, replaceStart: start, replaceEnd: caret }
    }
    for (const st of [T.InsertStmt, T.UpdateStmt, T.DeleteStmt]) {
      const s = within(node, st)
      if (!s) continue
      const dnx = ancestorOf(node, T.DottedName)
      const tn = childOf(s, T.TargetName)
      if (dnx && (sameNode(childOf(tn, T.DottedName), dnx) || sameNode(childOf(tn, T.OpenDotted), dnx) || within(node, T.SelectInto))) {
        return { mode: 'objectAfterFrom', prefix, replaceStart: start, replaceEnd: caret }
      }
    }
  }
  return { mode: 'general', prefix, replaceStart: start, replaceEnd: caret }
}

/** 成员位若处于 ON 条件首位（ON 首词 / ON 区 AND/OR 后）→ ON 前紧邻词（刚 JOIN 表）。
 * B 扫词为主；ON 首词另用 OnClause 结构兜底（表源三段名 + WITH 提示时 B 门会失效）。 */
function onHeadForMember(node, text, start) {
  const head = onConditionHeadAt(text, start)
  if (head != null) return head
  const on = node && within(node, T.OnClause)
  if (on && on.from + 2 <= start && text.slice(on.from + 2, start).trim() === '') {
    return wordBeforeOn(text, on.from)
  }
  return null
}

/** 限定词形态判定（B 同口径：字母/_/@/#/[ 或中文开头）。 */
function isPlausibleQualifier(q) {
  if (!q) return false
  return /[A-Za-z_@#[\]]/.test(q[0]) || /[\u4e00-\u9fff]/.test(q[0])
}

// ── 关键字门（gateFromTree；null=回落 B.allowedAt）──

/** 结构树版关键字门。返回 GATE_* 集合引用；null 一律回落 B（树不可达的门由 B 兜底）。 */
export function gateFromTree({ tree, text, caret }) {
  const node = tree.resolveInner(caret, -1)
  if (!node) return null
  // CASE 区（含打字态/错误恢复态）：CaseExpr 尚缺 CaseWhen/kwEnd 时整块被 ⚠ 顶替，
  // resolveInner 常把光标节点本身还给 CaseExpr/CaseWhen——用 within（含自身）定位，
  // 否则漏到外围 WHERE/SELECT 门，把 WHEN 滤掉（用户实录：`AND CASE WH` 零候选）。
  // 「无 CaseWhen 分支」= 还在等 WHEN（简单 CASE 的判别式与 WHEN 同位，B 通道
  // GATE_CASE_START 同口径），不能按外围子句门处理。
  const ce = within(node, T.CaseExpr)
  if (ce) {
    const kw = childOf(ce, T.kwCase)
    if (!childOf(ce, T.CaseWhen) || (kw && caret <= kw.to)) return GATE_CASE_START
    return GATE_CASE_EXPR
  }
  for (let p = node; p; p = p.parent) {
    switch (p.type.id) {
      case T.WhereClause:
      case T.HavingClause:
        return GATE_AFTER_WHERE_EXPR
      case T.OnClause:
        return GATE_AFTER_ON_EXPR
      case T.GroupClause:
      case T.OrderClause:
        return GATE_AFTER_GROUP_ORDER
      case T.SelectList: {
        // WITH CTE 区（用户实录七）：CTE 体后语句未真正起头时，错误恢复会把词根挂进
        // WithStmt 直属主查询的隐式 SelectList（SELECT 不在该门内）；父链
        // WithStmt→Statement→SelectStmt→SelectList 一律让位 B（WITH 区门：CTE 名后
        // {AS} / 体后语句词）——真起头后 B 同样倒扫到主 SELECT 给 SELECT_EXPR，两通道等价
        const stmt = p.parent
        if (stmt && stmt.type.id === T.SelectStmt) {
          let gp = stmt.parent
          if (gp && gp.type.id === T.Statement) gp = gp.parent
          if (gp && gp.type.id === T.WithStmt) return null
          // CTE 体/子查询首词（语料反馈：`WITH xyz AS (sel` 自动闭合括号形态）——
          // 错误恢复把首词挂进无 kwSelect 的 SelectStmt，门会给 SELECT_EXPR 滤掉 SELECT；
          // 无 kwSelect = 语句未真正起头，让位 B（B 门含 SELECT）
          if (!childOf(stmt, T.kwSelect)) return null
        }
        return GATE_SELECT_EXPR
      }
      case T.FromClause: {
        const ref = lastTableRefBefore(p, caret)
        if (!ref) return null
        const dnr = childOf(ref, T.DottedName)
        if (!dnr || caret <= dnr.to) return null   // 名字未完 → B 同口径（ids 计数）
        const hint = ref.type.id === T.NamedTable && childOf(ref, T.Hint)
        return hint ? GATE_AFTER_TABLE_SOURCE_NO_WITH : GATE_AFTER_TABLE_SOURCE
      }
      case T.UpdateStmt:
        return null   // SET 区/目标区 → B
      default:
        continue
    }
  }
  return null
}

/** FromClause 内光标处/前最后一个表引用（不下钻子查询帧）。 */
function lastTableRefBefore(fromClause, caret) {
  let last = null
  treeWalk(fromClause, (n) => {
    if ([T.NamedTable, T.TvfRef, T.DerivedTable, T.ValuesTable, T.ParenTableSource].includes(n.type.id)) {
      if (n.to <= caret || (n.from <= caret && caret <= n.to)) last = n
    }
  })
  return last
}

// ── 作用域提取（scopeFromTree）──

/**
 * 帧作用域模型：tables=[{schema,table,alias,db?,kind,columns?,columnsKnown?}]、
 * caretInFrame、errors（光标语句子树 ⚠，排除 from>=caret）、source='ast'。无表 → null。
 */
export function scopeFromTree({ tree, text, caret }) {
  const model = { tables: [], caretInFrame: false, errors: 0, source: 'ast' }
  const push = (t) => {
    // 去重键含 kind：同名 FROM 引用项（table）与 CTE/派生定义项并存不互吞
    const k3 = (t.alias ?? '').toLowerCase() + '\u0001' + (t.schema ?? '').toLowerCase() + '\u0001' + (t.table ?? '').toLowerCase()
    const key = k3 + '\u0001' + (['cte', 'derived', 'values'].includes(t.kind) ? t.kind : '')
    if (model.tables.some((x) => x._key === key)) return
    t._key = key
    model.tables.push(t)
  }

  // 光标帧 = 最深含光标 SelectStmt（非最小区间——UNION 左侧区间也含光标）
  const stmts = []
  collectNodes(tree, T.SelectStmt, stmts)
  let caretFrame = null
  let caretDepth = -1
  for (const s of stmts) {
    if (s.from <= caret && caret <= s.to) {
      const d = depthOf(s)
      if (d > caretDepth) { caretFrame = s; caretDepth = d }
    }
  }
  model.caretInFrame = !!caretFrame
  // 内层语句归属（DML 判定 + WITH 链用）：最深含光标的 Statement
  let stmtAt = null
  const allStmts = []
  collectNodes(tree, T.Statement, allStmts)
  for (const s of allStmts) {
    if (s.from <= caret && caret <= s.to && (!stmtAt || depthOf(s) > depthOf(stmtAt))) stmtAt = s
  }
  const stmtAtDml = !!stmtAt && [T.InsertStmt, T.UpdateStmt, T.DeleteStmt, T.MergeStmt].some((k) => childOf(stmtAt, k))
  if (!caretFrame && !stmtAtDml) {
    // 语句间兜底：完整位于光标前的帧中 to 最大者（并列取最浅=外层）。
    // DML 语句内不兜底——DML 的可见表是自己的目标/FROM（SSMS 口径：后句不混前句），
    // 否则 UPDATE 位会拿到上一条 SELECT 的帧（存量 bug）
    for (const s of stmts) {
      if (s.to <= caret && (!caretFrame || s.to > caretFrame.to
        || (s.to === caretFrame.to && depthOf(s) < depthOf(caretFrame)))) caretFrame = s
    }
  }

  if (caretFrame) {
    collectFrameTables(caretFrame, text, push, caret)
    // 祖先链：经 UnionTail 到达的 SelectStmt=UNION 左侧——不采其 FromClause，继续向上
    let viaUnion = false
    for (let p = caretFrame.parent; p; p = p.parent) {
      if (p.type.id === T.UnionTail) { viaUnion = true; continue }
      if (p.type.id === T.SelectStmt) {
        if (!viaUnion) collectFrameTables(p, text, push, caret)
        viaUnion = false
        continue
      }
      if (p.type.id === T.WithStmt) { collectCtes(p, text, push); viaUnion = false; continue }
      if (p.type.id === T.Statement) viaUnion = false
    }
  } else {
    collectOrphans(tree, text, push, caret)   // 无帧（含 DML 内）：DML 目标 + 帧外表引用
    if (stmtAt) {
      for (let p = stmtAt.parent; p; p = p.parent) {
        if (p.type.id === T.WithStmt) { collectCtes(p, text, push); break }
      }
    }
  }

  // CTE 实例化：FROM 引用名命中同帧 CTE 定义 → 该引用即 CTE 实例（FROM abc z 的 z），
  // 自备列透传到引用项——补全同步出列 / 列级校验 / hover 共用（appendMembers 名字回查的结构化前置）。
  // schema 限定的引用（dbo.abc）不受 CTE 遮蔽；CTE 定义项本身不动。
  const cteByName = new Map()
  for (const t of model.tables) {
    if (t.kind === 'cte' && t.columnsKnown) cteByName.set((t.table ?? '').toLowerCase(), t)
  }
  if (cteByName.size) {
    for (const t of model.tables) {
      if (t.kind !== 'table' || t.schema || t.db || !t.table) continue
      const def = cteByName.get(t.table.toLowerCase())
      if (!def) continue
      t.kind = 'cte'
      t.cteRef = true   // 引用项（非定义项）——joincond 配对时定义项让位
      t.columns = def.columns
      t.columnsKnown = true
    }
  }

  const stmtNode = caretFrame ? ancestorOf(caretFrame, T.Statement) : null
  if (stmtNode) {
    // 严格表达式区（谓词/SET 赋值）的 ⚠ 是 lint 红线素材，不代表表采集质量——计分排除，
    // 否则打字中间态会让 A/B 择优来回摆动（方案 内部设计文档 §5）
    walkAll(stmtNode, (n) => {
      if (n.type.isError && n.from < caret && !hasAncestor(n, T.PredExpr) && !hasAncestor(n, T.AssignList)) model.errors++
    })
  }

  if (!model.tables.length) return null
  model.tables.forEach((t) => delete t._key)
  return model
}

/** 帧直属表源：SelectStmt 的 Clause* → FromClause → TableSource（含 JOIN/APPLY/PIVOT 尾与逗号多表）。 */
function collectFrameTables(selectStmt, text, push, caret = -1) {
  for (const cl of childrenOf(selectStmt, T.Clause)) {
    const fc = childOf(cl, T.FromClause)
    if (!fc) continue
    for (const ts of childrenOf(fc, T.TableSource)) {
      treeWalk(ts, (n) => {
        if (n.type.id === T.TableRef) registerTableRef(n, text, push, caret)
      })
    }
  }
}

/** 表引用登记：表/TVF（点链≤3 段）、派生表/VALUES/组合括号（自备列+兜底列源）。
 * caret>=0 时跳过"正在打的残缺名"（FROM dbo. 的 dbo 不登记——防自我毒化成员位）。 */
function registerTableRef(ref, text, push, caret = -1) {
  if (ref.type.id === T.TableRef) {   // 解包 TableRef → NamedTable/TvfRef/...
    for (const idt of [T.NamedTable, T.TvfRef, T.DerivedTable, T.ValuesTable, T.ParenTableSource, T.ColonColonFn]) {
      const c = childOf(ref, idt)
      if (c) return registerTableRef(c, text, push, caret)
    }
    return
  }
  const kind = ref.type.id
  if (kind === T.ColonColonFn) {
    const dn = childOf(ref, T.DottedName)
    if (!dn) return
    const parts = childrenOf(dn, T.NamePart).map((p) => nodeIdText(p, text))
    if (!parts.length) return
    const aliasNode = childOf(ref, T.TableAlias)
    const alias = aliasNode ? aliasText(aliasNode, text) : parts[parts.length - 1]
    push({
      from: ref.from,   // 同别名跨语句歧义：成员位取 ≤光标 最近绑定（SQL 遮蔽语义）
      schema: parts.length >= 2 ? parts[parts.length - 2] : null,
      table: parts[parts.length - 1],
      alias,
      kind: 'tvf',
      columnsKnown: false,
    })
    return
  }
  if (kind === T.NamedTable || kind === T.TvfRef) {
    const dn = childOf(ref, T.DottedName)
    // OpenDotted（db..t 空段名，省略 schema 的跨库写法）：NamePart 挂在 OpenDotted 下
    const open = childOf(ref, T.OpenDotted)
    if (!dn && !open) return
    if (dn && caret >= 0 && dn.from <= caret && caret <= dn.to && text.slice(dn.from, caret).endsWith('.')) return
    const parts = dn
      ? childrenOf(dn, T.NamePart).map((p) => nodeIdText(p, text))
      : childrenOf(open, T.NamePart).map((p) => nodeIdText(p, text))
    if (!parts.length) return
    const aliasNode = childOf(ref, T.TableAlias)
    const alias = aliasNode ? aliasText(aliasNode, text) : parts[parts.length - 1]
    push({
      from: ref.from,
      // db..t 空段名按真值（SqlParser）口径记 schema 槽：dc_system..t → schema=dc_system
      schema: parts.length >= 2 ? parts[parts.length - 2] : null,
      table: parts[parts.length - 1],
      alias,
      db: parts.length >= 3 ? parts[parts.length - 3] : null,
      kind: kind === T.TvfRef ? 'tvf' : 'table',
      columnsKnown: false,
    })
    return
  }
  if (kind === T.DerivedTable || kind === T.ValuesTable || kind === T.ParenTableSource) {
    const aliasNode = childOf(ref, T.TableAlias)
    const alias = aliasNode ? aliasText(aliasNode, text) : null
    let columns = []
    let known = false
    const aliasCols = aliasNode && childOf(aliasNode, T.AliasCols)
    if (aliasCols) {
      const cl = childOf(aliasCols, T.ColList)
      columns = childrenOf(cl ?? aliasCols, T.ColName).map((a) => nodeIdText(a, text))
      known = columns.length > 0
    } else if (kind === T.DerivedTable) {
      const inner = childOf(ref, T.SelectStmt)
      if (inner) {
        const out = outputColumns(inner, text)
        columns = out.columns
        known = out.known
      }
    }
    push({
      from: ref.from,
      schema: null, table: alias ?? '?', alias,
      kind: kind === T.ValuesTable ? 'values' : 'derived',
      columns: known ? columns : [],
      columnsKnown: known,
    })
    if (!known) registerInnerFallback(ref, text, push)   // 列源兜底（B 承重墙对齐）
  }
}

function aliasText(aliasNode, text) {
  const a = childOf(aliasNode, T.AliasName)
  return a ? nodeIdText(a, text) : null
}

/** 列未知的派生/VALUES/组合括号：内部表引用登记为列源（全量遍历，进子查询帧）。 */
function registerInnerFallback(ref, text, push) {
  walkAll(ref, (n) => {
    if (n.type.id === T.NamedTable || n.type.id === T.TvfRef) registerTableRef(n, text, push)
  })
}

/** SelectList 输出列：逗号分组（匿名 "," token 不进树——按节点间隙文本判定）；
 * kwAs 后首标识符=别名；否则末个标识符（点链取末段）。任一组为 * 或采不到名 → known=false。 */
function outputColumns(selectStmt, text) {
  const sl = childOf(selectStmt, T.SelectList)
  if (!sl) return { columns: [], known: false }
  const groups = [[]]
  let prevTo = null
  for (let c = sl.firstChild; c; c = c.nextSibling) {
    if (prevTo !== null && text.slice(prevTo, c.from).includes(',')) groups.push([])
    groups[groups.length - 1].push(c)
    prevTo = c.to
  }
  const cols = []
  let known = true
  for (const g of groups) {
    if (!g.length) continue
    if (g.some((x) => textOf(x, text).includes('*'))) { known = false; continue }
    let name = null
    for (let i = 0; i < g.length; i++) {
      if (sinkKind(g[i], text).kind === 'as') {
        for (let j = i + 1; j < g.length; j++) {
          const k2 = sinkKind(g[j], text)
          if (k2.kind === 'id') { name = k2.name; break }
          if (k2.kind === 'dot') break
        }
        break
      }
    }
    if (name === null) {
      for (let i = g.length - 1; i >= 0; i--) {
        const k = sinkKind(g[i], text)
        if (k.kind === 'id') { name = k.name; break }
      }
    }
    if (name === null) known = false
    else cols.push(name)
  }
  return { columns: cols, known: known && cols.length > 0 }
}

/** WithStmt 的 CTE：名 + 显式列清单/体内输出列；列未知 → 体内表登记列源兜底。 */
function collectCtes(withStmt, text, push) {
  for (const cd of childrenOf(withStmt, T.CteDef)) {
    const nameNode = childOf(cd, T.Identifier)
    if (!nameNode) continue
    const name = nodeIdText(nameNode, text)
    let columns = []
    let known = false
    const cteCols = childOf(cd, T.CteCols)
    if (cteCols) {
      const cl = childOf(cteCols, T.ColList)
      columns = childrenOf(cl ?? cteCols, T.ColName).map((a) => nodeIdText(a, text))
      known = columns.length > 0
    } else {
      const body = childOf(cd, T.SelectStmt)
      if (body) {
        const out = outputColumns(body, text)
        columns = out.columns
        known = out.known
      }
    }
    // 内表 fallback（语料反馈：SELECT * 体列未知，xyz. 成员位经内表出列）
    let fallback = null
    if (!known && !cteCols) {
      const body = childOf(cd, T.SelectStmt)
      if (body) {
        walkAll(body, (n) => {
          if (fallback || n.type.id !== T.NamedTable) return
          const dn = childOf(n, T.DottedName)
          if (!dn) return
          const parts = childrenOf(dn, T.NamePart).map((p2) => nodeIdText(p2, text))
          if (parts.length) fallback = { schema: parts.length >= 2 ? parts[parts.length - 2] : null, table: parts[parts.length - 1] }
        })
        collectFrameTables(body, text, push)
      }
    }
    const def = {
      from: nameNode.from,
      schema: null, table: name, alias: name, kind: 'cte',
      columns: known ? columns : [], columnsKnown: known,
    }
    if (fallback) def.fallback = fallback
    push(def)
  }
}

/** kwInto 之后的第一个标识符（OUTPUT INTO 目标——sink 流里的普通 Identifier 原子，如 #tmpX）。 */
function afterInto(outputNode) {
  let seenInto = false
  let node = outputNode
  if (node.type && node.type.id === T.OutputInto) {
    // 已是实体节点
  } else if (node.parent) {
    node = node.parent
  }
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.type.id === T.kwInto) { seenInto = true; continue }
    if (!seenInto) continue
    if (c.type.id === T.SinkAtom) {
      const atom = childOf(c, T.Atom)
      const id = atom && (childOf(atom, T.Identifier) ?? childOf(atom, T.BracketName))
      if (id) return id
    }
    if (c.type.id === T.Identifier || c.type.id === T.BracketName) return c
  }
  return null
}

/** 无帧孤儿：不在任何 SelectStmt 子树下的表引用（UPDATE…FROM/DELETE 双 FROM 等）+ DML 目标。
 * 实引用先登记（appendMembers 别名首中拿到带 schema 的真表），裸目标殿后。 */
function collectOrphans(tree, text, push, caret = -1) {
  const refs = []
  collectNodes(tree, T.NamedTable, refs)
  collectNodes(tree, T.TvfRef, refs)
  for (const r of refs) {
    if (!hasAncestor(r, T.SelectStmt)) registerTableRef(r, text, push, caret)
  }
  // OUTPUT INTO 目标（inserted.* 写入临时表——对批内后续语句可见）
  const outs = []
  collectNodes(tree, T.OutputInto, outs)
  for (const o of outs) {
    const nameNode = afterInto(o)
    if (!nameNode) continue
    const name = nodeIdText(nameNode, text)
    if (name) {
      push({
        schema: null,
        table: name,
        alias: name,
        kind: 'table', columnsKnown: false,
      })
    }
  }
  for (const st of [T.InsertStmt, T.UpdateStmt, T.DeleteStmt]) {
    const stmts = []
    collectNodes(tree, st, stmts)
    for (const s of stmts) {
      const tgt = childOf(s, T.TargetName) ?? s
      for (const dn of [childOf(tgt, T.DottedName) ?? childOf(tgt, T.OpenDotted), (() => { const si = childOf(s, T.SelectInto); return childOf(si, T.DottedName) ?? childOf(si, T.OpenDotted) })()]) {
        if (!dn) continue
        const parts = childrenOf(dn, T.NamePart).map((p) => nodeIdText(p, text))
        if (parts.length) {
          push({
            schema: parts.length >= 2 ? parts[parts.length - 2] : null,
            table: parts[parts.length - 1],
            alias: parts[parts.length - 1],
            kind: 'table', columnsKnown: false,
          })
        }
      }
    }
  }
}

// ── Score 竞争择优（LegacySQL 口径）──

/** 模型质量分：零错误(且含非 CTE 表)4 + 帧内 2 + min(去重表数,3)。B 包装恒 {errors:-1,caretInFrame:false}。 */
export function scoreScope(m) {
  if (!m) return -1
  const zero = m.errors === 0 && m.tables.some((t) => t.kind !== 'cte')
  const seen = new Set()
  for (const t of m.tables) {
    seen.add(`${(t.alias ?? '').toLowerCase()}\u0001${(t.schema ?? '').toLowerCase()}\u0001${(t.table ?? '').toLowerCase()}`)
  }
  return (zero ? 4 : 0) + (m.caretInFrame ? 2 : 0) + Math.min(seen.size, 3)
}

/** A/B 择优：A 先注册、严格 > 才替换（并列归 A）；A null → B。 */
export function pickScope(modelA, modelB) {
  if (!modelA) return modelB
  if (!modelB) return modelA
  return scoreScope(modelB) > scoreScope(modelA) ? modelB : modelA
}
