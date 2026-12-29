// 落盘层无数据库验证（阈值口径：内联驻内存 ≤256MB/批、≤50万行/集；响应内联 ≤5000行/8MB/集）：
// ① 378,175 行窄结果 ≈36MB → 纯内存驻留（不落盘），响应只带前 5000 行，任意行分页走内存
// ② 小结果全量直返  ③ 1 万行 → 响应封顶 5000、其余内存分页
// ④ 52 万行 → 行数上限触发落盘  ⑤ ~260MB 宽行 → 字节上限触发落盘
// ⑥ 新旧运行替换  ⑦ CSV 内存/落盘两路径  ⑧ 清理
import { RunSpill, getPage, csvToFile, xlsxToFile, currentRun, disposeAll } from '../src/host/spill.js'
import { readFile, rm } from 'node:fs/promises'
import XLSX from 'xlsx'

// ① 378,175 行 × 8 列窄结果（≈36MB < 256MB → 纯内存驻留，不落盘）
const tabId = 'test-tab'
const TOTAL = 378_175
const run = new RunSpill(tabId)
const w = run.addSet(
  Array.from({ length: 8 }, (_, i) => ({ name: `c${i}`, type: 'nvarchar(50)' })),
  Array.from({ length: 8 }, (_, i) => `c${i}`),
)
for (let i = 0; i < TOTAL; i++) {
  const row = Array.from({ length: 8 }, (_, c) => (c === 0 ? i : `v${i}-${c}`))
  let chars = 0
  for (const v of row) chars += String(v).length
  w.addRow(row, chars)
}
const s = (await run.finish())[0]
console.log(`① 378k 窄结果: totalRows=${s.totalRows} spilled=${s.spilled} truncated=${s.truncated} 响应内联=${s.rows.length} diskRows=${s.diskRows}`)
if (s.totalRows !== TOTAL) throw new Error(`totalRows 应为 ${TOTAL}`)
if (s.spilled) throw new Error('≈36MB 应纯内存驻留，不落盘')
if (s.rows.length !== 5000) throw new Error(`响应内联应为 5000（封顶），实际 ${s.rows.length}`)

// 响应之外任意行分页（内存路径）：首段/响应边界/中段/尾块
for (const [off, len, label] of [[0, 256, '首块'], [4990, 20, '响应边界'], [370_000, 256, '中段'], [TOTAL - 10, 10, '尾块']]) {
  const r = await getPage(tabId, run.runId, 0, off, len)
  if (r.stale) throw new Error(label + ' 意外 stale')
  if (r.rows.length !== Math.min(len, TOTAL - off)) throw new Error(`${label}: 行数 ${r.rows.length}`)
  if (r.rows[0][0] !== off) throw new Error(`${label}: 首行应为序号 ${off}，实际 ${r.rows[0][0]}`)
  const last = r.rows[r.rows.length - 1]
  if (last[7] !== `v${last[0]}-7`) throw new Error(`${label}: 列值错`)
  console.log(`  ${label}: offset=${off} rows=${r.rows.length} 校验通过`)
}
const beyond = await getPage(tabId, run.runId, 0, TOTAL + 5, 100)
if (beyond.rows.length !== 0) throw new Error('越界应返回空')

// ② 小结果全量直返（不落盘、不分页）
const run2 = new RunSpill(tabId)
const w2 = run2.addSet([{ name: 'a', type: 'int' }], ['a'])
for (let i = 0; i < 100; i++) w2.addRow([i], 3)
const sets2 = await run2.finish()
if (sets2[0].spilled || sets2[0].rows.length !== 100) throw new Error('小结果应全量直返')
console.log(`② 小结果: 100 行全量直返 spilled=${sets2[0].spilled} ✓`)

// ③ 1 万行 × 10 列（≈5MB）→ 响应封顶 5000 行，其余内存分页
const runMid = new RunSpill('test-mid')
const wMid = runMid.addSet(Array.from({ length: 10 }, (_, i) => ({ name: `m${i}`, type: 'nvarchar(50)' })), Array.from({ length: 10 }, (_, i) => `m${i}`))
for (let i = 0; i < 10_000; i++) wMid.addRow(Array.from({ length: 10 }, (_, c) => `v${i}-${c}`), 100)
const sm = (await runMid.finish())[0]
if (sm.spilled || sm.rows.length !== 5000 || sm.totalRows !== 10_000) throw new Error(`1 万行应内存驻留+响应封顶: spilled=${sm.spilled} resp=${sm.rows.length}`)
const pm = await getPage('test-mid', runMid.runId, 0, 5000, 100)
if (pm.rows.length !== 100 || pm.rows[0][0] !== 'v5000-0') throw new Error('内存分页续读错')
console.log(`③ 1 万行: spilled=${sm.spilled} 响应=${sm.rows.length} 分页(5000,100)续读 ✓`)

