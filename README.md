# FINBATCH / 金融日终风控调度工作台

基于 Python DAG 调度、异步执行和 SQLite 的金融日终风控项目。

![工作台](docs/screenshots/workbench.png)

| 节点下钻 | 数字溯源 |
| --- | --- |
| ![节点下钻](docs/screenshots/drilldown.png) | ![数字溯源](docs/screenshots/trace.png) |
| 时间轴回放 | 故障注入 |
| ![时间轴回放](docs/screenshots/replay.png) | ![故障注入](docs/screenshots/fault-dialog.png) |

公开仓库：[Epochex/finbatch-workbench](https://github.com/Epochex/finbatch-workbench) · 在线演示：[GitHub Pages](https://epochex.github.io/finbatch-workbench/) · [CI/CD](https://github.com/Epochex/finbatch-workbench/actions/workflows/ci.yml)

## 本地启动

安装 **Python 3.11+**，在项目根目录执行：

```powershell
python start.py
```

打开 **http://127.0.0.1:8000**。首次启动会创建虚拟环境、安装依赖、初始化 SQLite 并生成 3,000 笔演示流水。前端构建产物与字体随项目提供。

## 三分钟演示

1. 默认配置：查看串行 **5,820 ms**、双 worker **3,900 ms**，关键路径 **T1 → T3 → T5 → T6**。底部「风控扫描结果」已给出 Dry-Run 预演：对当前流水运行 T4 同一套规则，预计命中 13 笔，附交易类型与账户集中度分析。
2. 点击「启动执行」：观察节点、实际时间轴与 T4 分批进度；完成后查看 13 笔命中交易、四条规则和分页明细。
3. 拖动「最大并发」滑条（1–6）或直接输入 **1**；输入框可自定义到 32，超过 6 时滑条收起、只保留数值，点「回到滑条」恢复，重新评估：工期变为 **5,820 ms**，时间轴显示资源等待。
4. 数据量点选 **5K** 或输入 5000（输入框可自定义到 50,000，超过 5K 时滑条收起），重新评估：T4 由 720 ms 变为 1,200 ms，关键路径切换为 **T1 → T3 → T4 → T6**，工期 **4,100 ms**。
5. 点击「故障注入 · 配置」：面板遮挡工作台，选择节点 **T2**、类型（程序异常 / 执行超时 / 数据校验失败 / 内存溢出）与触发进度（如 40%），底部即时预判失败时刻与熔断范围；确认后评估并执行：T4、T6 跳过，T3、T5 正常完成。选「执行超时」时故障节点会一直占用槽位直到超时上限（预估 ×3 + 1.5 s）。
6. 点击拓扑中的 T1，进入「依赖链路」，在「编辑上游依赖」中点选 T6 后评估：完整循环路径与对应边标红。再次点选 T6 即恢复。
7. 打开「运行档案」回看配置与结果快照，再点击「返回当前配置」继续操作。
8. 点击任一节点逐层下钻：概览 → 耗时拆解（等上游 / 等槽位 / 执行 / 浮动）→ 依赖链路 → 上游节点 → … → T4 风控产出 → 某条规则的交易明细。面包屑可回到任意一层。
9. 拖动排期时间轴上的竖线（或点击刻度尺、聚焦后用 ← → 键，Shift 加速）：拓扑节点与每行右侧同步显示该时刻的状态——等待 / 执行 xx% / 成功 / 失败 / 跳过，超时故障显示「卡住」。未执行时回放预演排期，执行后回放实际时间。
10. 点击任一带虚线下划线的数字（如工期 3,900、节省 33%、命中 13 笔）：右栏展开公式与构成项，悬停构成项时指示线连到它在界面上的出处，带 → 的构成项可继续追溯，例如 工期 → T6 结束 → T6 开工 → T5 结束 → … → 左侧耗时参数。

配置变更后，先评估再执行；参数区「…」菜单中的「保存为默认配置」将当前合法任务定义写入数据库。首次载入会自动评估默认任务。

快捷键：`Ctrl+Enter` 执行右下角主操作，`H` 打开运行档案，`Backspace` 返回下钻 / 溯源的上一层，`Esc` 关闭详情。

## 运行方式

| 方式 | 执行与存储 |
| --- | --- |
| 本地 Python | FastAPI 提供接口，异步执行器推进状态，SQLite 保存流水、事件与历史，SSE 推送实时更新。 |
| 浏览器 Python | 站点自带 Pyodide，在共享 Worker 中运行同一套 Python 调度、规则、执行器与 SQLite，IndexedDB 保存浏览器档案。 |

两种方式共用 React 界面与领域逻辑。公开演示随测试通过后的构建发布，部署流程见 [docs/deployment.md](docs/deployment.md)。

## 架构规划与代码分层

系统分为交互界面、传输适配、Python 业务核心与持久化四部分。规划时先固定接口和黄金数值，再把纯算法、执行状态与存储拆开：预演负责解释计划，执行器负责推进事实，仓储负责原子发布结果。两种运行方式复用同一份业务源码，各自维护独立数据。

### 系统运行架构

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 320}}}%%
flowchart TB
  UI["React 工作台<br/>配置 · 预演 · 执行 · 复核 · 历史"]
  A["传输适配<br/>api.ts / stream.ts"]
  UI -->|"请求与状态订阅"| A

  subgraph LOCAL["本地服务：Python 进程"]
    direction TB
    HTTP["FastAPI 入口<br/>app/main.py"]
    LC["Python 核心<br/>DAG · CPM · 排程 · 规则<br/>asyncio 执行器"]
    LR["SQLite 仓储<br/>配置快照 · 事件 · 命中"]
    LD[("SQLite 文件")]
    HTTP -->|"评估 / 查询 / 启动运行"| LC
    LC -->|"读取与原子提交"| LR
    LR --> LD
    LR -->|"已提交事件"| HTTP
  end

  subgraph WEB["公网演示：浏览器 Worker"]
    direction TB
    W["SharedWorker + Pyodide<br/>app/browser.py"]
    BC["同源 Python 核心<br/>DAG · CPM · 排程 · 规则<br/>asyncio 执行器"]
    BR["同源 SQLite 仓储<br/>Worker 内的 SQLite 数据库"]
    IDB[("IndexedDB<br/>保存与恢复 SQLite 快照")]
    W -->|"评估 / 查询 / 启动运行"| BC
    BC -->|"读取与原子提交"| BR
    BR -->|"已提交状态回调"| W
    W <-->|"序列化 / 恢复"| IDB
  end

  A -->|"HTTP / JSON"| HTTP
  HTTP -->|"SSE · 按序号补读"| A
  A -->|"MessagePort 请求"| W
  W -->|"MessagePort 状态快照"| A
  PAGES["GitHub Pages<br/>React 静态界面<br/>Python 源码包 + Pyodide"]
  PAGES -.->|"加载站点与运行时"| UI
  PAGES -.->|"加载 WASM 与 Python"| W
  classDef accent fill:#d7ff00,stroke:#0f0f11,color:#0f0f11
  class UI,LC,BC accent
