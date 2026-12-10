// 脚本生成分派层：按 profile.engine 的 family 路由到 drivers/<family>/scripting.js。
// 导出签名与原单引擎版一致（scriptObject(entry, {database, schema, name, kind, mode}) → {text}）。

import { familyOf } from '../shared/engines.js'
import * as mssql from './drivers/mssql/scripting.js'
import * as mysql from './drivers/mysql/scripting.js'
import * as postgres from './drivers/postgres/scripting.js'
import * as sqlite from './drivers/sqlite/scripting.js'
import * as clickhouse from './drivers/clickhouse/scripting.js'
import * as trino from './drivers/trino/scripting.js'
import * as oracle from './drivers/oracle/scripting.js'

const SCRIPTERS = { mssql, mysql, postgres, sqlite, clickhouse, trino, oracle }

function scripterOf(entry) {
  const family = familyOf(entry)
  const mod = SCRIPTERS[family]
  if (!mod) throw new Error(`引擎族缺少脚本实现：${family}（${entry?.profile?.engine ?? '未知'}）`)
  return mod
}

export async function scriptObject(entry, spec) {
  return scripterOf(entry).scriptObject(entry, spec)
}
