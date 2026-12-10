// readable-stream 就地补丁（v0.3.1，接替原 postinstall scripts/patch-readable-stream.mjs——
// postinstall 依赖 scripts/，而 files 白名单不含 scripts/，tarball 安装必炸 MODULE_NOT_FOUND）。
//
// 背景：readable-stream（mssql → tedious 传递依赖）用 require('process/') /
// require('string_decoder/') 这类带斜杠的老式写法引用内置模块；DSH 宿主的 CJS 钩子（dsh-hmr）
// 不放行这种名字，进入 dsh-app-boot 的包重定位路由后 require.resolve.paths() 对内置模块名
// 返回 null，路由未兜底直接崩溃（readable-stream 4.8.0 实测两处：
//   lib/internal/shims/process.js     → require('process/')
//   lib/internal/streams/readable.js  → require('string_decoder/') ）。
//
// 做法：SQL Server 驱动首次 require('mssql') 前调用本模块，把两处改写为等价 node: 前缀。
//   - 幂等：已补丁 / 文件缺失 / 版本漂移一律静默跳过；每进程只跑一次。
//   - 写临时文件再 rename：断开 pnpm store 的硬链接，不改坏共享 store（实测硬链接数 2→1）。
//   - 失败只记日志，绝不抛错——MySQL/PG 等其他引擎不受影响；本补丁失效时 SQL Server 建连
//     才会撞原崩溃（createRequire.resolve.paths），报错文案已指向重装插件。

import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'

let done = false

const TARGETS = [
  {
    rel: 'lib/internal/shims/process.js',
    from: "require('process/')",
    to: "require('node:process')",
  },
  {
    rel: 'lib/internal/streams/readable.js',
    from: "require('string_decoder/')",
    to: "require('node:string_decoder')",
  },
]

/** 就地补丁（幂等，单进程一次）。返回 {patched: string[]}，仅供测试/日志；异常不外抛。 */
export function patchReadableStream() {
  if (done) return { patched: [] }
  done = true
  const patched = []
  try {
    const rsDir = locateReadableStream()
    if (!rsDir) return { patched }
    for (const { rel, from, to } of TARGETS) {
      const file = join(rsDir, rel)
      let src
      try {
        src = readFileSync(file, 'utf8')
      } catch {
        continue // 版本漂移/文件缺失：跳过（现代版本已用 node: 前缀）
      }
      if (!src.includes(from)) continue // 已补丁或其他写法：跳过
      const tmp = `${file}.${process.pid}.patch-tmp`
      writeFileSync(tmp, src.split(from).join(to), 'utf8')
      renameSync(tmp, file) // 同目录原子替换，断开 store 硬链接
      patched.push(rel)
      try {
        console.info(`[dsh-db-plugin] readable-stream 补丁：${basename(file)} 的 ${from} → ${to}`)
      } catch { /* ignore */ }
    }
  } catch (e) {
    try {
      console.warn(`[dsh-db-plugin] readable-stream 补丁跳过（不影响其他引擎；若 SQL Server 建连报 `
        + `createRequire.resolve.paths，请重装本插件）: ${e?.message ?? e}`)
    } catch { /* ignore */ }
  }
  return { patched }
}

/** 定位安装的 readable-stream 包目录：先按宿主常规解析，再沿 mssql → tedious 依赖链
 *  （pnpm 严格布局下 readable-stream 只在 tedious 的依赖作用域可达）。找不到返回 null。 */
function locateReadableStream() {
  const require = createRequire(import.meta.url)
  const candidates = []
  try {
    candidates.push(dirname(require.resolve('readable-stream/package.json')))
  } catch { /* 非 hoisted 布局不可达，走依赖链 */ }
  try {
    const mssqlDir = dirname(require.resolve('mssql/package.json'))
    try {
      candidates.push(dirname(require.resolve('readable-stream/package.json', { paths: [mssqlDir] })))
    } catch { /* mssql 未直连 readable-stream */ }
    const tediousDir = dirname(require.resolve('tedious/package.json', { paths: [mssqlDir] }))
    candidates.push(dirname(require.resolve('readable-stream/package.json', { paths: [tediousDir] })))
  } catch { /* mssql/tedious 未安装：跳过 */ }
  for (const dir of candidates) {
    try {
      const pkg = readFileSync(join(dir, 'package.json'), 'utf8')
      if (pkg.includes('"name": "readable-stream"')) return dir
    } catch { /* 下一个候选 */ }
  }
  return null
}
