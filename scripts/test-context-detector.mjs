// 统一补全 · 上下文检测测试：全 type × 引号/注释内抑制 × 多语句窗口 ×
// UPDATE/INSERT/USING/LIMIT × 操作数/续写位 × 点链 × 引号前缀与替换区间。
// 运行：node scripts/test-context-detector.mjs

import { tokenize, statementRangeAt } from '../src/client/completion/scan.js'
import { detectContext } from '../src/client/completion/contextDetector.js'
import * as mysql from '../src/client/completion/dialects/mysql.js'
import * as postgres from '../src/client/completion/dialects/postgres.js'

let passed = 0
let failed = 0
function ok(cond, label) {
  if (cond) passed++
  else { failed++; console.error(`  ✗ ${label}`) }
}
function eq(a, b, label) {
  if (JSON.stringify(a) === JSON.stringify(b)) passed++
  else { failed++; console.error(`  ✗ ${label}\n      got      ${JSON.stringify(a)}\n      expected ${JSON.stringify(b)}`) }
}

const SCAN = { mysql: mysql.scan, postgres: postgres.scan }

function detect(marked, engine = 'mysql') {
  const pos = marked.indexOf('|')
  if (pos < 0) throw new Error('need | marker: ' + marked)
  const text = marked.slice(0, pos) + marked.slice(pos + 1)
  const tokens = tokenize(text, SCAN[engine])
  const range = statementRangeAt(tokens, pos, text.length)
  return { text, pos, tokens, ctx: detectContext({ text, tokens, pos, stmtStart: range.start, stmtEnd: range.end }) }
}
function expectCtx(marked, engine, fields, label) {
  const { ctx } = detect(marked, engine)
  for (const [k, v] of Object.entries(fields)) eq(ctx[k], v, `${label} · ${k}`)
}

// ── 语句起始位 ──
{
  const { ctx } = detect('|')
  eq(ctx.type, 'stmt_start', '空文档=语句起始')
  eq(ctx.from, 0, '空文档 from=0')
  eq(ctx.prefix, '', '空文档 prefix 空')
  expectCtx('   |', 'mysql', { type: 'stmt_start', from: 3 }, '纯空白')
  expectCtx('-- c\n|', 'mysql', { type: 'stmt_start' }, '行注释后')
  expectCtx('/* c */ |', 'mysql', { type: 'stmt_start' }, '块注释后')
  const multi = detect('SELECT 1; |')
  eq(multi.ctx.type, 'stmt_start', '分号后新语句')
  eq(multi.ctx.stmtStart, multi.text.indexOf(';') + 1, 'stmtStart 在分号之后')
  expectCtx('SELECT 1; SELECT |', 'mysql', { type: 'select_list', lastAnchor: 'SELECT' }, '多语句 SELECT 位')
}

// ── SELECT / FROM / JOIN ──
expectCtx('SELECT |', 'mysql', { type: 'select_list', lastAnchor: 'SELECT' }, 'SELECT 后')
expectCtx('SELECT a, | FROM t', 'mysql', { type: 'select_list', lastAnchor: 'SELECT' }, 'SELECT 列表逗号后')
expectCtx('SELECT DISTINCT | FROM t', 'mysql', { type: 'select_list' }, 'SELECT DISTINCT 后')
expectCtx('SELECT * FROM |', 'mysql', { type: 'from_source', lastAnchor: 'FROM' }, 'FROM 后')
expectCtx('SELECT * FROM t JOIN |', 'mysql', { type: 'from_source', lastAnchor: 'JOIN' }, 'JOIN 后')
expectCtx('SELECT * FROM t INNER JOIN |', 'mysql', { type: 'from_source', lastAnchor: 'JOIN' }, 'INNER JOIN 后')
expectCtx('SELECT * FROM t, |', 'mysql', { type: 'from_source', lastAnchor: 'FROM' }, 'FROM 逗号后')
expectCtx('DELETE FROM |', 'mysql', { type: 'from_source', lastAnchor: 'DELETE FROM' }, 'DELETE FROM 后')
expectCtx('SELECT * FROM t WHERE x = 1 UNION SELECT * FROM |', 'mysql',
  { type: 'from_source', lastAnchor: 'FROM' }, 'UNION 后 FROM')

// ── DML 目标位 ──
expectCtx('UPDATE |', 'mysql', { type: 'dml_target', lastAnchor: 'UPDATE' }, 'UPDATE 后')
expectCtx('UPDATE a, | SET x = 1', 'mysql', { type: 'dml_target', lastAnchor: 'UPDATE' }, '多表 UPDATE 逗号后')
expectCtx('INSERT INTO |', 'mysql', { type: 'dml_target', lastAnchor: 'INTO' }, 'INSERT INTO 后')
expectCtx('INSERT |', 'mysql', { type: 'dml_target', lastAnchor: 'INSERT' }, 'INSERT 后')
expectCtx('DELETE |', 'mysql', { type: 'dml_target', lastAnchor: 'DELETE' }, 'DELETE 后')
expectCtx('INSERT INTO t (a) |', 'mysql', { type: 'dml_target', lastAnchor: 'INTO' }, '插入列清单结束后')

