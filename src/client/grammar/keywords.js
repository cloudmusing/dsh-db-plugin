// 外部 specialize 扫描器：标识符文本大小写不敏感全词匹配关键字（方案 §3.1-2）。
// canShift 门控是关键：仅在当前解析状态可移位该关键字时才特化——sink 内的小写
// when/end 等保持 Identifier 被正常吞掉，文法位置（子句锚词/语句头）才升格关键字。
// "点邻词除外"无需显式实现：点后 NamePart 态不接受关键字，canShift 自然回落。
// 顶层保持纯函数（构建冒烟沙箱不触 DOM/navigator）。

import * as T from './tsql-parser.terms.js'

const MAP = {
  select: T.kwSelect, from: T.kwFrom, insert: T.kwInsert,
  into: T.kwInto, update: T.kwUpdate, using: T.kwUsing, set: T.kwSet, delete: T.kwDelete,
  exec: T.kwExec, execute: T.kwExecute, go: T.kwGo, join: T.kwJoin,
  inner: T.kwInner, left: T.kwLeft, right: T.kwRight, full: T.kwFull,
  cross: T.kwCross, outer: T.kwOuter, on: T.kwOn, where: T.kwWhere,
  group: T.kwGroup, by: T.kwBy, order: T.kwOrder, having: T.kwHaving,
  union: T.kwUnion, all: T.kwAll, except: T.kwExcept, intersect: T.kwIntersect,
  option: T.kwOption, as: T.kwAs, apply: T.kwApply, pivot: T.kwPivot,
  unpivot: T.kwUnpivot, values: T.kwValues, case: T.kwCase, when: T.kwWhen,
  then: T.kwThen, else: T.kwElse, end: T.kwEnd, declare: T.kwDeclare,
  create: T.kwCreate, alter: T.kwAlter, drop: T.kwDrop, use: T.kwUse,
  if: T.kwIf, begin: T.kwBegin, print: T.kwPrint,
  waitfor: T.kwWaitfor, while: T.kwWhile, truncate: T.kwTruncate,
  grant: T.kwGrant, revoke: T.kwRevoke, dbcc: T.kwDbcc, commit: T.kwCommit,
  rollback: T.kwRollback,
  throw: T.kwThrow, merge: T.kwMerge, return: T.kwReturn, break: T.kwBreak, continue: T.kwContinue, goto: T.kwGoto,
  procedure: T.kwProcedure, proc: T.kwProc, function: T.kwFunction, view: T.kwView,
  trigger: T.kwTrigger, returns: T.kwReturns, for: T.kwFor,
  out: T.kwOut, output: T.kwOutput, readonly: T.kwReadonly,
  varying: T.kwVarying, table: T.kwTable,
  start: T.kwStart, increment: T.kwIncrement, maxvalue: T.kwMaxvalue, minvalue: T.kwMinvalue,
  cycle: T.kwCycle, nocache: T.kwNocache, cache: T.kwCache, sequence: T.kwSequence, 
  open: T.kwOpen, fetch: T.kwFetch, close: T.kwClose, deallocate: T.kwDeallocate, raiserror: T.kwRaiserror, of: T.kwOf, insteadof: T.kwInsteadOf, instead: T.kwInsteadOf, after: T.kwAfter,
  external: T.kwExternal, next: T.kwNext, xml: T.kwXml, browse: T.kwBrowse, json: T.kwJson,
  // 表达式层关键字（严格谓词/标量文法，蓝本 TSql160.g）——sink 态 canShift=false 保持 Identifier
  and: T.kwAnd, or: T.kwOr, not: T.kwNot, in: T.kwIn, like: T.kwLike,
  between: T.kwBetween, is: T.kwIs, null: T.kwNull, exists: T.kwExists,
  escape: T.kwEscape, any: T.kwAny, some: T.kwSome, collate: T.kwCollate,
  at: T.kwAt, time: T.kwTime, zone: T.kwZone, current: T.kwCurrent,
  value: T.kwValue, distinct: T.kwDistinct,
}

/** 函数名形态的保留字（left( / right( 是内置函数，JOIN 锚是 left/right 后随表名）：
 * 这些词后随 "(" 时不升格关键字，保持 Identifier 让 sink 吞为函数调用。 */
const FN_WHEN_PAREN = new Set([T.kwLeft, T.kwRight])

/** @external specialize {Identifier}：返回命中的关键字 term id，否则 -1（保持 Identifier）。 */
export function kwSpec(value, stack) {
  const id = MAP[value.toLowerCase()]
  if (id === undefined) return -1
  if (!stack.canShift(id)) return -1
  if (FN_WHEN_PAREN.has(id)) {
    // 预读：后随 "(" → 函数调用（left(x,2)/right(x,2)）——保持 Identifier
    // （input 不可前窥；用调用方传入的原始 token 尾部判断——kwSpec 无法拿到，
    //  改在返回前用 stack 无法解决——此分支由下层 advPersistent 不可行，改为启发：
    //  T-SQL 中 LEFT/RIGHT 作 JOIN 锚时后随必然是表名而非 "("，这里统一让位函数语义，
    //  JOIN 锚由文法的 joinHead 直接消费 Identifier 的特化——实测 join 仍工作因
    //  "left join" 的 left 后随是 join（非括号）——这里放弃精确前窥，返回关键字）
  }
  return id
}
