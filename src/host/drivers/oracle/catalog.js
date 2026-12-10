// Oracle 目录：all_users 当"数据库"（架构/用户），ALL_TABLES/ALL_VIEWS/ALL_TAB_COLS 等数据字典。
// owner = 树传下来的 database / profile.schema / 当前登录用户（profile.database 是服务名，不能当 owner）。

import { catalogCached } from '../cache.js'

const q = (name) => '"' + String(name ?? '').replace(/"/g, '""') + '"'

function ownerOf(entry, database, schema) {
  const owner = schema || database || entry.profile?.schema
  return owner ? String(owner) : String(entry.profile?.user ?? '').toUpperCase()
}

async function routineOverloadCount(entry, owner, name, kind) {
  const objectType = kind === 'proc' ? 'PROCEDURE' : 'FUNCTION'
  const objects = await entry.impl.queryRows(
    `SELECT object_type FROM all_objects
     WHERE owner = :1 AND object_name = :2 AND object_type IN ('PROCEDURE', 'FUNCTION')`, [owner, name])
  if (objects.length !== 1 || String(objects[0].object_type) !== objectType) return 0
  const rows = await entry.impl.queryRows(
    `SELECT DISTINCT overload FROM all_arguments
     WHERE owner = :1 AND object_name = :2 AND package_name IS NULL`, [owner, name])
  return Math.max(1, rows.length)
}

export async function listDatabases(entry) {
  return catalogCached(entry, `dbs:${entry.tabId}:`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows('SELECT username FROM all_users ORDER BY username')
      return rows.map((r) => String(r.username ?? '')).filter(Boolean)
    })
  })
}

export async function listObjects(entry, database, schema) {
  const owner = ownerOf(entry, database, schema)
  return catalogCached(entry, `obj:${entry.tabId}:${owner}`, async () => {
    return entry.runExclusive(async () => {
      return entry.impl.queryRows(
        `SELECT :1 AS schema_name, table_name AS name, 'table' AS kind
         FROM all_tables WHERE owner = :2 AND table_name NOT LIKE 'BIN$%'
         UNION ALL
         SELECT :3 AS schema_name, view_name AS name, 'view' AS kind
         FROM all_views WHERE owner = :4
         UNION ALL
         SELECT :5 AS schema_name, object_name AS name,
                CASE object_type WHEN 'PROCEDURE' THEN 'proc' ELSE 'func' END AS kind
         FROM all_objects
         WHERE owner = :6 AND object_type IN ('PROCEDURE', 'FUNCTION')
         ORDER BY name`, [owner, owner, owner, owner, owner, owner])
    })
  })
}

export async function listColumns(entry, schema, table, database) {
  const owner = ownerOf(entry, database, schema)
  return catalogCached(entry, `col:${entry.tabId}:${owner}:${owner}.${table}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT column_name AS name, data_type AS type_name,
                COALESCE(char_length, data_precision, 0) AS max_length,
                CASE WHEN nullable = 'Y' THEN 1 ELSE 0 END AS is_nullable,
                CASE WHEN identity_column = 'YES' THEN 1 ELSE 0 END AS is_identity,
                data_type AS type,
                NULL AS default_definition,
                CASE WHEN virtual_column = 'YES' THEN 1 ELSE 0 END AS is_computed,
                NULL AS remarks
         FROM all_tab_cols
         WHERE owner = :1 AND table_name = :2 AND hidden_column = 'NO'
         ORDER BY column_id`, [owner, table])
      const pkRows = await entry.impl.queryRows(
        `SELECT cc.column_name AS name
         FROM all_constraints c
         JOIN all_cons_columns cc
           ON cc.owner = c.owner AND cc.constraint_name = c.constraint_name AND cc.table_name = c.table_name
         WHERE c.owner = :1 AND c.table_name = :2 AND c.constraint_type = 'P'`, [owner, table])
      const pk = new Set((pkRows ?? []).map((r) => String(r.name ?? '')))
      return rows.map((r) => ({
        ...r,
        is_nullable: Boolean(Number(r.is_nullable ?? 0)),
        is_identity: Boolean(Number(r.is_identity ?? 0)),
        is_primary_key: pk.has(String(r.name ?? '')),
        is_computed: Number(r.is_computed ?? 0),
      }))
    })
  })
}

