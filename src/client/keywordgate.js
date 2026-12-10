// 子句位置关键字门（移植自 LegacySQL SqlKeywordGate.cs，语义原样）：
// 倒扫 token 流（同括号深度）找最近子句锚词定位 → 返回该位合法关键字白名单（Set 引用比对）。
// AllowedAt 返回 null = 不过滤（保守兜底，任何识别不了的位置绝不比无门更差）。
// GATE_* 常量以引用参与比对（对应 C# 的 ReferenceEquals）。

import { FUNCTIONS, KEYWORDS } from './sqlkeywords.js'

export const GATE_STATEMENT = mk([
  'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'WITH', 'DECLARE', 'EXEC', 'EXECUTE',
  'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'SET', 'USE', 'GO', 'IF', 'ELSE', 'WHILE',
  'BEGIN', 'PRINT', 'RETURN', 'WAITFOR', 'THROW', 'GOTO', 'BREAK', 'CONTINUE',
  'COMMIT', 'ROLLBACK', 'TRY', 'CATCH', 'INTO', 'OUTPUT', 'NOCOUNT', 'ON', 'OFF',
])
export const GATE_AFTER_TABLE_SOURCE = mk([
  'WHERE', 'GROUP', 'ORDER', 'HAVING', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS',
  'OUTER', 'UNION', 'ALL', 'EXCEPT', 'INTERSECT', 'OPTION', 'ON', 'APPLY', 'PIVOT', 'UNPIVOT',
  'AS', 'WITH',
])
export const GATE_AFTER_TABLE_SOURCE_NO_WITH = mk([...GATE_AFTER_TABLE_SOURCE].filter((w) => w !== 'WITH'))
export const GATE_PREDICATE_EXPR = union(mk([
  'AND', 'OR', 'NOT', 'IN', 'LIKE', 'BETWEEN', 'IS', 'NULL', 'EXISTS', 'CASE',
]), FUNCTIONS)
export const GATE_AFTER_ON_EXPR = union(GATE_PREDICATE_EXPR, mk([
  'WHERE', 'GROUP', 'ORDER', 'HAVING', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL',
  'CROSS', 'OUTER', 'UNION', 'ALL', 'EXCEPT', 'INTERSECT', 'OPTION',
]))
export const GATE_AFTER_WHERE_EXPR = union(GATE_PREDICATE_EXPR, mk([
  'GROUP', 'ORDER', 'HAVING', 'UNION', 'ALL', 'EXCEPT', 'INTERSECT', 'OPTION',
]))
export const GATE_SELECT_EXPR = union(mk([
  'FROM', 'TOP', 'DISTINCT', 'AS', 'CASE', 'NOT', 'NULL', 'INTO',
]), FUNCTIONS)
export const GATE_CASE_EXPR = union(mk([
  'WHEN', 'THEN', 'ELSE', 'END', 'AND', 'OR', 'NOT', 'IS', 'NULL', 'IN', 'LIKE', 'BETWEEN',
]), FUNCTIONS)
export const GATE_CASE_START = union(mk(['WHEN']), FUNCTIONS)
export const GATE_AFTER_GROUP_ORDER = mk(['BY'])
// WITH CTE 名之后（含列清单 (…) 闭括号后、AS+配平组后下一个 CTE 名）：唯一合法关键字
export const GATE_AFTER_CTE_NAME = mk(['AS'])

// ── 谓词门（位期望层出词用，不替换 ctx.keywordGate、引用语义不变）──
const PRED_TAIL_WORDS = ['NOT', 'IN', 'LIKE', 'BETWEEN', 'IS', 'AND', 'OR']
const WHERE_ENDERS = ['GROUP', 'ORDER', 'HAVING', 'UNION', 'ALL', 'EXCEPT', 'INTERSECT', 'OPTION', 'END']   // END：CASE 分支收口（截断前缀探针 en 实证）
// ON 谓词后可接 JOIN 家族与 WHERE（MERGE 的 WHEN 也并入）
const ON_ENDERS = [...WHERE_ENDERS, 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS',
  'OUTER', 'APPLY', 'PIVOT', 'UNPIVOT', 'WHERE', 'WHEN']

export const GATE_PRED_TAIL = mk([...PRED_TAIL_WORDS, ...WHERE_ENDERS])
export const GATE_PRED_TAIL_ON = mk([...PRED_TAIL_WORDS, ...ON_ENDERS])
export const GATE_PRED_CONNECTIVE = mk(['AND', 'OR', ...WHERE_ENDERS])
export const GATE_PRED_CONNECTIVE_ON = mk(['AND', 'OR', ...ON_ENDERS])
// CURRENT 合法（WHERE CURRENT OF 游标定位谓词）
export const GATE_PRED_OPERAND = union(mk(['NOT', 'EXISTS', 'NULL', 'CASE', 'ALL', 'ANY', 'SOME', 'CURRENT']), FUNCTIONS)
// EXISTS(（含 NOT EXISTS(）组内容起始位：只接受子查询语句头（SELECT/WITH CTE）
export const GATE_SUBQUERY_START = mk(['SELECT', 'WITH'])
// 一般括号组内容起始位（IN ( / = ( / 裸 ( / 函数实参）：操作数族 ∪ 子查询头——
// 标量子查询、IN 子查询与值列表/表达式组两形态都合法
export const GATE_GROUP_OPERAND = union(GATE_PRED_OPERAND, GATE_SUBQUERY_START)
// 语句续写位（IF/WHILE 条件完成后的体、UNION/EXCEPT/INTERSECT 分支起始）：
// 语句词 ∪ 谓词词——BEGIN/SELECT/AND/LIKE 都可能出现在此（语料截断探针实证）
export const GATE_STMT_CONT = union(GATE_STATEMENT, GATE_AFTER_WHERE_EXPR)
// DDL 对象词位门（CREATE/ALTER/DROP 之后的对象名词与修饰词——语料反馈 CREATE ta/non
// 无提示）：TABLE/INDEX/VIEW/…与 UNIQUE/CLUSTERED/NONCLUSTERED/OR 修饰词
export const GATE_DDL_OBJECT = mk(['TABLE', 'INDEX', 'VIEW', 'PROC', 'PROCEDURE', 'FUNCTION',
  'TRIGGER', 'DATABASE', 'SCHEMA', 'SYNONYM', 'TYPE', 'SEQUENCE', 'DEFAULT', 'RULE',
  'UNIQUE', 'CLUSTERED', 'NONCLUSTERED', 'COLUMNSTORE', 'OR', 'ALTER', 'CONSTRAINT',
  'STATISTICS', 'PARTITION', 'SCHEME', 'XML', 'MASTER', 'LOGIN', 'USER', 'ROLE',
  'FULLTEXT', 'CERTIFICATE', 'ENDPOINT', 'QUEUE', 'SERVICE', 'CONTRACT', 'MESSAGE',
  'EVENT', 'NOTIFICATION', 'ASSEMBLY', 'LINKED', 'SERVER'])
