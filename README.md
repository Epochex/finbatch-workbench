# FINBATCH / 金融日终风控调度工作台

![工作台](docs/screenshots/workbench.png)

| 节点下钻 | 数字溯源 |
| --- | --- |
| ![节点下钻](docs/screenshots/drilldown.png) | ![数字溯源](docs/screenshots/trace.png) |
| 时间轴回放 | 故障注入 |
| ![时间轴回放](docs/screenshots/replay.png) | ![故障注入](docs/screenshots/fault-dialog.png) |

六个相互依赖的日终任务，在同一屏完成参数编辑、调度预演、实时执行、故障熔断与风控明细查看。界面以电光黄、黑灰网格、建筑式连线和大数字呈现时间与数据。

## 启动

安装 **Python 3.11+**，在项目根目录执行：

```powershell
python start.py
```

打开 **http://127.0.0.1:8000**。首次运行创建独立虚拟环境、安装依赖、初始化 SQLite 并生成 3,000 笔流水。前端构建产物与本地字体已随项目提供。

本机 Windows / Python 3.11 从交付 ZIP 解压、新建虚拟环境实测：**28.37 秒可打开工作台，32.37 秒完成首次真实执行与结果校验**。原始结果见 [zip-start.json](docs/zip-start.json)。

也可以逐步启动：

```powershell
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m app
```

macOS / Linux 将以上 `.venv\Scripts\python` 换为 `.venv/bin/python`。数据保存在 `backend/data/finbatch.db`；使用一个后端进程运行。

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

## 实现

- **调度**：纯 Python DAG 校验、带闭环路径的 DFS、CPM、bottom-level 优先的确定性列表调度；显式分配 worker，区分依赖关键路径和资源约束链。
- **执行**：单写入者异步状态机；全传递闭包熔断；任务超时；独立故障包装器；单活跃批次。
- **数据**：SQLite WAL、整数分金额、固定种子造数；T4 真实计算大额、高风险账户、拆分转账、十分钟滑窗规则。规则阈值是本项目的业务演示配置。
- **结果**：T4 成功状态、命中记录与事件在同一事务提交。历史命中保存完整交易字段，重建数据不改变历史报告。
- **实时**：持久化递增事件序号；SSE 断线按 Last-Event-ID 补读、15 秒心跳；三次连续连接错误后切换 500 ms 轮询，终态关闭连接。
- **前端**：React + TypeScript + SVG，无 UI 库。单一主操作按阶段切换（评估 → 执行 → 再次执行），引导条说明下一步；节点详情支持多层下钻，关键数字支持公式溯源与界面指示线。桌面三栏、手机纵向布局；键盘操作、文本与符号状态、减少动态效果偏好、本地字体。

算法推导见 [docs/algorithm.md](docs/algorithm.md)，设计与协作记录见 [DESIGN.md](DESIGN.md)、[docs/ai-log.md](docs/ai-log.md)。[演示视频](docs/demo.webm) 与 [验收记录](docs/verification.md) 随项目提供。接口可直接查看 [OpenAPI 文档](http://127.0.0.1:8000/docs)。

## 开发与验证

Python：

```powershell
cd backend
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest -q
.venv\Scripts\python -m ruff check app tests
.venv\Scripts\python -m mypy --strict app/domain
```

前端需要 **Node.js 20.19+ 或 22.12+**：

```powershell
cd frontend
npm ci
npm run dev
```

开发界面 http://127.0.0.1:5173，API 代理到 8000；设置环境变量 `API_TARGET`（如 `http://127.0.0.1:8001`）可指向其他端口的后端。验证与构建使用 `npm test`、`npm run typecheck`、`npm run build`。重新构建后由后端直接提供 `frontend/dist`。

`DB_PATH`、`HOST`、`PORT` 可通过环境变量配置；`TIME_SCALE=0.01` 用于加速测试，计时字段仍输出归一化的逻辑毫秒。默认执行引入按运行 ID 确定的小幅耗时抖动，实际偏差在时间轴右端显示。

Docker：

```text
docker build -t finbatch .
docker run --rm -p 8000:8000 -v finbatch-data:/app/backend/data finbatch
```

GitHub Actions 包含后端测试、静态检查与前端测试、类型检查、构建。前端 `dist` 随交付保留，使评审启动只需 Python。
