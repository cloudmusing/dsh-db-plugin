// WITH 多语义终结方案（一个扫描器产双词元）：
//   WITH + "("  → 无 CTE 可能（CTE 名不能是括号）：sink 态发 kwWithOpt（DDL 选项尾巴，如
//                 CREATE INDEX ... WITH (FILLFACTOR=90)）；表提示态 canShift(kwWith) → 发 kwWith（NOLOCK）
//   WITH + 字母 → CTE（WITH name AS）/ 表提示 → 发 kwWith
//   WITH + 数字 → SEQUENCE 选项（START WITH 1）→ 沉默回落 Identifier 原子
// peek() 无侵入前窥，零推进直到决策；顶层纯函数（构建冒烟沙箱不触 DOM/navigator）。
import { ExternalTokenizer } from '@lezer/lr'
import * as T from './tsql-parser.terms.js'

const isWs = (c) => c === 32 || c === 9 || c === 10 || c === 13
const isAlpha = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)

export const WithKW = new ExternalTokenizer((input, stack) => {
  if (!(input.peek(0) === 87 || input.peek(0) === 119)) return   // W w
  if (!(isAlpha(input.peek(1)) && isAlpha(input.peek(2)) && isAlpha(input.peek(3)))) return
  const w = [input.peek(1), input.peek(2), input.peek(3)].map((c) => String.fromCharCode(c >= 65 && c <= 90 ? c + 32 : c)).join('')
  if (w !== 'ith') return
  let j = 4
  while (isWs(input.peek(j))) j++
  const c = input.peek(j)
  if (c >= 48 && c <= 57) return   // 数字跟随 = SEQUENCE 选项 → 沉默
  if (c === 40 /* ( */) {
    if (stack.canShift(T.kwWithOpt)) { input.advance(4); input.acceptToken(T.kwWithOpt); return }
    if (stack.canShift(T.kwWith)) { input.advance(4); input.acceptToken(T.kwWith); return }   // 表提示 WITH(...)
    return
  }
  if (!stack.canShift(T.kwWith)) return
  input.advance(4)
  input.acceptToken(T.kwWith)
})
