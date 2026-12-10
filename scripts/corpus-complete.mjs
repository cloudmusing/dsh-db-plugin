// 语料补全模拟器：ERP 真实 SQL 代入补全引擎，按位检查四类异常（方案 §15）。
// 用法：node scripts/corpus-complete.mjs [语料根目录] [抽样文件数/类] [--jobs=N] [--json]
//   --jobs=N  并行 worker 数（默认 CPU-1，上限 8；<=1 或文件太少时串行）
//   --json    输出 JSONL（anomaly/summary 行）——corpus-diff.mjs 消费
// 检查：①崩溃 ②重复候选 ③严格期望位关键字非前缀命中（仅关键字标签——列/对象本就模糊）
//       ④前缀命中词表/作用域列却零候选
// 退出码=异常类数。导入面只依赖期望层公开 API（31f438b 之后提交均可跑——corpus-diff 跨版本前提）。

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import os from 'node:os'

import { parseAt, classifyTree, gateFromTree, scopeFromTree, pickScope, MAX_TREE_DOC } from '../src/client/treescope.js'
import { classify, build } from '../src/client/complete.js'
import { SNIPPETS } from '../src/client/snippets.js'
import { KEYWORDS } from '../src/client/sqlkeywords.js'

// 期望层动态导入（探针跨版本跑——corpus-diff 用旧提交的 src 配当前探针）：
// 旧提交缺新导出时降级，不炸导入；31f438b 之前的提交（无期望层）明确报错退出
const kg = await import('../src/client/keywordgate.js')
if (!kg.EXPECT) { console.error('该提交早于期望层（31f438b 引入），corpus 探针不支持'); process.exit(2) }
const { allowedAt, relaxAtStatementBoundary, expectationAt, statementStartBefore, EXPECT } = kg
const tailWord = kg.tailWord ?? (() => '')

const argv = process.argv.slice(2)
const positional = argv.filter((a) => !a.startsWith('--'))
const flag = (name) => argv.find((a) => a.startsWith(`--${name}=`))
const ROOT = positional[0] ?? '<内部库目录>/dbo'
const SAMPLE = Number(positional[1] ?? 300)
const JOBS = flag('jobs') ? Math.max(1, Number(flag('jobs').split('=')[1])) : Math.min(8, Math.max(1, os.availableParallelism() - 1))
const JSON_OUT = argv.includes('--json')
const WORKER = argv.includes('--worker')
const FILES_FILE = flag('files')?.split('=')[1]
const CATALOG_FILE = flag('catalog')?.split('=')[1]
const MAX_FILE = 512 * 1024
const POS_CAP = 400   // 每文件最多模拟位置数
const ANOMALY_CAP = 20000   // 每类保留上限（必须远大于全集，否则截断子集随遍历序漂移——比对失效）；人类展示另截前 15

// ── 目录桩：Tables/*.sql → 对象 + 列（含 PK）；快照文件供 worker 免重建 ──
function buildCatalogSnapshot(tablesDir) {
  const objects = []
  const cols = {}
  for (const f of listFiles(tablesDir)) {
    const txt = readFileSync(f, 'utf8')
    const m = txt.match(/CREATE\s+TABLE\s+\[?(\w+)\]?\.?\[?(\w+)\]?\s*\(/i)
    if (!m) continue
    const name = m[2]
    const list = []
    // 表体括号配平（列内 NVARCHAR (20)/DECIMAL (18, 2) 会截断 indexOf(')')——语料实证）
    const open = m.index + m[0].length - 1
    let depth = 0
    let end = -1
    for (let i = open; i < txt.length; i++) {
      if (txt[i] === '(') depth++
      else if (txt[i] === ')') { depth--; if (depth === 0) { end = i; break } }
    }
    if (end < 0) continue
    const body = txt.slice(open, end + 1)
    for (const cm of body.matchAll(/\[(\w+)\]\s+(\w+)/g)) {
      if (/^(PRIMARY|FOREIGN|CONSTRAINT|CHECK|UNIQUE|DEFAULT)$/i.test(cm[2])) continue
      list.push({ name: cm[1], type_name: cm[2].toLowerCase(), is_primary_key: false })
    }
    const pm = body.match(/\[(\w+)\][^,\n]*PRIMARY\s+KEY/i)
    const pk = list.find((c) => c.name === pm?.[1])
    if (pk) pk.is_primary_key = true
    objects.push({ schema_name: m[1], name, kind: 'table' })
    cols[name.toLowerCase()] = list
  }
  return { objects, cols }
}

function catalogFromSnapshot(snap) {
  return {
    database: 'YYGY', features: { snippets: true },
    objects: snap.objects,
    peekColumns: (_s, t) => snap.cols[(t ?? '').toLowerCase()] ?? [],
    columnsOf: async (_s, t) => snap.cols[(t ?? '').toLowerCase()] ?? [],
  }
}

function listFiles(dir) {
  const out = []
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) out.push(...listFiles(p))
    else if (p.endsWith('.sql')) out.push(p)
  }
  return out
}

