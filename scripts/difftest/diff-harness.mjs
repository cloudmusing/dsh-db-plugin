// 差分比对器：我方 Lezer 文法 vs 真 SqlParser（truth.json）。
// 等价口径（文档级聚合；批粒度是双方已知有意差异——SqlParser 仅 GO 分批，我方 GO/;/空行）：
//   1. 有效 SQL：我方全篇 ⚠ 数 = 0（语法识别率）
//   2. 无效 SQL：我方 ⚠ 数 > 0（漏报检测）
//   3. 表引用集合（db|schema|name|alias，大小写不敏感）与 CTE 名集合相等
//      （真值口径=LegacySQL 容错通道：仅表引用+CTE 名；派生表/VALUES 是我方超集，不计入比对）
// 用法：node scripts/difftest/diff-harness.mjs [--verbose]

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parser } from '../../src/client/grammar/tsql-parser.js'
import * as T from '../../src/client/grammar/tsql-parser.terms.js'
import { batchRanges } from '../../src/client/treescope.js'

const here = dirname(fileURLToPath(import.meta.url))
const verbose = process.argv.includes('--verbose')

// ── 语料解析（与 C# 端同格式） ──
function parseCorpus(path) {
  const cases = []
  let cur = null
  let body = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.startsWith('### ')) {
      if (cur) cases.push({ ...cur, sql: body.join('\n').replace(/\n+$/, '') })
      cur = null
      body = []
      const toks = line.slice(4).split(' ')
      for (const t of toks) {
        if (t.startsWith('id=')) cur = { id: t.slice(3), valid: !line.includes('valid=0') }
      }
    } else if (cur) body.push(line)
  }
  if (cur) cases.push({ ...cur, sql: body.join('\n').replace(/\n+$/, '') })
  return cases
}

// ── 我方清单提取 ──
function idText(raw) {
  let s = raw
  if (s.startsWith('[')) s = s.slice(1)
  if (s.endsWith(']')) s = s.slice(0, -1)
  return s.replace(/]]/g, ']')
}

