// 真实项目语料摄取：ERPDemo（ERP，SSDT 项目）→ corpus-real.txt。
// 分层抽样（按体积百分位均匀取，兼顾小/中/大）：procs 120 / functions 60 / views 60 / tables 40 /
// 其余小类全量；>512KB 跳过（差分双端按 MAX_TREE_DOC 对齐）；UTF-8 + CRLF 归一。
// 用法：node scripts/difftest/ingest-real.mjs [源目录=..\ERPDemo\dbo] [输出=corpus-real.txt]

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = process.argv[2] ?? '<内部库目录>/dbo'
const outFile = process.argv[3] ?? join(here, 'corpus-real.txt')
const MAX = 512 * 1024

// GBK 容错解码：ERP 项目大量文件是 GBK（UTF-8 严格解码失败即回退），mojibake 注释会炸两端解析
function decodeMaybeGbk(path) {
  const buf = readFileSync(path)
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return buf.toString('utf8')
  } catch {
    return new TextDecoder('gbk').decode(buf)
  }
}

// 自动发现子目录（含 .sql 文件者即算），按文件数占比配额，总量受 TOTAL_CAP 限制
const TOTAL_CAP = Number(process.env.TOTAL_CAP ?? 180)
function walkSql(dir, acc = []) {
  let entries
  try { entries = readdirSync(dir) } catch { return acc }
  for (const e of entries) {
    const p = join(dir, e)
    try {
      if (statSync(p).isDirectory()) walkSql(p, acc)
      else if (e.toLowerCase().endsWith('.sql')) acc.push(p)
    } catch { }
  }
  return acc
}
const dirs = readdirSync(srcDir).filter((f) => {
  try { return statSync(join(srcDir, f)).isDirectory() && walkSql(join(srcDir, f)).length > 0 } catch { return false }
})
const totalFiles = dirs.reduce((a, d) => a + walkSql(join(srcDir, d)).length, 0)
const PLAN = {}
for (const d of dirs) {
  const count = walkSql(join(srcDir, d)).length
  PLAN[d] = Math.max(1, Math.round(TOTAL_CAP * count / totalFiles))   // 纯比例，允许略超 TOTAL_CAP
}
function pick(folder, n) {
  const files = walkSql(join(srcDir, folder))
    .map((p) => ({ f: p, size: statSync(p).size }))
    .sort((a, b) => a.size - b.size)
  const usable = files.filter((x) => x.size <= MAX)
  const out = []
  if (usable.length <= n) return usable
  if (n === 1) return [usable[Math.floor(usable.length / 2)]]
  for (let i = 0; i < n; i++) {
    out.push(usable[Math.floor((i * (usable.length - 1)) / (n - 1))])
  }
  return out
}

const parts = []
const stats = { sampled: 0, skippedBig: 0, folders: {} }
for (const [folder, n] of Object.entries(PLAN)) {
  const all = walkSql(join(srcDir, folder)).length
  const big = walkSql(join(srcDir, folder)).filter((p) => statSync(p).size > MAX).length
  const chosen = pick(folder, n)
  stats.folders[folder] = { total: all, chosen: chosen.length, over512KB: big }
  stats.skippedBig += big
  for (const { f } of chosen) {
    let text = decodeMaybeGbk(f).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
    text = text.replace(/^### /gm, '--### ')   // 语料头标记防串
    const id = ('real-' + folder + '-' + f.split(/[\\/]/).pop()).replace(/\.sql$/i, '').replace(/[^A-Za-z0-9_.\u4e00-\u9fff-]/g, '_')
    parts.push(`### id=${id} valid=1\n${text.trim()}\n`)
    stats.sampled++
  }
}
writeFileSync(outFile, parts.join('\n'), 'utf8')
console.log(`摄取完成 → ${outFile}`)
console.log(`抽样 ${stats.sampled} 个文件（>512KB 跳过 ${stats.skippedBig} 个）`)
for (const [k, v] of Object.entries(stats.folders)) {
  console.log(`  ${k.padEnd(18)} 总数 ${String(v.total).padStart(6)}  抽取 ${v.chosen}  超限 ${v.over512KB}`)
}
