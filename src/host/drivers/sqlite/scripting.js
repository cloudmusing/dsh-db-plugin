// SQLite 对象脚本：定义直接取 sqlite_master.sql（服务器原生文本）。
// SQLite 的 ALTER 能力很窄（表只能改名/加列、视图不能改）——不伪造 ALTER，给明确提示。

const q = (name) => '"' + String(name ?? '').replace(/"/g, '""') + '"'

const MASTER_KIND = {
  table: 'table',
  view: 'view',
  index: 'index',
  trigger: 'trigger',
}

async function fetchDefinition(entry, spec) {
  const db = String(spec.database || spec.schema || entry.profile?.database || 'main')
  const type = MASTER_KIND[spec.kind]
  if (!type) throw new Error(`SQLite 不支持为该类型生成脚本：${spec.kind}`)
  const rows = await entry.runExclusive(async () => entry.impl.queryRows(
    `SELECT sql FROM ${q(db)}.sqlite_master WHERE type = ? AND name = ?`, [type, spec.name]))
  return { definition: rows[0]?.sql, db }
}

export async function scriptObject(entry, { database, schema, name, kind, mode }) {
  const spec = { database, schema, name: String(name ?? ''), kind: String(kind ?? '') }
  if (!spec.name) throw new Error('缺少对象名。')
  const db = String(spec.database || spec.schema || entry.profile?.database || 'main')
  const masterKind = MASTER_KIND[spec.kind]
  if (!masterKind) throw new Error(`SQLite 不支持为该类型生成脚本：${spec.kind}`)
  const full = `${q(db)}.${q(spec.name)}`

  if (mode === 'drop') {
    return { text: `DROP ${masterKind.toUpperCase()} IF EXISTS ${full};` }
  }
  if (mode === 'alter') {
    throw new Error(spec.kind === 'table'
      ? 'SQLite 不支持用 ALTER 重建表脚本（仅支持 RENAME/ADD COLUMN）；请用「编写为 CREATE」。'
      : `SQLite 不支持 ALTER ${masterKind.toUpperCase()}；请用「编写为 CREATE」。`)
  }
  if (mode !== 'create') throw new Error(`SQLite 不支持该脚本类型：${mode}`)

  const { definition } = await fetchDefinition(entry, spec)
  if (!definition) throw new Error('对象没有可读取的定义（自动对象或已被删除）。')
  return { text: String(definition).trim().replace(/;\s*$/, '') + ';' }
}
