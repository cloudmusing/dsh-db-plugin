// /api/db/* 路由：浏览器面板 ↔ 宿主的唯一通道（ctx.connection.fetch 已带页面鉴权，
// 同 experimental-inspector 的 bootstrap 路由）。全部 JSON。

import { listDatabases, listObjects, listColumns, listParameters, listForeignKeys, listRowEstimate, getIndexDefinition } from './catalog.js'
import { clearCatalogCache } from './catalog.js'
import { scriptObject } from './scripting.js'
import { estimatedPlan, actualPlan } from './plan.js'
import { runPlan, analyzeSql } from './plandispatch.js'
import { checkReadOnly } from './gate.js'
import { engineDef, familyOf, isSupportedEngine, normalizeEngine, planKindOf } from '../shared/engines.js'
import { hasGoBatches } from '../shared/gobatch.js'
import { cancelEntry } from './connections.js'
import { streamToRun } from './streamquery.js'
import { getPage, csvToFile, xlsxToFile, disposeTab } from './spill.js'
import { metadataArtifacts } from './metadata-artifacts.js'
import { listSqlFiles } from './files.js'
import { dbg } from './index.js'
import { secretStore } from './secretstore.js'
import { access as defaultAccess, targetHashOf, validUid } from './access.js'

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function errJson(error, status = 500) {
  const msg = error?.message ?? String(error)
  const extra = {}
  if (error?.number !== undefined) extra.number = error.number
  if (error?.lineNumber !== undefined) extra.lineNumber = error.lineNumber
  if (error?.class !== undefined) extra.class = error.class
  if (error?.state !== undefined) extra.state = error.state
  if (error?.code !== undefined) extra.code = error.code
  const list = Array.isArray(error?.allErrors) ? error.allErrors : null
  if (list?.length > 1) {
    extra.errors = list.map((e) => ({
      message: e?.message ?? String(e),
      number: e?.number, class: e?.class, state: e?.state, lineNumber: e?.lineNumber, code: e?.code,
    }))
  }
  return json({ error: msg, ...extra }, status)
}

export function needEntry(manager, tabId) {
  const e = manager.get(tabId)
  if (!e) throw new Error('该页签未连接数据库。')
  return e
}