// ── 插入列位 / USING 列位 ──
expectCtx('INSERT INTO t (|', 'mysql', { type: 'insert_columns', lastAnchor: 'INTO' }, 'INSERT 列清单开括号')
expectCtx('INSERT INTO t (a, |', 'mysql', { type: 'insert_columns', lastAnchor: 'INTO' }, 'INSERT 列清单逗号后')
expectCtx('WITH x AS (SELECT 1) INSERT INTO t (|', 'mysql', { type: 'insert_columns' }, 'CTE 后 INSERT 列位')
expectCtx('INSERT INTO t SELECT | FROM u', 'mysql', { type: 'select_list', lastAnchor: 'SELECT' }, 'INSERT SELECT 列表位')
expectCtx('SELECT * FROM a JOIN b USING (|', 'mysql', { type: 'insert_columns', lastAnchor: 'USING' }, 'JOIN USING 列位')

// ── 点链 ──
{
  expectCtx('SELECT a.| FROM t', 'mysql', { type: 'member_access', qualifier: 'a', prefix: '', lastAnchor: '.' }, 'a. 点链')
  const r = detect('SELECT a.us| FROM t')
  eq(r.ctx.type, 'member_access', 'a.us 点链')
  eq(r.ctx.qualifier, 'a', 'a.us qualifier')
  eq(r.ctx.prefix, 'us', 'a.us prefix')
  eq(r.ctx.from, r.text.indexOf('us'), 'a.us from=词首')
  expectCtx('SELECT `a`.| FROM `t`', 'mysql', { type: 'member_access', qualifier: 'a' }, '反引号点链（MySQL）')
  expectCtx('SELECT "a".| FROM "t"', 'postgres', { type: 'member_access', qualifier: 'a' }, '双引号点链（PG）')
  expectCtx('SELECT public.| FROM public.users', 'postgres', { type: 'member_access', qualifier: 'public' }, 'schema 点链')
  expectCtx('SELECT * FROM webdb.|', 'mysql', { type: 'member_access', qualifier: 'webdb' }, 'FROM 库名点链')
  const q = detect('SELECT `us|', 'mysql')
  eq(q.ctx.prefix, 'us', '反引号内 prefix 去引号')
  eq(q.ctx.from, q.text.indexOf('`') + 1, '反引号内 from 指向引号后')
  eq(q.ctx.replaceTo, q.pos, '反引号内替换到 token 尾（保留闭引号）')
}

// ── 谓词/操作数位 ──
expectCtx('SELECT * FROM t WHERE |', 'mysql', { type: 'predicate', lastAnchor: 'WHERE', operand: false, afterOperand: false }, 'WHERE 后')
{
  expectCtx('WHERE x = |', 'mysql', { type: 'predicate', operand: true, predTail: true }, '运算符后=操作数位')
  expectCtx('WHERE x = 1 |', 'mysql', { type: 'predicate', operand: false, afterOperand: true, predTail: false }, '字面量后=续写位')
  expectCtx('WHERE x AND |', 'mysql', { type: 'predicate', operand: true }, 'AND 后=操作数位')
  expectCtx('WHERE x IN (|', 'mysql', { type: 'predicate', operand: true }, 'IN 开括号后=操作数位')
  expectCtx('WHERE x IN (1, |', 'mysql', { type: 'predicate', operand: true }, 'IN 列表逗号后=操作数位')
  expectCtx('WHERE (x = 1) |', 'mysql', { type: 'predicate', afterOperand: true }, '谓词括号后=续写位')
  expectCtx('SELECT * FROM a JOIN b ON a.x = b.y |', 'mysql', { type: 'predicate', lastAnchor: 'ON', afterOperand: true }, 'ON 条件完成后')
  expectCtx('SELECT * FROM t HAVING COUNT(*) > |', 'mysql', { type: 'predicate', operand: true }, 'HAVING 比较符后')
  expectCtx('SELECT * FROM t WHERE x ILIKE |', 'postgres', { type: 'predicate', operand: true }, 'PG ILIKE 后')
}

// ── SET / VALUES / ON DUPLICATE ──
expectCtx('UPDATE t SET |', 'mysql', { type: 'set_value', lastAnchor: 'SET', operand: false }, 'SET 后=列位')
expectCtx('UPDATE t SET a = |', 'mysql', { type: 'set_value', operand: true }, 'SET 赋值符后=操作数位')
expectCtx('UPDATE t SET a = 1 |', 'mysql', { type: 'set_value', afterOperand: true }, 'SET 字面量后=续写位')
expectCtx('UPDATE t SET a = 1, |', 'mysql', { type: 'set_value', operand: false, afterOperand: false }, 'SET 同层逗号后=下一列位')
expectCtx('UPDATE t SET a = f(x, |', 'mysql', { type: 'set_value', operand: true }, '函数参数逗号后=操作数位')
expectCtx('UPDATE t SET a = 1, b = |', 'mysql', { type: 'set_value', operand: true }, '多赋值第二列操作数位')
expectCtx('INSERT INTO t (a) VALUES (1) ON DUPLICATE KEY UPDATE |', 'mysql',
  { type: 'set_value', lastAnchor: 'UPDATE' }, 'MySQL ON DUPLICATE KEY UPDATE 列位')
