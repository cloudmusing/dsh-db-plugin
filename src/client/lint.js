// 语法红线 lint（方案 内部设计文档 §6.1）：
//   语法层：自研文法按批解析，⚠ 节点映射 Diagnostic（红色波浪线 + 行号槽）。
//   表达式层：文法自 v5 起对 WHERE/ON/HAVING/MERGE ON 走严格谓词、UPDATE/MERGE SET 走
//   严格赋值清单（蓝本 microsoft/SqlScriptDOM TSql160.g，MIT，子集移植）——关键字粘连、
//   漏运算符、漏逗号、比较链（1>2>2）直接在树上成 ⚠，本文件只做映射：
//   相邻 ⚠ 节点合并（一次笔误常产出多个连续错误节点）、粘连词给出补空格建议、
//   零宽/光标紧邻错误抑制（打字中间态）。
//   语义层（TREE_LINT_SEMANTIC）：点链限定词可解析性校验——SELECT 列表 sink 形态
//   （SinkAtom+DotSink）与严格区形态（WhereClause/OnClause/HavingClause/AssignList 子树内
//   两段 DottedName/DottedRef）都查；防误报铁律：三段以上点链不查、schema 名白名单、
//   函数调用形态跳过。
//   列级校验（columnDiagnostics，catalog 就绪时）：高置信度口径——限定列经 scopeFromTree
//   帧作用域解析到唯一表源（CTE/派生表自备列优先）、列清单完整已知（目录非空返回）才比对；
//   裸列仅在单表源帧查（SELECT 列表/严格区/UPDATE SET 目标与右值）；#临时表/@变量/跨库/
//   TVF/未知表一律豁免。warning 级，光标紧邻抑制。详见 columnDiagnostics 前注释。
//   过滤：光标紧邻的 ⚠ 不报（打字中间态）；错误范围覆盖完整单词。
// 防抖：CM linter 内建 delay=750ms；>MAX_TREE_DOC 不 lint；>LINT_FULL_MAX 只 lint 视口覆盖的批（仅语法层）。

import { linter, lintGutter } from '@codemirror/lint'
import { parser } from './grammar/tsql-parser.js'
import * as T from './grammar/tsql-parser.terms.js'
import { batchRanges, MAX_TREE_DOC, scopeFromTree } from './treescope.js'
import { KEYWORDS } from './sqlkeywords.js'

export const TREE_LINT_ENABLED = true
export const TREE_LINT_SEMANTIC = true

