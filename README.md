# FINBATCH / 金融日终风控调度工作台

把日终任务的依赖排程、执行监控和交易风控复核放在同一张工作台上。

**[打开公网演示 → https://epochex.github.io/finbatch-workbench/](https://epochex.github.io/finbatch-workbench/)**

直接打开即可评估、执行、注入故障和查看交易结果。

面试同时操作：[空间 01](https://epochex.github.io/finbatch-workbench/?workspace=1) · [空间 02](https://epochex.github.io/finbatch-workbench/?workspace=2) · [空间 03](https://epochex.github.io/finbatch-workbench/?workspace=3)。每人打开一个空间，数据、配置与运行档案独立，三路可以同时执行。顶部可打开其他空间或复制当前链接；原入口默认进入空间 01。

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

本地也提供相同三个空间：在页面地址后加 `?workspace=1`、`?workspace=2` 或 `?workspace=3`，每空间同时执行一个批次。空间用于组织独立演示，不绑定访客身份；公网数据保存在各自浏览器，本地数据按空间分别保存。

## 全流程测试

1. 默认配置：查看串行 **5,820 ms**、双 worker **3,900 ms**，关键路径 **T1 → T3 → T5 → T6**。底部「风控扫描结果」已给出 Dry-Run 预演：对当前流水运行 T4 同一套规则，预计命中 13 笔，附交易类型与账户集中度分析。
2. 点击「启动执行」：观察节点、实际时间轴与 T4 分批进度；完成后查看 13 笔命中交易、四条规则和分页明细。点击「导出 CSV」保存当前规则与风险等级筛选下的全部命中记录，包含分页外数据，金额列使用整数分；运行档案中的历史结果也可导出。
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
    HTTP["FastAPI 入口与空间路由<br/>main.py + workspaces.py"]
    LC["Python 业务核心<br/>DAG · 排程 · asyncio 执行器<br/>Python / C++ 规则扫描"]
    LR["SQLite 仓储<br/>配置快照 · 事件 · 命中"]
    LD[("每空间 SQLite 文件")]
    HTTP -->|"评估 / 查询 / 启动运行"| LC
    LC -->|"读取与原子提交"| LR
    LR --> LD
    LR -->|"已提交事件"| HTTP
  end

  subgraph WEB["公网演示：浏览器 Worker"]
    direction TB
    W["每空间 SharedWorker + Pyodide<br/>app/browser.py"]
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

本地服务以 SQLite 文件持久化，SSE 读取已提交事件；浏览器模式在 Worker 中执行 Python，使用 IndexedDB 保存 SQLite 快照。三个空间分别持有执行器和数据库。支持 SharedWorker 时，同空间多个标签页复用运行时；不同空间的 Worker、IndexedDB 与 Web Lock 各自命名，独占 Worker 为替代路径。GitHub Pages 承载静态资源，评估和执行发生在访问者浏览器内。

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

  ENTRY["backend/app 入口<br/>main.py + workspaces.py · 空间与 HTTP<br/>api/schemas.py · 参数校验<br/>browser.py · 浏览器协议"]
  ENGINE["engine/executor.py + engine/faults.py<br/>并发槽位、状态推进、故障传播"]
  SCAN["engine/scanner.py<br/>扫描适配与结果组装"]
  CPP["backend/native/scanner.cpp<br/>C++17 规则扫描内核"]
  DOMAIN["domain/ · 纯业务语义<br/>dag.py + planner.py · 图与排程<br/>risk_rules.py + exports.py · 风控与复核导出<br/>faults.py + models.py · 故障与状态"]
  PORT["engine/ports.py · RunRepository<br/>执行器依赖的仓储协议"]
  REPO["data/repository.py + data/seed.py<br/>SQLite 事务、事件、历史与数据生成"]
  DB[("SQLite")]

  IO --> ENTRY
  ENTRY --> DOMAIN
  ENTRY --> ENGINE
  ENTRY --> REPO
  ENGINE --> DOMAIN
  ENTRY --> SCAN
  ENGINE --> SCAN
  SCAN -->|"Python 参考路径"| DOMAIN
  SCAN -->|"进程内 C ABI"| CPP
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

开发环境、测试命令、配置项、Docker 和 Pages 发布步骤统一见 [开发、验证与部署](docs/development.md)。

### C++ 扫描加速

T4 的四条规则提供 C++17 实现，预演和执行共用扫描适配器；Python 继续负责 DAG、状态、事务及结果解释。一次批量 UTF-8 传参，C++ 完成解析、账户分组、排序、滑窗和去重，返回原交易索引与规则位图。`auto` 模式在原生库存在时使用 C++，否则使用 Python；浏览器使用同一套 Python 参考规则。原生库按目标平台构建，交付包包含源码，评审的一键启动保持原流程。

```sh
python scripts/build_native.py        # 使用 g++ / clang++ 构建本机原生库，需要 C++17 编译器
python scripts/benchmark_scanner.py   # 对照两种扫描入口，逐条核对并记录完整入口耗时
python start.py                       # 启动后预演和正式扫描自动使用已构建的原生库
```

一次 Windows x86-64、Python 3.11.15、GCC 13.2 `-O3` 实测：固定 seed=42，预热 2 次、交错运行 7 次取中位数，**3K：4.93 → 2.70 ms（1.83×），50K：141.91 → 66.87 ms（2.12×）**。计时包含输入打包、原生调用与结果组装，逐次比较完整命中记录；数据生成与编译单独进行。收益作用于实际规则扫描，排程仍使用统一的 T4 估算公式。机器可读结果写入构建产物，复验以同机样本为准。

## CI/CD 与多维度测试

[CI & Pages](https://github.com/Epochex/finbatch-workbench/actions/workflows/ci.yml) 由 `main` 推送、PR 和手动操作触发，同一分支的新运行取消旧运行。验收分三层：**源码正确性**（Windows / Linux × Python / C++ 后端矩阵、前端测试与类型检查）→ **交付可运行性**（两种构建、真实浏览器、ZIP 新环境启动）→ **公网可用性**（部署后重跑浏览器流程）。PR 执行检查，`main` 检查全部通过后发布同一次构建的 Pages 产物；公网回归失败也会使工作流失败。

| 测试维度 | 输入与验收重点 | 对应测试集 |
| --- | --- | --- |
| 三空间独立执行 | 三批次重叠执行、同空间冲突、数据与默认配置隔离、历史与命中归属、SSE 与导出作用域、非法参数、重启恢复和关闭排空；浏览器验证故障隔离、专用 Worker 降级及手机链接复制。 | [workspaces](backend/tests/test_workspaces.py)、[API 路由](frontend/src/api-workspace.test.ts)、[空间链接](frontend/src/workspace.test.ts)、[浏览器回归](scripts/smoke_browser.mjs) |
| 排程与图性质 | 3K / 5K 黄金排期；固定种子 150 组 DAG 检查依赖、工期界与并发占用；Hypothesis 最多生成 100 个小图，以穷举反链独立核对图宽度。 | [domain](backend/tests/test_domain.py)、[properties](backend/tests/test_properties.py) |
| 规则与金额边界 | 整数分阈值、拆分区间右端排除、十分钟闭区间、重叠窗口全参与、输入逆序结果一致；预演与执行报告及金额拆解核对。 | [rules](backend/tests/test_rules.py)、[api](backend/tests/test_api.py) |
| 复核导出 | 超过 100 条的完整筛选、整数分、CSV 引号与换行、公式前缀处理、空结果、T4 状态、两种入口一致性与历史稳定；浏览器验证跨页下载、规则筛选和重启后文件一致。 | [exports](backend/tests/test_exports.py)、[download](frontend/src/download.test.ts)、[浏览器回归](scripts/smoke_browser.mjs) |
| 原生实现一致性 | 3K / 5K / 50K 逐条对照，100 组随机账户数据，金额边界、重复 ID、内嵌空字符、时区与日历、并发调用和路径选择；CI 归档原生库及扫描入口基准。 | [native](backend/tests/test_native.py)、[benchmark](scripts/benchmark_scanner.py) |
| 执行与故障传播 | 六个节点分别注入失败；T4 参数化检查四类故障和 30% 触发进度；逐事件核对槽位占用与连续序号。 | [domain](backend/tests/test_domain.py)、[api](backend/tests/test_api.py)、[properties](backend/tests/test_properties.py) |
| 事务、历史与恢复 | 注入 T4 提交失败，核对失败状态、独立分支成功和命中为空；重建数据后历史保持一致；关闭、重启及遗留运行收束。 | [api](backend/tests/test_api.py)、[properties](backend/tests/test_properties.py) |
| 并发预演与快照 | 用事件屏障交错扫描和数据重建，核对数量口径、旧结果不覆盖新缓存、同版本共用扫描、失败重试、缓存命中不重读流水；重复取消仍保持运行互斥，关闭服务前等待后台工作结束。 | [preview](backend/tests/test_preview.py) |
| 消息与前端状态 | 单元层注入旧事件、连接错误、取消请求、乱序 Worker 回复、Worker 崩溃及保存错误，检查降级、清理与批次隔离。 | [stream](frontend/src/stream.test.ts)、[browser](frontend/src/runtime/browser.test.ts)、[lib](frontend/src/lib.test.ts) |
| 运行环境适配 | 浏览器协议调用真实排程、扫描和仓储；在线程不可用的条件下检查异步扫描，另用 120 ms 计算延时核对加速执行的真实工作预算。 | [browser](backend/tests/test_browser.py)、[executor](backend/tests/test_executor.py) |
| 真实浏览器与公网 | Chromium 完成执行、13 笔命中、浏览器重启恢复、跨标签页、5K 评估、T2 故障与 390 px 布局；检查资源响应、页面异常和外部请求。 | [浏览器回归](scripts/smoke_browser.mjs) |
| 跨平台与交付 | Windows / Linux 后端矩阵；ZIP 逐文件及 CRC 核对；解包后新建虚拟环境和数据库，检查首页、排期、完整批次及命中分页。 | [CI 工作流](.github/workflows/ci.yml)、[打包](scripts/package.py)、[干净启动](scripts/verify_clean.py) |

持续维护以可复现证据为基础：固定数据种子与黄金数值，保留属性测试的失败输入；故障先定位到批次、事件序号和提交，再固化为回归用例。每次运行归档源码 ZIP、干净启动结果和浏览器截图，发布异常可重跑先前验证通过的工作流。Python、Wasm 或依赖升级沿用整套验收，跨平台矩阵分别给出结果。

后续容量与长时运行验收将请求并发、订阅连接数、流水量和持续时长作为独立输入，记录吞吐、P95 延迟、事件循环延迟、事务等待、内存及 WAL 增长；结合重启恢复和金额一致性判断容量。详细执行与排查约定见 [测试维护](docs/development.md#测试维护与扩容验收)。

架构取舍见 [DESIGN.md](DESIGN.md)；算法、接口与视觉说明见 [调度与扫描算法](docs/algorithm.md)、[接口契约](docs/contract.md)、[UI/UX 设计](docs/uiux-design.md)。功能版本见 [CHANGELOG.md](CHANGELOG.md)。
