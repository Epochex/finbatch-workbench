import { useEffect, useMemo, useRef } from "react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { label, layout, ms, number, statesAt } from "./lib";
import type { Plan, Run, Task } from "./types";

const W = 150,
  H = 66;
const nodeShape = `M0 0H${W}V${H}H0Z`;

type ChartProps = {
  tasks: Task[];
  plan: Plan | null;
  run: Run | null;
  cycle: string[];
  failure: string;
  selected: string;
  hover: string;
  elapsed: number;
  running: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string) => void;
  onTrace?: (key: string) => void;
  /** 回放时刻（逻辑 ms）；null 表示跟随实时 / 未回放 */
  scrub: number | null;
  onScrub: (t: number | null) => void;
};

/** 祖先 + 后代，用于悬停时高亮整条依赖链 */
function lineage(tasks: Task[], id: string) {
  const set = new Set<string>();
  if (!id) return set;
  const up = new Set([id]),
    down = new Set([id]);
  for (let i = 0; i < tasks.length; i++)
    for (const t of tasks) {
      if (up.has(t.id)) t.deps.forEach((p) => up.add(p));
      if (t.deps.some((p) => down.has(p))) down.add(t.id);
    }
  [...up, ...down].forEach((x) => set.add(x));
  return set;
}

function curve(
  a: { x: number; y: number },
  b: { x: number; y: number },
  fromEdge = true,
) {
  const ax = a.x + (fromEdge ? W : W / 2),
    ay = a.y + H / 2,
    bx = b.x + (fromEdge ? 0 : W / 2),
    by = b.y + H / 2;
  if (bx <= ax)
    return `M${ax} ${ay}C${ax + 70} ${ay + 130},${bx - 70} ${by + 130},${bx} ${by}`;
  const mid = (ax + bx) / 2;
  return `M${ax} ${ay}C${mid} ${ay},${mid} ${by},${bx} ${by}`;
}

