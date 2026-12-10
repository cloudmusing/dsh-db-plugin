// PostgreSQL 对象脚本生成（对齐 Script as Create/Alter/Drop/Execute 语义）：
// 视图/物化视图 pg_get_viewdef、函数/过程 pg_get_functiondef（服务器原生口径）；表 DDL 自拼装
// （pg_attribute + pg_constraint + pg_attrdef——PG 无 pg_get_tabledef，同 mssql scriptTable 路数）。
// 两段名 "schema"."object"；pg_get_functiondef 自带 OR REPLACE（alter≈create 同文）。

const q = (n) => '"' + String(n).replace(/"/g, '""') + '"'

function routineFilter(kind) {
  if (kind === 'proc') return "p.prokind = 'p'"
  if (kind === 'tvf') return "p.prokind = 'f' AND p.proretset"
  return "p.prokind = 'f' AND NOT p.proretset"
}

function rejectAmbiguous(rows) {
  if (rows.length === 1) return
  const error = new Error(rows.length ? '同名例程存在多个重载，拒绝猜测定义。' : '例程不存在或类型不匹配。')
  error.code = rows.length ? 'overloaded-routine' : 'not-found'
  throw error
}

function fullNameOf({ schema, name }, profileDatabase) {
  const s = String(schema || 'public')
  void profileDatabase   // PG 跨库不可查，schema 段必在当前库
  return `${q(s)}.${q(name)}`
}

async function queryRows(entry, sql, values) {
  return entry.runExclusive(async () => entry.impl.queryRows(sql, values))
}

const TABLE_COLUMNS_SQL = `
  SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
         NOT a.attnotnull AS is_nullable,
         a.attidentity AS identity_kind,
         a.attgenerated AS generated_kind,
         pg_get_expr(d.adbin, d.adrelid, true) AS default_definition,
         col_description(a.attrelid, a.attnum) AS comment,
         EXISTS (SELECT 1 FROM pg_constraint c
                 WHERE c.contype = 'p' AND c.conrelid = a.attrelid
                   AND a.attnum = ANY (c.conkey)) AS is_primary_key
  FROM pg_attribute a
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attrelid = format('%I.%I', $1, $2)::regclass
    AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY a.attnum`

const PKEY_SQL = `
  SELECT c.conname AS name, a.attname AS col
  FROM pg_constraint c
  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
  WHERE c.conrelid = format('%I.%I', $1, $2)::regclass AND c.contype = 'p'
  ORDER BY a.attnum`

/** 表 DDL 拼装（列清单 + 主键约束；IDENTITY/GENERATED/默认值逐列带全）。 */
async function scriptTable(entry, schema, name, mode) {
  const full = `${q(schema)}.${q(name)}`
  if (mode === 'drop') return { text: `DROP TABLE ${full};` }
  if (mode !== 'create') throw new Error(`表不支持该脚本类型：${mode}`)
  const cols = await queryRows(entry, TABLE_COLUMNS_SQL, [schema, name])
  if (!cols.length) throw new Error('未读取到表结构（对象不存在或已被删除）。')
  const lines = []
  for (const c of cols) {
    let line = `  ${q(c.name)} ${c.type}`
    if (c.identity_kind) {
      line += ` GENERATED ${c.identity_kind === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`
    } else if (c.generated_kind) {
      // 生成列：默认值位存的是生成表达式（adbin）
      line += ` GENERATED ALWAYS AS (${c.default_definition}) STORED`
    } else if (c.default_definition) {
      line += ` DEFAULT ${c.default_definition}`
    }
    line += c.is_nullable ? ' NULL' : ' NOT NULL'
    lines.push(line)
  }
  const pk = await queryRows(entry, PKEY_SQL, [schema, name])
  if (pk.length) {
    lines.push(`  CONSTRAINT ${q(pk[0].name)} PRIMARY KEY (${pk.map((r) => q(r.col)).join(', ')})`)
  }
  return { text: `CREATE TABLE ${full} (\n${lines.join(',\n')}\n);` }
}

async function scriptView(entry, schema, name, mode, matview) {
  const full = `${q(schema)}.${q(name)}`
  if (mode === 'drop') return { text: `DROP ${matview ? 'MATERIALIZED VIEW' : 'VIEW'} IF EXISTS ${full};` }
  const rows = await queryRows(entry,
    `SELECT pg_get_viewdef(format('%I.%I', $1, $2)::regclass, true) AS def`, [schema, name])
  const def = rows[0]?.def
  if (!def) throw new Error('对象没有可读取的定义（可能已被删除）。')
  // 普通视图支持 CREATE OR REPLACE（alter 语义）；物化视图无 REPLACE——create/alter 同出 CREATE
  const head = matview
    ? `CREATE MATERIALIZED VIEW ${full} AS`
    : `${mode === 'alter' ? 'CREATE OR REPLACE VIEW' : 'CREATE VIEW'} ${full} AS`
  return { text: `${head}\n${String(def).trimEnd()};` }
}

async function scriptRoutine(entry, schema, name, kind, mode) {
  const full = `${q(schema)}.${q(name)}`
  const kw = kind === 'proc' ? 'PROCEDURE' : 'FUNCTION'
  const filter = routineFilter(kind)
  if (mode === 'drop') {
    const args = await queryRows(entry,
      `SELECT pg_get_function_identity_arguments(p.oid) AS args
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = $1 AND p.proname = $2 AND ${filter}`, [schema, name])
    rejectAmbiguous(args)
    const sig = args[0]?.args ? `(${args[0].args})` : '()'
    return { text: `DROP ${kw} IF EXISTS ${full}${sig};` }
  }
  if (mode === 'execute') {
    const params = await (await import('./catalog.js')).listParameters(entry, schema, name, undefined, kind)
    const args = params.filter((p) => p.ret !== 'RET' && p.out !== 'OUT')
    const lines = args.map((p) => `--   ${p.name} ${p.type} = NULL`)
    const call = kind === 'proc'
      ? `CALL ${full}(${args.map(() => '?').join(', ')});`
      : `SELECT * FROM ${full}(${args.map(() => '?').join(', ')});`
    return { text: `${lines.length ? `-- 参数：\n${lines.join('\n')}\n` : ''}${call}` }
  }
  const rows = await queryRows(entry,
    `SELECT pg_get_functiondef(p.oid) AS def, p.prokind
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = $1 AND p.proname = $2 AND ${filter}`, [schema, name])
  rejectAmbiguous(rows)
  const def = rows[0]?.def
  if (!def) throw new Error('对象没有可读取的定义（可能已被删除）。')
  return { text: mode === 'alter' ? String(def).replace(/^CREATE\s+OR\s+REPLACE\s+/i, 'CREATE OR REPLACE ') : def }
}

/** 按对象类型生成脚本文本。mode: create | alter | drop | execute。 */
export async function scriptObject(entry, { schema, name, kind, mode }) {
  const s = String(schema || 'public')
  const n = String(name ?? '')
  if (!n) throw new Error('缺少对象名。')
  switch (String(kind)) {
    case 'table': return scriptTable(entry, s, n, mode)
    case 'view': return scriptView(entry, s, n, mode, false)
    case 'matview': return scriptView(entry, s, n, mode, true)
    case 'proc':
    case 'func':
    case 'tvf': return scriptRoutine(entry, s, n, String(kind), mode)
    case 'sequence':
      if (mode === 'drop') return { text: `DROP SEQUENCE IF EXISTS ${q(s)}.${q(n)};` }
      throw new Error('序列暂不支持该脚本类型（CREATE/ALTER 可用 pg_dump 口径）。')
    default:
      throw new Error(`不支持为该类型生成脚本：${kind}`)
  }
}