expectCtx('INSERT INTO t (a) VALUES (1) ON CONFLICT (a) DO UPDATE SET b = |', 'postgres',
  { type: 'set_value', lastAnchor: 'SET', operand: true }, 'PG ON CONFLICT DO UPDATE SET')
expectCtx('INSERT INTO t VALUES (|', 'mysql', { type: 'values_list', valuesInParen: true }, 'VALUES 括号内')
expectCtx('INSERT INTO t VALUES (1 |', 'mysql', { type: 'values_list', valuesInParen: true }, 'VALUES 值后仍在括号内')
expectCtx('INSERT INTO t VALUES (1) |', 'mysql', { type: 'values_list', valuesInParen: false }, 'VALUES 闭括号后')

// ── GROUP/ORDER/LIMIT ──
expectCtx('SELECT * FROM t GROUP BY |', 'mysql', { type: 'group_by', lastAnchor: 'GROUP BY' }, 'GROUP BY 后')
expectCtx('SELECT * FROM t GROUP BY a, |', 'mysql', { type: 'group_by' }, 'GROUP BY 逗号后')
expectCtx('SELECT * FROM t ORDER BY |', 'mysql', { type: 'order_by', lastAnchor: 'ORDER BY' }, 'ORDER BY 后')
expectCtx('SELECT * FROM t ORDER BY a DESC |', 'mysql', { type: 'order_by' }, 'ORDER BY DESC 后')
expectCtx('SELECT * FROM t LIMIT |', 'mysql', { type: 'limit_clause', lastAnchor: 'LIMIT' }, 'LIMIT 后')
expectCtx('SELECT * FROM t LIMIT 10 |', 'mysql', { type: 'limit_clause' }, 'LIMIT 数字后')

// ── 字面量/注释内抑制 ──
{
  eq(detect("SELECT * FROM t WHERE 'abc|", 'mysql').ctx.inLiteral, true, '单引号内抑制')
  eq(detect('SELECT * FROM t WHERE x = # abc|', 'mysql').ctx.inLiteral, true, 'MySQL # 注释内抑制')
  eq(detect('SELECT * FROM t -- abc|', 'mysql').ctx.inLiteral, true, 'MySQL -- 注释内抑制')
  eq(detect('SELECT "abc|', 'mysql').ctx.inLiteral, true, 'MySQL 双引号=字符串内抑制')
  eq(detect('SELECT * FROM t /* a /* b */|', 'postgres').ctx.inLiteral, true, 'PG 嵌套块注释内抑制')
  eq(detect('SELECT $tag$ abc|', 'postgres').ctx.inLiteral, true, 'PG 美元引号内抑制')
  eq(detect('SELECT `a|', 'mysql').ctx.inLiteral, false, '反引号标识符不是字面量')
}

// ── 词法：注释/引号规则（MySQL -- 必须后跟空白；PG 嵌套注释）──
{
  const myDash = tokenize('--x', mysql.scan)
  ok(!myDash.some((t) => t.type === 'comment'), 'MySQL --x 不是注释')
  const myDash2 = tokenize('-- x', mysql.scan)
  ok(myDash2.some((t) => t.type === 'comment'), 'MySQL -- x 是注释')
  const myHash = tokenize('# x', mysql.scan)
  ok(myHash.some((t) => t.type === 'comment'), 'MySQL # 是注释')
  const pgNest = tokenize('/* a /* b */ c */', postgres.scan)
  eq(pgNest.filter((t) => t.type === 'comment').length, 1, 'PG 嵌套块注释整段一个 token')
  const pgDollar = tokenize('$f$ a $f$', postgres.scan)
  eq(pgDollar[0].type, 'string', 'PG 美元引号=字符串')
  const myDq = tokenize('"abc"', mysql.scan)
  eq(myDq[0].type, 'string', 'MySQL 双引号=字符串')
  const pgDq = tokenize('"abc"', postgres.scan)
  eq(pgDq[0].type, 'quoted', 'PG 双引号=标识符')
}

// ── 语句边界：字符串内分号不切语句 ──
{
  const r = detect("SELECT * FROM t WHERE x = 'a;b'; |")
  eq(r.ctx.type, 'stmt_start', '字符串分号不切语句（光标新句）')
  const semi = r.text.lastIndexOf(';')
  ok(r.ctx.stmtStart > semi - 5, 'stmtStart 只认真实分号')
  const q = detect("SELECT * FROM t WHERE x = 'a;b' |")
  eq(q.ctx.type, 'predicate', '字符串分号不影响谓词上下文')
}

console.log(failed ? `test-context-detector: ${failed} failed` : `test-context-detector: ok (${passed})`)
process.exit(failed ? 1 : 0)
