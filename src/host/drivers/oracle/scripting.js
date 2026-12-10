// Oracle 对象脚本：DBMS_METADATA.GET_DDL 取服务器原生定义（TABLE/VIEW/PROCEDURE/FUNCTION）。
// GET_DDL 对 PL/SQL 对象通常已带 CREATE OR REPLACE；表没有通用 ALTER 重建，明确拒绝。

import { listParameters, listRoutineOverloads } from './catalog.js'

const q = (name) => '"' + String(name ?? '').replace(/"/g, '""') + '"'

const DDL_TYPE = { table: 'TABLE', view: 'VIEW', proc: 'PROCEDURE', func: 'FUNCTION' }
const DROP_TYPE = { table: 'TABLE', view: 'VIEW', proc: 'PROCEDURE', func: 'FUNCTION' }

function ownerOf(entry, spec) {
  const owner = spec.schema || spec.database || entry.profile?.schema
  return owner ? String(owner) : String(entry.profile?.user ?? '').toUpperCase()
}

export async function scriptObject(entry, { database, schema, name, kind, mode }) {
  const spec = { database, schema, name: String(name ?? ''), kind: String(kind ?? '') }
  if (!spec.name) throw new Error('缺少对象名。')
  const owner = ownerOf(entry, spec)
  const ddlType = DDL_TYPE[spec.kind]
  if (!ddlType) throw new Error(`Oracle 不支持为该类型生成脚本：${spec.kind}`)
  const full = `${q(owner)}.${q(spec.name)}`

  if (mode === 'drop') return { text: `DROP ${DROP_TYPE[spec.kind]} ${full};` }
  if (mode === 'execute') {
    if (spec.kind !== 'proc' && spec.kind !== 'func') throw new Error('只有过程/函数支持 EXECUTE 脚本。')
    const params = await listParameters(entry, owner, spec.name, owner, spec.kind)
    const args = (params ?? []).filter((p) => p.ret !== 'RET')
    const notes = args.map((p) => `--   ${p.name ?? ''} ${p.type ?? ''} = NULL`)
    const call = args.map(() => 'NULL').join(', ')
    const head = notes.length ? `-- 参数：\n${notes.join('\n')}\n` : ''
    if (spec.kind === 'proc') return { text: `${head}BEGIN\n  ${full}(${call});\nEND;` }
    return { text: `${head}SELECT ${full}(${call}) FROM dual;` }
  }

  if (mode === 'alter' && spec.kind === 'table') {
    throw new Error('Oracle 表没有通用的 ALTER 重建脚本；请用「编写为 CREATE」或手写 ALTER TABLE。')
  }
  if (mode !== 'create' && mode !== 'alter') throw new Error(`Oracle 不支持该脚本类型：${mode}`)

  if (spec.kind === 'proc' || spec.kind === 'func') {
    const count = await listRoutineOverloads(entry, owner, spec.name, owner, spec.kind)
    if (count !== 1) {
      const error = new Error(count ? '同名例程存在多个重载，拒绝猜测定义。' : '例程不存在或类型不匹配。')
      error.code = count ? 'overloaded-routine' : 'not-found'
      throw error
    }
  }

  const rows = await entry.runExclusive(async () => entry.impl.queryRows(
    `SELECT DBMS_METADATA.GET_DDL(:1, :2, :3) AS ddl FROM dual`,
    [ddlType, spec.name, owner]))
  let body = rows?.[0]?.ddl
  if (!body) throw new Error('对象没有可读取的定义（对象不存在或权限不足）。')
  body = String(body).trim().replace(/;\s*$/, '') + ';'
  if (mode === 'alter') {
    if (!/^\s*CREATE\s+OR\s+REPLACE/i.test(body)) body = body.replace(/^\s*CREATE\s+/i, 'CREATE OR REPLACE ')
  }
  return { text: body }
}
