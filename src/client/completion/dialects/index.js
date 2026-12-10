// 方言注册：CM 方言关键字底座（spec.keywords）+ 共享子句组 + 方言函数/词法补丁。

import { MySQL, MariaSQL, PostgreSQL, SQLite, PLSQL, StandardSQL } from '@codemirror/lang-sql'
import { KEYWORD_GROUPS } from '../dialect-data.js'
import * as mysql from './mysql.js'
import * as postgres from './postgres.js'

// 新引擎族群复用最近邻词法配置（补全只是建议，执行正确性由驱动负责）
const sqlite = {
  cm: SQLite,
  scan: {
    lineComments: ['--'], hashComments: false, dashCommentNeedsSpace: false,
    nestedBlockComments: false, backslashEscapes: false, doubleQuote: 'ident',
    backtick: true, dollarQuoted: false,
  },
  functions: ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'IFNULL', 'NULLIF', 'CAST', 'LENGTH',
    'LOWER', 'UPPER', 'TRIM', 'SUBSTR', 'SUBSTRING', 'REPLACE', 'ROUND', 'ABS', 'DATE', 'TIME',
    'DATETIME', 'JULIANDAY', 'STRFTIME', 'PRINTF', 'TYPEOF', 'JSON_EXTRACT', 'ROW_NUMBER', 'RANK'],
  groupPatches: { stmtStart: ['PRAGMA', 'ATTACH', 'DETACH', 'REINDEX', 'VACUUM', 'EXPLAIN'] },
  extraKeywords: ['PRAGMA', 'ATTACH', 'DETACH', 'WITHOUT', 'ROWID', 'GLOB', 'REGEXP'],
}
const clickhouse = {
  cm: StandardSQL,
  scan: {
    lineComments: ['--'], hashComments: true, dashCommentNeedsSpace: false,
    nestedBlockComments: false, backslashEscapes: true, doubleQuote: 'string',
    backtick: true, dollarQuoted: false,
  },
  functions: ['count', 'sum', 'avg', 'min', 'max', 'uniq', 'uniqExact', 'groupArray', 'groupUniqArray',
    'argMax', 'argMin', 'quantile', 'now', 'today', 'toDate', 'toDateTime', 'formatDateTime',
    'toString', 'toInt64', 'toUInt64', 'toFloat64', 'if', 'multiIf', 'coalesce', 'nullIf',
    'splitByChar', 'arrayJoin', 'length', 'lower', 'upper', 'substring', 'concat'],
  groupPatches: { stmtStart: ['OPTIMIZE', 'SYSTEM', 'TRUNCATE', 'RENAME', 'ATTACH', 'DETACH', 'EXCHANGE'] },
  extraKeywords: ['PREWHERE', 'SAMPLE', 'FINAL', 'SETTINGS', 'FORMAT', 'ENGINE', 'TTL', 'ARRAY', 'TUPLE', 'MATERIALIZED'],
}
const trino = {
  cm: StandardSQL,
  scan: {
    lineComments: ['--'], hashComments: false, dashCommentNeedsSpace: false,
    nestedBlockComments: false, backslashEscapes: false, doubleQuote: 'ident',
    backtick: false, dollarQuoted: false,
  },
  functions: ['count', 'sum', 'avg', 'min', 'max', 'approx_distinct', 'array_agg', 'map_agg',
    'date_trunc', 'date_diff', 'date_add', 'format_datetime', 'parse_datetime', 'regexp_like',
    'regexp_extract', 'json_extract', 'json_extract_scalar', 'cast', 'try_cast', 'coalesce',
    'lower', 'upper', 'trim', 'substr', 'concat', 'row_number', 'rank', 'lag', 'lead'],
  groupPatches: { stmtStart: ['SHOW', 'DESCRIBE', 'EXPLAIN', 'PREPARE', 'EXECUTE', 'DEALLOCATE'] },
  extraKeywords: ['UNNEST', 'TABLESAMPLE', 'FETCH', 'TRY_CAST', 'STRUCT', 'MAP', 'ROW', 'WITH ORDINALITY'],
}
const oracle = {
  cm: PLSQL,
  scan: {
    lineComments: ['--'], hashComments: false, dashCommentNeedsSpace: false,
    nestedBlockComments: false, backslashEscapes: false, doubleQuote: 'ident',
    backtick: false, dollarQuoted: false,
  },
  functions: ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'NVL', 'NVL2', 'NULLIF', 'COALESCE', 'DECODE',
    'TO_CHAR', 'TO_DATE', 'TO_NUMBER', 'TRUNC', 'ROUND', 'SUBSTR', 'INSTR', 'LENGTH', 'UPPER',
    'LOWER', 'TRIM', 'REPLACE', 'SYSDATE', 'SYSTIMESTAMP', 'ROW_NUMBER', 'RANK', 'DENSE_RANK',
    'LAG', 'LEAD', 'LISTAGG', 'REGEXP_LIKE', 'REGEXP_REPLACE', 'JSON_VALUE'],
  groupPatches: { stmtStart: ['DECLARE', 'BEGIN', 'GRANT', 'REVOKE', 'ANALYZE', 'FLASHBACK', 'COMMENT'] },
  extraKeywords: ['DUAL', 'ROWNUM', 'ROWID', 'CONNECT', 'PRIOR', 'START', 'BULK', 'COLLECT', 'PRAGMA', 'EXCEPTION'],
}

