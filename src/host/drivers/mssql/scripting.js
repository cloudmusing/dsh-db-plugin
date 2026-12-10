// 对象脚本生成（对齐 VS Code MSSQL 的 Script as Create/Alter/Drop/Execute）：
// 表 DDL 由 sys.columns / 标识 / 计算列 / 默认值 / 主键拼装；视图/过程/函数取 sys.sql_modules 定义。
// 全部使用三段名（[db].[schema].[object]）——不依赖浏览连接当前库，也不切库。
// 不生成 GO 批（宿主执行器不分批）。

function quoteIdent(name) {
  return `[${String(name).replace(/]/g, ']]')}]`
}

function dbQualifier(database) {
  return database ? `${quoteIdent(database)}.` : ''
}

function fullName(database, schema, name) {
  return `${dbQualifier(database)}${quoteIdent(schema)}.${quoteIdent(name)}`
}

async function queryRows(entry, sql, inputs = {}, timeoutMs = 30_000) {
  return entry.runExclusive(async () => {
    const req = await entry.request(timeoutMs)
    for (const [key, value] of Object.entries(inputs)) req.input(key, value)
    const res = await req.query(sql)
    return res.recordset ?? []
  })
}

function dataType(c) {
  const t = String(c.type_name).toLowerCase()
  const max = Number(c.max_length)
  if (t === 'varchar' || t === 'char' || t === 'varbinary' || t === 'binary') {
    return max < 0 ? `${c.type_name}(max)` : `${c.type_name}(${max})`
  }
  if (t === 'nvarchar' || t === 'nchar') {
    return max < 0 ? `${c.type_name}(max)` : `${c.type_name}(${max / 2})`
  }
  if (t === 'decimal' || t === 'numeric') return `${c.type_name}(${c.precision},${c.scale})`
  if (t === 'datetime2' || t === 'time' || t === 'datetimeoffset') return `${c.type_name}(${c.scale})`
  return c.type_name
}

const TABLE_COLUMNS_SQL = (database) => {
  const p = dbQualifier(database)
  return `
SELECT c.column_id, c.name, t.name AS type_name, c.max_length, c.precision, c.scale,
       c.is_nullable, c.is_identity, c.is_computed,
       ic.seed_value, ic.increment_value,
       dc.name AS default_name, dc.definition AS default_definition,
       cc.definition AS computed_definition, cc.is_persisted,
       pk.key_ordinal, pk.index_name AS pk_name, pk.index_type_desc AS pk_type
FROM ${p}sys.columns c
JOIN ${p}sys.types t ON t.user_type_id = c.user_type_id
LEFT JOIN ${p}sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
LEFT JOIN ${p}sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
LEFT JOIN ${p}sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
LEFT JOIN (
  SELECT ic2.object_id, ic2.column_id, ic2.key_ordinal, i.name AS index_name, i.type_desc AS index_type_desc
  FROM ${p}sys.index_columns ic2
  JOIN ${p}sys.indexes i ON i.object_id = ic2.object_id AND i.index_id = ic2.index_id
  WHERE i.is_primary_key = 1
) pk ON pk.object_id = c.object_id AND pk.column_id = c.column_id
WHERE c.object_id = OBJECT_ID(@objectName)
ORDER BY c.column_id`
}

const MODULE_SQL = (database) => {
  const p = dbQualifier(database)
  return `
SELECT m.definition, m.uses_ansi_nulls, m.uses_quoted_identifier
FROM ${p}sys.sql_modules m
JOIN ${p}sys.objects o ON o.object_id = m.object_id
WHERE o.object_id = OBJECT_ID(@objectName)`
}

const PARAMETERS_SQL = (database) => {
  const p = dbQualifier(database)
  return `
SELECT p.name, t.name AS type_name, p.max_length, p.precision, p.scale, p.is_output
FROM ${p}sys.parameters p
JOIN ${p}sys.types t ON t.user_type_id = p.user_type_id
WHERE p.object_id = OBJECT_ID(@objectName) AND p.parameter_id > 0
ORDER BY p.parameter_id`
}

