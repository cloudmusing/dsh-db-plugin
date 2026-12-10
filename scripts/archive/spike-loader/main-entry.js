// 主 bundle 入口：模拟插件客户端。重引擎不进主包；apply() 内经
// require.async('./client.engine.js') 按需加载（平台 factory 的 require 带 async 扩展）。
const state = { engine: null, error: null }

export const inject = []

export async function apply() {
  try {
    const engine = await require.async('./client.engine.js')
    state.engine = engine
  } catch (e) {
    state.error = String((e && e.message) || e)
  }
  return () => {}
}

export function report() { return state }
