// MySQL 脚本生成（P1，假 queryRows 免库）：SHOW CREATE 系列（Table/View/Procedure 键形已真库实证）、
// DEFINER/ALGORITHM/SQL SECURITY 剥离、drop 的 IF EXISTS 位置、EXECUTE 模板（CALL/SELECT + 参数注释）、
// 表 alter 拒绝（同 mssql 口径）。
import assert from 'node:assert/strict'
import { scriptObject } from '../src/host/drivers/mysql/scripting.js'
import { clearCatalogCache } from '../src/host/drivers/cache.js'

let seq = 0
function mkEntry(script) {
  return {
    tabId: `tMs${++seq}`,
    profile: { engine: 'mysql', server: 'h', user: 'u', database: 'shop' },
    runExclusive: (fn) => fn(),
    impl: {
      queryRows: async (sql) => {
        for (const [re, rows] of script) if (re.test(sql)) return rows
        throw new Error('unexpected sql: ' + sql)
      },
    },
  }
}
const spec = (kind, name, mode, database = 'shop') => ({ database, schema: 'shop', name, kind, mode })

// ── ① 表 create：SHOW CREATE TABLE 正文 + 分号 ──
{
  const e = mkEntry([
    [/^SHOW CREATE TABLE/i, [{ Table: 'orders', 'Create Table': 'CREATE TABLE `orders` (\n  `id` int NOT NULL AUTO_INCREMENT,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB' }]],
  ])
  const r = await scriptObject(e, spec('table', 'orders', 'create'))
  assert.match(r.text, /^CREATE TABLE `orders`/)
  assert.match(r.text, /ENGINE=InnoDB;$/, '正文保真 + 尾分号')
}

// ── ② 表 drop / alter（alter 拒绝）──
{
  const e = mkEntry([])
  assert.equal((await scriptObject(e, spec('table', 'orders', 'drop'))).text, 'DROP TABLE `shop`.`orders`;')
  await assert.rejects(scriptObject(e, spec('table', 'orders', 'alter')), /不支持该脚本类型/)
}

// ── ③ 视图 create：剥 ALGORITHM/DEFINER/SQL SECURITY ──
{
  const e = mkEntry([
    [/^SHOW CREATE VIEW/i, [{
      View: 'v_orders', 'Create View': "CREATE ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `v_orders` AS select `orders`.`id` AS `id` from `orders`",
    }]],
  ])
  const r = await scriptObject(e, spec('view', 'v_orders', 'create'))
  assert.match(r.text, /^CREATE VIEW `v_orders` AS select/, '视图前缀剥净')
  assert.ok(!/DEFINER|ALGORITHM|SQL SECURITY/.test(r.text), '不含 DEFINER/ALGORITHM/SECURITY')

  const alter = await scriptObject(e, spec('view', 'v_orders', 'alter'))
  assert.match(alter.text, /^ALTER VIEW `v_orders`/)
}

// ── ④ 过程 create/alter：剥 DEFINER ──
{
  const e = mkEntry([
    [/^SHOW CREATE PROCEDURE/i, [{
      Procedure: 'do_calc', sql_mode: 'STRICT_TRANS_TABLES',
      'Create Procedure': "CREATE DEFINER=`root`@`localhost` PROCEDURE `do_calc`(IN p int)\nBEGIN\n  SELECT p;\nEND",
    }]],
  ])
  const r = await scriptObject(e, spec('proc', 'do_calc', 'create'))
  assert.match(r.text, /^CREATE PROCEDURE `do_calc`/, 'DEFINER 剥净')
  const a = await scriptObject(e, spec('proc', 'do_calc', 'alter'))
  assert.match(a.text, /^ALTER PROCEDURE `do_calc`/)
}

// ── ⑤ drop：IF EXISTS 在对象名之前 ──
{
  const e = mkEntry([])
  assert.equal((await scriptObject(e, spec('view', 'v1', 'drop'))).text, 'DROP VIEW IF EXISTS `shop`.`v1`;')
  assert.equal((await scriptObject(e, spec('proc', 'p1', 'drop'))).text, 'DROP PROCEDURE IF EXISTS `shop`.`p1`;')
  assert.equal((await scriptObject(e, spec('func', 'f1', 'drop'))).text, 'DROP FUNCTION IF EXISTS `shop`.`f1`;')
}

// ── ⑥ EXECUTE 模板：过程 CALL、函数 SELECT，参数注释清单 ──
{
  const e = mkEntry([
    [/information_schema\.parameters/i, [
      { name: '', type: 'int', out: null, ret: 'RET' },
      { name: 'p_name', type: 'varchar(50)', out: null, ret: null },
      { name: 'p_age', type: 'int', out: null, ret: null },
    ]],
  ])
  const call = await scriptObject(e, spec('proc', 'do_calc', 'execute'))
  assert.match(call.text, /--   p_name varchar\(50\) = NULL/)
  assert.match(call.text, /CALL `shop`\.`do_calc`\(\?, \?\);/)

  const sel = await scriptObject(e, spec('func', 'calc', 'execute'))
  assert.match(sel.text, /SELECT `shop`\.`calc`\(\?, \?\);/, '函数 EXECUTE=SELECT 模板')
  // 表不提供 EXECUTE（表分支先拒）
  await assert.rejects(scriptObject(e, spec('table', 'orders', 'execute')), /不支持该脚本类型/)
  clearCatalogCache()
}

// ── ⑦ SHOW CREATE 键名两词形（'Create View'/'Create Procedure'）兜底 ──
{
  const e = mkEntry([
    [/^SHOW CREATE FUNCTION/i, [{
      Function: 'calc', sql_mode: '',
      'Create Function': "CREATE DEFINER=`root`@`%` FUNCTION `calc`(x int) RETURNS int\nDETERMINISTIC\nRETURN x + 1",
    }]],
  ])
  const r = await scriptObject(e, spec('func', 'calc', 'create'))
  assert.match(r.text, /^CREATE FUNCTION `calc`/)
  clearCatalogCache()
}

console.log('test-mysql-scripting: ok')
