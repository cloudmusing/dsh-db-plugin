// SQL Server 目录查询（自 src/host/catalog.js 原样迁出，sys.* 口径零改动）：
// 数据库列表 / 库内对象（表/视图/存储过程/函数/同义词）/ 表列元数据 / 参数 / 外键 / 行数 / 索引定义。
// 宿主侧 60s TTL 缓存（对齐原 SqlCatalogCache 口径）——面板/补全/AI 工具重复拉取不再打库。

import { catalogCached } from '../cache.js'

function quoteIdent(name) {
  return `[${String(name).replace(/]/g, ']]')}]`
}

function dbQualifier(database) {
  return database ? `${quoteIdent(database)}.` : ''
}

function objectsSql(database) {
  const p = dbQualifier(database)
  return `
SELECT s.name AS schema_name, o.name AS name,
       CASE o.type WHEN 'U' THEN 'table' WHEN 'V' THEN 'view' WHEN 'P' THEN 'proc'
                   WHEN 'FN' THEN 'func' WHEN 'IF' THEN 'tvf' WHEN 'TF' THEN 'tvf'
                   WHEN 'FS' THEN 'func' WHEN 'FT' THEN 'tvf' WHEN 'AF' THEN 'func'
                   WHEN 'SN' THEN 'synonym' ELSE 'other' END AS kind
FROM ${p}sys.objects o
JOIN ${p}sys.schemas s ON s.schema_id = o.schema_id
WHERE o.is_ms_shipped = 0 AND o.type IN ('U','V','P','FN','IF','TF','FS','FT','AF','SN')
ORDER BY s.name, o.name`
}

function columnsSql(database) {
  const p = dbQualifier(database)
  // 前六列是补全/树解析的固定契约（按位置/名消费），新字段一律尾部追加。
  return `
SELECT c.name AS name,
       t.name AS type_name,
       CASE WHEN t.name IN ('nvarchar','nchar') AND c.max_length > 0 THEN c.max_length / 2 ELSE c.max_length END AS max_length,
       c.is_nullable, c.is_identity,
       CASE WHEN pk.column_id IS NOT NULL THEN 1 ELSE 0 END AS is_primary_key,
       t.name + CASE
         WHEN t.name IN ('varchar','char','varbinary','binary') THEN '(' + CASE WHEN c.max_length = -1 THEN 'max' ELSE CONVERT(varchar(10), c.max_length) END + ')'
         WHEN t.name IN ('nvarchar','nchar') THEN '(' + CASE WHEN c.max_length = -1 THEN 'max' ELSE CONVERT(varchar(10), c.max_length / 2) END + ')'
         WHEN t.name IN ('decimal','numeric') THEN '(' + CONVERT(varchar(10), c.precision) + ',' + CONVERT(varchar(10), c.scale) + ')'
         WHEN t.name IN ('datetime2','time','datetimeoffset') THEN '(' + CONVERT(varchar(10), c.scale) + ')'
         ELSE '' END AS type,
       dc.definition AS default_definition,
       CASE WHEN c.is_computed = 1 THEN 1 ELSE 0 END AS is_computed,
       CAST(ep.value AS nvarchar(4000)) AS remarks
FROM ${p}sys.columns c
JOIN ${p}sys.types t ON t.user_type_id = c.user_type_id
LEFT JOIN ${p}sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
LEFT JOIN ${p}sys.extended_properties ep ON ep.class = 1 AND ep.major_id = c.object_id
  AND ep.minor_id = c.column_id AND ep.name = 'MS_Description'
LEFT JOIN (
  SELECT ic.column_id, ic.object_id FROM ${p}sys.index_columns ic
  JOIN ${p}sys.indexes i ON i.object_id = ic.object_id AND i.index_id = ic.index_id
  WHERE i.is_primary_key = 1
) pk ON pk.object_id = c.object_id AND pk.column_id = c.column_id
WHERE c.object_id = OBJECT_ID(@schemaTable)
ORDER BY c.column_id`
}

