// ShowPlanXML → 缩进操作符树文本（db_plan 工具输出）。浏览器里的图形化视图另用 planview.jsx。
// Node 无 DOMParser：内置迷你 XML 解析 + 本文件所需选择器子集
// （'Tag'、'A > B'、':scope > A > B'、'Tag[attr="v"]'、'*'）。SHOWPLAN 为机器生成
// 的规整 XML，无 CDATA/注释边界问题。

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

/** 解析 XML → {tag, attrs, children[], parent} 树（根为 #doc 伪元素）。 */
export function parseXml(xml) {
  const doc = { tag: '#doc', attrs: {}, children: [], parent: null }
  let cur = doc
  const n = xml.length
  let i = 0
  // 找标签结束 '>'，跳过引号内的 '>'（属性值里合法）
  const findTagEnd = (from) => {
    let q = null
    for (let j = from; j < n; j++) {
      const c = xml[j]
      if (q) { if (c === q) q = null }
      else if (c === '"' || c === "'") q = c
      else if (c === '>') return j
    }
    return -1
  }
  while (i < n) {
    const lt = xml.indexOf('<', i)
    if (lt < 0) break
    if (xml.startsWith('<!--', lt)) { const e = xml.indexOf('-->', lt); i = e < 0 ? n : e + 3; continue }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) { const e = xml.indexOf('>', lt); i = e < 0 ? n : e + 1; continue }
    const gt = findTagEnd(lt + 1)
    if (gt < 0) break
    let inner = xml.slice(lt + 1, gt)
    if (inner.startsWith('/')) {   // 结束标签
      if (cur.parent) cur = cur.parent
      i = gt + 1
      continue
    }
    const selfClose = inner.endsWith('/')
    if (selfClose) inner = inner.slice(0, -1)
    const m = /^([A-Za-z_][\w.:-]*)/.exec(inner)
    if (!m) { i = gt + 1; continue }
    const local = (name) => (name.includes(':') ? name.split(':').pop() : name)
    const attrs = {}
    const are = /([A-Za-z_][\w.:-]*)\s*=\s*"([^"]*)"|([A-Za-z_][\w.:-]*)\s*=\s*'([^']*)'/g
    let am
    while ((am = are.exec(inner))) {
      attrs[local(am[1] ?? am[3])] = decodeEntities(am[2] ?? am[4] ?? '')
    }
    const node = { tag: local(m[1]), attrs, children: [], parent: cur }
    cur.children.push(node)
    if (!selfClose) cur = node
    i = gt + 1
  }
  return doc
}

function descendants(el) {
  const out = []
  const walk = (e) => { for (const c of e.children) { out.push(c); walk(c) } }
  walk(el)
  return out
}

function parseSeg(seg) {
  const m = /^([A-Za-z_][\w.:-]*|\*)?(?:\[([\w.:-]+)="([^"]*)"\])?$/.exec(seg)
  if (!m) return { tag: null }
  return { tag: m[1] ?? null, attrName: m[2] ?? null, attrVal: m[3] ?? null }
}

function segMatch(el, p) {
  if (p.tag && p.tag !== '*' && el.tag !== p.tag) return false
  if (p.attrName && el.attrs[p.attrName] !== p.attrVal) return false
  return true
}

/** querySelectorAll 子集实现。 */
export function qsa(root, selector) {
  const scoped = selector.startsWith(':scope')
  const segs = selector.replace(/^:scope\s*/, '').split('>').map((s) => s.trim()).filter(Boolean).map(parseSeg)
  if (!segs.length) return []
  if (scoped) {
    let level = [root]
    for (const p of segs) {
      const next = []
      for (const e of level) for (const c of e.children) if (segMatch(c, p)) next.push(c)
      level = next
    }
    return level
  }
  const out = []
  for (const d of descendants(root)) {
    if (!segMatch(d, segs[segs.length - 1])) continue
    let e = d, ok = true
    for (let k = segs.length - 2; k >= 0; k--) {
      e = e.parent
      if (!e || !segMatch(e, segs[k])) { ok = false; break }
    }
    if (ok) out.push(d)
  }
  return out
}

export function planToText(xmls) {
  const list = Array.isArray(xmls) ? xmls : [xmls]
  const lines = []
  let stmtIdx = 0

  function relOps(el, depth) {
    for (const child of el.children) {
      if (child.tag === 'RelOp') {
        const op = child.attrs.PhysicalOp ?? '?'
        const logical = child.attrs.LogicalOp ?? ''
        const rows = child.attrs.ActualRows ?? child.attrs.EstimateRows ?? ''
        const cost = child.attrs.EstimatedTotalSubtreeCost ?? ''
        const pad = '  '.repeat(depth)
        const bits = [`${pad}• ${op}${logical ? ` [${logical}]` : ''}`]
        if (rows) bits.push(`行=${Number(rows).toLocaleString()}`)
        if (cost) bits.push(`成本=${Number(cost).toFixed(4)}`)
        lines.push(bits.join('  '))
        // 谓词：RelOp 直接子级的操作符容器（IndexSeek/NestedLoops 等）下的 Predicate
        for (const pred of qsa(child, ':scope > * > Predicate > ScalarOperator')) {
          const txt = (pred.attrs.ScalarString ?? '').trim()
          if (txt) lines.push(`${'  '.repeat(depth + 1)}谓词: ${txt.slice(0, 300)}`)
        }
        // 嵌套 RelOp 在操作符容器内（任意深度），整体降一层递归
        relOps(child, depth + 1)
      } else {
        relOps(child, depth)
      }
    }
  }

  for (const xml of list) {
    const doc = parseXml(xml)
    const stmts = qsa(doc, 'StmtSimple')
    if (stmts.length === 0) {
      // 容错：遍历所有 Batch > Statements
      relOps(doc.children[0] ?? doc, 0)
    }
    for (const stmt of stmts) {
      stmtIdx++
      const text = (stmt.attrs.StatementText ?? '').trim().replace(/\s+/g, ' ')
      const cost = stmt.attrs.StatementSubTreeCost ?? ''
      lines.push(`## 语句 ${stmtIdx}: ${text.slice(0, 200)}${cost ? `（子树成本 ${Number(cost).toFixed(4)}）` : ''}`)
      relOps(stmt, 1)
      // 缺失索引提示
      for (const mi of qsa(stmt, 'MissingIndexes > MissingIndexGroup')) {
        const impact = mi.attrs.Impact ?? ''
        lines.push(`⚠ 缺失索引（影响 ${Number(impact).toFixed(0)}%）:`)
        for (const idx of qsa(mi, 'MissingIndex')) {
          const cols = []
          for (const g of qsa(idx, 'ColumnGroup[Usage="EQUALITY"] > Column')) cols.push(`= ${g.attrs.Name}`)
          for (const g of qsa(idx, 'ColumnGroup[Usage="INEQUALITY"] > Column')) cols.push(`> ${g.attrs.Name}`)
          for (const g of qsa(idx, 'ColumnGroup[Usage="INCLUDE"] > Column')) cols.push(`INCLUDE ${g.attrs.Name}`)
          lines.push(`  ${idx.attrs.Table}: ${cols.join(', ')}`)
        }
      }
    }
  }
  return lines.join('\n') || '(无可视操作符)'
}