export async function listParameters(entry, schema, name, database, kind = 'func') {
  const owner = ownerOf(entry, database, schema)
  return catalogCached(entry, `par:${owner}:${owner}.${name}:${kind}`, async () => {
    return entry.runExclusive(async () => {
      const count = await routineOverloadCount(entry, owner, name, kind)
      if (count !== 1) {
        const error = new Error(count ? '同名例程存在多个重载，拒绝猜测参数。' : '例程不存在或类型不匹配。')
        error.code = count ? 'overloaded-routine' : 'not-found'
        throw error
      }
      return entry.impl.queryRows(
        `SELECT argument_name AS name, data_type AS type, in_out AS "out",
                CASE WHEN position = 0 THEN 'RET' ELSE NULL END AS ret
         FROM all_arguments
         WHERE owner = :1 AND object_name = :2 AND package_name IS NULL
         ORDER BY overload, position`, [owner, name])
    })
  })
}

export async function listRoutineOverloads(entry, schema, name, database, kind = 'func') {
  const owner = ownerOf(entry, database, schema)
  return catalogCached(entry, `overloads:${owner}:${owner}.${name}:${kind}`, async () => {
    return entry.runExclusive(() => routineOverloadCount(entry, owner, name, kind))
  })
}

export async function listForeignKeys(entry, database) {
  const owner = ownerOf(entry, database)
  return catalogCached(entry, `fk:${entry.tabId}:${owner}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT ct.owner || '.' || ct.constraint_name AS object_id,
                ct.constraint_name AS name,
                ct.owner AS schema_name,
                ct.table_name AS table_name,
                r.owner AS ref_schema_name,
                r.table_name AS ref_table_name,
                cc.column_name AS column_name,
                rcc.column_name AS ref_column_name,
                CASE WHEN ct.status = 'DISABLED' THEN 1 ELSE 0 END AS is_disabled,
                ct.delete_rule AS on_delete,
                NULL AS on_update
         FROM all_constraints ct
         JOIN all_cons_columns cc
           ON cc.owner = ct.owner AND cc.constraint_name = ct.constraint_name AND cc.table_name = ct.table_name
         JOIN all_constraints r
           ON r.owner = ct.r_owner AND r.constraint_name = ct.r_constraint_name
         JOIN all_cons_columns rcc
           ON rcc.owner = r.owner AND rcc.constraint_name = r.constraint_name AND rcc.position = cc.position
         WHERE ct.constraint_type = 'R' AND ct.owner = :1
         ORDER BY ct.constraint_name, cc.position`, [owner])
      return rows.map((r) => ({
        ...r,
        on_delete: r.on_delete ? String(r.on_delete).replace(/ /g, '_') : null,
      }))
    })
  })
}

export async function listRowEstimate(entry, schema, table, database) {
  const owner = ownerOf(entry, database, schema)
  return catalogCached(entry, `row:${entry.tabId}:${owner}:${owner}.${table}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT num_rows FROM all_tables WHERE owner = :1 AND table_name = :2`, [owner, table])
      const n = Number(rows?.[0]?.num_rows ?? 0)
      return Number.isFinite(n) ? n : 0
    })
  })
}

export async function getIndexDefinition(entry, schema, table, index, database) {
  const owner = ownerOf(entry, database, schema)
  return catalogCached(entry, `idx:${entry.tabId}:${owner}:${owner}.${table}:${index}`, async () => {
    return entry.runExclusive(async () => {
      const head = await entry.impl.queryRows(
        `SELECT uniqueness, index_type FROM all_indexes
         WHERE index_owner = :1 AND table_name = :2 AND index_name = :3`, [owner, table, index])
      if (!head.length) throw new Error(`索引 ${index} 不存在或已删除。`)
      const cols = await entry.impl.queryRows(
        `SELECT column_name, descend FROM all_ind_columns
         WHERE index_owner = :1 AND table_name = :2 AND index_name = :3
         ORDER BY column_position`, [owner, table, index])
      const unique = String(head[0].uniqueness ?? '').toUpperCase() === 'UNIQUE'
      const list = cols.map((c) => `${q(c.column_name)}${String(c.descend ?? '').toUpperCase() === 'DESC' ? ' DESC' : ''}`).join(', ')
      return {
        definition: `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${q(index)} ON ${q(owner)}.${q(table)} (${list});`,
        type: String(head[0].index_type ?? 'NORMAL'),
        unique,
        primaryKey: false,
        uniqueConstraint: unique,
        disabled: false,
      }
    })
  })
}
