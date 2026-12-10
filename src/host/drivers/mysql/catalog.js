// MySQL 目录查询（P0 最小集：库/对象/列；参数/外键/行数/索引定义 P1 交付）。
// database==schema：树把库名既当限定词也当 schema 段——listObjects/listColumns 的 schema/database
// 参数同源（对象行的 schema_name 即库名）。行契约与 mssql 版同名同形（消费方：树/补全/工具）。

import { catalogCached } from '../cache.js'

export async function listDatabases(entry) {
  return catalogCached(entry, `dbs:${entry.tabId}:`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        'SELECT schema_name FROM information_schema.schemata ORDER BY schema_name')
      return rows.map((r) => r.schema_name ?? r.SCHEMA_NAME).filter(Boolean)
    })
  })
}

export async function listObjects(entry, database) {
  const db = String(database || entry.profile?.database || '')
  return catalogCached(entry, `obj:${entry.tabId}:${db}`, async () => {
    return entry.runExclusive(async () => {
      // 库为空 = 当前连接默认库（MySQL 无三段名，信息库查询按 table_schema 过滤）
      return entry.impl.queryRows(
        `SELECT table_schema AS schema_name, table_name AS name,
                CASE table_type WHEN 'BASE TABLE' THEN 'table' ELSE 'view' END AS kind
         FROM information_schema.tables
         WHERE table_schema = ? AND table_type IN ('BASE TABLE', 'VIEW')
         UNION ALL
         SELECT routine_schema AS schema_name, routine_name AS name,
                CASE routine_type WHEN 'PROCEDURE' THEN 'proc' ELSE 'func' END AS kind
         FROM information_schema.routines
         WHERE routine_schema = ? AND routine_type IN ('PROCEDURE', 'FUNCTION')
         ORDER BY name`, [db, db])
    })
  })
}

export async function listColumns(entry, schema, table, database) {
  const db = String(database || schema || entry.profile?.database || '')
  return catalogCached(entry, `col:${entry.tabId}:${db}:${db}.${table}`, async () => {
    return entry.runExclusive(async () => {
      // 契约前六列同 mssql 版（名称/类型/长度/可空/自增/主键）；type 用 COLUMN_TYPE 全串
      // （int unsigned / varchar(50) / decimal(10,2)）；is_computed 无对应补 0 常量。
      return entry.impl.queryRows(
        `SELECT column_name AS name,
                data_type AS type_name,
                COALESCE(character_maximum_length, numeric_precision, datetime_precision, 0) AS max_length,
                (is_nullable = 'YES') AS is_nullable,
                (extra LIKE '%auto_increment%') AS is_identity,
                (column_key = 'PRI') AS is_primary_key,
                column_type AS type,
                column_default AS default_definition,
                0 AS is_computed,
                column_comment AS remarks
         FROM information_schema.columns
         WHERE table_schema = ? AND table_name = ?
         ORDER BY ordinal_position`, [db, table])
    })
  })
}

// 过程/函数参数签名（information_schema.PARAMETERS，5.5 起即有）：
// 返回值行 = PARAMETER_NAME IS NULL AND ORDINAL_POSITION=0（name 置空、ret='RET'）。
// 注意：PARAMETERS 不含方向（IN/OUT/INOUT 只写在例程体签名里）——out 恒 null（展示件）。
// 类型用 DTD_IDENTIFIER 全串（varchar(50) unsigned 一类完整口径）。
export async function listParameters(entry, schema, name, database) {
  const db = String(database || schema || entry.profile?.database || '')
  return catalogCached(entry, `par:${entry.tabId}:${db}:${db}.${name}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT parameter_name AS name,
                dtd_identifier AS type,
                NULL AS \`out\`,
                CASE WHEN ordinal_position = 0 THEN 'RET' ELSE NULL END AS ret
         FROM information_schema.parameters
         WHERE specific_schema = ? AND specific_name = ?
         ORDER BY ordinal_position`, [db, name])
      // 返回值行 PARAMETER_NAME 为 NULL → name 置空串（mssql 契约同口径）；
      // 参数名可能带反引号包裹（8.x 部分版本口径）——统一剥掉。
      return rows.map((r) => ({ ...r, name: r.name == null ? '' : String(r.name).replace(/^`(.*)`$/, '$1') }))
    })
  })
}

