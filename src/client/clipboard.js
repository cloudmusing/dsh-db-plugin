// 剪贴板读写：优先异步 Clipboard API，权限受限时退回 execCommand（Electron 宿主任一可用）。

export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return
    }
  } catch { /* 无权限时退回 execCommand */ }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.left = '-9999px'
  ta.style.top = '0'
  document.body.appendChild(ta)
  ta.select()
  try {
    if (!document.execCommand('copy')) throw new Error('浏览器拒绝了剪贴板写入。')
  } finally {
    ta.remove()
  }
}

/** 读取剪贴板：null=读取失败（权限/环境不支持），''=剪贴板为空。 */
export async function readClipboardText() {
  try {
    if (navigator.clipboard?.readText) return await navigator.clipboard.readText()
  } catch { /* 无权限时退回 execCommand */ }
  const ta = document.createElement('textarea')
  ta.style.position = 'fixed'
  ta.style.left = '-9999px'
  ta.style.top = '0'
  document.body.appendChild(ta)
  ta.focus()
  try {
    return document.execCommand('paste') ? ta.value : null
  } catch {
    return null
  } finally {
    ta.remove()
  }
}
