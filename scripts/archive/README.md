# 调研实证存档（2026-11-18 多数据库支持方案，内部设计文档）

- `spike-loader/`：DSH ModuleLoader 包内 chunk 懒加载通道的端到端实证（双产物构建 +
  复刻平台路由的本地伺服 + 逐行复刻平台加载器的页面 + 无头 Edge 验证 require.async 链路）。
  复跑：`node build.mjs && node server.mjs`，浏览器开 http://127.0.0.1:8641/ 。
- `size-probe/`：dt-sql-parser 打包体积实测（MySQL+PG 双方言 chunk 3.62MB / gzip 603KB，
  单方言 353/307KB）。复跑：`npm i && node build.mjs && node build2.mjs`。
  （entry-*.out.js 产物与 edge-profile 运行目录不入库。）
