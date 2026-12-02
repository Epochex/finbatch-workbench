import { afterEach, beforeEach, expect, it, vi } from "vitest";

class FakeWorker {
  static current: FakeWorker;
  onmessage?: (event: MessageEvent) => void;
  onerror?: (event: ErrorEvent) => void;
  sent: { id: number; path: string }[] = [];
  terminated = false;
  constructor() { FakeWorker.current = this; }
  postMessage(message: { id: number; path: string }) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  reply(message: unknown) { this.onmessage?.({ data: message } as MessageEvent); }
}

beforeEach(() => { vi.resetModules(); vi.stubGlobal("Worker", FakeWorker); });
afterEach(() => { vi.unstubAllGlobals(); });

it("correlates out-of-order requests and preserves cycle errors", async () => {
  const { browserRequest } = await import("./browser");
  const a = browserRequest("/tasks");
  const b = browserRequest("/schedule/evaluate");
  const worker = FakeWorker.current;
  const failure = expect(b).rejects.toMatchObject({ message: "循环依赖", cycle: ["T1", "T6", "T1"] });
  worker.reply({ type: "response", id: worker.sent[1].id, error: { detail: "循环依赖", cycle: ["T1", "T6", "T1"] } });
  worker.reply({ type: "response", id: worker.sent[0].id, data: { tasks: ["T1"] } });
  expect(await a).toEqual({ tasks: ["T1"] });
  await failure;
});

it("ignores canceled replies and unsubscribes only its own run", async () => {
  const { browserRequest, watchBrowserRun } = await import("./browser");
  const abort = new AbortController();
  const request = browserRequest("/runs", "GET", undefined, abort.signal);
  const failure = expect(request).rejects.toMatchObject({ name: "AbortError" });
  const worker = FakeWorker.current;
  abort.abort();
  await failure;
  worker.reply({ type: "response", id: worker.sent[0].id, data: "late" });
  const first = vi.fn(), second = vi.fn();
  const stop = watchBrowserRun("a", first);
  watchBrowserRun("b", second);
  stop();
  worker.reply({ type: "snapshot", run: { id: "a", seq: 2 } });
  worker.reply({ type: "snapshot", run: { id: "b", seq: 3 } });
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledOnce();
});

it("rejects pending requests when a Worker crashes and permits a fresh Worker", async () => {
  const { browserRequest } = await import("./browser");
  const request = browserRequest("/tasks");
  const failure = expect(request).rejects.toThrow("Worker stopped");
  const old = FakeWorker.current;
  old.onerror?.({ message: "Worker stopped" } as ErrorEvent);
  await failure;
  expect(old.terminated).toBe(true);
  const next = browserRequest("/tasks");
  const fresh = FakeWorker.current;
  expect(fresh).not.toBe(old);
  fresh.reply({ type: "response", id: fresh.sent[0].id, data: [] });
  expect(await next).toEqual([]);
});

it("surfaces persistence failures while preserving run ids and final snapshots", async () => {
  const { browserRequest, watchBrowserRun, watchBrowserErrors } = await import("./browser");
  const state = vi.fn(), error = vi.fn();
  const stopError = watchBrowserErrors(error);
  watchBrowserRun("a", state);
  const request = browserRequest("/runs", "POST", {});
  const worker = FakeWorker.current;
  worker.reply({ type: "storage-error", error: { detail: "运行记录保存失败" } });
  worker.reply({ type: "response", id: worker.sent[0].id, data: { run_id: "a" } });
  worker.reply({ type: "snapshot", run: { id: "a", status: "SUCCEEDED", seq: 10 } });
  expect(await request).toEqual({ run_id: "a" });
  expect(error).toHaveBeenCalledWith(expect.objectContaining({ message: "运行记录保存失败" }));
  expect(state).toHaveBeenCalledWith(expect.objectContaining({ status: "SUCCEEDED" }));
  stopError();
});
