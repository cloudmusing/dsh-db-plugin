<div align="center">

# dsh-db-plugin

[English](https://github.com/cloudmusing/dsh-db-plugin/blob/main/README.en.md) | 中文

**在 DSH 里连数据库、写 SQL、看结果、看执行计划——像用 SSMS 或 Navicat 一样顺手，还能让 AI 和你在同一个工作台里协作。**

[![Release](https://img.shields.io/github/v/release/cloudmusing/dsh-db-plugin?label=release)](https://github.com/cloudmusing/dsh-db-plugin/releases)
[![npm](https://img.shields.io/npm/v/dsh-db-plugin?label=npm)](https://www.npmjs.com/package/dsh-db-plugin)
[![License](https://img.shields.io/github/license/cloudmusing/dsh-db-plugin)](https://github.com/cloudmusing/dsh-db-plugin/blob/main/LICENSE)

12 个数据库入口：SQL Server / Azure SQL / MySQL / MariaDB / TiDB / OceanBase ·
PostgreSQL / KingbaseES · SQLite · ClickHouse · Oracle · Trino

[安装](#安装到-dsh) · [界面预览](#界面预览) · [AI 协作](#ai-与工作台如何协作) · [它能做什么](#它能做什么) · [功能](#功能v03) · [安全](#安全模型) · [参与贡献](#参与贡献)

</div>

## 它是什么

给 **DeepSeek Harness（DSH）** 装一个「数据库客户端」。

装上之后，DSH 左侧栏会多一个「数据库」面板，日常的 SQL 工作都在里面完成：

1. **连库**：新建连接，12 种数据库可选；密码由宿主加密保存在本机，浏览器里不留明文。
2. **看结构**：左边展开 服务器 → 库 → 表 / 视图 / 存储过程 → 列；右键「前 1000 行」「生成 CREATE / DROP」。
3. **写 SQL**：中间是多页签编辑器，按方言高亮，自动补全表名、列名、JOIN 条件，带语法检查与格式化。
4. **看结果**：下面像 Excel 一样的网格，支持选区、复制、筛选、排序，导出 CSV / Excel。
5. **调性能**：打开「执行计划」，看哪一步最贵、实际行数和估计差多少、缺什么索引。

同一套能力也开放给 AI：你可以让 DSH 里的模型帮你查数据、看表结构、分析慢 SQL。
**AI 不是另接一个数据库的旁路工具**——它和你在面板里用的是同一个连接、同一批页签、同一份结果，
区别只是操作方式：你点鼠标，它调工具。
**但默认它什么都碰不到**——必须由你按连接授权；写操作逐次审批；所有操作留审计记录。

## 界面预览

> 以下截图使用内置 SQLite 演示库（orders / products / customers）拍摄，不含任何真实客户数据。

### 新建连接

![新建连接](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/connect.png)

按数据库类型切换表单：SQLite 只需选文件，服务器类引擎填地址与账号；底部可直接选择 AI 访问级别（默认未授权）。

### 对象树

![对象树](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/object-tree.png)

连接 → 数据库 → 表 / 视图 / 存储过程 → 列逐层展开，主键与自增有徽标；右键可「前 1000 行」或生成 CREATE / DROP。

### 目录感知补全

![目录感知补全](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/completion.png)

输入 `SELECT * FROM ord` 时直接提示表名 `orders`（标注「main · 表」来源），关键字候选同时出现——候选来自真实目录，不是静态词表。

### 结果网格

![结果网格](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/results.png)

执行后按页签展示「结果 / 消息」，支持选区、复制、底部快速筛选，右上角可导出 CSV / Excel；示例查询返回 20 行。

### 执行计划

![SQL Server 预估执行计划](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/sqlserver-plan.png)

SQL Server 的计划以可交互图展示：数据流从右向左，节点标注相对成本，可导出 `.sqlplan`、切换树视图；实际计划还会标出实际 vs 估计行数与缺失索引建议。（示例为 `sys.objects` 系统目录查询，不涉及业务数据。）

![SQLite 执行计划](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/plan.png)

其他引擎走 EXPLAIN 通道：SQLite / ClickHouse / Trino / Oracle 为文本树，MySQL / PostgreSQL 为可交互计划图。

### AI 访问授权

![AI 访问授权](https://raw.githubusercontent.com/cloudmusing/dsh-db-plugin/main/assets/screenshots/ai-access.png)

AI 工具按连接档案授权，默认「未授权」；在这里切换只读 / 读写，写操作仍需逐次人工审批。

## AI 与工作台如何协作

这是本插件区别于普通数据库客户端、也区别于单独给 AI 接数据库的工具的地方：
**人和 AI 共享同一个工作台，而不是各查各的。**

### 场景一：一起排查慢 SQL

1. 你在编辑器里选中一条 SQL，问 AI「这条为什么慢」。
2. AI 调 `db_plan` 取实际 / 预估执行计划、调 `db_schema` 看表结构、调 `db_analyze` 做编译校验。
3. 它告诉你瓶颈——全表扫描、实际行数和估计差了十倍、缺哪个索引——你在「执行计划」页签里用同一份计划自己复核，再决定改不改。

> 关键：AI 看到的就是你看到的那份计划，不是另一套黑盒连接里跑出来的结论。

### 场景二：让 AI 改数据，但由你拍板

1. AI 起草 `UPDATE` / `DELETE`，调用 `db_execute`。
2. 系统先看授权：只读 → 直接拒绝；读写授权 → 弹出审批卡，显示目标连接和完整 SQL。
3. 你点批准才执行；审批期间你换了连接，这次审批自动作废。全程写审计（只记 SQL 哈希，不记原文）。

### 场景三：接手一个陌生库

1. 你说「帮我摸清这个库里订单相关的表」。
2. AI 用 `db_schema` / `db_metadata` 列出表、列、外键和存储过程，起草一条查询。
3. 它把 SQL 写进一个新页签（`db_new_tab` + `db_editor_write`），你在编辑器里接着改——补全、格式化、执行都在。

> 关键：AI 交付的是「可以直接继续编辑的 SQL」，不是聊天里一段要你手动复制的文本。

### 场景四：结果在网格里继续用

1. AI 跑 `db_query`，结果直接出现在结果区（设置里开启「回显」时）。
2. 你接着筛选、排序、导出 Excel；之后 AI 还能用 `db_result_read` 分页读同一份结果继续分析。

> 关键：人和 AI 共用同一份结果快照，不是各算各的。

### 场景五：AI 不会在你看不见的地方改东西

- 工具默认跟随你当前所在的页签；要操作别的页签会先被拦一次，需要显式确认（`confirmTab`）。
- 你一旦切换页签，之前的确认立即失效，防止 AI 继续操作你不再关注的页签。

### 和其他方案比

| | 传统数据库客户端 | 给 AI 单接数据库的工具 | 本插件 |
|---|---|---|---|
| 人用的完整界面（树 / 编辑器 / 网格 / 计划） | ✅ | ❌ | ✅ |
| AI 能直接查数据 | ❌ | ✅ | ✅（按连接授权） |
| 人和 AI 共享连接、页签、结果 | ❌ | ❌ | ✅ |
| 写操作人工审批 | — | 视实现而定 | ✅ 逐次审批 |
| 操作审计 | 少数有 | 一般没有 | ✅ 默认记录 |

## 它能做什么

| 你遇到的情况 | 插件怎么帮你 |
|---|---|
| 只想快速看一眼某张表 | 对象树右键「前 1000 行」，不用写 SQL |
| 记不住表名、列名 | 打字时自动补全；连 `JOIN … ON` 的连接条件都能整句提示 |
| 想确认一条 SQL 对不对 | 不执行，先点「分析」：只做语法 / 编译检查 |
| 结果要发给同事 | 按当前筛选导出 CSV / Excel，几十万行也只是慢一点，不会把 DSH 撑崩 |
| SQL 跑得慢 | 执行计划图：成本热区、实际行数 vs 估计行数、缺失索引建议 |
| 想回顾之前查过什么 | 结果区按页签保留，断开连接后还能继续翻阅、导出 |
| 想让 AI 帮忙查数 | 给某个连接「只读」授权后，直接在聊天里问它 |
| 想让 AI 改数据 | 需要「读写」授权，而且每次写操作都要你点批准 |
| 怕密码落到浏览器里 | 密码只在本机宿主侧解密，浏览器存储只留非敏感字段 |

## 支持的引擎（12 个产品入口）

SQL Server / Azure SQL / MySQL / MariaDB / TiDB / OceanBase(MySQL) / PostgreSQL /
KingbaseES（openGauss 为隐藏别名）/ SQLite / ClickHouse / Oracle / Trino。

- 驱动按 family 分派（`src/shared/engines.js` 单一描述表），未知引擎 fail-closed。
- 执行计划：SQL Server 走 XML 图；MySQL/PostgreSQL 走 docs 图（JSON/text → planir）；
  SQLite/ClickHouse/Trino/Oracle 走 EXPLAIN 文本计划。
- 语言服务：T-SQL 全量（语法树补全/lint/悬停/参数提示）；MySQL/PG 族统一补全 + 校验/格式化；
  SQLite/ClickHouse/Oracle/Trino 提供高亮、统一补全与 EXPLAIN 分析校验。
- 成熟度：SQL Server/MySQL/PostgreSQL 有真库回归；其余无真库记录时按 experimental 标注。

## 结构

```
cordis.patch.yml      # 组合包装载清单（宿主插件条目 db-workbench）
src/shared/           # 宿主/浏览器共用的引擎描述表（engine → family → 能力位）
src/host/             # 宿主侧（Node）：连接管理 / 驱动目录 / 目录查询 / 执行计划 / /api/db/* 路由 / db_* 工具
src/client/           # 浏览器侧（React + CodeMirror 6）：面板注册 / 对象树 / 编辑器 / 补全 / 结果 / 计划视图
lib/client.js         # 构建产物（esbuild 打包成 DSH 浏览器模块加载器格式，随仓库提交）
lib/client.engine.js  # 浏览器语言服务 chunk（dt-sql-parser / sql-formatter，按需加载）
scripts/build-client.mjs
```

- 宿主入口：`src/host/index.js`（ESM，`{ name, inject, apply }` cordis 插件）。
- 客户端入口：`src/client/entry.jsx` → 构建 → `lib/client.js`
  （`window.__ModuleLoader__.load({ id, factory })` 格式；`react`、`@deepseek-ai/*` 为平台外部模块）。

## 开发

```sh
pnpm install --store-dir ./.pnpm-store-local   # 本机共享 store 已损坏，务必用项目本地 store
node scripts/build-client.mjs                  # 重新构建 lib/client.js
```

## 安装到 DSH

本插件是 DSH 组合包（bundle），运行需要 DSH 宿主（开发验证版本 0.2.2-rc.5）。

### 让 AI 安装

把下面这句话发给能操作本机的 Agent：

> 帮我把 https://github.com/cloudmusing/dsh-db-plugin 的最新版本安装到我正在使用的 DSH。先读仓库的 README「安装到 DSH」与 AGENTS.md，按里面的方式选择一种安装（优先 Release TGZ）；如果已经装过旧版，保留现有设置原地升级。装好后告诉我实际版本和安装到的 profile，重启由我自己操作。

### 方式一：会话内安装（推荐）

在 DSH 会话中使用 `plugin_manager` 工具，target 填 Release 中的 TGZ：

```text
install_bundle  target: https://github.com/cloudmusing/dsh-db-plugin/releases/latest/download/dsh-db-plugin.tgz
```

### 方式二：npm 公共仓库

插件已发布到 npm（[dsh-db-plugin](https://www.npmjs.com/package/dsh-db-plugin)）。在 DSH 会话中按包名安装，`dsh-db-plugin` 取最新版，`dsh-db-plugin@0.3.3` 固定版本：

```text
install_bundle  target: dsh-db-plugin
```

### 方式三：插件市场

1. 打开 DSH「插件 → 发现 → 添加索引源」（没有「发现」时，先在「插件 → 实验性插件」启用「自定义插件索引」）。
2. 粘贴索引地址，保存后在列表中找到「多数据库 SQL 工作台」并安装：

```text
https://cloudmusing.github.io/dsh-db-plugin/index.json
```

3. 安装确认框会显示来源为 Git 仓库 `cloudmusing/dsh-db-plugin` 与固定提交，核对后再确认。

### 方式四：本地源码（开发调试）

克隆仓库到本机，把仓库目录的绝对路径作为 target：

```text
install_bundle  target: <本仓库绝对路径>
```

启用后左侧栏出现「数据库」面板。

## 上手

1. 打开左侧「数据库」面板 → 新建连接 → 选引擎、填服务器 / 账号（SQLite 选文件即可）。
2. 连上后展开对象树，双击表看前 1000 行，或右键「新建查询」。
3. 写 SQL 时补全自动弹；整篇或选中一段执行，结果出现在下方网格。
4. 想看性能就切到「执行计划」页签；想给 AI 用，就去 **设置 → AI 访问** 给这个连接授权。

## 功能（v0.3）

- 连接对话框：12 个引擎入口按描述表显隐字段——SQLite 文件路径 + 只读开关、Oracle 服务名/SID + 架构、
  Trino Catalog + 架构、各引擎端口/SSL/加密默认值；连接档案保存在本机，密码由宿主加密存入
  `~/.dsh-db-plugin/secrets.enc`，浏览器存储不再保留明文（旧档案的明文密码会在宿主更新后自动迁移）
- 左侧对象树：服务器 → 数据库（Oracle 为架构）→ 表/视图/存储过程/函数 → 列（PK/IDENTITY 徽标），
  右键可新建查询 / 前 1000 行 / 生成 CREATE/DROP / 复制连接串；双击插入编辑器
- 多页签 SQL 编辑器：按方言高亮（T-SQL/MySQL/PG/SQLite/Oracle/Trino…）、脏标记、Ctrl+S 保存/打开宿主机 .sql 文件；
  右键菜单 = 复制 / 粘贴 / 全选（Ctrl+A）/ 格式化代码 / 引用选中代码到会话
- 目录感知补全：关键字/多词短语/对象/列（别名感知、sys 与 INFORMATION_SCHEMA 内置清单、PK 置顶）
  - JOIN … ON 连接条件（移植 LegacySQL SqlJoinPlanner）：按作用域表对给出整词条件——外键（复合键
    AND 拼接、子表在前、悬停列类型与 ON DELETE/UPDATE）、同名列配对（外键优先去重）；`ON t.` 成员位
    省略已输入的左限定符；`ON … AND/OR` 续接继续提示
- 执行（整篇或选区）→ 结果网格 + 消息 + 耗时
  - **SQL Server 按 GO 分批执行**（vscode-mssql / SSMS 口径）：GO 是客户端工具的批分隔符、服务器
    不认，所以宿主先按 `GO`（含 `GO n`、行尾注释；字符串 `'…'`/`"…"`、括号名 `[…]`、行/块注释里的
    GO 不算）切批，再**逐批走 execSqlBatch**、共用一条连接与一次运行（同一 runId 合并结果集）：
    模块 DDL 是批首语句（不触发 Msg 111），`SET QUOTED_IDENTIFIER / ANSI_NULLS …` 对后续批真正生效，
    `#临时表` 跨批可见；首错即停，错误行号按批起始行回填成文档行号。「分析」与 `db_analyze` 同口径
    逐批 PARSEONLY/NOEXEC。（执行计划仍按单个批取图，含 GO 的脚本会提示只选一批。）
  - 网格交互（对照 LegacySQL SqlResultGrid）：行 hover；单击/拖拽/Shift 连续单元格选区；行号列整行选中；
    角钮或 Ctrl+A 全选；右键 / Ctrl+C 复制（TAB 列 + CRLF 行，可含列标题，NULL 记空）
  - 导出（CSV / XLSX）：有生效筛选（底部快速筛选或列筛选）时只导出筛后行——内联结果在浏览器侧过滤，
    宿主大结果把同一筛选口径下发流式筛行；对话框与导出回执均按筛后行数计量
  - **结果分级驻留（宿主内存与总行数解耦）**：小结果全量直返；中等结果（整批 ≤256MB 且单集 ≤50 万行）
    驻宿主内存；超过才全量落盘 `~/.dsh-db-plugin/spill/`（JSONL + 行偏移索引，磁盘预算 2GB）。
    无论驻留层级，发往浏览器的响应都按页封顶（单集 ≤5000 行/8MB），网格滚动经 `/api/db/result-page`
    按需分页（内存驻留零磁盘开销），筛选/排序前自动后台全量加载，CSV 大结果由宿主流式导出——
    单次响应体量与结果大小解耦（此前缓冲模式曾因 37.8 万行 × 多列结果的三份全量拷贝把宿主撑到
    OOM 崩溃）。`db_result_read` 同样可分页读全量。结果生命周期与连接解耦（SSMS 口径）：断开连接
    保留结果可继续翻阅/导出，页签关闭或该页签下次执行时清理（落盘目录 + 注册表；插件启停/DSH
    重启全量清扫）。
- 执行计划：非 mssql 族走 EXPLAIN 通道——MySQL/PG 为可交互计划图，SQLite/ClickHouse/Trino/Oracle
  为文本树（「执行计划」页签同层展示）；「分析」按钮与 `db_analyze` 共用不执行校验通道。
- 预估/实际执行计划图（SQL Server，vscode-mssql 口径）：横向操作符树（根在左、数据流从右向左）、
  成本占比热区、边粗细随行数、实际行 vs 估计行与偏差提醒、运行时计数、节点完整属性、
  缺失索引建议、多语句切换、缩放；实际计划同批返回的结果集与「执行计划」页签并存
- AI 模型工具：`db_query`（只读闸；SQL Server 另放行 #临时表 / @表变量工作区脚本）、`db_schema`、`db_metadata`（搜索/详情/原生 CREATE 定义）、`db_analyze`（语法 / 语法+编译检查，不执行）、`db_result_read` 分页结果、`db_metadata_read` 分页读取大定义、`db_plan` 预估/实际计划
  文本树、`db_execute` 执行（读写 SQL 需写授权+审批；只读 / 临时工作表批次按只读授权直通）、`db_get_state` / `db_new_tab` / `db_editor_read` / `db_editor_write`
  工作台读写。数据面工具默认无访问权，需按连接档案授权（见下节）。
- **AI 跟随用户当前页签**：工具的 `tab` 缺省=活动页签（推荐），模型只在用户点名某个页签时才显式传。每个带页签的工具结果都以一行
  `[页签]` 语境行收尾——本次命中的页签 vs 用户此刻的活动页签（含"用户 12 秒前切过来"），模型据此发现用户已切页签。
  `db_query` / `db_execute` / `db_plan` / `db_editor_write` 显式打到非活动页签时先被拦一次（`页签校验未通过`，什么都不做），
  须带 `confirmTab: "<页签>@<活动页签>"` 重试；确认按「会话 × 工具」记住（用户没再切页签时，同一工具对该页签的后续调用不必
  重复带令牌，读类结果的语境行改用"已确认的后台页签"；只读查询的确认不放行写回 / 写库），用户再切页签即作废并重新拦截，
  审批卡同时注明目标是后台页签。读类工具
  （`db_get_state` / `db_editor_read` / `db_schema` / `db_metadata` / `db_result_read` / `db_analyze`）不拦，只带 ⚠ 提示。
- **大定义 artifact**：`db_metadata` 的定义正文不超过 32KB UTF-8 时直接返回；超过则原子写入
  `~/.dsh-db-plugin/metadata/`，返回不透明 `artifactId`、字节数、SHA-256 与 `db_metadata_read` 分页提示。
  分页按 16KB UTF-8 安全块，单 artifact 16MB、每页签 64MB/10 个、全局 128MB/200 个，TTL 2 小时。
  artifact 沿用原档案授权，断开连接仍可读，关闭页签或插件卸载时清理。

## 安全模型

- **凭据保险库**：密码以 AES-256-GCM 加密存于 `~/.dsh-db-plugin/secrets.enc`，密钥 `secrets.key`
  仅本机用户可读；密码只在宿主侧解密，浏览器 localStorage 不再保留明文。保存的密码与连接目标指纹
  （引擎/服务器/端口/认证方式/账号/连接串；Oracle 另含 service/SID 与 connectType）绑定，改目标后旧密码不再使用（fail-closed）。
- **档案级授权（默认拒绝）**：AI 工具按「连接档案 × 连接目标指纹」授予只读 / 读写，跨 DSH 会话持久生效；
  新档案默认拒绝，在 设置 → AI 访问 或连接对话框中管理。改服务器 / 账号 / 认证方式后授权自动失效。
  `db_execute` 与 `db_plan(mode=actual)` 即使在读写授权下仍需逐次人工审批（原生审批卡；无 agent 时回落
  面板审批卡，300s 未决视为拒绝）。审批期间换连接则作废。只读查询与 #临时表 / @表变量工作区脚本
  属只读批次，只读授权即可经 `db_execute` 直接执行、不触发审批。
- **分析不执行**：`db_analyze` 只需只读授权，不触发写审批，也不改结果快照。SQL Server 将
  PARSEONLY/NOEXEC 设置、用户脚本、复位分三批发送，并拒绝脚本内的 `SET PARSEONLY/NOEXEC`，保护启用失败时
  不发送用户脚本；MySQL/PostgreSQL 按会话词法设置逐语句 EXPLAIN，并拒绝 MySQL 可执行注释，避免只包首句
  而让后续语句裸跑。非 SQL Server 引擎没有纯语法模式，统一返回实际的编译校验模式。
- **#临时表 / @表变量不算写**：SQL Server 的 `#` / `##` 临时表与 `@` 表变量是会话内 worktable（落在 tempdb），
  只读授权即可经 `db_query` / 面板只读通道执行 CREATE TABLE #t、INSERT/UPDATE/DELETE、CREATE INDEX … ON #t、
  DROP TABLE #t；也允许用 SET NOCOUNT、DECLARE、IF/ELSE、WHILE、PRINT 组织多语句、多结果脚本
  （`db_query` 只返回第一个结果集）。目标不是 `#` 表 / `@` 表变量、`SELECT INTO` 永久表、`OUTPUT … INTO`
  永久表、EXEC/动态 SQL、游标、事务等一律仍拒——临时工作区豁免不外溢到永久表。
- **审计**：AI 数据面操作追加到 `~/.dsh-db-plugin/audit.jsonl`（5MB 轮转一份），只记 SQL 的 SHA-256、
  字节数与固定元数据，不含 SQL 原文、密码、连接串、搜索词、定义正文、默认值、注释或 artifact 路径；
  元数据读取在审计不可写时丢弃结果，写类操作同样 fail-closed 拒绝执行。
  最近记录可在 设置 → 审计日志 查看。
- **结果隔离**：结果快照与元数据 artifact 均携带产生它们的档案身份，`db_result_read` / `db_metadata_read`
  按各自原身份授权——换连接后读不到其他档案的结果；`db_new_tab(connect=true)` 需来源档案的只读授权。
- **边界**：编辑器全文（`db_get_state` / `db_editor_read`）不设授权（AI 起草 SQL 需要上下文），
  请勿在其中粘贴长期凭据；本机 `/api/db/*` 信任已通过宿主鉴权的页面，安全边界针对 AI 工具面。

## 补全引擎架构（语法树通道）

> 差分测试管线见 [scripts/difftest/README.md](https://github.com/cloudmusing/dsh-db-plugin/blob/main/scripts/difftest/README.md)。

补全为**双通道竞争择优**（语义参照 LegacySQL
SqlScopeAnalyzer 的 Score 口径）：

- **通道 A（主）**：自研结构化 T-SQL Lezer 文法（`src/client/grammar/tsql.grammar`，~180 行骨架
  语法——只建补全消费的结构：Statement/SelectStmt/FromClause/NamedTable/CteDef/DerivedTable/
  UnionTail…，表达式一律 sink 化）。每次补全按**批**（GO/;/空行切分）同步解析（5KB 批实测 ~2ms），
  产出真层级帧作用域：SelectStmt 嵌套帧链、UNION 对侧经 UnionTail 断链隔离、CTE（显式列/输出列，
  别名优先）与派生表自备列、TVF 双形态、INSERT/UPDATE/DELETE 孤儿目标、UPDATE…FROM 双表。
  关键字大小写不敏感匹配走 `keywords.js` 的 @external specialize（canShift 门控——上下文关键字）。
  残缺输入（尾点/半截/嵌套）结构节点存活，错误局部化为 ⚠ 不丢树。
- **通道 B（兜底）**：原有正则/回扫实现（aliasMap/keywordgate/classify）原样保留；每键双算，
  按 `Score = 零错误4 + 帧内2 + min(去重表数,3)` 择优，A 解析失败/贫瘠才让位——"不许炸补全"。
- 高亮与补全解耦：编辑器仍用官方 `sql({dialect: MSSQL})` 高亮（零改动），自研文法只服务补全。

工程要点：

- 文法产物入库：`tsql-parser.js/.terms.js` 由 `node_modules/.bin/lezer-generator` 生成；
  构建时再生成做**字节比对**（漂移 fail 提示重新生成，防生成器版本悄悄换树）。
- 坐标契约：treescope 全部函数批内坐标进出，complete.js 接缝处 ±batchStart。
- 双开关：`complete.js` 顶部 `TREE_CLASSIFY_ENABLED` / `TREE_SCOPE_ENABLED`（识别层/作用域层
  独立可关，关闭即回到 main 行为）。
- 测试：`node scripts/test-treescope.mjs`——语法层 41 场景、作用域金标准（UNION 隔离/CTE/派生表/
  帧链/孤儿/批界）、成员位、gate 与 B 通道等价性（H 组）、Score 择优、性能预算（10/50 单位批）、
  端到端集成模拟（stub 目录）。
- 已知边界：MERGE 走 OtherStmt 兜底（不结构化）；`TOP (n) WITH TIES` 局部 ⚠；跨库表 db 段
  采集但列不穿透（按当前库拉）。

## 后续路线

- 计划图交互增强（缩放适配窗口、并行线程明细展开、计划 XML 导出）
- 补全引擎完整移植（使用频度 RankBoost、片段 Tab 停靠）
- 幽灵建议（LLM 逐词接受）、参数提示、悬停详情、lint
- 每页签独立连接的连接串编辑器、tabs.json 宿主持久化、执行历史

## 故障排查

- **连接数据库失败：`createRequire.resolve.paths is not a function or its return value is not iterable`**
  readable-stream（mssql → tedious 传递依赖）用 `require('process/')`、`require('string_decoder/')`
  这类带斜杠的老式写法引用内置模块；DSH 宿主的 CJS 钩子（dsh-hmr）不放行这种名字，
  进入 dsh-app-boot 的包重定位路由后 `require.resolve.paths()` 对内置模块名返回 null，
  路由未兜底直接崩溃。v0.3.1 起 SQL Server 驱动在首次 `require('mssql')` 前自动就地把两处
  改写为等价的 `node:` 前缀（`src/host/patch-readable-stream.js`：幂等、写临时文件再 rename
  以断开 pnpm store 硬链接、失败只记日志），无需手动执行任何脚本；`src/host/drivers/mssql/
  connection.js` 仍用 `createRequire` 加载 mssql，绕开宿主 ESM 解析钩子对第三方裸包名的同款崩溃。
  （0.3.0 曾用 postinstall 跑 `scripts/patch-readable-stream.mjs`，但 files 白名单不含 scripts/，
  tarball 安装必然 MODULE_NOT_FOUND——已废弃该方式。）

- **桌面端启动失败：`desktop welcome: Web authentication failed`**
  宿主每次启动都用新的随机端口签发 `dsh-auth-<sha256(host:port)>` Cookie，旧 Cookie 约 30 天后过期且
  永不覆盖；累计约 70 个后 `Cookie` 请求头超过 Node http 默认 16KB 上限（宿主回 431），Electron 把非
  2xx 视为鉴权失败，应用无法启动。完全退出 DeepSeek Harness 后执行 `node scripts/clear-auth-cookies.mjs`
  清理即可（脚本先备份 Cookie 库）；根治需上游让 Cookie 名不随端口变化，或在启动前清理旧 Cookie。

## 关键词

sql workbench · database client · dsh plugin · sql server · mysql · postgresql · sqlite ·
clickhouse · oracle · trino · execution plan · database tools · ai database query

## 参与贡献

欢迎通过 [Issues](https://github.com/cloudmusing/dsh-db-plugin/issues) 反馈问题、通过 Pull Request 提交改进，协作流程与代码纪律见
[CONTRIBUTING.md](https://github.com/cloudmusing/dsh-db-plugin/blob/main/CONTRIBUTING.md)。要点：

- 本仓库为 DSH 插件，`@deepseek-ai/*` 为平台外部模块，完整运行需要 DSH 平台宿主；
- 修改 `src/client/**` 后必须重建产物并提交 `lib/client.js`（`node scripts/build-client.mjs`）；
- 请勿在 Issue/PR 中粘贴真实连接串、密码或客户数据。

## 许可

[MIT](https://github.com/cloudmusing/dsh-db-plugin/blob/main/LICENSE)。
