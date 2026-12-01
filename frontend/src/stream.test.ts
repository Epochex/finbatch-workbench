import { afterEach, describe, it, expect, vi } from "vitest";
import { subscribeRun } from "./stream";
import type { Run } from "./types";

class FakeSource {
  static instances: FakeSource[] = [];
  handlers = new Map<string, ((e: MessageEvent) => void)[]>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeSource.instances.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) || []), fn]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    for (const fn of this.handlers.get(type) || [])
      fn({ data: JSON.stringify(data) } as MessageEvent);
  }
}
const snapshot = (seq: number, status = "RUNNING") =>
  ({ id: "abc", seq, status, actual_ms: 12, tasks: [] }) as unknown as Run;
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSource.instances = [];
});
function setup() {
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => snapshot(1) }),
  );
  const receive = vi.fn(),
    state = vi.fn(),
    complete = vi.fn(),
    error = vi.fn();
  const close = subscribeRun("abc", { receive, state, complete, error });
  return {
    receive,
    state,
    complete,
    error,
    close,
    source: FakeSource.instances[0],
  };
}
describe("durable run stream", () => {
  it("ignores stale snapshots and closes the source at terminal state", async () => {
    const s = setup();
    await Promise.resolve();
    await Promise.resolve();
    s.source.emit("task.updated", snapshot(3));
    s.source.emit("snapshot", snapshot(2));
    s.source.emit("run.completed", snapshot(4, "SUCCEEDED"));
    expect(s.receive.mock.calls.map((c) => c[0].seq)).not.toContain(2);
    expect(s.receive.mock.calls.at(-1)?.[0].status).toBe("SUCCEEDED");
    expect(s.source.closed).toBe(true);
    expect(s.complete).toHaveBeenCalledTimes(1);
    s.close();
  });
  it("starts polling after three consecutive transport errors", async () => {
    vi.useFakeTimers();
    const s = setup();
    await vi.advanceTimersByTimeAsync(0);
    s.source.onerror?.();
    s.source.onopen?.();
    s.source.onerror?.();
    s.source.onerror?.();
    expect(s.source.closed).toBe(true);
    expect(s.state).toHaveBeenCalledWith("POLLING");
    await vi.advanceTimersByTimeAsync(1100);
    expect(fetch).toHaveBeenCalledTimes(4);
    s.close();
    const count = vi.mocked(fetch).mock.calls.length;
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetch).toHaveBeenCalledTimes(count);
  });
  it("disposes all delivery when a different history run is selected", () => {
    const s = setup();
    s.close();
    s.source.emit("run.completed", snapshot(5, "FAILED"));
    expect(s.receive).not.toHaveBeenCalled();
    expect(s.complete).not.toHaveBeenCalled();
  });
});
