// 参数提示：LegacySQL SqlCompletionEngine.ClassifyParamHint / SqlParamHintPopup 的 Web 移植。
// 两种位置：fn(...) 实参内（call 模式）与 EXEC [@ret =] schema.proc <args>（exec 模式）。
// 逆扫窗口 2048 字符的轻量词法（字符串/注释/括号名/换行），只做签名定位，不做语法校验。

import { completionStatus } from '@codemirror/autocomplete'
import { KEYWORDS, FUNCTIONS } from './sqlkeywords.js'

const WINDOW = 2048
const KIND_ZH = { proc: '存储过程', func: '函数', tvf: '表值函数' }
const WORD_RE = /[\p{L}\p{N}_@#$]/u

function isWordChar(ch) { return !!ch && WORD_RE.test(ch) }
function unbracket(s) {
  let x = String(s ?? '')
  if (x.startsWith('[') && x.endsWith(']')) x = x.slice(1, -1)
  return x.replace(/]]/g, ']')
}
function isNameWord(t) { return t?.kind === 'word' && !t.text.startsWith('@') }
function isIdentWord(t) { return isNameWord(t) && (t.text.startsWith('[') || !/[0-9]/.test(t.text[0])) }

/** 窗口词法：Word / Str / Comment / Nl / Punct（空白跳过，\r 丢弃）。 */
function lexWindow(text, start, end) {
  const toks = []
  let i = start
  while (i < end) {
    const ch = text[i]
    if (ch === '\r') { i++; continue }
    if (ch === '\n') { toks.push({ kind: 'nl', start: i, end: i + 1 }); i++; continue }
    if (ch === ' ' || ch === '\t' || ch === '\f' || ch === '\v') { i++; continue }
    if (ch === '-' && text[i + 1] === '-') {
      let j = i
      while (j < end && text[j] !== '\n' && text[j] !== '\r') j++
      toks.push({ kind: 'comment', start: i, end: j }); i = j; continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      let depth = 1
      let j = i + 2
      while (j < end && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; continue }
        if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; continue }
        j++
      }
      toks.push({ kind: 'comment', start: i, end: j }); i = j; continue
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1
      while (j < end) {
        if (text[j] === ch) {
          if (text[j + 1] === ch) { j += 2; continue }
          j++
          break
        }
        j++
      }
      toks.push({ kind: 'str', start: i, end: j }); i = j; continue
    }
    if (ch === '[') {
      let j = i + 1
      while (j < end) {
        if (text[j] === ']') {
          if (text[j + 1] === ']') { j += 2; continue }
          j++
          break
        }
        j++
      }
      toks.push({ kind: 'word', start: i, end: j, text: text.slice(i, j) }); i = j; continue
    }
    if (isWordChar(ch)) {
      let j = i + 1
      while (j < end && isWordChar(text[j])) j++
      toks.push({ kind: 'word', start: i, end: j, text: text.slice(i, j) }); i = j; continue
    }
    toks.push({ kind: 'punct', start: i, end: i + 1, text: ch })
    i++
  }
  return toks
}

/** 名字链：word ('.' word)* ≤3 段；db..t 的空段记 ''。 */
function parseNameForward(toks, i) {
  const parts = []
  let start = -1
  if (!isIdentWord(toks[i])) return { parts, endIdx: i, start }
  start = toks[i].start
  parts.push(toks[i].text)
  i++
  while (parts.length < 3 && toks[i]?.text === '.') {
    i++
    if (isIdentWord(toks[i])) {
      parts.push(toks[i].text)
      i++
    } else {
      parts.push('')
      if (toks[i]?.text !== '.') break
    }
  }
  return { parts, endIdx: i, start }
}

function splitName(parts) {
  const p = parts.map(unbracket)
  if (p.length === 1) return { dbPart: null, schema: null, name: p[0] }
  if (p.length === 2) return { dbPart: null, schema: p[0] || null, name: p[1] }
  return { dbPart: p[0] || null, schema: p[1] || null, name: p[2] }
}

function isExecToken(t) {
  const w = t?.kind === 'word' ? t.text.toUpperCase() : ''
  return w === 'EXEC' || w === 'EXECUTE'
}