// 过程/函数参数签名（LegacySQL ParametersSql 移植）：parameter_id=0 且空名=标量函数返回值行。
// OBJECT_ID 参数化（@p0 由调用方按段 QuoteId 拼——含 ' 的标识符经 SqlParameter 承载无害）。
function parametersSql(database) {
  const p = dbQualifier(database)
  return `
SELECT p.name AS name,
       tp.name + CASE
         WHEN tp.name IN ('varchar','char','varbinary','binary') THEN '(' + CASE WHEN p.max_length = -1 THEN 'max' ELSE CONVERT(varchar(10), p.max_length) END + ')'
         WHEN tp.name IN ('nvarchar','nchar') THEN '(' + CASE WHEN p.max_length = -1 THEN 'max' ELSE CONVERT(varchar(10), p.max_length / 2) END + ')'
         WHEN tp.name IN ('decimal','numeric') THEN '(' + CONVERT(varchar(10), p.precision) + ',' + CONVERT(varchar(10), p.scale) + ')'
         WHEN tp.name IN ('datetime2','time','datetimeoffset') THEN '(' + CONVERT(varchar(10), p.scale) + ')'
         ELSE '' END AS type,
       CASE WHEN p.is_output = 1 THEN 'OUT' ELSE NULL END AS out,
       CASE WHEN p.parameter_id = 0 AND p.name = '' THEN 'RET' ELSE NULL END AS ret
FROM ${p}sys.parameters p
JOIN ${p}sys.types tp ON tp.user_type_id = p.user_type_id
WHERE p.object_id = OBJECT_ID(@p0)
ORDER BY p.parameter_id`
}

// 全库外键（悬停卡）：按 object_id + constraint_column_id 排序，消费端按 object_id 分组。
function foreignKeysSql(database) {
  const p = dbQualifier(database)
  return `
SELECT fk.object_id AS object_id, fk.name AS name,
       ps.name AS schema_name, pt.name AS table_name,
       rs.name AS ref_schema_name, rt.name AS ref_table_name,
       pc.name AS column_name, rc.name AS ref_column_name,
       CASE WHEN fk.is_disabled = 1 THEN 1 ELSE 0 END AS is_disabled,
       fk.delete_referential_action_desc AS on_delete,
       fk.update_referential_action_desc AS on_update
FROM ${p}sys.foreign_keys fk
JOIN ${p}sys.tables pt ON pt.object_id = fk.parent_object_id
JOIN ${p}sys.schemas ps ON ps.schema_id = pt.schema_id
JOIN ${p}sys.tables rt ON rt.object_id = fk.referenced_object_id
JOIN ${p}sys.schemas rs ON rs.schema_id = rt.schema_id
JOIN ${p}sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
JOIN ${p}sys.columns pc ON pc.object_id = pt.object_id AND pc.column_id = fkc.parent_column_id
JOIN ${p}sys.columns rc ON rc.object_id = rt.object_id AND rc.column_id = fkc.referenced_column_id
ORDER BY fk.object_id, fkc.constraint_column_id`
}

function rowEstimateSql(database) {
  const p = dbQualifier(database)
  return `
SELECT CONVERT(varchar(30), ISNULL(SUM(p.rows), 0)) AS rows
FROM ${p}sys.partitions p
WHERE p.object_id = OBJECT_ID(@schemaTable) AND p.index_id IN (0,1)`
}

// 单个索引的键列/包含列/筛选条件（执行计划节点悬停索引用）。
function indexDefinitionSql(database) {
  const p = dbQualifier(database)
  return `
SELECT i.name AS index_name, i.type_desc, i.is_unique, i.is_primary_key, i.is_unique_constraint,
       i.is_disabled, i.filter_definition,
       ic.key_ordinal, ic.index_column_id, ic.is_descending_key, ic.is_included_column,
       c.name AS column_name
FROM ${p}sys.indexes i
JOIN ${p}sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
JOIN ${p}sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
WHERE i.object_id = OBJECT_ID(@schemaTable) AND i.name = @indexName
ORDER BY ic.is_included_column, ic.key_ordinal, ic.index_column_id`
}

/** 索引定义文本（CREATE INDEX 口径；列名带括号，键列标注 ASC/DESC，SSMS 风格换行）。 */
export function indexDefinitionText(rows, schema, table) {
  if (!rows.length) return null
  const head = rows[0]
  const keys = rows.filter((r) => !r.is_included_column && Number(r.key_ordinal) > 0)
  const includes = rows.filter((r) => !!r.is_included_column)
  const type = String(head.type_desc || 'NONCLUSTERED').toUpperCase()
  let text = 'CREATE ' + (head.is_unique ? 'UNIQUE ' : '') + type + ' INDEX '
    + quoteIdent(head.index_name) + ' ON ' + `${quoteIdent(schema)}.${quoteIdent(table)}`
  if (!type.includes('COLUMNSTORE') && keys.length) {
    text += '\n(\n'
      + keys.map((k) => '    ' + quoteIdent(k.column_name) + (k.is_descending_key ? ' DESC' : ' ASC')).join(',\n')
      + '\n)'
    if (includes.length) text += '\nINCLUDE (' + includes.map((c) => quoteIdent(c.column_name)).join(', ') + ')'
  }
  if (head.filter_definition) text += '\nWHERE ' + head.filter_definition
  return {
    definition: text,
    type,
    unique: !!head.is_unique,
    primaryKey: !!head.is_primary_key,
    uniqueConstraint: !!head.is_unique_constraint,
    disabled: !!head.is_disabled,
  }
}