export function Graph(p: ChartProps) {
  const { tasks, plan, run, cycle, selected, hover } = p;
  const { positions, width, height } = useMemo(() => layout(tasks), [tasks]);
  const byRun = new Map(run?.tasks.map((t) => [t.id, t]) ?? []);
  const byPlan = new Map(plan?.tasks.map((t) => [t.id, t]) ?? []);
  const moment = useMemo(
    () => (p.scrub != null ? statesAt(plan, run, p.scrub) : null),
    [plan, run, p.scrub],
  );
  const lit = lineage(tasks, hover || selected);
  const focus = hover || selected;
  const cp = cycle.length ? [] : (plan?.critical_path ?? []);
  const cutOff = (id: string) =>
    byRun.get(id)?.status === "SKIPPED" || (!run && !!byPlan.get(id)?.will_skip);
  const guide = cp
    .slice(1)
    .map((id, i) => {
      const a = positions[cp[i]],
        b = positions[id];
      return a && b && !cutOff(id) ? curve(a, b, false) : "";
    })
    .join(" ");
  const onEdge = (from: string, to: string, chain: string[]) =>
    chain.some((id, i) => id === from && chain[i + 1] === to);

  return (
    <svg
      className="graph"
      viewBox={`-8 0 ${width + 16} ${height + 14}`}
      role="group"
      aria-label="任务依赖拓扑：点击节点查看详情"
    >
      <defs>
        <pattern id="hatch" width="6" height="6" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <rect width="3" height="6" className="hatch-fill" />
        </pattern>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M1 1L9 5 1 9" fill="none" stroke="context-stroke" strokeWidth="1.5" />
        </marker>
      </defs>

      {/* 黄色引导带：关键路径 */}
      {guide && <path key={guide} className="guide-band" d={guide} pathLength={1} />}

      {tasks.flatMap((t) =>
        t.deps.map((dep) => {
          const a = positions[dep],
            b = positions[t.id];
          if (!a || !b) return null;
          const critical = onEdge(dep, t.id, cp);
          const cyclic = onEdge(dep, t.id, cycle);
          const cut = !!byPlan.get(t.id)?.will_skip || byRun.get(t.id)?.status === "SKIPPED";
          const dim = focus && !(lit.has(dep) && lit.has(t.id));
          return (
            <g key={dep + t.id} className={"edge" + (dim ? " dim" : "")}>
              <path
                d={curve(a, b)}
                className={cyclic ? "cyclic" : critical ? "critical" : cut ? "cut" : ""}
                markerEnd="url(#arrow)"
              />
              <circle cx={a.x + W} cy={a.y + H / 2} r="2.5" className="edge-dot" />
            </g>
          );
        }),
      )}

      {tasks.map((t) => {
        const pos = positions[t.id];
        if (!pos) return null;
        const live = byRun.get(t.id),
          planned = byPlan.get(t.id);
        const at = moment?.get(t.id);
        const status = at?.status ?? live?.status ?? "PENDING";
        const predictedSkip = !moment && !run && !!planned?.will_skip;
        const isTarget = p.failure === t.id;
        const cls = [
          "node",
          status.toLowerCase(),
          planned?.is_critical && !cycle.length ? "critical" : "",
          cycle.includes(t.id) ? "cyclic" : "",
          predictedSkip ? "will-skip" : "",
          selected === t.id ? "selected" : "",
          focus && !lit.has(t.id) ? "dim" : "",
        ].join(" ");
        const duration = planned?.duration_ms ?? t.duration_ms;
        const actual =
          live?.actual_start_ms != null
            ? (live.actual_end_ms ?? p.elapsed) - live.actual_start_ms
            : null;
        const state = at
          ? status === "RUNNING"
            ? `${at.stalled ? "卡住" : "执行"} ${Math.floor(at.progress * 100)}%`
            : label[status]
          : status === "RUNNING" && live && live.total_batches > 1
            ? `扫描 ${live.progress}/${live.total_batches}`
            : predictedSkip
              ? "预计跳过"
              : isTarget && !run
                ? "注入故障"
                : label[status];
        return (
          <g
            key={t.id}
            className={cls}
            data-src={"node:" + t.id}
            transform={`translate(${pos.x},${pos.y})`}
            tabIndex={0}
            role="button"
            aria-pressed={selected === t.id}
            aria-label={`${t.id} ${t.name}，${state}，预计 ${duration} 毫秒`}
            onMouseEnter={() => p.onHover(t.id)}
            onMouseLeave={() => p.onHover("")}
            onFocus={() => p.onHover(t.id)}
            onBlur={() => p.onHover("")}
            onClick={() => p.onSelect(selected === t.id ? "" : t.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onSelect(selected === t.id ? "" : t.id);
              }
              if (e.key === "Escape") p.onSelect("");
            }}
          >
            <rect className="hit" x="-6" y="-6" width={W + 12} height={H + 12} />
            <path className="node-bg" d={nodeShape} />
            {(status === "SKIPPED" || predictedSkip) && (
              <path d={nodeShape} fill="url(#hatch)" className="node-hatch" />
            )}
            <rect className="node-strip" width="3" height={H} />
            <text className="node-id" x="14" y="22">
              {t.id}
            </text>
            <text className="node-name" x="40" y="21">
              {t.name}
            </text>
            <line className="node-rule" x1="14" x2={W - 12} y1="33" y2="33" />
            <text className="node-time" x="14" y="52">
              {actual != null ? number(Math.round(actual)) : number(duration)}
              <tspan className="node-unit"> ms</tspan>
            </text>
            <text className="node-state" x={W - 10} y="52" textAnchor="end">
              {state}
            </text>
            {isTarget && <rect className="signal" x={W - 12} y="-6" width="12" height="12" />}
            {at && status === "RUNNING" && (
              <g className="node-progress" transform={`translate(14 ${H - 7})`}>
                <rect width={W - 28} height="3" />
                <rect width={(W - 28) * at.progress} height="3" className="on" />
              </g>
            )}
            {!at && status === "RUNNING" && live && live.total_batches > 1 && (
              <g className="node-progress" transform={`translate(14 ${H - 7})`}>
                {Array.from({ length: live.total_batches }, (_, i) => (
                  <rect
                    key={i}
                    x={(i * (W - 26)) / live.total_batches}
                    width={(W - 26) / live.total_batches - 2}
                    height="3"
                    className={i < live.progress ? "on" : ""}
                  />
                ))}
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}

const STATE_TEXT: Record<string, string> = {
  PENDING: "等待",
  SUCCESS: "成功",
  FAILED: "失败",
  SKIPPED: "跳过",
};

export function Timeline(p: ChartProps) {
  const { plan, run } = p;
  const svgRef = useRef<SVGSVGElement>(null);
  // 触摸按住竖线或刻度尺时阻止浏览器平移 / 边缘返回手势；
  // Chrome 不认 SVG 子元素上的 touch-action，只能用非被动监听
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const hold = (e: TouchEvent) => {
      const el = e.target as Element | null;
      if (el?.closest(".cursor, .ruler-hit")) e.preventDefault();
    };
    svg.addEventListener("touchstart", hold, { passive: false });
    return () => svg.removeEventListener("touchstart", hold);
  }, []);
  const dragging = useRef(false);
  const left = 132,
    span = 590,
    rowH = 30,
    top = 28;
  const max =
    Math.max(
      plan?.parallel_ms ?? 4000,
      ...(plan?.tasks.map((t) => (t.end_ms ?? 0) + t.slack_ms) ?? []),
      run ? p.elapsed : 0,
      run?.actual_ms ?? 0,
      1,
    ) * 1.06;
  const x = (v: number) => left + (v / max) * span;
  const byRun = new Map(run?.tasks.map((t) => [t.id, t]) ?? []);
  const step = max > 6000 ? 1000 : 500;
  const ticks = Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step);
  const rows = plan?.tasks ?? [];
  const height = top + rows.length * rowH + 22;
  const focus = p.hover || p.selected;
  const shown = run ? (p.running ? p.elapsed : run.actual_ms) : 0;
  // 两条竖线标签分别朝外侧排布，避免重叠
  const actualRight = !!plan && shown >= plan.parallel_ms;
  const limit = max / 1.06;
  const cursor = p.scrub ?? (run ? shown : 0);
  const moment = p.scrub != null ? statesAt(plan, run, p.scrub) : null;
  const toTime = (clientX: number) => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return 0;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = 0;
    const v = pt.matrixTransform(ctm.inverse());
    return Math.round(Math.min(limit, Math.max(0, ((v.x - left) / span) * max)) / 10) * 10;
  };
  const grab = (e: ReactPointerEvent<SVGElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragging.current = true;
    svgRef.current?.setPointerCapture(e.pointerId);
    p.onScrub(toTime(e.clientX));
  };
  const nudge = (e: KeyboardEvent) => {
    const stepMs = e.shiftKey ? 500 : 100;
    const keys: Record<string, number> = {
      ArrowLeft: cursor - stepMs,
      ArrowRight: cursor + stepMs,
      Home: 0,
      End: limit,
    };
    if (e.key in keys) {
      e.preventDefault();
      p.onScrub(Math.round(Math.min(limit, Math.max(0, keys[e.key]))));
    } else if (e.key === "Escape") {
      e.stopPropagation();
      p.onScrub(null);
    }
  };
  return (
    <svg
      ref={svgRef}
      className={"timeline" + (p.scrub != null ? " scrubbing" : "")}
      viewBox={`0 0 780 ${height}`}
      role="group"
      aria-label="预计与实际执行时间轴"
      onPointerMove={(e) => {
        if (dragging.current) p.onScrub(toTime(e.clientX));
      }}
      onPointerUp={(e) => {
        dragging.current = false;
        svgRef.current?.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => {
        dragging.current = false;
      }}
    >
      <defs>
        <pattern id="wait" width="5" height="5" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <rect width="2" height="5" className="hatch-fill" />
        </pattern>
      </defs>
      {/* 刻度尺：点击跳到该时刻 */}
      <rect className="ruler-hit" x={left - 6} y="0" width={span + 12} height={top - 2} onPointerDown={grab} />
      {ticks.map((v) => (
        <g key={v} className="tick">
          <line x1={x(v)} x2={x(v)} y1={top - 6} y2={height - 18} className={v % 1000 ? "minor" : ""} />
          {v % 1000 === 0 && (
            <text x={x(v)} y={top - 12} textAnchor="middle">
              {(v / 1000).toFixed(0)}s
            </text>
          )}
        </g>
      ))}
      {rows.map((pt, i) => {
        const y = top + i * rowH;
        const t = byRun.get(pt.id);
        const start = t?.actual_start_ms;
        const end = t?.actual_end_ms ?? (t?.status === "RUNNING" ? p.elapsed : null);
        const ps = pt.start_ms ?? pt.es,
          pe = pt.end_ms ?? ps;
        const actual = start != null && end != null ? end - start : null;
        const delta = actual != null && t?.status === "SUCCESS" ? (actual / pt.duration_ms - 1) * 100 : null;
        const st = moment?.get(pt.id);
        const cls = [
          "row",
          st ? "at-" + st.status.toLowerCase() : "",
          pt.is_critical ? "critical" : "",
          p.selected === pt.id ? "selected" : "",
          focus && focus !== pt.id ? "dim" : "",
        ].join(" ");
        return (
          <g
            key={pt.id}
            className={cls}
            data-src={"row:" + pt.id}
            onMouseEnter={() => p.onHover(pt.id)}
            onMouseLeave={() => p.onHover("")}
            onClick={() => p.onSelect(p.selected === pt.id ? "" : pt.id)}
          >
            <rect className="row-bg" x="0" y={y} width="780" height={rowH} />
            <text className="row-id" x="4" y={y + 19}>
              {pt.id}
            </text>
            <text className="row-name" x="30" y={y + 19}>
              {pt.name}
            </text>
            {pt.resource_wait_ms > 0 && !pt.will_skip && (
              <rect
                className="wait-bar"
                x={x(ps - pt.resource_wait_ms)}
                y={y + 7}
                width={(pt.resource_wait_ms / max) * span}
                height="9"
                fill="url(#wait)"
              />
            )}
            {pt.will_skip ? (
              <text className="row-skip" x={Math.min(x(ps) + 4, left + span - 110)} y={y + 15}>
                ↳ 上游失败，预计跳过
              </text>
            ) : (
              <>
                <rect className="est-bar" x={x(ps)} y={y + 7} width={Math.max(2, ((pe - ps) / max) * span)} height="9" />
                {pt.slack_ms > 0 && (
                  <line className="slack" x1={x(pe) + 2} x2={x(pe + pt.slack_ms)} y1={y + 11.5} y2={y + 11.5} />
                )}
              </>
            )}
            {actual != null && start != null && (
              <rect
                className={"act-bar " + (t?.status.toLowerCase() ?? "")}
                x={x(start)}
                y={y + 18}
                width={Math.max(2, (actual / max) * span)}
                height="5"
              />
            )}
            <text
              className={"row-end" + (delta != null && p.onTrace ? " num-link" : "")}
              x="776"
              y={y + 19}
              textAnchor="end"
              onClick={
                delta != null && p.onTrace
                  ? (e) => {
                      e.stopPropagation();
                      p.onTrace!("dev:" + pt.id);
                    }
                  : undefined
              }
            >
              {st
                ? st.status === "RUNNING"
                  ? `${st.stalled ? "卡住" : "执行"} ${Math.floor(st.progress * 100)}%`
                  : STATE_TEXT[st.status]
                : delta != null
                ? `${delta >= 0 ? "+" : ""}${delta.toFixed(1)}%`
                : t?.status === "SKIPPED"
                  ? "跳过"
                  : t?.status === "FAILED"
                    ? "失败"
                    : pt.worker != null
                      ? `W${pt.worker + 1}`
                      : "—"}
            </text>
            <title>{`${pt.id} 预计 ${ms(ps)} → ${ms(pe)}；资源等待 ${ms(pt.resource_wait_ms)}；浮动 ${ms(pt.slack_ms)}`}</title>
          </g>
        );
      })}
      {plan && (
        <g className="finish">
          <line x1={x(plan.parallel_ms)} x2={x(plan.parallel_ms)} y1={top - 4} y2={height - 18} />
          <text
            x={x(plan.parallel_ms) + (run && actualRight ? -4 : 4)}
            y={height - 6}
            textAnchor={run && actualRight ? "end" : "start"}
          >
            预计 {number(plan.parallel_ms)}
          </text>
        </g>
      )}
      {run && (p.running || run.actual_ms > 0) && (
        <g className={"now" + (p.running ? " live" : "")}>
          <line x1={x(shown)} x2={x(shown)} y1={top - 4} y2={height - 18} />
          <text x={x(shown) + (actualRight ? 4 : -4)} y={height - 6} textAnchor={actualRight ? "start" : "end"}>
            {p.running ? "NOW" : "实际"} {number(Math.round(shown))}
          </text>
        </g>
      )}
      {plan && (
        <g
          className={"cursor" + (p.scrub != null ? " on" : run ? " follow" : " idle")}
          transform={`translate(${x(cursor)} 0)`}
          tabIndex={0}
          role="slider"
          aria-label="回放时刻：拖动查看任意时刻各任务状态"
          aria-valuemin={0}
          aria-valuemax={Math.round(limit)}
          aria-valuenow={Math.round(cursor)}
          aria-valuetext={`${number(Math.round(cursor))} 毫秒`}
          onPointerDown={grab}
          onKeyDown={nudge}
        >
          <rect className="cursor-hit" x="-9" y="0" width="18" height={height - 16} />
          <line className="cursor-line" x1="0" x2="0" y1={top - 4} y2={height - 18} />
          <g className="cursor-tag" transform={`translate(${x(cursor) > 700 ? -72 : 0} 0)`}>
            <rect x="0" y="1" width="72" height="17" />
            <text x="6" y="13">
              {p.scrub == null && !run ? "⇠ 拖动回放" : `${number(Math.round(cursor))} ms`}
            </text>
          </g>
        </g>
      )}
    </svg>
  );
}
