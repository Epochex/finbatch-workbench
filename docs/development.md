# 开发、验证与部署

评审启动步骤与完整操作流程见 [README](../README.md)。本页集中说明修改源码、运行检查和发布的方法。

## 开发环境

运行项目使用 Python 3.11+；修改前端还需要 Node.js 24。先在项目根目录运行一次 `python start.py`，待服务启动后按 `Ctrl+C`，后端虚拟环境和数据已准备好。

完整后端测试还需要支持 C++17 的 g++ 或 clang++（可通过 `CXX` 指定），用于构建临时原生库并与 Python 逐项对照。后端检查命令如下，从项目根目录执行：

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
| `DB_PATH` | 空间 01 的 SQLite 文件，默认 `backend/data/finbatch.db`；空间 02/03 分别使用同目录的 `finbatch.workspace-2.db`、`finbatch.workspace-3.db`。 |
| `TIME_SCALE` | 正有限数，缩放测试中的模拟耗时；界面和接口仍按逻辑毫秒表达。 |
| `FINBATCH_SCANNER` | `auto`（默认，有本机原生库时使用 C++）、`python` 或 `native`（要求原生库已构建）。构建与基准命令见 README。 |
| `FINBATCH_NATIVE_LIBRARY` / `CXX` | 指定原生库文件或构建所用的 g++ / clang++ 编译器。 |
| `API_TARGET` | Vite 开发代理的后端地址。 |
| `VITE_BASE_PATH` | 静态站点资源前缀，Pages 构建默认 `/finbatch-workbench/`。 |
| `SMOKE_BASE_URL` | 浏览器回归的已发布站点地址；未设置时脚本自行启动静态服务。 |

服务端按单进程启动，三个空间分别持有执行器、仓储和运行锁。浏览器演示通过 Pyodide 在 Worker 中运行同源 Python 核心，SQLite 内容保存到 IndexedDB；浏览器档案按站点、浏览器配置和空间隔离；空间 01 保留旧档案。运行边界和扩展方式见 [架构设计](../DESIGN.md)。

## 浏览器与交付包验证

在 `frontend` 目录执行：

```sh
npm run build:pages                             # 构建公网版本并复制 Python/Wasm 运行资源
npx playwright install chromium --only-shell    # 安装回归所用浏览器
npm run test:browser                            # 执行真实页面操作与恢复检查
```

浏览器回归覆盖默认评估、真实执行、13 笔命中与 83,883,100 分金额、完整及筛选 CSV 下载、重启后历史导出一致、5K 数据、故障传播、历史恢复与移动布局。会话回归检查同网址自动分配、复制标签页隔离、三批次重叠、刷新后各自恢复、容量回收和专用 Worker 降级；`node scripts/smoke_sessions.mjs` 启动临时后端，在真实浏览器中检查三客户端、重复刷新、旧代次释放与关闭重开。故障场景还会检查保存失败时的状态反馈。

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

仓库 Pages 的构建来源设为 **GitHub Actions**。[CI & Pages](https://github.com/Epochex/finbatch-workbench/actions/workflows/ci.yml) 接收 `main` 推送、PR 和手动触发；同一分支的新运行取消旧运行。发布依赖以下验收：

1. 在 Windows、Linux 分别构建 C++ 库，强制 Python / C++ 两条扫描路径运行后端测试，并执行 Ruff 和领域层严格类型检查；归档各平台原生库与 Ubuntu 扫描基准。
2. 运行前端测试、类型检查、本地服务构建与 Pages 构建。
3. 运行浏览器回归，并从 ZIP 创建新环境验证完整批次。
4. `main` 检查通过后部署同一次构建上传的 Pages 产物，再对公网地址运行同一套浏览器回归；该步骤失败会将整次工作流标记为失败。PR 完成前置检查。

每次检查日志、源码 ZIP 与浏览器结果保存在对应 Actions 运行中，功能变更见 [CHANGELOG](../CHANGELOG.md)。

## 测试维护与扩容验收

多维测试的输入、判定条件和源码入口集中在 [README 测试矩阵](../README.md#cicd-与多维度测试)。日常变更沿用同一套检查，依赖和运行时升级也按完整发布流程验收。

排查从四个标识开始：提交、Actions 运行、业务批次 ID、事件序号。先对照状态快照与已提交命中，再检查前端收到的事件、资源响应和浏览器错误。固定数据问题保存数据量与种子；随机图问题保存最小失败图与 Hypothesis 给出的复现信息。将复现输入和预期结果加入相应测试集，再执行受影响层及完整 CI。

当前自动化由推送、PR 与手动触发。扩容验收分开组织，避免用单批次槽位数代替服务容量：

| 验收场景 | 控制变量与采集项 | 判定依据 |
| --- | --- | --- |
| 请求与订阅压力 | 分别增加查询、评估、启动请求和 SSE 连接；记录成功 / 拒绝 / 超时比例、吞吐、P95 延迟、事件循环延迟及事务等待 | 结合每空间单活批次语义检查 409、并发占用和事件顺序；扩容后按约定负载设置延迟与错误率预算。 |
| 数据增长 | 增加流水与命中量，固定规则、种子和运行环境，记录扫描耗时、峰值内存、查询延迟及数据库体积 | 预演与执行结果一致，金额按分核对，历史保持稳定；用同环境基线判断回归。 |
| 长时运行与恢复 | 连续执行批次，穿插订阅连接、关闭与重连；记录内存、连接、事件量、WAL 体积和恢复耗时 | 检查资源是否持续累积、终态订阅是否释放、重启后的状态与已提交结果是否一致。 |

容量和长时验收结果应随环境、负载、持续时长及原始数据归档，再据此设定发布预算。发布后的公网回归负责确认实际入口；回退使用先前验证通过的工作流与提交，随后重跑公网检查。
