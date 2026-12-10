// 只读闸方言化（方案 §2.7）：mssql 金样锁定现行为（FOR XML 放行、# 标识符、#临时表 INTO 豁免、
// 第二语句黑名单拒、#临时表写豁免）；mysql 实例（#!/反引号词法、/*! 可执行注释旁路反例、FOR UPDATE 全深度拒、
// 第二语句写动词扩张）；postgres 实例（$$ 块串、DO/COPY）。
import assert from 'node:assert/strict'
import { tokenize, checkReadOnly } from '../src/host/gate.js'

// mssql #临时表写豁免：建/改/删/索引只动 tempdb，默认视为只读操作
for (const sql of [
  'CREATE TABLE #t (a INT)',
  'CREATE TABLE ##g (a INT)',
  'INSERT INTO #t VALUES (1)',
  'INSERT #t SELECT * FROM src',
  'UPDATE #t SET a = 1',
  'UPDATE TOP (10) #t SET a = 1',
  'DELETE FROM #t WHERE a = 1',
  'DELETE TOP (10) FROM #t',
  'DROP TABLE #t',
  'DROP TABLE IF EXISTS #t',
  'CREATE INDEX ix ON #t (a)',
  'CREATE UNIQUE CLUSTERED INDEX ix ON #t (a)',
  'CREATE TABLE #t (a INT); INSERT INTO #t VALUES (1); SELECT * FROM #t; DROP TABLE #t',
  'DROP TABLE #t; DROP TABLE #t2',
]) {
  assert.equal(checkReadOnly(sql).ok, true, `#临时表写应放行：${sql}`)
}
// 豁免不外溢：永久表 / OUTPUT INTO / 非豁免动词仍然拒
for (const sql of [
  'INSERT INTO perm VALUES (1)',
  'UPDATE perm SET a = 1',
  'DELETE FROM perm',
  'DROP TABLE perm',
  'DROP TABLE #t, perm',
  'CREATE TABLE perm (a INT)',
  'CREATE VIEW v AS SELECT 1 AS a',
  'CREATE INDEX ix ON perm (a)',
  'DROP INDEX ix ON #t',
  'ALTER TABLE #t ADD b INT',
  'TRUNCATE TABLE #t',
  'MERGE INTO #t USING src ON 1 = 1 WHEN MATCHED THEN DELETE',
  'INSERT INTO #t OUTPUT inserted.a INTO perm SELECT a FROM src',
  'UPDATE #t SET a = 1 OUTPUT deleted.a INTO perm',
  'CREATE TABLE #t (a INT); UPDATE perm SET a = 1',
  'CREATE TABLE #t (a INT); EXEC sp_who',
  'EXEC(\'DROP TABLE perm\')',
  'INSERT INTO #t EXEC sp_who',
  'SELECT 1; SELECT 2',
]) {
  assert.ok(!checkReadOnly(sql).ok, `永久表/越界写必须拒：${sql}`)
}
// 临时工作区脚本：SET NOCOUNT / DECLARE / IF / ELSE / WHILE / PRINT 组织，多结果、@表变量写均放行
for (const sql of [
  'SET NOCOUNT ON; SELECT * INTO #t FROM src; SELECT * FROM #t; DROP TABLE #t',
  'DECLARE @t TABLE (a int); INSERT INTO @t VALUES (1); SELECT * FROM @t',
  "IF OBJECT_ID('tempdb..#t') IS NOT NULL DROP TABLE #t; CREATE TABLE #t (a int); IF 1 = 1 INSERT INTO #t VALUES (1); SELECT * FROM #t",
  'CREATE TABLE #t (a int); UPDATE #t SET a = 1; DELETE FROM #t; SELECT 1; SELECT 2',
  'CREATE TABLE #t (a int); IF 1 = 1 BEGIN INSERT INTO #t VALUES (1); END ELSE PRINT N\'x\'',
  'WHILE 1 = 0 BEGIN CREATE TABLE #t (a int); INSERT INTO #t VALUES (1); END',
  'CREATE TABLE #t (a int); WHILE 1 = 0 BEGIN INSERT INTO #t VALUES (1); BREAK; END',
  'CREATE TABLE #t (a int); WHILE 1 = 0 BEGIN INSERT INTO #t VALUES (1); CONTINUE; END',
  'CREATE TABLE #t (a int); SET @x = 1; SELECT @x',
  'CREATE TABLE #t (a int); UPDATE #t SET a = 1 FROM #t',
  'CREATE TABLE #t (a int); DELETE #t FROM #t',
  'CREATE TABLE #t (a int); UPDATE #t SET a = 1 FROM #t2 JOIN #t ON #t2.a = #t.a',
  'DECLARE @t TABLE (a int); INSERT INTO @t VALUES (1); UPDATE @t SET a = 2 FROM @t',
  'CREATE TABLE #t (a int); UPDATE #t SET a = 1; UPDATE #t SET a = 2',
  'CREATE TABLE #t (a int); WITH c AS (SELECT * FROM #t) UPDATE #t SET a = (SELECT COUNT(*) FROM c)',
  'CREATE TABLE #t (a int); UPDATE #t SET a = 1 FROM #t2, #t3',
  'CREATE TABLE #t (a int); DROP TABLE #t, #t2',
  'CREATE TABLE #t (a int); UPDATE #t SET a = #t.a + 1 FROM #t2 t2 WHERE t2.a = #t.a',
]) {
  assert.equal(checkReadOnly(sql).ok, true, `临时工作区脚本应放行：${sql}`)
}
{
  const plan = `SET NOCOUNT ON;
DECLARE @CntNoList nvarchar(500) = N'LS25-040,LS25-044';
DECLARE @Cnt TABLE (CntNo nvarchar(100));
IF ISNULL(@CntNoList, N'') = N''
  INSERT INTO @Cnt SELECT DISTINCT fCntNo FROM yygy.dbo.t_MPSM_MOMst WHERE ISNULL(fCntNo, N'') <> N'';
ELSE
  INSERT INTO @Cnt SELECT LTRIM(RTRIM(value)) FROM STRING_SPLIT(@CntNoList, N',');
IF OBJECT_ID('tempdb..#BoRRaw') IS NOT NULL DROP TABLE #BoRRaw;
SELECT m.fCntNo, m.fMONo, i.fMoQty INTO #BoRRaw
  FROM yygy.dbo.t_MPSM_MOMst m JOIN yygy.dbo.t_MPSM_MOItem i ON i.fMONo = m.fMONo
  WHERE EXISTS (SELECT 1 FROM @Cnt c WHERE m.fCntNo LIKE N'%' + c.CntNo + N'%');
CREATE INDEX IX_BoRRaw_CntNo ON #BoRRaw (fCntNo);
PRINT N'抽取行数: ' + CONVERT(nvarchar(20), @@ROWCOUNT);
SELECT fCntNo, SUM(fMoQty) AS qty FROM #BoRRaw GROUP BY fCntNo;
SELECT COUNT(*) AS n FROM #BoRRaw;
DROP TABLE #BoRRaw;`
  assert.equal(checkReadOnly(plan).ok, true, '完整临时工作区日志脚本应放行')
}
// 工作区脚本仍拒永久表写、会话态、动态 SQL、游标、事务等越界动作
for (const sql of [
  'SET NOCOUNT ON; INSERT INTO perm VALUES (1)',
  'CREATE TABLE #t (a int); UPDATE perm SET a = 1',
  'CREATE TABLE #t (a int); SET IDENTITY_INSERT perm ON',
  'CREATE TABLE #t (a int); SET ROWCOUNT 0',
  'CREATE TABLE #t (a int); BEGIN TRAN',
  'CREATE TABLE #t (a int); DECLARE @c CURSOR FOR SELECT 1',
  'CREATE TABLE #t (a int); CHECKPOINT',
  'CREATE TABLE #t (a int); ENABLE TRIGGER tr ON perm',
  'CREATE TABLE #t (a int); EXEC(\'DROP TABLE perm\')',
  'CREATE TABLE #t (a int); ALTER TABLE #t ADD b int',
  'CREATE TABLE #t (a int); DROP TABLE #t, perm',
  'CREATE TABLE #t (a int); INSERT INTO #t OUTPUT inserted.a INTO perm SELECT 1',
  'CREATE TABLE #t (a int); SELECT * INTO perm FROM src',
  'SET NOCOUNT ON; SELECT 1',
  'DECLARE @x INT; SELECT 1',
  'CREATE TABLE #t (a int); UPDATE #t SET a = 1 FROM perm AS #t',
  'CREATE TABLE #t (a int); UPDATE #t SET a = 1 FROM perm #t',
  'CREATE TABLE #t (a int); UPDATE #t SET a = 1 FROM [perm] AS [#t]',
  'CREATE TABLE #t (a int); UPDATE #t SET a = 1 FROM perm [#t]',
  'CREATE TABLE #t (a int); INSERT INTO [@t] SELECT 1',
  'CREATE TABLE #t (a int); WITH c AS (SELECT 1), #t AS (SELECT * FROM perm) UPDATE #t SET a = 1',
  'CREATE TABLE #t (a int); SELECT * INTO [#t] FROM src',
  'CREATE TABLE #t (a int); DELETE #t FROM perm AS #t',
  'CREATE TABLE #t (a int); DELETE #t FROM perm #t',
  'CREATE TABLE #t (a int); INSERT INTO #t SELECT * FROM perm AS #t',
  'CREATE TABLE #t (a int); INSERT INTO #t SELECT * FROM perm #t',
  'CREATE TABLE #t (a int); WITH #t AS (SELECT * FROM perm) UPDATE #t SET a = 1',
  'CREATE TABLE #t (a int); WITH #t AS (SELECT * FROM perm) DELETE #t',
  'DECLARE @t TABLE (a int); UPDATE @t SET a = 1 FROM perm AS @t',
  'DECLARE @t TABLE (a int); UPDATE @t SET a = 1 FROM perm @t',
  'UPDATE #t SET a = 1 FROM perm AS #t',
  'UPDATE #t SET a = 1 FROM perm #t',
  'DELETE #t FROM perm #t',
  'INSERT INTO #t SELECT * FROM perm #t',
]) {
  assert.ok(!checkReadOnly(sql).ok, `工作区脚本越界动作必须拒：${sql}`)
}
// 同名 #/@ 别名或 CTE 不得遮蔽临时表写入目标；真实临时表来源/目标仍放行
assert.equal(checkReadOnly('UPDATE #t SET a = 1 FROM #t').ok, true)
assert.equal(checkReadOnly('DELETE #t FROM #t').ok, true)
assert.equal(checkReadOnly('INSERT INTO #t SELECT * FROM #t').ok, true)
// 其他方言不放开临时表写（fail-closed，词法不同需各自跟踪临时名）
assert.equal(checkReadOnly('SELECT [update], [delete] FROM t').ok, true, '引号标识符不是黑名单动词')
assert.ok(!checkReadOnly('CREATE TEMPORARY TABLE t (a INT)', 'mysql').ok)
assert.ok(!checkReadOnly('CREATE TEMP TABLE t (a INT)', 'postgres').ok)
assert.ok(!checkReadOnly('CREATE TEMP TABLE t (a INT)', 'sqlite').ok)
assert.ok(!checkReadOnly('SET NOCOUNT ON; SELECT * INTO #t FROM src', 'mysql').ok, 'mysql 不放行工作区脚本')