const WORD_CHAR = /[A-Za-z0-9_@$#一-龥]/

// 粘连词启发式的关键字前缀表（承 lint-expr 时代口径）：WHEREa → WHERE a
const GLUED_KWS = ['where', 'having', 'select', 'from', 'join', 'inner', 'outer',
  'left', 'right', 'full', 'cross', 'apply', 'group', 'order', 'union',
  'values', 'update', 'delete', 'insert', 'set', 'into', 'and', 'not']

// schema 名白名单（两段点链限定词语义校验放行——dbo.f(x) 形态不是未知别名）
const SCHEMA_HINTS = new Set(['dbo', 'sys', 'information_schema', 'tempdb', 'guest',
  'db_owner', 'db_datareader', 'db_datawriter', 'db_ddladmin', 'ref', 'security'])

function gluedKeyword(text) {
  if (!/^[A-Za-z]+$/.test(text)) return null
  const low = text.toLowerCase()
  for (const kw of GLUED_KWS) {
    if (low.length > kw.length && low.startsWith(kw)) {
      return `${text.slice(0, kw.length)} ${text.slice(kw.length)}`
    }
  }
  return null
}

/** 语法层：⚠ → Diagnostic（相邻合并 + 光标紧邻过滤——正在打的残缺点不闪红）。
 *  onlyRanges 非空时只解析与之相交的批（大文档视口级 lint——全篇解析在 ~500KB 要 ~0.3s）。 */
export function syntaxDiagnostics(text, caret, onlyRanges = null) {
  const diags = []
  if (!text || text.length > MAX_TREE_DOC) return diags
  for (const r of batchRanges(text)) {
    if (onlyRanges && !onlyRanges.some((v) => r.start < v.to && r.end > v.from)) continue
    const bt = text.slice(r.start, r.end)
    const tree = parser.parse(bt)
    const nodes = []
    const walk = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.type.isError) {
          // 归属语句：同语句只报首处（其余为错误恢复连带——'RH26-001' 在 WHEREa
          // 断链后被逐 token 标红，字符串本身没错，SSMS 同口径只报根因）
          const stmt = stmtKeyOf(c)
          nodes.push({ from: c.from, to: c.to, stmt: stmt === null ? `n${c.from}` : stmt })
        }
        walk(c)
      }
    }
    walk(tree.topNode)
    // 相邻 ⚠ 合并：`SET a = 1 b = 2` 产出 b/=//2 三个连续错误节点，一次笔误一条红线；
    // 同语句内非相邻（间隔 > 2）的后续错误节点计为连带，不单独出红线
    const byStmt = new Map()
    const groups = []
    for (const n of nodes) {
      let entry = byStmt.get(n.stmt)
      if (!entry) {
        entry = { from: n.from, to: n.to, cascade: 0 }
        byStmt.set(n.stmt, entry)
        groups.push(entry)
        continue
      }
      if (n.from - entry.to <= 2) entry.to = Math.max(entry.to, n.to)
      else entry.cascade++
    }
    for (const g of groups) {
      let from = g.from
      let to = g.to
      if (from === to) {
        // 零宽错误（残缺点）：扩到词级再报
        if (from === bt.length || (from > 0 && !WORD_CHAR.test(bt[from]) && WORD_CHAR.test(bt[from - 1]))) from--
        to = Math.min(bt.length, from + 1)
      }
      while (from > 0 && WORD_CHAR.test(bt[from]) && WORD_CHAR.test(bt[from - 1])) from--
      while (to < bt.length && WORD_CHAR.test(bt[to - 1]) && WORD_CHAR.test(bt[to])) to++
      from += r.start
      to += r.start
      const covered = text.slice(from, Math.min(to, from + 24)).replace(/\s+/g, ' ')
      // 粘连启发式取合并组首词（组常吞并后续残缺，多词文本整体不匹配单词形态）
      const leadingWord = /^[A-Za-z]+/.exec(text.slice(from, to).trim())?.[0] ?? ''
      const glued = gluedKeyword(leadingWord)
      // 光标紧邻（前 2 字符内覆盖光标）＝打字中间态，跳过；粘连词豁免——
      // 它是"打完整才存在"的错误（WHERE 全拼出来才可能粘上 a），不存在中间态误报
      const nearCaret = !glued && caret >= 0 && from <= caret + 2 && to >= caret - 1
      if (nearCaret) continue
      const cascadeNote = g.cascade > 0 ? `；本语句另有 ${g.cascade} 处连带红线，修复此处后复核` : ''
      diags.push({
        from,
        to,
        message: glued
          ? `语法错误：疑似关键字粘连，缺少空格（"${leadingWord}" 是否应为 "${glued}"？）${cascadeNote}`
          : `语法错误：此处无法解析${covered ? `（"${covered}"…）` : ''}${cascadeNote}`,
        severity: 'error',
        source: 'tsql',
      })
    }
  }
  return diags.sort((a, b) => a.from - b.from || a.to - b.to)
}