// ── 同步补全链（镜像 makeCompletionSource 主干；peekColumns 命中=全同步）──
const SNIP_TRIGGERS = SNIPPETS.map((s) => s.prefix)
const kwUpper = [...KEYWORDS].map((k) => k.toUpperCase())
function completeAt(text, pos, catalog) {
  const treeInfo = text.length <= MAX_TREE_DOC ? (() => { try { return parseAt(text, pos) } catch { return null } })() : null
  let ctx = null
  if (treeInfo) { try { ctx = classifyTree(treeInfo) } catch { ctx = null } }
  if (ctx) { ctx.replaceStart += treeInfo.start; ctx.replaceEnd += treeInfo.start }
  if (!ctx) ctx = classify(text, pos)
  if (!ctx) return null
  if (ctx.mode === 'general' && treeInfo) {
    let g = null
    try { g = gateFromTree(treeInfo) } catch { g = null }
    ctx.keywordGate = g ?? allowedAt(text, ctx.replaceStart)
    ctx.keywordGate = relaxAtStatementBoundary(text, ctx.replaceStart, ctx.prefix, ctx.keywordGate)
  }
  ctx.expectation = EXPECT.GENERAL
  if (ctx.mode === 'general' && !ctx.execPosition) {
    ctx.expectation = expectationAt({ text, wordStart: ctx.replaceStart, prefix: ctx.prefix, gate: ctx.keywordGate, snippetTriggers: SNIP_TRIGGERS })
  }
  ctx.predTailNot = ctx.expectation === EXPECT.PRED_TAIL && tailWord(text, ctx.replaceStart) === 'NOT'
  const stmtStart = statementStartBefore(text, ctx.replaceStart)
  const before = text.slice(stmtStart, ctx.replaceStart)
  ctx.stmtStart = stmtStart   // 成员位绑定链用（镜像 makeCompletionSource）
  let scopeTables
  if (treeInfo) {
    let mA = null
    try { mA = scopeFromTree(treeInfo) } catch { mA = null }
    const mB = { tables: aliasMap(before), caretInFrame: false, errors: -1, source: 'regex' }
    const w = pickScope(mA, mB)
    scopeTables = w ? w.tables : []
  } else scopeTables = aliasMap(before)
  const built = build(ctx, catalog, scopeTables, [])
  return { ctx, scopeTables, labels: built.options.filter((o) => !o.hidden).map((o) => o.title) }
}

// aliasMap（complete.js 私有，镜像——语料层只读标题不校验来源）
function aliasMap(textBefore) {
  const src = textBefore.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'((?:[^']|'')*)'/g, ' ')
  const map = []
  const re = /(FROM|JOIN)\s+((?:\[[^\]]+\]|[\w#@$]+)(?:\.(?:\[[^\]]+\]|[\w#@$]+))?)(\s+(?:WITH\s*\([^)]*\)|AS\s+)?(?:\[[^\]]+\]|[\w#@$]+))?/gi
  let m
  while ((m = re.exec(src))) {
    const dotted = m[2].replace(/[[\]]/g, '')
    const tail = (m[3] ?? '').trim().replace(/^AS\s+/i, '').replace(/WITH\s*\([^)]*\)/gi, '').replace(/[[\]]/g, '').trim()
    const segs = dotted.split('.')
    let schema = null
    let table = null
    if (segs.length === 2) { schema = segs[0]; table = segs[1] } else table = segs[0]
    if (table && !KEYWORDS.has(table.toUpperCase()) && !map.some((e) => e.table.toLowerCase() === table.toLowerCase())) map.push({ schema, table, alias: tail && !KEYWORDS.has(tail.toUpperCase()) ? tail : null })
  }
  return map
}

