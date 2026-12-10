import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Graph, Timeline } from "./charts";
import {
  Barcode,
  Button,
  CountUp,
  Icon,
  PrimaryAction,
  RangeField,
  Ratio,
  Section,
  SegmentBar,
  SelectBar,
  ThemeSwitch,
} from "./hud";
import { label, money, ms, number, statesAt } from "./lib";
import { Num, PointerLayer, TraceCtx, TracePanel } from "./trace";
import { FAULTS, FaultDialog } from "./FaultDialog";
import { PAGE_SIZE, useWorkbench } from "./useWorkbench";
import type { Workbench } from "./useWorkbench";
import type { Task } from "./types";
import { version } from "../package.json";
import { WorkspaceBar } from "./WorkspaceBar";

type Phase = "config" | "cycle" | "ready" | "run" | "done" | "history";

const STEPS = ["配置", "预演", "执行", "结果"];
const RULES: Record<string, string> = {
  R1: "单笔 ≥ 50 万元",
  R2: "高风险户单笔 ≥ 20 万元",
  R3: "同户同日 ≥ 3 笔 4.5–5 万转账",
  R4: "同户 10 分钟内 ≥ 8 笔",
};
const TXN: Record<string, string> = { BUY: "买入", SELL: "卖出", TRANSFER: "转账" };
const CONNECTION: Record<string, string> = {
  READY: "待命",
  CONNECTING: "连接中",
  "SSE LIVE": "实时推送",
  "BROWSER LIVE": "实时执行",
  RECONNECTING: "重连中",
  POLLING: "轮询降级",
  SNAPSHOT: "已同步",
};
const pad = (n: number) => String(n).padStart(2, "0");
const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const scrollTo = (id: string) =>
  document.getElementById(id)?.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" });

function descendants(tasks: Task[], id: string) {
  const out = new Set<string>([id]);
  for (let i = 0; i < tasks.length; i++)
    for (const t of tasks) if (t.deps.some((d) => out.has(d))) out.add(t.id);
  out.delete(id);
  return [...out].sort();
}

function Chip({ children, tone = "" }: { children: ReactNode; tone?: string }) {
  return <span className={"chip " + tone}>{children}</span>;
}

function Chain({ ids, joined = true }: { ids: string[]; joined?: boolean }) {
  return (
    <span className={"chain" + (joined ? "" : " set")}>
      {ids.map((id, i) => (
        <span key={id + i}>
          {i > 0 && joined && <i aria-hidden="true">→</i>}
          <b>{id}</b>
        </span>
      ))}
    </span>
  );
}

/* ================= 顶栏 ================= */
function TopBar({
  w,
  step,
  dark,
  setDark,
  openHistory,
  unread,
}: {
  w: Workbench;
  step: number;
  dark: boolean;
  setDark: (v: boolean) => void;
  openHistory: () => void;
  unread: boolean;
}) {
  return (
    <header className="topbar">
      <div className="brand">
        <b className="wordmark">FINBATCH</b>
        <span className="brand-sub">
          金融日终风控调度工作台
          <Barcode />
        </span>
      </div>
      <ol className="stepper" aria-label="操作进度">
        {STEPS.map((s, i) => (
          <li key={s} className={i === step ? "on" : i < step ? "past" : ""} aria-current={i === step ? "step" : undefined}>
            <small>{pad(i + 1)}</small>
            {s}
          </li>
        ))}
      </ol>
      <div className="top-right">
        <span className={"link-state " + (w.running ? "live" : "")} title="执行进度推送通道">
          <i aria-hidden="true" />
          {CONNECTION[w.connection] ?? w.connection}
        </span>
        <ThemeSwitch dark={dark} onChange={setDark} />
        <Button icon="history" keycap="H" signal={unread} aria-label={unread ? "运行档案（有新记录）" : "运行档案"} onClick={openHistory}>
          运行档案
        </Button>
      </div>
    </header>
  );
}

/* ================= 引导条：告诉用户下一步做什么 ================= */
function GuideBar({ phase, w }: { phase: Phase; w: Workbench }) {
  const p = w.plan;
  const done = w.run?.tasks.filter((t) => t.status !== "PENDING" && t.status !== "RUNNING").length ?? 0;
  const ids = (status: string) =>
    w.run?.tasks
      .filter((t) => t.status === status)
      .map((t) => t.id)
      .join("、") ?? "";
  const scanned = w.run?.tasks.find((t) => t.id === "T4")?.status === "SUCCESS";
  const text: Record<Phase, ReactNode> = {
    config: (
      <>
        参数已改动，排期需要重新计算。点击右下角 <b>调度评估</b>。
      </>
    ),
    cycle: (
      <>
        依赖成环：<Chain ids={w.cycle} />。在拓扑图中选中红色节点，取消其中一条上游依赖。
      </>
    ),
    ready: p?.impact.fail_task ? (
      <>
        故障预演就绪：{p.impact.fail_task} 失败{p.impact.skipped.length ? ` 后将跳过 ${p.impact.skipped.join("、")}` : "，影响范围限于自身"}。点击 <b>启动执行</b> 验证熔断。
      </>
    ) : (
      <>
        预演完成：预计 <b><Num k="parallel">{ms(p?.parallel_ms ?? 0)}</Num></b> 完成 {w.tasks.length} 个任务。确认后点击 <b>启动执行</b>。
      </>
    ),
    run: (
      <>
        批次执行中 · 已结束 {done}/{w.run?.tasks.length ?? 6} 个任务。节点状态与时间轴实时刷新。
      </>
    ),
    done:
      w.run?.status === "FAILED" ? (
        <>
          批次失败：{ids("FAILED")} 失败，{ids("SKIPPED") ? `${ids("SKIPPED")} 已熔断跳过，` : ""}其余分支正常完成，实际 <b><Num k="actual">{ms(w.run.actual_ms)}</Num></b>。
        </>
      ) : (
        <>
          批次全部完成，实际 <b><Num k="actual">{ms(w.run?.actual_ms ?? 0)}</Num></b>。向下查看风控明细，或调整参数后重新评估。
        </>
      ),
    history: (
      <>
        正在回看历史批次 <b>{w.run?.id}</b>，展示的是当时的配置与结果。修改任一参数将回到当前配置。
      </>
    ),
  };
  return (
    <div className={"guide-bar " + phase} role="status" aria-live="polite">
      <span className="guide-code">
        NEXT<small>{phase === "cycle" ? "BLOCKED" : phase.toUpperCase()}</small>
      </span>
      <p>{text[phase]}</p>
      {phase === "done" && scanned && (
        <Button icon="down" onClick={() => scrollTo("results")}>
          风控明细
        </Button>
      )}
      {phase === "history" && (
        <Button icon="reset" onClick={w.leaveHistory}>
          返回当前配置
        </Button>
      )}
    </div>
  );
}

