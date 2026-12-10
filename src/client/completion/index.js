// 统一补全源（MySQL/PostgreSQL）：窗口词法 → 上下文 → 作用域 → 候选 →
// 异步列（非 explicit 不阻塞，pending 交编辑器重触发；explicit 等齐）→ orderAndCap → CM。
// mssql 不调用本模块（编辑器按引擎运行时分派），异常一律降级 null。

import { tokenize, statementRangeAt } from './scan.js'
import { detectContext } from './contextDetector.js'
import { resolveScope } from './scopeResolver.js'
import { buildCandidates, columnCandidates, mergeCandidates } from './candidateBuilder.js'
import { toCm } from './toCm.js'
import { getDialect } from './dialects/index.js'
import { orderAndCap } from '../complete.js'
import { matchRanges } from '../joincond.js'

const WINDOW = 512 * 1024
const LOADING = { label: '目录加载中…', detail: '', type: '键', apply: () => {} }

let warned = false
function warn(e) {
  if (warned) return
  warned = true
  console.warn('[dbw] 统一补全异常（已降级）:', e?.message ?? e)
}

function sliceDoc(doc, from, to) {
  return typeof doc.sliceString === 'function' ? doc.sliceString(from, to) : doc.toString().slice(from, to)
}

function windowStart(doc, pos, total) {
  let start = Math.max(0, pos - WINDOW)
  if (start > 0) {
    const head = sliceDoc(doc, start, Math.min(total, start + 4096))
    const nl = head.indexOf('\n')
    if (nl >= 0) start += nl + 1   // 从行首开始，避免从半个字符串/词中间词法
  }
  return start
}

export function makeUnifiedCompletion(engine, getCatalog) {
  return async function unifiedCompletion(context) {
    try {
      const dialect = getDialect(engine)
      if (!dialect) return null
      const explicit = context.explicit === true
      const doc = context.state.doc
      const pos = context.pos

      let cat = getCatalog?.() ?? null
      if (cat?.ensureFresh) {
        try {
          const pending = cat.ensureFresh({ force: explicit })
          if (explicit && pending) {
            const fresh = await pending
            if (fresh) cat = { ...cat, objects: fresh }
          }
        } catch { /* 刷新失败不影响本次补全 */ }
      }

      const total = doc.length
      const start = windowStart(doc, pos, total)
      const end = Math.min(total, pos + WINDOW)
      const text = sliceDoc(doc, start, end)
      const rel = pos - start
      const tokens = tokenize(text, dialect.scan)
      const range = statementRangeAt(tokens, rel, text.length)
      const ctx = detectContext({ text, tokens, pos: rel, stmtStart: range.start, stmtEnd: range.end })
      if (ctx.inLiteral) return null

      // 自动补全只认非空词根；唯一例外 member_access（`a.` 点后立即弹限定对象全列，
      // 对齐 mssql 成员位口径——complete.js 只抑制 joinOn 空词根，member 不抑制）；
      // 其余位空词根仅 Ctrl+Space 显式触发。
      if (!explicit && !ctx.prefix && ctx.type !== 'member_access') return null

      const scope = resolveScope({
        tokens, stmtStart: range.start, stmtEnd: range.end, catalog: cat, dialect,
      })
      const { list, pending } = buildCandidates({ ctx, scope, catalog: cat, dialect, engine })
      const rankOf = cat?.features?.rankByUsage && cat.usageRank ? cat.usageRank : null

      let merged = list
      if (explicit && pending.length) {
        const resolved = await Promise.all(pending.map(async (p) => ({
          entry: p.entry,
          cols: await p.promise.catch(() => []),
        })))
        const extra = []
        for (const { entry, cols } of resolved) extra.push(...columnCandidates(entry, cols, ctx.prefix))
        merged = mergeCandidates(list, extra)
      }

      const ordered = orderAndCap(merged, ctx.prefix, rankOf)
      const pendingFlags = explicit
        ? []
        : pending.map((p) => p.promise.then((cols) => Array.isArray(cols) && cols.length > 0, () => false))

      if (!ordered.length) {
        if (!pendingFlags.length) return null
        return {
          from: start + ctx.from,
          options: [LOADING],
          filter: false,
          pending: pendingFlags,
        }
      }

      return {
        from: start + ctx.from,
        ...(ctx.replaceTo != null ? { to: start + ctx.replaceTo } : {}),
        options: toCm(ordered),
        filter: false,
        getMatch: (o) => matchRanges(o.label, ctx.prefix),
        ...(pendingFlags.length ? { pending: pendingFlags } : {}),
      }
    } catch (e) {
      warn(e)
      return null
    }
  }
}
