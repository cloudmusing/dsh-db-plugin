// spike 构建：主 bundle + 引擎 chunk，双产物均为平台 factory 契约（cjs + banner/footer）。
// 引擎 chunk 与主 bundle 唯一差别：load() 注册多带 chunk: "client.engine.js" 字段。
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = dirname(fileURLToPath(import.meta.url))
const projReq = createRequire('D:/Projects/dsh-db-plugin/package.json')
const { build } = projReq('esbuild')

const banner = (extra = '') =>
  `window.__ModuleLoader__.load({\n\tid: "dsh-db-plugin",${extra}\n\tfactory: (require) => {\n\t\tvar module = { exports: {} };\n\t\tvar exports = module.exports;`
const footer = `\n\t\treturn module.exports;\n\t}\n});`

await build({
  entryPoints: [join(root, 'main-entry.js')],
  bundle: true, format: 'cjs', platform: 'browser', minify: false,
  outfile: join(root, 'public', 'client.js'),
  banner: { js: banner() },
  footer: { js: footer },
})
console.log('built public/client.js')

await build({
  entryPoints: [join(root, 'engine-entry.js')],
  bundle: true, format: 'cjs', platform: 'browser', minify: false,
  outfile: join(root, 'public', 'client.engine.js'),
  banner: { js: banner('\n\tchunk: "client.engine.js",') },
  footer: { js: footer },
})
console.log('built public/client.engine.js')
