# 参与贡献

感谢关注 dsh-db-plugin。本项目采用 **fork + Pull Request** 模式：任何人都可以 fork 后提交 PR，
所有改动由维护者审核后合并，`main` 分支不接受直接推送。

## 反馈问题

- 通过 GitHub Issues 提交，请说明：DSH 版本、数据库引擎与版本、复现步骤、期望行为、实际行为。
- **请勿粘贴真实连接串、密码、内网地址或客户数据**——示例请使用脱敏值（`Server=localhost`、`User Id=demo` 等）。
- 崩溃/报错请附完整错误信息与相关日志片段。

## 提交 Pull Request

1. Fork 本仓库，从 `main` 拉出功能分支（如 `feat/mysql-explain`、`fix/paste-crash`）。
2. 按项目纪律开发与自测：
   - 依赖安装一律用项目本地 store：`pnpm install --store-dir ./.pnpm-store-local`。
   - **修改 `src/client/**` 后必须重建产物并提交 `lib/client.js` / `lib/client.engine.js`**：
     `node scripts/build-client.mjs`（自带文法字节比对与双 bundle 冒烟，必须全绿）。
   - 改语法/补全相关请跑 `node scripts/test-treescope.mjs`；与改动相关的 `scripts/test-*.mjs` 一并通过。
   - 仓库根目录的 `AGENTS.md` 是项目级 Agent 规则（构建/测试/分发纪律），使用 AI 辅助编码时请让 agent 读取并遵循。
3. PR 保持单一目的，描述中说明：动机、行为变化、测试方式与结果。
4. 不要提交：`node_modules/`、`tmp/`、`*.tgz`、真实数据库语料/导出文件。

## 审核与合并

- 所有 PR 由维护者审核，合并权在维护者；维护者可能要求补充测试、拆分范围或说明兼容性影响。
- 不保证接受所有 PR；与项目定位（DSH 平台插件）不符或引入不可接受依赖的改动可能被拒绝。
- 提交即表示同意以本项目许可（MIT）发布你的贡献。

## 开发环境说明

本仓库是 DSH（DeepSeek Harness）平台插件，浏览器侧依赖平台提供的 `react`、`@deepseek-ai/*`
外部模块，宿主侧依赖平台插件运行时；脱离 DSH 宿主只能构建、跑脚本级测试，无法完整运行面板。
