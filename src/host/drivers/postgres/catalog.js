// PostgreSQL 目录查询（pg_catalog；行契约与 mssql/mysql 版同名同形——树/补全/工具共用）。
// 跨库不可查：listDatabases 只列名（树对非当前库渲染提示行）；对象/列查询都在当前连接的库内。
// 类型显示用 format_type 直出（varchar(20)/numeric(10,2) 精修口径，优于 OID 静态表）。

import { catalogCached } from '../cache.js'

const NOT_SYSTEM_NS = `n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'`

function routineFilter(kind) {
  if (kind === 'proc') return { sql: "p.prokind = 'p'", values: [] }
  if (kind === 'tvf') return { sql: "p.prokind = 'f' AND p.proretset", values: [] }
  if (kind === 'func') return { sql: "p.prokind = 'f' AND NOT p.proretset", values: [] }
  const error = new Error('未知的 PostgreSQL 例程类型。')
  error.code = 'invalid-input'
  throw error
}

function routineError(count) {
  const error = new Error(count ? '同名例程存在多个重载，拒绝猜测定义。' : '例程不存在或类型不匹配。')
  error.code = count ? 'overloaded-routine' : 'not-found'
  return error
}

export async function listDatabases(entry) {
  return catalogCached(entry, `dbs:${entry.tabId}:`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        'SELECT datname AS name FROM pg_database WHERE datallowconn ORDER BY datname')
      return rows.map((r) => r.name).filter(Boolean)
    })
  })
}

export async function listObjects(entry) {
  return catalogCached(entry, `obj:${entry.tabId}:${entry.profile?.database || ''}`, async () => {
    return entry.runExclusive(async () => {
      return entry.impl.queryRows(`
        SELECT n.nspname AS schema_name, c.relname AS name,
               CASE c.relkind WHEN 'r' THEN 'table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'matview'
                              WHEN 'S' THEN 'sequence' ELSE 'other' END AS kind
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'v', 'm', 'S') AND ${NOT_SYSTEM_NS}
        UNION ALL
        SELECT n.nspname AS schema_name, p.proname AS name,
               CASE WHEN p.prokind = 'p' THEN 'proc'
                    WHEN p.proretset THEN 'tvf'
                    ELSE 'func' END AS kind
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE ${NOT_SYSTEM_NS}
        ORDER BY name`)
    })
  })
}

export async function listColumns(entry, schema, table) {
  const key = `col:${entry.tabId}:${entry.profile?.database || ''}:${schema}.${table}`
  return catalogCached(entry, key, async () => {
    return entry.runExclusive(async () => {
      // 契约前六列 + type（format_type 全串）/default/remarks（pg_description）；
      // is_identity：attidentity（GENERATED … AS IDENTITY）或序列默认值（serial 口径）
      return entry.impl.queryRows(`
        SELECT a.attname AS name,
               format_type(a.atttypid, a.atttypmod) AS type_name,
               COALESCE(
                 CASE WHEN t.typcategory = 'S' AND a.atttypmod > 4 THEN a.atttypmod - 4 END,
                 t.typlen, 0) AS max_length,
               NOT a.attnotnull AS is_nullable,
               (a.attidentity <> '' OR pg_get_expr(d.adbin, d.adrelid, true) LIKE 'nextval(%')
                 AS is_identity,
               EXISTS (SELECT 1 FROM pg_constraint c
                       WHERE c.contype = 'p' AND c.conrelid = a.attrelid
                         AND a.attnum = ANY (c.conkey)) AS is_primary_key,
               format_type(a.atttypid, a.atttypmod) AS type,
               pg_get_expr(d.adbin, d.adrelid, true) AS default_definition,
               (a.attgenerated <> '') AS is_computed,
               col_description(a.attrelid, a.attnum) AS remarks
        FROM pg_attribute a
        JOIN pg_type t ON t.oid = a.atttypid
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = format('%I.%I', $1, $2)::regclass
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`, [schema, table])
    })
  })
}

export async function listParameters(entry, schema, name, database, kind = 'func') {
  const owner = String(database || entry.profile?.database || '')
  const filter = routineFilter(kind)
  return catalogCached(entry, `par:${owner}:${schema}.${name}:${kind}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(`
        SELECT p.prokind, p.proargnames, p.proargtypes::text AS argtypes,
               p.proallargtypes::oid[] AS allargtypes, p.proargmodes,
               format_type(p.prorettype, NULL) AS rettype
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proname = $2 AND ${filter.sql}`, [schema, name])
      if (rows.length !== 1) throw routineError(rows.length)
      const p = rows[0]
      const oids = (p.allargtypes ?? String(p.argtypes ?? '').split(/\s+/).filter(Boolean)).map(String)
      const names = p.proargnames ?? []
      const modes = p.proargmodes ?? oids.map(() => 'i')
      const typeOf = await typeNames(entry, oids)
      const out = []
      if (p.prokind !== 'p') out.push({ name: '', type: p.rettype, out: null, ret: 'RET' })
      for (let i = 0; i < oids.length; i++) {
        const mode = String(modes[i] ?? 'i')
        out.push({
          name: names[i] ?? '',
          type: typeOf.get(oids[i]) ?? `oid${oids[i]}`,
          out: mode === 'o' || mode === 'b' ? 'OUT' : null,
          ret: null,
        })
      }
      return out
    })
  })
}

export async function listRoutineOverloads(entry, schema, name, database, kind = 'func') {
  const owner = String(database || entry.profile?.database || '')
  const filter = routineFilter(kind)
  return catalogCached(entry, `overloads:${owner}:${schema}.${name}:${kind}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        `SELECT COUNT(*)::int AS count FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = $1 AND p.proname = $2 AND ${filter.sql}`, [schema, name])
      return Number(rows?.[0]?.count ?? 0)
    })
  })
}