function cleanRows(recordset) {
  if (!recordset || !recordset.columns) return []
  const cols = Object.keys(recordset.columns)
  const out = []
  for (const row of recordset) {
    const obj = {}
    for (const c of cols) obj[c] = row[c] === undefined ? null : row[c]
    out.push(obj)
  }
  return out
}

export async function listDatabases(entry) {
  return catalogCached(entry, `dbs:${entry.tabId}:`, async () => {
    return entry.runExclusive(async () => {
      const req = await entry.request(20_000)
      // 含 master/model/msdb/tempdb：树内归入“系统数据库”文件夹（对齐 VS Code MSSQL）
      const res = await req.query("SELECT name FROM sys.databases WHERE state = 0 ORDER BY name")
      return cleanRows(res.recordset).map((r) => r.name)
    })
  })
}

export async function listObjects(entry, database) {
  const db = database ? String(database) : ''
  return catalogCached(entry, `obj:${entry.tabId}:${db || entry.profile?.database || ''}`, async () => {
    return entry.runExclusive(async () => {
      const req = await entry.request(30_000)
      const res = await req.query(objectsSql(db))
      return cleanRows(res.recordset)
    })
  })
}

export async function listColumns(entry, schema, table, database) {
  const db = database ? String(database) : ''
  const quoted = `${db ? quoteIdent(db) + '.' : ''}${quoteIdent(schema)}.${quoteIdent(table)}`
  return catalogCached(entry, `col:${entry.tabId}:${db || entry.profile?.database || ''}:${quoted}`, async () => {
    return entry.runExclusive(async () => {
      const req = await entry.request(20_000)
      const res = await req.input('schemaTable', quoted).query(columnsSql(db))
      return cleanRows(res.recordset)
    })
  })
}

export async function listParameters(entry, schema, name, database) {
  const db = database ? String(database) : ''
  const quoted = `${db ? quoteIdent(db) + '.' : ''}${schema ? quoteIdent(schema) + '.' : ''}${quoteIdent(name)}`
  return catalogCached(entry, `par:${entry.tabId}:${db || entry.profile?.database || ''}:${quoted}`, async () => {
    return entry.runExclusive(async () => {
      const req = await entry.request(20_000)
      const res = await req.input('p0', quoted).query(parametersSql(db))
      return cleanRows(res.recordset)
    })
  })
}

export async function listForeignKeys(entry, database) {
  const db = database ? String(database) : ''
  return catalogCached(entry, `fk:${entry.tabId}:${db || entry.profile?.database || ''}`, async () => {
    return entry.runExclusive(async () => {
      const req = await entry.request(30_000)
      const res = await req.query(foreignKeysSql(db))
      return cleanRows(res.recordset)
    })
  })
}

export async function listRowEstimate(entry, schema, table, database) {
  const db = database ? String(database) : ''
  const quoted = `${db ? quoteIdent(db) + '.' : ''}${quoteIdent(schema)}.${quoteIdent(table)}`
  return catalogCached(entry, `row:${entry.tabId}:${db || entry.profile?.database || ''}:${quoted}`, async () => {
    return entry.runExclusive(async () => {
      const req = await entry.request(20_000)
      const res = await req.input('schemaTable', quoted).query(rowEstimateSql(db))
      const row = cleanRows(res.recordset)[0]
      const n = Number(row?.rows)
      return Number.isFinite(n) ? n : 0
    })
  })
}

export async function getIndexDefinition(entry, schema, table, index, database) {
  const db = database ? String(database) : ''
  const s = String(schema || 'dbo')
  const quoted = `${db ? quoteIdent(db) + '.' : ''}${quoteIdent(s)}.${quoteIdent(table)}`
  return catalogCached(entry, `idx:${entry.tabId}:${db || entry.profile?.database || ''}:${quoted}:${index}`, async () => {
    return entry.runExclusive(async () => {
      const req = await entry.request(20_000)
      const res = await req.input('schemaTable', quoted).input('indexName', String(index)).query(indexDefinitionSql(db))
      const out = indexDefinitionText(cleanRows(res.recordset), s, table)
      if (!out) throw new Error(`索引 ${index} 不存在或已删除。`)
      return out
    })
  })
}
