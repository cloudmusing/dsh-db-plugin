// 代码片段（移植 LegacySQL SqlSnippetEngine 七个模板）：general 位输入触发词后作为
// 补全候选出现；插入后 ${n:默认} 生成 Tab 停靠位（重复编号只在首个出现处停靠），
// $0 为最终光标。停靠位随文档编辑经 StateField 映射修正。

import { StateEffect, StateField } from '@codemirror/state'

export const SNIPPETS = [
  { id: 'ssf', prefix: 'ssf', title: 'SELECT * FROM', description: '查询模板', body: 'SELECT *\nFROM ${1:dbo.Table}\nWHERE ${2:1 = 1}$0' },
  { id: 'sel', prefix: 'sel', title: 'SELECT 列清单', description: '选择列查询', body: 'SELECT ${1:columns}\nFROM ${2:dbo.Table}\nWHERE ${3:1 = 1}$0' },
  { id: 'ins', prefix: 'ins', title: 'INSERT 插入行', description: '插入语句', body: 'INSERT INTO ${1:dbo.Table} (${2:columns})\nVALUES (${3:values})$0' },
  { id: 'upd', prefix: 'upd', title: 'UPDATE 更新行', description: '更新语句', body: 'UPDATE ${1:dbo.Table}\nSET ${2:column} = ${3:value}\nWHERE ${4:1 = 1}$0' },
  { id: 'del', prefix: 'del', title: 'DELETE 删除行', description: '删除语句', body: 'DELETE FROM ${1:dbo.Table}\nWHERE ${2:1 = 1}$0' },
  { id: 'join', prefix: 'join', title: 'JOIN 两表连接', description: '连接查询', body: 'SELECT ${1:a.columns}\nFROM ${2:dbo.TableA} a\nJOIN ${3:dbo.TableB} b ON b.${4:id} = a.${5:id}$0' },
  { id: 'cte', prefix: 'cte', title: 'CTE 公用表表达式', description: 'CTE 模板', body: 'WITH ${1:cte} AS (\n    SELECT ${2:*}\n    FROM ${3:dbo.Table}\n)\nSELECT *\nFROM ${1:cte}$0' },
]

/** 片段候选：前缀长度 ≥2 且与触发词精确相等（LegacySQL Candidates 同口径）。 */
export function snippetCandidates(prefix) {
  if (!prefix) return []
  const p = prefix.startsWith('[') ? prefix.slice(1) : prefix
  if (p.length < 2) return []
  return SNIPPETS.filter((d) => d.prefix.toLowerCase() === p.toLowerCase())
}

/** 模板实例化：换行归一后解析 ${n:默认}/$n/$0，返回文本与停靠位。 */
export function instantiateSnippet(def, newLine = '\n') {
  const nl = newLine || '\n'
  const src = (def?.body ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, nl)
  let text = ''
  let finalCaret = -1
  const stops = []
  const seen = new Set()
  let i = 0
  while (i < src.length) {
    if (src[i] === '$' && i + 1 < src.length) {
      if (src[i + 1] === '{') {
        const close = src.indexOf('}', i + 2)
        if (close > i) {
          const inner = src.slice(i + 2, close)
          const colon = inner.indexOf(':')
          const num = colon >= 0 ? inner.slice(0, colon) : inner
          const defText = colon >= 0 ? inner.slice(colon + 1) : ''
          if (/^\d+$/.test(num)) {
            const n = Number(num)
            if (n > 0 && !seen.has(n)) {
              seen.add(n)
              stops.push({ from: text.length, to: text.length + defText.length })
            }
            text += defText
            i = close + 1
            continue
          }
        }
      } else {
        let j = i + 1
        while (j < src.length && /\d/.test(src[j])) j++
        if (j > i + 1) {
          const n = Number(src.slice(i + 1, j))
          if (n === 0) finalCaret = text.length
          else if (!seen.has(n)) {
            seen.add(n)
            stops.push({ from: text.length, to: text.length })
          }
          i = j
          continue
        }
      }
    }
    text += src[i]
    i++
  }
  stops.sort((a, b) => a.from - b.from)
  return { text, stops, finalCaret: finalCaret >= 0 ? finalCaret : text.length }
}

const setSession = StateEffect.define()

/** Tab 停靠会话：停靠位随文档编辑映射；null=不在会话中。 */
export const snippetSession = StateField.define({
  create() { return null },
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setSession)) return e.value
    if (!value || !tr.docChanged) return value
    const stops = value.stops.map((s) => {
      const from = tr.changes.mapPos(s.from, 1)
      const to = Math.max(from, tr.changes.mapPos(s.to, -1))
      return { from, to }
    })
    return { stops, index: Math.min(value.index, Math.max(0, stops.length - 1)) }
  },
})

/** Tab：会话存活则跳下一个停靠位；最后一个之后退出会话并让位给常规 Tab。 */
export function advanceSnippet(view) {
  const s = view.state.field(snippetSession, false)
  if (!s) return false
  const next = s.index + 1
  if (next >= s.stops.length) {
    view.dispatch({ effects: setSession.of(null) })
    return false
  }
  const stop = s.stops[next]
  view.dispatch({
    selection: { anchor: stop.from, head: stop.to },
    effects: setSession.of({ stops: s.stops, index: next }),
    scrollIntoView: true,
  })
  return true
}

export function clearSnippet(view) {
  if (!view.state.field(snippetSession, false)) return
  view.dispatch({ effects: setSession.of(null) })
}

/** 插入片段（CM completion apply）：替换触发词，选中首个停靠位。 */
export function insertSnippet(view, from, to, def) {
  const docText = view.state.doc.toString()
  const inst = instantiateSnippet(def, docText.includes('\r\n') ? '\r\n' : '\n')
  const stops = inst.stops.map((s) => ({ from: from + s.from, to: from + s.to }))
  const first = stops[0] ?? null
  view.dispatch({
    changes: { from, to, insert: inst.text },
    selection: first ? { anchor: first.from, head: first.to } : { anchor: from + inst.finalCaret },
    effects: setSession.of(stops.length ? { stops, index: 0 } : null),
    userEvent: 'input.complete',
  })
  return true
}