/** 语义层：点链限定词 `x.` 的 x 可解析性校验（别名/表/CTE 集 + 关键字/函数白名单）。 */
export function semanticDiagnostics(text) {
  const diags = []
  if (!text || text.length > MAX_TREE_DOC) return diags

  // ① 已知名集（NamedTable 名+别名 / 派生表·VALUES·组合括号别名 / CTE 名 / @变量·#临时表）
  const known = new Set()
  for (const r of batchRanges(text)) {
    const bt = text.slice(r.start, r.end)
    const walkCollect = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.type.id === T.NamedTable) {
          const dn = childOf(c, T.DottedName) ?? childOf(c, T.OpenDotted)
          if (dn) {
            const parts = childrenOf(dn, T.NamePart)
            if (parts.length) {
              known.add(strip(parts[parts.length - 1], bt).toLowerCase())
              const al = childOf(c, T.TableAlias)
              if (al) { const a = childOf(al, T.AliasName); if (a) known.add(strip(a, bt).toLowerCase()) }
            }
          }
        }
        if (c.type.id === T.DerivedTable || c.type.id === T.ValuesTable || c.type.id === T.ParenTableSource) {
          const al = childOf(c, T.TableAlias)
          if (al) { const a = childOf(al, T.AliasName); if (a) known.add(strip(a, bt).toLowerCase()) }
        }
        if (c.type.id === T.CteDef) {
          for (let k = c.firstChild; k; k = k.nextSibling) {
            if (k.type.id === T.Identifier) known.add(strip(k, bt).toLowerCase())
          }
        }
        // DECLARE @x：变量名入集（@x. 引用合法）
        if (c.type.id === T.Identifier) {
          const s = bt.slice(c.from, c.to)
          if (s.startsWith('@')) known.add(s.toLowerCase())
        }
        walkCollect(c)
      }
    }
    walkCollect(parser.parse(bt).topNode)
  }
  if (known.size === 0) return diags

  // ② 点链限定词检查
  //  ②a sink 形态：SinkAtom(DotSink) 的前邻若是裸标识符且后邻存在（SELECT 列表 `x.y` 形态）
  //  ②b 严格区形态：WhereClause/OnClause/HavingClause/AssignList 子树内两段 DottedName
  //      （`a.col = 1` 的 a 必须可解析；三段以上/schema 白名单/函数调用形态不查——防误报铁律）
  for (const r of batchRanges(text)) {
    const bt = text.slice(r.start, r.end)
    const walkCheck = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.type.id === T.SinkAtom && childOf(c, T.DotSink)) {
          const prev = c.prevSibling
          const next = c.nextSibling
          if (prev && next && isPlainId(prev, bt)) {
            reportQualifier(prev, bt, r.start, diags, known)
          }
        }
        if ((c.type.id === T.DottedName || c.type.id === T.DottedRef)
          && (hasAncestorId(c, T.WhereClause) || hasAncestorId(c, T.OnClause)
            || hasAncestorId(c, T.HavingClause) || hasAncestorId(c, T.AssignList))) {
          const parts = childrenOf(c, T.NamePart)
          const nx = c.nextSibling
          if (parts.length === 2 && nx?.type.id !== T.FnArgs) {
            reportQualifier(parts[0], bt, r.start, diags, known)
          }
        }
        walkCheck(c)
      }
    }
    walkCheck(parser.parse(bt).topNode)
  }
  const seen = new Set()
  return diags.filter((d) => { const k = d.from + ':' + d.message; if (seen.has(k)) return false; seen.add(k); return true })
}

/** 限定词可解析性判定 + warning 产出（白名单：已知名集/关键字/schema 名）。 */
function reportQualifier(nameNode, bt, offset, diags, known) {
  const q = strip(nameNode, bt)
  const ql = q.toLowerCase()
  if (known.has(ql) || KEYWORDS.has(q.toUpperCase()) || SCHEMA_HINTS.has(ql)) return
  diags.push({
    from: nameNode.from + offset,
    to: nameNode.to + offset,
    message: `未知别名或表 "${q}"`,
    severity: 'warning',
    source: 'tsql',
  })
}

