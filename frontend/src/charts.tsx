import { useMemo, useState } from "react";
import { label, layout, ms, symbol } from "./lib";
import type { Workbench } from "./useWorkbench";

export function Graph({
  w,
  hover,
  setHover,
}: {
  w: Workbench;
  hover: string;
  setHover: (id: string) => void;
}) {
  const { viewTasks: tasks, plan, run, cycle } = w;
  const { positions, width, height } = useMemo(() => layout(tasks), [tasks]);
  const byRun = new Map(run?.tasks.map((t) => [t.id, t]) ?? []);
  const byPlan = new Map(plan?.tasks.map((t) => [t.id, t]) ?? []);
  const [from, setFrom] = useState("");
  const [selected, setSelected] = useState("");
  const highlight = new Set<string>();
  if (hover) {
    const ancestors = new Set([hover]),
      descendants = new Set([hover]);
    for (let i = 0; i < tasks.length; i++)
      for (const t of tasks) {
        if (ancestors.has(t.id)) t.deps.forEach((p) => ancestors.add(p));
        if (t.deps.some((p) => descendants.has(p))) descendants.add(t.id);
      }
    for (const id of [...ancestors, ...descendants]) highlight.add(id);
  }
  return (
    <div className="graph-wrap">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="任务依赖拓扑图"
      >
        <defs>
          <pattern
            id="dots"
            width="16"
            height="16"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="1" cy="1" r=".7" fill="#b6b6bd" />
          </pattern>
          <marker
            id="arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M0 0L10 5 0 10" fill="none" stroke="context-stroke" />
          </marker>
          <pattern
            id="skip"
            width="5"
            height="5"
            patternTransform="rotate(45)"
            patternUnits="userSpaceOnUse"
          >
            <line x1="0" x2="0" y2="5" stroke="#8a8a90" />
          </pattern>
        </defs>
        <rect width={width} height={height} fill="url(#dots)" />
        {tasks.flatMap((t) =>
          t.deps.map((p) => {
            const a = positions[p],
              b = positions[t.id];
            if (!a || !b) return null;
            const critical = plan?.critical_path.some(
              (id, i) => id === p && plan.critical_path[i + 1] === t.id,
            );
            const cyclic = cycle.some(
              (id, i) => id === p && cycle[i + 1] === t.id,
            );
            const reverse = b.x <= a.x;
            const d = reverse
              ? `M${a.x + 132} ${a.y + 30}C${a.x + 190} ${a.y + 120},${b.x - 65} ${b.y + 120},${b.x} ${b.y + 30}`
              : `M${a.x + 132} ${a.y + 30}C${a.x + 156} ${a.y + 30},${b.x - 24} ${b.y + 30},${b.x} ${b.y + 30}`;
            return (
              <path
                key={p + t.id}
                d={d}
                className={`edge ${cyclic ? "cycle" : critical ? "critical" : ""}`}
                markerEnd="url(#arrow)"
                style={{ opacity: hover && !highlight.has(t.id) ? 0.2 : 1 }}
              />
            );
          }),
        )}
        {tasks.map((t) => {
          const p = positions[t.id],
            s = byRun.get(t.id),
            pt = byPlan.get(t.id);
          const status = s?.status ?? "PENDING";
          const skipped = status === "SKIPPED" || (!run && pt?.will_skip);
          return (
            <g
              key={t.id}
              className={`node ${status.toLowerCase()} ${pt?.is_critical ? "cp" : ""} ${cycle.includes(t.id) ? "cycle" : ""}`}
              transform={`translate(${p.x},${p.y})`}
              tabIndex={0}
              role="button"
              aria-label={`${t.id} ${t.name} ${label[status]}`}
              onMouseEnter={() => setHover(t.id)}
              onMouseLeave={() => setHover("")}
              onFocus={() => setHover(t.id)}
              onBlur={() => setHover("")}
              onClick={() => {
                setSelected(t.id);
                setHover(t.id);
                if (t.id === "T4")
                  document
                    .getElementById("risk")
                    ?.scrollIntoView({
                      behavior: window.matchMedia(
                        "(prefers-reduced-motion: reduce)",
                      ).matches
                        ? "auto"
                        : "smooth",
                      block: "nearest",
                    });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setSelected(t.id);
                  setHover(t.id);
                }
                if (e.key === "Escape") {
                  setSelected("");
                  setHover("");
                }
              }}
              style={{
                opacity:
                  hover && !highlight.has(t.id) ? 0.25 : skipped ? 0.5 : 1,
              }}
            >
              <rect className="node-bg" width="132" height="70" />
              {skipped && (
                <rect width="132" height="70" fill="url(#skip)" opacity=".16" />
              )}
              <text className="node-id" x="10" y="19">
                {t.id}
              </text>
              <text x="120" y="19" textAnchor="end" className="node-symbol">
                {symbol[status]}
              </text>
              <text x="10" y="36" className="node-name">
                {t.name}
              </text>
              <line
                x1="10"
                x2="122"
                y1="44"
                y2="44"
                stroke="currentColor"
                opacity=".2"
              />
              <text x="10" y="59" className="node-time">
                {ms(pt?.duration_ms ?? t.duration_ms)}
              </text>
              <text x="122" y="59" textAnchor="end" className="node-state">
                {status === "RUNNING" && t.id === "T4"
                  ? `${s?.progress}/${s?.total_batches}`
                  : label[status]}
              </text>
              <title>
                {s?.error ??
                  (pt?.will_skip
                    ? "上游失败后跳过"
                    : `${t.id}：浮动 ${pt?.slack_ms ?? 0} ms`)}
              </title>
            </g>
          );
        })}
      </svg>
      <div className="graph-footer">
        <span>依赖方向 →</span>
        <span>点击节点查看 / 关键路径加粗</span>
      </div>
      {!w.running && !w.historical && (
        <div className="connect-control">
          <button
            className={from ? "armed" : ""}
            onClick={() => setFrom(from ? "" : selected || "T6")}
          >
            {from ? `连线源 ${from} · 取消` : "＋ 新建依赖"}
          </button>
          {from && (
            <div className="connect-options">
              {tasks
                .filter((t) => t.id !== from)
                .map((t) => (
                  <button
                    key={t.id}
                    onClick={() => {
                      if (!t.deps.includes(from))
                        w.edit(t.id, { deps: [...t.deps, from] });
                      setFrom("");
                    }}
                  >
                    {from} → {t.id}
                  </button>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function Timeline({
  w,
  hover,
  setHover,
}: {
  w: Workbench;
  hover: string;
  setHover: (id: string) => void;
}) {
  const { plan, run } = w;
  const max =
    Math.max(
      plan?.parallel_ms ?? 4000,
      ...(plan?.tasks.map((t) => (t.end_ms ?? 0) + t.slack_ms) ?? []),
      run ? w.elapsed : 0,
      1,
    ) * 1.08;
  const x = (value: number) => 112 + (value / max) * 620;
  const runById = new Map(run?.tasks.map((t) => [t.id, t]) ?? []);
  return (
    <div className="timeline">
      <svg viewBox="0 0 790 292" role="img" aria-label="预计与实际执行甘特图">
        <defs>
          <pattern
            id="waiting"
            width="5"
            height="5"
            patternTransform="rotate(45)"
            patternUnits="userSpaceOnUse"
          >
            <line x1="0" y1="0" x2="0" y2="5" stroke="#777" strokeWidth="1" />
          </pattern>
        </defs>
        {[0, 1, 2, 3, 4].map((i) => (
          <g key={i}>
            <line
              x1={x((max * i) / 4)}
              x2={x((max * i) / 4)}
              y1="30"
              y2="269"
              className="gridline"
            />
            <text x={x((max * i) / 4)} y="18" className="axis">
              {((max * i) / 4000).toFixed(1)} s
            </text>
          </g>
        ))}
        {plan?.tasks.map((pt, i) => {
          const y = 44 + i * 36,
            t = runById.get(pt.id),
            start = t?.actual_start_ms,
            end =
              t?.actual_end_ms ?? (t?.status === "RUNNING" ? w.elapsed : null);
          const predictedStart = pt.start_ms ?? pt.es,
            predictedEnd = pt.end_ms ?? predictedStart;
          return (
            <g
              key={pt.id}
              className={
                hover === pt.id ? "timeline-row active" : "timeline-row"
              }
              onMouseEnter={() => setHover(pt.id)}
              onMouseLeave={() => setHover("")}
            >
              <rect
                x="0"
                y={y - 9}
                width="790"
                height="34"
                className="row-bg"
              />
              <text x="0" y={y + 6} className="row-name">
                {pt.id}
              </text>
              <text x="31" y={y + 6} className="row-label">
                {pt.name.slice(0, 4)}
              </text>
              {pt.resource_wait_ms > 0 && (
                <rect
                  x={x(predictedStart - pt.resource_wait_ms)}
                  y={y - 3}
                  width={(pt.resource_wait_ms / max) * 620}
                  height="8"
                  fill="url(#waiting)"
                />
              )}
              {!pt.will_skip && (
                <>
                  <rect
                    className="estimated-bar"
                    x={x(predictedStart)}
                    y={y - 3}
                    width={Math.max(
                      1,
                      ((predictedEnd - predictedStart) / max) * 620,
                    )}
                    height="8"
                  />
                  {pt.slack_ms > 0 && (
                    <line
                      x1={x(predictedEnd)}
                      x2={x(predictedEnd + pt.slack_ms)}
                      y1={y + 1}
                      y2={y + 1}
                      className="slack-line"
                    />
                  )}
                </>
              )}
              {start != null && end != null && (
                <rect
                  className={`actual-bar ${t?.status.toLowerCase()}`}
                  x={x(start)}
                  y={y + 9}
                  width={Math.max(1, ((end - start) / max) * 620)}
                  height="8"
                />
              )}
              <text x="785" y={y + 8} textAnchor="end" className="row-end">
                {t?.actual_end_ms != null && start != null
                  ? `${((end! - start) / pt.duration_ms) * 100 - 100 >= 0 ? "+" : ""}${(((end! - start) / pt.duration_ms) * 100 - 100).toFixed(1)}%`
                  : pt.will_skip
                    ? "跳过"
                    : `W${(pt.worker ?? 0) + 1}`}
              </text>
              <title>{`${pt.id} 预计 ${predictedStart}–${predictedEnd} ms / 资源等待 ${pt.resource_wait_ms} ms / 浮动 ${pt.slack_ms} ms`}</title>
            </g>
          );
        })}
        {w.running && (
          <>
            <line
              className="now-line"
              x1={x(w.elapsed)}
              x2={x(w.elapsed)}
              y1="25"
              y2="270"
            />
            <text x={x(w.elapsed) + 3} y="286" className="axis">
              NOW
            </text>
          </>
        )}
      </svg>
      <div className="chart-legend">
        <span>
          <i className="ghost" />
          预估
        </span>
        <span>
          <i className="solid" />
          实际
        </span>
        <span>
          <i className="hatch" />
          资源等待
        </span>
        <span>
          <i className="slack" />
          浮动
        </span>
      </div>
    </div>
  );
}