// 串/注释内跳过（complete.js 私有，镜像）
function insideStringOrComment(text, caret) {
  let i = 0, inLine = false, inBlock = 0, inStr = false, inBracket = false
  const n = Math.min(caret, text.length)
  while (i < n) {
    const c = text[i]
    if (inLine) { if (c === '\n') inLine = false; i++; continue }
    if (inBlock > 0) { if (c === '/' && text[i + 1] === '*') { inBlock++; i += 2; continue } if (c === '*' && text[i + 1] === '/') { inBlock--; i += 2; continue } i++; continue }
    if (inStr) { if (c === "'") { if (text[i + 1] === "'") i += 2; else { inStr = false; i++ } continue } i++; continue }
    if (inBracket) { if (c === ']') { if (text[i + 1] === ']') i += 2; else { inBracket = false; i++ } continue } i++; continue }
    if (c === '-' && text[i + 1] === '-') { inLine = true; i += 2; continue }
    if (c === '/' && text[i + 1] === '*') { inBlock = 1; i += 2; continue }
    if (c === "'") { inStr = true; i++; continue }
    if (c === '[') { inBracket = true; i++; continue }
    i++
  }
  return inLine || inBlock > 0 || inStr
}

// ── 位扫描 + 检查（worker 进程内运行）──
const STRICT_KW_EXPS = new Set([EXPECT.STATEMENT_START, EXPECT.PRED_OPERAND, EXPECT.SUBQUERY_START, EXPECT.GROUP_OPERAND, EXPECT.PRED_TAIL, EXPECT.PRED_TAIL_ON, EXPECT.PRED_CONNECTIVE, EXPECT.PRED_CONNECTIVE_ON])

/** 单位置检查（词尾位与截断前缀探针共用）：崩溃/重复/严格位出词/疑似漏出 */
function probePos(text, pos, prefix, file, record, catalog) {
  let r
  try { r = completeAt(text, pos, catalog) } catch (e) { record('crash', file, pos, text, String(e?.message ?? e)); return }
  if (!r) return
  const { ctx, scopeTables, labels } = r
  const dups = labels.filter((x, i) => labels.indexOf(x) !== i)
  if (dups.length) record('dup', file, pos, text, [...new Set(dups)].join(','))
  if (STRICT_KW_EXPS.has(ctx.expectation)) {
    const p = (prefix.startsWith('[') ? prefix.slice(1) : prefix).toUpperCase()
    // 仅关键字标签受严格前缀约束（列/对象本就模糊匹配，设计口径）
    const bad = labels.find((l) => KEYWORDS.has(l.toUpperCase()) && !l.toUpperCase().startsWith(p))
    if (bad) record('strictBad', file, pos, text, `exp=${ctx.expectation} prefix=${JSON.stringify(prefix)} → ${JSON.stringify(labels.slice(0, 6))}`)
  }
  // 疑似漏出：前缀命中关键字/作用域列/目录对象，却零候选
  if (!labels.length && prefix.length >= 2 && !ctx.execPosition) {
    const p = (prefix.startsWith('[') ? prefix.slice(1) : prefix).toUpperCase()
    const kwHit = kwUpper.some((k) => k.startsWith(p))
    // colHit 口径（三轮校准）：成员位只出 qualifier 命中表的列——查全作用域会虚报；
    // 其余位（谓词/列表）可出任意作用域列，保持全查
    let pool = scopeTables ?? []
    if (ctx.mode === 'member' && ctx.qualifier) {
      const ql = ctx.qualifier.toLowerCase()
      pool = pool.filter((t) => (t.alias ?? '').toLowerCase() === ql)
    }
    const scopeCols = new Set()
    for (const t of pool) for (const c of catalog.peekColumns(t.schema, t.table) ?? []) scopeCols.add(c.name.toUpperCase())
    const colHit = [...scopeCols].some((c) => c.startsWith(p))
    // 表源/GROUP BY 位的关键字命中多为非法 SQL 的正确零候选（FROM 后敲 fr/asc）——仅列命中算漏出
    const kwMatters = ctx.expectation !== 'fromSource' && ctx.expectation !== 'groupOrder'
    // 表源位候选是表名而非列——列命中是伪信号（全量跑 230 条实证），改查作用域表/别名
    let tblHit = false
    if (ctx.expectation === 'fromSource') {
      tblHit = (scopeTables ?? []).some((t) => (t.table ?? '').toUpperCase().startsWith(p) || (t.alias ?? '').toUpperCase().startsWith(p))
    }
    if ((kwHit && kwMatters) || colHit || tblHit) record('suspiciousEmpty', file, pos, text, `prefix=${JSON.stringify(prefix)} exp=${ctx.expectation} kw=${kwHit} col=${colHit} tbl=${tblHit}`)
  }
}