// ── 列级语义校验（catalog 就绪时；防误报铁律下的高置信度口径）──
// 只在以下条件全满足时标红 `未知列`：
//   ① 限定别名经 scopeFromTree 帧作用域解析到唯一表源（CTE/派生表自备列优先——遮蔽语义），
//     或裸列所在帧只有一个表源（多表 join 不猜归属）；
//   ② 列清单完整已知：基表/视图来自目录非空返回（空=未就绪/无权限→不查），
//     CTE/派生表来自自备列且 columnsKnown；
//   ③ 大小写不敏感都找不到该列名。
// 一律豁免：#临时表/@变量/跨库（db 前缀）/TVF/函数调用形态/`SELECT value` 类关键字列/
// AS 别名与隐式别名/尾点打字态（WHERE d.）；裸列不查 GROUP BY/ORDER BY（sink 形态歧义）。
// 已知豁免（保守代价）：同名别名跨语句不同表（帧隔离已保同语句内正确）；
// 目录未缓存或返回空的表。warning 级别，光标紧邻抑制（打字中间态）。

/** 列引用候选：{ pos, from, to, q, c, bare }（批内坐标；q=限定词，bare=裸列）。 */
function collectDottedRef(node, bt, refs) {
  const parts = childrenOf(node, T.NamePart)
  if (!parts.length) return
  if (node.to > parts[parts.length - 1].to) return   // 尾点（span 越过末段）＝成员补全打字态
  if (parts.length >= 2) {
    refs.push({
      pos: node.from,
      from: parts[0].from, to: parts[parts.length - 1].to,
      q: strip(parts[0], bt).toLowerCase(),
      c: strip(parts[parts.length - 1], bt),
      bare: false,
    })
  } else if (hasAncestorId(node, T.WhereClause) || hasAncestorId(node, T.OnClause)
    || hasAncestorId(node, T.HavingClause) || hasAncestorId(node, T.AssignList)) {
    refs.push({ pos: node.from, from: parts[0].from, to: parts[0].to, q: '', c: strip(parts[0], bt), bare: true })
  }
}

/** sink 形态限定列 `q.c`（SELECT 列表/GROUP BY/ORDER BY 的 SinkAtom+DotSink 链）。 */
function collectSinkChain(node, bt, refs) {
  const prev = node.prevSibling
  const next = node.nextSibling
  if (!prev || !next || prev.type.id !== T.SinkAtom || next.type.id !== T.SinkAtom) return
  if (bt.slice(prev.to, node.from).includes(',')) return   // 逗号分隔的前一项不是限定词
  const qId = sinkIdentifier(prev)
  const cId = sinkIdentifier(next)
  if (!qId || !cId) return
  const prevPrev = prev.prevSibling
  const nextNext = next.nextSibling
  const isDot = (k) => k?.type.id === T.SinkAtom && !!childOf(k, T.DotSink)
  if (isDot(prevPrev) || isDot(nextNext)) return   // 三段链中段不猜（dbo.t.col / a.b.c）
  refs.push({
    pos: prev.from,
    from: qId.from, to: cId.to,
    q: strip(qId, bt).toLowerCase(),
    c: strip(cId, bt),
    bare: false,
  })
}

/** UPDATE SET 赋值目标（AssignItem 首个单段 DottedName——最常见的列笔误位）。 */
function collectAssignTarget(node, bt, refs) {
  const dn = childOf(node, T.DottedName)
  if (!dn) return
  const parts = childrenOf(dn, T.NamePart)
  if (parts.length !== 1) return   // 多段目标不猜
  refs.push({ pos: node.from, from: parts[0].from, to: parts[0].to, q: '', c: strip(parts[0], bt), bare: true })
}

