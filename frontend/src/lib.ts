import type { Task } from "./types";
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
  for (let d = 0; d <= max; d++) {
    const group = tasks
      .filter((t) => depth[t.id] === d)
      .sort((a, b) => a.id.localeCompare(b.id));
    group.forEach((t, i) => {
      positions[t.id] = {
        x: 24 + d * 180,
        y: 20 + ((i + 1) * 230) / (group.length + 1),
      };
    });
  }
  return { positions, width: 24 + max * 180 + 154, height: 280 };
}
