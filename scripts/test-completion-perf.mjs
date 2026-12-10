// 统一补全 · 性能预算测试：64/256/512KB 语句窗口的 detect+resolve+build 耗时
// （宽松阈值 p95<50ms，避免 CI 抖动）；窗口外内容不扫描的结构断言。
// 运行：node scripts/test-completion-perf.mjs

import { performance } from 'node:perf_hooks'
import { makeUnifiedCompletion } from '../src/client/completion/index.js'

let passed = 0
let failed = 0
function ok(cond, label) {
  if (cond) passed++
  else { failed++; console.error(`  ✗ ${label}`) }
}
function eq(a, b, label) {
  if (JSON.stringify(a) === JSON.stringify(b)) passed++
  else { failed++; console.error(`  ✗ ${label}\n      got      ${JSON.stringify(a)}\n      expected ${JSON.stringify(b)}`) }
}

const ADM = [
  { name: 'userid', type_name: 'int', is_nullable: 0, is_primary_key: 1 },
  { name: 'username', type_name: 'varchar', max_length: 50, is_nullable: 1 },
  { name: 'user_token', type_name: 'varchar', max_length: 64, is_nullable: 1 },
]
const catalog = {
  objects: [{ schema_name: 'webdb', name: 'cn_admin', kind: 'table' }],
  connected: true,
  database: 'webdb',
  peekColumns: (s, t) => (String(t).toLowerCase() === 'cn_admin' ? ADM : undefined),
  columnsOf: async () => ADM,
}

function mkCtx(text) {
  const doc = {
    length: text.length,
    toString: () => text,
    sliceString: (from, to) => text.slice(from, to),
  }
  return { explicit: true, pos: text.length, state: { doc } }
}

function bigSql(size) {
  const head = 'SELECT * FROM cn_admin a WHERE '
  const unit = "a.userid = 1 AND a.username = 'x' AND "
  const tail = 'a.user'
  const n = Math.max(0, size - head.length - tail.length)
  const count = Math.floor(n / unit.length)
  return head + unit.repeat(count) + ' '.repeat(n - count * unit.length) + tail
}

async function timeOne(src, text) {
  const ctx = mkCtx(text)
  const t0 = performance.now()
  const r = await src(ctx)
  const dt = performance.now() - t0
  if (!r) throw new Error('completion returned null at perf size ' + text.length)
  return dt
}

const src = makeUnifiedCompletion('mysql', () => catalog)
// 预热（JIT/方言缓存；512KB 形状单独预热，避免首轮编译计入 p95）
for (let i = 0; i < 3; i++) await timeOne(src, bigSql(64 * 1024))
for (let i = 0; i < 2; i++) await timeOne(src, bigSql(512 * 1024))

for (const kb of [64, 256, 512]) {
  const text = bigSql(kb * 1024)
  const runs = kb >= 512 ? 20 : 10   // 512KB 样本多取：p95 取第 19 位，抗单次 GC 抖动
  const times = []
  for (let i = 0; i < runs; i++) times.push(await timeOne(src, text))
  times.sort((a, b) => a - b)
  const p50 = times[Math.floor(times.length * 0.5)]
  const p95 = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)]
  console.log(`  ${kb}KB: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms max=${times[times.length - 1].toFixed(1)}ms`)
  ok(p95 < 50, `${kb}KB p95 < 50ms（实测 ${p95.toFixed(1)}ms）`)
}

// ── 结构断言：窗口外不扫描 ──
{
  // 512KB 窗口外的未闭合块注释开启符不应让光标误判为注释内
  const far = '/* never closed\n' + ' '.repeat(600 * 1024)
  const text = far + 'SELECT * FROM cn_admin a WHERE a.user'
  const r = await src(mkCtx(text))
  ok(r, '窗口外注释开启符不影响（不全文扫描）')
  ok(r?.options.some((o) => o.label === 'userid' || o.label === 'username'), '窗口内作用域列仍可用')
}
{
  // 窗口外的 FROM：作用域只认窗口内的表源（只少建议，不报错）
  const far = 'SELECT * FROM cn_admin a;\n' + ' '.repeat(600 * 1024)
  const text = far + 'SELECT '
  const r = await src(mkCtx(text))
  ok(r, '窗口外 FROM 不导致异常')
  ok(!r?.options.some((o) => o.label === 'userid' || o.label === 'username'), '窗口外表的列不入候选')
}
{
  // 超长行/无换行：窗口起点按 512KB 截断仍能工作
  const text = 'x'.repeat(600 * 1024) + ' SELECT * FROM cn_admin a WHERE a.user'
  const r = await src(mkCtx(text))
  ok(r, '无换行超长文档仍出候选')
  ok(r?.options.some((o) => o.label === 'userid'), '超长文档作用域列可用')
}

console.log(failed ? `test-completion-perf: ${failed} failed` : `test-completion-perf: ok (${passed})`)
process.exit(failed ? 1 : 0)
