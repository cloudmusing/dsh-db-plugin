// Trino 目录：SHOW CATALOGS + catalog.information_schema.tables/columns。
// database 槽位是 catalog；对象行带 table_schema，树按 schema.name 展示。

import { catalogCached } from '../cache.js'

const q = (name) => '"' + String(name ?? '').replace(/"/g, '""') + '"'

function catalogOf(entry, database) {
  const catalog = String(database || entry.profile?.database || '')
  if (!catalog) {
    const error = new Error('Trino 必须显式提供 catalog。')
    error.code = 'namespace-required'
    throw error
  }
  return catalog
}

export async function listDatabases(entry) {
  return catalogCached(entry, `dbs:${entry.tabId}:`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows('SHOW CATALOGS')
      return rows.map((r) => String(Object.values(r)[0] ?? '')).filter(Boolean)
    })
  })
}

export async function listObjects(entry, database, schema) {
  const cat = catalogOf(entry, database)
  return catalogCached(entry, `obj:${cat}:${schema || entry.profile?.schema || ''}`, async () => {
    return entry.runExclusive(async () => {
      const selectedSchema = schema ? String(schema) : (entry.profile?.schema ? String(entry.profile.schema) : null)
      const where = selectedSchema
        ? `WHERE table_schema = ? AND table_schema <> 'information_schema'`
        : `WHERE table_schema <> 'information_schema'`
      const values = selectedSchema ? [selectedSchema] : undefined
      return entry.impl.queryRows(
        `SELECT table_schema AS schema_name, table_name AS name,
                CASE WHEN table_type = 'VIEW' OR table_type LIKE '%MATERIALIZED%' THEN 'view' ELSE 'table' END AS kind
         FROM ${q(cat)}.information_schema.tables
         ${where}
         ORDER BY table_schema, table_name`, values)
    })
  })
}

export async function listColumns(entry, schema, table, database) {
  const cat = catalogOf(entry, database)
  const sch = String(schema || entry.profile?.schema || '')
  return catalogCached(entry, `col:${entry.tabId}:${cat}:${sch}.${table}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT column_name AS name, data_type AS type,
                0 AS max_length,
                (is_nullable = 'YES') AS is_nullable,
                0 AS is_identity,
                0 AS is_primary_key,
                NULL AS default_definition,
                0 AS is_computed,
                NULL AS remarks
         FROM ${q(cat)}.information_schema.columns
         WHERE table_schema = ? AND table_name = ?
         ORDER BY ordinal_position`, [sch, table])
      return rows.map((r) => ({
        ...r,
        type_name: r.type,
        is_nullable: Boolean(r.is_nullable),
        is_identity: Boolean(r.is_identity),
        is_primary_key: Boolean(r.is_primary_key),
        is_computed: Number(r.is_computed ?? 0),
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
  const cat = catalogOf(entry, database)
  const sch = String(schema || entry.profile?.schema || '')
  return catalogCached(entry, `row:${entry.tabId}:${cat}:${sch}.${table}`, async () => 0)
}

export async function getIndexDefinition() {
  throw new Error('Trino 没有索引概念。')
}
