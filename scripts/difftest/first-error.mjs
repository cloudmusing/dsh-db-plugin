// 首个 ⚠ 定位器：对语料里失败文件打第一个错误位置及上下文，归拢共性炸点。
// 用法：node scripts/difftest/first-error.mjs [corpusFile] [N]
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parser } from '../../src/client/grammar/tsql-parser.js'
import { batchRanges } from '../../src/client/treescope.js'

const here = dirname(fileURLToPath(import.meta.url))
const corpusFile = process.argv[2] ?? join(here, 'corpus-real.txt')
const limit = Number(process.argv[3] ?? 12)

const cases = []
{
  let cur = null, body = []
  for (const line of readFileSync(corpusFile, 'utf8').split('\n')) {
    if (line.startsWith('### ')) {
      if (cur) cases.push({ ...cur, sql: body.join('\n').replace(/\n+$/, '') })
      cur = { id: line.slice(4).split(' ')[0] }; body = []
    } else if (cur) body.push(line)
  }
  if (cur) cases.push({ ...cur, sql: body.join('\n').replace(/\n+$/, '') })
}

const ctx = []
for (const c of cases.slice(0, limit)) {
  let found = null
  for (const r of batchRanges(c.sql)) {
    const t = parser.parse(c.sql.slice(r.start, r.end))
    t.iterate({
      enter: (n) => {
        if (!found && n.type.isError) found = { from: n.from + r.start, to: n.to + r.start }
      },
    })
    if (found) break
  }
  if (!found) { console.log(`OK  ${c.id}`); continue }
  const s = Math.max(0, found.from - 60)
  const snippet = c.sql.slice(s, Math.min(c.sql.length, found.to + 40)).replace(/\n/g, '⏎')
  console.log(`⚠ ${c.id}\n    …${snippet}…`)
}
