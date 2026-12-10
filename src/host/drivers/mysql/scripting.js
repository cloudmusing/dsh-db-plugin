// MySQL 对象脚本生成（对齐 VS Code MSSQL 的 Script as Create/Alter/Drop/Execute 语义）：
// 定义直接取 SHOW CREATE TABLE/VIEW/PROCEDURE/FUNCTION（服务器原生口径，免拼装）；
// DEFINER/ALGORITHM/SQL SECURITY 前缀剥掉（脚本可移植，对齐 vscode-mysql 习惯）。
// 两段名 `db`.`object`（MySQL 无架构层，schema 段即库名）；不生成 DELIMITER（宿主整批发）。

import { listParameters } from './catalog.js'

const q = (n) => '`' + String(n).replace(/`/g, '``') + '`'

function fullNameOf({ database, schema, name }, profileDatabase) {
  const db = String(database || schema || profileDatabase || '')
  return `${q(db)}.${q(name)}`
}

async function queryRows(entry, sql) {
  return entry.runExclusive(async () => entry.impl.queryRows(sql))
}

// SHOW CREATE PROCEDURE 正文形如 "CREATE DEFINER=`root`@`%` PROCEDURE `db`.`p` ..."——剥 DEFINER 段
function stripDefiner(text) {
  return String(text).replace(/^(CREATE\s+)DEFINER\s*=\s*(?:`[^`]*`|"[^"]*"|\S+)@(?:`[^`]*`|"[^"]*"|\S+)\s+/i, '$1')
}

// SHOW CREATE VIEW 正文形如 "CREATE ALGORITHM=UNDEFINED DEFINER=`u`@`%` SQL SECURITY DEFINER VIEW ..."——
// 剥到只剩 CREATE VIEW（ALGORITHM/SECURITY 按需用户自行补）
function stripViewPrefix(text) {
  return String(text).replace(
    /^CREATE\s+(?:ALGORITHM\s*=\s*\S+\s+)?(?:DEFINER\s*=\s*(?:`[^`]*`|"[^"]*"|\S+)@(?:`[^`]*`|"[^"]*"|\S+)\s+)?(?:SQL\s+SECURITY\s+\S+\s+)?VIEW\b/i,
    'CREATE VIEW',
  )
}

function toAlter(definition, kind) {
  // MySQL：视图/过程/函数都支持 ALTER（ALTER VIEW/PROCEDURE/FUNCTION 保留原定义语义）
  const text = String(definition)
  if (/^\s*CREATE\s+/i.test(text)) return text.replace(/^\s*CREATE\s+/i, `ALTER `)
  void kind
  return text.replace(/\bCREATE\s+/i, 'ALTER ')
}

const DROP_KIND = { view: 'VIEW', proc: 'PROCEDURE', func: 'FUNCTION', tvf: 'FUNCTION' }

/** EXECUTE 模板：参数注释清单（information_schema.PARAMETERS）+ CALL/SELECT 调用。 */
async function scriptExecute(entry, spec, full) {
  const params = await listParameters(entry, spec.schema, spec.name, spec.database)
  const args = params.filter((p) => p.ret !== 'RET')
  const lines = args.map((p) => `--   ${p.name} ${p.type} = NULL`)
  const placeholders = args.map(() => '?').join(', ')
  const head = `${lines.length ? `-- 参数：\n${lines.join('\n')}\n` : ''}`
  if (spec.kind === 'proc') return `${head}CALL ${full}(${placeholders});`
  return `${head}SELECT ${full}(${placeholders});`
}

/** 按对象类型生成脚本文本。mode: create | alter | drop | execute。 */
export async function scriptObject(entry, { database, schema, name, kind, mode }) {
  const spec = { database, schema, name: String(name ?? ''), kind: String(kind ?? '') }
  if (!spec.name) throw new Error('缺少对象名。')
  const full = fullNameOf(spec, entry.profile?.database)

  if (spec.kind === 'table') {
    if (mode === 'drop') return { text: `DROP TABLE ${full};` }
    if (mode !== 'create') throw new Error(`表不支持该脚本类型：${mode}`)   // MySQL 表无 ALTER 脚本（同 mssql 口径）
    const rows = await queryRows(entry, `SHOW CREATE TABLE ${full}`)
    const body = rows[0]?.['Create Table']
    if (!body) throw new Error('未读取到表结构（对象不存在或已被删除）。')
    return { text: `${body};` }
  }

  const kindOf = DROP_KIND[spec.kind]
  if (!kindOf) throw new Error(`不支持为该类型生成脚本：${spec.kind}`)

  if (mode === 'drop') return { text: `DROP ${kindOf} IF EXISTS ${full};` }
  if (mode === 'execute') {
    if (spec.kind !== 'proc' && spec.kind !== 'func') throw new Error('只有存储过程/函数支持 EXECUTE 脚本。')
    return { text: await scriptExecute(entry, spec, full) }
  }

  const what = spec.kind === 'view' ? 'VIEW' : kindOf
  const rows = await queryRows(entry, `SHOW CREATE ${what} ${full}`)
  const raw = rows[0]?.[`Create ${what.charAt(0)}${what.slice(1).toLowerCase()}`]
    ?? rows[0]?.[`Create ${what}`]
  if (!raw) throw new Error('对象没有可读取的定义（权限不足或已被删除）。')
  const body = spec.kind === 'view' ? stripViewPrefix(raw) : stripDefiner(raw)
  return { text: mode === 'alter' ? toAlter(body) : body }
}
