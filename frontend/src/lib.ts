import type { Plan, Run, Status, Task } from "./types";
export const number = (value: number) => value.toLocaleString("zh-CN");
export const ms = (value: number) => `${number(Math.round(value))} ms`;
export const money = (cents: number) =>
  new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: "CNY",
    maximumFractionDigits: 2,
  }).format(cents / 100);
export const label: Record<string, string> = {
  PENDING: "等待中",
  RUNNING: "执行中",
  SUCCESS: "成功",
  FAILED: "失败",
  SKIPPED: "已跳过",
  SUCCEEDED: "全部完成",
};
export const symbol: Record<string, string> = {
  PENDING: "○",
  RUNNING: "◉",
  SUCCESS: "✓",
  FAILED: "×",
  SKIPPED: "↳",
};
export function layout(tasks: Task[]): {
  positions: Record<string, { x: number; y: number }>;
  width: number;
  height: number;
} {
  const depth: Record<string, number> = {};
  const visiting = new Set<string>();
  const map = new Map(tasks.map((t) => [t.id, t]));
  function visit(id: string): number {
    if (depth[id] !== undefined) return depth[id];
    if (visiting.has(id)) throw new Error("cycle");
    visiting.add(id);
    const d = Math.max(-1, ...(map.get(id)?.deps || []).map(visit)) + 1;
    visiting.delete(id);
    depth[id] = d;
    return d;
  }
  try {
    tasks.forEach((t) => visit(t.id));
  } catch {
    tasks.forEach((t, i) => {
      depth[t.id] = [0, 1, 1, 2, 2, 3][i] ?? i;
    });
  }
  const max = Math.max(1, ...Object.values(depth));
  const positions: Record<string, { x: number; y: number }> = {};
  // 列距 COL、行距 ROW 都留出明显空隙（节点 150×66），连线与关键路径色带不挤在一起
  const COL = 215,
    ROW = 104,
    NODE_H = 66;
  const tallest = Math.max(
    1,
    ...Array.from({ length: max + 1 }, (_, d) => tasks.filter((t) => depth[t.id] === d).length),
  );
  const height = Math.max(250, tallest * ROW + 40);
  for (let d = 0; d <= max; d++) {
    const group = tasks
      .filter((t) => depth[t.id] === d)
      .sort((a, b) => a.id.localeCompare(b.id));
    group.forEach((t, i) => {
      positions[t.id] = {
        x: 24 + d * COL,
        y: height / 2 - NODE_H / 2 + (i - (group.length - 1) / 2) * ROW,
      };
    });
  }
  return { positions, width: 24 + max * COL + 154, height };
}

export type MomentState = { status: Status; progress: number; stalled?: boolean };

/** 回放：给定时刻 t（逻辑 ms），推算每个任务当时的状态与进度。
 * 有运行记录时用实际时间；否则用预演排期（故障节点在预计终止时刻转为 FAILED，
 * 被熔断的下游在该时刻转为 SKIPPED）。 */
export function statesAt(plan: Plan | null, run: Run | null, t: number): Map<string, MomentState> {
  const out = new Map<string, MomentState>();
  const fault = (run ? run.fault : plan?.fault) ?? null;
  // 故障节点的进度封顶在触发点；TIMEOUT 越过触发点后视为“卡住”
  const faulty = (id: string, elapsed: number, est: number): MomentState | null => {
    if (!fault || fault.task_id !== id) return null;
    const raw = elapsed / Math.max(1, est),
      cap = fault.at / 100;
    return { status: "RUNNING", progress: Math.min(cap, raw), stalled: fault.type === "TIMEOUT" && raw >= cap };
  };
  if (run) {
    const failedEnd = (ids: string[]) =>
      Math.min(
        ...run.tasks
          .filter((x) => x.status === "FAILED" && ids.includes(x.id) && x.actual_end_ms != null)
          .map((x) => x.actual_end_ms!),
      );
    const deps = new Map((run.config_snapshot ?? []).map((x) => [x.id, x.deps]));
    const ancestors = (id: string) => {
      const seen = new Set<string>();
      const walk = (n: string) => (deps.get(n) ?? []).forEach((d) => !seen.has(d) && (seen.add(d), walk(d)));
      walk(id);
      return [...seen];
    };
    for (const x of run.tasks) {
      const s = x.actual_start_ms,
        e = x.actual_end_ms;
      let st: MomentState = { status: "PENDING", progress: 0 };
      if (x.status === "SKIPPED") {
        const at = failedEnd(ancestors(x.id));
        if (Number.isFinite(at) && t >= at) st = { status: "SKIPPED", progress: 0 };
      } else if (s != null && t >= s) {
        if (e != null && t >= e) st = { status: x.status, progress: 1 };
        else {
          const est = plan?.tasks.find((p) => p.id === x.id)?.duration_ms ?? 1;
          st = faulty(x.id, t - s, est) ?? {
            status: "RUNNING",
            progress: Math.min(0.99, (t - s) / Math.max(1, e != null ? e - s : est)),
          };
        }
      }
      out.set(x.id, st);
    }
    return out;
  }
  if (!plan) return out;
  const fail = plan.impact.fail_task;
  const failEnd = plan.tasks.find((x) => x.id === fail)?.end_ms ?? Infinity;
  for (const x of plan.tasks) {
    let st: MomentState = { status: "PENDING", progress: 0 };
    if (x.will_skip) {
      if (t >= failEnd) st = { status: "SKIPPED", progress: 0 };
    } else if (x.start_ms != null && x.end_ms != null && t >= x.start_ms) {
      st =
        t >= x.end_ms
          ? { status: x.id === fail ? "FAILED" : "SUCCESS", progress: 1 }
          : (faulty(x.id, t - x.start_ms, x.duration_ms) ?? {
              status: "RUNNING",
              progress: (t - x.start_ms) / Math.max(1, x.end_ms - x.start_ms),
            });
    }
    out.set(x.id, st);
  }
  return out;
}
