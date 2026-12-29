// 位期望层测试（方案 内部设计文档 §11）：
// 纯函数层（expectationAt / statementStartBefore / 谓词门）+ 端到端（makeCompletionSource + 目录桩）。
// 运行：node scripts/test-expectation.mjs

import {
  allowedAt, relaxAtStatementBoundary, expectationAt, statementStartBefore,
  EXPECT, GATE_PRED_TAIL, GATE_PRED_TAIL_ON, GATE_PRED_CONNECTIVE,
  GATE_PRED_CONNECTIVE_ON, GATE_PRED_OPERAND, GATE_AFTER_CTE_NAME, GATE_TYPE, GATE_DDL_OBJECT,
  GATE_AFTER_TABLE_SOURCE_NO_WITH,
} from '../src/client/keywordgate.js'
import { tokenize } from '../src/client/keywordgate.js'

let passed = 0
let failed = 0
function ok(cond, label) {
  if (cond) passed++
  else { failed++; console.error(`  ✗ ${label}`) }
}
function eq(a, b, label) {
  const good = JSON.stringify(a) === JSON.stringify(b)
  if (!good) { failed++; console.error(`  ✗ ${label}\n      got      ${JSON.stringify(a)}\n      expected ${JSON.stringify(b)}`) }
  else passed++
}