/** SELECT 列表裸列（单表帧才查；AS 别名/隐式别名/函数形态/关键字/@# 变量豁免）。 */
function collectSelectListBare(sl, bt, refs) {
  const kids = []
  for (let k = sl.firstChild; k; k = k.nextSibling) kids.push(k)
  const groups = [[]]
  let prevTo = null
  for (const k of kids) {
    if (prevTo !== null && bt.slice(prevTo, k.from).includes(',')) groups.push([])
    groups[groups.length - 1].push(k)
    prevTo = k.to
  }
  const isDot = (k) => k?.type.id === T.SinkAtom && !!childOf(k, T.DotSink)
  for (const g of groups) {
    let prevId = false      // 前一元素是标识符——紧随其后的 id 是隐式别名（T-SQL 口径）
    let afterAs = false     // 紧跟 AS——其后首个 id 是别名
    for (const k of g) {
      // as 节点是无子节点的 SinkAtom（kwAs 不作 child 出现）——按文本判别
      const kId = sinkIdentifier(k)
      if (!kId && bt.slice(k.from, k.to).toLowerCase() === 'as') { afterAs = true; prevId = false; continue }
      if (k.type.id !== T.SinkAtom) continue
      if (isDot(k)) continue   // 点链片段走 collectSinkChain
      const id = sinkIdentifier(k)
      if (!id) { prevId = false; continue }   // 运算符/数字断开隐式别名链
      const raw = strip(id, bt)
      if (/^[@#]/.test(raw)) { prevId = true; continue }
      if (KEYWORDS.has(raw.toUpperCase())) { prevId = true; continue }
      if (bt.slice(id.to, id.to + 2).trimStart().startsWith('(')) { prevId = true; continue }   // 函数名
      const nextK = k.nextSibling
      if (isDot(nextK)) { prevId = true; continue }   // 限定词位（a.b 的 a）——列走 collectSinkChain
      if (afterAs || prevId) { afterAs = false; prevId = true; continue }   // 别名
      refs.push({ pos: id.from, from: id.from, to: id.to, q: '', c: raw, bare: true })
      prevId = true
    }
  }
}

function sinkIdentifier(k) {
  const a = childOf(k, T.Atom)
  if (a) return childOf(a, T.Identifier) ?? childOf(a, T.BracketName)
  return null
}

function kidsOf(n) {
  const out = []
  for (let c = n.firstChild; c; c = c.nextSibling) out.push(c)
  return out
}

/**
 * 列级校验：catalog 就绪时对批内列引用做存在性检查（async——列清单来自目录）。
 * @returns {Array<{from,to,message,severity,source}>} warning 级诊断
 */
export async function columnDiagnostics(text, catalog, caret = -1) {
  if (!text || text.length > MAX_TREE_DOC || !catalog?.columnsOf) return []
  const diags = []
  try {
    const colCache = new Map()
    const colsOf = (schema, table) => {
      const key = `${schema ?? ''}.${table}`.toLowerCase()
      if (!colCache.has(key)) {
        colCache.set(key, Promise.resolve(catalog.columnsOf(schema, table)).catch(() => []))
      }
      return colCache.get(key)
    }
    for (const r of batchRanges(text)) {
      const bt = text.slice(r.start, r.end)
      const tree = parser.parse(bt)
      const refs = []
      const walk = (node) => {
        for (const c of kidsOf(node)) {
          if (c.type.id === T.DottedRef) collectDottedRef(c, bt, refs)
          else if (c.type.id === T.SinkAtom && childOf(c, T.DotSink)) collectSinkChain(c, bt, refs)
          else if (c.type.id === T.AssignItem) collectAssignTarget(c, bt, refs)
          else if (c.type.id === T.SelectList) collectSelectListBare(c, bt, refs)
          walk(c)
        }
      }
      walk(tree.topNode)
      const seen = new Set()
      for (const ref of refs) {
        const model = scopeFromTree({ tree, text: bt, caret: ref.pos })
        const tables = model?.tables ?? []
        // 同名别名去重：自备列已知（cte/derived/values）优先——遮蔽语义（文档 §9-5）
        const byAlias = new Map()
        for (const t of tables) {
          const a = (t.alias ?? '').toLowerCase()
          const prev = byAlias.get(a)
          const selfKnown = (t.kind === 'cte' || t.kind === 'derived' || t.kind === 'values') && t.columnsKnown
          const prevSelf = prev && (prev.kind === 'cte' || prev.kind === 'derived' || prev.kind === 'values') && prev.columnsKnown
          if (!prev) byAlias.set(a, t)
          else if (selfKnown && !prevSelf) byAlias.set(a, t)
        }
        const distinct = [...byAlias.values()]
        let target = null
        if (ref.bare) {
          if (distinct.length === 1) target = distinct[0]
          else {
            // 多别名同源（别名/定义指向同一表，如 UPDATE z FROM abc z 的 z 与 abc）：
            // 全部已知且列集一致 → 单义，取其一；任一未知或列集相异 → 不猜
            const knowns = distinct.filter((t) => t.columnsKnown)
            if (knowns.length === distinct.length && knowns.length > 0) {
              const sig = (t) => JSON.stringify((t.columns ?? []).map((x) => (typeof x === 'string' ? x : (x?.name ?? '')).toLowerCase()).sort())
              if (distinct.every((t) => sig(t) === sig(knowns[0]))) target = knowns[0]
            }
          }
        } else {
          const m = distinct.filter((t) => (t.alias ?? '').toLowerCase() === ref.q)
          if (m.length === 1) target = m[0]
          else if (m.length === 0 && SCHEMA_HINTS.has(ref.q)) {
            // schema 限定形态（dbo.colX）：列归属 schema 匹配的表源；无匹配不查
            // （CTE 遮蔽不适用于 schema 限定——dbo.abc 永远是真表）
            const m2 = distinct.filter((t) => (t.schema ?? '').toLowerCase() === ref.q)
            if (m2.length === 1) target = m2[0]
          }
        }
        if (!target) continue
        if (target.kind === 'tvf' || target.db) continue
        let columns = null
        if ((target.kind === 'cte' || target.kind === 'derived' || target.kind === 'values') && target.columnsKnown) {
          columns = target.columns
        } else if (target.kind === 'table' && target.table && !/^[#@]/.test(target.table)) {
          let schema = target.schema
          if (!schema) {
            // 无 schema 限定：目录同名对象唯一才解析 schema；同名多 schema 不猜
            const m = (catalog.objects ?? []).filter((o) => o.name?.toLowerCase() === target.table.toLowerCase()
              && (o.kind === 'table' || o.kind === 'view'))
            if (m.length > 1) continue
            schema = m[0]?.schema_name ?? null
          }
          const list = await colsOf(schema, target.table)
          if (Array.isArray(list) && list.length > 0) columns = list
        }
        if (!columns) continue
        const colName = ref.c.toLowerCase()
        // 自备列（cte/derived）是字符串数组；目录列是 {name} 对象——统一归一名集合
        const names = new Set(columns.map((x) => (typeof x === 'string' ? x : (x?.name ?? '')).toLowerCase()))
        if (names.has(colName)) continue
        const key = `${ref.from}:${colName}`
        if (seen.has(key)) continue
        seen.add(key)
        const absFrom = r.start + ref.from
        const absTo = r.start + ref.to
        if (caret >= 0 && absFrom <= caret + 2 && absTo >= caret - 1) continue   // 打字中间态
        const tName = target.kind === 'table'
          ? `${target.schema ? target.schema + '.' : ''}${target.table}`
          : (target.alias ?? target.table)
        diags.push({
          from: absFrom,
          to: absTo,
          message: `未知列 "${ref.c}"（${tName} 无此列）`,
          severity: 'warning',
          source: 'tsql',
        })
      }
    }
  } catch { /* 列校验异常静默——不许炸 lint */ }
  return diags.sort((a, b) => a.from - b.from || a.to - b.to)
}

/** 全文 lint 上限：超过只查视口覆盖的批（仅语法层）。实测 480KB 全篇三层 lint
 *  ≈0.9s（语法 0.3s + 语义 0.6s + 列级再一遍解析），打开文件 750ms 后的首次 lint
 *  会把界面直接冻住；视口级解析只碰可见批，毫秒级。 */
const LINT_FULL_MAX = 128 * 1024

/** CM lint source。 */
export function makeLintSource(catalogRef) {
  return async function tsqlLint(view) {
    if (!TREE_LINT_ENABLED) return []
    const text = view.state.doc.toString()
    if (text.length > MAX_TREE_DOC) return []
    const caret = view.state.selection.main.head
    try {
      if (text.length > LINT_FULL_MAX) return syntaxDiagnostics(text, caret, view.visibleRanges)
      const diags = syntaxDiagnostics(text, caret)
      if (TREE_LINT_SEMANTIC) {
        diags.push(...semanticDiagnostics(text))
        const catalog = typeof catalogRef === 'function' ? catalogRef() : catalogRef
        if (catalog?.columnsOf) diags.push(...await columnDiagnostics(text, catalog, caret))
        // 表存在性 + 限定列校验（langservice 三引擎共用；目录就绪时才出，warning 级）
        if (catalog?.objects?.length && catalog?.connected) {
          const { tableDiagnostics, columnDiagnostics: qualifiedColDiags } = await import('./langservice/index.js')
          for (const d of tableDiagnostics(text, 'mssql', catalog)) {
            diags.push({ from: d.from, to: d.to, message: d.message, severity: 'warning' })
          }
          for (const d of qualifiedColDiags(text, 'mssql', catalog)) {
            // 光标紧邻抑制（打字中间态，与 columnDiagnostics 同口径）
            if (caret >= d.from - 1 && caret <= d.to + 1) continue
            diags.push({ from: d.from, to: d.to, message: d.message, severity: 'warning' })
          }
        }
      }
      return diags.sort((a, b) => a.from - b.from || a.to - b.to)
    } catch { /* lint 异常静默 */ }
    return []
  }
}

/** 编辑器扩展集（editor.jsx 挂载；catalogRef 为目录 getter 或目录对象，列级校验用）。 */
export function tsqlLintExtensions(catalogRef) {
  if (!TREE_LINT_ENABLED) return []
  return [
    linter(makeLintSource(catalogRef), {
      delay: 750,
      // 大文档只 lint 可视区：滚动到新批要重跑，否则滚出首屏后不再有诊断
      needsRefresh: (u) => u.viewportChanged && u.state.doc.length > LINT_FULL_MAX && u.state.doc.length <= MAX_TREE_DOC,
    }),
    lintGutter(),
  ]
}

// ── 助手（与 treescope 同口径的轻量实现，避免循环依赖） ──

function childOf(n, id) {
  if (!n) return null
  for (let c = n.firstChild; c; c = c.nextSibling) if (c.type.id === id) return c
  return null
}
function childrenOf(n, id) {
  const out = []
  if (!n) return out
  for (let c = n.firstChild; c; c = c.nextSibling) if (c.type.id === id) out.push(c)
  return out
}
function hasAncestorId(n, id) {
  for (let p = n.parent; p; p = p.parent) if (p.type.id === id) return true
  return false
}
/** 最近 Statement 祖先的 from 位置（连带抑制的归组键）；无语句归属返回 null。 */
function stmtKeyOf(n) {
  for (let p = n.parent; p; p = p.parent) if (p.type.id === T.Statement) return p.from
  return null
}
function strip(n, bt) {
  let x = bt.slice(n.from, n.to)
  if (x.startsWith('[')) x = x.slice(1)
  if (x.endsWith(']')) x = x.slice(0, -1)
  return x.replace(/]]/g, ']')
}
function isPlainId(n, bt) {
  const s = bt.slice(n.from, n.to)
  return /^[A-Za-z_@#][A-Za-z0-9_@$#]*$/.test(s) || /^\[[^\]]+\]$/.test(s)
}