function ourInventory(sql) {
  const tables = new Set()
  const ctes = new Set()
  let errors = 0
  const batches = batchRanges(sql)
  for (const r of batches) {
    const batchText = sql.slice(r.start, r.end)
    const tree = parser.parse(batchText)
    const walk = (n) => {
      for (let c = n.firstChild; c; c = c.nextSibling) {
        // 真值口径：SqlTableRefExpression 覆盖 FROM/JOIN 表源 + DML 目标（INSERT INTO/UPDATE/DELETE/SELECT INTO）；
        // TVF（APPLY/FROM 位函数）与 @表变量真值通道不采（我方超集），不入集合比对
        if (c.type.id === T.NamedTable || c.type.id === T.InsertStmt || c.type.id === T.UpdateStmt
          || c.type.id === T.DeleteStmt || c.type.id === T.MergeStmt) {
          // DottedName → db|schema|name；alias 取 TableAlias（缺省=name）
          let dn = null
          let open = null
          let alias = null
          const tgt = (() => { for (let k = c.firstChild; k; k = k.nextSibling) if (k.type.id === T.TargetName) return k; return c })()
          for (let k = tgt.firstChild; k; k = k.nextSibling) {
            if ((k.type.id === T.DottedName || k.type.id === T.OpenDotted) && !dn) dn = k
            if (k.type.id === T.OpenDotted && !open) open = k   // db..t 空段名（真值口径=记 schema 槽）
            if (k.type.id === T.TableAlias) {
              for (let a = k.firstChild; a; a = a.nextSibling) if (a.type.id === T.AliasName) alias = idText(batchText.slice(a.from, a.to))
            }
          }
          if (!dn && open) dn = open
          if (dn) {
            const parts = []
            for (let p = dn.firstChild; p; p = p.nextSibling) if (p.type.id === T.NamePart) parts.push(idText(batchText.slice(p.from, p.to)))
            if (parts.length) {
              const name = parts[parts.length - 1]
              if (!name.startsWith('@')) {   // 真值不采 @表变量（任何语句位）
                const schema = parts.length >= 2 ? parts[parts.length - 2].toLowerCase() : ''
                const db = parts.length >= 3 ? parts[parts.length - 3].toLowerCase() : ''
                if (name.startsWith('#')) {
                  // #临时表批内按名唯一，alias 槽无意义（真值 alias 填充不一致：t1/t2/t3 vs null）→ 名键
                  tables.add(`${db}|${schema}|${name.toLowerCase()}|`)
                } else {
                  // DML 目标无别名 → name 兜底
                  tables.add(`${db}|${schema}|${name.toLowerCase()}|${((c.type.id === T.NamedTable ? alias : null) ?? name).toLowerCase()}`)
                }
              }
            }
          }
        }
        if (c.type.id === T.OutputInto) {
          // OUTPUT ... INTO 目标（真值 SqlParser 口径：该目标产出表引用，alias=null）。
          // INTO 词元在 sink 态被静默吞掉（无节点）；INTO 目标列与 inserted.* 同为 sink
          // 直属子节点（parenGroup 匿名内联拍平）。形状无关定位：目标名后紧跟 "(" 列清单，
          // 取最后那个"标识符 + 紧邻 ("的子节点；无括号形态退回旧口径（最后一个带标识符的 SinkAtom）。
          const kids = []
          for (let k = c.firstChild; k; k = k.nextSibling) kids.push(k)
          const idOf = (k) => {
            for (let a = k.firstChild; a; a = a.nextSibling) {
              if (a.type.id === T.Atom) for (let b = a.firstChild; b; b = b.nextSibling) if (b.type.id === T.Identifier || b.type.id === T.BracketName) return b
              if (a.type.id === T.Identifier || a.type.id === T.BracketName) return a
            }
            return null
          }
          let name = null
          for (let i = kids.length - 1; i >= 0; i--) {
            if (kids[i].type.id !== T.SinkAtom) continue
            const id = idOf(kids[i])
            if (!id) continue
            if (batchText.slice(id.to, id.to + 2).trimStart().startsWith('(')) { name = idText(batchText.slice(id.from, id.to)); break }
          }
          if (name === null) {
            for (let i = kids.length - 1; i >= 0; i--) {
              if (kids[i].type.id !== T.SinkAtom) continue
              const id = idOf(kids[i])
              if (id) { name = idText(batchText.slice(id.from, id.to)); break }
            }
          }
          if (name && !name.startsWith('@')) {
            if (name.startsWith('#')) tables.add(`||${name.toLowerCase()}|`)
            else tables.add(`${name.toLowerCase()}|${name.toLowerCase()}`)
          }
        }
        if (c.type.id === T.CteDef) {
          for (let k = c.firstChild; k; k = k.nextSibling) {
            if (k.type.id === T.Identifier) ctes.add(idText(batchText.slice(k.from, k.to)).toLowerCase())
          }
        }
        if (c.type.isError) errors++
        walk(c)
      }
    }
    walk(tree.topNode ?? tree)
  }
  return { tables, ctes, errors, batchCount: batches.length }
}

// ── 真值清单提取（truth.json → 同口径集合） ──
function truthInventory(truth) {
  const tables = new Set()
  const ctes = new Set()
  for (const b of truth.batches ?? []) {
    for (const t of b.tables ?? []) {
      const nm = t.name.toLowerCase()
      if (nm.startsWith('#')) {
        // #临时表名键（真值 alias 填充不一致：t1/t2/t3 vs null）
        tables.add(`${(t.db ?? '').toLowerCase()}|${(t.schema ?? '').toLowerCase()}|${nm}|`)
      } else {
        tables.add(`${(t.db ?? '').toLowerCase()}|${(t.schema ?? '').toLowerCase()}|${nm}|${(t.alias ?? t.name).toLowerCase()}`)
      }
    }
    for (const c of b.ctes ?? []) ctes.add(c.toLowerCase())
  }
  return { tables, ctes, errors: truth.errors ?? 0 }
}

// ── 比对 ──
const corpusFile = process.argv.find((a) => a.endsWith('.txt')) ?? join(here, 'corpus.txt')
const truthFile = process.argv.find((a) => a.endsWith('.json')) ?? join(here, 'truth.json')
const corpus = parseCorpus(corpusFile)
const truths = new Map(JSON.parse(readFileSync(truthFile, 'utf8')).map((t) => [t.id, t]))

