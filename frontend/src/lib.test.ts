import { describe, it, expect } from "vitest";
import { layout, money, statesAt } from "./lib";
import type { Plan, Task } from "./types";
describe("layout and display", () => {
  it("places every dependency to the left of its consumer", () => {
    const tasks: Task[] = [
      { id: "a", name: "a", duration_ms: 1, deps: [], duration_mode: "FIXED" },
      {
        id: "b",
        name: "b",
        duration_ms: 1,
        deps: ["a"],
        duration_mode: "FIXED",
      },
    ];
    const out = layout(tasks);
    expect(out.positions.a.x).toBeLessThan(out.positions.b.x);
  });
  it("keeps every node visible when configuration has a cycle", () => {
    const tasks: Task[] = [
      {
        id: "a",
        name: "a",
        duration_ms: 1,
        deps: ["b"],
        duration_mode: "FIXED",
      },
      {
        id: "b",
        name: "b",
        duration_ms: 1,
        deps: ["a"],
        duration_mode: "FIXED",
      },
    ];
    expect(Object.keys(layout(tasks).positions)).toHaveLength(2);
  });
  it("formats integer cents with exact decimal presentation", () => {
    expect(money(100001)).toContain("1,000.01");
  });
});

describe("statesAt replay", () => {
  const plan = {
    impact: { fail_task: "B", skipped: ["C"], unaffected: ["A"] },
    fault: { task_id: "B", type: "EXCEPTION", label: "程序异常", at: 50 },
    tasks: [
      { id: "A", start_ms: 0, end_ms: 100, duration_ms: 100, will_skip: false },
      { id: "B", start_ms: 100, end_ms: 150, duration_ms: 100, will_skip: false },
      { id: "C", start_ms: null, end_ms: null, duration_ms: 100, will_skip: true },
    ],
  } as unknown as Plan;
  it("walks PENDING → RUNNING → SUCCESS / FAILED / SKIPPED along the dry-run plan", () => {
    const at = (t: number) => Object.fromEntries([...statesAt(plan, null, t)].map(([k, v]) => [k, v.status]));
    expect(at(0)).toEqual({ A: "RUNNING", B: "PENDING", C: "PENDING" });
    expect(at(120)).toEqual({ A: "SUCCESS", B: "RUNNING", C: "PENDING" });
    expect(at(150)).toEqual({ A: "SUCCESS", B: "FAILED", C: "SKIPPED" });
    expect(statesAt(plan, null, 140).get("B")!.progress).toBeCloseTo(0.4);
    // 触发点之后进度不再增长
    expect(statesAt(plan, null, 149).get("B")!.progress).toBeCloseTo(0.49);
    const hang = { ...plan, fault: { ...plan.fault!, type: "TIMEOUT", at: 20 } } as Plan;
    expect(statesAt(hang, null, 140).get("B")).toEqual({ status: "RUNNING", progress: 0.2, stalled: true });
  });
});
