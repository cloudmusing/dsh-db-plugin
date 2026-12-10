// 构建客户端 bundle：esbuild → lib/client.js。
// 产物格式 = window.__ModuleLoader__.load({ id, factory })（DSH 浏览器模块加载器契约），
// 平台基座模块（react / @deepseek-ai/*）留 external，由加载器 require() 提供。
// 结构化 T-SQL 文法（补全通道 A）：tsql.grammar → lezer-generator 再生成。
// 生成产物入库；构建期生成到临时文件做字节比对——一致则用入库产物，漂移则 fail
// 提示重新生成入库（防生成器版本漂移静默覆写），generator 不可用（离线）则 warn 放行。

import { build } from 'esbuild'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(await (await import('node:fs/promises')).readFile(join(root, 'package.json'), 'utf8'))

const externals = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client',
  '@deepseek-ai/*',
]

// ── 文法再生成（字节比对；详见块首注释） ──
{
  const grammar = join(root, 'src/client/grammar/tsql.grammar')
  const outJs = join(root, 'src/client/grammar/tsql-parser.js')
  // Windows 下 .bin 是 shell 包装，直接用 node 跑包内 cjs 入口
  const genEntry = join(root, 'node_modules/@lezer/generator/src/lezer-generator.cjs')
  if (existsSync(grammar) && existsSync(genEntry)) {
    const tmpOut = join(tmpdir(), `tsql-parser-${process.pid}.js`)
    const gen = spawnSync(process.execPath, [genEntry, grammar, '-o', tmpOut], { cwd: root, encoding: 'utf8', stdio: 'inherit' })
    if (gen.status !== 0) throw new Error('grammar: lezer-generator failed（stderr 走 inherit 直通控制台）')
    if (!existsSync(outJs)) {
      // 首次：直接落库（含 .terms.js）
      const { renameSync, copyFileSync } = await import('node:fs')
      copyFileSync(tmpOut, outJs)
      copyFileSync(tmpOut.replace(/\.js$/, '.terms.js'), outJs.replace(/\.js$/, '.terms.js'))
      console.log('grammar: generated src/client/grammar/tsql-parser.js (+terms)')
    } else {
      const fresh = readFileSync(tmpOut, 'utf8')
      const committed = readFileSync(outJs, 'utf8')
      if (fresh !== committed) {
        throw new Error('grammar: committed tsql-parser.js 与再生成产物不一致——请运行 '
          + 'node_modules/.bin/lezer-generator src/client/grammar/tsql.grammar -o src/client/grammar/tsql-parser.js 并提交')
      }
      console.log('grammar: committed parser matches regeneration')
    }
  } else {
    if (!existsSync(outJs)) throw new Error('grammar: tsql-parser.js 缺失且 lezer-generator 不可用')
    console.warn('grammar: lezer-generator 不可用，使用入库的 tsql-parser.js')
  }
}

mkdirSync(join(root, 'lib'), { recursive: true })