// ④ 52 万行窄结果 → 行数上限（50 万）触发落盘
const runRows = new RunSpill('test-rows')
const wRows = runRows.addSet([{ name: 'n', type: 'bigint' }], ['n'])
for (let i = 0; i < 520_000; i++) wRows.addRow([String(i)], String(i).length)
const sr = (await runRows.finish())[0]
if (!sr.spilled || sr.diskRows !== 520_000) throw new Error(`52 万行应按行数上限落盘: spilled=${sr.spilled} disk=${sr.diskRows}`)
const pr = await getPage('test-rows', runRows.runId, 0, 519_990, 10)
if (pr.rows.length !== 10 || pr.rows[9][0] !== '519999') throw new Error('落盘尾块分页错')
console.log(`④ 52 万行: 行数上限落盘 diskRows=${sr.diskRows} 尾块分页 ✓`)

// ⑤ ~260MB 宽行结果 → 字节上限（256MB）触发落盘
const runWide = new RunSpill('test-wide')
const wWide = runWide.addSet([{ name: 'x', type: 'nvarchar(max)' }, { name: 'y', type: 'nvarchar(max)' }], ['x', 'y'])
const big = 'x'.repeat(434_000)
for (let i = 0; i < 300; i++) wWide.addRow([big, big], 868_000)
const sw = (await runWide.finish())[0]
if (!sw.spilled || sw.truncated) throw new Error(`~260MB 应按字节上限落盘: spilled=${sw.spilled} truncated=${sw.truncated}`)
console.log(`⑤ ~260MB 宽行: 字节上限落盘 diskRows=${sw.diskRows} ✓`)

// ⑤b 纯数字宽结果（30 万行 × 50 列，字符串计费≈0）：每格 24B 底价须让它按字节上限落盘
//    （旧估算 ≈19MB 会错误地全量驻内存，实际堆占用 300MB+）
const runNum = new RunSpill('test-num')
const wNum = runNum.addSet(Array.from({ length: 50 }, (_, i) => ({ name: `n${i}`, type: 'float' })), Array.from({ length: 50 }, (_, i) => `n${i}`))
for (let i = 0; i < 300_000; i++) wNum.addRow(Array.from({ length: 50 }, (_, c) => i + c), 0)
const sn = (await runNum.finish())[0]
if (!sn.spilled || sn.truncated) throw new Error(`30 万 × 50 数字列应落盘（24B/格底价）: spilled=${sn.spilled}`)
console.log(`⑤b 30 万行 × 50 数字列: 底价计费触发落盘 diskRows=${sn.diskRows} ✓`)

// ⑥ 新旧运行替换 + 过期 runId
const cur = currentRun(tabId)
if (cur.runId !== run2.runId) throw new Error('注册表应保留最新运行')
const old = await getPage(tabId, run.runId, 0, 0, 10)
if (!old.stale) throw new Error('旧运行分页应 stale')
const stale = await getPage(tabId, 'r-nope', 0, 0, 10)
if (!stale.stale) throw new Error('错误 runId 应返回 stale')
console.log('⑥ 新运行替换旧运行 → 旧 runId 分页返回 stale ✓')

// ⑦ CSV：内存路径（含逗号/引号/换行转义）+ 落盘路径（52 万行全量）
const csvPath = process.env.TEMP + '\\dsh-spill-test.csv'
const run3 = new RunSpill(tabId)
const w3 = run3.addSet([{ name: 'n', type: 'int' }, { name: 't', type: 'text' }], ['n', 't'])
for (let i = 0; i < 3000; i++) w3.addRow([i, i % 3 === 0 ? `a,b"c\nd${i}` : `t${i}`], 8)
await run3.finish()
const cr = await csvToFile(tabId, run3.runId, 0, csvPath)
if (cr.rows !== 3000) throw new Error('CSV(内存) 行数错')
const csvText = await readFile(csvPath, 'utf8')
const csvLines = csvText.split('\r\n')
if (!csvLines[0].startsWith('\uFEFFn,t')) throw new Error('CSV 表头错')
if (csvLines[1] !== '0,"a,b""c\nd0"') throw new Error('CSV 转义错: ' + JSON.stringify(csvLines[1]))
console.log(`⑦ CSV(内存): rows=${cr.rows}/${cr.totalRows} 转义 ✓`)
await rm(csvPath, { force: true })
const cr2 = await csvToFile('test-rows', runRows.runId, 0, csvPath)
if (cr2.rows !== 520_000) throw new Error('CSV(落盘) 行数错: ' + cr2.rows)
console.log(`⑦ CSV(落盘): rows=${cr2.rows}/${cr2.totalRows} ✓`)
await rm(csvPath, { force: true })

