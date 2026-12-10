// 桌面端启动失败（desktop welcome: Web authentication failed）的复发防护。
// 宿主每次启动都用新的随机端口签发 dsh-auth-<sha256(host:port)> Cookie：旧 Cookie 约 30 天后才过期，
// 且名字随端口变化永不覆盖。累计约 70 个后 Cookie 请求头超过 Node http 默认 16KB 上限，宿主回
// 431 Request Header Fields Too Large，Electron 端把非 2xx 当鉴权失败，应用无法启动。
// 用法：先完全退出 DeepSeek Harness，再执行 node scripts/clear-auth-cookies.mjs
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'

const db = join(process.env.APPDATA ?? '', '@deepseek-ai', 'dsh-desktop', 'Network', 'Cookies')
const scope = "host_key IN ('127.0.0.1', 'localhost') AND name LIKE 'dsh-auth-%'"

let conn
try {
  conn = new DatabaseSync(db)
} catch (error) {
  console.error(`无法打开 ${db}（DeepSeek Harness 可能仍在运行）：${error.message}`)
  process.exit(1)
}

const backup = `${db}.bak-dsh-auth-${Date.now()}`
copyFileSync(db, backup)

const count = conn.prepare(`SELECT COUNT(*) AS n FROM cookies WHERE ${scope}`)
const before = Number(count.get().n)
conn.prepare(`DELETE FROM cookies WHERE ${scope}`).run()
const after = Number(count.get().n)
conn.close()

console.log(`已清理 dsh-auth-* Cookie：${before} → ${after}`)
console.log(`清理前备份：${backup}`)
