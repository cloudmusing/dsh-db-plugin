// 引擎 chunk 懒加载（P3）：平台 factory 的 require 带 async 扩展——require.async('./client.<name>.js')
// 按需拉取包内 chunk（dsh-client-modules 源码：importChunk 自动拼 rev、插 <script>、注册后物化，
// 已 spike 实证）。esbuild cjs 产物整体位于 factory(require) 作用域内，裸 require 即平台 require。
// 仅成功 memoize（失败可重试，对齐平台 loadCache 语义）；失败由调用方静默降级（无补全，不炸编辑器）。

let cached = null

/** @returns {Promise<{suggest,validate,entities,formatSql,snippetsFor}>} */
export function loadEngineService() {
  if (!cached) {
    cached = require.async('./client.engine.js').catch((e) => {
      cached = null   // 失败不缓存：下次触发重试（chunk 更新/网络恢复后可自愈）
      throw e
    })
  }
  return cached
}