const groups = new Map()
let totalPass = 0
const failures = []
const truthErrFiles = []

for (const c of corpus) {
  const truth = truths.get(c.id)
  if (!truth) continue
  const group = c.id.split('-')[0]
  if (!groups.has(group)) groups.set(group, { pass: 0, total: 0 })
  groups.get(group).total++

  const reasons = []
  const ours = ourInventory(c.sql)
  const ref = truthInventory(truth)

  if (truth.crash) reasons.push(`真值工具崩溃：${truth.crash}`)
  // 有效性口径：语料声明有效 && 真值零错。真值报错的真实文件 → 单列观察（不计通过率）：
  // 双方容错哲学不同（骨架 vs 完整文法），漏报未必是我方缺陷，但值得列出
  const validCase = truth.valid && (truth.errors ?? 0) === 0
  if (truth.valid && !validCase) {
    truthErrFiles.push({ id: c.id, truthErrors: truth.errors, ourErrors: ours.errors })
    groups.get(group).total--
    continue
  }
  // 1. 语法识别（有效 SQL 必须 0 错；无效必须检出）
  if (validCase && ours.errors > 0) reasons.push(`有效 SQL 但我方 ${ours.errors} 个 ⚠`)
  if (!validCase && ours.errors === 0) reasons.push('无效 SQL 未检出（漏报）')
  // 2/3. 表/CTE 集合：仅有效 SQL 比对（无效 SQL 的错误恢复形状双方合法不同，只比检出）
  if (validCase) {
    const missing = [...ref.tables].filter((x) => !ours.tables.has(x))
    const extra = [...ours.tables].filter((x) => !ref.tables.has(x))
    if (missing.length) reasons.push(`缺表 [${missing.join(' ')}]`)
    if (extra.length) reasons.push(`多表 [${extra.join(' ')}]`)
    const cteMissing = [...ref.ctes].filter((x) => !ours.ctes.has(x))
    const cteExtra = [...ours.ctes].filter((x) => !ref.ctes.has(x))
    if (cteMissing.length) reasons.push(`缺 CTE [${cteMissing.join(' ')}]`)
    if (cteExtra.length) reasons.push(`多 CTE [${cteExtra.join(' ')}]`)
  }

  if (reasons.length === 0) {
    groups.get(group).pass++
    totalPass++
  } else {
    failures.push({ id: c.id, sql: c.sql, reasons })
  }
}

// ── 报告 ──
console.log('═'.repeat(64))
console.log(`差分报告：我方 Lezer 文法 vs 真 SqlParser（语料 ${corpusFile.split(/[\/]/).pop()}）`)
console.log('═'.repeat(64))
console.log(`${'组'.padEnd(14)}通过/总数`)
for (const [g, s] of [...groups.entries()].sort()) {
  const bar = '█'.repeat(Math.round((s.pass / s.total) * 20)).padEnd(20, '░')
  console.log(`${g.padEnd(14)}${bar} ${s.pass}/${s.total}`)
}
const total = [...groups.values()].reduce((a, b) => a + b.total, 0)
const validTotal = corpus.filter((c) => c.valid && truths.get(c.id)).length
const validFail = failures.filter((f) => truths.get(f.id)?.valid).length
console.log('─'.repeat(64))
console.log(`总体：${totalPass}/${total}（${((totalPass / total) * 100).toFixed(1)}%）`)
console.log(`有效 SQL 语法识别：${validTotal - validFail}/${validTotal}`)
if (truthErrFiles.length) {
  console.log(`真值报错文件 ${truthErrFiles.length} 个（不计通过率，观察项）：`)
  for (const t of truthErrFiles.slice(0, 15)) console.log(`  ? ${t.id}  真值 ${t.truthErrors} 错 / 我方 ${t.ourErrors} ⚠`)
  if (truthErrFiles.length > 15) console.log(`  … 其余 ${truthErrFiles.length - 15} 个`)
}
console.log(`失败 ${failures.length} 例：`)
for (const f of failures) {
  console.log(`  ✗ ${f.id}`)
  for (const r of f.reasons) console.log(`      ${r}`)
  if (verbose) console.log(`      SQL: ${JSON.stringify(f.sql.slice(0, 120))}`)
}
process.exit(failures.length ? 1 : 0)
