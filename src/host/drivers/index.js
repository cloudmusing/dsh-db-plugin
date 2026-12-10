// 引擎注册表：engine id → family 驱动模块。驱动差异全部下沉 drivers/<family>/connection.js。
// byEngine 对未知引擎 fail-closed（此前 `?? mssql` 会把 Oracle 档案静默接到 SQL Server 登录）。

import { ENGINE_DEFS, familyOf, isSupportedEngine, normalizeEngine } from '../../shared/engines.js'
import * as mssql from './mssql/connection.js'
import * as mysql from './mysql/connection.js'
import * as postgres from './postgres/connection.js'
import * as sqlite from './sqlite/connection.js'
import * as clickhouse from './clickhouse/connection.js'
import * as trino from './trino/connection.js'
import * as oracle from './oracle/connection.js'

const REGISTRY = { mssql, mysql, postgres, sqlite, clickhouse, trino, oracle }

export const SUPPORTED = Object.keys(ENGINE_DEFS)
export { ENGINE_DEFS, familyOf, isSupportedEngine, normalizeEngine }

export function byEngine(engine) {
  const key = normalizeEngine(engine)
  if (!isSupportedEngine(key)) {
    throw new Error(`暂不支持的数据库引擎：${engine}（当前支持 ${SUPPORTED.join(', ')}）`)
  }
  const family = familyOf(key)
  const impl = REGISTRY[family]
  if (!impl) throw new Error(`引擎族缺少驱动实现：${family}（${key}）`)
  return impl
}

export function disposeDrivers() {
  for (const mod of new Set(Object.values(REGISTRY))) {
    try { mod.disposeAll?.() } catch { /* 引擎级资源清理由各驱动自担 */ }
  }
}
