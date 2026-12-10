// Trino 对象脚本：SHOW CREATE TABLE / VIEW（服务器原生定义），三段名 catalog.schema.object。
// Trino 没有通用的 ALTER 重建语义——明确拒绝。

const q = (name) => '"' + String(name ?? '').replace(/"/g, '""') + '"'

export async function scriptObject(entry, { database, schema, name, kind, mode }) {
  const spec = { database, schema, name: String(name ?? ''), kind: String(kind ?? '') }
  if (!spec.name) throw new Error('缺少对象名。')
  const cat = String(spec.database || entry.profile?.database || '')
  const sch = String(spec.schema || entry.profile?.schema || '')
  if (!cat || !sch) throw new Error('Trino 对象脚本需要 catalog 与 schema（请在连接中填写）。')
  const what = spec.kind === 'view' ? 'VIEW' : 'TABLE'
  if (!['table', 'view'].includes(spec.kind)) throw new Error(`Trino 不支持为该类型生成脚本：${spec.kind}`)
  const full = `${q(cat)}.${q(sch)}.${q(spec.name)}`

  if (mode === 'drop') return { text: `DROP ${what} IF EXISTS ${full};` }
  if (mode === 'alter') throw new Error('Trino 不支持用 ALTER 重建定义；请用「编写为 CREATE」。')
  if (mode !== 'create') throw new Error(`Trino 不支持该脚本类型：${mode}`)

  const rows = await entry.runExclusive(async () => entry.impl.queryRows(`SHOW CREATE ${what} ${full}`))
  const body = rows?.[0] ? Object.values(rows[0])[0] : null
  if (!body) throw new Error('对象没有可读取的定义（对象不存在或权限不足）。')
  return { text: String(body).trim().replace(/;\s*$/, '') + ';' }
}
