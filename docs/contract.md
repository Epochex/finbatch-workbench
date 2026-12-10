# 运行与接口契约

## 分层

- `app/domain`：纯 Python；负责 DAG、CPM、确定性排期、故障定义与风控规则。
- `app/engine`：负责异步执行、worker 分配与状态迁移；通过 `RunRepository` 端口保存结果。
- `app/engine/scanner.py`：预演与执行共用的扫描适配器，选择 Python 或 C++17；`backend/native/scanner.cpp` 通过进程内 C ABI 返回交易索引与 R1–R4 位图，结果字段及排序与 Python 参考保持一致。
- `app/data`：负责 SQLite、造数、运行快照、事件与命中记录。
- `app/api` 与 `app/main.py`：校验 HTTP 请求、转换领域对象、提供 JSON 与 SSE 协议。
- 浏览器运行方式复用上述领域、执行器与仓储代码，通过 Web Worker 消息接入前端；持久化和传输由运行环境适配。

## 任务与排期

`TaskSpec(id: str, name: str, duration_ms: int, deps: tuple[str, ...] = (), duration_mode: str = 'FIXED')` 为 frozen dataclass。HTTP 配置必须完整包含唯一的 T1–T6；名称长度 1–60，固定耗时为整数 1–60,000 ms，动态模式仅用于 T4。

| 任务 | 默认耗时 / ms | 默认上游 |
| --- | --- | --- |
| T1 | 800 | — |
| T2 | 1,200 | T1 |
| T3 | 1,500 | T1 |
| T4 | `ceil(rows / 500) × 120` | T2、T3 |
| T5 | 1,000 | T3 |
| T6 | 600 | T4、T5 |

`evaluate(tasks, max_workers=2, rows=3000, fail_task_id=None, fault=None) -> dict`：并发范围 1–32；优先选择 bottom-level 较大的就绪任务，同优先级按任务 ID 排序，worker 从 0 编号。

排期字段：`serial_ms`、`parallel_ms`、`dependency_ms`、`lower_bound_ms`、`speedup`、`graph_width`、`critical_path`、`priorities`、`constrained_chain`、`fault`、`impact`、`tasks`。每个任务包含 `id/name/deps/duration_ms`、`start_ms/end_ms/worker`、`resource_wait_ms`、`es/ef/ls/lf/slack_ms/is_critical`、`will_skip`、`estimate:{method,rows,duration_ms}`。跳过任务的起止时间和 worker 为 `null`。

CPM 在完整依赖图上计算；`critical_path` 表示依赖关键路径，`constrained_chain` 记录实际资源约束链及等待来源。`GraphError` 带 `cycle: list[str]`，依赖成环时返回完整闭环路径。

## 故障与状态

`Fault(task_id, type='EXCEPTION', at=50)` 定义在 `app/domain/faults.py`，类型为 `EXCEPTION / TIMEOUT / DATA / OOM`，触发进度为整数 0–99。

普通故障的预计占用耗时为 `max(1, estimate_ms × at // 100)`；超时故障在触发后停滞，持续占用 worker 至 `estimate_ms × 3 + 1500 ms`。排期与执行共用此故障定义。

任务状态：`PENDING → RUNNING → SUCCESS / FAILED`，上游失败后其全部待运行后继 `PENDING → SKIPPED`，独立分支继续执行。运行状态为 `RUNNING / SUCCEEDED / FAILED`，所有任务成功时运行才为 `SUCCEEDED`。同一空间只允许一个活跃运行；执行、数据重建和保存默认配置通过该空间的运行锁协调。服务固定提供三个独立空间，可同时执行三个批次。所有 `/api` 请求和 SSE 订阅可附 `workspace=1`、`2` 或 `3`，省略时选择 1；非法或重复参数返回 422。数据、默认配置、预演、历史、命中和导出按空间隔离，查询其他空间的批次返回 404。空间为演示分区，不表示用户身份。

## HTTP JSON

网页使用单一入口，传输层自动领取演示会话。`POST /api/workspaces/session` 接收 `{session_id: UUID, generation: 正整数}`，返回 `{workspace: 1|2|3, ttl_seconds: 180}`；同一路径下的 `/heartbeat` 续期，`/release` 释放，正文相同。刷新递增代次并优先恢复原空间，旧代次、过期证明和跨空间证明返回 409；输入不合法返回 422。执行或重建中的空间保持占用，到工作结束后回收。

领取后，JSON 请求附 `X-FinBatch-Session`、`X-FinBatch-Generation` 请求头，SSE 使用 `session_id`、`generation` 查询参数，并由适配层附相应 `workspace`。原显式空间 API 保留给脚本和集成测试；会话编号用于演示隔离，身份认证由后续部署层承担。页面地址不携带这些参数。

