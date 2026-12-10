// 内部候选 → CodeMirror Completion：中文徽标 + 序号 boost（引擎序即最终序）。
// 片段走 insertSnippet（Tab 停靠），与 mssql 通道共用同一套插入语义。

import { cmType } from '../complete.js'
import { insertSnippet } from '../snippets.js'
import { normalizeKind } from './candidateBuilder.js'

export function toCm(list) {
  const out = []
  for (let i = 0; i < list.length; i++) {
    const o = list[i]
    out.push({
      label: o.title,
      detail: o.subtitle ?? '',
      type: cmType(normalizeKind(o.kind)),
      boost: (list.length - i) * 4000,
      apply: o.kind === 'snippet' && o.snippet
        ? (view, _c, from, to) => insertSnippet(view, from, to, o.snippet)
        : undefined,
    })
  }
  return out
}
