// LEFT/RIGHT/UPDATE 词函数调用 vs 关键字锚双语义（LEFT(x,n) 函数 vs LEFT JOIN；UPDATE(col) 触发器函数 vs UPDATE 语句）：内置函数（left(x,n)/right(x,n)）vs JOIN 锚（left join）。
// LALR(1) 文法层不可解（同一个 kwLeft 词元，FnCall 要 "("，JoinTail 要 "join"——判定需 2 词前瞻）。
// 外部词法器有 peek()：仅当 left/right 后随 "(" 时发 FnLR 词元（函数调用），
// 否则沉默——主词法产出 Identifier → @external specialize 按上下文升格 kwLeft/kwRight（JOIN 锚）。
// 顶层纯函数（构建冒烟沙箱不触 DOM/navigator）。
import { ExternalTokenizer } from '@lezer/lr'
import * as T from './tsql-parser.terms.js'

const LC = [108, 76]    // l L
const RC = [114, 82]    // r R

export const FnLR = new ExternalTokenizer((input, stack) => {
  const c0 = input.peek(0)
  const UC = [117, 85]   // u U
  if (c0 !== LC[0] && c0 !== LC[1] && c0 !== RC[0] && c0 !== RC[1] && c0 !== UC[0] && c0 !== UC[1]) return
  let i = 0
  let word = ''
  for (;;) {
    const c = input.peek(i)
    if (c < 0) return
    const lc = c >= 65 && c <= 90 ? c + 32 : c
    if (lc >= 97 && lc <= 122) { word += String.fromCharCode(lc); i++ } else break
  }
  if (word !== 'left' && word !== 'right' && word !== 'update') return
  let j = i
  for (;;) {
    const c = input.peek(j)
    if (c === 32 || c === 9 || c === 10 || c === 13) j++
    else break
  }
  if (input.peek(j) !== 40 /* ( */) return
  if (!stack.canShift(T.FnLR)) return
  for (let k = 0; k < i; k++) input.advance()
  input.acceptToken(T.FnLR)
})