```

本地服务以 SQLite 文件持久化，SSE 读取已提交事件；浏览器模式在 Worker 中执行 Python，使用 IndexedDB 保存 SQLite 快照。支持 SharedWorker 时多个标签页复用运行时，独占 Worker 为替代路径，Web Locks 协调写入独占。GitHub Pages 承载静态资源，评估和执行发生在访问者浏览器内。

### 源码职责与依赖方向

下图实线表示调用或依赖，虚线表示协议实现。

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 320}}}%%
flowchart TB
  subgraph FRONT["frontend/src · 交互与状态"]
    VIEW["App.tsx + hud.tsx + styles.css<br/>页面、控件与视觉系统"]
    VIZ["charts.tsx + trace.tsx<br/>拓扑、回放与数字溯源<br/>FaultDialog.tsx · 故障交互"]
    STATE["useWorkbench.ts<br/>配置、评估、运行与历史绑定"]
    IO["api.ts / stream.ts / runtime/<br/>HTTP、SSE 与浏览器消息适配"]
    VIEW --> VIZ
    VIEW --> STATE
    STATE --> IO
  end

  ENTRY["backend/app 入口<br/>main.py + api/schemas.py · HTTP<br/>browser.py · 浏览器协议"]
  ENGINE["engine/executor.py + engine/faults.py<br/>并发槽位、状态推进、故障传播"]
  DOMAIN["domain/ · 纯业务语义<br/>dag.py + planner.py · 图与排程<br/>risk_rules.py · 风控规则<br/>faults.py + models.py · 故障与状态"]
  PORT["engine/ports.py · RunRepository<br/>执行器依赖的仓储协议"]
  REPO["data/repository.py + data/seed.py<br/>SQLite 事务、事件、历史与数据生成"]
  DB[("SQLite")]

  IO --> ENTRY
  ENTRY --> DOMAIN
  ENTRY --> ENGINE
  ENTRY --> REPO
  ENGINE --> DOMAIN
  ENGINE --> PORT
  REPO -.->|"实现"| PORT
  REPO -->|"汇总规则结果"| DOMAIN
  REPO --> DB
  classDef accent fill:#d7ff00,stroke:#0f0f11,color:#0f0f11
  class DOMAIN accent
```