// ⑦b XLSX：内存路径（表头/数值类型/特殊字符）+ 落盘路径（52 万行全量回读前段）
const xlsxPath = process.env.TEMP + '\\dsh-spill-test.xlsx'
const xr = await xlsxToFile(tabId, run3.runId, 0, xlsxPath)
if (xr.rows !== 3000 || xr.truncated) throw new Error(`XLSX(内存) 行数错: ${xr.rows}`)
const wb = XLSX.readFile(xlsxPath)
const xrows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })
if (xrows[0][0] !== 'n' || xrows[0][1] !== 't') throw new Error('XLSX 表头错')
if (xrows[1][0] !== 0 || typeof xrows[1][0] !== 'number') throw new Error('XLSX 数字列应保持数值类型')
if (xrows[1][1] !== 'a,b"c\nd0') throw new Error('XLSX 文本错: ' + JSON.stringify(xrows[1][1]))
console.log(`⑦b XLSX(内存): rows=${xr.rows}/${xr.totalRows} 表头/类型/文本 ✓`)
await rm(xlsxPath, { force: true })
const xr2 = await xlsxToFile('test-rows', runRows.runId, 0, xlsxPath)
if (xr2.rows !== 520_000 || xr2.truncated) throw new Error(`XLSX(落盘) 行数错: ${xr2.rows}`)
const wb2 = XLSX.readFile(xlsxPath, { sheetRows: 10 })
const xrows2 = XLSX.utils.sheet_to_json(wb2.Sheets[wb2.SheetNames[0]], { header: 1 })
if (xrows2[0][0] !== 'n' || xrows2[1][0] !== '0' || xrows2[9][0] !== '8') throw new Error('XLSX(落盘) 前 10 行错')
console.log(`⑦b XLSX(落盘): rows=${xr2.rows}/${xr2.totalRows} 回读前段 ✓`)
await rm(xlsxPath, { force: true })

// ⑦b2 XLSX 超大单批回归（旧实现 aoa.push(...rows) 展开传参 → RangeError: Maximum call stack size exceeded）
// 内存集：整集一批（15 万行）送入 aoa，超过 V8 参数栈上限。
const memXlsxTab = 'test-xlsx-mem'
const MEM_ROWS = 150_000
const runXmem = new RunSpill(memXlsxTab)
const wXmem = runXmem.addSet([{ name: 'v', type: 'int' }], ['v'])
for (let i = 0; i < MEM_ROWS; i++) wXmem.addRow([i % 10], 1)
const sxm = (await runXmem.finish())[0]
if (sxm.spilled) throw new Error(`XLSX 内存路径回归集不应落盘: spilled=${sxm.spilled}`)
const xm = await xlsxToFile(memXlsxTab, runXmem.runId, 0, xlsxPath)
if (xm.rows !== MEM_ROWS || xm.truncated) throw new Error(`XLSX(内存·大单批) 行数错: ${JSON.stringify(xm)}`)
const wbm = XLSX.readFile(xlsxPath)
const xrowsm = XLSX.utils.sheet_to_json(wbm.Sheets[wbm.SheetNames[0]], { header: 1 })
if (xrowsm.length !== MEM_ROWS + 1 || xrowsm[1][0] !== 0 || xrowsm[MEM_ROWS][0] !== (MEM_ROWS - 1) % 10) {
  throw new Error(`XLSX(内存·大单批) 内容错: len=${xrowsm.length}`)
}
await rm(xlsxPath, { force: true })
console.log(`⑦b2 XLSX(内存·大单批): rows=${xm.rows}/${xm.totalRows} 150k 行回读 ✓`)

// 落盘集：1MB 块可含 26 万极窄行（'[0]\n' 4B），整块一批同样超过参数栈上限。
const diskXlsxTab = 'test-xlsx-disk'
const DISK_ROWS = 520_000
const runXdisk = new RunSpill(diskXlsxTab)
const wXdisk = runXdisk.addSet([{ name: 'v', type: 'int' }], ['v'])
for (let i = 0; i < DISK_ROWS; i++) wXdisk.addRow([0], 0)
const sxd = (await runXdisk.finish())[0]
if (!sxd.spilled) throw new Error('XLSX 落盘路径回归集应落盘')
const xd = await xlsxToFile(diskXlsxTab, runXdisk.runId, 0, xlsxPath)
if (xd.rows !== DISK_ROWS || xd.truncated) throw new Error(`XLSX(落盘·窄行大块) 行数错: ${JSON.stringify(xd)}`)
const wbd = XLSX.readFile(xlsxPath, { sheetRows: 5 })
const xrowsd = XLSX.utils.sheet_to_json(wbd.Sheets[wbd.SheetNames[0]], { header: 1 })
if (xrowsd.length !== 5 || xrowsd[0][0] !== 'v' || xrowsd[1][0] !== 0 || xrowsd[4][0] !== 0) {
  throw new Error(`XLSX(落盘·窄行大块) 前段错: ${JSON.stringify(xrowsd)}`)
}
await rm(xlsxPath, { force: true })
console.log(`⑦b2 XLSX(落盘·窄行大块): rows=${xd.rows}/${xd.totalRows} 前段回读 ✓`)

