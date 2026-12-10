// SQLite 目录查询：PRAGMA 表值函数为主，sqlite_master 补索引定义。
// database == schema（attach 的库名）；行契约与 mssql/mysql 版同名同形。

import { catalogCached } from '../cache.js'

const q = (name) => '"' + String(name ?? '').replace(/"/g, '""') + '"'

function systemFilter() {
  return "name NOT LIKE 'sqlite\\_%' ESCAPE '\\'"
}

export async function listDatabases(entry) {
  return catalogCached(entry, `dbs:${entry.tabId}:`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows('PRAGMA database_list')
      return rows
        .map((r) => String(r.name ?? ''))
        .filter((name) => name && name !== 'temp')
    })
  })
}

export async function listObjects(entry, database) {
  const db = String(database || entry.profile?.database || 'main')
  return catalogCached(entry, `obj:${entry.tabId}:${db}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT ? AS schema_name, name,
                CASE type WHEN 'view' THEN 'view' ELSE 'table' END AS kind
         FROM pragma_table_list
         WHERE schema = ? AND type IN ('table', 'view', 'virtual') AND ${systemFilter()}
         ORDER BY name`, [db, db])
      return rows
    })
  })
}

export async function listColumns(entry, schema, table, database) {
  const db = String(database || schema || entry.profile?.database || 'main')
  return catalogCached(entry, `col:${entry.tabId}:${db}:${db}.${table}`, async () => {
    return entry.runExclusive(async () => {
      const [rows, pkRows] = await Promise.all([
        entry.impl.queryRows(
          `SELECT name, type, "notnull" AS not_null, dflt_value AS default_definition,
                  pk, hidden
           FROM pragma_table_xinfo(?, ?)
           ORDER BY cid`, [table, db]),
        entry.impl.queryRows(
          `SELECT COUNT(*) AS n FROM pragma_table_xinfo(?, ?) WHERE pk > 0`, [table, db]),
      ])
      const pkCount = Number(pkRows?.[0]?.n ?? 0)
      return rows.map((r) => {
        const type = String(r.type ?? '')
        const hidden = Number(r.hidden ?? 0)
        return {
          name: r.name,
          type_name: type,
          max_length: 0,
          is_nullable: Number(r.not_null ?? 0) === 0,
          is_identity: pkCount === 1 && Number(r.pk ?? 0) > 0 && type.toUpperCase() === 'INTEGER',
          is_primary_key: Number(r.pk ?? 0) > 0,
          type,
          default_definition: r.default_definition ?? null,
          is_computed: hidden === 2 || hidden === 3 ? 1 : 0,
          remarks: null,
        }
      })
    })
  })
}

export async function listParameters() {
  return []
}

// 外键：无命名约束，object_id 用 库.表.fk_id 复合键（表内唯一，跨表不串）。
export async function listForeignKeys(entry, database) {
  const db = String(database || entry.profile?.database || 'main')
  return catalogCached(entry, `fk:${entry.tabId}:${db}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT m.name AS table_name, fk."table" AS ref_table_name,
                fk."from" AS column_name, fk."to" AS ref_column_name,
                fk.on_update, fk.on_delete, fk.id AS fk_id
         FROM pragma_table_list m, pragma_foreign_key_list(m.name, ?) fk
         WHERE m.schema = ? AND m.type = 'table'
         ORDER BY m.name, fk.id, fk.seq`, [db, db])
      return rows.map((r) => {
        const objectId = `${db}.${r.table_name}.${r.fk_id}`
        return {
          object_id: objectId,
          name: objectId,
          schema_name: db,
          table_name: r.table_name,
          ref_schema_name: db,
          ref_table_name: r.ref_table_name,
          column_name: r.column_name,
          ref_column_name: r.ref_column_name,
          is_disabled: 0,
          on_delete: String(r.on_delete ?? '').replace(/ /g, '_'),
          on_update: String(r.on_update ?? '').replace(/ /g, '_'),
        }
      })
    })
  })
}

// SQLite 无统计估算表（ANALYZE 的 sqlite_stat1 非全覆盖）；树按 0 展示，避免 COUNT(*) 扫全表。
export async function listRowEstimate(entry, schema, table, database) {
  const db = String(database || schema || entry.profile?.database || 'main')
  return catalogCached(entry, `row:${entry.tabId}:${db}:${db}.${table}`, async () => 0)
}

export async function getIndexDefinition(entry, schema, table, index, database) {
  const db = String(database || schema || entry.profile?.database || 'main')
  return catalogCached(entry, `idx:${entry.tabId}:${db}:${db}.${table}:${index}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT sql FROM ${q(db)}.sqlite_master WHERE type = 'index' AND name = ?`, [index])
      if (!rows.length) throw new Error(`索引 ${index} 不存在或已删除。`)
      const sql = rows[0].sql
      if (sql) {
        const unique = /^\s*CREATE\s+UNIQUE\s+INDEX/i.test(sql)
        return {
          definition: String(sql).trim().replace(/;\s*$/, '') + ';',
          type: 'BTREE',
          unique,
          primaryKey: false,
          uniqueConstraint: unique,
          disabled: false,
        }
      }
      // 自动索引无 SQL 文本：按 pragma_index_info 重建展示文本
      const cols = await entry.impl.queryRows(
        `SELECT name FROM pragma_index_info(?, ?) ORDER BY seqno`, [index, db])
      const list = cols.map((c) => q(c.name)).join(', ')
      return {
        definition: `CREATE INDEX ${q(index)} ON ${q(db)}.${q(table)} (${list});`,
        type: 'BTREE',
        unique: false,
        primaryKey: false,
        uniqueConstraint: false,
        disabled: false,
      }
    })
  })
}
