// spike HTTP 伺服：复刻平台路由形状。
//   /plugins/??<pkg>/client.js&rev=<rev>   —— combo 主 bundle（平台启动注入的 URL 形状）
//   /plugins/<pkg>/client.engine.js?rev=…  —— 包内 chunk 按需路由
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x')
    // combo 形状的 ?? 段会被 URL 解析进 search——用 pathname+search 还原原始路径
    const raw = decodeURIComponent(u.pathname + u.search)
    let path = raw
    if (raw.startsWith('/plugins/??')) {
      // combo：/plugins/??<id>/client.js[,<id2>/client.js]&rev=xxx → 取第一项
      const [idfile] = raw.slice('/plugins/??'.length).split('&')
      path = '/plugins/' + idfile
    }
    if (path === '/' || path === '/page.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(await readFile(join(root, 'page.html')))
    }
    if (path.startsWith('/plugins/dsh-db-plugin/')) {
      // 文件分支：取重建路径的包内段，剥掉可能残留的 ?rev 查询段
      const f = path.slice('/plugins/dsh-db-plugin/'.length).split('?')[0]
      if (!/^client(\.[A-Za-z0-9][A-Za-z0-9._-]*)?\.js$/.test(f)) { res.writeHead(404); return res.end('no such chunk') }
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
      return res.end(await readFile(join(root, 'public', f)))
    }
    res.writeHead(404); res.end('not found')
  } catch (e) {
    res.writeHead(500); res.end(String(e && e.message || e))
  }
}).listen(8641, '127.0.0.1', () => console.log('spike server on http://127.0.0.1:8641/'))