/** 末词起点（B 同口径字符集回扫）。 */
function wordStartOf(text) {
  let i = text.length
  while (i > 0 && /[A-Za-z0-9_$#@.[\]]/.test(text[i - 1])) i--
  return i
}
/** B 通道组合：allowedAt → relax → expectationAt。 */
function expAt(text, opts = {}) {
  const ws = wordStartOf(text)
  const prefix = text.slice(ws)
  let gate = allowedAt(text, ws)
  gate = relaxAtStatementBoundary(text, ws, prefix, gate)
  return expectationAt({ text, wordStart: ws, prefix, gate, snippetTriggers: opts.snippetTriggers })
}

// ── 1. 谓词子态（§11.1）──
console.log('■ 谓词子态')
eq(expAt('WHERE o.Status li'), EXPECT.PRED_TAIL, '列名后 = 谓词尾')
eq(expAt('WHERE o.Status = 1 li'), EXPECT.PRED_CONNECTIVE, '条件完整 = 连接词位')
eq(expAt('WHERE o.Status = li'), EXPECT.PRED_OPERAND, '等号后 = 操作数')
eq(expAt('WHERE o.Status LIKE li'), EXPECT.PRED_OPERAND, 'LIKE 后 = 操作数')
eq(expAt('WHERE a.x = 1 AND li'), EXPECT.PRED_OPERAND, 'AND 后 = 操作数')
eq(expAt('WHERE a.x BETWEEN 1 AND li'), EXPECT.PRED_OPERAND, 'BETWEEN-AND 后 = 操作数')
eq(expAt('WHERE a.x BETWEEN 1 AND 2 li'), EXPECT.PRED_CONNECTIVE, 'BETWEEN 完整 = 连接词')
eq(expAt('WHERE a.x IS NULL li'), EXPECT.PRED_CONNECTIVE, 'IS NULL 后 = 连接词')
eq(expAt('WHERE a.x IN (1,2) li'), EXPECT.PRED_CONNECTIVE, 'IN 列表后 = 连接词')
eq(expAt('WHERE EXISTS (SELECT 1) li'), EXPECT.PRED_CONNECTIVE, 'EXISTS 后 = 连接词')
eq(expAt('ON a.id = b.id li'), EXPECT.PRED_CONNECTIVE, 'ON 条件完整 = 连接词')
eq(expAt('WHERE a.fGoodsID = 123 AND a.fGoodsName l'), EXPECT.PRED_TAIL, '多谓词：AND 新段未写完 = 谓词尾（前段 = 不算）')
eq(expAt('WHERE a.x = 1 AND b l'), EXPECT.PRED_TAIL, 'AND 后新段 = 谓词尾')
eq(expAt('WHERE a.x = 1 OR b l'), EXPECT.PRED_TAIL, 'OR 后新段 = 谓词尾')
eq(expAt('WHERE a.x = 1 AND b = 2 li'), EXPECT.PRED_CONNECTIVE, '本段已有 = = 连接词')
eq(expAt('WHERE a.x = 1 AND b IN (1,2) li'), EXPECT.PRED_CONNECTIVE, '本段已有 IN = 连接词')
eq(expAt('WHERE a BETWEEN 1 AND b li'), EXPECT.PRED_CONNECTIVE, 'BETWEEN 上界写完 = 连接词（BETWEEN 的 AND 不当分段锚）')
eq(expAt('WHERE a=1 AND b BETWEEN 2 AND 3 li'), EXPECT.PRED_CONNECTIVE, '连接词段内 BETWEEN 完整 = 连接词')
eq(expAt('ON a.x = 1 AND b.y l'), EXPECT.PRED_TAIL, 'ON 多谓词：AND 新段 = 谓词尾')
eq(expAt('WHERE a.fSizeDesc NOT l'), EXPECT.PRED_TAIL, 'x NOT（操作数后）= 谓词尾（NOT LIKE 形态）')
eq(expAt('WHERE NOT l'), EXPECT.PRED_OPERAND, '前置否定 NOT = 操作数位')
eq(expAt('WHERE a = 1 AND NOT l'), EXPECT.PRED_OPERAND, '连接词后 NOT = 操作数位')
eq(expAt('WHERE a IS NOT l'), EXPECT.PRED_OPERAND, 'IS 后 NOT = 操作数位（IS NOT NULL）')
eq(expAt('WHERE a BETWEEN 1 AND NOT l'), EXPECT.PRED_OPERAND, 'BETWEEN-AND 后 NOT = 操作数位')
eq(expAt('ON a = b AND c NOT l'), EXPECT.PRED_TAIL, 'ON 区 x NOT = 谓词尾')

// ── 1b. 状态机形态（旧启发式表达不了的谓词语法形态）──
console.log('■ 状态机形态')
eq(expAt('WHERE l'), EXPECT.PRED_OPERAND, '锚后空段 = 操作数位')
eq(expAt('SELECT * FROM t o HAVING l'), EXPECT.PRED_OPERAND, 'HAVING 空段 = 操作数位')
eq(expAt('WHERE a LIKE \'x%\' ESCAPE \'!\' li'), EXPECT.PRED_CONNECTIVE, 'LIKE…ESCAPE 完整 = 连接词')
eq(expAt("WHERE a LIKE 'x' ESCAPE l"), EXPECT.PRED_OPERAND, 'ESCAPE 后 = 操作数（值）')
eq(expAt('WHERE a NOT IN (1) li'), EXPECT.PRED_CONNECTIVE, 'NOT IN 完整 = 连接词')
eq(expAt("WHERE a NOT LIKE 'x' li"), EXPECT.PRED_CONNECTIVE, 'NOT LIKE 完整 = 连接词')
eq(expAt('WHERE a NOT BETWEEN 1 AND 2 li'), EXPECT.PRED_CONNECTIVE, 'NOT BETWEEN 完整 = 连接词')
eq(expAt('WHERE a * 2 li'), EXPECT.PRED_TAIL, '算术后无比较 = 谓词尾')
eq(expAt('WHERE a = 1 + 2 li'), EXPECT.PRED_CONNECTIVE, '比较右算术续写完整 = 连接词')
eq(expAt('WHERE a = 1 + li'), EXPECT.PRED_OPERAND, '算术运算后 = 操作数')
eq(expAt('WHERE a = -1 li'), EXPECT.PRED_CONNECTIVE, '一元负号后完整 = 连接词')
eq(expAt('WHERE NULL l'), EXPECT.PRED_TAIL, 'NULL 作操作数 = 谓词尾')
eq(expAt('WHERE NOT EXISTS (SELECT 1) li'), EXPECT.PRED_CONNECTIVE, 'NOT EXISTS(子查询) 完整 = 连接词')
eq(expAt('WHERE a IN @t li'), EXPECT.PRED_CONNECTIVE, 'IN 表变量完整 = 连接词')
eq(expAt('WHERE CASE WHEN a=1 THEN 1 ELSE 2 END li'), EXPECT.PRED_TAIL, 'CASE 块即操作数（块内 = 不泄漏）= 谓词尾')
eq(expAt('WHERE CASE WHEN a=1 THEN 1 li'), EXPECT.GENERAL, 'CASE 未闭合 = 不猜')
eq(expAt("WHERE a LIKE 'x' + l"), EXPECT.PRED_OPERAND, 'LIKE 值串接续写 = 操作数')
eq(expAt('WHERE (a=1) li'), EXPECT.PRED_TAIL, '括号内 = 不算同层（谓词尾）')
eq(expAt('WHERE CASE WHEN li'), EXPECT.GENERAL, 'CASE 区保持现状')
eq(expAt('WHERE a = (SELECT 1 li'), EXPECT.SELECT_ITEM, '子查询内归 SELECT 列表位')

// ── 1c. 括号组语境（未配平组内容起始位；用户实录 NOT EXISTS(sele 不出 SELECT）──
console.log('■ 括号组语境')
eq(expAt('SELECT *\nFROM t_BOMM_GoodsMst a\nWHERE NOT EXISTS(sele'), EXPECT.SUBQUERY_START, 'NOT EXISTS(sele = 子查询头（SELECT/WITH）')
eq(expAt('WHERE EXISTS (sele'), EXPECT.SUBQUERY_START, 'EXISTS 空格 ( = 子查询头')
eq(expAt('WHERE EXISTS(wi'), EXPECT.SUBQUERY_START, 'EXISTS(wi = 子查询头（WITH CTE 形态）')
eq(expAt('WHERE a IN (sele'), EXPECT.GROUP_OPERAND, 'IN( 组起始 = 操作数∪子查询头')
eq(expAt('WHERE a = (sele'), EXPECT.GROUP_OPERAND, '= ( 组起始 = 操作数∪子查询头')
eq(expAt('WHERE (sele'), EXPECT.GROUP_OPERAND, '裸 ( 组起始 = 操作数∪子查询头')
eq(expAt('WHERE a = ((sele'), EXPECT.GROUP_OPERAND, '嵌套 (( 组起始（锚逐层向外找）')
eq(expAt('WHERE f(sele'), EXPECT.GROUP_OPERAND, '函数实参组起始 = 操作数口径')
eq(expAt('ON a.id = b.id AND EXISTS(sele'), EXPECT.SUBQUERY_START, 'ON 谓词 EXISTS( = 子查询头')
eq(expAt('WHERE EXISTS(SELECT 1 FROM u WHERE b = 1 AND (sele'), EXPECT.GROUP_OPERAND, '子查询内层 AND ( 组起始（浅层锚=内层 WHERE）')
eq(expAt('WHERE a IN (1, 2 sele'), EXPECT.GENERAL, '组内已有内容 = 不猜（保持 GENERAL）')
eq(expAt('WHERE EXISTS(SELECT 1 li'), EXPECT.SELECT_ITEM, '组内已起 SELECT = 归 SELECT 列表位（既有口径不变）')

// ── 2. 门位期望（§11.1）──
console.log('■ 门位期望')
eq(expAt('SELECT *\nfr'), EXPECT.SELECT_TAIL, '星号尾部：列表已完成列抑制，FROM 置顶（语料反馈 f 列名压过 FROM）')
eq(expAt('SELECT * FROM t a WHE'), EXPECT.FROM_SOURCE, '表源后子句位')
eq(expAt('SELECT * FROM t a GROUP BY li'), EXPECT.GROUP_ORDER, 'GROUP BY 位')
eq(expAt('WHERE a.fID = 123 \nSEl'), EXPECT.STATEMENT_START, '隐式边界 relax 标记')
eq(expAt('SEl'), EXPECT.STATEMENT_START, '文件头语句词前缀')
eq(expAt('SELECT 1;\nSEl'), EXPECT.STATEMENT_START, '分号后语句词前缀')
eq(expAt('SELECT 1\nGO\nSEl'), EXPECT.STATEMENT_START, 'GO 后语句词前缀')
eq(expAt('SELECT\n  a,\n  b\n\n  se'), EXPECT.GENERAL, '空行列表续写不误判语句起始')
eq(expAt('SELECT 1\nGO\nfr'), EXPECT.GENERAL, 'GO 后非语句词前缀 = GENERAL（对象照出）')
eq(expAt('WHERE a.fID = 123 \nssf', { snippetTriggers: ['ssf'] }), EXPECT.STATEMENT_START, '隐式边界片段触发词（2b）')
eq(expAt('WHERE a.fID = 123 \nssf'), EXPECT.PRED_CONNECTIVE, '无触发词表则按谓词子态')
eq(expAt('SELECT * FROM t o WHERE Id = 1\ncte', { snippetTriggers: ['cte'] }), EXPECT.STATEMENT_START, '单换行 cte 触发（2b）')

// ── 2c. 语句头止锚（语料回归：过程体多语句无分号，DECLARE/SET/CREATE 区不被
// 早先查询的 WHERE 锚劫持成谓词位）──
console.log('■ 语句头止锚')
eq(expAt('SELECT 1 WHERE x = 1\nDECLARE @y li'), EXPECT.GENERAL, 'DECLARE 区：不被上句 WHERE 劫持成谓词位')
eq(expAt('SELECT 1 WHERE x = 1\nSET @y = 1 li'), EXPECT.GENERAL, 'SET 区：同上')
eq(expAt('CREATE TABLE #t (fID varchar(200) NULL,\n fN li'), EXPECT.GENERAL, 'CREATE TABLE 列定义区：语句头止锚（无谓词门）')
eq(expAt('SELECT 1 WHERE x = 1\nBEGIN\nSELECT li'), EXPECT.SELECT_ITEM, 'BEGIN 块内新 SELECT：SELECT 列表位不受影响')
eq(expAt('SELECT 1 WHERE x = 1\nWHERE CASE WHEN a=1 THEN 1 ELSE 2 END li'), EXPECT.PRED_TAIL, 'CASE 块后：END 跳块不误撞 ELSE 语句头')
eq(expAt('IF exi'), EXPECT.PRED_OPERAND, 'IF 条件位 = 操作数（EXISTS 照出；语料实证）')
eq(expAt('IF EXISTS(sele'), EXPECT.SUBQUERY_START, 'IF EXISTS( 组起始 = 子查询头（条件锚=IF，语料实证）')
eq(expAt('IF @type=\'U\' BEGIN\ntruncate'), EXPECT.GENERAL, 'BEGIN 块内语句位 = GENERAL（TRUNCATE 由语句门出）')
eq(expAt('IF @NeedTran = 1\nBe'), EXPECT.STMT_CONT, 'IF 条件完成 Be → 语句续写（relax 被 BETWEEN 同前缀挡死的形态，语料实证）')
eq(expAt("SELECT 1 WHERE x IN ('1','4') UNION ALL\nSE"), EXPECT.STMT_CONT, 'UNION 分支 SE → 语句续写（SELECT，语料实证）')
eq(expAt('SELECT 1 WHERE x = 1 li'), EXPECT.PRED_CONNECTIVE, 'WHERE 条件完成仍是谓词连接词位（STMT_CONT 不误伤）')
ok(allowedAt('declare @MPS_FgMenuMethod varch', wordStartOf('declare @MPS_FgMenuMethod varch')) === GATE_TYPE, 'DECLARE 类型位 → 类型门（语料 varch 实证）')
ok(allowedAt('CREATE TABLE #t (fID nvarchar', wordStartOf('CREATE TABLE #t (fID nvarchar')) === GATE_TYPE, '建表列定义 → 类型门')
ok(allowedAt('CREATE PROCEDURE p @UsrCode nvarchar', wordStartOf('CREATE PROCEDURE p @UsrCode nvarchar')) === GATE_TYPE, '过程参数表 → 类型门')
ok(allowedAt('CREATE VIEW v AS SE', wordStartOf('CREATE VIEW v AS SE')) !== GATE_TYPE, 'CREATE VIEW 非类型区（语句门）')
ok(allowedAt('CREATE ta', wordStartOf('CREATE ta')) === GATE_DDL_OBJECT, 'CREATE 对象词位 → DDL 对象门（语料反馈 CREATE ta/non 无提示）')
ok(allowedAt('CREATE NONCLUSTERED in', wordStartOf('CREATE NONCLUSTERED in')) === GATE_DDL_OBJECT, '修饰词后仍对象词位 → INDEX')
ok(allowedAt('ALTER ta', wordStartOf('ALTER ta')) === GATE_DDL_OBJECT, 'ALTER ta → 对象词位')
ok(allowedAt('DROP ta', wordStartOf('DROP ta')) === GATE_DDL_OBJECT, 'DROP ta → 对象词位')
eq(expAt('SET NOCOUNT ON\nsel'), EXPECT.STATEMENT_START, 'ON 收尾算完整：relax 放行语句起始（语料实证）')
eq(expAt('BEGIN CATCH\nsel'), EXPECT.GENERAL, 'CATCH 块内 sel：语句门出 SELECT（期望层不猜）')
eq(expAt('SELECT a, b\nins'), EXPECT.STATEMENT_START, '3b：SELECT_EXPR + 前文完整 + 语句词前缀 = 语句起始（树陈旧 SelectList 兜底）')
eq(expAt('SELECT *\nfr'), EXPECT.SELECT_TAIL, '3b 不误伤：星号尾返回 SELECT_TAIL 而非语句起始')

// ── 2b. WITH CTE 区门（用户实录七：; WITH xyz a 不出 AS）──
console.log('■ WITH CTE 区门')
ok(allowedAt('; WITH xyz a', wordStartOf('; WITH xyz a')) === GATE_AFTER_CTE_NAME, 'WITH xyz a → CTE 名后门 {AS}')
ok(allowedAt('WITH xyz (fID, fName) a', wordStartOf('WITH xyz (fID, fName) a')) === GATE_AFTER_CTE_NAME, '列清单闭括号后 → {AS}')
ok(allowedAt('WITH xyz AS (SELECT 1) , abc a', wordStartOf('WITH xyz AS (SELECT 1) , abc a')) === GATE_AFTER_CTE_NAME, 'AS+组后下一 CTE 名 → {AS}')
ok(allowedAt('SELECT * FROM t WITH(NOLOCK) a', wordStartOf('SELECT * FROM t WITH(NOLOCK) a')) === GATE_AFTER_TABLE_SOURCE_NO_WITH, '表提示 WITH 不劫持（仍表源门）')

// ── 3. 谓词门集合（§5）──
console.log('■ 谓词门集合')
ok(GATE_PRED_TAIL.has('LIKE') && GATE_PRED_TAIL.has('GROUP'), 'PRED_TAIL：谓词词+收尾词')
ok(!GATE_PRED_TAIL.has('NULLIF') && !GATE_PRED_TAIL.has('NULL'), 'PRED_TAIL：不含函数/NULL')
ok(GATE_PRED_TAIL_ON.has('INNER') && GATE_PRED_TAIL_ON.has('WHERE'), 'PRED_TAIL_ON：JOIN 家族+WHERE')
ok(GATE_PRED_CONNECTIVE.has('AND') && !GATE_PRED_CONNECTIVE.has('LIKE'), 'PRED_CONNECTIVE：AND/OR+收尾词')
ok(GATE_PRED_CONNECTIVE_ON.has('JOIN') && GATE_PRED_CONNECTIVE_ON.has('WHEN'), 'PRED_CONNECTIVE_ON：JOIN/WHERE/WHEN')
ok(GATE_PRED_OPERAND.has('NULL') && GATE_PRED_OPERAND.has('COUNT') && !GATE_PRED_OPERAND.has('AND'), 'PRED_OPERAND：NULL/CASE+函数，无连接词')
ok(GATE_PRED_OPERAND.has('CURRENT'), 'PRED_OPERAND：CURRENT（游标谓词）')

// ── 4. statementStartBefore（§8.1）──
console.log('■ 语句起点截断')
{
  const t = 'SELECT *\nFROM Goods a WITH(NOLOCK)\nINNER JOIN Goods b WITH(NOLOCK) ON a.fGoodsID = b.fGoodsID\nWHERE a.fGoodsID = 123\n\n\nSELECT *\nfr'
  const ws = wordStartOf(t)
  eq(statementStartBefore(t, ws), t.lastIndexOf('SELECT'), '用户脚本二 → 第二个 SELECT')
}
{
  const t = 'SELECT * FROM t a;\nSELECT *\nfr'
  eq(statementStartBefore(t, wordStartOf(t)), t.lastIndexOf('SELECT'), '分号后 → 第二个 SELECT')
}
{
  const t = 'SELECT * FROM t a;\nfr'
  eq(statementStartBefore(t, wordStartOf(t)), t.indexOf(';') + 1, '分号即最近边界 → 分号后（不漏 a）')
}
{
  const t = 'SELECT 1 WHERE x = (SELECT 2 FROM u b WHERE c'
  eq(statementStartBefore(t, t.length), 0, '相关子查询内层 → 0（外表可见）')
}
{
  const t = 'UPDATE t SET x = 1 FROM u a WHERE y'
  const s = statementStartBefore(t, t.length)
  eq(s, t.indexOf('SET'), 'UPDATE…FROM 截到 SET')
  ok(t.slice(s).includes('FROM u a'), 'SET 之后的 FROM 不丢')
}
{
  const t = 'SELECT 1\nGO\nfr'
  eq(statementStartBefore(t, wordStartOf(t)), t.indexOf('GO') + 2, 'GO 头跳过 GO 本身')
}
{
  const t = 'SELECT 1 WHERE a = 1 ORDER BY b\nSELECT * FROM u c WHERE d'
  eq(statementStartBefore(t, wordStartOf(t)), t.lastIndexOf('SELECT'), '无分号隐式语句 → 新语句头')
}

// ── 5. tokenize 带 pos ──
console.log('■ tokenize')
eq(tokenize('SELECT 1').map((t) => t.pos), [0], 'word token 带起点')
eq(tokenize('SELECT 1;X').map((t) => [t.u, t.pos]), [['SELECT', 0], [';', 8], ['X', 9]], '分号 token 带起点')

// ── 6. 端到端（makeCompletionSource + 目录桩；§11.2）──
console.log('■ 端到端·期望过滤')
{
  const { makeCompletionSource } = await import('../src/client/complete.js')

  // 桩硬性要求（方案 §11.2）：自连接表含 fr 前缀列（fRemark）与 sel 前缀列（Selected），
  // 否则 ['FROM']/语句词在修复前也成立、测试对泄漏是真空的
  const COLS2 = {
    Goods: [
      { name: 'fGoodsID', type_name: 'int', is_primary_key: true },
      { name: 'fRemark', type_name: 'nvarchar', max_length: 100 },
      { name: 'Selected', type_name: 'bit' },
    ],
    Orders: [
      { name: 'Id', type_name: 'int', is_primary_key: true },
      { name: 'LineNo', type_name: 'int', is_primary_key: true },
      { name: 'Status', type_name: 'varchar', max_length: 20 },
    ],
  }
  function makeCatalog2({ hot = true, snippets = true } = {}) {
    return {
      database: 'TestDb',
      features: { snippets },
      objects: [
        { schema_name: 'dbo', name: 'Goods', kind: 'table' },
        { schema_name: 'dbo', name: 'Orders', kind: 'table' },
        { schema_name: 'dbo', name: 'frmOrders', kind: 'table' },
      ],
      columnsOf: async (schema, table) => (schema === 'dbo' ? (COLS2[table] ?? []) : []),
      ...(hot ? { peekColumns: (schema, table) => COLS2[table] ?? [] } : {}),
    }
  }
  async function labels(text, opts = {}) {
    const src = makeCompletionSource(makeCatalog2(opts))
    const r = await src({ state: { sliceDoc: (f, t) => text.slice(f, t), doc: { length: text.length } }, pos: opts.pos ?? text.length })
    return r ? r.options.map((o) => o.label) : null
  }
  const has = (arr, x) => (arr ?? []).includes(x)

  const script1 = 'SELECT *\nFROM Goods a WITH(NOLOCK)\nINNER JOIN Goods b WITH(NOLOCK) ON a.fGoodsID = b.fGoodsID\nWHERE a.fGoodsID = 123\nSEl'

  // 1. 语句起始位：SELECT + sel 片段，不出上句列（现状 Selected×2）
  const l1 = await labels(script1)
  ok(has(l1, 'SELECT') && has(l1, 'sel  SELECT 列清单'), 'SEl：语句词+片段')
  ok(!has(l1, 'Selected'), 'SEl：上句列被抑制')
  eq((await labels(script1, { snippets: false })), ['SELECT'], 'SEl（snippets 关）：严格 [SELECT]（SET 非 SEL 前缀不出）')

  // 3-6. 谓词子态
  eq(await labels('SELECT * FROM Orders o WHERE o.Status li'), ['LIKE', 'NOT LIKE'], '谓词尾：LIKE+NOT LIKE（短语），无列/NULLIF')
  {
    const user = 'SELECT *\nFROM Goods a WITH(NOLOCK)\nINNER JOIN Goods b WITH(NOLOCK) ON a.fGoodsID = b.fGoodsID\nWHERE a.fGoodsID = 123 AND a.fGoodsName l'
    const l = await labels(user)
    ok(l[0] === 'LIKE' && has(l, 'NOT LIKE'), '用户实录三：AND 新段敲 l → LIKE 置顶（单字符短语模糊命中属既有口径）')
    ok(!l.some((x) => ['fGoodsID', 'fGoodsName', 'fRemark', 'Selected', 'NULLIF', 'CEILING'].includes(x)), '用户实录三：不出列/函数')
  }
  {
    const user4 = "SELECT *\nFROM Goods a WITH(NOLOCK)\nINNER JOIN Goods b WITH(NOLOCK) ON a.fGoodsID = b.fGoodsID\nWHERE a.fGoodsID = 123 AND a.fGoodsName LIKE 'abc' AND b.fSizeDesc NOT l"
    const l = await labels(user4)
    ok(l[0] === 'LIKE' && !has(l, 'NOT LIKE'), '用户实录四：x NOT 敲 l → LIKE 置顶（NOT LIKE 短语冗余，选中会插成 NOT NOT LIKE——已消）')
    ok(!l.some((x) => ['LEN', 'LAG', 'LEFT', 'LEAD', 'LTRIM', 'LOWER'].includes(x)), '用户实录四：不出 L 系函数')
    ok(!l.some((x) => ['fGoodsID', 'fGoodsName', 'fRemark', 'Selected'].includes(x)), '用户实录四：不出列')
  }
  {
    const l = await labels('SELECT * FROM Orders o WHERE NOT l', { snippets: false })
    ok(has(l, 'LEN') || has(l, 'LEFT'), '前置否定 NOT 后 l：操作数口径（L 系函数是合法操作数）')
    ok(!has(l, 'LIKE') && !has(l, 'NOT LIKE'), '前置否定 NOT 后：不出谓词词 LIKE')
  }
  console.log('■ 端到端·NOT 短语口径（用户实录五）')
  {
    const l = await labels('SELECT *\nFROM Orders\nWHERE LineNo NOT exi')
    eq(l, [], 'x NOT exi：EXISTS 无左操作数（不出 EXISTS 正确），非法 NOT EXISTS 短语也不再出')
  }
  {
    const l = await labels('SELECT *\nFROM Orders\nWHERE LineNo NOT li')
    eq(l, ['LIKE'], 'x NOT li：只出 LIKE，冗余 NOT LIKE 短语（会插成 NOT NOT LIKE）消失')
  }
  {
    const l = await labels('SELECT *\nFROM Orders\nWHERE LineNo no')
    ok(has(l, 'NOT') && has(l, 'NOT IN') && has(l, 'NOT LIKE') && has(l, 'IS NOT NULL'), '尾位 no：NOT 系合法短语照出')
    ok(!has(l, 'NOT EXISTS'), '尾位 no：NOT EXISTS（EXISTS 无左操作数）不出')
  }
  {
    const l = await labels('SELECT *\nFROM Orders\nWHERE NOT exi')
    eq(l, ['EXISTS'], '前置否定 NOT exi：EXISTS 正常出（该形态才合法）')
  }
  eq(await labels('SELECT * FROM Orders o WHERE o.Status = li'), ['LineNo'], '操作数：列照出，NULLIF 模糊误命中消失')
  eq(await labels('SELECT * FROM Orders o WHERE o.Status = 1 li'), [], '连接词位：无关前缀 0 候选')
  {
    const l = await labels('SELECT * FROM Orders o WHERE o.Status IS NULL a')
    ok(has(l, 'AND') && has(l, 'ALL'), 'IS NULL 后：AND/收尾词')
    ok(!l.some((x) => ['LineNo', 'Status', 'Id'].includes(x)), 'IS NULL 后：不出列')
  }
  {
    const l = await labels('SELECT * FROM Orders o WHERE o.Status IS NULL li')
    eq(l, [], 'IS NULL 后敲 li：0 候选')
  }

  // 7-9. 操作数/表源/对象位
  {
    const l = await labels('SELECT * FROM Goods a WHERE f')
    ok(has(l, 'fGoodsID') && has(l, 'fRemark'), '谓词首词：操作数位列照出')
  }
  eq(await labels('SELECT * FROM Goods a WHE'), ['WHERE'], '表源后子句位：WHERE 无列')
  eq(await labels('SELECT * FROM Orders o INNER JOIN Goo'), ['Goods'], 'JOIN 对象位：只出对象')

  // 14. 片段矩阵
  eq(await labels('sel'), ['sel  SELECT 列清单', 'SELECT'], '空文档 sel：片段+语句词（显式边界保留片段）')
  eq(await labels('SELECT * FROM Orders o WHERE Id = 1\nssf'), ['ssf  SELECT * FROM'], '单换行隐式边界 ssf：片段保留（规则 2b）')
  eq(await labels('SELECT * FROM Orders o GROUP BY ssf'), ['ssf  SELECT * FROM'], 'GROUP BY ssf：片段保留')
  eq(await labels('SELECT * FROM Orders o ssf'), [], '表源位 ssf：片段抑制')
  eq(await labels('SELECT * FROM Orders o\nssf'), [], '表源位单换行 ssf：片段抑制')
  eq(await labels('fr'), ['frmOrders'], '空文档 fr：现状不变（仅 fr* 对象；树包 ⚠ 门落语句门，FROM 本就不出）')

  // 11. 成员位/表提示位回归
  {
    const l = await labels('SELECT * FROM Goods a WHERE a.f')
    ok(has(l, 'fGoodsID') && has(l, 'fRemark'), '成员位 a.f：列照出')
  }
  {
    const l = await labels('SELECT * FROM Goods a WITH(NO')
    ok(has(l, 'NOLOCK'), '表提示位：提示词照出')
  }
  {
    const l = await labels('SELECT * FROM Goods a JOIN Orders o ON a.')
    ok(has(l, 'fGoodsID'), 'ON 成员位 a.：列照出')
  }

  console.log('■ 端到端·括号组起始（用户实录六：NOT EXISTS(sele 不出 SELECT）')
  {
    const user = 'SELECT *\nFROM t_BOMM_GoodsMst a\nWHERE NOT EXISTS(sele'
    const l = await labels(user)
    eq(l, ['SELECT'], 'NOT EXISTS(sele → 只出 SELECT（列/对象/片段均非法位被抑制）')
  }
  {
    const l = await labels('SELECT * FROM Orders o WHERE EXISTS(sel')
    eq(l, ['SELECT'], 'EXISTS(sel：sel 片段触发词也被抑制（组内容起始位不出片段）')
  }
  {
    const l = await labels('SELECT * FROM Orders o WHERE EXISTS(wi')
    eq(l, ['WITH'], 'EXISTS(wi → WITH（CTE 子查询形态）')
  }
  {
    const l = await labels('SELECT * FROM Goods a WHERE a.fRemark IN (sele')
    ok(has(l, 'SELECT') && has(l, 'Selected'), 'IN (sele：SELECT+列（子查询/值列表两形态）')
    ok(!has(l, 'Goods') && !has(l, 'frmOrders'), 'IN (sele：不出对象')
  }
  {
    const l = await labels('SELECT * FROM Orders o WHERE o.Status = (sele')
    ok(l[0] === 'SELECT', '= (sele：标量子查询头 SELECT 置顶')
  }
  {
    const l = await labels('SELECT * FROM Orders o WHERE EXISTS(SELECT 1 FROM Orders u WHERE u.li')
    ok(has(l, 'LineNo'), 'EXISTS 子查询内层 WHERE 列照出（内层锚不劫持）')
  }

  console.log('■ 端到端·WITH CTE 区（用户实录七：; WITH xyz a 不出 AS）')
  {
    const l = await labels('; WITH xyz a')
    eq(l, ['AS'], '; WITH xyz a → 只出 AS')
  }
  {
    const l = await labels('WITH xyz as')
    eq(l, ['AS'], 'WITH xyz as（敲 as 本词）→ AS')
  }
  {
    const l = await labels('WITH xyz (fID, fName) a')
    eq(l, ['AS'], 'CTE 列清单后 a → AS')
  }
  {
    const l = await labels('WITH xyz AS (SELECT 1) , q2 a')
    eq(l, ['AS'], '下一 CTE 名后 a → AS（q2 不匹配前缀，规避刚打的 CTE 名入候选）')
  }
  {
    const l = await labels('WITH xyz AS (SELECT 1) SEl')
    ok(has(l, 'SELECT') && has(l, 'sel  SELECT 列清单'), 'CTE 体后 SEl → SELECT+片段（语句起始类位置保留片段）')
    eq(await labels('WITH xyz AS (SELECT 1) SEl', { snippets: false }), ['SELECT'], 'CTE 体后 SEl（snippets 关）→ 严格 [SELECT]')
  }
  {
    const l = await labels('SELECT * FROM Goods WITH(NOLOCK) a')
    ok(has(l, 'ALL') && has(l, 'AS'), '表提示 WITH(NOLOCK) 后 a → 表源门照旧（ALL/AS 并出，WITH 锚不劫持）')
  }

  console.log('■ 端到端·类型区与 INTO（截断探针实证：varch/into）')
  {
    const l = await labels('declare @MPS_FgMenuMethod varch')
    ok(has(l, 'VARCHAR'), 'DECLARE varch → VARCHAR（类型门）')
  }
  {
    const l = await labels('CREATE PROCEDURE p @UsrCode nvarchar')
    ok(has(l, 'NVARCHAR'), '过程参数表 nvarchar → NVARCHAR')
  }
  {
    const l = await labels('SELECT fPackNo into')
    ok(has(l, 'INTO'), 'SELECT 列表后 into → INTO')
  }

  console.log('■ 端到端·变量补全（缺口清单实证 SET @tot = @s 零候选）')
  {
    const l = await labels('DECLARE @tot int\nDECLARE @sub int\nSET @tot = @s')
    ok(has(l, '@sub'), 'SET @tot = @s → @sub（批内变量自采，剥串防误采）')
  }
  {
    const l = await labels('DECLARE @a int\nDECLARE @b int\nSELECT * FROM Orders o WHERE o.Id = @')
    ok(has(l, '@a') && has(l, '@b'), '谓词操作数位 @ → 变量照出')
  }
  {
    const l = await labels('CREATE TABLE #tmpMoNo(fMono nvarchar(20), fQty int);\nINSERT INTO #tmpMoNo (f')
    ok(has(l, 'fMono') && !has(l, 'IF') && !has(l, 'OFF'), 'INSERT 列清单：列照出、关键字噪声抑制（INSERT INTO 预扫→类型门）')
  }

  console.log('■ 端到端·批内临时表/表变量（用户反馈 INSERT INTO # 不出 #tmpMoNo）')
  {
    const l = await labels('CREATE TABLE #tmpMoNo(fMono nvarchar(20), fQty int);\nINSERT INTO #')
    ok(has(l, '#tmpMoNo'), 'INSERT INTO # → 批内临时表')
  }
  {
    const l = await labels('DECLARE @t TABLE (fID int, fName nvarchar(50));\nINSERT INTO @')
    ok(has(l, '@t'), '表变量同款')
  }
  {
    const l = await labels('CREATE TABLE #tmpMoNo(fMono nvarchar(20), fQty int);\nSELECT #tmpMoNo.')
    ok(has(l, 'fMono') && has(l, 'fQty'), '成员位出临时表列（列未知 CTE fallback 同款）')
  }
  {
    const l = await labels('SELECT fGoodsID, fGoodsName INTO #tmp FROM Goods;\nSELECT f')
    ok(has(l, 'fGoodsID') && has(l, 'FROM'), 'SELECT INTO 自采列 + FROM 并出')
  }

  console.log('■ 端到端·DDL 对象词位（用户反馈 CREATE ta/non 无提示）')
  {
    const l = await labels('CREATE ta')
    ok(has(l, 'TABLE'), 'CREATE ta → TABLE')
  }
  {
    const l = await labels('CREATE non')
    ok(has(l, 'NONCLUSTERED INDEX') && has(l, 'NONCLUSTERED'), 'CREATE non → NONCLUSTERED（词+短语）')
  }
  {
    const l = await labels('CREATE UNIQUE NON')
    ok(has(l, 'NONCLUSTERED INDEX'), 'CREATE UNIQUE NON → UNIQUE NONCLUSTERED INDEX 短语')
  }
  {
    const l = await labels('CREATE TABLE #t (fID varch')
    ok(has(l, 'VARCHAR'), '建表列定义类型区不回归')
  }

  console.log('■ 端到端·语句续写位（截断探针实证：IF 体/UNION 分支/CATCH）')
  {
    const l = await labels('SELECT * FROM Orders o WHERE o.Status = 1 UNION ALL SE')
    ok(has(l, 'SELECT'), 'UNION ALL 后 SE → SELECT 照出')
  }
  {
    const l = await labels('BEGIN TRY\nSELECT 1\nEND TRY\nBEGIN CA')
    ok(has(l, 'CATCH'), 'BEGIN CA → CATCH（TRY/CATCH 入语句门）')
  }

  console.log('■ 端到端·CTE 体首词（用户实录八：WITH xyz AS (sel 自动闭合括号）')
  {
    const t = '; WITH xyz AS (sel)'
    const l = await labels(t, { pos: t.indexOf(')') })   // 自动闭合括号：光标在 ) 之前
    ok(has(l, 'SELECT'), 'AS (sel 自动闭合括号：SELECT 照出（无 kwSelect 错误恢复让位 B）')
  }
  {
    const l = await labels('WITH xyz AS (se')
    ok(has(l, 'SELECT'), 'AS (se 未闭合：SELECT 照出')
  }
  {
    const l = await labels('SELECT * FROM Orders o WHERE CASE WHEN Id=1 THEN Id EN')
    ok(has(l, 'END'), 'CASE 分支内 en → END（截断前缀探针实证：END 入谓词收尾词）')
  }

  console.log('■ 端到端·同别名跨语句遮蔽（语料实证：过程内早先语句同别名表劫持成员位列源）')
  {
    const l = await labels('SELECT * FROM Goods a\nSELECT * FROM Orders a WHERE a.Li')
    ok(has(l, 'LineNo') && !has(l, 'fGoodsID'), 'a.Li → 最近绑定 Orders 的 LineNo（上句 Goods 的 fGoodsID 不再劫持）')
  }

  console.log('■ 端到端·ON 谓词尾')
  {
    const l = await labels('SELECT * FROM Goods a JOIN Orders o ON a.fGoodsID = o.Id li')
    eq(l, [], 'ON 连接词位：无关前缀 0 候选')
  }  {
    const l = await labels('SELECT * FROM Goods a JOIN Orders o ON a.fGoodsID = o.Id INN')
    eq(l, ['INNER JOIN'], 'ON 尾 INN：INNER JOIN 短语（单词被吸收不丢）')
  }
  {
    const l = await labels('SELECT * FROM Goods a JOIN Orders o ON a.fGoodsID = o.Id a')
    ok(has(l, 'AND') && has(l, 'ALL'), 'ON 尾 a：AND/收尾词')
    ok(!l.some((x) => ['fGoodsID', 'fRemark', 'Id', 'LineNo'].includes(x)), 'ON 尾：不出列')
  }
  {
    const l = await labels('SELECT * FROM Goods a JOIN Orders o ON a.fGoodsID = o.Id w')
    ok(has(l, 'WHERE') && has(l, 'WHEN'), 'ON 尾 w：WHERE/WHEN（MERGE 收尾）')
  }

  console.log('■ 端到端·作用域截断与去重（阶段3）')
  const script2 = 'SELECT *\nFROM Goods a WITH(NOLOCK)\nINNER JOIN Goods b WITH(NOLOCK) ON a.fGoodsID = b.fGoodsID\nWHERE a.fGoodsID = 123\n\n\nSELECT *\nfr'
  {
    const l = await labels(script2)
    ok(has(l, 'FROM'), '脚本二 fr：出 FROM')
    ok(!has(l, 'fRemark') && !has(l, 'fGoodsID') && !has(l, 'Selected'), '脚本二 fr：上句列不再泄漏（截断前 fRemark×2）')
    eq(l.length, 2, '脚本二 fr：候选仅 FROM+fr* 对象')
  }
  {
    const l = await labels(script2, { hot: false })
    ok(has(l, 'FROM') && !has(l, 'fRemark'), '脚本二 fr（冷缓存）：同口径')
  }
  {
    const t = 'SELECT * FROM Goods a;\nSELECT * FROM Orders o WHERE L'
    const l = await labels(t)
    ok(has(l, 'LineNo'), '分号后新语句：本句作用域列可见')
    ok(!has(l, 'fGoodsID') && !has(l, 'fRemark') && !has(l, 'Selected'), '分号后新语句：上句列不泄漏')
  }
  {
    const l = await labels('SELECT * FROM Goods a\n\nWHERE f')
    ok(has(l, 'fGoodsID') && has(l, 'fRemark'), '语句内空行：作用域不截断')
  }
  {
    const l = await labels('SELECT * FROM Goods a JOIN Goods b ON a.fGoodsID = b.fGoodsID WHERE f')
    ok(l.filter((x) => x === 'fGoodsID').length === 1, '热缓存自连接：同名列一次')
    ok(l.filter((x) => x === 'fRemark').length === 1, '热缓存自连接：跨表去重')
  }
  {
    const l = await labels('SELECT * FROM Goods a JOIN Goods b ON a.fGoodsID = b.fGoodsID WHERE f', { hot: false })
    ok(l.filter((x) => x === 'fGoodsID').length === 1, '冷路径自连接：pending 落定后仍只一次')
  }
  {
    const l = await labels('UPDATE t SET x = 1 FROM Goods u WHERE f')
    ok(has(l, 'fGoodsID'), 'UPDATE…FROM：SET 后的 FROM 不丢')
  }
  {
    const { aliasMap } = await import('../src/client/complete.js')
    const ws = script2.length - 2
    eq(aliasMap(script2.slice(statementStartBefore(script2, ws), ws)).length, 0, 'B 通道组合：截断后空作用域（独立于树成立）')
  }
  console.log('■ 端到端·CASE 打字态（用户实录：`AND CASE WH` 不出 WHEN）')
  {
    // 未闭合 CASE 的 CaseExpr 被 ⚠ 顶替 → 树门曾漏到外围 WHERE 门，WHEN 被滤掉
    const userCase = 'SELECT *\nFROM Goods a WITH(NOLOCK)\nWHERE a.fGoodsID = 123\n  AND CASE WH'
    const l = await labels(userCase)
    eq(l, ['WHEN'], 'CASE WH → 只出 WHEN（CASE 起始门）')
  }
  {
    const l = await labels('SELECT * FROM Goods a WHERE a.fGoodsID = 123 AND CASE WHEN ')
    eq(l, null, 'CASE WHEN 后空词根：不弹（与全局空词根口径一致）')
  }
  {
    const l = await labels('SELECT * FROM Goods a WHERE a.fGoodsID = 123 AND CASE WHEN a.fGoodsID = 1 TH')
    ok(l[0] === 'THEN', 'CASE WHEN … TH → THEN 置顶')
    ok(!has(l, 'SELECT') && !has(l, 'WHERE'), 'CASE 分支位：不收尾词/语句词')
  }
  {
    const l = await labels('SELECT * FROM Goods a WHERE a.fGoodsID = 123 AND CASE WHEN a.fGoodsID = 1 THEN f')
    ok(has(l, 'fGoodsID') && has(l, 'fRemark'), 'CASE THEN 后：作用域列照出')
  }
  {
    const l = await labels('SELECT * FROM Goods a WHERE a.fGoodsID = 123 AND CASE WHEN a.fGoodsID = 1 THEN 1 ELSE 2 EN')
    ok(has(l, 'END') && has(l, 'WHEN'), 'CASE 分支收口 EN：END/WHEN 可见')
  }
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
