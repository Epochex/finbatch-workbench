# 开发、验证与部署

评审启动步骤与完整操作流程见 [README](../README.md)。本页集中说明修改源码、运行检查和发布的方法。

## 开发环境

运行项目使用 Python 3.11+；修改前端还需要 Node.js 24。先在项目根目录运行一次 `python start.py`，待服务启动后按 `Ctrl+C`，后端虚拟环境和数据已准备好。

后端检查命令如下，从项目根目录执行：

```powershell
backend/.venv/Scripts/python -m pip install -r backend/requirements-dev.txt  # 安装测试与检查工具
cd backend                                                                 # 使用后端测试配置
.venv/Scripts/python -m pytest -q                                           # 执行领域、接口、执行器与存储测试
.venv/Scripts/python -m ruff check app tests ../scripts ../start.py           # 检查 Python 源码
.venv/Scripts/python -m mypy --strict app/domain                              # 检查领域层类型
cd ..                                                                      # 返回项目根目录
```

macOS / Linux 将以上 `Scripts/python` 换为 `bin/python`。前端命令从项目根目录执行：

```sh
cd frontend             # 进入前端工程
npm ci                  # 按锁定版本安装依赖
npm test                # 执行前端单元测试
npm run typecheck       # 检查 TypeScript
npm run build           # 构建本地服务使用的前端
npm run dev             # 启动开发界面，保留此终端
```

开发时在另一个终端从项目根目录运行 `python start.py`。界面地址为 **http://127.0.0.1:5173**，默认把 API 请求代理到 8000；`API_TARGET` 可指定其他后端地址。本地完整服务地址为 **http://127.0.0.1:8000**，API 文档位于其 `/docs`。

## 配置与数据

| 配置 | 作用 |
| --- | --- |
| `HOST` / `PORT` | 服务监听地址与端口，默认 `127.0.0.1:8000`。 |
| `DB_PATH` | SQLite 文件，默认 `backend/data/finbatch.db`。 |
| `TIME_SCALE` | 正有限数，缩放测试中的模拟耗时；界面和接口仍按逻辑毫秒表达。 |
| `API_TARGET` | Vite 开发代理的后端地址。 |
| `VITE_BASE_PATH` | 静态站点资源前缀，Pages 构建默认 `/finbatch-workbench/`。 |
| `SMOKE_BASE_URL` | 浏览器回归的已发布站点地址；未设置时脚本自行启动静态服务。 |

服务端按单进程启动。浏览器演示通过 Pyodide 在 Worker 中运行同源 Python 核心，SQLite 内容保存到 IndexedDB；浏览器档案按站点与浏览器配置隔离。运行边界和扩展方式见 [架构设计](../DESIGN.md)。

## 浏览器与交付包验证

在 `frontend` 目录执行：

```sh
npm run build:pages                             # 构建公网版本并复制 Python/Wasm 运行资源
npx playwright install chromium --only-shell    # 安装回归所用浏览器
npm run test:browser                            # 执行真实页面操作与恢复检查
```

浏览器回归覆盖默认评估、真实执行、13 笔命中与 83,883,100 分金额、5K 数据、故障传播、跨标签页、浏览器重启后的历史恢复，以及移动布局。故障场景还会检查保存失败时的状态反馈。

回到项目根目录执行交付包检查：

```sh
python scripts/package.py                                                 # 按明确清单打包并逐文件核对
python scripts/verify_clean.py --archive delivery/FinBatch-Workbench.zip    # 在新环境中安装依赖并运行完整批次
```

检查产物写入 `output/verification/`，交付 ZIP 写入 `delivery/`；它们作为构建产物保存。测试内容包括默认排期 5,820 / 3,900 ms、执行成功、扫描 3,000 笔和命中分页。

## 部署

本地服务可直接运行 README 中的启动命令。使用 Docker 时，从项目根目录执行：

```sh
docker build -t finbatch-workbench .                                                       # 构建包含前端的镜像
docker run --rm -p 8000:8000 -v finbatch-data:/app/backend/data finbatch-workbench            # 启动并保留数据库
```

公网演示使用 **GitHub Pages**，地址为 **[https://epochex.github.io/finbatch-workbench/](https://epochex.github.io/finbatch-workbench/)**。Pages 提供前端、字体、Python 源码包和 Pyodide 资源；评估、执行和规则扫描在访问者的浏览器内完成。

仓库 Pages 的构建来源设为 **GitHub Actions**。向 `main` 推送后，[CI & Pages](https://github.com/Epochex/finbatch-workbench/actions/workflows/ci.yml) 依次完成：

1. 在 Windows、Linux 上运行后端测试、Ruff 和领域层严格类型检查。
2. 运行前端测试、类型检查、本地服务构建与 Pages 构建。
3. 运行浏览器回归，并从 ZIP 创建新环境验证完整批次。
4. 检查通过后部署 Pages，再对公网地址运行同一套浏览器回归。

每次检查日志、源码 ZIP 与浏览器结果保存在对应 Actions 运行中，功能变更见 [CHANGELOG](../CHANGELOG.md)。
