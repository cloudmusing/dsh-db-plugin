// dsh-db-plugin 宿主入口：持有 SQL Server 连接（每编辑器页签一条，mssql/tedious），
// 经 ctx.connection.fetch 注册面向浏览器面板的 /api/db/* JSON 接口，并向 ctx.tools
// 注册 db_query 只读工具。界面半侧在 lib/client.js（dsh.client 声明）。

import { createConnectionManager } from './connections.js'
import { registerRoutes } from './routes.js'
import { registerTools } from './tools.js'
import { disposeAll as disposeSpill } from './spill.js'
import { metadataArtifacts } from './metadata-artifacts.js'
import { access } from './access.js'
import { secretStore } from './secretstore.js'
import { appendFileSync } from 'node:fs'

// 诊断日志（临时）：宿主 logger 去向不明，直接落文件自证注册链路
const DBG = new URL('../../.debug.log', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
export function dbg(msg) {
  try { appendFileSync(DBG, `${new Date().toISOString()} ${msg}\n`) } catch { /* 忽略 */ }
}

export const name = 'dsh-db-plugin'

// ── 模块级共享运行时 ──
// 每次 apply（会话恢复 / 插件启停 / 重装）都会新建 manager 与 routes/bridge；而工具闭包
// 注册进会话后不会随 re-apply 换绑——若直接捕获当次实例，面板（最新 apply 的路由）写入的
// editorStates/连接/审批队列，工具（旧闭包）就读不到。这里全部收敛到模块单例，
// 工具经代理视图动态取最新实例。
const shared = {
  manager: null,          // 最新 apply 的连接管理器
  editorStates: new Map(), // 编辑器推送状态（跨 apply 持久保留）
  // 面板页签表（editor-sync 随行推送；跨 apply 持久保留）。activeSince=宿主观察到活动页签变化的时刻
  // （0=未知，面板首次同步不计切换）；activeSeen=是否已观测过活动页签。
  tabMeta: { tabs: [], activeTabId: null, activeSince: 0, activeSeen: false, updatedAt: 0 },
  bridge: null,           // 最新 apply 的 routes 桥接（审批队列 / 结果快照 / 编辑写回）
}
const managerView = {
  get: (tabId) => shared.manager?.get(tabId),
  state: () => shared.manager?.state() ?? [],
  get lastProfiles() { return shared.manager?.lastProfiles },
}
const bridgeView = {
  requestExecute: (...a) => shared.bridge?.requestExecute(...a),
  requestApproval: (...a) => shared.bridge?.requestApproval(...a),
  pushEditorWrite: (...a) => shared.bridge?.pushEditorWrite(...a),
  resultSnapshot: (...a) => shared.bridge?.resultSnapshot(...a),
  pushResult: (...a) => shared.bridge?.pushResult(...a),
  saveSnapshot: (...a) => shared.bridge?.saveSnapshot(...a),
  waitForFreshSync: (...a) => shared.bridge?.waitForFreshSync(...a),
}

// webServer：路由载体；connection：浏览器鉴权 fetch 通道（同 experimental-inspector）。
export const inject = ['webServer', 'connection']

export async function apply(ctx, config = {}) {
  dbg('apply 进入')
  disposeSpill()   // 清理上一宿主生命/崩溃遗留的落盘结果
  void metadataArtifacts.disposeAll()
  metadataArtifacts.startCleanup()
  await ctx.effect(async () => {
    const mgr = createConnectionManager(ctx, config)
    shared.manager = mgr
    // 编辑器状态（浏览器面板推送 → AI 工具读取），路由与工具共享（模块单例，跨 apply 保留）
    const editorStates = shared.editorStates
    const tabMeta = shared.tabMeta
    const disposers = []
    const routes = registerRoutes(ctx, shared.manager, editorStates, tabMeta, access, secretStore)
    shared.bridge = routes.bridge
    disposers.push(routes.dispose)
    dbg('路由注册完成')
    // tools 服务晚到也能挂上（不硬注入——无 agent 的 profile 里面板照常可用）。
    const toolScope = ctx.inject(['tools'], (tctx) => {
      dbg('inject(tools) 回调进入')
      try {
        const off = registerTools(tctx, managerView, editorStates, bridgeView, tabMeta, access)
        dbg('工具注册调用完成')
        return () => off?.()
      } catch (e) {
        dbg(`工具注册抛错: ${e.stack ?? e}`)
        throw e
      }
    })
    disposers.push(() => toolScope?.dispose?.())
    ctx.logger?.info?.('dsh-db-plugin: SQL 工作台宿主已就绪（/api/db/*）')
    dbg('apply 完成')
    return () => {
      for (const d of disposers) {
        try { d?.() } catch { /* 逐项善后互不阻塞 */ }
      }
      if (shared.manager === /* 本次 apply 的实例 */ mgr) shared.manager = null
      mgr.disposeAll()
      disposeSpill()   // 卸载时清掉落盘结果目录
      metadataArtifacts.stopCleanup()
      void metadataArtifacts.disposeAll()
    }
  })
  dbg('effect 已挂')
}