// DDL 修饰词：CREATE 与对象名词之间只允许这些（对象词位判据）
const DDL_MODIFIERS = new Set(['UNIQUE', 'CLUSTERED', 'NONCLUSTERED', 'OR'])
// 类型区门（DECLARE @x 类型 / CREATE TABLE 列定义 / CREATE PROCEDURE 参数表）：
// 类型词 + 列约束词（NOT NULL/PRIMARY KEY/IDENTITY/OUTPUT），语料 varch 实证
export const GATE_TYPE = mk(['INT', 'BIGINT', 'SMALLINT', 'TINYINT', 'DECIMAL', 'NUMERIC', 'FLOAT', 'REAL',
  'MONEY', 'SMALLMONEY', 'BIT', 'CHAR', 'VARCHAR', 'NCHAR', 'NVARCHAR', 'TEXT', 'NTEXT',
  'DATE', 'TIME', 'DATETIME', 'DATETIME2', 'SMALLDATETIME', 'DATETIMEOFFSET',
  'UNIQUEIDENTIFIER', 'BINARY', 'VARBINARY', 'IMAGE', 'XML', 'SQL_VARIANT', 'ROWVERSION', 'TIMESTAMP',
  'CURSOR', 'TABLE', 'OUTPUT', 'IDENTITY', 'NULL', 'NOT', 'PRIMARY', 'KEY'])

function mk(words) { return new Set(words.map((w) => w.toUpperCase())) }
function union(a, b) { return new Set([...a, ...b]) }

// 语句头（倒扫边界）：过程体多语句无分号是常态（ERP 语料实证），倒扫找子句锚时
// 撞到语句头即止——更早语句的 WHERE/SELECT 锚不应劫持当前语句（DECLARE/SET/
// CREATE TABLE 区曾被套上几条语句前的谓词门，varchar/BEGIN 等零候选）
const STMT_HEADS = new Set(['DECLARE', 'SET', 'BEGIN', 'IF', 'WHILE', 'ELSE', 'PRINT',
  'RETURN', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'USE', 'EXEC', 'EXECUTE', 'COMMIT', 'ROLLBACK'])

function isClauseStarter(u) {
  switch (u) {
    case 'WHERE': case 'GROUP': case 'ORDER': case 'HAVING': case 'SELECT':
    case 'UNION': case 'EXCEPT': case 'INTERSECT': case 'OPTION':
    case 'JOIN': case 'INNER': case 'LEFT': case 'RIGHT': case 'FULL':
    case 'CROSS': case 'OUTER': case 'APPLY': case 'ON': case 'PIVOT': case 'UNPIVOT':
      return true
    default: return false
  }
}

/** pos（WITH 词起点）是否处于 FROM/JOIN 表源刚结束的位置（表提示 WITH 判定用）。 */
export function isAfterTableSourceAt(text, wordStart) {
  return allowedAt(text, wordStart) === GATE_AFTER_TABLE_SOURCE
}

/** FROM/JOIN 表源刚结束位（LEFT/RIGHT 在此被短语吸收）。 */
export function isTableSourceGate(gate) {
  return gate === GATE_AFTER_TABLE_SOURCE || gate === GATE_AFTER_TABLE_SOURCE_NO_WITH
}

/** 短语首词 JOIN 家族的放行门：表源刚结束（含已带提示）/ON 谓词后（含 ON 谓词尾/连接词位）。 */
export function isJoinContinuationGate(gate) {
  return gate === GATE_AFTER_TABLE_SOURCE || gate === GATE_AFTER_TABLE_SOURCE_NO_WITH || gate === GATE_AFTER_ON_EXPR
    || gate === GATE_PRED_TAIL_ON || gate === GATE_PRED_CONNECTIVE_ON
}

// ── 隐式语句边界（无分号的新语句）──
// T-SQL 语句间分号可选：上一条语句已写完整（值/标识符/右括号收尾）后另起新语句，
// 倒扫门仍会把光标归到上一句最近的子句锚（WHERE/ON/…），用谓词白名单把 SELECT
// 这类语句起始词全部挡掉（用户实录：`WHERE a.fGoodsID = 123` 后另起一行敲 SEl 零候选）。
// 折中放行：词根是语句起始词前缀、本位门里没有任何同前缀子句词、且前文完整收尾 → 并出
// 语句起始词。前文未写完（运算符/连接词/逗号/左括号收尾）不触发；本位已有同前缀子句词
// （表源位的 WITH/WHERE 等）也不触发——保持门引用与既有过滤口径不变。

