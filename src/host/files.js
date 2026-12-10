// 脚本文件列表：「打开 SQL 文件」对话框用。只列 .sql（大小写不敏感），按修改时间新→旧。
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_FILES = 500

export async function listSqlFiles(dir) {
  const root = String(dir ?? '').trim()
  if (!root) throw new Error('缺少文件夹。')
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (e) {
    if (e?.code === 'ENOENT') throw new Error('文件夹不存在。')
    if (e?.code === 'ENOTDIR') throw new Error('路径不是文件夹。')
    throw e
  }
  const files = []
  for (const e of entries) {
    if (!e.isFile() || !/\.sql$/i.test(e.name)) continue
    const full = join(root, e.name)
    let st
    try { st = await stat(full) } catch { continue }   // 扫描途中被删/无权限的单文件跳过
    files.push({ name: e.name, path: full, size: st.size, mtime: st.mtimeMs })
  }
  files.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name))
  return { dir: root, files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES }
}
