import { describe, it, expect } from "vitest";
import { layout, money } from "./lib";
import type { Task } from "./types";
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