function classifyExec(seg) {
  let execIdx = -1
  for (let i = seg.length - 1; i >= 0; i--) {
    if (isExecToken(seg[i])) { execIdx = i; break }
  }
  if (execIdx < 0) return null
  let k = execIdx + 1
  // EXEC @ret = proc
  if (seg[k]?.kind === 'word' && seg[k].text.startsWith('@') && seg[k + 1]?.text === '=') k += 2
  const nm = parseNameForward(seg, k)
  if (!nm.parts.length) return null
  const { dbPart, schema, name } = splitName(nm.parts)
  if (!name) return null
  const rest = seg.slice(nm.endIdx)
  if (!rest.length) {
    return { mode: 'exec', dbPart, schema, name, nameStart: nm.start, argIndex: 0, justAfterName: true }
  }
  let argIndex = 0
  if (rest[0].text === '(') {
    let depth = 1
    for (let i = 1; i < rest.length; i++) {
      const t = rest[i]
      if (t.kind === 'nl' || t.text === ';') return null
      if (t.text === '(') depth++
      else if (t.text === ')') {
        depth--
        if (depth === 0) return null   // 光标在调用之后
      } else if (t.text === ',' && depth === 1) argIndex++
    }
  } else {
    let depth = 0
    for (const t of rest) {
      if (t.kind === 'nl' || t.text === ';') return null
      if (t.text === '(') depth++
      else if (t.text === ')') {
        if (depth === 0) return null
        depth--
      } else if (t.text === ',' && depth === 0) argIndex++
    }
  }
  return { mode: 'exec', dbPart, schema, name, nameStart: nm.start, argIndex, justAfterName: false }
}

function classifyCall(seg, isKeyword) {
  const stack = []
  for (let i = 0; i < seg.length; i++) {
    const t = seg[i]
    if (t.text === '(') stack.push(i)
    else if (t.text === ')') stack.pop()
  }
  const open = stack[stack.length - 1]
  if (open === undefined) return null
  let i = open - 1
  const last = seg[i]
  if (!isIdentWord(last)) return null
  const lastText = unbracket(last.text)
  if (!last.text.startsWith('[') && isKeyword(lastText)) return null
  const parts = [last.text]
  let start = last.start
  i -= 1
  while (parts.length < 3 && seg[i]?.text === '.') {
    const w = seg[i - 1]
    if (!isIdentWord(w)) return null
    parts.unshift(w.text)
    start = w.start
    i -= 2
  }
  if (seg[i]?.text === '.') return null   // 超过 3 段
  if (isExecToken(seg[i])) return null     // EXEC p (…) 交给 exec 分类（含换行校验）
  let argIndex = 0
  let depth = 0
  for (let x = open + 1; x < seg.length; x++) {
    const t = seg[x]
    if (t.text === '(') depth++
    else if (t.text === ')') {
      if (depth === 0) return null   // 调用已闭合
      depth--
    } else if (t.text === ',' && depth === 0) argIndex++
  }
  const { dbPart, schema, name } = splitName(parts)
  if (!name) return null
  return { mode: 'call', dbPart, schema, name, nameStart: start, argIndex, justAfterName: false }
}

/**
 * 光标位置 → 参数提示上下文（null=不在过程/函数调用位置）。
 * isKeyword 可注入（默认 KEYWORDS+FUNCTIONS 宽口径）。
 */
export function classifyParamHint(text, pos, isKeyword = (w) => KEYWORDS.has(w.toUpperCase()) || FUNCTIONS.has(w.toUpperCase())) {
  if (!text || pos < 0 || pos > text.length) return null
  const winStart = Math.max(0, pos - WINDOW)
  const toks = lexWindow(text, winStart, pos).filter((t) => t.kind !== 'comment')
  // call 允许实参跨行：全窗口配平括号；exec 只认当前行/语句段
  const call = classifyCall(toks, isKeyword)
  if (call) return call
  let boundary = -1
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].kind === 'nl' || toks[i].text === ';') boundary = i
  }
  return classifyExec(toks.slice(boundary + 1))
}