function runFiles(files, catalog, cap = ANOMALY_CAP) {
  const seen = new Set()
  const out = []
  const record = (cat, file, pos, text, detail) => {
    const key = cat + '|' + detail
    if (seen.has(key)) return
    seen.add(key)
    // cap<=0 不截断（worker 模式——截断移到汇总侧，保证分片数不影响结果集）
    if (cap <= 0 || out.filter((a) => a.cat === cat).length < cap) out.push({ type: 'anomaly', cat, file: basename(file), pos, text: text.slice(Math.max(0, pos - 60), pos) + '▮' + text.slice(pos, pos + 5), detail })
  }
  let positions = 0
  const t0 = Date.now()
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    if (!text || text.length > MAX_FILE) continue
    let count = 0
    const re = /[A-Za-z0-9_$#[\]@]+/g
    let m
    while ((m = re.exec(text)) && count < POS_CAP) {
      const pos = m.index + m[0].length   // 词尾位：真实打字瞬间（光标在已敲词之后）
      if (insideStringOrComment(text, m.index)) continue
      count++
      positions++
      const prefix = text.slice(m.index, pos)
      // 截断前缀探针：词长≥3 时额外模拟“敲了前 2 个字符”的编辑中间态（成品代码没有
      // 半截关键字——`WITH x AS (sel` 首词形态靠它进入视野，语料实证补盲区）
      if (m[0].length >= 3) {
        positions++
        probePos(text, m.index + 2, text.slice(m.index, m.index + 2), file, record, catalog)
      }
      probePos(text, pos, prefix, file, record, catalog)
    }
  }
  const counts = {}
  for (const a of out) counts[a.cat] = (counts[a.cat] ?? 0) + 1
  return { anomalies: out, summary: { files: files.length, positions, secs: (Date.now() - t0) / 1000, counts } }
}

// ── worker 模式：跑分片文件，stdout 出 JSONL ──
function runWorker() {
  const files = JSON.parse(readFileSync(FILES_FILE, 'utf8'))
  const catalog = CATALOG_FILE
    ? catalogFromSnapshot(JSON.parse(readFileSync(CATALOG_FILE, 'utf8')))
    : catalogFromSnapshot(buildCatalogSnapshot(join(ROOT, 'Tables')))
  const { anomalies, summary } = runFiles(files, catalog, 0)
  for (const a of anomalies) console.log(JSON.stringify(a))
  console.log(JSON.stringify({ type: 'summary', ...summary }))
}

