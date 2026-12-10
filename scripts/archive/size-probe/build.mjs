import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'
const root = dirname(fileURLToPath(import.meta.url))
const projReq = createRequire('D:/Projects/dsh-db-plugin/package.json')
const { build } = projReq('esbuild')
const { statSync } = await import('node:fs')
for (const name of ['entry-barrel.mjs', 'entry-deep.mjs']) {
  const out = join(root, name.replace('.mjs', '.out.js'))
  await build({ entryPoints: [join(root, name)], bundle: true, minify: true, format: 'esm',
    platform: 'browser', outfile: out, logLevel: 'warning' })
  const raw = statSync(out).size
  const gz = gzipSync(await (await import('node:fs/promises')).readFile(out)).length
  console.log(`${name}: raw=${(raw/1048576).toFixed(2)}MB  gzip=${(gz/1024).toFixed(0)}KB`)
}