领域层只依赖 Python 标准库；执行器通过 `RunRepository` 访问数据，HTTP 和浏览器入口组装相同的排程、执行器与仓储。`useWorkbench.ts` 绑定当前批次，图表与溯源组件消费相应状态；传输差异集中在适配层。

完整流程是：配置校验 → 环检测与排程评估 → 预演规则结果 → 启动异步执行 → 原子提交任务状态、事件与 T4 命中 → 推送界面 → 查询交易与历史快照。失败沿依赖图传播，独立分支继续执行。

架构取舍见 [DESIGN.md](DESIGN.md)，视觉与交互设计见 [UI/UX 设计](docs/uiux-design.md)，接口字段见 [接口契约](docs/contract.md)。

## 开发与验证

后端（先运行一次 `python start.py` 创建环境）：

```powershell
cd backend
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest -q
.venv\Scripts\python -m ruff check app tests
.venv\Scripts\python -m mypy --strict app/domain
```

macOS / Linux 将 `.venv\Scripts\python` 换为 `.venv/bin/python`。前端使用 **Node.js 24**：

```powershell
cd frontend
npm ci
npm test
npm run typecheck
npm run build
npm run dev
```

开发界面为 http://127.0.0.1:5173，API 默认代理到 8000；`API_TARGET` 可指定其他后端地址。后端直接提供 `frontend/dist` 构建产物。

公网构建与浏览器回归：`npm run build:pages`、`npx playwright install chromium --only-shell`、`npm run test:browser`。完整流程见 [部署说明](docs/deployment.md)。

本地数据库位于 `backend/data/finbatch.db`，后端使用单进程；`DB_PATH`、`HOST`、`PORT` 可配置路径与监听地址，`TIME_SCALE` 可缩放测试执行时间，输出仍采用逻辑毫秒。

版本记录见 [CHANGELOG.md](CHANGELOG.md)；算法、接口和验证材料见 [docs/algorithm.md](docs/algorithm.md)、[docs/contract.md](docs/contract.md)、[docs/verification.md](docs/verification.md)。设计复盘见 [DESIGN.md](DESIGN.md) 与 [UI/UX 设计](docs/uiux-design.md)，实际发现与修正见 [docs/ai-log.md](docs/ai-log.md)。
