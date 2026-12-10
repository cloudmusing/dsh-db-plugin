# dsh-db-plugin — 项目 Agent 规则

DSH 多数据库 SQL 工作台插件（12 引擎；SQL Server / MySQL 族 / PG 族 / SQLite / ClickHouse / Oracle / Trino）。
宿主侧 `src/host`（Node + mssql/mysql2/oracledb/pg/xlsx），浏览器侧 `src/client` → 构建产物 `lib/client.js`
+ 语言服务 chunk `lib/client.engine.js`。**本仓库是唯一事实源**：现场机器可能按 tarball 重建源码（无 git），
现场应急修复必须同步回本仓库再重新打包。用户向文档在 `README.md`。

## 打包分发纪律（0.3.0 事故教训，勿重蹈）

- `package.json` 的任何生命周期钩子（postinstall 等）引用的文件**必须**在 `files` 白名单内。
  0.3.0 的 `postinstall: node scripts/patch-readable-stream.mjs` 因 `scripts/` 不在白名单，
  tarball 安装时 MODULE_NOT_FOUND，**整个安装失败回滚**（本机 dev 不触发，故本地全绿仍会翻车）。
  当前包已移除 postinstall；要恢复任何 hook，先确认目标文件会进包。
- 分发验收口径 = **模拟接收端从 tgz 安装**：`pnpm pack` 后核对 tar 清单 vs `scripts` 字段引用的每个文件。
  本地目录链接安装不走 `files` 白名单，会掩盖这类缺口。
- 每次分发前升 `version`（接收端按版本识别替换安装），产物命名 `dsh-db-plugin-<version>.tgz`。

## readable-stream 运行时补丁（0.3.1，勿绕过）

- readable-stream（mssql → tedious 传递依赖）用 `require('process/')` / `require('string_decoder/')`
  老式写法，DSH 宿主 CJS 钩子（dsh-hmr/dsh-app-boot）不放行，SQL Server 首次建连即崩
  （`createRequire.resolve.paths` 崩溃链）。
- `src/host/patch-readable-stream.js` 在 mssql 驱动 `ensure()` 里、首次 `require('mssql')` 前把两处
  改写为 `node:` 前缀。约束：幂等、每进程一次、写临时文件再 rename（断开 pnpm store 硬链接）、
  失败只记日志不抛错。
- pnpm 严格布局下 readable-stream **只能**沿 mssql → tedious 依赖链 resolve（插件根目录直接
  resolve 失败）。改动 mssql 加载链或依赖版本时保持该调用与其定位链有效。

## 构建 / 测试 / 沙箱

- 构建：`node scripts/build-client.mjs`——自带文法字节比对（`tsql.grammar` → `tsql-parser.js`，
  漂移即 fail，需用 `@lezer/generator` 重新生成入库）+ 双 bundle 冒烟自检（主 factory / engine chunk
  suggest·validate·format / require.async 接线）。改客户端必须重建 bundle。
- pnpm 一律用项目本地 store：`pnpm install --store-dir ./.pnpm-store-local`。
- 沙箱会话里 esbuild / 子进程管道输出常报 EPERM——这是执行沙箱边界，不是产品缺陷；对同一条命令
  提权重跑一次即可。分发包的 prepack 构建同理。
- 分发前至少跑：`node scripts/test-treescope.mjs`、`test-gobatch.mjs`、`test-messages.mjs`、
  `test-results-visibility.mjs` 等与改动相关的 `scripts/test-*.mjs`。

## 安装形态备忘

- 接收端：**插件页 > 添加插件** 或 `install_bundle`，target 填 tgz 绝对路径（也可解压后填目录）；
  安装时依赖从 npm registry 拉取（oracledb 含预编译二进制）。
- profile 的 dependencies 记录的是 tgz 路径依赖：**已安装的 tgz 别删**，后续重装/加插件还要用。
- 展示元数据在 `locale/en.json` + `locale/zh.json`（meta.title/description）与 `icon.svg`；
  改插件能力（引擎清单、工具、凭据/落盘口径）时同步更新这两份描述。
