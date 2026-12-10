# 差分测试：自研 Lezer 文法 vs 真 SqlParser（SSMS 智能感知同源）

对官方 `Microsoft.SqlServer.Management.SqlParser` 做**黑盒行为差分**（合法持有二进制、只观察行为，
不反编译——法律干净），用它当地面真值迭代 `src/client/grammar/tsql.grammar` 的覆盖面。

## 组成

- `SqlParserDump.cs` — .NET 真值工具（net472，Framework csc 编译；提取口径镜像 LegacySQL
  SqlTolerantScope：SqlTableRefExpression 表引用 + SqlCommonTableExpression 名 + 错误数，按 SqlBatch 分批）
- `corpus.txt` — 语料（`### id=xx valid=0|1` + SQL 正文；有效用例比表/CTE 集合，无效用例只比错误检出）
- `diff-harness.mjs` — 我方清单提取 + 等价判定 + 分组报告
- `truth.json` / `sqlparser-dump.exe` / `*.dll` — 生成产物（.gitignore，不入库）

## 用法

```sh
# 1) 生成真值（改语料后必跑；DLL 需自行从 SQL Server 安装目录获取，不入库）
cd scripts/difftest
MSYS_NO_PATHCONV=1 "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /r:Microsoft.SqlServer.Management.SqlParser.dll /out:sqlparser-dump.exe SqlParserDump.cs
./sqlparser-dump.exe corpus.txt truth.json

# 2) 差分报告（--verbose 附失败用例 SQL）
cd ../..
node scripts/difftest/diff-harness.mjs
```

## 等价口径

- 有效 SQL：我方全篇 ⚠ = 0 **且** 表引用集合（`db|schema|name|alias`，大小写不敏感）与 CTE 名集合相等
- 无效 SQL：我方 ⚠ > 0（错误恢复形状双方合法不同，不比集合）
- 真值不采而我方超集、不计入比对：TVF（APPLY/FROM 位函数）、@表变量、派生表/VALUES、SELECT INTO 目标
- 批粒度差异是设计使然：真值仅 GO 分批，我方 GO/;/空行

## 基线与目标（2026-11-12）

| 里程碑 | 数字 |
|---|---|
| 手工语料初始基线 | 59/76（77.6%）——差分首轮即抓出：CJK 标识符缺失（真 bug）、MERGE 缺口、三处真值口径差 |
| 手工语料修复后（CJK + MergeStmt + 口径对齐） | **77/77（100%）**，有效语法识别 68/68；回归 test-treescope 112/112 |
| **真实 ERP 语料基线**（ERPDemo 分层抽样 296 文件） | **6/287（2.1%）**，零错识别 15/296；另有 9 个文件真值本身报错（观察项） |
| 差分循环 R1：CJK 标识符 + MergeStmt + 真值口径对齐 | 77/77 手工 100%；真实语料 13/287（4.5%） |
| R2：**空行批界移除**（T-SQL 批界只有 GO/;——空行是排版，ERP 语句中段空行极常见，硬批界把 SELECT 拦腰切两批） | **149/287（51.9%）**，+47pp 单点最大修复 |
| R3：OtherStmt 体 sink 化（SET @x=dbo.fn(...) 点链）+ IF-BEGIN 流 | **216/287（75.3%）** |
| R4：函数签名 sink 流（`varchar(20)` 括号类型参数/注释/`returns` 类型）+ CASE 分支容函数调用 | **265/287（92.3%）**，零错识别 274/296 |
| R5：DQString `""` 转义 + INSERT...EXEC + 游标（OPEN/FETCH/CLOSE/DEALLOCATE）+ `AS EXTERNAL NAME` CLR 体 | **273/287（95.1%）** |
| R6：**FnLR 外部词法器**（`peek()` 前窥——`left(`/`right(` 发函数词元，否则 JOIN 锚，双语义终结）+ FOR XML + INSERT 点列清单 + FuncSig 去杂 | **276/287（96.2%）**，零错识别 285/296；回归 112/112、手工 100% 保持 |
| R7：**嵌套块注释**（外部词法器 + 嵌套深度计数，真因=当年 `input.peek` 误当属性恒真短路）+ 游离 `*/` 跳过 + `db..t` 空段名 + 批界扫描器注释嵌套对齐（批界不再切进注释中间） | **280/287（97.6%）** |
| R8：函数 `AS` 可选（无 AS 直接 BEGIN 的 ERP 形态）+ 内联 RETURN 冲突标定 + `::fn` 双冒号函数（TableRef/SinkAtom 双入口） | **287/287（100.0%）**，零错识别 296/296；手工 100%、回归 112/112、构建全绿 |


**已知边界（已清零——当前无已知失败）**：