/** 上下文 + 目录 → 目标过程/函数（跨库/未命中/非例程 → null）。 */
export function resolveParamTarget(ctx, catalog) {
  if (!ctx || !catalog) return null
  if (catalog.connected === false) return null
  if (ctx.dbPart && catalog.database && ctx.dbPart.toLowerCase() !== String(catalog.database).toLowerCase()) return null
  const objs = catalog.objects ?? []
  const nl = ctx.name.toLowerCase()
  const obj = ctx.schema
    ? objs.find((o) => o.name.toLowerCase() === nl && String(o.schema_name ?? '').toLowerCase() === ctx.schema.toLowerCase())
    : objs.find((o) => o.name.toLowerCase() === nl)
  if (!obj) return null
  if (!['proc', 'func', 'tvf'].includes(obj.kind)) return null
  return { schema: obj.schema_name ?? ctx.schema ?? null, name: obj.name, kind: obj.kind }
}

/** 参数签名模型（params 为宿主 parameters() 行：ret 标记标量返回值）。 */
export function buildParamHintModel(ctx, target, params) {
  const ps = params ?? []
  const list = ps.filter((p) => !p.ret)
  const ret = ps.find((p) => p.ret)
  const display = `${target.schema ? target.schema + '.' : ''}${target.name}`
  const meta = [KIND_ZH[target.kind] ?? target.kind]
  if (target.schema) meta.push(target.schema)
  meta.push(`${list.length} 参数`)
  if (ctx.mode === 'call' && ret?.type) meta.push(`→ 返回 ${ret.type}`)
  const labels = list.map((p) => `${p.name ?? ''} ${p.type ?? ''}${p.out ? ' OUT' : ''}`.replace(/\s+/g, ' ').trim())
  const index = list.length ? Math.max(0, Math.min(ctx.argIndex, list.length - 1)) : -1
  return { name: display, meta: meta.join(' · '), labels, index, empty: !list.length }
}

function el(tag, cls, text) {
  const d = document.createElement(tag)
  if (cls) d.className = cls
  if (text != null) d.textContent = text
  return d
}

function renderParams(sig, model, mode) {
  const i = model.index
  if (mode === true) {
    model.labels.forEach((label, n) => {
      if (n) sig.appendChild(el('span', 'dbw-paramhint-sep', ', '))
      sig.appendChild(el('span', n === i ? 'dbw-paramhint-param dbw-paramhint-cur' : 'dbw-paramhint-param', label))
    })
    return
  }
  if (mode === 'cur') {
    // 极端长类型：仅保留当前参（LegacySQL 的不变量：当前参恒可见）
    if (i > 0) sig.appendChild(el('span', 'dbw-paramhint-sep', '…, '))
    sig.appendChild(el('span', 'dbw-paramhint-param dbw-paramhint-cur', model.labels[i]))
    if (model.labels[i + 1] != null) sig.appendChild(el('span', 'dbw-paramhint-sep', ', …'))
    return
  }
  if (i > 0) sig.appendChild(el('span', 'dbw-paramhint-sep', '…, '))
  if (i - 1 >= 0) {
    sig.appendChild(el('span', 'dbw-paramhint-param', model.labels[i - 1]))
    sig.appendChild(el('span', 'dbw-paramhint-sep', ', '))
  }
  sig.appendChild(el('span', 'dbw-paramhint-param dbw-paramhint-cur', model.labels[i]))
  if (model.labels[i + 1] != null) {
    sig.appendChild(el('span', 'dbw-paramhint-sep', ', '))
    sig.appendChild(el('span', 'dbw-paramhint-param', model.labels[i + 1]))
  }
  if (model.labels[i + 2] != null) sig.appendChild(el('span', 'dbw-paramhint-sep', ', …'))
}

/**
 * 参数提示控制器：update(view) 按当前光标重估；Esc 锁定（按 nameStart）；
 * Ctrl+Shift+Space force 重开；滚动/失焦自动收起。
 */
