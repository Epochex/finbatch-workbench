# FINBATCH / 金融日终风控调度工作台

把日终任务的依赖排程、执行监控和交易风控复核放在同一张工作台上。

**[打开公网演示 → https://epochex.github.io/finbatch-workbench/](https://epochex.github.io/finbatch-workbench/)**

直接打开即可评估、执行、注入故障和查看交易结果。

![工作台](docs/screenshots/workbench.png)

| 节点下钻 | 数字溯源 |
| --- | --- |
| ![节点下钻](docs/screenshots/drilldown.png) | ![数字溯源](docs/screenshots/trace.png) |
| 时间轴回放 | 故障注入 |
| ![时间轴回放](docs/screenshots/replay.png) | ![故障注入](docs/screenshots/fault-dialog.png) |

## 本地启动

先安装 **Git** 和 **Python 3.11 或以上版本**，确认终端中的 `python` 可用。完整启动命令如下，PowerShell、macOS 和 Linux 终端均可执行：

```sh
git clone https://github.com/Epochex/finbatch-workbench.git finbatch-workbench  # 下载项目
cd finbatch-workbench                                                           # 进入项目根目录
python --version                                                                # 确认版本为 3.11 或以上
python start.py                                                                 # 自动安装运行依赖、初始化数据库并启动服务
```

终端出现 `Uvicorn running on http://127.0.0.1:8000` 后，保留该终端，打开 **http://127.0.0.1:8000**。页面会自动载入 3,000 笔演示流水并完成默认评估，点击右侧 **「启动执行」**，等待完成后即可查看命中交易和规则明细。

首次启动需要联网下载 Python 依赖。脚本会创建虚拟环境和 SQLite 数据库；仓库已提供前端构建产物与字体，本地评审启动只需 Git 和 Python。再次启动执行 `python start.py` 即可，按 `Ctrl+C` 停止服务。

## 全流程测试

1. 默认配置：查看串行 **5,820 ms**、双 worker **3,900 ms**，关键路径 **T1 → T3 → T5 → T6**。底部「风控扫描结果」已给出 Dry-Run 预演：对当前流水运行 T4 同一套规则，预计命中 13 笔，附交易类型与账户集中度分析。
2. 点击「启动执行」：观察节点、实际时间轴与 T4 分批进度；完成后查看 13 笔命中交易、四条规则和分页明细。
3. 把「最大并发」改为 **1** 并评估：工期变为 **5,820 ms**，时间轴显示资源等待。输入框支持 1–32，常用滑条范围为 1–6。检查后恢复 **2** 并评估。
4. 数据量点选 **5K** 或输入 5000，保持并发 **2**，重新评估：T4 由 720 ms 变为 1,200 ms，关键路径切换为 **T1 → T3 → T4 → T6**，工期 **4,100 ms**。输入框支持到 50,000；检查后恢复 **3K** 并评估。
5. 点击「故障注入 · 配置」，选择 **T2 / 程序异常 / 40%**。确认后评估并执行：T4、T6 跳过，T3、T5 正常完成。面板同时支持执行超时、数据校验失败和内存溢出；超时会占用槽位至「预估 ×3 + 1.5 s」。检查后清除故障并重新评估。
6. 点击拓扑中的 T1，进入「依赖链路」，在「编辑上游依赖」中点选 T6 后评估：完整循环路径与对应边标红。再次点选 T6 移除新增依赖，再评估即可恢复正常排程。
7. 打开「运行档案」回看配置与结果快照，再点击「返回当前配置」继续操作。
8. 点击任一节点逐层下钻：概览 → 耗时拆解（等上游 / 等槽位 / 执行 / 浮动）→ 依赖链路 → 上游节点 → … → T4 风控产出 → 某条规则的交易明细。面包屑可回到任意一层。
9. 拖动排期时间轴上的竖线（或点击刻度尺、聚焦后用 ← → 键，Shift 加速）：拓扑节点与每行右侧同步显示该时刻的状态——等待 / 执行 xx% / 成功 / 失败 / 跳过，超时故障显示「卡住」。未执行时回放预演排期，执行后回放实际时间。
10. 点击任一带虚线下划线的数字（如工期 3,900、节省 33%、命中 13 笔）：右栏展开公式与构成项，悬停构成项时指示线连到它在界面上的出处，带 → 的构成项可继续追溯，例如 工期 → T6 结束 → T6 开工 → T5 结束 → … → 左侧耗时参数。

配置变更后，先评估再执行；参数区「…」菜单中的「保存为默认配置」将当前合法任务定义写入数据库。首次载入会自动评估默认任务。

快捷键：`Ctrl+Enter` 执行右下角主操作，`H` 打开运行档案，`Backspace` 返回下钻 / 溯源的上一层，`Esc` 关闭详情。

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

## 开发、验证与部署

开发环境、测试命令、配置项、Docker 和 Pages 发布步骤统一见 [开发、验证与部署](docs/development.md)。[GitHub Actions](https://github.com/Epochex/finbatch-workbench/actions/workflows/ci.yml) 在 Windows、Linux 检查后端，并完成前端构建、浏览器回归与交付包启动验证；通过后发布公网演示，再检查公网完整流程。

架构取舍见 [DESIGN.md](DESIGN.md)；算法、接口与视觉说明见 [调度与扫描算法](docs/algorithm.md)、[接口契约](docs/contract.md)、[UI/UX 设计](docs/uiux-design.md)。功能版本见 [CHANGELOG.md](CHANGELOG.md)。
