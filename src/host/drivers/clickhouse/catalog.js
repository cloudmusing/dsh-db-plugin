// ClickHouse 目录：system.databases / system.tables / system.columns / system.data_skipping_indices。
// database 即命名空间（无独立 schema），对象行 schema_name 填库名以复用树的 schema 槽位。

import { catalogCached } from '../cache.js'

export async function listDatabases(entry) {
  return catalogCached(entry, `dbs:${entry.tabId}:`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows('SELECT name FROM system.databases ORDER BY name')
      return rows.map((r) => String(r.name ?? '')).filter(Boolean)
    })
  })
}

export async function listObjects(entry, database) {
  const db = String(database || entry.profile?.database || 'default')
  return catalogCached(entry, `obj:${entry.tabId}:${db}`, async () => {
    return entry.runExclusive(async () => {
      return entry.impl.queryRows(
        `SELECT database AS schema_name, name,
                if(engine LIKE '%View%', 'view', 'table') AS kind
         FROM system.tables
         WHERE database = ? AND is_temporary = 0
         ORDER BY name`, [db])
    })
  })
}

export async function listColumns(entry, schema, table, database) {
  const db = String(database || schema || entry.profile?.database || 'default')
  return catalogCached(entry, `col:${entry.tabId}:${db}:${db}.${table}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT name, type,
                0 AS max_length,
                startsWith(type, 'Nullable(') AS is_nullable,
                0 AS is_identity,
                0 AS is_primary_key,
                default_expression,
                if(default_kind IN ('MATERIALIZED', 'ALIAS', 'EPHEMERAL'), 1, 0) AS is_computed,
                comment AS remarks
         FROM system.columns
         WHERE database = ? AND table = ?
         ORDER BY position`, [db, table])
      return rows.map((r) => ({
        ...r,
        type_name: r.type,
        default_definition: r.default_expression ?? null,
        is_nullable: Boolean(Number(r.is_nullable ?? 0)),
        is_identity: Boolean(Number(r.is_identity ?? 0)),
        is_primary_key: Boolean(Number(r.is_primary_key ?? 0)),
        is_computed: Number(r.is_computed ?? 0),
        remarks: r.remarks ?? null,
      }))
    })
  })
}

export async function listParameters() {
  return []
}

export async function listForeignKeys() {
  return []
}

export async function listRowEstimate(entry, schema, table, database) {
  const db = String(database || schema || entry.profile?.database || 'default')
  return catalogCached(entry, `row:${entry.tabId}:${db}:${db}.${table}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT total_rows FROM system.tables WHERE database = ? AND name = ?`, [db, table])
      const n = Number(rows?.[0]?.total_rows ?? 0)
      return Number.isFinite(n) ? n : 0
    })
  })
}

export async function getIndexDefinition(entry, schema, table, index, database) {
  const db = String(database || schema || entry.profile?.database || 'default')
  return catalogCached(entry, `idx:${entry.tabId}:${db}:${db}.${table}:${index}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT name, type, expression, granularity
         FROM system.data_skipping_indices
         WHERE database = ? AND table = ? AND name = ?`, [db, table, index])
      if (!rows.length) throw new Error(`索引 ${index} 不存在或已删除。`)
      const r = rows[0]
      const q = (n) => '`' + String(n).replace(/`/g, '``') + '`'
      return {
        definition: `ALTER TABLE ${q(db)}.${q(table)} ADD INDEX ${q(r.name)} (${r.expression}) TYPE ${r.type} GRANULARITY ${Number(r.granularity) || 1};`,
        type: String(r.type ?? 'skip index'),
        unique: false,
        primaryKey: false,
        uniqueConstraint: false,
        disabled: false,
      }
    })
  })
}