/* ================= 左：批次参数 ================= */
function Params({ w, onSelect, openFault }: { w: Workbench; onSelect: (id: string) => void; openFault: () => void }) {
  const locked = w.running || !!w.busy;
  // 回看历史时展示快照参数；任何改动都会退出历史并回到当前配置
  const snap = w.historical && w.run ? w.run : null;
  const size = snap ? snap.dataset.size : (w.dataset?.size ?? 3000);
  const workers = snap ? snap.max_workers : w.workers;
  const failure = snap ? (snap.fail_task_id ?? "") : w.failure;
  const faultType = snap ? (snap.fault?.type ?? "EXCEPTION") : w.faultType;
  const faultAt = snap ? (snap.fault?.at ?? 50) : w.faultAt;
  const width = w.plan?.graph_width ?? 2;
  const types = w.dataset?.transactions_by_type ?? {};
  const total = Object.values(types).reduce((a, b) => a + b, 0) || 1;
  return (
    <Section
      code="01"
      title="批次参数"
      className="params"
      menu={[
        { label: "保存为默认配置", icon: "save", onSelect: () => void w.save(), disabled: locked || !!w.cycle.length },
        { label: "恢复默认配置", icon: "reset", onSelect: w.resetConfig, disabled: locked },
      ]}
    >
      <div className="field" data-src="dataset">
        <div className="field-head">
          <span>
            <i className="field-tag">A</i>
            交易数据
          </span>
          <small>{w.busy === "dataset" ? "重建中…" : `${w.dataset?.account_count ?? 300} 账户 · 种子 ${w.dataset?.seed ?? 42}`}</small>
        </div>
        <RangeField
          label="交易数据量"
          value={size}
          min={100}
          max={5000}
          inputMax={50000}
          step={100}
          unit="笔"
          marks={[1000, 3000, 5000]}
          format={(v) => `${v / 1000}K`}
          disabled={locked}
          onCommit={(n) => void w.resetData(n)}
        />
        <div className="mix" aria-label="交易类型构成">
          {(["BUY", "SELL", "TRANSFER"] as const).map((k) => (
            <span key={k} style={{ flex: types[k] ?? 1 }}>
              <i />
              {TXN[k]} {Math.round(((types[k] ?? 0) / total) * 100)}%
            </span>
          ))}
        </div>
      </div>

      <div className="field" data-src="workers">
        <div className="field-head">
          <span>
            <i className="field-tag">B</i>
            最大并发
          </span>
          <small>同时运行的任务槽位</small>
        </div>
        <RangeField
          label="最大并发数"
          value={workers}
          min={1}
          max={6}
          inputMax={32}
          unit="槽位"
          marks={[1, 2, 3, 4, 5, 6]}
          format={String}
          disabled={locked}
          onCommit={w.setWorkers}
        />
        <p className="note">
          {workers >= width
            ? `依赖图最多 ${width} 个任务可同时就绪，${width} 个槽位即达到最短工期。`
            : `低于图宽度 ${width}，部分就绪任务需排队等待槽位。`}
        </p>
      </div>

      <div className="field" data-src="failure">
        <div className="field-head">
          <span>
            <i className="field-tag">C</i>
            故障注入
          </span>
          <small>指定节点、类型与触发进度</small>
        </div>
        <div className={"fault-summary" + (failure ? " on" : "")}>
          {failure ? (
            <>
              <b className="fault-node">{failure}</b>
              <span>
                {FAULTS[faultType].label}
                <small>{faultAt}% 进度触发 · {w.viewTasks.find((t) => t.id === failure)?.name}</small>
              </span>
            </>
          ) : (
            <span>
              正常模式
              <small>所有任务按计划执行</small>
            </span>
          )}
          <Button icon="fault" disabled={locked} onClick={openFault} aria-haspopup="dialog">
            {failure ? "调整" : "配置"}
          </Button>
        </div>
      </div>

      <div className="field grow">
        <div className="field-head">
          <span>
            <i className="field-tag">D</i>
            任务耗时
          </span>
          <small>预估 ms · 点击编号看依赖</small>
        </div>
        <ul className="task-list">
          {w.viewTasks.map((t) => {
            const dynamic = t.duration_mode === "DYNAMIC";
            return (
              <li key={t.id} data-src={"param:" + t.id}>
                <button className="task-code" onClick={() => onSelect(t.id)} aria-label={`查看 ${t.id} 详情`}>
                  {t.id}
                </button>
                <span className="task-name">{t.name}</span>
                {dynamic ? (
                  <span className="task-dyn">
                    <Num k={"dur:" + t.id}>{number(Math.ceil(size / 500) * 120)}</Num>
                    <small>动态</small>
                  </span>
                ) : (
                  <input
                    className="num-input"
                    aria-label={`${t.id} 预估耗时（毫秒）`}
                    type="number"
                    min={1}
                    max={60000}
                    step={100}
                    disabled={w.running}
                    value={t.duration_ms}
                    onChange={(e) => w.edit(t.id, { duration_ms: Number(e.target.value) })}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Section>
  );
}

/* ================= 中：指标 ================= */
function Metrics({ w, phase }: { w: Workbench; phase: Phase }) {
  const p = w.plan;
  const scenario = !!p?.impact.fail_task;
  const run = phase === "run" || phase === "done" || phase === "history" ? w.run : null;
  const finished = run?.tasks.filter((t) => !["PENDING", "RUNNING"].includes(t.status)).length ?? 0;
  const saved = p ? Math.round((1 - p.parallel_ms / p.serial_ms) * 100) : 0;
  const actual = run ? (w.running ? w.elapsed : run.actual_ms) : 0;
  const drift = run && !w.running && p ? (run.actual_ms / p.parallel_ms - 1) * 100 : null;
  return (
    <div className="metrics">
      <div className="metric primary">
        <span className="label">
          {scenario ? "故障场景 · 预计终止" : "预计并行工期"} <small>/ 串行合计</small>
        </span>
        <Ratio
          value={p ? <Num k="parallel"><CountUp value={p.parallel_ms} /></Num> : "—"}
          total={p ? <Num k="serial">{number(p.serial_ms)}</Num> : "—"}
          unit="ms"
        />
      </div>
      <div className="metric">
        <span className="label">{scenario ? "熔断跳过" : "并行节省"}</span>
        {scenario ? (
          <Ratio size="lg" value={<Num k="skipped"><CountUp value={p?.impact.skipped.length ?? 0} /></Num>} total={w.tasks.length} unit="任务" />
        ) : (
          <Ratio size="lg" value={p ? <Num k="saving"><CountUp value={saved} /></Num> : "—"} unit="%" />
        )}
        <SegmentBar
          value={scenario ? (p?.impact.skipped.length ?? 0) : saved}
          total={scenario ? w.tasks.length : 100}
          segments={scenario ? w.tasks.length : 10}
          tone={scenario ? "red" : "accent"}
          label={scenario ? "跳过任务占比" : "节省比例"}
        />
        <small className="aux">加速比 {p ? <Num k="speedup">{p.speedup.toFixed(2)}×</Num> : "—"}</small>
      </div>
      <div className={"metric" + (w.running ? " live" : "")}>
        <span className="label">{run ? (w.running ? "执行中 · 实测" : "实测耗时") : "执行进度"}</span>
        {run ? (
          <>
            <Ratio size="lg" value={<Num k="actual">{number(Math.round(actual))}</Num>} unit="ms" />
            <SegmentBar value={finished} total={run.tasks.length} tone={run.status === "FAILED" ? "red" : "ink"} label="已结束任务" />
            <small className="aux">
              <Num k="progress">{finished}/{run.tasks.length} 已结束</Num>
              {drift != null && (
                <>
                  {" · 较预计 "}
                  <Num k="drift">{`${drift >= 0 ? "+" : ""}${drift.toFixed(1)}%`}</Num>
                </>
              )}
            </small>
          </>
        ) : (
          <>
            <Ratio size="lg" value="0" total={w.tasks.length || 6} />
            <SegmentBar value={0} total={w.tasks.length || 6} label="已结束任务" />
            <small className="aux">待执行</small>
          </>
        )}
      </div>
    </div>
  );
}

/* ================= 右：节点下钻 / 批次洞察 ================= */
type View = "overview" | "time" | "lineage" | "run" | "impact" | "output";
const VIEW_NAME: Record<View, string> = {
  overview: "概览",
  time: "耗时拆解",
  lineage: "依赖链路",
  run: "执行记录",
  impact: "故障推演",
  output: "风控产出",
};
type Crumb = { id: string; view: View };

function DrillRow({
  code,
  title,
  summary,
  onOpen,
  onHover,
  tone = "",
}: {
  code: string;
  title: ReactNode;
  summary?: ReactNode;
  onOpen: () => void;
  onHover?: (on: boolean) => void;
  tone?: string;
}) {
  return (
    <button
      className={"drill-row " + tone}
      onClick={onOpen}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      onFocus={() => onHover?.(true)}
      onBlur={() => onHover?.(false)}
    >
      <span className="drill-code">{code}</span>
      <span className="drill-title">
        {title}
        {summary && <small>{summary}</small>}
      </span>
      <Icon name="right" size={16} />
    </button>
  );
}

function Inspector({
  w,
  id,
  run,
  onSelect,
  onHover,
}: {
  w: Workbench;
  id: string;
  run: Workbench["run"];
  onSelect: (id: string) => void;
  onHover: (id: string) => void;
}) {
  const [view, setView] = useState<View>("overview");
  const [trail, setTrail] = useState<Crumb[]>([]);
  const nav = useRef<{ view: View; keep: boolean } | null>(null);
  useEffect(() => {
    const n = nav.current;
    nav.current = null;
    setView(n?.view ?? "overview");
    if (!n?.keep) setTrail([]);
  }, [id]);

  const goNode = (nid: string) => {
    if (nid === id) return setView("overview");
    nav.current = { view: "overview", keep: true };
    setTrail([...trail, { id, view }]);
    onHover("");
    onSelect(nid);
  };
  const restore = (i: number) => {
    const c = trail[i];
    nav.current = { view: c.view, keep: true };
    setTrail(trail.slice(0, i));
    if (c.id === id) setView(c.view);
    else onSelect(c.id);
  };
  const back = () => {
    if (view !== "overview") setView("overview");
    else if (trail.length) restore(trail.length - 1);
    else onSelect("");
  };
  // 下钻行被卸载时不会触发 mouseleave，切换层级或关闭时主动清掉拓扑高亮
  useEffect(() => () => onHover(""), [id, view, onHover]);
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    if (!id) return;
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === "Backspace" && tag !== "INPUT" && tag !== "TEXTAREA") {
        e.preventDefault();
        backRef.current();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [id]);

  const t = w.viewTasks.find((x) => x.id === id);
  if (!t) return <Insights w={w} />;

  const p = w.plan;
  const pmap = new Map((p?.tasks ?? []).map((x) => [x.id, x]));
  const tmap = new Map(w.viewTasks.map((x) => [x.id, x]));
  const pt = pmap.get(id);
  const rt = run?.tasks.find((x) => x.id === id);
  const status = rt?.status ?? "PENDING";
  const down = descendants(w.viewTasks, id);
  const children = w.viewTasks.filter((x) => x.deps.includes(id));
  const actual =
    rt?.actual_start_ms != null ? (rt.actual_end_ms ?? w.elapsed) - rt.actual_start_ms : null;
  const editable = !w.running;
  const dynamic = t.duration_mode === "DYNAMIC";
  const failure = w.historical ? (run?.fail_task_id ?? "") : w.failure;
  const est = pt?.duration_ms ?? t.duration_ms;
  const cyc = w.cycle.length > 0;

  /* 决定开工时刻的上游（最晚结束者） */
  const binding = (task: Task) =>
    task.deps.reduce<string>((best, d) => {
      const e = pmap.get(d)?.end_ms ?? -1;
      return e > (pmap.get(best)?.end_ms ?? -1) ? d : best;
    }, "");
  const bind = cyc ? "" : binding(t);
  const depReady = bind ? (pmap.get(bind)?.end_ms ?? 0) : 0;
  const constraint: string[] = [];
  if (!cyc) {
    let cur: Task | undefined = t;
    while (cur) {
      constraint.unshift(cur.id);
      const b = binding(cur);
      cur = b ? tmap.get(b) : undefined;
    }
  }
  const t4ok = id === "T4" && rt?.status === "SUCCESS" && !!w.report;
  const hover = (nid: string) => (on: boolean) => onHover(on ? nid : "");

  const crumbs = (
    <nav className="crumbs" aria-label="下钻路径">
      <button className="crumb-back" aria-label="返回上一层" onClick={back}>
        <Icon name="left" size={14} />
      </button>
      {trail.map((c, i) => (
        <span key={i}>
          <button onClick={() => restore(i)}>
            {c.id}
            {c.view !== "overview" && <em>{VIEW_NAME[c.view]}</em>}
          </button>
          <i aria-hidden="true">/</i>
        </span>
      ))}
      <span>
        {view === "overview" ? (
          <b>{id}</b>
        ) : (
          <>
            <button onClick={() => setView("overview")}>{id}</button>
            <i aria-hidden="true">/</i>
            <b>{VIEW_NAME[view]}</b>
          </>
        )}
      </span>
    </nav>
  );

  let body: ReactNode;
  if (view === "time") {
    const span = Math.max(1, p?.parallel_ms ?? 1);
    const pct = (v: number) => `${(Math.max(0, v) / span) * 100}%`;
    const start = pt?.start_ms;
    const end = pt?.end_ms;
    body =
      !pt || start == null || end == null ? (
        <p className="insp-note">{pt?.will_skip ? "按当前故障设置，此节点预计被熔断跳过，耗时计 0。" : "点击调度评估后，这里展开耗时拆解。"}</p>
      ) : (
        <>
          <div className="time-strip" aria-label="从批次开始到本任务结束的时间构成">
            <i className="ts-dep" style={{ width: pct(depReady) }} />
            <i className="ts-wait" style={{ width: pct(start - depReady) }} />
            <i className={"ts-run" + (pt.is_critical ? " critical" : "")} style={{ width: pct(end - start) }} />
            <i className="ts-slack" style={{ width: pct(pt.slack_ms) }} />
          </div>
          <div className="time-scale">
            <span>0</span>
            <span>{ms(span)}</span>
          </div>
          <dl className="breakdown">
            <div>
              <dt>
                <i className="ts-dep" />
                等待上游
              </dt>
              <dd>{bind ? <Num k={"end:" + bind}>{ms(depReady)}</Num> : ms(depReady)}</dd>
              <p>{bind ? <>由 <button className="inline-node" onClick={() => goNode(bind)}>{bind}</button> 最晚结束决定</> : "起始任务，批次开始即就绪"}</p>
            </div>
            <div>
              <dt>
                <i className="ts-wait" />
                等待槽位
              </dt>
              <dd><Num k={"wait:" + id}>{ms(pt.resource_wait_ms)}</Num></dd>
              <p>{pt.resource_wait_ms > 0 ? `上游已完成，等待 ${w.workers} 个槽位中出现空闲` : "就绪即开工"}</p>
            </div>
            <div>
              <dt>
                <i className="ts-run" />
                执行
              </dt>
              <dd><Num k={"dur:" + id}>{ms(est)}</Num></dd>
              <p>{dynamic ? `动态估算：${number(pt.estimate.rows)} 笔 ÷ 500 每批 × 120 ms` : "固定耗时，取配置值"}</p>
            </div>
            <div>
              <dt>
                <i className="ts-slack" />
                浮动
              </dt>
              <dd><Num k={"slack:" + id}>{ms(pt.slack_ms)}</Num></dd>
              <p>
                {pt.slack_ms > 0
                  ? `可推迟 ${ms(pt.slack_ms)}，整批完成时刻保持不变`
                  : "零浮动：此任务每慢 1 ms，整批就晚 1 ms"}
              </p>
            </div>
          </dl>
          <dl className="insp-grid four">
            <div>
              <dt>最早开始</dt>
              <dd><Num k={"es:" + id}>{number(pt.es)}</Num></dd>
            </div>
            <div>
              <dt>最早结束</dt>
              <dd><Num k={"ef:" + id}>{number(pt.ef)}</Num></dd>
            </div>
            <div>
              <dt>最晚开始</dt>
              <dd><Num k={"ls:" + id}>{number(pt.ls)}</Num></dd>
            </div>
            <div>
              <dt>最晚结束</dt>
              <dd><Num k={"lf:" + id}>{number(pt.lf)}</Num></dd>
            </div>
          </dl>
          <p className="insp-note">单位 ms。最早时间按依赖正推，最晚时间从批次终点反推，二者之差即浮动。</p>
        </>
      );
  } else if (view === "lineage") {
    body = (
      <>
        {constraint.length > 1 && (
          <div className="insp-block">
            <span className="insp-label">制约链 · 逐级追溯最晚结束的上游</span>
            <Chain ids={constraint} />
          </div>
        )}
        <div className="insp-block">
          <span className="insp-label">上游 · {t.deps.length} 个</span>
          {t.deps.length ? (
            <div className="drill-list">
              {[...t.deps].sort().map((d) => (
                <DrillRow
                  key={d}
                  code={d}
                  title={tmap.get(d)?.name}
                  summary={
                    <>
                      {cyc ? "依赖成环，解环后排程" : `预计 ${pmap.get(d)?.end_ms != null ? `${number(pmap.get(d)!.end_ms!)} ms` : "—"} 结束`}
                      {d === bind && <b className="drill-flag">决定开工</b>}
                    </>
                  }
                  onOpen={() => goNode(d)}
                  onHover={hover(d)}
                />
              ))}
            </div>
          ) : (
            <p className="insp-note">起始任务，批次开始即就绪。</p>
          )}
        </div>
        <div className="insp-block">
          <span className="insp-label">下游 · {children.length} 个直接依赖本任务</span>
          {children.length ? (
            <div className="drill-list">
              {children.map((c) => (
                <DrillRow
                  key={c.id}
                  code={c.id}
                  title={c.name}
                  summary={cyc ? "依赖成环，解环后排程" : binding(c) === id ? <b className="drill-flag">本任务决定其开工</b> : "另有更晚的上游"}
                  onOpen={() => goNode(c.id)}
                  onHover={hover(c.id)}
                />
              ))}
            </div>
          ) : (
            <p className="insp-note">末端任务，是整条链的出口。</p>
          )}
        </div>
        <div className="insp-block">
          <span className="insp-label">编辑上游依赖 · 点选切换</span>
          <div className="dep-toggles" role="group" aria-label={`${t.id} 的上游依赖`}>
            {w.viewTasks
              .filter((x) => x.id !== id)
              .map((x) => {
                const on = t.deps.includes(x.id);
                return (
                  <button
                    key={x.id}
                    aria-pressed={on}
                    className={on ? "on" : ""}
                    disabled={!editable}
                    onClick={() =>
                      w.edit(id, { deps: on ? t.deps.filter((d) => d !== x.id) : [...t.deps, x.id] })
                    }
                  >
                    {x.id}
                  </button>
                );
              })}
          </div>
        </div>
      </>
    );
  } else if (view === "run") {
    const dev = actual != null && rt?.status === "SUCCESS" ? ((actual - est) / est) * 100 : null;
    body = !rt ? (
      <p className="insp-note">启动执行后，这里实时显示开工时刻、槽位、批次进度与产出。</p>
    ) : (
      <>
        <dl className="insp-grid">
          <div>
            <dt>开始</dt>
            <dd>{rt.actual_start_ms != null ? number(Math.round(rt.actual_start_ms)) : "—"}</dd>
          </div>
          <div>
            <dt>结束</dt>
            <dd>{rt.actual_end_ms != null ? number(Math.round(rt.actual_end_ms)) : "—"}</dd>
          </div>
          <div>
            <dt>槽位</dt>
            <dd>{rt.worker != null ? `W${rt.worker + 1}` : "—"}</dd>
          </div>
          <div>
            <dt>实际耗时</dt>
            <dd>{actual != null ? <Num k={"act:" + id}>{ms(actual)}</Num> : "—"}</dd>
          </div>
          <div>
            <dt>预估</dt>
            <dd><Num k={"dur:" + id}>{ms(est)}</Num></dd>
          </div>
          <div>
            <dt>偏差</dt>
            <dd className={dev != null && Math.abs(dev) > 10 ? "warn" : ""}>
              {dev != null ? <Num k={"dev:" + id}>{`${dev > 0 ? "+" : ""}${dev.toFixed(1)}%`}</Num> : "—"}
            </dd>
          </div>
        </dl>
        {rt.total_batches > 0 && (
          <div className="insp-block">
            <span className="insp-label">
              批次进度 · {rt.progress}/{rt.total_batches}
            </span>
            <SegmentBar value={rt.progress} total={rt.total_batches} segments={Math.min(24, rt.total_batches)} tone={rt.status === "FAILED" ? "red" : "accent"} label="批次进度" />
          </div>
        )}
        {rt.result && (
          <div className="insp-block">
            <span className="insp-label">产出</span>
            <p className="impact">
              {rt.result.scanned != null && <>扫描 {number(rt.result.scanned)} 笔，</>}
              {rt.result.hit_count != null && <>命中 {number(rt.result.hit_count)} 笔。</>}
              {rt.result.message}
            </p>
          </div>
        )}
        {rt.error && <p className="insp-note error">{rt.error}</p>}
        {rt.status === "SKIPPED" && failure && (
          <p className="insp-note">
            上游 <button className="inline-node" onClick={() => goNode(failure)}>{failure}</button> 失败，本任务被熔断跳过。
          </p>
        )}
      </>
    );
  } else if (view === "impact") {
    const unaffected = w.viewTasks.map((x) => x.id).filter((x) => x !== id && !down.includes(x));
    body = (
      <>
        <div className="insp-block">
          <span className="insp-label">若 {id} 失败 · 将跳过 {down.length} 个</span>
          {down.length ? (
            <div className="drill-list">
              {down.map((d) => (
                <DrillRow key={d} code={d} title={tmap.get(d)?.name} tone="red" onOpen={() => goNode(d)} onHover={hover(d)} />
              ))}
            </div>
          ) : (
            <p className="insp-note">末端任务，失败影响范围限于自身。</p>
          )}
        </div>
        <div className="insp-block">
          <span className="insp-label">照常执行</span>
          {unaffected.length ? <Chain ids={unaffected} joined={false} /> : <p className="insp-note">—</p>}
        </div>
        <Button
          icon="fault"
          className={failure === id ? "on" : ""}
          disabled={!editable}
          onClick={() => w.setFailure(failure === id ? "" : id)}
        >
          {failure === id ? "取消故障注入" : "在此节点注入故障"}
        </Button>
      </>
    );
  } else if (view === "output" && t4ok && w.report) {
    const r = w.report;
    body = (
      <>
        <Ratio size="lg" value={number(r.hit_transactions)} total={number(r.scanned)} unit="笔命中" />
        <div className="insp-block">
          <span className="insp-label">按规则下钻到交易明细</span>
          <div className="drill-list">
            {r.rules.map((rule) => (
              <DrillRow
                key={rule.rule}
                code={rule.rule}
                title={rule.name}
                tone={rule.severity === "HIGH" ? "red" : ""}
                summary={
                  <>
                    {RULES[rule.rule]} · <b>{rule.count}</b> 笔
                  </>
                }
                onOpen={() => {
                  w.setRule(rule.rule);
                  w.setPage(1);
                  scrollTo("results");
                }}
              />
            ))}
          </div>
        </div>
      </>
    );
  } else {
    const dev = actual != null && rt?.status === "SUCCESS" ? ((actual - est) / est) * 100 : null;
    body = (
      <>
        <dl className="insp-grid">
          <div>
            <dt>预估耗时</dt>
            <dd><Num k={"dur:" + id}>{ms(est)}</Num></dd>
          </div>
          <div>
            <dt>实际耗时</dt>
            <dd>
              {actual != null ? <Num k={"act:" + id}>{ms(actual)}</Num> : "—"}
              {dev != null && <small className={Math.abs(dev) > 10 ? "warn" : ""}>{`${dev > 0 ? "+" : ""}${dev.toFixed(0)}%`}</small>}
            </dd>
          </div>
          <div>
            <dt>浮动</dt>
            <dd>{pt ? <Num k={"slack:" + id}>{ms(pt.slack_ms)}</Num> : "—"}</dd>
          </div>
        </dl>
        <div className="drill-list main">
          <DrillRow
            code="01"
            title="耗时拆解"
            summary={
              pt?.start_ms != null
                ? `等上游 ${ms(depReady)} · 等槽位 ${ms(pt.resource_wait_ms)} · 执行 ${ms(est)}`
                : cyc
                  ? "依赖成环，解环后排程"
                  : "预计跳过"
            }
            onOpen={() => setView("time")}
          />
          <DrillRow
            code="02"
            title="依赖链路"
            summary={`上游 ${t.deps.length} · 下游 ${children.length}${bind ? ` · 开工取决于 ${bind}` : ""}`}
            onOpen={() => setView("lineage")}
          />
          <DrillRow
            code="03"
            title="执行记录"
            summary={
              rt
                ? `${label[rt.status]}${rt.worker != null ? ` · 槽位 W${rt.worker + 1}` : ""}${rt.total_batches ? ` · 批次 ${rt.progress}/${rt.total_batches}` : ""}`
                : "待执行"
            }
            tone={rt?.status === "FAILED" ? "red" : ""}
            onOpen={() => setView("run")}
          />
          <DrillRow
            code="04"
            title="故障推演"
            summary={down.length ? `失败将跳过 ${down.join("、")}` : "失败影响范围限于自身"}
            onOpen={() => setView("impact")}
          />
          {t4ok && w.report && (
            <DrillRow
              code="05"
              title="风控产出"
              summary={`${number(w.report.hit_transactions)} 笔命中 · ${w.report.rules.length} 条规则`}
              tone="accent"
              onOpen={() => setView("output")}
            />
          )}
        </div>
      </>
    );
  }

  return (
    <Section
      code="节点"
      className="inspector"
      title={
        <>
          <b className="insp-id">{t.id}</b>
          {t.name}
        </>
      }
      aside={
        <button className="icon-btn" aria-label="关闭节点详情" onClick={() => onSelect("")}>
          <Icon name="close" size={16} />
        </button>
      }
    >
      {crumbs}
      <div className="insp-state">
        <span className={"state-tag " + status.toLowerCase()}>{label[status]}</span>
        {pt?.is_critical && !cyc && <Chip tone="accent">关键路径</Chip>}
        {pt?.will_skip && <Chip tone="red">预计跳过</Chip>}
        {failure === id && <Chip tone="signal">注入故障</Chip>}
      </div>
      <div className="drill-body" key={id + view}>
        {body}
      </div>
    </Section>
  );
}

function Insights({ w }: { w: Workbench }) {
  const p = w.plan;
  const wait = p?.tasks.reduce((a, t) => a + t.resource_wait_ms, 0) ?? 0;
  return (
    <Section code="洞察" className="inspector" title="瓶颈在哪里">
      {w.cycle.length ? (
        <div className="insight warn">
          <span className="insp-label">依赖成环 · 解环后排程</span>
          <Chain ids={w.cycle} />
          <p>在拓扑图中点击环上任一节点，取消一条上游依赖后重新评估。</p>
        </div>
      ) : p ? (
        <>
          <div className="insight">
            <span className="insp-label">关键路径 · 决定最早完成时间</span>
            <Chain ids={p.critical_path} />
            <p>
              依赖下界 <b><Num k="lower">{ms(p.dependency_ms)}</Num></b>。缩短这条链上的任务，才能让整批更早结束。
            </p>
          </div>
          <div className="insight">
            <span className="insp-label">并发是否够用</span>
            {wait > 0 ? (
              <p>
                共有 <b>{ms(wait)}</b> 资源等待：上游已完成，任务在排队等待槽位。提高最大并发可缩短工期。
              </p>
            ) : (
              <p>
                零资源等待，工期已达到依赖下界，当前并发即为最优配置。
              </p>
            )}
          </div>
          {p.impact.fail_task && (
            <div className="insight warn">
              <span className="insp-label">故障影响 · {p.impact.fail_task}</span>
              <p>
                {p.impact.skipped.length ? `跳过 ${p.impact.skipped.join("、")}；` : ""}{p.impact.unaffected.join("、") || "—"} 照常执行。
              </p>
            </div>
          )}
        </>
      ) : (
        <p className="insp-note">正在计算排期…</p>
      )}
      <p className="insp-hint">
        <Icon name="target" size={14} />
        点击拓扑节点，逐层下钻：耗时构成、依赖链路、执行记录、故障影响。
      </p>
    </Section>
  );
}

/* ================= 右：风控摘要 ================= */
function RiskBrief({ w, visible }: { w: Workbench; visible: boolean }) {
  const t4 = visible ? w.run?.tasks.find((t) => t.id === "T4") : undefined;
  const isPreview = !visible && !!w.preview;
  const r = visible && t4?.status === "SUCCESS" ? w.report : isPreview ? w.preview : null;
  return (
    <Section
      code="04"
      title="风控摘要"
      className="brief"
      aside={isPreview ? <span className="preview-tag">DRY-RUN 预演</span> : undefined}
    >
      {r ? (
        <div className="brief-body">
          <Ratio size="lg" value={<Num k="hits"><CountUp value={r.hit_count} /></Num>} total={number(r.scanned)} unit="笔命中" />
          <div className="brief-row">
            <span>
              高风险 <b><Num k="sev:HIGH">{r.by_severity.HIGH ?? 0}</Num></b>
            </span>
            <SegmentBar value={r.by_severity.HIGH ?? 0} total={r.hit_count || 1} segments={10} tone="red" label="高风险占比" />
            <span>
              中风险 <b><Num k="sev:MEDIUM">{r.by_severity.MEDIUM ?? 0}</Num></b>
            </span>
          </div>
          <button className="text-link" onClick={() => scrollTo("results")}>
            {isPreview ? "预览" : "查看"} {r.hit_transactions} 笔明细与命中原因 <Icon name="down" size={14} />
          </button>
        </div>
      ) : (
        <div className="brief-empty">
          {t4?.status === "RUNNING" ? (
            <>
              <span>正在扫描 {number(w.dataset?.size ?? 0)} 笔流水</span>
              <SegmentBar value={t4.progress} total={t4.total_batches} tone="accent" label="T4 扫描批次" />
            </>
          ) : t4?.status === "SKIPPED" ? (
            <span>上游失败，T4 风控扫描已熔断跳过。</span>
          ) : t4?.status === "FAILED" ? (
            <span>T4 扫描失败，结果随之中止。</span>
          ) : (
            <span>执行完成后，T4 扫描出的命中交易会在这里汇总。</span>
          )}
        </div>
      )}
    </Section>
  );
}

/* ================= 底部：风控明细 ================= */
function Results({ w, visible }: { w: Workbench; visible: boolean }) {
  const t4 = visible ? w.run?.tasks.find((t) => t.id === "T4") : undefined;
  const ok = t4?.status === "SUCCESS";
  const isPreview = !visible && !!w.preview;
  const r = ok ? w.report : isPreview ? w.preview : null;
  const hits = ok ? w.hits : isPreview ? w.previewHits : null;
  const plan = w.plan;
  const t4Lost = isPreview && plan
    ? plan.impact.fail_task === "T4"
      ? "失败"
      : plan.impact.skipped.includes("T4")
        ? "被熔断跳过"
        : ""
    : "";
  const max = Math.max(1, ...Object.values(r?.by_rule ?? {}));
  const pages = Math.max(1, Math.ceil((hits?.total ?? 0) / PAGE_SIZE));
  return (
    <Section
      id="results"
      code="04"
      title="风控扫描结果"
      className="results"
      aside={
        visible && w.run ? (
          <span className="mono dim">RUN {w.run.id}</span>
        ) : isPreview ? (
          <span className="preview-tag">DRY-RUN 预演</span>
        ) : undefined
      }
    >
      {!r ? (
        <div className="results-empty">
          <span className="hazard" aria-hidden="true" />
          <p>
            {t4?.status === "SKIPPED"
              ? "本批次 T4 因上游失败被熔断跳过，风控结果随之中止。"
              : t4?.status === "FAILED"
                ? "本批次 T4 执行失败，命中记录随之中止。"
                : "完成一次执行后，这里展示 T4 对流水运行四条规则的命中统计与交易明细。"}
          </p>
        </div>
      ) : (
        <>
        {isPreview && (
          <div className={"preview-banner" + (t4Lost ? " warn" : "")}>
            <span className="hazard" aria-hidden="true" />
            <p>
              <b>预演结果</b>
              对当前 {number(r.scanned)} 笔流水即时运行与 T4 相同的四条规则；启动执行后由 T4 正式产出并归档。
              {t4Lost && (
                <>
                  {" "}
                  <em>按当前故障设置，T4 将{t4Lost}；以下为规则正常运行时的产出。</em>
                </>
              )}
            </p>
          </div>
        )}
        <div className="results-grid">
          <div className="results-side">
            <div className="stat-row">
              <div>
                <span className="label">命中交易</span>
                <Ratio size="lg" value={<Num k="hits">{number(r.hit_transactions)}</Num>} total={number(r.scanned)} unit="笔" />
              </div>
              <div>
                <span className="label">涉及账户</span>
                <Ratio size="md" value={<Num k="accounts">{number(r.affected_accounts)}</Num>} unit="个" />
              </div>
            </div>
            <div className="stat-money">
              <span className="label">命中金额合计</span>
              <b><Num k="amount">{money(r.risk_amount_cents)}</Num></b>
              <small>命中交易金额之和，即待复核资金规模</small>
            </div>
            <span className="label">按规则筛选 · 一笔可命中多条</span>
            <div className="rule-list" role="group" aria-label="按规则筛选">
              {r.rules.map((rule) => (
                <button
                  key={rule.rule}
                  data-src={"rule:" + rule.rule}
                  aria-pressed={w.rule === rule.rule}
                  className={w.rule === rule.rule ? "on" : ""}
                  onClick={() => {
                    w.setRule(w.rule === rule.rule ? "" : rule.rule);
                    w.setPage(1);
                  }}
                >
                  <span className="rule-id">{rule.rule}</span>
                  <span className="rule-name">
                    {rule.name}
                    <small>{RULES[rule.rule]}</small>
                  </span>
                  <SegmentBar value={rule.count} total={max} segments={8} tone={rule.severity === "HIGH" ? "red" : "ink"} />
                  <b>{rule.count}</b>
                </button>
              ))}
            </div>
          </div>
          <div className="results-table">
            <div className="table-tools">
              <SelectBar
                label="风险等级"
                value={w.level}
                onChange={(v) => {
                  w.setLevel(v);
                  w.setPage(1);
                }}
                options={[
                  { value: "", label: "全部等级" },
                  { value: "HIGH", label: "高风险" },
                  { value: "MEDIUM", label: "中风险" },
                ]}
              />
              {w.rule && (
                <Button
                  icon="close"
                  onClick={() => {
                    w.setRule("");
                    w.setPage(1);
                  }}
                >
                  规则 {w.rule}
                </Button>
              )}
              <span className="count">
                <b>{number(hits?.total ?? 0)}</b> 条
              </span>
              {ok && w.canExport && (
                <Button icon="down" disabled={w.exporting} onClick={w.exportCsv}>
                  {w.exporting ? "导出中…" : "导出 CSV"}
                </Button>
              )}
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>流水号</th>
                    <th data-src="col:account">账户</th>
                    <th>类型</th>
                    <th>交易时间</th>
                    <th className="num" data-src="col:amount">金额 CNY</th>
                    <th>等级</th>
                    <th className="num">分数</th>
                    <th>命中规则</th>
                  </tr>
                </thead>
                <tbody>
                  {hits?.items.map((h) => (
                    <tr key={h.txn_id} data-src={"txn:" + h.txn_id}>
                      <td className="mono">{h.txn_id}</td>
                      <td className="mono">
                        {h.account_id}
                        {h.risk_level === "HIGH" && <small className="acct-flag">高风险户</small>}
                      </td>
                      <td>{TXN[h.txn_type]}</td>
                      <td className="mono">
                        {new Date(h.trade_time).toLocaleTimeString("zh-CN", {
                          timeZone: "Asia/Shanghai",
                          hour12: false,
                        })}
                      </td>
                      <td className="num">{money(h.amount_cents)}</td>
                      <td>
                        <span className={"sev " + h.severity}>{h.severity === "HIGH" ? "高" : "中"}</span>
                      </td>
                      <td className="num">{h.score}</td>
                      <td>
                        {h.rules.map((x) => (
                          <span className="rule-tag" key={x} title={RULES[x]}>
                            {x}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {hits?.total === 0 && <p className="no-rows">当前筛选结果为 0 笔</p>}
            </div>
            <div className="pager">
              <Button icon="left" aria-label="上一页" disabled={w.page <= 1} onClick={() => w.setPage(w.page - 1)} />
              <Ratio size="md" value={w.page} total={pages} />
              <Button icon="right" aria-label="下一页" disabled={w.page >= pages} onClick={() => w.setPage(w.page + 1)} />
            </div>
          </div>
        </div>
        <Analysis r={r} />
        </>
      )}
    </Section>
  );
}

/* ================= 结果分析：交易类型与账户集中度 ================= */
function Analysis({ r }: { r: NonNullable<Workbench["report"]> }) {
  const types = r.by_type ?? {};
  const total = Object.values(types).reduce((a, b) => a + b, 0) || 1;
  const top = r.top_accounts ?? [];
  const topShare = top.reduce((a, t) => a + t.count, 0);
  const high = r.by_severity.HIGH ?? 0;
  return (
    <div className="analysis">
      <div className="analysis-col">
        <span className="label">命中交易类型</span>
        <div className="type-bar" aria-label="命中交易类型分布">
          {(["TRANSFER", "BUY", "SELL"] as const)
            .filter((k) => types[k])
            .map((k) => (
              <span key={k} className={k.toLowerCase()} style={{ flex: types[k] }}>
                <b>{types[k]}</b>
                {TXN[k]} {Math.round((types[k] / total) * 100)}%
              </span>
            ))}
        </div>
        {(["TRANSFER", "BUY", "SELL"] as const).some((k) => !types[k]) && (
          <span className="type-zero">
            {(["TRANSFER", "BUY", "SELL"] as const)
              .filter((k) => !types[k])
              .map((k) => TXN[k])
              .join("、")}
            ：0 笔
          </span>
        )}
        <p className="analysis-note">
          {(types.TRANSFER ?? 0) / total >= 0.5
            ? "转账占多数：拆分转账（R3）与高频（R4）是主要风险来源，建议优先复核资金去向。"
            : "买卖交易占多数：大额（R1 / R2）为主要来源，建议核对账户的交易权限与额度。"}
        </p>
      </div>
      <div className="analysis-col">
        <span className="label">账户集中度 · 命中最多的 {top.length} 个账户</span>
        <ol className="top-accounts">
          {top.map((a, i) => (
            <li key={a.account_id} data-src={"acct:" + a.account_id}>
              <span className="rank">{pad(i + 1)}</span>
              <span className="mono">
                {a.account_id}
                {a.risk_level === "HIGH" && <small className="acct-flag">高风险户</small>}
              </span>
              <span className="rules">
                {a.rules.map((x) => (
                  <span className="rule-tag" key={x} title={RULES[x]}>
                    {x}
                  </span>
                ))}
              </span>
              <SegmentBar value={a.count} total={top[0]?.count || 1} segments={10} tone={i === 0 ? "red" : "ink"} />
              <b className="num">{a.count} 笔</b>
              <span className="num dim">{money(a.amount_cents)}</span>
            </li>
          ))}
        </ol>
        <p className="analysis-note">
          前 {top.length} 个账户贡献 {topShare} / {r.hit_transactions} 笔（{Math.round((topShare / (r.hit_transactions || 1)) * 100)}%）；高风险等级 {high} 笔。命中集中在少数账户时，按账户处置比逐笔复核更高效。
        </p>
      </div>
    </div>
  );
}

/* ================= 时间轴回放摘要 ================= */
function Replay({
  plan,
  run,
  scrub,
  setScrub,
}: {
  plan: Workbench["plan"];
  run: Workbench["run"];
  scrub: number | null;
  setScrub: (t: number | null) => void;
}) {
  if (!plan) return null;
  if (scrub == null)
    return <span className="replay-hint">拖动竖线回放{run ? "实际执行" : "预演排期"}</span>;
  const states = [...statesAt(plan, run, scrub).values()];
  const count = (s: string) => states.filter((x) => x.status === s).length;
  const parts = [
    ["RUNNING", "执行"],
    ["SUCCESS", "成功"],
    ["FAILED", "失败"],
    ["SKIPPED", "跳过"],
    ["PENDING", "等待"],
  ].filter(([k]) => count(k));
  return (
    <div className="replay" role="status">
      <b className="mono">T+{number(Math.round(scrub))} ms</b>
      {parts.map(([k, t]) => (
        <span key={k} className={"replay-" + k.toLowerCase()}>
          <i aria-hidden="true" />
          {t} {count(k)}
        </span>
      ))}
      <button className="icon-btn" aria-label="退出回放" onClick={() => setScrub(null)}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/* ================= 运行档案抽屉 ================= */
function History({ w, close }: { w: Workbench; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key !== "Tab") return;
      const nodes = ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
      if (!nodes?.length) return;
      const first = nodes[0],
        last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handler);
    return () => {
      document.removeEventListener("keydown", handler);
      previous?.focus();
    };
  }, [close]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="drawer" ref={ref} role="dialog" aria-modal="true" aria-labelledby="history-title">
        <header className="hud-head">
          <h2 id="history-title">
            <span className="code">[档案]</span>运行档案
          </h2>
          <button className="icon-btn" aria-label="关闭运行档案" onClick={close}>
            <kbd className="keycap">ESC</kbd>
            <Icon name="close" size={16} />
          </button>
        </header>
        <p className="drawer-note">每次执行保存当时的配置、排期与命中明细，可随时完整回看。</p>
        <div className="drawer-list">
          {w.history.length === 0 ? (
            <p className="drawer-empty">执行记录会出现在这里。</p>
          ) : (
            w.history.map((r, i) => (
              <button
                className={"run-card " + (w.historical && w.run?.id === r.id ? "on" : "")}
                key={r.id}
                disabled={w.running || !!w.busy}
                onClick={() => {
                  void w.openHistory(r.id);
                  close();
                }}
              >
                <span className="run-index">{pad(i + 1)}</span>
                <span className="run-main">
                  <b className="mono">{r.id}</b>
                  <small>
                    {new Date(r.started_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}
                  </small>
                  <span className="run-tags">
                    <Chip>{number(r.dataset.size)} 笔</Chip>
                    <Chip>{r.max_workers} 并发</Chip>
                    {r.fail_task_id && <Chip tone="red">故障 {r.fail_task_id}</Chip>}
                  </span>
                </span>
                <span className="run-result">
                  <span className={"state-tag " + (r.status === "SUCCEEDED" ? "success" : r.status.toLowerCase())}>
                    {label[r.status]}
                  </span>
                  <b>{number(Math.round(r.actual_ms))}</b>
                  <small>ms</small>
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/* ================= 主界面 ================= */
export default function App() {
  const w = useWorkbench();
  const [hover, setHover] = useState("");
  const [selected, setSelectedRaw] = useState("");
  const [trace, setTrace] = useState<string[]>([]);
  const [pointer, setPointer] = useState<{ from: Element | null; src: string[] }>({ from: null, src: [] });
  const setSelected = useCallback((id: string) => {
    setSelectedRaw(id);
    if (id) setTrace([]);
  }, []);
  const traceCtx = useMemo(
    () => ({
      open: (k: string) => {
        setSelectedRaw("");
        setTrace([k]);
      },
      point: (from: Element | null, src: string[]) => setPointer({ from, src }),
    }),
    [],
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [faultOpen, setFaultOpen] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null);
  const [seen, setSeen] = useState<number | null>(null);
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem("finbatch-theme") === "dark";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    try {
      localStorage.setItem("finbatch-theme", dark ? "dark" : "light");
    } catch {
      /* 存储不可用时只影响偏好记忆 */
    }
  }, [dark]);
  useEffect(() => {
    if (seen === null && w.history.length) setSeen(w.history.length);
  }, [w.history.length, seen]);

  const visibleRun = w.run && (w.historical || !w.dirty) ? w.run : null;
  // 换了排期或批次，回放时刻失效
  useEffect(() => setScrub(null), [w.plan, visibleRun?.id]);
  const phase: Phase = w.historical
    ? "history"
    : w.running
      ? "run"
      : w.cycle.length
        ? "cycle"
        : w.dirty
          ? "config"
          : visibleRun
            ? "done"
            : "ready";
  const step = { config: 0, cycle: 0, ready: 1, run: 2, done: 3, history: 3 }[phase];
  const finished = w.run?.tasks.filter((t) => !["PENDING", "RUNNING"].includes(t.status)).length ?? 0;

  const openHistory = useCallback(() => {
    void w.loadHistory();
    setSeen(w.history.length);
    setHistoryOpen(true);
  }, [w]);

  const cta = {
    config: { label: "调度评估", hint: "校验依赖 · 计算排期", icon: "eval", run: () => void w.evaluate(), disabled: !!w.busy },
    cycle: { label: "调度评估", hint: "先解除循环依赖", icon: "eval", run: () => {}, disabled: true },
    ready: { label: "启动执行", hint: "按预演计划运行", icon: "play", run: () => void w.start(), disabled: !!w.busy || !w.plan },
    run: { label: "执行中", hint: `${finished}/${w.run?.tasks.length ?? 6} 已结束`, icon: "target", run: () => {}, disabled: true },
    done: { label: "再次执行", hint: "沿用当前配置", icon: "play", run: () => void w.start(), disabled: !!w.busy },
    history: { label: "返回当前配置", hint: "退出历史快照", icon: "reset", run: w.leaveHistory, disabled: false },
  }[phase];
  const ctaRef = useRef(cta);
  ctaRef.current = cta;

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === "INPUT";
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (!ctaRef.current.disabled) ctaRef.current.run();
      } else if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "h" && !historyOpen) {
        openHistory();
      } else if (e.key === "Escape" && !historyOpen && !faultOpen) {
        setSelected("");
        setTrace([]);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [historyOpen, faultOpen, openHistory]);

  const unread = seen !== null && w.history.length > seen;
  const chart = useMemo(
    () => ({
      tasks: w.viewTasks,
      plan: w.plan,
      run: visibleRun,
      cycle: w.cycle,
      failure: w.historical ? (w.run?.fail_task_id ?? "") : w.failure,
      selected,
      hover,
      elapsed: w.elapsed,
      running: w.running,
      onSelect: setSelected,
      onHover: setHover,
      onTrace: traceCtx.open,
      scrub,
      onScrub: setScrub,
    }),
    [w.viewTasks, w.plan, visibleRun, w.cycle, w.historical, w.run, w.failure, selected, hover, w.elapsed, w.running, setSelected, traceCtx, scrub],
  );

  return (
    <TraceCtx.Provider value={traceCtx}>
    <div className={"app phase-" + phase}>
      <TopBar w={w} step={step} dark={dark} setDark={setDark} openHistory={openHistory} unread={unread} />
      <WorkspaceBar notify={w.notify} />
      <GuideBar phase={phase} w={w} />
      <main className="stage">
        <Params w={w} onSelect={setSelected} openFault={() => setFaultOpen(true)} />
        <section className="canvas">
          <Metrics w={w} phase={phase} />
          {w.error && (
            <div className="alert" role="alert">
              <span className="hazard" aria-hidden="true" />
              <p>
                <b>未完成</b>
                {w.error}
              </p>
              <button className="icon-btn" aria-label="关闭错误提示" onClick={() => w.setError("")}>
                <Icon name="close" size={16} />
              </button>
            </div>
          )}
          <div className="canvas-card topology">
            <div className="canvas-head">
              <h2>
                <span className="code">[02]</span>任务依赖拓扑
              </h2>
              <ul className="legend" aria-label="图例">
                <li>
                  <i className="lg-band" />
                  关键路径
                </li>
                <li>
                  <i className="lg-dash" />
                  熔断边
                </li>
                <li>
                  <i className="lg-signal" />
                  注入故障
                </li>
              </ul>
            </div>
            <div className="graph-stage">
              {w.viewTasks.length ? <Graph {...chart} /> : <p className="loading">正在载入任务图…</p>}
            </div>
          </div>
          <div className="canvas-card schedule">
            <div className="canvas-head">
              <h2>
                <span className="code">[03]</span>排期时间轴
                <span className="stale-tag">上次评估结果</span>
              </h2>
              <Replay plan={w.plan} run={visibleRun} scrub={scrub} setScrub={setScrub} />
              <ul className="legend" aria-label="图例">
                <li>
                  <i className="lg-est" />
                  预计
                </li>
                <li>
                  <i className="lg-act" />
                  实际
                </li>
                <li>
                  <i className="lg-wait" />
                  等槽位
                </li>
                <li>
                  <i className="lg-slack" />
                  浮动
                </li>
              </ul>
            </div>
            {w.plan ? <Timeline {...chart} /> : <p className="loading">评估后显示排期…</p>}
          </div>
        </section>
        <aside className="side">
          {trace.length ? (
            <TracePanel w={w} run={visibleRun} stack={trace} setStack={setTrace} onNode={setSelected} />
          ) : (
            <Inspector w={w} id={selected} run={visibleRun} onSelect={setSelected} onHover={setHover} />
          )}
          <RiskBrief w={w} visible={!!visibleRun} />
          <div className="cta-dock">
            <PrimaryAction
              label={cta.label}
              hint={cta.hint}
              icon={cta.icon}
              keycap="CTRL ↵"
              active={phase === "run"}
              disabled={cta.disabled}
              onClick={cta.run}
            />
          </div>
        </aside>
      </main>
      <Results w={w} visible={!!visibleRun} />
      <footer className="foot">
        <span>FINBATCH / {version}</span>
        <span>交易数据为程序生成 · T4 为真实规则计算 · 其余任务以等待模拟耗时</span>
      </footer>
      {w.toast && (
        <div className="toast" role="status">
          <i aria-hidden="true" />
          {w.toast}
          <button className="icon-btn" aria-label="关闭提示" onClick={() => w.notify("")}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {historyOpen && <History w={w} close={() => setHistoryOpen(false)} />}
      {faultOpen && <FaultDialog w={w} close={() => setFaultOpen(false)} />}
      <PointerLayer from={trace.length ? pointer.from : null} src={pointer.src} />
    </div>
    </TraceCtx.Provider>
  );
}
