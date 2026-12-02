# Shared implementation contract

## Domain Python
`app.domain.models.TaskSpec` frozen dataclass: id:str, name:str, duration_ms:int, deps:tuple[str,...], duration_mode:str='FIXED'. `default_tasks() -> list[TaskSpec]`.
`app.domain.planner.evaluate(tasks: list[TaskSpec], max_workers:int=2, rows:int=3000, fail_task_id:str|None=None, fault:Fault|None=None) -> dict`. `Fault(task_id, type="EXCEPTION"|"TIMEOUT"|"DATA"|"OOM", at=0..99)` 定义于 `app.domain.faults`；故障节点占用 `at%` 的预估耗时（TIMEOUT 占用到超时上限 预估×3+1500 ms）。plan 增加 `fault:{task_id,type,label,at}|null`。
`app.domain.dag.Dag(tasks)` exposes `nodes` (dict id->TaskSpec), `parents`/`children` (dict id->set[str]), `order` list[str], `descendants(id)->set[str]`, `width()->int`.
`GraphError(ValueError)` has `.cycle: list[str]` (empty for other validation).
`app.domain.models.transition(old:str,new:str)->str` validates legal transitions; IllegalTransition exception.
Planner returns JSON: serial_ms, parallel_ms, lower_bound_ms, speedup, graph_width, critical_path:list[str], bottom_levels:dict[str,int], constrained_chain:list[{task,wait}], impact:{fail_task,skipped,unaffected}, tasks:list[{id,name,duration_ms,deps, duration_mode,start_ms,end_ms,es,ef,ls,lf,slack_ms,is_critical,worker:int,resource_wait_ms,will_skip,estimate:{method,rows}}]. Skipped tasks start_ms/end_ms/worker null. Worker indexes 0-based. Normal CPM always computed on full graph; failure schedule halves failed task duration and skips descendants.

## HTTP JSON
GET /api/tasks -> {tasks:TaskDTO[]}; PUT /api/tasks accepts {tasks:TaskDTO[]}.
TaskDTO id,name,duration_ms,deps:string[],duration_mode:'FIXED'|'DYNAMIC'. T4 id controls real scanning regardless duration_mode. IDs fixed T1..T6, names editable. Dynamic mode only T4.
POST /api/schedule/evaluate; POST /api/runs: {tasks?:TaskDTO[],max_workers:1..32,fail_task_id?:string|null,fail_type?:"EXCEPTION"|"TIMEOUT"|"DATA"|"OOM"=EXCEPTION,fail_at?:0..99=50}. Evaluate -> planner output. Start -> 202 {run_id}.
GET /api/dataset/summary -> {size,seed,accounts,total_amount_cents,by_type:{BUY,SELL,TRANSFER},by_risk:{LOW,MEDIUM,HIGH}}.
POST /api/dataset/reset {size:1000..5000,seed:int} -> same summary.
GET /api/runs -> {runs:RunSnapshot[]}.
GET /api/runs/{id} -> RunSnapshot {id,status:'RUNNING'|'SUCCEEDED'|'FAILED',max_workers,fail_task_id,started_at,finished_at,actual_ms,plan:Plan,tasks:TaskRun[],seq,summary:{SUCCESS,FAILED,SKIPPED,PENDING,RUNNING}}.
TaskRun {id,name,status,actual_start_ms:number|null,actual_end_ms:number|null,error:string|null,result:object|null,progress:number,total_batches:number,worker:number|null}.
GET /api/runs/{id}/events SSE: event snapshot/task.updated/run.completed/progress, id seq, data is FULL RunSnapshot for every event. Subscription before snapshot; durable seq; Last-Event-ID replay; heartbeat. Frontend closes at completion and falls back to polling after 3 errors.
GET /api/runs/{id}/risk-report -> {status:'PENDING'|'READY'|'UNAVAILABLE',scanned,hit_count,total_amount_cents,by_rule:{R1,R2,R3,R4},by_level:{MEDIUM,HIGH},rules:[{code,name,description,severity}]}.
GET /api/runs/{id}/risk-hits?rule=&level=&page=1&page_size=8 -> {items:[{txn_id,account_id,txn_type,amount_cents,risk_level,trade_time,rules:string[],score,severity}],total,page,page_size}.
GET /api/dataset/scan-preview -> Dry-Run 风控预演，与 risk-report 同形，另含 preview:true；报告均含 by_type:{BUY,SELL,TRANSFER} 与 top_accounts:[{account_id,risk_level,count,amount_cents,rules}]、accounts_by_amount（按命中金额排序的前 5 个账户）、amount_by_severity:{HIGH,MEDIUM}（分等级命中金额，两项之和等于 risk_amount_cents）、largest:[{txn_id,account_id,amount_cents,severity,rules}]（金额最大的 3 笔）。预演即时计算。
GET /api/dataset/scan-preview/hits?rule=&level=&page=&page_size= -> 与 risk-hits 同形。
Problem JSON {type,title,status,detail,cycle?:string[]} for 422/409/404, validation errors normalized.

## Persistence/behavior
SQLite WAL; fixed seed; generated anomalies. R1 >=50000000 cents; R2 HIGH >=20000000; R3 >=3 TRANSFER same account/day each 4500000<=cents<5000000; R4 >=8 same account in inclusive 10min window, mark all participating. T4 scans whole account histories, batched progress, atomically publishes hits only SUCCESS. One active run. Dataset reset retains historical hit fields; all data needed for past reports must be snapshot or stored with hits. Interrupted runs failed on restart; pending tasks skipped.
TIME_SCALE env default 1; elapsed fields logical ms (perf_counter / scale) for test speed. Execution uses same bottom_levels priority and lexicographic ties as planner. Failure halfway. Async jitter deterministic per run optional, preserve bounded timeouts. Use stdlib StreamingResponse SSE, no reliance on newly introduced SSE APIs.