// ── 编排：枚举 → 抽样 → 分片并行 / 串行 → 汇总 ──
function main() {
  const kinds = ['StoredProcedures', 'Views', 'Functions']
  const sampled = []
  for (const kind of kinds) {
    const all = listFiles(join(ROOT, kind))
    const use = SAMPLE > 0 ? all.filter((_, i) => i % Math.max(1, Math.floor(all.length / SAMPLE)) === 0).slice(0, SAMPLE) : all
    sampled.push(...use)
    if (!JSON_OUT) console.error(`${kind}: 抽样 ${use.length}/${all.length}`)
  }
  const total = sampled.length
  const parallel = JOBS > 1 && total > JOBS * 4
  let anomalies = []
  let summary = { files: 0, positions: 0, secs: 0, counts: {} }

  if (!parallel) {
    const catalog = catalogFromSnapshot(buildCatalogSnapshot(join(ROOT, 'Tables')))
    const r = runFiles(sampled, catalog)
    anomalies = r.anomalies
    summary = r.summary
  } else {
    const tmp = mkdtempSync(join(tmpdir(), 'corpus-'))
    try {
      writeFileSync(join(tmp, 'catalog.json'), JSON.stringify(buildCatalogSnapshot(join(ROOT, 'Tables'))))
      const shards = Array.from({ length: JOBS }, () => [])
      sampled.forEach((f, i) => shards[i % JOBS].push(f))
      const script = join(import.meta.dirname, 'corpus-complete.mjs')
      const procs = shards.map((shard, i) => {
        const filesF = join(tmp, `files-${i}.json`)
        writeFileSync(filesF, JSON.stringify(shard))
        const args = [script, ROOT, String(SAMPLE), '--worker', '--json', `--files=${filesF}`, `--catalog=${join(tmp, 'catalog.json')}`]
        return spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      })
      for (const p of procs) {
        if (p.status !== 0) { console.error(`worker 失败（exit=${p.status}）：${(p.stderr ?? '').slice(-500)}`); continue }
        for (const line of (p.stdout ?? '').split('\n')) {
          if (!line.trim()) continue
          const o = JSON.parse(line)
          if (o.type === 'summary') {
            summary.files += o.files; summary.positions += o.positions; summary.secs = Math.max(summary.secs, o.secs)
            for (const [k, v] of Object.entries(o.counts)) summary.counts[k] = (summary.counts[k] ?? 0) + v
          } else anomalies.push(o)
        }
      }
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }

  // 汇总去重（worker 间 detail 可能重复）+ 每类截断到 ANOMALY_CAP
  const seen = new Set()
  const merged = []
  const perCat = {}
  for (const a of anomalies) {
    const key = a.cat + '|' + a.detail
    if (seen.has(key)) continue
    seen.add(key)
    if ((perCat[a.cat] ?? 0) >= ANOMALY_CAP) continue
    perCat[a.cat] = (perCat[a.cat] ?? 0) + 1
    merged.push(a)
  }
  if (JSON_OUT) {
    for (const a of merged) console.log(JSON.stringify(a))
    console.log(JSON.stringify({ type: 'summary', ...summary }))
    process.exit(merged.length ? 1 : 0)
  }
  console.error(`文件 ${summary.files} 个，模拟位置 ${summary.positions} 个，耗时 ${summary.secs.toFixed(1)}s（jobs=${parallel ? JOBS : 1}）`)
  const cats = new Set([...merged.map((a) => a.cat), ...Object.keys(summary.counts)])
  for (const k of cats) console.log(`■ ${k}: ${merged.filter((a) => a.cat === k).length} 例（原始 ${summary.counts[k] ?? 0}）`)
  for (const a of merged.slice(0, 60)) console.log(`  [${a.cat}] ${a.file}@${a.pos} …${a.text.replace(/\r?\n/g, '⏎')} ⇐ ${a.detail}`)
  const hidden = merged.length - Math.min(merged.length, 60)
  if (hidden > 0) console.log(`  … 其余 ${hidden} 例（--json 输出全集）`)
  process.exit(merged.length ? 1 : 0)
}

if (WORKER) runWorker()
else {
  if (!existsSync(join(ROOT, 'Tables'))) { console.error(`语料根不存在：${ROOT}`); process.exit(2) }
  main()
}
