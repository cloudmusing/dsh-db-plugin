// 行注释文本变换（SSMS / VS Code 口径）：纯函数，编辑器只负责落成 CodeMirror 事务。
// 移植 LegacySQL SqlLineComments：目标行=光标行；有选区=选区覆盖的整行（终点恰在行首
// 时不含该行）。comment=逐行在首个非空白列插方言注释符（缩进保留；空行/纯空白行不碰）；
// uncomment=去掉行首注释符和一个紧随空格；toggle=全部非空行已注释才反注释，否则全注释
// （混排=全当未注释，与 LegacySQL / VS Code 一致）。
// 方言（P3）：mssql/postgres='--'；mysql='#'——MySQL 的 `--` 必须后跟空格才是注释
// （`--xxx` 是双负号表达式），插 '--' 会产生语法错误，故 MySQL 用 # 注释符。

const TOKENS = {
  mssql: '--', azuresql: '--',
  postgres: '--', kingbase: '--', opengauss: '--',
  sqlite: '--', clickhouse: '--', trino: '--', oracle: '--',
  mysql: '#', mariadb: '#', tidb: '#', oceanbase: '#',
}

/**
 * @param {string} text
 * @param {number} selFrom
 * @param {number} selTo
 * @param {'comment'|'uncomment'|'toggle'} [mode]
 * @param {string} [dialect] 'mssql'|'mysql'|'postgres'（缺省 mssql——旧调用点零迁移）
 * @returns {{ edits: {from:number,to:number,insert:string}[], from:number, to:number } | null}
 *   edits 按行升序，可直接交给 EditorState.changes()；from/to 是随编辑映射后的选区。
 */
export function planLineComments(text, selFrom, selTo, mode = 'toggle', dialect = 'mssql') {
  const TOKEN = TOKENS[dialect] ?? '--'
  text = text ?? ''
  const from = Math.max(0, Math.min(selFrom ?? 0, text.length))
  const to = Math.max(from, Math.min(selTo ?? from, text.length))
  const starts = lineStarts(text)
  let first = lineOf(starts, from)
  let last = lineOf(starts, to)
  if (to > from && last > first && starts[last] === to) last--

  const lines = []
  let anyContent = false
  let allCommented = true
  for (let i = first; i <= last; i++) {
    const end = contentEnd(text, starts, i)
    let pos = starts[i]
    while (pos < end && (text[pos] === ' ' || text[pos] === '\t')) pos++
    lines.push({ pos, end })
    if (pos >= end) continue
    anyContent = true
    if (!text.startsWith(TOKEN, pos)) allCommented = false
  }
  if (!anyContent) return null

  const uncomment = mode === 'uncomment' || (mode === 'toggle' && allCommented)
  const edits = []
  for (const ln of lines) {
    if (ln.pos >= ln.end) continue
    if (uncomment) {
      if (!text.startsWith(TOKEN, ln.pos)) continue
      const eat = text[ln.pos + TOKEN.length] === ' ' ? TOKEN.length + 1 : TOKEN.length
      edits.push({ from: ln.pos, to: ln.pos + eat, insert: '' })
    } else {
      edits.push({ from: ln.pos, to: ln.pos, insert: TOKEN })
    }
  }
  if (!edits.length) return null
  return { edits, from: mapOffset(from, edits), to: mapOffset(to, edits) }
}

/** 把 edits 依次套到原文本（单测/诊断用；编辑器直接单事务应用）。 */
export function applyLineCommentEdits(text, edits) {
  let out = ''
  let prev = 0
  for (const e of edits) {
    out += text.slice(prev, e.from) + e.insert
    prev = e.to
  }
  return out + text.slice(prev)
}

function lineStarts(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return starts
}

/** 行内容末尾（不含 \r\n）。 */
function contentEnd(text, starts, line) {
  let end = line + 1 < starts.length ? starts[line + 1] : text.length
  if (end > starts[line] && text[end - 1] === '\n') end--
  if (end > starts[line] && text[end - 1] === '\r') end--
  return end
}

function lineOf(starts, offset) {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** 原偏移 → 编辑后偏移（落在被删掉的 "--" 里=贴到注释符起点）。 */
function mapOffset(offset, edits) {
  let shift = 0
  for (const e of edits) {
    if (offset < e.from) break
    if (offset < e.to) return e.from + shift
    shift += e.insert.length - (e.to - e.from)
  }
  return offset + shift
}
