// 消息页口径（对齐 vscode-mssql）：时间列 + 内容列。
//  10:56:42 AM | Started executing query at Line 1
//             | Msg 156, Level 15, State 1, Line 8
//             | 关键字 'SELECT' 附近有语法错误。
//  10:56:42 AM | Total execution time: 00:00:00.010
// 时间只挂在起止两行；Msg 头与正文是同一条消息里的换行（消息列 white-space:pre-wrap）。

/** 文档偏移 → 1 基行号（选择执行时消息里的行号按整篇文档计）。 */
export function lineAt(text, from) {
  return String(text ?? '').slice(0, Math.max(0, Number(from) || 0)).split('\n').length
}

/** 毫秒 → 00:00:00.010（STS TimeSpan 口径）。 */
export function fmtElapsed(ms) {
  const n = Math.max(0, Math.round(Number(ms) || 0))
  const p2 = (v) => String(v).padStart(2, '0')
  return `${p2(Math.floor(n / 3_600_000))}:${p2(Math.floor((n % 3_600_000) / 60_000))}:${p2(Math.floor((n % 60_000) / 1000))}.${String(n % 1000).padStart(3, '0')}`
}

/** 单条 SQL 错误 → 消息行；lineStart 为被执行 SQL 的文档起行（1 基）。 */
export function errorMessageOf(e, lineStart = 1) {
  const text = String(e?.message ?? e ?? '')
  if (typeof e?.number !== 'number') return { time: '', text, isError: true }
  const batchLine = Number(e.lineNumber)
  const line = Number.isFinite(batchLine) && batchLine > 0 ? batchLine + lineStart - 1 : lineStart
  return {
    time: '',
    text: `Msg ${e.number}, Level ${e.class ?? 16}, State ${e.state ?? 0}, Line ${line}\n${text}`,
    isError: true,
  }
}

/** 一次执行的消息列表：起始行、执行中消息、错误、总耗时。 */
export function buildExecMessages({ startedAt, endedAt, lineStart = 1, messages = [], error = null, elapsedMs = 0 }) {
  const out = [{ time: new Date(startedAt).toLocaleTimeString(), text: `Started executing query at Line ${lineStart}` }]
  for (const m of messages) out.push(typeof m === 'string' ? { time: '', text: m } : m)
  if (error) {
    const list = Array.isArray(error.errors) && error.errors.length ? error.errors : [error]
    for (const e of list) out.push(errorMessageOf(e, lineStart))
  }
  out.push({ time: new Date(endedAt).toLocaleTimeString(), text: `Total execution time: ${fmtElapsed(elapsedMs)}` })
  return out
}
