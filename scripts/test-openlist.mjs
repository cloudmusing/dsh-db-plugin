// 「打开 SQL 文件」目录列表：只列 .sql（大小写不敏感、跳过同名目录），mtime 新→旧，错误可读。
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listSqlFiles } from '../src/host/files.js'

const dir = await mkdtemp(join(tmpdir(), 'dbw-openlist-'))
try {
  await writeFile(join(dir, 'a.sql'), 'select 1')
  await writeFile(join(dir, 'B.SQL'), 'select 2')
  await writeFile(join(dir, 'note.txt'), 'x')
  await mkdir(join(dir, 'folder.sql'))   // 目录即使叫 .sql 也不列
  await utimes(join(dir, 'a.sql'), new Date(1_700_000_000_000), new Date(1_700_000_000_000))

  const r = await listSqlFiles(dir)
  assert.equal(r.dir, dir)
  assert.deepEqual(r.files.map((f) => f.name), ['B.SQL', 'a.sql'])   // mtime 倒序
  assert.equal(r.truncated, false)
  const b = r.files.find((f) => f.name === 'B.SQL')
  assert.ok(b.path.endsWith('B.SQL'))
  assert.equal(b.size, 8)

  await assert.rejects(() => listSqlFiles(join(dir, 'nope')), /文件夹不存在/)
  await assert.rejects(() => listSqlFiles(join(dir, 'a.sql')), /路径不是文件夹/)
  await assert.rejects(() => listSqlFiles(''), /缺少文件夹/)
} finally {
  await rm(dir, { recursive: true, force: true })
}

console.log('test-openlist: ok')