export function registerRoutes(ctx, manager, editorStates, tabMeta, access = defaultAccess, vault = secretStore) {
  const reg = (spec) => ctx.connection.fetch.register({ requestBody: 'buffered', ...spec })
  const offs = []
  const MAX_EDITOR_BYTES = 512 * 1024
  const MAX_SYNC_ROWS = 200      // 结果同步到宿主的每结果集行数上限（工具分页读这份快照）
  const PANEL_MAX_SETS = 50      // 面板单次执行保留的结果集上限

  // ── AI 写回编辑器的待应用队列（客户端轮询取走并应用）──
  const pendingEdits = new Map()   // tabId → {id, text, from, to, createdAt}
  let editSeq = 1

  // ── 强审批执行队列：db_execute 落请求 → 面板批准/拒绝 → 工具拿到结果 ──
  const pendingExecutes = new Map()   // id → {sql, tabId, resolve, createdAt}
  let execSeq = 1

  // ── 实时状态"敲门"（db_get_state fresh=true 用）：宿主无法主动呼叫浏览器（HTTP 单向），
  // 但客户端有常驻轮询回路——宿主把 since 时间戳放在 state-request 响应里"贴条"，
  // 客户端见到后立即补推一次 editor-sync（不等 400ms 防抖），宿主等 tabMeta.updatedAt
  // ≥ since 即证明收到的是面板"此刻"状态。面板关闭/未挂载则超时如实返回。──
  // （route 调用须在其 const 定义之后——本次曾因前置触发 TDZ "Cannot access 'route'
  // before initialization" 使整个插件加载失败、全部 /api/db/* 404。）
  const stateRequest = { since: 0 }

  // DSH 的精确 Fetch 路由按 pathname 唯一：同一路径的多个方法必须在一条路由里声明，
  // 先收集、末尾统一注册（GET+POST 分两条注册会抛 "already registered"）。
  const routeGroups = new Map()   // path → Map(method → handler)
  const route = (method, path, handler) => {
    let byMethod = routeGroups.get(path)
    if (!byMethod) { byMethod = new Map(); routeGroups.set(path, byMethod) }
    byMethod.set(method, handler)
  }

  route('GET', '/api/db/state-request', async () => ({ since: stateRequest.since }))

  route('GET', '/api/db/state', async () => ({ connections: manager.state() }))

  route('POST', '/api/db/editor-sync', async (b, request) => {
    try { dbg(`editor-sync 收到: tab=${b?.tabId} len=${b?.text?.length ?? 'n/a'} url=${request?.url}`) } catch { }
    const tabId = String(b.tabId ?? 'default')
    const text = typeof b.text === 'string' ? b.text : ''
    // 面板随行推送的页签表（全部页签 + 活动页签）——工具侧页签发现用（LegacySQL SqlTabRegistry 口径）。
    // 先于正文体积校验落库：正文超 512KB 被拒时"用户此刻停在哪个页签"仍须跟上，否则工具端的活动页签
    // 停在上一个页签（用户切到大文件页签后，AI 仍按旧页签打）。
    if (tabMeta && Array.isArray(b.tabs)) {
      tabMeta.tabs = b.tabs
        .slice(0, 30)
        .map((t) => ({ tabId: String(t?.tabId ?? ''), title: String(t?.title ?? ''), chars: Number(t?.chars) || 0 }))
        .filter((t) => t.tabId)
      tabMeta.updatedAt = Date.now()
    }
    if (tabMeta && b.activeTabId != null && String(b.activeTabId) !== '') {
      const next = String(b.activeTabId)
      if (tabMeta.activeTabId !== next) {
        tabMeta.activeTabId = next
        // activeSince：宿主观察到活动页签变化的时刻（0=未知）。首次观测只标记不计时——
        // 那是"面板开始同步"而非"用户切换"，计时会把"用户刚切过来"误报给模型。
        tabMeta.activeSince = tabMeta.activeSeen ? Date.now() : 0
        tabMeta.activeSeen = true
      }
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_EDITOR_BYTES) {
      return json({ error: '编辑器内容超过 512KB，不同步。' }, 400)
    }
    editorStates.set(tabId, {
      text,
      selection: b.selection ?? null,
      updatedAt: Date.now(),
    })
    return { ok: true }
  })

  route('POST', '/api/db/editor-read', async (b) => {
    const st = editorStates.get(String(b.tabId ?? 'default'))
    if (!st) return json({ error: '该页签没有编辑器同步记录（面板未打开或尚未编辑）。' }, 400)
    return {
      text: st.text,
      selection: st.selection,
      updatedAt: st.updatedAt,
      bytes: Buffer.byteLength(st.text, 'utf8'),
    }
  })

  route('POST', '/api/db/connect', async (b) => {
    const tabId = String(b.tabId ?? 'default')
    const rawEngine = b.engine == null ? '' : String(b.engine)
    const engine = normalizeEngine(rawEngine)
    if (rawEngine && !isSupportedEngine(engine)) {
      throw new Error(`暂不支持的数据库引擎：${rawEngine}`)
    }
    const def = engineDef(engine)
    const fileBased = !!def?.fileBased
    const filePath = b.filePath ? String(b.filePath) : (fileBased ? String(b.server ?? '') : undefined)
    if (fileBased && !String(filePath ?? '').trim()) throw new Error('SQLite 需要数据库文件路径。')
    if (!fileBased && !b.server) throw new Error('缺少 server。')
    const authAllowed = (def?.authTypes ?? []).map(([v]) => v)
    const authType = authAllowed.includes(String(b.authType ?? '')) ? String(b.authType) : (authAllowed[0] ?? 'sql')
    const profileUid = validUid(b.profileUid) ? String(b.profileUid) : null
    const profileLabel = b.profileLabel ? String(b.profileLabel).slice(0, 80) : null
    const fields = {
      engine,
      server: String(fileBased ? filePath : b.server),
      filePath: fileBased ? String(filePath) : undefined,
      readOnly: b.readOnly !== false,
      port: b.port ? Number(b.port) : undefined,
      database: b.database ? String(b.database) : undefined,
      schema: b.schema ? String(b.schema) : undefined,
      connectType: b.connectType ? String(b.connectType) : undefined,
      connectString: b.connectString ? String(b.connectString) : undefined,
      authType,
      user: b.user ? String(b.user) : undefined,
      domain: b.domain ? String(b.domain) : undefined,
      encrypt: b.encrypt != null ? !!b.encrypt : !!def?.encryptDefault,
      trustServerCertificate: b.trustServerCertificate !== false,
      ssl: b.ssl ? String(b.ssl) : undefined,
    }
    const targetHash = targetHashOf(fields)
    const explicitPassword = b.password != null && String(b.password) !== '' ? String(b.password) : undefined
    let password = explicitPassword
    if (!password && profileUid && !fileBased) {
      // 密码只在宿主侧解密；指纹不符/库损坏一律 fail-closed 交给调用方展示
      try {
        const saved = await vault.get(profileUid, targetHash)
        if (saved !== null) password = saved
      } catch (e) {
        const err = new Error(e?.message ?? String(e))
        err.code = e?.code ?? 'secret-vault-error'
        throw err
      }
    }
    try {
      await manager.connect(tabId, {
        ...fields,
        password,
        profileUid,
        profileLabel,
        targetHash,
      })
      const entry = needEntry(manager, tabId)
      const info = await entry.info()   // 引擎各自的连接信息查询（@@SERVERNAME… / @@hostname…）
      clearCatalogCache(tabId)   // 连接/切库失效该页签目录缓存（原版失效入口口径）
      let secretSaved = null
      if (explicitPassword && profileUid) {
        // 连接成功后落库：连错不覆盖已保存的正确密码
        try {
          await vault.set(profileUid, { password: explicitPassword, targetHash })
          secretSaved = true
        } catch (e) {
          secretSaved = false
          dbg(`密码保存失败 uid=${profileUid}: ${e?.message ?? e}`)
        }
      }
      dbg(`connect 成功 tab=${tabId} engine=${engine} server=${info.serverName} db=${info.currentDb}`)
      return {
        ok: true,
        tabId,
        engine,
        serverName: info.serverName ?? b.server,
        login: info.login ?? null,
        currentDb: info.currentDb ?? null,
        secretSaved,
      }
    } catch (err) {
      dbg(`connect 失败 tab=${tabId}: ${err?.message ?? err}\n${err?.stack ?? ''}`)
      throw err
    }
  })

  route('POST', '/api/db/disconnect', async (b) => {
    const tabId = String(b.tabId ?? 'default')
    clearCatalogCache(tabId)   // 断开失效该页签目录缓存
    // 结果生命周期与连接解耦（SSMS 口径）：断开保留结果——网格/分页/CSV/db_result_read
    // 照常可用；只有页签关闭（b.closing）或该页签下次执行才清理落盘与注册表。
    if (b.closing) {
      disposeTab(tabId)
      void metadataArtifacts.disposeTab(tabId)
      resultSnapshots.delete(tabId)
      pendingResults.delete(tabId)
      manager.lastProfiles?.delete(tabId)
    }
    await manager.disconnect(tabId)
    return { ok: true }
  })

  route('GET', '/api/db/databases', async (b, request) => {
    const url = new URL(request.url)
    const entry = needEntry(manager, url.searchParams.get('tab') ?? 'default')
    return { databases: await listDatabases(entry) }
  })

  route('POST', '/api/db/objects', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    return { objects: await listObjects(entry, b.database ? String(b.database) : undefined) }
  })

  route('POST', '/api/db/columns', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    return { columns: await listColumns(entry, String(b.schema), String(b.table), b.database ? String(b.database) : undefined) }
  })

  route('POST', '/api/db/parameters', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    return { parameters: await listParameters(entry, String(b.schema ?? ''), String(b.name), b.database ? String(b.database) : undefined) }
  })

  route('POST', '/api/db/foreignkeys', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    return { foreignKeys: await listForeignKeys(entry, b.database ? String(b.database) : undefined) }
  })

  route('POST', '/api/db/row-estimate', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    return { rows: await listRowEstimate(entry, String(b.schema), String(b.table), b.database ? String(b.database) : undefined) }
  })

  // 执行计划节点悬停索引 → 索引定义（CREATE INDEX 文本）
  route('POST', '/api/db/index-definition', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    return await getIndexDefinition(entry, String(b.schema ?? ''), String(b.table ?? ''), String(b.index ?? ''), b.database ? String(b.database) : undefined)
  })

  route('POST', '/api/db/catalog/refresh', async (b) => {
    clearCatalogCache(String(b.tabId ?? 'default'))
    return { ok: true }
  })

  route('POST', '/api/db/script', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    return scriptObject(entry, {
      database: b.database ? String(b.database) : '',
      schema: String(b.schema ?? ''),
      name: String(b.name ?? ''),
      kind: String(b.kind ?? ''),
      mode: String(b.mode ?? 'create'),
    })
  })

  route('POST', '/api/db/query', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    const sql = String(b.sql ?? '')
    if (!sql.trim()) throw new Error('空语句。')
    const timeoutMs = Math.min(600_000, Math.max(3_000, Number(b.timeoutMs) || 60_000))
    entry.busy = true
    entry.cancelPending = false   // 上一轮残留的停止意向不跨执行
    const started = Date.now()
    try {
      return await entry.runExclusive(async () => {
        // 流式落盘：宿主内存只与内联首屏相关，总行数不受限（此前 37.8 万行全量缓冲曾致宿主
        // OOM 崩溃）；面板滚动经 /api/db/result-page 按需分页读全量。
        const { runId, sets, rowsAffected } = await streamToRun(entry, b.tabId ?? 'default', sql, timeoutMs, {
          maxSets: PANEL_MAX_SETS,
        })
        const messages = []
        if (rowsAffected.length) messages.push(`(${rowsAffected.join(' 行受影响 )(')} 行受影响)`)
        return { ok: true, runId, sets, messages, durationMs: Date.now() - started }
      })
    } finally {
      entry.busy = false
    }
  })

  // 面板「分析」（SSMS Parse 按钮口径）：syntax=SET PARSEONLY，compile=SET NOEXEC；不执行。
  // 设置、用户脚本、复位分三批发送；共享编排拒绝脚本内的 SET PARSEONLY/NOEXEC，并在开保护失败时停止。
  route('POST', '/api/db/parse', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    const started = Date.now()
    const r = await analyzeSql(entry, String(b.sql ?? ''), b.mode === 'compile' ? 'compile' : 'syntax', b.timeoutMs)
    return { ok: true, mode: r.mode, durationMs: r.durationMs ?? (Date.now() - started) }
  })

  // 面板「停止」：取消当前页签正在执行的请求（mssql tedious attention / mysql KILL QUERY；
  // 长批/大结果流均适用）。请求尚未创建（建连窗口）时记下意向，由流式执行落地后自行取消。
  route('POST', '/api/db/query/cancel', async (b) => {
    const entry = manager.get(String(b.tabId ?? 'default'))
    if (!entry) return { ok: true, cancelled: false }
    return { ok: true, cancelled: cancelEntry(entry) }
  })

  route('POST', '/api/db/read-query', async (b) => {
    // 只读闸路径（AI 工具与面板「只读执行」共用）。先取连接再 gate——方言词法（mysql 的
    // # 注释/反引号/黑名单扩张）按页签引擎实例化。
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    const gate = checkReadOnly(String(b.sql ?? ''), entry.profile?.engine ?? 'mssql')
    if (!gate.ok) return { ok: false, gateReason: gate.reason }
    b = { ...b, sql: String(b.sql) }
    entry.busy = true
    entry.cancelPending = false   // 上一轮残留的停止意向不跨执行
    const started = Date.now()
    try {
      return await entry.runExclusive(async () => {
        const { runId, sets } = await streamToRun(entry, b.tabId ?? 'default', b.sql, Math.min(600_000, Math.max(3_000, Number(b.timeoutMs) || 60_000)))
        return { ok: true, runId, sets, durationMs: Date.now() - started }
      })
    } finally {
      entry.busy = false
    }
  })

  // ── 落盘结果分页读取（面板网格滚动窗口按需拉取；runId 过期返回 {stale:true}）──
  route('POST', '/api/db/result-page', async (b) => {
    return await getPage(b.tabId, b.runId, Math.max(0, Number(b.set) || 0), Number(b.offset) || 0, Number(b.limit) || 256)
  })

  // ── 落盘结果流式导出 CSV 到宿主机路径（大结果不走浏览器 Blob；filter=面板当前筛选口径）──
  route('POST', '/api/db/result-csv', async (b) => {
    const path = String(b.path ?? '')
    if (!path) throw new Error('缺少 path。')
    return await csvToFile(b.tabId, b.runId, Math.max(0, Number(b.set) || 0), path, b.filter ?? null)
  })

  route('POST', '/api/db/result-xlsx', async (b) => {
    const path = String(b.path ?? '')
    if (!path) throw new Error('缺少 path。')
    return await xlsxToFile(b.tabId, b.runId, Math.max(0, Number(b.set) || 0), path, b.filter ?? null)
  })

  route('POST', '/api/db/plan', async (b) => {
    const entry = needEntry(manager, String(b.tabId ?? 'default'))
    const engine = entry.profile?.engine
    const sql = String(b.sql ?? '')
    if (!sql.trim()) throw new Error('空语句。')
    const mode = b.mode === 'actual' ? 'actual' : 'estimate'
    const timeoutMs = Math.min(600_000, Math.max(3_000, Number(b.timeoutMs) || 120_000))
    entry.cancelPending = false   // 上一轮残留的停止意向不跨执行
    const started = Date.now()
    try { dbg(`plan 进入 tab=${b.tabId} engine=${engine ?? 'mssql'} mode=${mode} len=${sql.length}`) } catch { }
    // 非 mssql 族统一走 EXPLAIN 通道（预估不执行；实际按引擎能力执行 ANALYZE）；
    // planDocs 为字符串档、planStmts 对应语句文本，客户端 planir 转 planmodel 同形模型。
    if (familyOf(entry) !== 'mssql') {
      entry.busy = true
      try {
        const r = await runPlan(entry, sql, mode)
        try { dbg(`plan 成功 engine=${engine} mode=${mode} docs=${r.planDocs.length} 耗时=${Date.now() - started}ms`) } catch { }
        return {
          ok: true, engine, mode,
          planKind: planKindOf(entry),
          planDocs: r.planDocs, planStmts: r.stmts, text: r.text,
          sets: [], messages: r.messages ?? [],
          durationMs: Date.now() - started,
        }
      } catch (planErr) {
        try { dbg(`plan 失败 engine=${engine} mode=${mode}: ${planErr?.message ?? planErr}`) } catch { }
        throw planErr
      } finally {
        entry.busy = false
      }
    }
    // 计划通道一次只抓一个批的计划（SHOWPLAN_XML 要求 SET 独占一批）——含 GO 的多批脚本
    // 在这里明确拒绝，别把它丢给服务器换来一句 Msg 102。
    if (hasGoBatches(sql)) {
      throw new Error('执行计划暂不支持含 GO 的多批脚本：请只选中单个批（或去掉 GO）后再取计划。')
    }
    const rr = mode === 'actual'
      ? await actualPlan(entry, sql, timeoutMs)
      : await estimatedPlan(entry, sql, timeoutMs)
    return {
      ok: true, mode, planXmls: rr.planXmls,
      sets: rr.sets ?? [], messages: rr.messages ?? [],
      durationMs: Date.now() - started,
    }
  })

  // 脚本保存/打开：宿主文件系统直读直写（面板用，路径由用户给出）
  route('POST', '/api/db/file/list', async (b) => listSqlFiles(b.dir))

  route('POST', '/api/db/file/open', async (b) => {
    const { readFile } = await import('node:fs/promises')
    const path = String(b.path ?? '')
    if (!path) throw new Error('缺少 path。')
    const text = await readFile(path, 'utf8')
    return { path, text }
  })

  route('POST', '/api/db/file/save', async (b) => {
    const { writeFile, mkdir } = await import('node:fs/promises')
    const path = String(b.path ?? '')
    if (!path) throw new Error('缺少 path。')
    await mkdir(path.replace(/[\\/][^\\/]+$/, ''), { recursive: true }).catch(() => {})   // 父目录不存在时自动创建（工作区引用通道 db-quotes/）
    await writeFile(path, String(b.text ?? ''), 'utf8')
    return { ok: true, path }
  })

  // 引用文件 GC：按 mtime 删超过 maxAgeDays 天的，再按数量删最旧的（保留最新 maxFiles 个）。
  // 供工作区引用通道每次落盘前调用（惰性清理），也可由面板手动触发。
  route('POST', '/api/db/quote-gc', async (b) => {
    const { readdir, rm, stat } = await import('node:fs/promises')
    const path = require('node:path')
    const dir = String(b.dir ?? '')
    if (!dir) throw new Error('缺少 dir。')
    const maxAgeDays = Math.max(1, Number(b.maxAgeDays) || 7)
    const maxFiles = Math.max(1, Number(b.maxFiles) || 200)
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return { ok: true, removed: 0 } }
    const cutoff = Date.now() - maxAgeDays * 86_400_000
    const files = []
    for (const e of entries) {
      if (!e.isFile()) continue
      const full = path.join(dir, e.name)
      try {
        const st = await stat(full)
        if (st.mtimeMs < cutoff) { await rm(full, { force: true }); files.push({ full, mtime: st.mtimeMs, removed: true }) }
        else files.push({ full, mtime: st.mtimeMs, removed: false })
      } catch { /* 单个文件失败不阻断 */ }
    }
    const kept = files.filter((f) => !f.removed).sort((a, b) => b.mtime - a.mtime)
    let removed = files.filter((f) => f.removed).length
    for (const f of kept.slice(maxFiles)) {
      try { await rm(f.full, { force: true }); removed++ } catch { /* 忽略 */ }
    }
    return { ok: true, removed }
  })

  // ── 编辑器写回：游标式广播（不再破坏性清空）──
  // 右栏页签与全屏主面板两个工作台实例都会轮询本接口；旧的"读完即清空"存在竞争：
  // 谁先拉到谁独享 AI 新建页签，另一实例页签表永久缺失。现改为每条编辑带单调 seq、
  // 保留 10 分钟，客户端带 after 游标增量拉取并幂等应用（已知页签=覆盖文本，未知页签=新建），
  // 各实例游标独立、互不影响，挂载晚/刷新后的实例也能补齐保留期内的页签。
  const EDIT_RETENTION_MS = 10 * 60 * 1000
  let editOrder = 0
  route('POST', '/api/db/editor-pending', async (b) => {
    const after = Number(b?.after ?? 0) || 0
    const cutoff = Date.now() - EDIT_RETENTION_MS
    const list = []
    let cursor = after
    for (const [key, arr] of pendingEdits) {
      const kept = arr.filter((e) => e.createdAt >= cutoff)
      if (kept.length === 0) { pendingEdits.delete(key); continue }
      if (kept.length !== arr.length) pendingEdits.set(key, kept)
      for (const e of kept) {
        if ((e.seq ?? 0) > after) list.push(e)
        if ((e.seq ?? 0) > cursor) cursor = e.seq
      }
    }
    return { edits: list, cursor }
  })

  // ── AI 工具执行回显（LegacySQL 口径：echo=true 的工具运行入队，面板轮询取走渲染；
  // 回显=面板总闸∧工具参数，面板侧 total gate 在客户端轮询处判断）──
  const pendingResults = new Map()   // tabId → {id, sql, sets, messages, durationMs, planXmls?, createdAt}
  let echoSeq = 1
  let lastEchoSignal = 0             // 最近一次回显入队时间（全局信号：入口轮询据此自动跳转右栏）
  route('GET', '/api/db/echo-signal', async () => ({ at: lastEchoSignal }))
  route('GET', '/api/db/pending-results', async (b, request) => {
    const url = new URL(request.url)
    const tabId = String(url.searchParams.get('tab') ?? 'default')
    const item = pendingResults.get(tabId) ?? null
    // 仅在客户端明确要消费（take=1，即回显总闸已开）时才取走；否则保留待查，
    // 避免总闸关闭/旧页面抢先轮询把回显静默吞掉
    const take = url.searchParams.get('take') === '1'
    if (item && take) pendingResults.delete(tabId)
    try { dbg(`pending-results 取走: tab=${tabId} 有=${item ? 'Y' : 'N'} take=${take ? 'Y' : 'N'}`) } catch { }
    return { result: item }
  })

  // ── 结果快照同步（客户端执行后推送，工具分页读）──
  const resultSnapshots = new Map()   // tabId → {sets(≤MAX_SYNC_ROWS 行), messages, durationMs, syncedAt}
  route('POST', '/api/db/result-sync', async (b) => {
    const tabId = String(b.tabId ?? 'default')
    const sets = Array.isArray(b.sets) ? b.sets.slice(0, 20).map((s) => ({
      columns: Array.isArray(s?.columns) ? s.columns.slice(0, 64) : [],
      rows: Array.isArray(s?.rows) ? s.rows.slice(0, MAX_SYNC_ROWS) : [],
      totalRows: Number(s?.totalRows ?? s?.rows?.length ?? 0),
    })) : []
    const identity = manager.get(tabId)?.profile ?? {}
    resultSnapshots.set(tabId, {
      sets,
      messages: Array.isArray(b.messages) ? b.messages.map(String).slice(0, 50) : [],
      durationMs: Number(b.durationMs) || 0,
      profileUid: identity.profileUid ?? null,
      targetHash: identity.targetHash ?? null,
      syncedAt: Date.now(),
    })
    return { ok: true }
  })

  // ── 强审批执行：面板轮询待批队列 + 决策回传 ──
  route('GET', '/api/db/pending-executes', async () => ({
    pending: [...pendingExecutes.entries()].map(([id, p]) => ({
      id, tabId: p.tabId, sql: p.sql.length > 2000 ? p.sql.slice(0, 2000) + '…' : p.sql,
      createdAt: p.createdAt,
      profileLabel: p.profileLabel, toolName: p.toolName,
    })),
  }))

  route('POST', '/api/db/execute-decision', async (b) => {
    const id = String(b.id ?? '')
    const p = pendingExecutes.get(id)
    if (!p) return { ok: false, reason: '请求不存在或已超时。' }
    pendingExecutes.delete(id)
    if (!b.approve) {
      p.resolve({ approved: false, note: String(b.note ?? '') })
      return { ok: true }
    }
    // 审批等待期间连接可能被换掉：批准的执行绝不能落到另一台库上。
    const bound = manager.get(p.tabId)?.profile ?? null
    if (p.expectUid || p.expectTargetHash) {
      if (!bound || (bound.profileUid ?? null) !== p.expectUid || (bound.targetHash ?? null) !== p.expectTargetHash) {
        p.resolve({ approved: false, note: '连接已在审批期间变更，已拒绝执行。' })
        return { ok: true }
      }
    }
    if (p.approveOnly) {
      p.resolve({ approved: true })
      return { ok: true }
    }
    try {
      const entry = needEntry(manager, p.tabId)
      entry.busy = true
      const started = Date.now()
      try {
        await entry.runExclusive(async () => {
          // 流式落盘：写语句的 OUTPUT/RETURN 结果集同样可能巨大，全量可分页读取
          const { runId, sets, rowsAffected } = await streamToRun(entry, p.tabId, p.sql, Math.min(600_000, Math.max(3_000, p.timeoutMs)))
          const messages = []
          if (rowsAffected.length) messages.push(`(${rowsAffected.join(' 行受影响 )(')} 行受影响)`)
          p.resolve({ approved: true, runId, sets, messages, durationMs: Date.now() - started })
        })
      } finally {
        entry.busy = false
      }
    } catch (error) {
      p.resolve({ approved: true, error: error?.message ?? String(error) })
    }
    return { ok: true }
  })

  // ── 执行历史（持久化到 ~/.dsh-db-plugin/history.json，对齐原 SqlHistoryStore）──
  async function historyPath() {
    const { homedir } = await import('node:os')
    const { mkdir } = await import('node:fs/promises')
    const dir = `${homedir()}/.dsh-db-plugin`
    await mkdir(dir, { recursive: true }).catch(() => {})
    return `${dir}/history.json`
  }
  async function readHistory() {
    try {
      const { readFile } = await import('node:fs/promises')
      const arr = JSON.parse(await readFile(await historyPath(), 'utf8'))
      return Array.isArray(arr) ? arr : []
    } catch { return [] }
  }
  async function writeHistory(arr) {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(await historyPath(), JSON.stringify(arr.slice(-300)), 'utf8')
  }
  route('GET', '/api/db/history/list', async () => ({ items: await readHistory() }))
  route('POST', '/api/db/history', async (b) => {
    const arr = await readHistory()
    arr.push({ ok: !!b.ok, sql: String(b.sql ?? '').slice(0, 500), time: Date.now(), ms: Number(b.ms) || 0 })
    await writeHistory(arr)
    return { ok: true, count: arr.length }
  })
  route('POST', '/api/db/history/clear', async () => { await writeHistory([]); return { ok: true } })

  // ── 凭据保险库：密码只进宿主加密封存，浏览器 localStorage 不再保留 ──
  route('GET', '/api/db/secrets', async () => {
    try { return { uids: await vault.listUids() } } catch (e) { return { uids: [], error: e?.message ?? String(e) } }
  })
  route('POST', '/api/db/secrets', async (b) => {
    const target = targetHashOf(b.target)
    if (!target) throw new Error('档案连接目标为空，无法保存密码。')
    await vault.set(String(b.uid ?? ''), { password: b.password == null ? '' : String(b.password), targetHash: target })
    return { ok: true }
  })
  route('POST', '/api/db/secrets/delete', async (b) => ({ ok: true, removed: await vault.delete(String(b.uid ?? '')) }))
  route('POST', '/api/db/secrets/migrate', async (b) => {
    const items = Array.isArray(b.items) ? b.items.slice(0, 100) : []
    const out = []
    for (const it of items) {
      const targetHash = targetHashOf(it?.target)
      if (!targetHash) { out.push({ uid: String(it?.uid ?? ''), password: it?.password, targetHash: '' }); continue }
      out.push({ uid: it?.uid, password: it?.password, targetHash })
    }
    return await vault.migrate(out)
  })

  // ── 档案级授权表（档案 uid × 连接目标指纹，跨 DSH 会话持久）──
  route('GET', '/api/db/grants', async () => ({ levels: access.list() }))
  route('POST', '/api/db/grants', async (b) => {
    const targetHash = targetHashOf(b.target)
    if (!targetHash) throw new Error('档案连接目标为空，无法授权。')
    await access.set(String(b.profileUid ?? ''), String(b.level ?? ''), targetHash)
    return { ok: true }
  })
  route('POST', '/api/db/grants/revoke', async (b) => (
    await access.revoke(b.profileUid == null ? null : String(b.profileUid))
  ))

  // ── 审计日志（只追加；SQL 仅存 SHA-256）──
  route('GET', '/api/db/audit', async (_b, request) => {
    const limit = new URL(request.url).searchParams.get('limit')
    return { items: access.readAudit(limit ?? 200) }
  })

  // 工具族桥接（db_execute / db_editor_write / db_result_read 用）
  const bridge = {
    /** 发起强审批执行；返回在用户决策后 settle 的 promise（300s 无决策视为超时拒绝）。 */
    requestExecute(tabId, sql, timeoutMs, meta = {}) {
      const id = `e${execSeq++}`
      return new Promise((resolve) => {
        pendingExecutes.set(id, {
          tabId, sql, timeoutMs, resolve, createdAt: Date.now(),
          profileLabel: meta.profileLabel ?? null,
          toolName: meta.toolName ?? null,
          expectUid: meta.expectUid ?? null,
          expectTargetHash: meta.expectTargetHash ?? null,
        })
        setTimeout(() => {
          if (pendingExecutes.delete(id)) {
            resolve({ approved: false, note: '审批超时（300 秒无决策）。' })
          }
        }, 300_000)
      })
    },
    /** 仅审批、不代执行（db_plan actual 用：计划捕获有自己的会话设置，不能走普通批次）。 */
    requestApproval(tabId, sql, timeoutMs, meta = {}) {
      const id = `a${execSeq++}`
      return new Promise((resolve) => {
        pendingExecutes.set(id, {
          tabId, sql, timeoutMs, resolve, createdAt: Date.now(), approveOnly: true,
          profileLabel: meta.profileLabel ?? null,
          toolName: meta.toolName ?? null,
          expectUid: meta.expectUid ?? null,
          expectTargetHash: meta.expectTargetHash ?? null,
        })
        setTimeout(() => {
          if (pendingExecutes.delete(id)) resolve({ approved: false, note: '审批超时（300 秒无决策）。' })
        }, 300_000)
      })
    },
    /** AI 写回编辑器（整页替换；目标页签不存在时=新建页签请求）。返回编辑 id；客户端轮询应用。
     *  opts.title=新页签标题；opts.activate=新建后是否激活（默认 true）；
     *  opts.inheritFrom=新建页签复制连接档案的来源页签 id（null=不继承）；
     *  opts.connect=新建后随来源页签的连接直接连上（默认 false）。 */
    pushEditorWrite(tabId, text, opts = {}) {
      const id = `w${editSeq++}`
      const key = String(tabId)
      const list = pendingEdits.get(key) ?? []
      list.push({
        id, tabId: key, text: String(text),
        title: opts.title ?? null, activate: opts.activate !== false,
        inheritFrom: opts.inheritFrom ?? null, connect: opts.connect === true,
        seq: ++editOrder,
        createdAt: Date.now(),
      })
      pendingEdits.set(key, list)
      return id
    },
    resultSnapshot(tabId) { return resultSnapshots.get(String(tabId ?? 'default')) ?? null },
    /** AI 工具执行回显入队（面板轮询取走渲染；echo=false 的运行不入队）。 */
    pushResult(tabId, payload) {
      pendingResults.set(String(tabId), { id: `r${echoSeq++}`, createdAt: Date.now(), ...payload })
      lastEchoSignal = Date.now()
      try { dbg(`pushResult 入队: tab=${tabId} sets=${payload?.sets?.length ?? 0} sql=${(payload?.sql ?? '').slice(0, 60).replace(/\s+/g, ' ')}`) } catch { }
    },
    /** 工具运行结果直接落快照（db_result_read 分页读；面板 result-sync 亦写同一份——后到覆盖）。
     *  工具输出只带 ≤20 行内联预览，全量靠这份快照分页——会话 token 不随结果集大小膨胀。 */
    saveSnapshot(tabId, payload) {
      const sets = (payload?.sets ?? []).slice(0, 20).map((s) => ({
        columns: Array.isArray(s?.columns) ? s.columns.slice(0, 64) : [],
        rows: Array.isArray(s?.rows) ? s.rows.slice(0, 500) : [],
        totalRows: Number(s?.totalRows ?? s?.rows?.length ?? 0),
      }))
      resultSnapshots.set(String(tabId ?? 'default'), {
        sets,
        messages: Array.isArray(payload?.messages) ? payload.messages.map(String).slice(0, 50) : [],
        durationMs: Number(payload?.durationMs) || 0,
        profileUid: payload?.profileUid ?? null,
        targetHash: payload?.targetHash ?? null,
        syncedAt: Date.now(),
      })
    },
    /** 敲门：请求面板立即推送一次当前状态，并阻塞等待其落地。
     *  返回 {fresh:true, waitedMs}=已确认收到面板此刻推送；{fresh:false}=超时（面板未打开/未挂载）。 */
    async waitForFreshSync(timeoutMs = 2500) {
      const t0 = Date.now()
      stateRequest.since = t0
      const deadline = t0 + Math.max(500, Number(timeoutMs) || 2500)
      try {
        while (Date.now() < deadline) {
          if ((tabMeta?.updatedAt ?? 0) >= t0) return { fresh: true, waitedMs: Date.now() - t0 }
          await new Promise((resolve) => setTimeout(resolve, 80))
        }
        return { fresh: false, waitedMs: Date.now() - t0 }
      } finally {
        stateRequest.since = 0   // 无论成败都撤条（多实例面板同见同推无害，后到覆盖同值）
      }
    },
  }

  for (const [path, byMethod] of routeGroups) {
    offs.push(reg({
      path,
      methods: [...byMethod.keys()],
      fetch: async (request) => {
        const handler = byMethod.get(request.method)
        if (!handler) return new Response('method not allowed', { status: 405 })
        try {
          const method = request.method
          const body = method === 'GET' || method === 'HEAD'
            ? {}
            : await request.json().catch(() => ({}))
          // handler 可直接返回 Response（json(data, status)）——原样透传；此前被再包一层
          // JSON.stringify(Response)="{}"，400 与错误文案从未送达客户端（editor-sync 超限、editor-read 无记录）
          const result = await handler(body, request)
          return result instanceof Response ? result : json(result)
        } catch (error) {
          ctx.logger?.warn?.(`dsh-db-plugin: ${request.method} ${path} 失败: ${error?.message}`)
          return errJson(error, 400)
        }
      },
    }))
  }

  return { dispose: () => { for (const off of offs) { try { off?.() } catch { /* 善后 */ } } }, bridge }
}