- 多版本定义文件的真值不对称、`::fn`、`db..t` 空段名、嵌套注释、游离 `*/`——全部已在 R5~R8 解决
- 嵌套注释的取舍：T-SQL 官方支持嵌套（SSMS 同语义），外部词法器按深度计数

## 跨项目泛化冒烟（2026-11-12，R9 轮）

用另外两个独立产品线的 SSDT 库做泛化检验（摄取脚本已泛化为自动发现子目录+递归抽样+纯比例配额）：

| 项目 | 抽样 | 冒烟初值 | R9 修复后 | 新增修复 |
|---|---|---|---|---|
| HRDemo（人力资源，2,914 文件） | 180 | 98.3%（开箱） | **180/180（100%）** | 视墙体 `AS WITH cte...`（CreateViewStmt 体走 ProcBody） |
| MESDemo（MES 制造，20,163 文件） | 185 | 89.4% | **176/180（97.8%）** | FOR JSON / CREATE SEQUENCE DDL（START WITH/INCREMENT BY）/ 游标 FOR UPDATE OF / 触发器结构化（ON 目标 + FOR/AFTER/INSTEAD OF 事件清单）/ `UPDATE(col)` 触发器函数（FnLR 扩展）/ OUTPUT INTO 子句（T-SQL 实际位置：源之前）/ raiserror / DML 目标 TargetName 统一（含 db..t 空段） |

IL_MES 残留 2 例（98.9%），均为源码/真值本身的病态，非文法缺口：

- SP_PMS022：作者删注释留下悬空双 SELECT（`FROM #tmp a WITH(NOLOCK) [行注释] SELECT ...`），
  我方容错解析把后一 SELECT 的点链列名建成了 FromClause 内 NamedTable（4 假表）——真值（SqlParser
  完整恢复）折叠方式不同。影响：该畸形区域假表混入作用域，B 通道不动、正常编辑位不受影响。
- SP_MES_AbsorbedWaitPack：3 个 `SELECT ... INTO #tmp` 目标表——真值（SqlParser SchemaObjectNode）
  采了 SELECT INTO 目标，我方与 LegacySQL 口径一致不采（NamedTableReference 口径）。真值自身对该
  形态的采集在全语料上不一致（其它 48+ 个含 SELECT INTO 的文件真值均不采），故 harness 不跟。

泛化结论：YYGY 上收敛到 100% 的文法骨架，在两个未见过的产品线库上开箱 98.3%/89.4%，
经一轮差分循环后 100%/98.9%——文法的 T-SQL 覆盖面具备跨库泛化能力，剩余为源码病态长尾。
- 与 B 通道择优兜底：这些文件的作用域采集走 B 正则，补全不空

修复历史教条（防重蹈）：① 无限原子兜底流（JunkStmt）引发 GLR 连锁爆炸（⚠×1693）——兜底必须有限形态；② `Statement+` 嵌套在顶层 `Statement*` 内必撞 LALR——壳体用 WithStmt 同款单 Statement；③ 词法无回溯——`/**/` 星排布靠 `"*" ![/]` 分支 + `"**" "/"` 收尾备选，外部 tokenizer 与 Op 的冲突检查是硬墙；④ 摄取必须 GBK 容错（ERP 文件大半 GBK）

**下一个里程碑（真实基线量出）**：DDL 壳结构化——CREATE PROC/FUNCTION/TRIGGER/VIEW 体
（`AS` 后的语句序列 + BEGIN/END 块）目前走 OtherStmt 吞掉 → 体内表引用全缺（281 例失败的主因）。
实施后预期真实语料通过率大幅跃升；表/视图/函数壳里的 SELECT/CTE/临时表全部入作用域。

真实语料流程：

```sh
node scripts/difftest/ingest-real.mjs                    # 分层抽样 → corpus-real.txt（>512KB 跳过）
cd scripts/difftest && ./sqlparser-dump.exe corpus-real.txt truth-real.json
cd ../.. && node scripts/difftest/diff-harness.mjs scripts/difftest/corpus-real.txt scripts/difftest/truth-real.json
```

目标怎么定（每轮迭代照此滚动）：

1. **扩语料优先于修文法**：每轮先加 10-20 条真实形态用例（用户脚本/新语句变体）→ 跑出差异 →
   差异清单即目标清单（缺表/漏报逐条可复现）
2. **两条验收线**：总体 ≥95% 才算"该轮清零"；`err-*` 组漏报 = 0 是红线检测（lint）的前置条件
3. **不回退**：每轮结束 `node scripts/test-treescope.mjs` 必须全绿（语法/作用域/gate 等价回归）
4. 时间盒：每轮 1-2 小时，可停可续；语料膨胀后可按组分文件
