// PG 语句切分器（P0-b）：$$（含 $tag$ 嵌套语义=同 tag 闭合）、E'' 反斜杠转义、U&''、'' 与 "" 双写
// 转义、-- 与块注释、';' 界、空段剔除；$1 占位/标识符内 $ 不误吞（歧义保守=整段一条）。
import assert from 'node:assert/strict'
import { splitStatements } from '../src/host/drivers/postgres/splitter.js'

const cases = [
  ['SELECT 1', ['SELECT 1']],
  ['SELECT 1; SELECT 2', ['SELECT 1', 'SELECT 2']],
  ['SELECT 1;\n-- 注释\nSELECT 2;', ['SELECT 1', '-- 注释\nSELECT 2'], '语句段可含前导注释（随语句整发，服务器无害）'],
  ['/* 块注释; 含分号 */ SELECT 1', ['/* 块注释; 含分号 */ SELECT 1']],
  ["SELECT 'a;b' || 'it''s'", ["SELECT 'a;b' || 'it''s'"]],
  ['SELECT "weird;name" FROM t', ['SELECT "weird;name" FROM t']],
  ['SELECT "say ""hi""; ok"', ['SELECT "say ""hi""; ok"']],
  ["SELECT E'a\\'; b' , 1", ["SELECT E'a\\'; b' , 1"], "E'' 内 \\' 不闭串"],
  ["SELECT U&'d\\0061t;+a'", ["SELECT U&'d\\0061t;+a'"]],
  // $$ 块串：函数体
  [
    "SELECT 1; DO $$ BEGIN EXECUTE 'DROP TABLE x'; END $$; SELECT 2",
    ['SELECT 1', "DO $$ BEGIN EXECUTE 'DROP TABLE x'; END $$", 'SELECT 2'],
  ],
  // $tag$ 与嵌套不同 tag
  [
    'SELECT $fn$ body ; $$ inner $$ ; end $fn$; SELECT 2',
    ['SELECT $fn$ body ; $$ inner $$ ; end $fn$', 'SELECT 2'],
  ],
  // 同 tag 才闭合：$a$ … $b$ 不闭 $a$
  ['SELECT $a$ x $b$ y $a$; SELECT 2', ['SELECT $a$ x $b$ y $a$', 'SELECT 2']],
  // $1 占位与标识符 $：不吞
  ['SELECT $1; SELECT $2', ['SELECT $1', 'SELECT $2']],
  ['SELECT a$b; SELECT 2', ['SELECT a$b', 'SELECT 2']],
  // 空段剔除：纯注释/空白段不产语句
  ['\n;\n-- only comment\n;\n', []],
  // 未闭合 $$：保守吞到串尾（一条）
  ['SELECT $$ unterminated; SELECT 2', ['SELECT $$ unterminated; SELECT 2']],
]
for (const [sql, expect, label] of cases) {
  const got = splitStatements(sql)
  assert.deepEqual(got, expect, `${label ?? sql} → ${JSON.stringify(got)}`)
}
assert.deepEqual(splitStatements(null), [])
assert.deepEqual(splitStatements(''), [])
console.log('test-pg-splitter: ok')
