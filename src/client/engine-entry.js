// 引擎语言服务 chunk（P3）：MySQL/PostgreSQL 的补全建议/语法校验/格式化/片段——
// 纯数据与算法服务，**零 @codemirror 依赖**（主 bundle 持有 CodeMirror，chunk 捆第二份会炸
// instanceof——方案 §5 裁定）。构建为 lib/client.engine.js（cjs factory 契约 + chunk 字段），
// 主 bundle 经平台 require.async('./client.engine.js') 懒加载。
//
// dt-sql-parser 4.6.1 实测口径：
//  - getSuggestionAtCaretPosition(sql, {lineNumber, column})：1 基行列；
//    返回 {syntax:[{syntaxContextType:'table'|'column'|'function'|…, wordRanges}], keywords:[…]}
//    —— SELECT 位的关键字表混入字符集/隔离级等长尾词，这里按上下文位截断；
//  - validate(sql) → [{startLine,endLine,startColumn,endColumn,message}]（1 基）；
//  - getAllEntities(sql)：CTE/派生表/别名/列实体（供后续深度功能，P3 只瘦身导出）。

import { MySQL, PostgreSQL, TrinoSQL, GenericSQL } from 'dt-sql-parser'
import { format as fmt } from 'sql-formatter'
import { SNIPPETS as SNIPPET_DATA } from './completion/dialect-data.js'

const MAKERS = {
  mysql: () => new MySQL(),
  postgres: () => new PostgreSQL(),
  trino: () => new TrinoSQL(),
  generic: () => new GenericSQL(),
}
// 引擎 → 解析器底座：MySQL/PG 家族共用；SQLite/ClickHouse/Oracle 用通用 SQL 语法（仅做建议/诊断）
const PARSER_OF = {
  mariadb: 'mysql', tidb: 'mysql', oceanbase: 'mysql',
  kingbase: 'postgres', opengauss: 'postgres',
  sqlite: 'generic', clickhouse: 'generic', oracle: 'generic',
}
const makerOf = (engine) => {
  const key = PARSER_OF[engine] ?? engine
  const mk = MAKERS[key]
  if (!mk) throw new Error(`该引擎没有语法解析器（${engine}）。`)
  return mk
}
// 注意：**不缓存解析器实例**——dt-sql-parser 的 ANTLR 预测上下文缓存跨方言互相污染
//（实测：MySQL suggest 后 PostgreSQL suggest 返回空 syntax），每次新建隔离。

/** 补全建议（纯数据）。caret：{lineNumber, column}（1 基）。 */
export function suggest(engine, sql, caret) {
  const s = makerOf(engine)().getSuggestionAtCaretPosition(String(sql ?? ''), caret)
  const syntax = (s?.syntax ?? []).slice(0, 4).map((x) => ({
    expected: x.syntaxContextType ?? '',
    typed: (x.wordRanges ?? []).map((w) => w.text).join(''),
  }))
  return { syntax, keywords: (s?.keywords ?? []).slice(0, 80) }
}

/** 语法校验 → 诊断（1 基行列，主侧换算 CodeMirror 偏移）。 */
export function validate(engine, sql) {
  return (makerOf(engine)().validate(String(sql ?? '')) ?? []).slice(0, 20).map((e) => ({
    fromLine: e.startLine, fromCol: e.startColumn,
    toLine: e.endLine ?? e.startLine, toCol: e.endColumn ?? e.startColumn,
    message: e.message ?? '语法错误',
  }))
}

/** SQL 内实体瘦身导出（CTE/派生表/别名/列——后续 joincond 级功能用）。 */
export function entities(engine, sql) {
  return (makerOf(engine)().getAllEntities(String(sql ?? '')) ?? []).slice(0, 100)
    .map((e) => ({ type: e.entityContextType ?? '', text: e.text ?? '', line: e.position?.line ?? 0 }))
}

const FORMAT_LANG = {
  mssql: 'transactsql', azuresql: 'transactsql',
  mysql: 'mysql', mariadb: 'mariadb', tidb: 'tidb', oceanbase: 'mysql',
  postgres: 'postgresql', kingbase: 'postgresql', opengauss: 'postgresql',
  sqlite: 'sqlite', clickhouse: 'sql', trino: 'trino', oracle: 'plsql',
}

/** 方言格式化（sql-formatter；mssql 走主 bundle 的 LegacySQL 口径不进本 chunk）。 */
export function formatSql(engine, sql) {
  return fmt(String(sql ?? ''), { language: FORMAT_LANG[engine] ?? 'mysql', tabWidth: 4 })
}

const SNIPPETS = Object.fromEntries(Object.entries(SNIPPET_DATA).map(([engine, list]) => [
  engine,
  list.map((s) => ({ label: s.prefix, detail: s.description, apply: s.body })),
]))
const SNIPPET_FAMILY = { mariadb: 'mysql', tidb: 'mysql', oceanbase: 'mysql', kingbase: 'postgres', opengauss: 'postgres' }

export function snippetsFor(engine) {
  return SNIPPETS[engine] ?? SNIPPETS[SNIPPET_FAMILY[engine]] ?? []
}