const STATEMENT_RELAXED = new Map()
// 语句收尾词：T-SQL 无分号多语句里这些控制流词合法收尾（BEGIN…END/CATCH 块、
// SET NOCOUNT ON）——ERP 语料实证，否则 BEGIN CATCH ⏎ 后新语句永远不算写完
const TERMINAL_TAIL_KEYWORDS = new Set(['NULL', 'END', 'GO', 'BEGIN', 'CATCH', 'TRY', 'ELSE', 'ON'])
const WORD_CHAR = /[A-Za-z0-9_$#@\u4e00-\u9fff]/
// SELECT 列表是表达式续写位（FROM 还没出现），不算语句边界——避免续打列名时 SELECT 抢排序。
// CASE 分支区同理，只有分支收口（END）后才算语句写完。
const CASE_GATES = new Set([GATE_CASE_EXPR, GATE_CASE_START])

/** 词根前最后一个有效字符下标（跳空白；块注释整段跳过）。 */
function lastContentIndex(text, pos) {
  let i = pos - 1
  for (;;) {
    while (i >= 0 && /\s/.test(text[i])) i--
    if (i < 0) return -1
    if (i >= 1 && text[i] === '/' && text[i - 1] === '*') {
      let j = i - 2
      while (j >= 1 && !(text[j - 1] === '/' && text[j] === '*')) j--
      i = j >= 1 ? j - 2 : -1
      continue
    }
    return i
  }
}

/** 词根前最后一段有效词（大写下）；最后有效字符不是词字符返回 ''。 */
export function tailWord(text, pos) {
  const i = lastContentIndex(text, pos)
  if (i < 0 || !WORD_CHAR.test(text[i])) return ''
  let s = i
  while (s >= 0 && WORD_CHAR.test(text[s])) s--
  return text.slice(s + 1, i + 1).toUpperCase()
}

/** 词根前是否以完整值/子句收尾（运算符/逗号/左括号/点收尾=未写完；
 *  连接词/子句锚词收尾=仍等操作数或子句）。 */
function endsCompleteStatement(text, pos) {
  const i = lastContentIndex(text, pos)
  if (i < 0) return false
  const c = text[i]
  if (c === "'" || c === '"' || c === ']' || c === ')') return true
  if (/[0-9]/.test(c)) return true
  if (!WORD_CHAR.test(c)) return false
  const w = tailWord(text, pos)
  return !KEYWORDS.has(w) || TERMINAL_TAIL_KEYWORDS.has(w)
}

/**
 * 隐式语句边界放宽：返回原门（引用不变）或 门∪语句起始词。
 * @param wordStart 词根起点（门作用位）
 * @param prefix 已打出的词根前缀
 */
export function relaxAtStatementBoundary(text, wordStart, prefix, gate) {
  if (!gate || !prefix || gate === GATE_SELECT_EXPR) return gate
  if (CASE_GATES.has(gate) && tailWord(text, wordStart) !== 'END') return gate
  const U = prefix.toUpperCase()
  let statementHead = false
  for (const k of GATE_STATEMENT) if (k.startsWith(U)) { statementHead = true; break }
  if (!statementHead) return gate
  for (const k of gate) {
    if (FUNCTIONS.has(k)) continue   // 函数词不算子句续写（SE 不该被 SESSION_USER 占住）
    if (k.startsWith(U)) return gate
  }
  if (!endsCompleteStatement(text, wordStart)) return gate
  let relaxed = STATEMENT_RELAXED.get(gate)
  if (!relaxed) {
    relaxed = union(gate, GATE_STATEMENT)
    STATEMENT_RELAXED.set(gate, relaxed)
    RELAXED_GATES.add(relaxed)
  }
  return relaxed
}

// 放宽门是 union 产物（引用比对失效）——WeakSet 标记，期望层据此识别隐式语句边界
const RELAXED_GATES = new WeakSet()
export function isRelaxedGate(gate) { return !!gate && RELAXED_GATES.has(gate) }

// ── 位期望（Expectation）：门位 × 谓词子态 → 该语法位「应出现什么类型」（方案 §4-6）──

export const EXPECT = {
  STATEMENT_START: 'statementStart',
  SELECT_ITEM: 'selectItem',
  FROM_SOURCE: 'fromSource',
  PRED_OPERAND: 'predOperand',
  PRED_TAIL: 'predTail',
  PRED_CONNECTIVE: 'predConnective',
  SUBQUERY_START: 'subqueryStart',
  STMT_CONT: 'stmtCont',
  SELECT_TAIL: 'selectTail',
  GROUP_OPERAND: 'groupOperand',
  GROUP_ORDER: 'groupOrder',
  GENERAL: 'general',
}

// ── 谓词子语法状态机（方案 §6.2）：状态即光标期望 ──
// 从子句锚（当前括号深度最近的 WHERE/HAVING/ON）把谓词段原子化后前向走状态，
// 替代此前的词表触发/末字符/尾运算符/分段锚/BETWEEN-AND/NOT 双形态六套启发式——
// NOT 前置否定、x NOT LIKE、BETWEEN 的 AND、IS [NOT] NULL、LIKE…ESCAPE、
// 算术续写、CASE 块、子查询括号组等形态由机器本身覆盖。

const PRED_KW = new Set(['NOT', 'LIKE', 'IN', 'BETWEEN', 'IS', 'AND', 'OR', 'EXISTS',
  'ESCAPE', 'NULL', 'CASE', 'END', 'WHEN', 'THEN', 'ELSE', 'UNION', 'EXCEPT', 'INTERSECT'])
const PRED_CMP2 = new Set(['<=', '>=', '<>', '!=', '!<', '!>'])
// 状态 → 停在此状态时光标的期望
const PRED_STATE_EXPECT = {
  // 等操作数族 → PRED_OPERAND
  operand: EXPECT.PRED_OPERAND, cmp_rhs: EXPECT.PRED_OPERAND, like_val: EXPECT.PRED_OPERAND,
  in_wait: EXPECT.PRED_OPERAND, exists_wait: EXPECT.PRED_OPERAND, between_low: EXPECT.PRED_OPERAND,
  between_high: EXPECT.PRED_OPERAND, is_wait: EXPECT.PRED_OPERAND, is_not: EXPECT.PRED_OPERAND,
  escape_val: EXPECT.PRED_OPERAND,
  // 谓词尾族 → PRED_TAIL
  tail: EXPECT.PRED_TAIL, tail_not: EXPECT.PRED_TAIL,
  // 谓词已完整族 → PRED_CONNECTIVE
  between_and: EXPECT.PRED_CONNECTIVE, post_cmp: EXPECT.PRED_CONNECTIVE,
  like_done: EXPECT.PRED_CONNECTIVE, escape_done: EXPECT.PRED_CONNECTIVE, done: EXPECT.PRED_CONNECTIVE,
  // 语句续写族 → STMT_CONT：UNION/EXCEPT/INTERSECT 分支起始（语料 SE▮LECT 实证）
  union: EXPECT.STMT_CONT,
}
// 消费一个值（标识符/字面量/括号组/CASE 块）后的状态转移
const PRED_AFTER_VALUE = {
  operand: 'tail', cmp_rhs: 'post_cmp', like_val: 'like_done', in_wait: 'done',
  exists_wait: 'done', between_low: 'between_and', between_high: 'done',
  is_wait: 'done', is_not: 'done', escape_val: 'escape_done',
  tail: 'tail', tail_not: 'tail_not', between_and: 'between_and',
  post_cmp: 'post_cmp', like_done: 'like_done', escape_done: 'escape_done', done: 'done',
  union: 'union',
}

/** 谓词段原子化：kw（谓词关键字）/ val（标识符·点链·数字·串·括号名）/ cmp（比较运算符）/
 * ari（算术/位运算符）/ group（配平括号组——子查询/IN 列表/谓词组整组跳过）。
 * 注释与空白跳过；括号组失衡（光标在组内）返回 null。 */
function predicateAtoms(text, from, to) {
  const out = []
  let i = Math.max(0, from)
  const n = Math.min(to, text.length)
  while (i < n) {
    const c = text[i]
    if (/\s/.test(c)) { i++; continue }
    if (c === '-' && i + 1 < n && text[i + 1] === '-') { while (i < n && text[i] !== '\n') i++; continue }
    if (c === '/' && i + 1 < n && text[i + 1] === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && i + 1 < n && text[i + 1] === '/')) i++
      i = Math.min(n, i + 2)
      continue
    }
    if ((c === 'N' || c === 'n') && i + 1 < n && text[i + 1] === "'") { i = skipString(text, i + 1); out.push({ k: 'val' }); continue }
    if (c === "'") { i = skipString(text, i); out.push({ k: 'val' }); continue }
    if (c === '"' || c === '[') {
      const q = c === '[' ? ']' : c
      i++
      while (i < n) { if (text[i] === q) { if (i + 1 < n && text[i + 1] === q) i += 2; else { i++; break } } else i++ }
      out.push({ k: 'val' })
      continue
    }
    if (c === '(') {
      let d = 1
      let closed = false
      i++
      while (i < n) {
        const c2 = text[i]
        if (c2 === '-' && i + 1 < n && text[i + 1] === '-') { while (i < n && text[i] !== '\n') i++; continue }
        if (c2 === '/' && i + 1 < n && text[i + 1] === '*') {
          i += 2
          while (i < n && !(text[i] === '*' && i + 1 < n && text[i + 1] === '/')) i++
          i = Math.min(n, i + 2)
          continue
        }
        if ((c2 === 'N' || c2 === 'n') && i + 1 < n && text[i + 1] === "'") { i = skipString(text, i + 1); continue }
        if (c2 === "'" || c2 === '"') { i = skipString(text, i); continue }
        if (c2 === '[') {
          i++
          while (i < n) { if (text[i] === ']') { if (i + 1 < n && text[i + 1] === ']') i += 2; else { i++; break } } else i++ }
          continue
        }
        if (c2 === '(') { d++; i++; continue }
        if (c2 === ')') { d--; i++; if (d === 0) { closed = true; break } continue }
        i++
      }
      if (!closed) return null
      out.push({ k: 'group' })
      continue
    }
    if (/[0-9]/.test(c)) { while (i < n && /[0-9A-Za-z._]/.test(text[i])) i++; out.push({ k: 'val' }); continue }
    if (/[A-Za-z_@#$\u4e00-\u9fff]/.test(c)) {
      const s = i
      while (i < n && /[A-Za-z0-9_@#$\u4e00-\u9fff]/.test(text[i])) i++
      // 点链（a.b / dbo.[t] x）整体吞并为一个值；关键字不含点
      let dotted = false
      while (i + 1 < n && text[i] === '.' && /[A-Za-z0-9_@#$\[\u4e00-\u9fff]/.test(text[i + 1])) {
        dotted = true
        i++
        while (i < n && /[A-Za-z0-9_@#$\u4e00-\u9fff\[\]]/.test(text[i])) i++
      }
      if (dotted) out.push({ k: 'val' })
      else {
        const u = text.slice(s, i).toUpperCase()
        out.push(PRED_KW.has(u) ? { k: 'kw', u } : { k: 'val' })
      }
      continue
    }
    const two = text.slice(i, i + 2)
    if (PRED_CMP2.has(two)) { i += 2; out.push({ k: 'cmp' }); continue }
    if (c === '=' || c === '<' || c === '>') { i++; out.push({ k: 'cmp' }); continue }
    if ('+-*/%&|^~'.includes(c)) { i++; out.push({ k: 'ari' }); continue }
    i++   // 逗号/独立点/其他字符：谓词顶层不改变状态
  }
  return out
}

/** 指定深度倒扫最近谓词锚（WHERE/HAVING/ON）token 下标；撞 ;/GO/语句头返回 -2
 * （语句/批边界外无本语句锚）；找不到返回 -1。 */
function findClauseAnchor(toks, depth) {
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i]
    if (t.depth !== depth) continue
    if (t.u === ';' || t.u === 'GO') return -2
    if (t.u === 'IF' || t.u === 'WHILE') return i   // 条件锚：IF EXISTS( 等条件语境走谓词机
    if (STMT_HEADS.has(t.u)) return -2
    if (t.u === 'WHERE' || t.u === 'HAVING' || t.u === 'ON') return i
    if (t.u === 'END') {
      // 已闭合 CASE 块整体跳过（块内 ELSE/THEN 不当语句头劫持——与 allowedAt 对齐）
      let cd = 1
      for (i--; i >= 0; i--) {
        const t2 = toks[i]
        if (t2.depth !== depth) continue
        if (t2.u === 'END') cd++
        else if (t2.u === 'CASE') { cd--; if (cd === 0) break }
      }
    }
  }
  return -1
}

/** 谓词段内未配平括号组语境（光标在组内时 atoms 为 null 的补充判定）：
 * head=最外层未闭合 ( 前紧邻引导词（大写；EXISTS ⇒ 组内只能是子查询），
 * atStart=最内层未闭合 ( 与 to 之间只有空白/注释（组内容起始位）。段内配平返回 null。 */
function unbalancedGroup(text, from, to) {
  const stack = []
  let i = Math.max(0, from)
  const n = Math.min(to, text.length)
  while (i < n) {
    const c = text[i]
    if (/\s/.test(c)) { i++; continue }
    if (c === '-' && i + 1 < n && text[i + 1] === '-') { while (i < n && text[i] !== '\n') i++; continue }
    if (c === '/' && i + 1 < n && text[i + 1] === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && i + 1 < n && text[i + 1] === '/')) i++
      i = Math.min(n, i + 2)
      continue
    }
    if ((c === 'N' || c === 'n') && i + 1 < n && text[i + 1] === "'") { i = skipString(text, i + 1); continue }
    if (c === "'" || c === '"') { i = skipString(text, i); continue }
    if (c === '[') {
      i++
      while (i < n) { if (text[i] === ']') { if (i + 1 < n && text[i + 1] === ']') i += 2; else { i++; break } } else i++ }
      continue
    }
    if (c === '(') { stack.push(i); i++; continue }
    if (c === ')') { stack.pop(); i++; continue }
    i++
  }
  if (!stack.length) return null
  // 最外层未闭合 ( 前紧邻引导词（跳空白/块注释回读一词）
  let j = stack[0] - 1
  for (;;) {
    while (j >= from && /\s/.test(text[j])) j--
    if (j < from) break
    if (j >= 1 && text[j] === '/' && text[j - 1] === '*') {
      let k = j - 2
      while (k >= 1 && !(text[k - 1] === '/' && text[k] === '*')) k--
      j = k >= 1 ? k - 2 : from - 1
      continue
    }
    break
  }
  let head = ''
  if (j >= from && /[A-Za-z_@#$\u4e00-\u9fff]/.test(text[j])) {
    const e = j
    while (j >= from && /[A-Za-z0-9_@#$\u4e00-\u9fff]/.test(text[j])) j--
    head = text.slice(j + 1, e + 1).toUpperCase()
  }
  // 最内层未闭合 ( 与 to 之间是否只有空白/注释（组内容起始位）
  let atStart = true
  let k = stack[stack.length - 1] + 1
  while (k < n && atStart) {
    const c2 = text[k]
    if (/\s/.test(c2)) { k++; continue }
    if (c2 === '-' && k + 1 < n && text[k + 1] === '-') { while (k < n && text[k] !== '\n') k++; continue }
    if (c2 === '/' && k + 1 < n && text[k + 1] === '*') {
      k += 2
      while (k < n && !(text[k] === '*' && k + 1 < n && text[k + 1] === '/')) k++
      k = Math.min(n, k + 2)
      continue
    }
    atStart = false
  }
  return { head, atStart }
}

/** 谓词子态：子句锚（当前括号深度最近的 WHERE/HAVING/ON，撞 ;/GO 止；光标在未配平
 * 组内且组内无锚时逐层向外找拥有该组的谓词锚）后把谓词段原子化前向走状态机，停态即期望。
 * 组失衡且光标在组内容起始位 → 组语境（EXISTS(=子查询头，其余=操作数∪子查询头）；
 * 组内已有内容/CASE 未闭合/锚找不到/顶层撞 WHEN/THEN/ELSE → GENERAL（不猜，全口径照出）。 */
function predicateExpectation(text, wordStart) {
  const toks = tokenize(text.slice(0, wordStart))
  if (!toks.length) return EXPECT.GENERAL
  const depth = depthAt(text, wordStart)
  let clauseIdx = findClauseAnchor(toks, depth)
  if (clauseIdx === -1 && depth > 0) {
    // 光标在未配平组内且组内容尚无本语句锚（EXISTS( / IN ( / = ( 组起始）：
    // 拥有该组的是浅层谓词——逐层向外找锚（(( 嵌套组也覆盖），找到即组语境判定
    for (let dd = depth - 1; dd >= 0 && clauseIdx === -1; dd--) clauseIdx = findClauseAnchor(toks, dd)
  }
  if (clauseIdx < 0) return EXPECT.GENERAL
  const anchor = toks[clauseIdx]
  const atoms = predicateAtoms(text, anchor.pos + anchor.u.length, wordStart)
  if (!atoms) {
    // 括号组失衡（光标在组内）：组内容起始位——EXISTS( 只接受子查询头，
    // 其余组起始两可（值/表达式 ∪ 子查询头）；组内已有内容则不猜（保持 GENERAL）
    const grp = unbalancedGroup(text, anchor.pos + anchor.u.length, wordStart)
    if (!grp || !grp.atStart) return EXPECT.GENERAL
    return grp.head === 'EXISTS' ? EXPECT.SUBQUERY_START : EXPECT.GROUP_OPERAND
  }

  let st = 'operand'
  for (let idx = 0; idx < atoms.length; idx++) {
    const a = atoms[idx]
    if (a.k === 'val' || a.k === 'group') { st = PRED_AFTER_VALUE[st] ?? 'tail'; continue }
    if (a.k === 'cmp') { st = 'cmp_rhs'; continue }
    if (a.k === 'ari') {
      // 算术/位运算后等操作数；保留比较/BETWEEN 上下文（a = 1 + 2 后仍算条件完整）
      if (st === 'cmp_rhs' || st === 'post_cmp') st = 'cmp_rhs'
      else if (st === 'like_done') st = 'like_val'
      else if (st === 'escape_done') st = 'escape_val'
      else if (st === 'done') st = 'between_high'   // BETWEEN…AND x + 仍属上界续写
      else if (st !== 'like_val' && st !== 'between_low' && st !== 'between_high') st = 'operand'
      continue
    }
    if (a.u === 'CASE') {
      // CASE…END 整块即一个操作数（嵌套计数；未闭合=正在 CASE 区，不猜）
      let d = 1
      idx++
      while (idx < atoms.length) {
        const b = atoms[idx]
        if (b.k === 'kw' && b.u === 'CASE') d++
        else if (b.k === 'kw' && b.u === 'END') { d--; if (d === 0) break }
        idx++
      }
      if (d !== 0) return EXPECT.GENERAL
      st = PRED_AFTER_VALUE[st] ?? 'tail'
      continue
    }
    if (a.u === 'END' || a.u === 'WHEN' || a.u === 'THEN' || a.u === 'ELSE') return EXPECT.GENERAL
    if (a.u === 'NOT') {
      if (st === 'tail') st = 'tail_not'                       // x NOT LIKE/IN/BETWEEN
      else if (st === 'is_wait') st = 'is_not'                 // IS NOT NULL
      else if (st === 'tail_not' || st === 'done' || st === 'post_cmp' || st === 'between_and'
        || st === 'like_done' || st === 'escape_done') st = 'operand'
      // 其余状态原地：单目/前置否定（NOT <操作数>）
      continue
    }
    if (a.u === 'LIKE') { st = 'like_val'; continue }
    if (a.u === 'IN') { st = 'in_wait'; continue }
    if (a.u === 'BETWEEN') { st = 'between_low'; continue }
    if (a.u === 'IS') { st = 'is_wait'; continue }
    if (a.u === 'ESCAPE') { st = 'escape_val'; continue }
    if (a.u === 'EXISTS') { if (st === 'operand') st = 'exists_wait'; continue }
    if (a.u === 'NULL') {
      if (st === 'is_wait' || st === 'is_not') st = 'done'
      else if (st === 'operand') st = 'tail'
      continue
    }
    if (a.u === 'AND' || a.u === 'OR') {
      if (st === 'between_and' && a.u === 'AND') st = 'between_high'
      else if (st !== 'between_low' && st !== 'between_and') st = 'operand'
      continue
    }
    if (a.u === 'UNION' || a.u === 'EXCEPT' || a.u === 'INTERSECT') {
      if (st === 'done' || st === 'post_cmp' || st === 'between_and' || st === 'like_done' || st === 'escape_done') st = 'union'
      continue
    }
  }
  // IF/WHILE 条件完成 → 体起始（BEGIN/SELECT/…语句词 + AND/LIKE 谓词续写，语料 Be▮gin 实证）
  // 完成停态含 post_cmp/between_and/like_done/escape_done 全族（= 1 落 post_cmp）
  if ((anchor.u === 'IF' || anchor.u === 'WHILE') && PRED_STATE_EXPECT[st] === EXPECT.PRED_CONNECTIVE) return EXPECT.STMT_CONT
  return PRED_STATE_EXPECT[st] ?? EXPECT.GENERAL
}

function isStatementWordPrefix(prefix) {
  if (!prefix) return false
  const U = prefix.toUpperCase()
  for (const k of GATE_STATEMENT) if (k.startsWith(U)) return true
  return false
}

/** 显式语句边界：无前文 / 前文最后有效字符 ; / 前文最后有效词 GO（空行不算）。 */
function atExplicitBoundary(text, wordStart) {
  const i = lastContentIndex(text, wordStart)
  if (i < 0) return true
  if (text[i] === ';') return true
  return WORD_CHAR.test(text[i]) && tailWord(text, wordStart) === 'GO'
}

const SNIPPET_BOUNDARY_GATES = new Set([GATE_AFTER_WHERE_EXPR, GATE_AFTER_ON_EXPR, GATE_PREDICATE_EXPR])

/**
 * 光标处位期望（树/B 两通道统一：入口传该通道算得的门，子态一律文本回扫）。
 * @param gate relax 之后的门；@param snippetTriggers 片段触发词表（complete.js 传入）
 * @returns {string} EXPECT.*
 */
export function expectationAt({ text, wordStart, prefix, gate, snippetTriggers } = {}) {
  if (isRelaxedGate(gate)) return EXPECT.STATEMENT_START
  if (gate === GATE_STATEMENT && atExplicitBoundary(text, wordStart) && isStatementWordPrefix(prefix)) {
    return EXPECT.STATEMENT_START
  }
  // 隐式语句边界后的片段触发词（ssf/join/cte 非语句词前缀，relax 兜不到）：按语句起始位出词
  if (SNIPPET_BOUNDARY_GATES.has(gate) && endsCompleteStatement(text, wordStart)
    && (snippetTriggers ?? []).some((t) => String(t).toLowerCase() === String(prefix ?? '').toLowerCase())) {
    return EXPECT.STATEMENT_START
  }
  // 树通道陈旧 SelectList 兜底（语料实证：过程内无分号新语句首词被错误恢复挂进
  // 隐式 SelectList，SELECT_EXPR 不在 relax 范围）——前文完整收尾+语句词前缀时按语句起始
  if (gate === GATE_SELECT_EXPR && endsCompleteStatement(text, wordStart) && isStatementWordPrefix(prefix)) {
    return EXPECT.STATEMENT_START
  }
  if (gate === GATE_SELECT_EXPR) {
    // 星号尾部（语料反馈：SELECT * 后敲 f 列名压过 FROM）——星号后列表已完成，
    // 列抑制、子句词（FROM/TOP…）置顶
    if (selectHasStar(text, wordStart)) return EXPECT.SELECT_TAIL
    return EXPECT.SELECT_ITEM
  }
  if (isTableSourceGate(gate)) return EXPECT.FROM_SOURCE
  if (gate === GATE_AFTER_GROUP_ORDER) return EXPECT.GROUP_ORDER
  // 谓词位（含 null 门——allowedAt 在未配平组内同深度无 token 返 null，谓词机本身
  // 有锚回退与 ;/GO 止，null 门位无 WHERE/HAVING/ON 锚照样 GENERAL，两通道口径统一）
  if (gate === GATE_AFTER_WHERE_EXPR || gate === GATE_AFTER_ON_EXPR || gate == null) {
    return predicateExpectation(text, wordStart)
  }
  return EXPECT.GENERAL
}

/** SELECT 之后（跳 DISTINCT/ALL/TOP n）第一个内容 token 是否为 *（星号尾——
 * a.* 限定星与乘法 * 都不算，语料实证 selectTail 误报；倒扫找最近顶层 SELECT，
 * 避免逐位置全量 tokenize） */
function selectHasStar(text, wordStart) {
  // 倒扫找最近的顶层 SELECT 词起止（跳串/注释/括号名/括号）
  let selStart = -1
  let selEnd = -1
  let i = Math.min(wordStart, text.length)
  let depth = 0
  while (i > 0) {
    const c = text[i - 1]
    if (c === ')') { depth++; i--; continue }
    if (c === '(') { if (depth > 0) depth--; i--; continue }
    if (c === ']') { i--; while (i > 0 && text[i - 1] !== '[') i--; i--; continue }
    if (/^[0-9]+$/.test(text[i - 1] ?? '')) { i--; while (i > 0 && /[0-9]/.test(text[i - 1])) i--; continue }
    if (/[A-Za-z0-9_$#@#一-鿿]/.test(c)) {
      const e = i
      while (i > 0 && /[A-Za-z0-9_$#@#一-鿿]/.test(text[i - 1])) i--
      const w = text.slice(i, e).toUpperCase()
      if (depth === 0) {
        if (w === 'SELECT') { selStart = i; selEnd = e; break }
        if (w === ';' || w === 'GO' || STMT_HEADS.has(w)) return false
      }
      continue
    }
    i--
  }
  if (selStart < 0) return false
  // 前向：跳空白/注释/DISTINCT/ALL/TOP n 后第一个内容须为 *（且非 a.* / 乘法）
  i = selEnd
  const n = Math.min(wordStart, text.length)
  for (;;) {
    while (i < n && /\s/.test(text[i])) i++
    if (i + 1 < n && text[i] === '/' && text[i + 1] === '*') { i += 2; while (i < n && !(text[i] === '*' && i + 1 < n && text[i + 1] === '/')) i++; i = Math.min(n, i + 2); continue }
    if (i + 1 < n && text[i] === '-' && text[i + 1] === '-') { while (i < n && text[i] !== '\n') i++; continue }
    const rest = text.slice(i, n)
    if (/^DISTINCT/i.test(rest)) { i += 8; continue }
    if (/^ALL/i.test(rest)) { i += 3; continue }
    if (/^TOP/i.test(rest)) { i += 3; while (i < n && /[0-9\s]/.test(text[i])) i++; continue }
    break
  }
  return text[i] === '*' && !/[A-Za-z0-9_]/.test(text[i - 1] ?? '') && !/[A-Za-z0-9_(]/.test(text[i + 1] ?? '')
}

/**
 * 光标前最近语句起点（作用域 B 通道截断用）：同深度最近的语句头（GATE_STATEMENT 词），
/**
 * 光标前最近语句起点（作用域 B 通道截断用）：同深度最近的语句头（GATE_STATEMENT 词），
 * 头前须是显式边界或上一句完整收尾（相关子查询内层 SELECT 前是 ( 不满足 → 返 0 外表可见）；
 * GO 头跳过 GO 本身；撞 ; 直接取分号后。找不到返回 0。
 */
export function statementStartBefore(text, pos) {
  if (!text || pos <= 0) return 0
  const toks = tokenize(text.slice(0, pos))
  if (!toks.length) return 0
  const depth = depthAt(text, pos)
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i]
    if (t.depth !== depth) continue
    if (t.u === ';') return t.pos + 1
    if (t.u === 'GO') return t.pos + 2
    if (!GATE_STATEMENT.has(t.u)) continue
    const li = lastContentIndex(text, t.pos)
    if (li < 0) return t.pos
    if (text[li] === ';') return t.pos
    if (tailWord(text, t.pos) === 'GO') return t.pos
    if (endsCompleteStatement(text, t.pos)) return t.pos
  }
  return 0
}

/** 词根（起点 wordStart）处的关键字白名单；null=不过滤。 */
export function allowedAt(text, wordStart) {
  if (!text || wordStart <= 0) return GATE_STATEMENT
  const pos = Math.min(wordStart, text.length)
  if (blankLineBefore(text, pos)) return GATE_STATEMENT
  const toks = tokenize(text.slice(0, pos))
  if (toks.length === 0) return GATE_STATEMENT
  const last = toks.length - 1
  if (toks[last].u === ';') return GATE_STATEMENT
  const depth = depthAt(text, pos)
  // INSERT INTO t ( 列清单位预扫（分号早退优先级高于出栈回退——INSERT INTO #t (f 实证）：
  // INTO 前是 INSERT、其后同深度仅目标名（无子句词）→ 类型门滤关键字，列经作用域照出
  for (let k = toks.length - 1; k >= 1; k--) {
    if (toks[k].u === 'INTO' && toks[k - 1]?.u === 'INSERT') {
      const between = toks.slice(k + 2).filter((t2) => t2.depth === depth)
      const bad = between.some((t2) => ['WHERE', 'SELECT', 'FROM', 'SET', 'VALUES', 'ON', 'AND', 'OR',
        'HAVING', 'GROUP', 'ORDER', 'WHEN', 'THEN', 'ELSE', 'END', 'CASE', 'NOT', 'LIKE', 'IN', 'BETWEEN', 'IS'].includes(t2.u))
      if (!bad) return GATE_TYPE
      break
    }
    if (toks[k].u === ';' || toks[k].u === 'GO') break
    if (toks[k].depth === depth && STMT_HEADS.has(toks[k].u)) break
  }
  for (let i = last; i >= 0; i--) {
    const t = toks[i]
    if (t.u === ';') return GATE_STATEMENT
    if (t.depth !== depth) continue
    switch (t.u) {
      case 'GO':
        return GATE_STATEMENT
      case 'END': {
        // 已闭合 CASE 块整体跳过——块内 WHEN/THEN/ELSE 不应劫持块后的门位
        // （树通道对 END 后位置本就返回外围子句门，此处对齐）
        let cd = 1
        for (i--; i >= 0; i--) {
          const t2 = toks[i]
          if (t2.depth !== depth) continue
          if (t2.u === 'END') cd++
          else if (t2.u === 'CASE') { cd--; if (cd === 0) break }
        }
        continue
      }
      case 'FROM': case 'JOIN': case 'INNER': case 'LEFT': case 'RIGHT':
      case 'FULL': case 'CROSS': case 'OUTER': case 'APPLY':
        return classifyFromRegion(toks, i, depth)
      case 'WITH': {
        // 语句头 WITH（同深度前无 token 或 ;/GO）＝CTE 子句锚；表提示/列表中部
        // WITH（FROM t WITH(…) / SELECT a, with…）不劫持，照旧落 FROM/SELECT 锚
        if (!isStatementHead(toks, i, depth)) continue
        return classifyWithRegion(toks, i, depth)
      }
      case 'ON':
        return GATE_AFTER_ON_EXPR
      case 'IF': case 'WHILE':
        // 条件位＝谓词语境（IF EXISTS(/IF x=1 后：EXISTS/NOT/函数照出；语料实证位）
        return GATE_AFTER_WHERE_EXPR
      case 'WHERE': case 'HAVING':
        return GATE_AFTER_WHERE_EXPR
      case 'AND': case 'OR': case 'NOT':
        if (t.u === 'NOT' && toks[i + 1]?.u === 'NULL') continue   // 建表列约束 NOT NULL（语料实证）
        return connectiveOwner(toks, i, depth)
      case 'WHEN': case 'THEN': case 'ELSE':
        return GATE_CASE_EXPR
      case 'CASE':
        return GATE_CASE_START
      case 'SELECT':
        return GATE_SELECT_EXPR
      case 'GROUP': case 'ORDER':
        return GATE_AFTER_GROUP_ORDER
      default:
        if (t.u === 'DECLARE' || t.u === 'CREATE' || t.u === 'ALTER' || t.u === 'DROP') {
          const after = toks.slice(i + 1).filter((t2) => t2.depth === depth)
          const hasVar = after.some((t2) => t2.u.startsWith('@'))
          if (t.u === 'DECLARE') return GATE_TYPE
          // 对象词位（语料反馈 CREATE ta/non 无提示）：锚后为空或仅修饰词
          // （UNIQUE/CLUSTERED/NONCLUSTERED/OR）→ 出对象名词
          if (after.every((t2) => DDL_MODIFIERS.has(t2.u))) return GATE_DDL_OBJECT
          // 类型区（语料 varch/nvarchar 实证）：CREATE TABLE 列定义 / CREATE PROCEDURE 参数表
          if (t.u === 'CREATE' && (after[0]?.u === 'TABLE' || hasVar)) return GATE_TYPE
          return GATE_STATEMENT
        }
        if (STMT_HEADS.has(t.u)) return GATE_STATEMENT
        continue
    }
  }
  // 出栈回退（仅类型区，语料 nvarchar 实证）：CREATE TABLE 列定义/参数表在更深括号层
  // （同深度无锚）——向浅层找 CREATE TABLE/DECLARE 锚；锚与光标夹层含子句锚/语句头
  // （过程体查询区）则放弃保持 null，不收窄
  const TYPE_BLOCKERS = new Set(['WHERE', 'SELECT', 'FROM', 'JOIN', 'ON', 'GROUP', 'ORDER',
    'HAVING', 'INSERT', 'UPDATE', 'DELETE', 'SET', 'IF', 'WHILE', 'BEGIN', 'CASE', 'WHEN',
    'UNION', 'EXCEPT', 'INTERSECT', 'MERGE'])
  for (let dd = depth - 1; dd >= 0; dd--) {
    let anchor = -1
    for (let k = toks.length - 1; k >= 0; k--) {
      const t2 = toks[k]
      if (t2.depth !== dd) continue
      if (t2.u === ';' || t2.u === 'GO') break
      // INSERT INTO t ( 列清单位（语料反馈：列混 IF/OFF 关键字噪声）——类型门滤关键字，
      // 列经作用域照出
      if (t2.u === 'INTO' && toks[k - 1]?.u === 'INSERT') return GATE_TYPE
      if (t2.u === 'DECLARE' || t2.u === 'CREATE') { anchor = k; break }
    }
    if (anchor < 0) continue
    const a = toks[anchor]
    // @ 参数可能在括号参数表里（depth ≥ dd）——CREATE PROC/FUNCTION 参数表也是类型区
    const hasVar = toks.slice(anchor + 1).some((t3) => t3.depth >= dd && t3.u.startsWith('@'))
    if (a.u === 'DECLARE' || toks[anchor + 1]?.u === 'TABLE' || hasVar) {
      let polluted = false
      for (let k2 = anchor + 1; k2 < toks.length; k2++) {
        const t3 = toks[k2]
        if (t3.depth <= dd || t3.depth > depth) continue
        if (TYPE_BLOCKERS.has(t3.u)) { polluted = true; break }
      }
      // 类型区括号组除被敲词外必有内容（列名/参数名）——convert(varch 实参组是空的，
      // 同形态但是函数实参位，保持 null（语料复跑 10→15 反弹实证）
      const midTokens = toks.filter((t3) => t3.depth > dd && t3.depth <= depth)
      if (!midTokens.length) break
      if (!polluted) return GATE_TYPE
      break
    }
    break   // 非 CREATE TABLE/DECLARE/带参 CREATE（VIEW 等）——不猜，保持 null
    let polluted = false
    for (let k2 = anchor + 1; k2 < toks.length; k2++) {
      const t3 = toks[k2]
      if (t3.depth <= dd || t3.depth > depth) continue
      if (TYPE_BLOCKERS.has(t3.u)) { polluted = true; break }
    }
    if (!polluted) return GATE_TYPE
    break
  }
  return null
}

/** 词根前是否隔空行（两个换行夹空白）——语句边界。 */
function blankLineBefore(text, pos) {
  let i = pos - 1
  while (i >= 0 && /\s/.test(text[i])) i--
  let newlines = 0
  for (let j = i + 1; j < pos; j++) if (text[j] === '\n') newlines++
  return newlines >= 2
}

/** pos 处的括号深度（跳过串/注释/括号名）。 */
function depthAt(text, pos) {
  let depth = 0
  let i = 0
  const n = Math.min(pos, text.length)
  while (i < n) {
    const c = text[i]
    if (c === '-' && i + 1 < n && text[i + 1] === '-') { while (i < n && text[i] !== '\n') i++ }
    else if (c === '/' && i + 1 < n && text[i + 1] === '*') {
      i += 2
      let cd = 1
      while (i < n && cd > 0) {
        if (text[i] === '/' && i + 1 < n && text[i + 1] === '*') { cd++; i += 2 }
        else if (text[i] === '*' && i + 1 < n && text[i + 1] === '/') { cd--; i += 2 }
        else i++
      }
    } else if (c === "'") {
      i++
      while (i < n) { if (text[i] === "'") { if (i + 1 < n && text[i + 1] === "'") i += 2; else { i++; break } } else i++ }
    } else if (c === '[') {
      i++
      while (i < n) { if (text[i] === ']') { if (i + 1 < n && text[i + 1] === ']') i += 2; else { i++; break } } else i++ }
    } else if (c === '(') { depth++; i++ }
    else if (c === ')') { if (depth > 0) depth--; i++ }
    else i++
  }
  return depth
}

/** FROM/JOIN 区细判：锚词后同深度连续标识符 1~3 个=表源完整→连接子句位；0 个=对象位（null）；
 * >3=识别不了（null）。表源已带 WITH( 提示 → 去 WITH。 */
function classifyFromRegion(toks, anchorIdx, depth) {
  let ids = 0
  let hasHint = false
  for (let j = anchorIdx + 1; j < toks.length; j++) {
    const t = toks[j]
    if (t.depth !== depth) continue
    if (t.u === 'AS') continue
    if (isClauseStarter(t.u)) return null
    if (t.u === 'WITH' && j + 1 < toks.length && toks[j + 1].depth > depth) hasHint = true
    ids++
  }
  if (ids < 1 || ids > 3) return null
  return hasHint ? GATE_AFTER_TABLE_SOURCE_NO_WITH : GATE_AFTER_TABLE_SOURCE
}

/** 锚词是否语句头（同深度前一 token 为空 / ; / GO——无分号空行新语句本就
 * 撞不上：前一句的 SELECT 等锚更近）。 */
function isStatementHead(toks, anchorIdx, depth) {
  for (let k = anchorIdx - 1; k >= 0; k--) {
    const t = toks[k]
    if (t.depth !== depth) continue
    return t.u === ';' || t.u === 'GO'
  }
  return true
}

/** WITH CTE 区细判（光标同深度在 WITH 子句内）：锚后同深度末 token 为标识符
 * （CTE 名——首个 / 列清单 (…) 后 / AS+配平组后的下一个）→ 期望 AS；
 * 名字位（0 token）与 AS 后组前位 → GATE_STATEMENT（语句词口径）。 */
function classifyWithRegion(toks, anchorIdx, depth) {
  let last = null
  for (let j = anchorIdx + 1; j < toks.length; j++) {
    const t = toks[j]
    if (t.depth !== depth) continue
    last = t
  }
  return last && last.u !== 'AS' ? GATE_AFTER_CTE_NAME : GATE_STATEMENT
}

/** AND/OR/NOT 的归属：向前找最近的子句锚。 */
function connectiveOwner(toks, fromIdx, depth) {
  for (let k = fromIdx - 1; k >= 0; k--) {
    const t = toks[k]
    if (t.depth !== depth) continue
    switch (t.u) {
      case 'ON':
        return GATE_AFTER_ON_EXPR
      case 'WHERE': case 'HAVING':
        return GATE_AFTER_WHERE_EXPR
      case 'AND': case 'OR': case 'NOT':
        continue
      case 'WHEN': case 'THEN': case 'ELSE': case 'CASE':
        return GATE_CASE_EXPR
      default:
        continue
    }
  }
  return GATE_PREDICATE_EXPR
}

/** 状态机分词：标识符/关键词 token 与括号深度；注释与字符串不产 token。 */
export function tokenize(sql) {
  const toks = []
  if (!sql) return toks
  let depth = 0
  let i = 0
  const n = sql.length
  while (i < n) {
    const c = sql[i]
    if (c === '-' && i + 1 < n && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i++; continue }
    if (c === '/' && i + 1 < n && sql[i + 1] === '*') {
      let cd = 1; i += 2
      while (i < n && cd > 0) {
        if (sql[i] === '/' && i + 1 < n && sql[i + 1] === '*') { cd++; i += 2 }
        else if (sql[i] === '*' && i + 1 < n && sql[i + 1] === '/') { cd--; i += 2 }
        else i++
      }
      continue
    }
    if ((c === 'N' || c === 'n') && i + 1 < n && sql[i + 1] === "'") { i = skipString(sql, i + 1); continue }
    if (c === "'") { i = skipString(sql, i); continue }
    if (c === '[') {
      i++
      while (i < n) { if (sql[i] === ']') { if (i + 1 < n && sql[i + 1] === ']') i += 2; else { i++; break } } else i++ }
      continue
    }
    if (c === '"') {
      i++
      while (i < n) { if (sql[i] === '"') { if (i + 1 < n && sql[i + 1] === '"') i += 2; else { i++; break } } else i++ }
      continue
    }
    if (c === '(') { depth++; i++; continue }
    if (c === ')') { if (depth > 0) depth--; i++; continue }
    if (c === ';') { toks.push({ u: ';', depth: 0, pos: i }); i++; continue }
    if (/[A-Za-z_\u4e00-\u9fff@#]/.test(c)) {
      const s = i
      while (i < n && /[A-Za-z0-9_\u4e00-\u9fff@#$]/.test(sql[i])) i++
      toks.push({ u: sql.slice(s, i).toUpperCase(), depth, pos: s })
      continue
    }
    i++
  }
  return toks
}

function skipString(sql, i) {
  const n = sql.length
  i++
  while (i < n) {
    if (sql[i] === "'") { if (i + 1 < n && sql[i + 1] === "'") i += 2; else return i + 1 }
    else i++
  }
  return n
}