// 全库外键（悬停卡/joincond 消费，shape 对齐 mssql 版）：
// object_id 用 constraint_schema.constraint_name 复合键（conname 仅表内唯一，跨表同名约束防串组）；
// on_delete/on_update 归一为 mssql 的下划线风格（CASCADE / NO_ACTION / SET_NULL / SET_DEFAULT / RESTRICT）。
export async function listForeignKeys(entry, database) {
  const db = String(database || entry.profile?.database || '')
  return catalogCached(entry, `fk:${entry.tabId}:${db}`, async () => {
    return entry.runExclusive(async () => {
      return entry.impl.queryRows(
        `SELECT CONCAT(k.constraint_schema, '.', k.constraint_name) AS object_id,
                k.constraint_name AS name,
                k.table_schema AS schema_name,
                k.table_name AS table_name,
                k.referenced_table_schema AS ref_schema_name,
                k.referenced_table_name AS ref_table_name,
                k.column_name AS column_name,
                k.referenced_column_name AS ref_column_name,
                0 AS is_disabled,
                REPLACE(rc.delete_rule, ' ', '_') AS on_delete,
                REPLACE(rc.update_rule, ' ', '_') AS on_update
         FROM information_schema.key_column_usage k
         JOIN information_schema.referential_constraints rc
           ON rc.constraint_schema = k.constraint_schema AND rc.constraint_name = k.constraint_name
         WHERE k.table_schema = ? AND k.referenced_table_name IS NOT NULL
         ORDER BY k.constraint_name, k.ordinal_position`, [db])
    })
  })
}

// 行数估算：TABLE_ROWS 为 InnoDB 估算值（偏差可达 ±40%），消费端展示宜带"约"。
export async function listRowEstimate(entry, schema, table, database) {
  const db = String(database || schema || entry.profile?.database || '')
  return catalogCached(entry, `row:${entry.tabId}:${db}:${db}.${table}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT table_rows AS rows_est
         FROM information_schema.tables
         WHERE table_schema = ? AND table_name = ?`, [db, table])
      const n = Number(rows[0]?.rows_est)
      return Number.isFinite(n) ? n : 0
    })
  })
}

// 索引定义（STATISTICS 拼装；计划节点悬停/目录完整性用）。PRIMARY 无法用 CREATE INDEX 表达——
// 出 ALTER TABLE ... ADD PRIMARY KEY 口径；FULLTEXT/SPATIAL 带 type 前缀。
export async function getIndexDefinition(entry, schema, table, index, database) {
  const db = String(database || schema || entry.profile?.database || '')
  const key = `idx:${entry.tabId}:${db}:${db}.${table}:${index}`
  return catalogCached(entry, key, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT index_name AS index_name, non_unique AS non_unique,
                seq_in_index AS seq, column_name AS column_name,
                sub_part AS sub_part, index_type AS index_type, collation AS collation
         FROM information_schema.statistics
         WHERE table_schema = ? AND table_name = ? AND index_name = ?
         ORDER BY seq_in_index`, [db, table, index])
      if (!rows.length) throw new Error(`索引 ${index} 不存在或已删除。`)
      const out = indexDefinitionText(rows, db, table)
      return out
    })
  })
}

/** STATISTICS 行 → 索引定义文本（显示件，非可执行回放标准）。 */
function indexDefinitionText(rows, database, table) {
  const head = rows[0]
  const q = (n) => '`' + String(n).replace(/`/g, '``') + '`'
  const isPrimary = String(head.index_name) === 'PRIMARY'
  const unique = Number(head.non_unique) === 0
  const rawType = String(head.index_type || 'BTREE').toUpperCase()
  const type = rawType === 'BTREE' ? 'BTREE' : rawType   // FULLTEXT / SPATIAL
  const cols = rows.map((r) => `    ${q(r.column_name)}${r.sub_part ? `(${r.sub_part})` : ''}${r.collation === 'D' ? ' DESC' : ''}`)
  let text
  if (isPrimary) {
    text = `ALTER TABLE ${q(database)}.${q(table)}\n  ADD PRIMARY KEY (\n${cols.join(',\n')}\n);`
  } else {
    const kw = type === 'BTREE' ? (unique ? 'UNIQUE INDEX' : 'INDEX') : `${type} INDEX`
    text = `CREATE ${kw} ${q(head.index_name)} ON ${q(database)}.${q(table)} (\n${cols.join(',\n')}\n);`
  }
  return {
    definition: text,
    type,
    unique: !isPrimary && unique,
    primaryKey: isPrimary,
    uniqueConstraint: !isPrimary && unique,
    disabled: false,
  }
}
