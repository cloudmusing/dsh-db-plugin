// ClickHouse 对象脚本：system.tables.create_table_query 即服务器原生定义。
// ClickHouse 的 ALTER 不适用"重建定义"语义，明确拒绝而不是伪造。

const q = (name) => '`' + String(name ?? '').replace(/`/g, '``') + '`'

export async function scriptObject(entry, { database, schema, name, kind, mode }) {
  const spec = { database, schema, name: String(name ?? ''), kind: String(kind ?? '') }
  if (!spec.name) throw new Error('缺少对象名。')
  const db = String(spec.database || spec.schema || entry.profile?.database || 'default')
  const what = spec.kind === 'view' ? 'VIEW' : 'TABLE'
  if (!['table', 'view'].includes(spec.kind)) throw new Error(`ClickHouse 不支持为该类型生成脚本：${spec.kind}`)
  const full = `${q(db)}.${q(spec.name)}`

  if (mode === 'drop') return { text: `DROP ${what} IF EXISTS ${full};` }
  if (mode === 'alter') throw new Error('ClickHouse 不支持用 ALTER 重建定义；请用「编写为 CREATE」。')
  if (mode !== 'create') throw new Error(`ClickHouse 不支持该脚本类型：${mode}`)

  const rows = await entry.runExclusive(async () => entry.impl.queryRows(
    `SELECT create_table_query FROM system.tables WHERE database = ? AND name = ?`, [db, spec.name]))
  const body = rows?.[0]?.create_table_query
  if (!body) throw new Error('对象没有可读取的定义（对象不存在或权限不足）。')
  return { text: String(body).trim().replace(/;\s*$/, '') + ';' }
}
