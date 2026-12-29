// 结果落盘存储（spill）：大结果集流式写入宿主磁盘（JSONL + 每行字节偏移索引），面板/AI 工具
// 按需分页随机读取——宿主内存与总行数解耦，数据不截断（磁盘预算 2GB 兜底）。
// 小结果（≤INLINE_ROWS 行且 ≤INLINE_CHARS 字符/集）纯内存、完全不碰磁盘。
//
// 布局：~/.dsh-db-plugin/spill/<sha256(tabId)>/<runId>/set-<i>.jsonl
// 注册表：tabId → {runId, sets:[…]}，每页签只保留最新一次运行；新运行/断开/卸载时清理。

import { mkdir, rm, open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import XLSX from 'xlsx'
import { createFilterRuntime } from '../shared/gridfilter.js'

const INLINE_MAX_ROWS = 500_000            // 每集内联行数上限（行数保底阈值，超过即落盘）
const RUN_INLINE_MAX_BYTES = 256_000_000   // 整批内联驻内存上限（几百 MB 内不碰磁盘；超过才落盘）
const RESPONSE_INLINE_ROWS = 5_000         // 单集响应内联行数上限（其余走 result-page 分页）
const RESPONSE_INLINE_BYTES = 8_000_000    // 单集响应内联字节上限
const RUN_RESPONSE_MAX_BYTES = 64_000_000  // 单次响应内联累计上限（多结果集叠加兜底，超出集只发元数据）
const FIRST_PAGE = 500              // 落盘集响应内联首屏行数（其余分页拉取）
const DISK_BUDGET = 2_000_000_000   // 每次运行全部结果集落盘字节预算（超出停止落盘并标 truncated）
const FLUSH_ROWS = 1000             // 写盘批量阈值（行数）
const FLUSH_CHARS = 1_000_000       // 写盘批量阈值（字节）
const PAGE_LIMIT_MAX = 20_000       // 单次分页读取行数上限（全量加载用大批次）

let runSeq = 0
const registry = new Map()          // tabId → {runId, sets: [SetMeta]}

const spillRootDir = () => join(homedir(), '.dsh-db-plugin', 'spill')
const tabDirOf = (tabId) => join(spillRootDir(), createHash('sha256').update(String(tabId)).digest('hex').slice(0, 32))

function csvEscape(v) {
  if (v === null || v === undefined) return ''
  const s = String(v)
  return /["',\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** 单个结果集写入器：内存暂存 → 跨阈值转磁盘流写；状态机 mem→disk|budget|failed。 */
class SetWriter {
  constructor(run, index, columns) {
    this.run = run
    this.index = index
    this.columns = columns        // [{name, type}]
    this.names = null             // 列名序（streamToRun 注入）
    this.memRows = []             // 内联暂存（转盘成功后释放）
    this.memChars = 0
    this.firstPage = null         // 转盘后的内联首屏（转盘前 memRows 即首屏超集）
    this.offsets = []             // 每行文件字节偏移
    this.bytes = 0
    this.totalRows = 0
    this.state = 'mem'            // mem | disk | budget | failed
    this.file = null
    this._handle = null
    this._buf = []                // 待写行（字符串）
    this._bufBytes = 0
    this._tail = Promise.resolve()
  }

  _step(fn) {
    this._tail = this._tail.then(fn).catch(() => { if (this.state === 'disk') this.state = 'failed' })
  }

  /** 同步入队一行（值已 clip，rowChars 为字符串长度和）；写盘串行化在 _tail 链上。
   *  内联判定按大小为主：整批内联累计 ≤RUN_INLINE_MAX_BYTES（几百 MB）且单集 ≤INLINE_MAX_ROWS
   *  行才驻内存——只有真正的大结果才碰磁盘。驻内存 ≠ 全量下发：响应仍按 result-page 分页。
   *  大小估算 = 字符串字节 + 每格 24B 底价（数组槽位+装箱数字/字符串头）+ 96B 行开销——
   *  纯数字宽结果（字符串计费≈0）也按实际堆形态计费，不会溜过门槛。 */
  addRow(values, rowChars) {
    this.totalRows++
    const est = rowChars + 24 * values.length + 96
    if (this.state === 'mem') {
      if (this.memRows.length < INLINE_MAX_ROWS
        && this.run.inlineBytes + est <= RUN_INLINE_MAX_BYTES) {
        this.memRows.push(values)
        this.memChars += est
        this.run.inlineBytes += est
        return
      }
      this.state = 'disk'
      const mem = this.memRows
      this.firstPage = mem.slice(0, FIRST_PAGE)
      this._step(async () => {
        await this._open()
        for (const r of mem) this._queueRow(r)
        this.memRows = null            // 刷盘排队成功后才释放（失败保留，见 catch→failed）
        await this._flush()
      })
    }
    if (this.state === 'disk') {
      this._step(() => { this._queueRow(values); return this._maybeFlush() })
    }
    // budget/failed：只计数不存
  }

  async _open() {
    if (this._handle) return
    await this.run._cleaned                  // 等旧运行目录清理完成（删/建竞态）
    await mkdir(this.run.dir, { recursive: true })
    this.file = join(this.run.dir, `set-${this.index}.jsonl`)
    this._handle = await open(this.file, 'w')
  }

  _queueRow(values) {
    if (this.state !== 'disk') return
    const line = JSON.stringify(values)
    const n = Buffer.byteLength(line, 'utf8') + 1
    if (this.run.budgetBytes + n > DISK_BUDGET) { this.state = 'budget'; return }
    this.run.budgetBytes += n
    this.offsets.push(this.bytes)
    this.bytes += n
    this._buf.push(line)
    this._bufBytes += n
  }

  _maybeFlush() {
    return (this._buf.length >= FLUSH_ROWS || this._bufBytes >= FLUSH_CHARS) ? this._flush() : undefined
  }

  async _flush() {
    if (!this._buf.length || !this._handle) return
    const data = Buffer.from(this._buf.join('\n') + '\n', 'utf8')
    this._buf = []
    this._bufBytes = 0
    await this._handle.write(data)
  }

  async finish() {
    await this._tail
    if (this._buf.length) await this._flush().catch(() => { if (this.state === 'disk') this.state = 'failed' })
    if (this._handle) { await this._handle.close().catch(() => {}); this._handle = null }
  }

  /** 客户端/注册表元数据（_file 仅注册表侧保留，不下发响应）。 */
  meta() {
    const spilled = this.offsets.length > 0
    const rows = spilled ? (this.firstPage ?? this.memRows.slice(0, FIRST_PAGE)) : this.memRows
    return {
      columns: this.columns,
      rows,
      totalRows: this.totalRows,
      spilled,
      truncated: this.state === 'budget' || this.state === 'failed',
      _file: spilled ? { file: this.file, offsets: this.offsets, bytes: this.bytes } : null,
    }
  }
}

/** 响应内联行切片：落盘集用 firstPage；驻内存集按 RESPONSE_INLINE_ROWS/BYTES 截取
 *  （全量仍在宿主内存，由 result-page 分页供给——单次响应体量与结果大小解耦）。 */
function responseRows(meta, budgetLeft) {
  if (meta._file) return meta.rows
  const rows = []
  let bytes = 0
  for (const r of meta.rows) {
    if (rows.length >= RESPONSE_INLINE_ROWS || bytes >= budgetLeft) break
    let rb = 96
    for (const v of r) rb += typeof v === 'string' ? v.length + 24 : 24
    if (bytes + rb > RESPONSE_INLINE_BYTES && rows.length) break
    bytes += rb
    rows.push(r)
  }
  return rows
}

/** 一次执行（可能多结果集）。构造即清理该页签旧运行目录（_open 前先等清理完成，避免删/建竞态）。 */
export class RunSpill {
  constructor(tabId, meta = {}) {
    this.tabId = String(tabId)
    this.profileUid = meta.profileUid ?? null
    this.targetHash = meta.targetHash ?? null
    this.runId = `r${Date.now().toString(36)}${(++runSeq).toString(36)}`
    this.dir = join(tabDirOf(this.tabId), this.runId)
    this.budgetBytes = 0
    this.inlineBytes = 0          // 整批内联累计（跨结果集，超限后落盘）
    this.writers = []
    this._cleaned = rm(tabDirOf(this.tabId), { recursive: true, force: true }).catch(() => {})
  }

  addSet(columns, names) {
    const w = new SetWriter(this, this.writers.length, columns)
    w.names = names
    this.writers.push(w)
    return w
  }

  /** 收尾：flush+关句柄，注册本运行（注册表保留全量），返回客户端集合（响应内联封顶 + runId）。 */
  async finish() {
    const metas = []
    for (const w of this.writers) {
      await w.finish()
      metas.push(w.meta())
    }
    registry.set(this.tabId, { runId: this.runId, profileUid: this.profileUid, targetHash: this.targetHash, sets: metas })
    let respBudget = RUN_RESPONSE_MAX_BYTES
    return metas.map((m) => {
      const rows = responseRows(m, respBudget)
      let rb = 96 * rows.length
      for (const r of rows) for (const v of r) rb += typeof v === 'string' ? v.length + 24 : 24
      respBudget -= rb
      return {
        columns: m.columns, rows, totalRows: m.totalRows,
        spilled: m.spilled, truncated: m.truncated, diskRows: m._file ? m._file.offsets.length : m.rows.length,
        runId: this.runId,
      }
    })
  }

  async discard() {
    registry.delete(this.tabId)
    for (const w of this.writers) await w.finish().catch(() => {})
    await rm(this.dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** 页签当前注册的运行（无则 null）。 */
export function currentRun(tabId) {
  return registry.get(String(tabId ?? '')) ?? null
}

/** 分页读取：优先磁盘随机读；未落盘集合从内存元数据切。runId 不匹配返回 {stale:true}。 */
export async function getPage(tabId, runId, setIndex, offset, limit) {
  const run = registry.get(String(tabId ?? ''))
  if (!run || run.runId !== String(runId ?? '')) return { stale: true }
  const m = run.sets[setIndex]
  if (!m) return { error: `结果集 ${setIndex} 不存在（共 ${run.sets.length} 个）。` }
  offset = Math.max(0, Math.floor(Number(offset) || 0))
  limit = Math.max(1, Math.min(PAGE_LIMIT_MAX, Math.floor(Number(limit) || 256)))
  const total = m.totalRows
  if (!m._file) {
    return { rows: m.rows.slice(offset, offset + limit), totalRows: total, available: m.rows.length }
  }
  const { file, offsets, bytes } = m._file
  const avail = offsets.length
  if (offset >= avail) return { rows: [], totalRows: total, available: avail }
  const hi = Math.min(offset + limit, avail)
  const startByte = offsets[offset]
  const endByte = hi < avail ? offsets[hi] : bytes
  const buf = Buffer.alloc(endByte - startByte)
  const fh = await open(file, 'r')
  try {
    await fh.read(buf, 0, buf.length, startByte)
  } finally {
    await fh.close().catch(() => {})
  }
  const rows = []
  let s = 0
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 10) { rows.push(JSON.parse(buf.toString('utf8', s, i))); s = i + 1 }
  }
  if (s < buf.length) rows.push(JSON.parse(buf.toString('utf8', s, buf.length)))
  return { rows, totalRows: total, available: avail }
}

/** 注册表取结果集：runId 过期 / 集合不存在时抛出给面板显示。 */
function lookupSet(tabId, runId, setIndex) {
  const run = registry.get(String(tabId ?? ''))
  if (!run || run.runId !== String(runId ?? '')) throw new Error('结果运行已过期（页签又执行了新语句）。')
  const m = run.sets[setIndex]
  if (!m) throw new Error(`结果集 ${setIndex} 不存在（共 ${run.sets.length} 个）。`)
  return m
}

/** 分块遍历结果集全部行（内存直取 / 落盘 JSONL 分块解码），onRows 收到每批行数组。 */
async function walkRows(m, onRows) {
  if (!m._file) {
    await onRows(m.rows)
    return
  }
  const { file, bytes } = m._file
  const fh = await open(file, 'r')
  try {
    const CHUNK = 1 << 20
    const dec = new StringDecoder('utf8')
    let pos = 0
    let rem = ''
    while (pos < bytes) {
      const len = Math.min(CHUNK, bytes - pos)
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, pos)
      pos += len
      const text = rem + dec.write(buf)
      const rows = []
      let start = 0
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10 && i > start) { rows.push(JSON.parse(text.slice(start, i))); start = i + 1 }
      }
      rem = text.slice(start)
      await onRows(rows)
    }
    rem += dec.end()
    if (rem.trim()) await onRows([JSON.parse(rem)])
  } finally {
    await fh.close().catch(() => {})
  }
}

/** 流式导出 CSV 到宿主机路径（分块读、分块写，内存恒定）。
 *  filter（可选，面板当前筛选口径）：先按整列统计预扫一遍，再逐行匹配写出——只导出筛后行。 */
export async function csvToFile(tabId, runId, setIndex, outPath, filter) {
  const m = lookupSet(tabId, runId, setIndex)
  const rt = createFilterRuntime(filter)
  if (rt.active && rt.needsScan) await walkRows(m, async (rows) => { for (const r of rows) rt.scan(r) })
  const pred = rt.active ? rt.ready() : null
  const out = await open(String(outPath), 'w')
  let written = 0
  let matched = 0
  try {
    await out.write('\uFEFF' + m.columns.map((c) => csvEscape(c.name)).join(',') + '\r\n')
    await walkRows(m, async (rows) => {
      if (!rows.length) return
      const hit = pred ? rows.filter(pred) : rows
      matched += hit.length
      if (!hit.length) return
      await out.write(hit.map((r) => r.map(csvEscape).join(',')).join('\r\n') + '\r\n')
      written += hit.length
    })
  } finally {
    await out.close().catch(() => {})
  }
  return {
    rows: written,
    totalRows: rt.active ? matched : m.totalRows,
    filtered: rt.active,
    path: String(outPath),
    truncated: m.truncated,
  }
}

const XLSX_MAX_ROWS = 1_048_575   // Excel 单表数据行上限（表头另占一行）

/** 导出 XLSX 到宿主机路径（SheetJS 整本构建后落盘；超 Excel 行数上限截断）。filter 口径同 CSV。 */
export async function xlsxToFile(tabId, runId, setIndex, outPath, filter) {
  const m = lookupSet(tabId, runId, setIndex)
  const rt = createFilterRuntime(filter)
  if (rt.active && rt.needsScan) await walkRows(m, async (rows) => { for (const r of rows) rt.scan(r) })
  const pred = rt.active ? rt.ready() : null
  const aoa = [m.columns.map((c) => c.name)]
  let written = 0
  let matched = 0
  let overflow = false
  await walkRows(m, async (rows) => {
    if (!rows.length) return
    const hit = pred ? rows.filter(pred) : rows
    matched += hit.length
    if (!hit.length || overflow) return
    const room = XLSX_MAX_ROWS - written
    const take = Math.min(hit.length, room)
    // 逐行追加：展开传参（push(...rows)）在单批行数超过 V8 参数栈上限时抛
    // RangeError: Maximum call stack size exceeded（内存集整集一批、落盘集 1MB 块可含十几万窄行）。
    for (let i = 0; i < take; i++) aoa.push(hit[i])
    written += take
    if (take < hit.length) overflow = true
  })
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), `结果${Number(setIndex) + 1}`.slice(0, 31))
  aoa.length = 0
  XLSX.writeFile(wb, String(outPath))
  return {
    rows: written,
    totalRows: rt.active ? matched : m.totalRows,
    filtered: rt.active,
    path: String(outPath),
    truncated: overflow || m.truncated,
  }
}

export function disposeTab(tabId) {
  registry.delete(String(tabId ?? ''))
  rm(tabDirOf(tabId), { recursive: true, force: true }).catch(() => {})
}

export function disposeAll() {
  registry.clear()
  rm(spillRootDir(), { recursive: true, force: true }).catch(() => {})
}
