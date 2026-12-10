// SQL 格式化回归（formatSql 为 LegacySQL SqlFormatService.cs 的逐行移植，输出须与 C# 版
// 逐字节一致）：LegacySQL 单元测试全部夹具 + 词法边界（Label/嵌套注释/裸 CR/未闭合串截断/
// Money 逗号）。fixture 期望值与 LegacySQL.Sql.Plugin.Tests.SqlFormatServiceTests.cs 相同。
import { formatSql } from '../src/client/format.js'

let n = 0
function eq(sql, expected, label) {
  const got = formatSql(sql)
  if (got !== expected) {
    throw new Error(
      `✗ ${label}\n  in:   ${JSON.stringify(sql)}\n  want: ${JSON.stringify(expected)}\n  got:  ${JSON.stringify(got)}`,
    )
  }
  n++
}

// ── LegacySQL SqlFormatServiceTests 夹具 ──
eq(
  'select a,b from t where a=1 and b<>2 order by a desc',
  'SELECT a,\n    b\nFROM t\nWHERE a = 1\n    AND b <> 2\nORDER BY a DESC',
  '简单 SELECT：子句换行、逗号分行',
)

eq(
  'select e.EmpNo,e.EmpName,d.DeptName from dbo.Employees e '
    + 'left outer join dbo.Departments d on e.DeptNo=d.DeptNo where e.EmpNo>0',
  'SELECT e.EmpNo,\n    e.EmpName,\n    d.DeptName\nFROM dbo.Employees e\n'
    + 'LEFT OUTER JOIN dbo.Departments d\n    ON e.DeptNo = d.DeptNo\nWHERE e.EmpNo > 0',
  'JOIN：LEFT OUTER 连写、ON 缩进一级',
)

eq(
  'select * from t where id in (select id from u where x=1 and y=2)',
  'SELECT *\nFROM t\nWHERE id IN (\n    SELECT id\n    FROM u\n    WHERE x = 1\n        AND y = 2\n)',
  '子查询：括号内换行缩进、右括号回退',
)

eq(
  "select case when a=1 then 'x' else 'y' end as k from t",
  "SELECT CASE\n        WHEN a = 1 THEN 'x'\n        ELSE 'y'\n    END AS k\nFROM t",
  'CASE：WHEN/ELSE +8、END +4',
)

eq('begin select 1 select 2 end', 'BEGIN\n    SELECT 1\n    SELECT 2\nEND', 'BEGIN/END 块缩进')

eq(
  'with cte as (select id from t) select * from cte',
  'WITH cte AS (\n    SELECT id\n    FROM t\n)\nSELECT *\nFROM cte',
  'CTE 与后续 SELECT',
)

eq('insert into t(a,b) values(1,2)', 'INSERT INTO t (a, b)\nVALUES (1, 2)', 'INSERT：INTO 同行、VALUES 换行')
eq('update t set a=1,b=2 where id=3', 'UPDATE t\nSET a = 1,\n    b = 2\nWHERE id = 3', 'UPDATE SET 列表分行')
eq('delete from t where id=3', 'DELETE FROM t\nWHERE id = 3', 'DELETE FROM 同行')

eq(
  "select 'a,b -- not comment' as x -- real comment\r\nfrom t /* block */ where x=1",
  "SELECT 'a,b -- not comment' AS x -- real comment\r\nFROM t /* block */\r\nWHERE x = 1",
  '字符串/注释保真',
)

eq('select 1\ngo\nselect 2', 'SELECT 1\nGO\nSELECT 2', 'GO 独占行并重置')

eq(
  'merge into t using s on t.id=s.id when matched then update set t.a=s.a '
    + 'when not matched then insert(a) values(s.a);',
  'MERGE INTO t\nUSING s\n    ON t.id = s.id\n'
    + 'WHEN matched THEN\n    UPDATE SET t.a = s.a\n'
    + 'WHEN NOT matched THEN\n    INSERT (a)\n    VALUES (s.a);',
  'MERGE 子句缩进',
)

eq(
  'select * from t where a between 1 and 2 and b=3',
  'SELECT *\nFROM t\nWHERE a BETWEEN 1 AND 2\n    AND b = 3',
  'BETWEEN 的 AND 不换行',
)

eq(
  'SeLeCt MyCol, MiXeD from MyTable where MyCol=1',
  'SELECT MyCol,\n    MiXeD\nFROM MyTable\nWHERE MyCol = 1',
  '关键字大写、标识符保真',
)

{
  const text = formatSql('select a from t\r\nwhere a=1')
  if (!text.includes('\r\n') || text.replace(/\r\n/g, '').includes('\n')) {
    throw new Error('✗ CRLF 源应保留 CRLF 且不混入裸 LF')
  }
  n++
}

{
  const sql = 'with a as (select id from t where x=1), b as (select id from u)\r\n'
    + 'select case when a.id=b.id then 1 else 0 end as k, a.id\r\n'
    + 'from a join b on a.id=b.id\r\n'
    + 'where a.id in (select id from v where y=2) and z=3\r\n'
    + 'order by a.id desc'
  const once = formatSql(sql)
  if (formatSql(once) !== once) throw new Error('✗ 格式化结果再格式化应保持不变')
  n++
}

{
  const r = formatSql('select from where (')
  if (!r.includes('SELECT')) throw new Error('✗ 非法 SQL 不应抛异常且仍排版')
  n++
}

eq('   \r\n\t', '   \r\n\t', '纯空白原样返回')
eq('', '', '空串原样返回')

// ── ScriptDom 词法边界（对拍参考实现时修过的点） ──
eq('select 1\n\nselect 2', 'SELECT 1\n\nSELECT 2', '空行保留')
eq(
  'Success:\nselect 1 from t',
  'Success:\nSELECT 1\nFROM t',
  'Label（词后紧跟冒号）整体保留',
)
eq(
  'select 1 /* a /* nested */ b */ from t',
  'SELECT 1 /* a /* nested */ b */\nFROM t',
  '嵌套块注释按 T-SQL 语法闭合',
)
eq("select 'a' from t\rwhere a=1", "SELECT 'a'\nFROM t\nWHERE a = 1", '裸 CR 也算换行（C# 参考行为）')
eq("select 'unterminated from t", 'SELECT', '未闭合字符串：ScriptDom 丢弃该 token 及后续')
eq('select [unterminated', 'SELECT', '未闭合方括号同上')
eq('select a::int, 1e5, $1.5, 0x1F, .5 from t', 'SELECT a::int,\n    1e5,\n    $1.5,\n    0x1F,\n    .5\nFROM t', 'Money 不吃逗号、数字字面量分行')
eq('insert into t exec p 1', 'INSERT INTO t\nEXEC p 1', 'INSERT EXEC')

{
  const text = formatSql('select a from t', '\r\n')
  if (text !== 'SELECT a\r\nFROM t') throw new Error('✗ 无换行片段应使用 defaultNewLine')
  n++
}

console.log(`test-format: ${n} 项全部通过`)
