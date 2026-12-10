// 目录查询分派层：按 profile.engine 的 family 路由到 drivers/<family>/catalog.js。
// 未知引擎 fail-closed（不再回落 mssql）；缓存/单飞/失效在 drivers/cache.js。

import { familyOf } from '../shared/engines.js'
import * as mssql from './drivers/mssql/catalog.js'
import * as mysql from './drivers/mysql/catalog.js'
import * as postgres from './drivers/postgres/catalog.js'
import * as sqlite from './drivers/sqlite/catalog.js'
import * as clickhouse from './drivers/clickhouse/catalog.js'
import * as trino from './drivers/trino/catalog.js'
import * as oracle from './drivers/oracle/catalog.js'
import { clearCatalogCache } from './drivers/cache.js'

export { clearCatalogCache }
export { indexDefinitionText } from './drivers/mssql/catalog.js'

const CATALOGS = { mssql, mysql, postgres, sqlite, clickhouse, trino, oracle }

function catOf(entry) {
  const family = familyOf(entry)
  const cat = CATALOGS[family]
  if (!cat) throw new Error(`引擎族缺少目录实现：${family}（${entry?.profile?.engine ?? '未知'}）`)
  return cat
}

export function listDatabases(entry) { return catOf(entry).listDatabases(entry) }
export function listObjects(entry, database, schema) { return catOf(entry).listObjects(entry, database, schema) }
export function listColumns(entry, schema, table, database) { return catOf(entry).listColumns(entry, schema, table, database) }
export function listParameters(entry, schema, name, database, kind) { return catOf(entry).listParameters(entry, schema, name, database, kind) }
export async function listRoutineOverloads(entry, schema, name, database, kind) {
  const fn = catOf(entry).listRoutineOverloads
  return fn ? fn(entry, schema, name, database, kind) : 1
}
export function listForeignKeys(entry, database) { return catOf(entry).listForeignKeys(entry, database) }
export function listRowEstimate(entry, schema, table, database) { return catOf(entry).listRowEstimate(entry, schema, table, database) }
export function getIndexDefinition(entry, schema, table, index, database) { return catOf(entry).getIndexDefinition(entry, schema, table, index, database) }
