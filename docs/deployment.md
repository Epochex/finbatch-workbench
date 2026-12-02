# 公开演示与部署

源代码与部署共用公开仓库 [Epochex/finbatch-workbench](https://github.com/Epochex/finbatch-workbench)。在线地址：[https://epochex.github.io/finbatch-workbench/](https://epochex.github.io/finbatch-workbench/)。

## 两种运行方式

本地运行使用 `python start.py` 启动 FastAPI，SQLite 文件保存在 `backend/data/finbatch.db`，实时状态通过 SSE 传送。API 文档位于 http://127.0.0.1:8000/docs。

公开演示通过 GitHub Pages 免费提供静态文件及 Pyodide 314.0.8。共享 Worker 内运行与后端相同的 Python 领域算法、规则、异步执行器与 SQLite 仓储，界面通过消息协议提交操作和接收状态。多个标签页复用同一运行时，Web Locks 负责跨版本写入独占；没有 SharedWorker 的浏览器使用独占 Worker。

SQLite 的已提交内容序列化到 IndexedDB 数据库 `finbatch-python-v1`，包括流水、默认配置、事件及运行档案。终态通知在保存尝试结束后发送；保存失败仍返回运行 ID 和完整执行状态，同时在工作台显示错误。

首次打开需要下载 Python 运行时；后续加载使用浏览器缓存。浏览器数据按站点与浏览器配置隔离，清理站点数据会重置本地演示档案。

## 构建与回归

在 `frontend` 执行：

```text
npm ci
npm run build:pages
npx playwright install chromium --only-shell
npm run test:browser
```

构建先打包 `backend/app/{domain,data,engine}` 和浏览器协议层，再输出 `frontend/dist-pages`。Python/Wasm 运行时来自锁定的 npm 依赖并复制到站点 `runtime/pyodide/`，运行期间的请求均来自本站。默认资源前缀为 `/finbatch-workbench/`，`VITE_BASE_PATH` 可指定部署路径。

回归启动静态 HTTP 服务并实际操作完整页面，检查预演、真实执行、浏览器重启恢复、跨标签页、5K 数据、故障传播及手机布局。设置 `SMOKE_BASE_URL` 后，同一脚本验证已发布的公网地址。

## 发布流程

在仓库设置中将 Pages 的构建来源设为 **GitHub Actions**，由主仓库工作流执行：

1. 在 Windows 与 Linux 运行后端测试、Ruff 和领域层严格类型检查。
2. 运行前端测试、TypeScript 检查、两种构建及浏览器回归；从源码 ZIP 创建干净 Python 环境并执行完整批次。
3. 所有验证通过后，以 `/finbatch-workbench/` 为资源基路径构建站点。
4. 上传 Pages 构建产物并部署到 `github-pages` 环境。
5. 对公网地址再次运行同一套浏览器回归，覆盖初始化、评估、执行、故障、历史与浏览器重启恢复。

发布记录以 GitHub Actions 的具体运行和 Pages 部署结果为准；版本功能记录集中在 [CHANGELOG.md](../CHANGELOG.md)。