// ── mssql 金样：逐字节保持现行为（多库改造不得回归）──
assert.equal(checkReadOnly('SELECT * FROM t FOR XML PATH(\'\')').ok, true, 'mssql FOR XML 必须放行')
assert.equal(checkReadOnly('SELECT * FROM t FOR JSON PATH').ok, true, 'mssql FOR JSON 必须放行')
assert.equal(checkReadOnly("SELECT a FROM t WHERE x = N'o''k' AND y = 'z'").ok, true)
assert.equal(checkReadOnly('SELECT c FROM #temp WHERE id = @i').ok, true, 'mssql #临时表/@变量是普通标识符')
assert.equal(checkReadOnly('SELECT * INTO #tmp FROM src').ok, true, 'mssql INTO #临时表豁免')
assert.ok(!checkReadOnly('SELECT * INTO perm FROM src').ok, 'mssql INTO 永久表拒')
assert.ok(!checkReadOnly('SELECT 1; UPDATE t SET x = 1').ok, '第二语句 UPDATE 拒')
assert.ok(!checkReadOnly('SELECT 1 SELECT 2').ok, '免分号连写多语句拒')
assert.equal(checkReadOnly('SELECT 1 UNION SELECT 2').ok, true, 'UNION 分支不计新起点')
assert.deepEqual(tokenize('#a', 'mssql').map((t) => t.u), ['#A'], 'mssql # 是标识符起始字符')
assert.deepEqual(tokenize('-- c\nSELECT 1', 'mssql').map((t) => t.u), ['SELECT'], '原口径：数字不产 token')