function createTableText(rows, full) {
  const lines = []
  let pk = null
  for (const c of rows) {
    if (c.is_computed) {
      lines.push(`    ${quoteIdent(c.name)} AS ${c.computed_definition}${c.is_persisted ? ' PERSISTED' : ''}`)
      continue
    }
    let line = `    ${quoteIdent(c.name)} ${dataType(c)}`
    if (c.is_identity) {
      line += ` IDENTITY(${Number(c.seed_value ?? 1)},${Number(c.increment_value ?? 1)}) NOT NULL`
    } else {
      line += c.is_nullable ? ' NULL' : ' NOT NULL'
    }
    if (c.default_definition) {
      line += ` CONSTRAINT ${quoteIdent(c.default_name)} DEFAULT ${c.default_definition}`
    }
    lines.push(line)
    if (c.key_ordinal) {
      if (!pk) pk = { name: c.pk_name, type: c.pk_type, cols: [] }
      pk.cols.push({ ordinal: Number(c.key_ordinal), name: c.name })
    }
  }
  if (pk) {
    pk.cols.sort((a, b) => a.ordinal - b.ordinal)
    const kind = String(pk.type).toUpperCase() === 'CLUSTERED' ? 'CLUSTERED' : 'NONCLUSTERED'
    lines.push(`    CONSTRAINT ${quoteIdent(pk.name)} PRIMARY KEY ${kind} (${pk.cols.map((c) => quoteIdent(c.name)).join(', ')})`)
  }
  return `CREATE TABLE ${full} (\n${lines.join(',\n')}\n);`
}

async function scriptTable(entry, database, schema, name, mode) {
  const full = fullName(database, schema, name)
  if (mode === 'drop') return `DROP TABLE ${full};`
  if (mode !== 'create') throw new Error(`表不支持该脚本类型：${mode}`)
  const rows = await queryRows(entry, TABLE_COLUMNS_SQL(database), { objectName: full })
  if (!rows.length) throw new Error('未读取到表结构（对象不存在或已被删除）。')
  return createTableText(rows, full)
}

const DROP_KIND = { view: 'VIEW', proc: 'PROCEDURE', func: 'FUNCTION', tvf: 'FUNCTION' }

function toAlter(definition) {
  const text = String(definition)
  if (/^\s*CREATE\s+(?:OR\s+ALTER\s+)?/i.test(text)) return text.replace(/^\s*CREATE\s+(?:OR\s+ALTER\s+)?/i, 'ALTER ')
  return text.replace(/\bCREATE\s+(?:OR\s+ALTER\s+)?/i, 'ALTER ')
}

async function scriptModule(entry, database, schema, name, kind, mode) {
  const full = fullName(database, schema, name)
  if (mode === 'drop') {
    const kw = DROP_KIND[kind]
    if (!kw) throw new Error(`不支持该对象的 DROP 脚本：${kind}`)
    return `DROP ${kw} ${full};`
  }
  if (mode === 'execute') {
    if (kind !== 'proc') throw new Error('只有存储过程支持 EXECUTE 脚本。')
    const params = await queryRows(entry, PARAMETERS_SQL(database), { objectName: full })
    const lines = params.map((p) => `--   ${p.name} ${dataType(p)}${p.is_output ? ' OUTPUT' : ''} = NULL`)
    return `${lines.length ? `-- 参数：\n${lines.join('\n')}\n` : ''}EXECUTE ${full};`
  }
  const rows = await queryRows(entry, MODULE_SQL(database), { objectName: full })
  const row = rows[0]
  if (!row?.definition) throw new Error('对象没有可读取的定义（可能使用了 WITH ENCRYPTION）。')
  const body = mode === 'alter' ? toAlter(row.definition) : String(row.definition)
  // 不输出 SET 前缀：CREATE VIEW/PROC/FUNCTION 必须批内首语句（本执行器不分 GO 批）。
  // 原定义的会话设置仅以注释保留。
  const notes = []
  if (!row.uses_ansi_nulls) notes.push('-- 原定义: SET ANSI_NULLS OFF')
  if (!row.uses_quoted_identifier) notes.push('-- 原定义: SET QUOTED_IDENTIFIER OFF')
  return notes.length ? `${notes.join('\n')}\n${body}` : body
}

function scriptSchema(schema, mode) {
  if (mode === 'create') return `CREATE SCHEMA ${quoteIdent(schema)};`
  if (mode === 'drop') return `DROP SCHEMA ${quoteIdent(schema)};`
  throw new Error(`架构不支持该脚本类型：${mode}`)
}

/** 按对象类型生成脚本文本。mode: create | alter | drop | execute。 */
export async function scriptObject(entry, { database, schema, name, kind, mode }) {
  const db = database ? String(database) : ''
  const s = String(schema || 'dbo')
  const n = String(name)
  if (!n) throw new Error('缺少对象名。')
  switch (kind) {
    case 'table': return { text: await scriptTable(entry, db, s, n, mode) }
    case 'view':
    case 'proc':
    case 'func':
    case 'tvf': return { text: await scriptModule(entry, db, s, n, kind, mode) }
    case 'schema': return { text: scriptSchema(s, mode) }
    default: throw new Error(`不支持为该类型生成脚本：${kind}`)
  }
}