export function createParamHint(getCatalog) {
  let view = null
  let box = null
  let lockedStart = null
  let pendingKey = null

  const isKeyword = (w) => KEYWORDS.has(w.toUpperCase()) || FUNCTIONS.has(w.toUpperCase())

  function ensureBox() {
    if (box || !view) return box
    box = document.createElement('div')
    box.className = 'dbw-paramhint'
    box.style.display = 'none'
    view.dom.appendChild(box)
    return box
  }

  function hide() {
    if (box) box.style.display = 'none'
  }

  function position(ctx) {
    const rect = view?.coordsAtPos(Math.min(ctx.nameStart, view.state.doc.length))
    if (!rect) { hide(); return }
    const w = box.offsetWidth
    const h = box.offsetHeight
    let left = rect.left
    let top = rect.top - h - 2
    if (top < 4) top = rect.bottom + 2
    left = Math.max(4, Math.min(left, window.innerWidth - w - 8))
    box.style.left = `${Math.round(left)}px`
    box.style.top = `${Math.round(top)}px`
  }

  function render(model, ctx) {
    ensureBox()
    box.textContent = ''
    // 单行长条：名字 + 全签名同行，元信息第二行（LegacySQL SqlParamHintPopup 布局）
    const line1 = el('div', 'dbw-paramhint-line1')
    line1.appendChild(el('span', 'dbw-paramhint-name', model.name))
    if (model.empty) {
      line1.appendChild(el('span', 'dbw-paramhint-empty', ' （无参数）'))
    } else {
      line1.appendChild(document.createTextNode(' '))
      const sig = el('span', 'dbw-paramhint-sig')
      renderParams(sig, model, true)
      line1.appendChild(sig)
    }
    box.appendChild(line1)
    box.appendChild(el('div', 'dbw-paramhint-meta', model.meta))
    box.style.display = 'block'
    // 长签名窗口化（自然宽超封顶宽）：只留 prev/cur/next，仍超宽再退到仅当前参
    if (!model.empty && box.scrollWidth > box.clientWidth + 1) {
      const sig = line1.querySelector('.dbw-paramhint-sig')
      sig.textContent = ''
      renderParams(sig, model, false)
      if (box.scrollWidth > box.clientWidth + 1) {
        sig.textContent = ''
        renderParams(sig, model, 'cur')
      }
    }
    position(ctx)
  }

  function update(v, force = false) {
    if (v) view = v
    if (!view) return false
    const text = view.state.doc.toString()
    const ctx = classifyParamHint(text, view.state.selection.main.head, isKeyword)
    if (!ctx) { hide(); return false }
    if (!force && lockedStart !== null && lockedStart === ctx.nameStart) { hide(); return false }
    const catalog = getCatalog()
    const target = resolveParamTarget(ctx, catalog)
    if (!target) { hide(); return false }
    const ps = catalog?.peekParameters?.(target.schema, target.name)
    if (ps === undefined) {
      hide()
      const key = `${target.schema ?? ''}.${target.name}`.toLowerCase()
      if (pendingKey !== key) {
        pendingKey = key
        Promise.resolve(catalog.parametersOf?.(target.schema, target.name))
          .catch(() => {})
          .then(() => {
            pendingKey = null
            if (!view || lockedStart === ctx.nameStart) return
            const t2 = view.state.doc.toString()
            const c2 = classifyParamHint(t2, view.state.selection.main.head, isKeyword)
            if (c2 && c2.nameStart === ctx.nameStart) update(view)
          })
      }
      return false
    }
    const model = buildParamHintModel(ctx, target, ps)
    if (!model) { hide(); return false }
    render(model, ctx)
    return true
  }

  /** Esc：提示开着且补全未开 → 收起并锁定当前 nameStart（返回 true 吃掉按键）。 */
  function escape(v) {
    if (!box || box.style.display === 'none') return false
    if (completionStatus(v.state) !== null) return false
    const ctx = classifyParamHint(v.state.doc.toString(), v.state.selection.main.head, isKeyword)
    lockedStart = ctx ? ctx.nameStart : -1
    hide()
    return true
  }

  function force(v) {
    lockedStart = null
    return update(v, true)
  }

  function blur() { hide() }

  const onScroll = () => hide()
  const onResize = () => hide()
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onResize)

  function destroy() {
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onResize)
    box?.remove()
    box = null
    view = null
  }

  return { update, escape, force, blur, destroy }
}
