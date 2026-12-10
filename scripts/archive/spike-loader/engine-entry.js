// 引擎 chunk 入口：模拟 dt-sql-parser 这类 MB 级重型依赖的宿主模块。
// 产物命名必须匹配平台 CLIENT_CHUNK 规则：client.<name>.js（这里 → client.engine.js）。
export const engineName = 'spike-engine'
export function parse(sql) { return { ok: true, sql: String(sql).toUpperCase() } }