| 请求 | 输入或输出 |
| --- | --- |
| `GET /api/health` | `{status:'ok',service:'FinBatch Workbench'}` |
| `GET /api/tasks` | `{tasks:TaskDTO[]}` |
| `PUT /api/tasks` | 输入与输出均为 `{tasks:TaskDTO[]}` |
| `GET /api/dataset/summary` | `DatasetSummary` |
| `POST /api/dataset/reset` | 输入 `{size:100..50000,seed:0..2147483647}`；输出 `DatasetSummary` |
| `POST /api/schedule/evaluate` | 输入 `EvaluateRequest`；输出排期 |
| `POST /api/runs` | 输入 `EvaluateRequest`；返回 `202 {run_id}` |
| `GET /api/runs` | `{items:RunSnapshot[]}`，最近 100 次运行 |
| `GET /api/runs/{id}` | `RunSnapshot` |
| `GET /api/runs/{id}/risk-report` | `{run_id,...RiskSummary}` |
| `GET /api/runs/{id}/risk-hits` | 分页命中明细 |
| `GET /api/runs/{id}/risk-export` | 按 `rule`、`level` 导出该批次全部匹配命中，返回 `RiskExport`；T4 未成功时 409 |
| `GET /api/dataset/scan-preview` | `{run_id:null,preview:true,...RiskSummary}` |
| `GET /api/dataset/scan-preview/hits` | 分页预演命中明细 |

`TaskDTO`：`{id,name,duration_ms,deps:string[],duration_mode:'FIXED'|'DYNAMIC'}`。

`EvaluateRequest`：`{tasks?:TaskDTO[],max_workers?:1..32,fail_task_id?:string|null,fail_type?:'EXCEPTION'|'TIMEOUT'|'DATA'|'OOM',fail_at?:0..99}`。默认并发 2、故障类型 EXCEPTION、触发进度 50；省略 `tasks` 时读取保存的默认配置。

`DatasetSummary`：`{size,seed,account_count,total_amount_cents,transactions_by_type:{BUY,SELL,TRANSFER},accounts_by_risk:{LOW,MEDIUM,HIGH}}`。

`RunSnapshot`：`{id,status,max_workers,fail_task_id,fault,started_at,finished_at,actual_ms,plan,config_snapshot,dataset,tasks,seq,summary}`。`summary` 按五种任务状态计数；每个运行任务包含 `{id,name,status,actual_start_ms,actual_end_ms,error,result,progress,total_batches,worker}`。T4 的 `progress` 表示已完成批数。

`RiskSummary`：`{scanned,hit_count,hit_transactions,risk_amount_cents,affected_accounts,by_rule,by_severity,amount_by_severity,by_type,top_accounts,accounts_by_amount,largest,rules}`。规则项为 `{rule,name,severity,score,count}`；金额最大的 3 笔位于 `largest`，命中笔数最多与命中金额最高的各 5 个账户分别位于 `top_accounts` 与 `accounts_by_amount`。同一笔交易可命中多条规则。

分页参数为 `rule=R1..R4`、`level=HIGH|MEDIUM`、`page>=1`、`page_size=1..100`；默认第一页、每页 8 条。输出 `{items,total,page,page_size}`，命中项包含完整交易字段与 `rules/score/severity`。

`RiskExport`：`{run_id,filename,media_type:'text/csv;charset=utf-8',content,exported_count,amount_cents}`。导出只接受 `rule`、`level` 筛选，不做分页；CSV 含 UTF-8 BOM，使用 CRLF，列固定为 `txn_id,account_id,txn_type,amount_cents,risk_level,trade_time,rules,score,severity`，规则以 `|` 连接。金额为整数分；文本按 CSV 转义，公式前缀文本保留原字符并加单引号。零命中输出表头，重建当前数据不改变历史导出。浏览器使用相同路径去掉 `/api` 前缀，返回相同 JSON。

服务端预演在仓储锁内捕获数据版本、数量和行快照，释放锁后扫描；同版本并发请求共用一次扫描，只缓存最新完成版本。请求返回其捕获版本的结果，数据重建后的新请求使用新版本，缓存命中不重读全部流水。浏览器请求按 Worker 队列串行处理，预演按数据量和种子缓存。正式报告按 T4 的成功状态统计已扫描数量。

错误统一为 `application/problem+json`：`{type,title,status,detail,cycle?}`，参数或依赖错误 422、运行冲突 409、资源不存在 404。

## 实时事件

`GET /api/runs/{id}/events` 使用 SSE，事件类型为 `snapshot / task.updated / progress / run.completed`，`id` 为递增 `seq`，`data` 为完整 `RunSnapshot`。

事件随快照持久化，重连按 `Last-Event-ID` 补读；连接空闲时每 15 秒发送心跳。前端在三次连续连接错误后改用 500 ms 轮询，在终态关闭实时连接。

## 数据与时间

金额统一为整数分。SQLite 启用 WAL；固定种子生成演示流水。T4 规则读取完整账户历史：R1 单笔至少 50,000,000 分；R2 高风险账户单笔至少 20,000,000 分；R3 同账户同日至少三笔 `[4,500,000,5,000,000)` 分转账；R4 同账户闭区间十分钟内至少八笔，标记全部参与交易。

T4 成功状态、事件与命中记录在同一事务提交；历史命中保存完整交易字段，重建当前数据保留历史报告。启动恢复和正常关闭将中断任务置为失败、待运行任务置为跳过。

`TIME_SCALE` 默认 1，必须为正有限数。执行耗时引入按运行 ID 和任务 ID 确定的抖动；`actual_ms` 等时间字段按 `perf_counter / TIME_SCALE` 换算为逻辑毫秒。异步执行使用 `asyncio` 等待，扫描经线程适配运行。