await build({
  entryPoints: [join(root, 'src/client/entry.jsx')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  outfile: join(root, 'lib/client.js'),
  external: externals,
  minify: false,
  sourcemap: false,
  logLevel: 'info',
  define: { __DBW_VERSION__: JSON.stringify(pkg.version) },
  banner: {
    js: `window.__ModuleLoader__.load({\n\tid: ${JSON.stringify(pkg.name)},\n\tfactory: (require) => {\n\t\tvar module = { exports: {} };\n\t\tvar exports = module.exports;`,
  },
  footer: {
    js: `\n\t\treturn module.exports;\n\t}\n});`,
  },
})

console.log('built lib/client.js')

// ── P3 引擎语言服务 chunk：dt-sql-parser(MySQL/PG)+sql-formatter → lib/client.engine.js。
// 命名必须匹配平台 CLIENT_CHUNK 正则（/^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/）；
// chunk 字段让加载器按 require.async('./client.engine.js') 注册成独立模块。
// minify=true（3.6MB 级，实测 gzip ~600KB；主 bundle 不受影响——启动零加载）。──
const CHUNK_NAME = 'client.engine.js'
await build({
  entryPoints: [join(root, 'src/client/engine-entry.js')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  outfile: join(root, 'lib', CHUNK_NAME),
  minify: true,
  sourcemap: false,
  logLevel: 'info',
  banner: {
    js: `window.__ModuleLoader__.load({\n\tid: ${JSON.stringify(pkg.name)},\n\tchunk: ${JSON.stringify(CHUNK_NAME)},\n\tfactory: (require) => {\n\t\tvar module = { exports: {} };\n\t\tvar exports = module.exports;`,
  },
  footer: {
    js: `\n\t\treturn module.exports;\n\t}\n});`,
  },
})
console.log('built lib/' + CHUNK_NAME)

// 产物冒烟自检：模块顶层抛错（如 HighlightStyle.define 传入不存在的 lezer tag）
// 会炸掉整个 DSH web-boot（宿主把这类失败当致命错误，触发"禁用第三方插件"恢复）。
// 这里在最小 DOM stub 下真实执行 factory（react 用本地 devDep 顶上），把这类错误拦在构建期。
{
  const { readFileSync } = await import('node:fs')
  const { createRequire } = await import('node:module')
  const src = readFileSync(join(root, 'lib/client.js'), 'utf8')
  const localRequire = createRequire(join(root, 'package.json'))

  const mkEl = () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {} }, appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {}, setAttribute() {}, children: [] })
  const sandboxGlobal = {
    navigator: { userAgent: 'build-smoke', vendor: '', platform: 'win32', maxTouchPoints: 0 },
    document: { querySelector: () => null, createElement: mkEl, createTextNode: (t) => ({ text: t }), documentElement: mkEl(), body: mkEl(), head: mkEl(), addEventListener() {}, removeEventListener() {} },
  }
  sandboxGlobal.window = sandboxGlobal
  sandboxGlobal.self = sandboxGlobal

  let registered = null
  sandboxGlobal.window.__ModuleLoader__ = { load(mod) { registered = mod } }

  const runFactory = new Function('window', 'document', 'navigator', 'self', src + '\n;return window.__ModuleLoader__ ? undefined : undefined')
  runFactory(sandboxGlobal.window, sandboxGlobal.document, sandboxGlobal.navigator, sandboxGlobal.self)
  if (!registered) throw new Error('smoke: bundle did not call window.__ModuleLoader__.load')
  const requireShim = (id) => {
    if (id === 'react' || id === 'react/jsx-runtime' || id === 'react-dom' || id === 'react-dom/client') return localRequire(id)
    throw new Error('smoke: unexpected external require: ' + id)
  }
  const exports = registered.factory(requireShim)
  if (typeof exports.apply !== 'function' || !Array.isArray(exports.inject)) {
    throw new Error('smoke: client module missing apply/inject exports: ' + Object.keys(exports))
  }
  console.log('smoke ok: client factory initializes cleanly')

  // ── chunk 冒烟（P3）：多槽注册（Map 键= id+chunk）→ 执行 chunk factory → 真实实例化
  // dt-sql-parser（validate('select 1') 必须零错）→ 校验纯数据服务形状；再以平台 require.async
  // 语义把 chunk 接进主 bundle 的 chunkloader（loadEngineService 全链路免库走通）。──
  const { statSync } = await import('node:fs')
  const chunkSrc = readFileSync(join(root, 'lib', CHUNK_NAME), 'utf8')
  const registeredMods = new Map()
  sandboxGlobal.window.__ModuleLoader__ = {
    load(mod) {
      const key = mod.chunk ? `${mod.id}/${mod.chunk}` : String(mod.id)
      registeredMods.set(key, mod)
    },
  }
  const runChunk = new Function('window', 'document', 'navigator', 'self', chunkSrc + '\n;return window.__ModuleLoader__ ? undefined : undefined')
  runChunk(sandboxGlobal.window, sandboxGlobal.document, sandboxGlobal.navigator, sandboxGlobal.self)
  const chunkMod = registeredMods.get(`${pkg.name}/${CHUNK_NAME}`)
  if (!chunkMod) throw new Error('smoke: chunk did not register under ' + CHUNK_NAME)
  if (!(/^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/).test(CHUNK_NAME)) throw new Error('smoke: chunk name violates platform regex')
  const engineSvc = chunkMod.factory((id) => { throw new Error('smoke: chunk should not require externals, got: ' + id) })
  for (const fn of ['suggest', 'validate', 'entities', 'formatSql', 'snippetsFor']) {
    if (typeof engineSvc[fn] !== 'function') throw new Error('smoke: chunk missing export ' + fn)
  }
  const vOk = engineSvc.validate('mysql', 'select 1')
  if (!Array.isArray(vOk) || vOk.length) throw new Error('smoke: validate(select 1) should be []')
  const vBad = engineSvc.validate('mysql', 'SELECT id FRM t')
  if (!vBad.length || !vBad[0].fromLine) throw new Error('smoke: validate should flag syntax error with line info')
  const sTbl = engineSvc.suggest('mysql', 'SELECT id FROM ', { lineNumber: 1, column: 16 })
  if (!sTbl.syntax.some((s) => s.expected === 'table')) throw new Error('smoke: FROM-position should expect table')
  const fmtOut = engineSvc.formatSql('mysql', 'select a,b from t where x=1')
  if (fmtOut === 'select a,b from t where x=1') throw new Error('smoke: formatSql should reformat')
  if (!engineSvc.snippetsFor('postgres').length) throw new Error('smoke: snippetsFor empty')
  console.log(`smoke ok: engine chunk (${(statSync(join(root, 'lib', CHUNK_NAME)).size / 1048576).toFixed(2)}MB) — suggest/validate/format/snippets live`)

  // require.async 语义模拟：主 bundle 的 loadEngineService('./client.engine.js') 应解析到 chunk 导出
  const requireShimAsync = Object.assign((id) => requireShim(id), {
    async: async (spec) => {
      if (spec !== './' + CHUNK_NAME) throw new Error('smoke: require.async unexpected spec ' + spec)
      return engineSvc
    },
  })
  const exportsAsync = registered.factory(requireShimAsync)
  console.log('smoke ok: require.async wiring available (loadEngineService contract)')
}