/** oid 列表 → format_type 显示名映射（参数目录两步法第二步）。 */
async function typeNames(entry, oids) {
  if (!oids.length) return new Map()
  const rows = await entry.impl.queryRows(
    'SELECT oid::text AS oid, format_type(oid, NULL) AS name FROM pg_type WHERE oid = ANY($1::oid[])', [oids])
  return new Map(rows.map((r) => [String(r.oid), r.name]))
}

export async function listForeignKeys(entry) {
  return catalogCached(entry, `fk:${entry.tabId}:${entry.profile?.database || ''}`, async () => {
    return entry.runExclusive(async () => {
      // 规则字母 → mssql 下划线风格：a=NO_ACTION c=CASCADE d=SET_DEFAULT n=SET_NULL r=RESTRICT
      return entry.impl.queryRows(`
        SELECT (c.conrelid::regclass)::text || '.' || c.conname AS object_id,
               c.conname AS name,
               cn.nspname AS schema_name, ct.relname AS table_name,
               pn.nspname AS ref_schema_name, pt.relname AS ref_table_name,
               ca.attname AS column_name, pa.attname AS ref_column_name,
               false AS is_disabled,
               CASE c.confdeltype WHEN 'a' THEN 'NO_ACTION' WHEN 'c' THEN 'CASCADE'
                 WHEN 'd' THEN 'SET_DEFAULT' WHEN 'n' THEN 'SET_NULL' ELSE 'RESTRICT' END AS on_delete,
               CASE c.confupdtype WHEN 'a' THEN 'NO_ACTION' WHEN 'c' THEN 'CASCADE'
                 WHEN 'd' THEN 'SET_DEFAULT' WHEN 'n' THEN 'SET_NULL' ELSE 'RESTRICT' END AS on_update
        FROM pg_constraint c
        JOIN pg_class ct ON ct.oid = c.conrelid
        JOIN pg_namespace cn ON cn.oid = ct.relnamespace
        JOIN pg_class pt ON pt.oid = c.confrelid
        JOIN pg_namespace pn ON pn.oid = pt.relnamespace
        CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS keys(child_attnum, parent_attnum, key_ordinal)
        JOIN pg_attribute ca ON ca.attrelid = c.conrelid AND ca.attnum = keys.child_attnum
        JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = keys.parent_attnum
        WHERE c.contype = 'f'
        ORDER BY object_id, keys.key_ordinal`)
    })
  })
}

export async function listRowEstimate(entry, schema, table) {
  // reltuples 为规划器估算（VACUUM/ANALYZE 后更新）；-1 表示从未分析
  return catalogCached(entry, `row:${entry.tabId}:${entry.profile?.database || ''}:${schema}.${table}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        'SELECT GREATEST(reltuples::bigint, 0) AS rows_est FROM pg_class WHERE oid = format(\'%I.%I\', $1, $2)::regclass',
        [schema, table])
      return Number(rows[0]?.rows_est) || 0
    })
  })
}

export async function getIndexDefinition(entry, schema, table, index) {
  return catalogCached(entry, `idx:${entry.tabId}:${entry.profile?.database || ''}:${schema}.${table}:${index}`, async () => {
    return entry.runExclusive(async () => {
      const rows = await entry.impl.queryRows(
        'SELECT indexdef AS definition FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 AND indexname = $3',
        [schema, table, index])
      const row = rows[0]
      if (!row) throw new Error(`索引 ${index} 不存在或已删除。`)
      const def = String(row.definition)
      // pg_indexes 不标主键来源；<table>_pkey 为 PG 约束背书索引的命名惯例（展示件启发式）
      const isPkey = /_pkey$/.test(String(index))
      return {
        definition: def + ';',
        type: (/USING\s+(\w+)/i.exec(def)?.[1] ?? 'btree').toUpperCase(),
        unique: /^CREATE UNIQUE/i.test(def) && !isPkey,
        primaryKey: isPkey,
        uniqueConstraint: false,
        disabled: false,
      }
    })
  })
}
