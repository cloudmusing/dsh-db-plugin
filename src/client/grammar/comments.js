// 块注释外部词法扫描器（term 名 = 导出名，生成器按名接线）：
// T-SQL 支持【嵌套块注释】（/* /* */ */，SSMS/SqlParser 同语义）+ 任意星号排布（/****** x ******/）。
// 内建正则词元无嵌套计数能力（token 规则禁非尾递归），故逐字符扫描。
// 注意：input.peek(n) 是方法（peek(0)==next）——旧实现误当属性用恒真短路，是当初失败根因。
// 顶层保持纯函数（构建冒烟沙箱不触 DOM/navigator）。
import { ExternalTokenizer } from '@lezer/lr'
import * as T from './tsql-parser.terms.js'

export const BlockComment = new ExternalTokenizer((input, stack) => {
  if (input.peek(0) !== 47 /* / */ || input.peek(1) !== 42 /* * */) return
  input.advance(2)
  let depth = 1
  while (depth > 0) {
    const c = input.peek(0)
    if (c < 0) break   // EOF 未闭合：整段吞掉（有界容错）
    if (c === 47 && input.peek(1) === 42) { input.advance(2); depth++; continue }
    if (c === 42 && input.peek(1) === 47) { input.advance(2); depth--; continue }
    input.advance()
  }
  input.acceptToken(T.BlockComment)
})