// ── mysql：词法与黑名单扩张 ──
// /*! 可执行注释旁路（安全级）：内容按代码扫描——DROP 命中黑名单
assert.ok(!checkReadOnly('SELECT 1; /*! DROP TABLE t */', 'mysql').ok, 'mysql 可执行注释内的 DROP 必须拒')
assert.ok(!checkReadOnly('/*! TRUNCATE t */ SELECT 1', 'mysql').ok, '版本化注释前缀（/*!40000）同样按代码扫')
// 注释内 DROP 在 mssql 方言下仍是注释（行为不变）
assert.equal(checkReadOnly('SELECT 1; /* DROP TABLE t */').ok, true)
assert.equal(checkReadOnly('/* 普通 */ SELECT 1', 'mysql').ok, true)
// # 行注释（mssql 是标识符字符——方言分叉）
assert.equal(checkReadOnly('# comment\nSELECT 1', 'mysql').ok, true)
assert.deepEqual(tokenize('#c\nSELECT', 'mysql').map((t) => t.u), ['SELECT'])
// 反引号标识符（含 `` 转义）
assert.equal(checkReadOnly('SELECT `weird``name` FROM `db`.`t`', 'mysql').ok, true)
// FOR UPDATE / FOR SHARE：全深度拒（顶层与子查询）
assert.ok(!checkReadOnly('SELECT * FROM t FOR UPDATE', 'mysql').ok)
assert.ok(!checkReadOnly('SELECT * FROM t FOR SHARE', 'mysql').ok)
assert.ok(!checkReadOnly('SELECT (SELECT 1 FOR UPDATE)', 'mysql').ok, '子查询里的 FOR UPDATE 也要拒')
// mssql 的 FOR 不在黑名单（金样：FOR XML 放行已断言）
// 第二语句写动词扩张
for (const w of ['REPLACE', 'LOAD', 'RENAME', 'CALL', 'LOCK', 'OPTIMIZE', 'ANALYZE', 'FLUSH', 'PREPARE', 'XA', 'CHECK']) {
  assert.ok(!checkReadOnly(`SELECT 1; ${w} something`, 'mysql').ok, `mysql 第二语句 ${w} 必须拒`)
}
// SELECT INTO（OUTFILE/DUMPFILE/变量）mysql 一律不放行
assert.ok(!checkReadOnly("SELECT * FROM t INTO OUTFILE '/tmp/x'", 'mysql').ok)
assert.ok(!checkReadOnly('SELECT c1, c2 INTO @a, @b FROM t', 'mysql').ok)
// 常规查询放行
assert.equal(checkReadOnly('SELECT `a`.`x` FROM `t` AS `a` WHERE k = \'v\'', 'mysql').ok, true)
assert.equal(checkReadOnly('WITH c AS (SELECT 1) SELECT * FROM c', 'mysql').ok, true)

// ── postgres（词法先行，P0-b 全量联调）──
assert.equal(checkReadOnly('SELECT $$; DROP TABLE t$$', 'postgres').ok, true, '$$ 块串整体跳过')
assert.equal(checkReadOnly("SELECT $tag$ a $$ b $tag$ FROM t", 'postgres').ok, true, '带 tag 的 dollar-quote')
assert.ok(!checkReadOnly("SELECT 1; DO $$ BEGIN EXECUTE 'DROP TABLE x'; END $$", 'postgres').ok, 'DO 动态块拒')
assert.ok(!checkReadOnly("SELECT 1; COPY t TO '/x'", 'postgres').ok)
assert.ok(!checkReadOnly('SELECT 1; VACUUM t', 'postgres').ok)
assert.ok(!checkReadOnly('SELECT * FROM t FOR UPDATE', 'postgres').ok)
assert.equal(checkReadOnly("SELECT E'a\\'b' FROM t", 'postgres').ok, true, "E'' 反斜杠转义不闭串")

// 方言缺省 = mssql（旧调用点零迁移）
assert.equal(checkReadOnly('SELECT * FROM t FOR XML PATH(\'\')').ok, true)

console.log('test-gate-dialects: ok')
