// 语料差分：两个提交各提取一份 src，用**当前**语料探针（corpus-complete.mjs）各跑一轮，
// 对比异常集合——新增/消除的异常即行为变化（方案 §15「两版本对比」的日常工具化）。
// 用法：node scripts/corpus-diff.mjs <commitA> <commitB> [语料根] [抽样数/类] [--jobs=N]
// 前提：两个提交都含期望层公开 API（31f438b 之后）。退出码=异常集差异类数。
// 安全注：worktree 方式会踩 junction 递归删除风险，这里用 git archive 提取只读快照，无此问题。

import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync, symlinkSync, unlinkSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'

const argv = process.argv.slice(2)
const positional = argv.filter((a) => !a.startsWith('--'))
const flag = (name) => argv.find((a) => a.startsWith(`--${name}=`))
const [commitA, commitB] = positional
if (!commitA || !commitB) {
  console.error('用法：node scripts/corpus-diff.mjs <commitA> <commitB> [语料根] [抽样数/类] [--jobs=N]')
  process.exit(2)
}
const ROOT = positional[2] ?? '<内部库目录>/dbo'
const SAMPLE = positional[3] ?? '40'
const JOBS = flag('jobs') ?? '--jobs=6'
const REPO = join(import.meta.dirname, '..')

for (const c of [commitA, commitB]) {
  try { execFileSync('git', ['-C', REPO, 'cat-file', '-e', `${c}^{commit}`]) } catch { console.error(`提交不存在：${c}`); process.exit(2) }
}

const work = join(tmpdir(), `corpus-diff-${Date.now()}`)
mkdirSync(work, { recursive: true })
const results = {}
try {
  for (const c of [commitA, commitB]) {
    const dir = join(work, c.replace(/[^\w.-]/g, '_'))
    mkdirSync(dir, { recursive: true })
    // 提取该提交的 src（tar 落盘再解，兼容 Windows）
    const tar = join(work, 'src.tar')
    writeFileSync(tar, execFileSync('git', ['-C', REPO, 'archive', '--format=tar', c, 'src'], { maxBuffer: 256 * 1024 * 1024 }))
    // tar 用 cwd+相对路径——Windows tar 把绝对路径的 C: 当远程主机
    execFileSync('tar', ['-xf', 'src.tar', '-C', basename(dir)], { cwd: work })
    unlinkSync(tar)
    // 当前探针 + 依赖 junction（解出的旧 src 只换引擎，探针两版一致；
    // 必须放 scripts/ 下——探针以 ../src 相对导入被测引擎）
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    copyFileSync(join(REPO, 'scripts', 'corpus-complete.mjs'), join(dir, 'scripts', 'corpus-complete.mjs'))
    const nm = join(dir, 'node_modules')
    try { symlinkSync(join(REPO, 'node_modules'), nm, 'junction') } catch { /* 已存在 */ }
    console.error(`── ${c}: 跑语料探针（sample=${SAMPLE}, ${JOBS}）…`)
    // 探针发现异常时以退出码 1 结束——这是常态，从 error.stdout 取 JSONL
    let r
    try {
      r = execFileSync(process.execPath, [join(dir, 'scripts', 'corpus-complete.mjs'), ROOT, SAMPLE, '--json', JOBS],
        { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    } catch (e) {
      if (e.status !== 1 || !e.stdout) throw e
      r = e.stdout
    }
    const anomalies = []
    let summary = null
    for (const line of r.split('\n')) {
      if (!line.trim()) continue
      const o = JSON.parse(line)
      if (o.type === 'summary') summary = o
      else anomalies.push(o)
    }
    results[c] = { anomalies, summary }
    console.error(`   文件 ${summary.files}，位置 ${summary.positions}，耗时 ${summary.secs.toFixed(1)}s，异常 ${anomalies.length}`)
  }

  // 异常集合 diff（键=类别|detail；样例字段取两侧原文）
  const key = (a) => a.cat + '|' + a.detail
  const mapA = new Map(results[commitA].anomalies.map((a) => [key(a), a]))
  const mapB = new Map(results[commitB].anomalies.map((a) => [key(a), a]))
  const resolved = [...mapA.keys()].filter((k) => !mapB.has(k))
  const added = [...mapB.keys()].filter((k) => !mapA.has(k))
  const cats = new Set([...resolved, ...added].map((k) => k.split('|')[0]))

  console.log(`\n■ ${commitA} → ${commitB}`)
  const sA = results[commitA].summary
  const sB = results[commitB].summary
  for (const cat of ['crash', 'dup', 'strictBad', 'suspiciousEmpty']) {
    const na = mapA.size ? [...mapA.keys()].filter((k) => k.startsWith(cat + '|')).length : 0
    const nb = [...mapB.keys()].filter((k) => k.startsWith(cat + '|')).length
    if (na || nb) console.log(`  ${cat}: ${na} → ${nb}`)
  }
  const show = (list, label, map) => {
    if (!list.length) return
    console.log(`\n■ ${label} ${list.length} 例`)
    for (const k of list.slice(0, 15)) {
      const a = map.get(k)
      console.log(`  [${a.cat}] ${a.file}@${a.pos} …${a.text.replace(/\r?\n/g, '⏎')} ⇐ ${a.detail}`)
    }
    if (list.length > 15) console.log(`  … 其余 ${list.length - 15} 例`)
  }
  show(resolved, '消除（A 有 B 无——修复或行为变化）', mapA)
  show(added, '新增（B 有 A 无——回归或新覆盖）', mapB)
  if (!resolved.length && !added.length) console.log('\n异常集合逐项一致。')
  process.exit(resolved.length + added.length ? 1 : 0)
} finally {
  // junction 先摘（rmdir 只删链接本体），再清目录——不递归进真 node_modules
  for (const c of [commitA, commitB]) {
    const dir = join(work, c.replace(/[^\w.-]/g, '_'))
    const nm = join(dir, 'node_modules')
    try { if (existsSync(nm)) execFileSync('cmd', ['/c', 'rmdir', nm]) } catch { /* 非 junction 兜底 */ }
  }
  rmSync(work, { recursive: true, force: true })
}
