// 语言服务层（P3）：MySQL/PostgreSQL 的 CodeMirror 装配（主 bundle 侧）——chunk 只出纯数据
// （validate/formatSql/snippetsFor），本层负责 linter 与格式化的装配：
//  - linter：诊断 1 基行列 → CodeMirror 偏移；
//  - 格式化：chunk.formatSql（异步）。
// chunk 加载失败全部静默降级（返回空诊断），编辑器照常可用（P3 出口判据）。
// mssql 不走本层——原引擎（complete/lint/format LegacySQL 口径）原样保留。

import { loadEngineService } from '../chunkloader.js'
import { familyOfEngine } from '../engines.js'

/** FROM/JOIN 表源提取（P3 轻量正则：别名→表，供列位候选解析；表名取限定名末段）。
 *  另回传表名 token 的全文偏移与限定名首段（表/列校验用）。
 *  三方言引用符：mysql=反引号、postgres/mssql=双引号、mssql=方括号。 */
function tablesInUse(text) {
  const out = []
  const re = /(?:FROM|JOIN)\s+((?:`[^`]+`|"[^"]+"|\[[^\]]+\]|[\w$]+)(?:\.(?:`[^`]+`|"[^"]+"|\[[^\]]+\]|[\w$]+))*)\s*(?:AS\s+)?([`\w$]*)/gi
  let m
  while ((m = re.exec(text))) {
    const g1 = m[1]
    const segRaw = g1.split('.').pop()
    const table = segRaw.replace(/^[`"\[]|[`"\]]$/g, '')
    const g1Start = m.index + m[0].indexOf(g1)
    const from = g1Start + g1.lastIndexOf(segRaw)
    out.push({
      table,
      alias: (m[2] ?? '').replace(/^[`"]|[`"]$/g, ''),
      segRaw,
      from,
      to: from + segRaw.length,
      firstSeg: g1.includes('.') ? g1.split('.')[0].replace(/^[`"\[]|[`"\]]$/g, '') : null,
    })
  }
  return out
}

/** 扫描文档内的 CREATE TABLE 声明（含 TEMPORARY/TEMP/UNLOGGED）——声明过的表名豁免校验
 *  （临时表不在目录；刚 CREATE 的表目录可能还没刷新）。 */
function createdTables(text) {
  const out = new Set()
  const re = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:GLOBAL\s+|LOCAL\s+)?(?:TEMPORARY\s+|TEMP\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:`([^`]+)`|"([^"]+)"|\[([^\]]+)\]|([\w$]+))/gi
  let m
  while ((m = re.exec(String(text ?? '')))) {
    const name = m[1] ?? m[2] ?? m[3] ?? m[4]
    if (name) out.add(name.toLowerCase())
  }
  return out
}

// ── 表存在性校验（warning 级；目录就绪时）——语法红线只查语法不绑定对象名，本校验补语义层。
// 防误报铁律：宁可漏报，绝不误报。豁免：CTE / CREATE TABLE 声明 / #临时表 / @表变量 /
// 系统 schema / mysql 跨库 / 非 TableWords / 目录未就绪整层跳过。

const SYSTEM_SCHEMAS = {
  mssql: new Set(['tempdb', 'master', 'model', 'msdb']),
  mysql: new Set(['information_schema', 'mysql', 'performance_schema', 'sys']),
  postgres: new Set(['pg_catalog', 'information_schema', 'pg_temp']),
  sqlite: new Set(['temp', 'sqlite_master', 'sqlite_schema']),
  clickhouse: new Set(['system', 'information_schema']),
  trino: new Set(['system', 'information_schema']),
  oracle: new Set(['sys', 'system']),
}
// 语义校验只在目录快照覆盖全部架构的族群启用；SQLite/CH/Trino/Oracle 的目录按当前库/架构裁剪，
// 跨库引用会误报——按「宁可漏报」原则整层跳过（语法红线仍由各自 EXPLAIN 校验兜底）。
const SEMANTIC_FAMILIES = new Set(['mssql', 'mysql', 'postgres'])
const NON_TABLE_WORDS = new Set(['lateral', 'dual', 'unnest', 'generate_series', 'table', 'values', 'rows'])

/**
 * 表存在性诊断（纯函数，免库测试，三引擎共用）。返回 [{from, to, table, message}]。
 */
export function tableDiagnostics(text, engine, catalog) {
  const fam = familyOfEngine(engine)
  if (!SEMANTIC_FAMILIES.has(fam)) return []
  const objects = catalog?.objects ?? []
  if (!catalog?.connected || !objects.length) return []
  const lower = (s) => String(s ?? '').toLowerCase()
  const text_ = String(text ?? '')
  const known = new Set(objects.map((o) => lower(o.name)))
  const ctes = new Set()
  const cteRe = /([`\w$]+)\s+AS\s*\(\s*SELECT/gi
  let m
  while ((m = cteRe.exec(text_))) ctes.add(lower(m[1].replace(/^[`"\[]|[`"\]]$/g, '')))
  const created = createdTables(text_)
  const sys = SYSTEM_SCHEMAS[fam] ?? new Set()
  const curDb = lower(catalog.database)
  const out = []
  for (const u of tablesInUse(text_)) {
    const t = lower(u.table)
    if (ctes.has(t) || created.has(t) || NON_TABLE_WORDS.has(t) || known.has(t)) continue
    if (t.startsWith('#') || t.startsWith('@') || t.startsWith('##')) continue   // mssql 临时表/表变量
    if (u.firstSeg) {
      const f = lower(u.firstSeg)
      if (sys.has(f)) continue
      if (fam === 'mysql' && curDb && f !== curDb) continue
    }
    out.push({
      from: u.from, to: u.to, table: u.table,
      message: `表 '${u.table}' 在目录中不存在——检查表名（或右键刷新目录/确认连接的库）`,
    })
  }
  return out
}

// ── 列名校验（warning 级；高置信子集）——只查限定列引用（alias.col / table.col）× 目录缓存列。
// 防误报铁律同上：裸列不做（无法确定作用域）、未知表/列缓存未就绪不做、CTE 列不做。
// peekColumns 是同步缓存查询（workbench 已预取列，绝大多数场景已命中）。

/**
 * 限定列诊断（纯函数，免库测试，三引擎共用）。返回 [{from, to, column, message}]。
 * catalog：{objects, peekColumns(schema,table)→cols|null, connected?}。
 */
export function columnDiagnostics(text, engine, catalog) {
  if (!SEMANTIC_FAMILIES.has(familyOfEngine(engine))) return []
  const objects = catalog?.objects ?? []
  if (!catalog?.connected || !objects.length || typeof catalog.peekColumns !== 'function') return []
  const lower = (s) => String(s ?? '').toLowerCase()
  const text_ = String(text ?? '')

  // 作用域映射：alias/table名（小写）→ 列名 Set（小写）
  const scope = new Map()
  for (const u of tablesInUse(text_)) {
    const obj = objects.find((o) => lower(o.name) === lower(u.table))
    if (!obj) continue   // 未知表：无法校验列
    const cols = catalog.peekColumns(obj.schema_name, obj.name)
    if (!cols?.length) continue   // 列缓存未就绪
    const key = lower(u.alias || u.table)
    if (!scope.has(key)) scope.set(key, new Set(cols.map((c) => lower(c.name))))
  }
  if (!scope.size) return []

  // 已知 schema 名（跳过 schema.table 形态的点链，它们不是列引用）
  const schemaNames = new Set()
  for (const u of tablesInUse(text_)) if (u.firstSeg) schemaNames.add(lower(u.firstSeg))

  // 扫描限定列引用：alias.col（含反引号/双引号/方括号包裹）
  const out = []
  const refRe = /(\w+)\s*\.\s*(`[^`]+`|"[^"]+"|\[[^\]]+\]|[\w$]+)/g
  let m
  while ((m = refRe.exec(text_))) {
    const left = m[1]
    const rightRaw = m[2]
    const right = rightRaw.replace(/^[`"\[]|[`"\]]$/g, '')
    if (right === '*') continue
    const l = lower(left)
    if (schemaNames.has(l)) continue   // schema.table 点链：不是列引用
    const colSet = scope.get(l)
    if (!colSet) continue   // 左侧不是已知别名/表名：跳过（可能是函数命名空间等）
    if (colSet.has(lower(right))) continue
    const refStart = m.index + m[0].indexOf(rightRaw)
    out.push({
      from: refStart, to: refStart + rightRaw.length, column: right,
      message: `列 '${right}' 不属于 '${left}'——检查列名（或右键刷新目录）`,
    })
  }
  return out
}

// ── chunk linter（MySQL/PG）：语法诊断（chunk validate，error 红线）+ 表存在性诊断
//  （tableDiagnostics，warning 线）。svcLoader 可注入（免库测试）；getCatalog 同补全源。
export function makeChunkLinter(engine, svcLoader = loadEngineService, getCatalog = null) {
  let warned = false
  return async (view) => {
    const doc = view.state.doc
    if (doc.length > 200_000) return []   // 超长文档不校验（防大文件卡顿）
    const text = doc.toString()
    const diags = []
    // 表存在性 + 限定列校验（目录就绪时）：warning 级，与语法红线并存
    try {
      const cat = getCatalog?.()
      for (const d of tableDiagnostics(text, engine, cat)) {
        diags.push({ from: d.from, to: d.to, message: d.message, severity: 'warning' })
      }
      for (const d of columnDiagnostics(text, engine, cat)) {
        diags.push({ from: d.from, to: d.to, message: d.message, severity: 'warning' })
      }
    } catch { /* 语义校验永不阻断语法诊断 */ }
    let svc
    try {
      svc = await svcLoader()
    } catch (e) {
      if (!warned) { warned = true; console.warn('[dbw] 引擎语言服务 chunk 加载失败——lint 降级:', e?.message ?? e) }
      return diags   // chunk 失败：表校验结果仍可用
    }
    const syntaxDiags = []
    for (const e of svc.validate(engine, text)) {
      const fromLine = doc.line(Math.max(1, Math.min(doc.lines, e.fromLine)))
      const toLine = doc.line(Math.max(1, Math.min(doc.lines, e.toLine)))
      const from = fromLine.from + Math.max(0, Math.min(fromLine.to - fromLine.from, e.fromCol - 1))
      const to = Math.max(from + 1, toLine.from + Math.max(0, Math.min(toLine.to - toLine.from, e.toCol)))
      syntaxDiags.push({ from, to, message: e.message, severity: 'error' })
    }
    return [...diags, ...syntaxDiags]
  }
}

/** chunk 格式化（MySQL/PG；异步）。失败返回原文（幂等安全）。 */
export async function chunkFormat(engine, text) {
  try {
    const svc = await loadEngineService()
    return svc.formatSql(engine, text)
  } catch {
    return text
  }
}