// ⑦c 筛选导出：只写筛后行（面板当前筛选口径；内存/落盘两路径同源谓词）
const fCsv = await csvToFile(tabId, run3.runId, 0, csvPath, { columns: [{ ci: 0, values: ['10', '11'] }] })
if (fCsv.rows !== 2 || fCsv.totalRows !== 2 || !fCsv.filtered) throw new Error('筛选 CSV(内存) 行数错: ' + JSON.stringify(fCsv))
const fCsvLines = (await readFile(csvPath, 'utf8')).replace(/^\uFEFF/, '').split('\r\n')
if (fCsvLines.length !== 4 || fCsvLines[1] !== '10,t10' || fCsvLines[2] !== '11,t11') throw new Error('筛选 CSV(内存) 内容错: ' + JSON.stringify(fCsvLines))
await rm(csvPath, { force: true })
console.log(`⑦c CSV(内存·值筛选): rows=${fCsv.rows}/${fCsv.totalRows} ✓`)
const fXlsx = await xlsxToFile(tabId, run3.runId, 0, xlsxPath, { columns: [{ ci: 0, condition: { op: 'between', a: '10', b: '11' } }] })
if (fXlsx.rows !== 2 || fXlsx.totalRows !== 2 || !fXlsx.filtered) throw new Error('筛选 XLSX(内存) 行数错: ' + JSON.stringify(fXlsx))
const fwb = XLSX.readFile(xlsxPath)
const faoa = XLSX.utils.sheet_to_json(fwb.Sheets[fwb.SheetNames[0]], { header: 1 })
if (faoa.length !== 3 || faoa[1][0] !== 10 || faoa[2][0] !== 11) throw new Error('筛选 XLSX(内存) 内容错')
await rm(xlsxPath, { force: true })
console.log(`⑦c XLSX(内存·介于条件): rows=${fXlsx.rows}/${fXlsx.totalRows} ✓`)
const fDisk = await csvToFile('test-rows', runRows.runId, 0, csvPath, { columns: [{ ci: 0, condition: { op: 'ge', a: '519990' } }] })
if (fDisk.rows !== 10 || fDisk.totalRows !== 10 || !fDisk.filtered) throw new Error('筛选 CSV(落盘) 行数错: ' + JSON.stringify(fDisk))
const fDiskLines = (await readFile(csvPath, 'utf8')).replace(/^\uFEFF/, '').split('\r\n')
if (fDiskLines.length !== 12 || fDiskLines[1] !== '519990' || fDiskLines[10] !== '519999') throw new Error('筛选 CSV(落盘) 内容错')
await rm(csvPath, { force: true })
console.log(`⑦c CSV(落盘·数值条件): rows=${fDisk.rows}/${fDisk.totalRows} ✓`)
const fTop = await csvToFile('test-rows', runRows.runId, 0, csvPath, { columns: [{ ci: 0, condition: { op: 'topn', a: '3' } }] })
if (fTop.rows !== 3 || fTop.totalRows !== 3) throw new Error('筛选 CSV(落盘·前 N 项) 行数错: ' + JSON.stringify(fTop))
const fTopLines = (await readFile(csvPath, 'utf8')).replace(/^\uFEFF/, '').split('\r\n')
if (fTopLines.length !== 5 || fTopLines[1] !== '519997' || fTopLines[3] !== '519999') throw new Error('筛选 CSV(落盘·前 N 项) 内容错')
await rm(csvPath, { force: true })
console.log(`⑦c CSV(落盘·整列统计前 3 项): rows=${fTop.rows}/${fTop.totalRows} ✓`)
const fQuick = await xlsxToFile('test-rows', runRows.runId, 0, xlsxPath, { quick: '519990', columns: [] })
if (fQuick.rows !== 1 || fQuick.totalRows !== 1 || !fQuick.filtered) throw new Error('筛选 XLSX(落盘·快速筛选) 行数错: ' + JSON.stringify(fQuick))
await rm(xlsxPath, { force: true })
console.log(`⑦c XLSX(落盘·快速筛选): rows=${fQuick.rows}/${fQuick.totalRows} ✓`)
if (cr.filtered || cr2.filtered || xr.filtered || xr2.filtered) throw new Error('未传筛选不应标记 filtered')

disposeAll()
console.log('⑧ 全部落盘层验证通过 ✓')
