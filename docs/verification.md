# 验证记录

## v1.5.0 · 2026-12-03

本地环境：Windows、Python 3.11.15、Node.js 24.14.1。浏览器模式使用站点自带的 Pyodide 314.0.8。

- 后端：43 项 pytest 通过；Ruff、领域层严格 mypy 通过。
- 前端：11 项 Vitest 通过；TypeScript、服务端构建与 Pages 构建通过。
- 浏览器：默认 3,900 ms 预演、真实执行、13 笔命中和 83,883,100 分金额核对；5K 数据预演 4,100 ms；T2 失败后 T4/T6 跳过、T5 成功。
- 持久化：关闭并重启整个浏览器后，SQLite 历史从 IndexedDB 恢复；多个标签页共享最新数据与运行时。
- 故障回归：注入 IndexedDB 写入失败后仍返回运行 ID、推送完成状态，页面显示保存错误；独立审查实际复现并复验。
- 加速执行：120 ms 真实规则计算可在加速排程下成功完成；注入异步扫描器时无需系统线程。
- 静态发布：以真实 /finbatch-workbench/ 子路径运行，Python/Wasm、字体和应用资源均由本站提供，测试期间没有第三方请求或浏览器异常；390 px 视口无页面横向溢出。
- 交付：ZIP 逐文件与工作区字节比较并校验 CRC；verify_clean.py 从 ZIP 解包、新建虚拟环境和独立数据库，验证完整批次。

复现：

```text
cd backend
.venv/Scripts/python -m pytest -q
.venv/Scripts/python -m ruff check app tests ../scripts ../start.py
.venv/Scripts/python -m mypy --strict app/domain
cd ../frontend
npm ci
npm test
npm run build
npm run build:pages
npx playwright install chromium --only-shell
npm run test:browser
```

在 macOS/Linux 使用 .venv/bin/python。从根目录运行 python scripts/package.py 与 python scripts/verify_clean.py --archive delivery/FinBatch-Workbench.zip 可复验交付包。

## 云端流程

[CI & Pages](https://github.com/Epochex/finbatch-workbench/actions/workflows/ci.yml) 在 Windows、Ubuntu 执行后端验证，完成两种前端构建、真实浏览器回归及干净 ZIP 启动后部署；随后对公网 URL 重跑浏览器回归。执行日志、ZIP 与浏览器证据保存在对应工作流运行中。

## 首版记录

v1.0.0 的干净启动数据保留在 [clean-start.json](clean-start.json) 与 [zip-start.json](zip-start.json)，供对应 Git 标签复现。
