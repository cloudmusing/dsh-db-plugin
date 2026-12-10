// 连接档案的稳定身份（uid）与连接目标指纹。
// uid：首次保存时生成，绑定加密密码与 AI 访问授权，永不复用。
// targetHash：与宿主 src/host/access.js 的 targetHashOf 同口径（不含库/架构），
// 只用于设置面板提示「目标已变更」；服务端永远以自己计算的指纹为准。

export const UID_RE = /^[A-Za-z0-9_-]{8,64}$/

export function newUid() {
  try {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
  }
}

export function ensureUid(profile) {
  return UID_RE.test(String(profile?.uid ?? '')) ? profile.uid : newUid()
}

export function profileTarget(p) {
  return {
    engine: p?.engine ?? 'mssql',
    server: p?.server,
    filePath: p?.filePath,
    port: p?.port,
    authType: p?.authType,
    user: p?.user,
    domain: p?.domain,
    connectString: p?.connectString,
  }
}

export async function targetHashOf(profile) {
  const t = profileTarget(profile)
  const engine = String(t.engine ?? 'mssql').toLowerCase().trim()
  const server = String(t.filePath ?? t.server ?? '').trim().toLowerCase()
  const port = t.port == null || t.port === '' ? '' : String(Number(t.port) || t.port)
  const auth = String(t.authType ?? '').toLowerCase().trim()
  const user = String(t.user ?? '').trim()
  const domain = String(t.domain ?? '').trim().toLowerCase()
  const cs = String(t.connectString ?? '')
  const data = new TextEncoder().encode([engine, server, port, auth, user, domain, cs].join('\u0000'))
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16)
}
