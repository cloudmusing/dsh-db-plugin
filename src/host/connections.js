// 连接管理骨架（引擎无关）：每个编辑器页签一条独立连接（VS Code mssql 模型，同 LegacySQL）。
// 引擎差异全部下沉 drivers/<engine>/connection.js（impl）：骨架只管 tabId 映射、语句串行化
// （runExclusive）、失败退避、busy/停止意向（cancelPending）、serverVersion 与取消路由。
// 现有消费面保持兼容：entry.request()（mssql 的 catalog/scripting/plan 直呼）、entry.activeRequest
// （plan/parse 路由挂 Request）、entry.pool 由 impl 内聚（对外只有 connected 访问器）。
// 密码只驻内存，不落盘（诚实口径同原插件）。

import { AsyncLocalStorage } from 'node:async_hooks'
import { byEngine, disposeDrivers } from './drivers/index.js'
import { clearCatalogCache } from './drivers/cache.js'

let connectionSeq = 0

export function createConnectionManager(ctx) {
  /** @type {Map<string, ConnEntry>} tabId → 连接 */
  const conns = new Map()

  class ConnEntry {
    constructor(tabId, profile) {
      this.tabId = tabId
      this._exclusiveToken = { active: false }
      this.profile = { ...profile, engine: String(profile?.engine ?? 'mssql').toLowerCase() }
      this.impl = byEngine(this.profile.engine).createImpl(this.profile, { logger: ctx.logger })
      this.busy = false
      this.activeRequest = null   // mssql：plan/parse 路由直接挂的 Request（取消路由消费）
      this.activeCancel = null    // 各引擎可取消对象（impl 经 _registerActive 登记；停止的统一目标）
      this.cancelPending = false  // 停止早于请求创建（建连窗口）：请求落地即自取消
      this.serverVersion = null
      this.currentDatabase = null
      this.connecting = null
      this.failedAt = 0        // 最近一次建连失败时刻（失败退避用）
      this.lastError = null    // 退避期内快速失败时抛的原始错误
      this.cacheGeneration = ++connectionSeq
      this.alive = true
      this._tail = Promise.resolve()
      this._exclusiveContext = new AsyncLocalStorage()
    }

    /** 同页签串行；同一异步上下文内的目录/脚本嵌套调用直接复用外层锁。 */
    runExclusive(fn) {
      if (this._exclusiveContext.getStore()?.active) return Promise.resolve().then(fn)
      const start = async () => {
        if (!this.alive) {
          const error = new Error('连接已关闭。')
          error.code = 'binding-changed'
          throw error
        }
        const token = { active: true, flights: new Map() }
        this._exclusiveToken = token
        try { return await this._exclusiveContext.run(token, fn) }
        finally { token.active = false }
      }
      const run = this._tail.then(start, start)
      this._tail = run.then(() => {}, () => {})
      return run
    }

    async ensure() {
      if (this.impl.connected) return null
      if (this.connecting) return this.connecting
      // 失败退避（2026-11-16 事故）：建连失败后 15 秒内直接快速失败，不再发起真实登录。
      // 此前连接失效时，列预取这类逐表请求每次 ensure 都会新建池子打一次登录握手，
      // 18 秒重放 4855 次失败登录触发密码策略锁定。显式重连（面板弹窗）走 manager.connect
      // 整体换新条目，不受退避影响。
      if (this.failedAt && Date.now() - this.failedAt < 15_000) {
        throw this.lastError ?? new Error('连接建立失败（退避中，15 秒内不再重试）。')
      }
      this.connecting = (async () => {
        const version = await this.impl.ensure()
        this.serverVersion = version ?? null
      })()
      try {
        return await this.connecting
      } catch (e) {
        this.failedAt = Date.now()
        this.lastError = e
        throw e
      } finally {
        this.connecting = null
      }
    }

    get connected() { return !!this.impl.connected }

    /** mssql 专用 Request 通道（catalog/scripting/plan 消费；非 mssql 引擎由目录分派拦在前端）。 */
    request(timeoutMs) {
      if (typeof this.impl.request !== 'function') {
        throw new Error(`该页签引擎（${this.profile.engine}）不提供 Request 通道。`)
      }
      return this.impl.request(timeoutMs)
    }

    /** 连接信息（/api/db/connect 回显：服务器名/登录/当前库）。 */
    async info() {
      await this.ensure()
      const info = await this.impl.infoRow(this)
      this.currentDatabase = info?.currentDb ?? this.profile?.database ?? null
      return info
    }

    /** impl 登记可取消对象；停止意向（cancelPending）在此消费。 */
    _registerActive(cancel) {
      this.activeCancel = cancel
      if (this.cancelPending) {
        this.cancelPending = false
        try { cancel() } catch { /* 未进入执行即已结束 */ }
      }
    }

    _unregisterActive(cancel) {
      if (this.activeCancel === (cancel ?? this.activeCancel)) this.activeCancel = null
    }

    /** 面板「停止」：优先 impl 登记的可取消对象；回落 plan/parse 挂的 Request；都没有记意向。 */
    cancelNow() {
      if (this.activeCancel) {
        try { this.activeCancel() } catch { return false }
        return true
      }
      const req = this.activeRequest
      if (req) {
        try { req.cancel() } catch { return false }
        return true
      }
      this.cancelPending = true
      return false
    }

    async close() {
      this.alive = false
      this._exclusiveToken.active = false
      await this._tail
      const impl = this.impl
      this.impl = null
      try { await impl?.close() } catch { /* 已断开 */ }
    }
  }

  // 页签最近一次连接身份：断开后结果仍可读，授权/审计需要知道结果属于哪个档案与目标。
  // closing 断开（页签关闭）由路由删除，其余断开保留。
  const lastProfiles = new Map()

  return {
    entries: conns,
    lastProfiles,
    connect(tabId, profile) {
      const prev = conns.get(tabId)
      clearCatalogCache(tabId)
      if (prev) prev.alive = false
      conns.set(tabId, new ConnEntry(tabId, profile))
      lastProfiles.set(String(tabId), {
        profileUid: profile.profileUid ?? null,
        targetHash: profile.targetHash ?? null,
        profileLabel: profile.profileLabel ?? null,
        engine: profile.engine ?? 'mssql',
        server: profile.server ?? null,
        database: profile.database ?? null,
        at: Date.now(),
      })
      return prev?.close().catch(() => {})
    },
    get(tabId) { return conns.get(tabId) ?? null },
    async disconnect(tabId) {
      const e = conns.get(tabId)
      clearCatalogCache(tabId)
      if (e) e.alive = false
      conns.delete(tabId)
      if (e) await e.close()
    },
    state() {
      return [...conns.entries()].map(([tabId, e]) => ({
        tabId,
        engine: e.profile.engine,
        connected: e.connected,
        busy: e.busy,
        server: e.profile.server,
        database: e.profile.database ?? null,
        user: e.profile.user ?? null,
        authType: e.profile.authType ?? 'windows',
        serverVersion: e.serverVersion,
        profileUid: e.profile.profileUid ?? null,
      }))
    },
    async disposeAll() {
      await Promise.allSettled([...conns.values()].map((e) => e.close()))
      conns.clear()
      lastProfiles.clear()
      disposeDrivers()   // 引擎级资源（KILL 短连接池等）
    },
  }
}

/** 取消路由的统一入口：真骨架走 cancelNow；测试的裸 entry 假件回落原 activeRequest 口径。 */
export function cancelEntry(entry) {
  if (typeof entry?.cancelNow === 'function') return entry.cancelNow()
  const req = entry?.activeRequest
  if (!req) {
    entry.cancelPending = true
    return false
  }
  try {
    req.cancel()
  } catch {
    return false
  }
  return true
}
