import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function appDir() {
  const dir = join(homedir(), '.dsh-db-plugin')
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }) } catch { /* 写入时再报错 */ }
  return dir
}