const BASE = {
  mysql: { cm: MySQL, ...mysql },
  mariadb: { cm: MariaSQL, ...mysql },
  tidb: { cm: MySQL, ...mysql },
  oceanbase: { cm: MySQL, ...mysql },
  postgres: { cm: PostgreSQL, ...postgres },
  kingbase: { cm: PostgreSQL, ...postgres },
  opengauss: { cm: PostgreSQL, ...postgres },
  sqlite,
  clickhouse,
  trino,
  oracle,
}

const cache = new Map()

// 表源后不能当别名的结构词（spec 里大量非保留关键字仍可作列名/别名，不能全拦）
const ALIAS_STOPS = new Set([
  'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER', 'NATURAL',
  'ON', 'USING', 'GROUP', 'ORDER', 'BY', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'INTERSECT',
  'EXCEPT', 'SET', 'VALUES', 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'RETURNING', 'WITH',
  'AS', 'AND', 'OR', 'NOT', 'INTO', 'FOR', 'WINDOW', 'TABLESAMPLE', 'LATERAL', 'ONLY',
  'CONFLICT', 'DO', 'DEFAULT', 'ASC', 'DESC', 'NULLS', 'FIRST', 'LAST', 'FETCH', 'NEXT',
])

function mergeGroups(patches) {
  const out = {}
  for (const [k, words] of Object.entries(KEYWORD_GROUPS)) out[k] = [...words]
  for (const [k, words] of Object.entries(patches ?? {})) {
    out[k] = [...new Set([...(out[k] ?? []), ...words])]
  }
  return out
}

function build(name) {
  const cfg = BASE[name]
  const cmDialect = cfg.cm
  const specWords = String(cmDialect?.spec?.keywords ?? '')
    .split(/\s+/).filter(Boolean).map((w) => w.toUpperCase())
  const keywordGroups = mergeGroups(cfg.groupPatches)
  const list = [...new Set([
    ...specWords,
    ...Object.values(keywordGroups).flat(),
    ...(cfg.extraKeywords ?? []).map((w) => w.toUpperCase()),
  ])]
  const keywords = new Set(list)
  const reserved = new Set([...keywords, ...ALIAS_STOPS])
  // 多词关键字拆成单词也进保留集（GROUP BY 的 BY 已单列，这里兜底）
  for (const k of keywords) for (const w of k.split(/\s+/)) reserved.add(w)
  return {
    name,
    cmDialect,
    scan: cfg.scan,
    functions: cfg.functions,
    keywordGroups,
    keywordList: list,
    keywords,
    reserved,
    snippets: null,   // 由 dialect-data 的 SNIPPETS[name] 提供
  }
}

export function getDialect(name) {
  if (!BASE[name]) return null
  if (!cache.has(name)) cache.set(name, build(name))
  return cache.get(name)
}
