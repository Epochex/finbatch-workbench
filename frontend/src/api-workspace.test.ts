import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api";
import { subscribeRun } from "./stream";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("routes filtered API reads and writes to the page's workspace", async () => {
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("sessionStorage", { getItem: () => "3" });
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  await api("/runs/r1/risk-hits?rule=R2&level=HIGH", "POST", { max_workers: 2 }, signal);
  expect(fetch).toHaveBeenCalledWith("/api/runs/r1/risk-hits?rule=R2&level=HIGH&workspace=3", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: '{"max_workers":2}', signal,
  });
});

it("rejects an invalid stored workspace before sending a request", async () => {
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("sessionStorage", { getItem: () => "4" });
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetch);
  await expect(api("/dataset/summary")).rejects.toThrow("演示空间");
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps SSE and fallback snapshot reads in the same workspace", async () => {
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("sessionStorage", { getItem: () => "2" });
  let streamUrl = "";
  const close = vi.fn();
  class Source {
    constructor(url: string) { streamUrl = url; }
    close = close;
    addEventListener = vi.fn();
  }
  vi.stubGlobal("EventSource", Source);
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "r1", seq: 0, status: "RUNNING" }) });
  vi.stubGlobal("fetch", fetch);
  const stop = subscribeRun("r1", { receive: vi.fn(), state: vi.fn(), complete: vi.fn(), error: vi.fn() });
  try {
    await Promise.resolve();
    expect(streamUrl).toBe("/api/runs/r1/events?workspace=2");
    expect(fetch.mock.calls[0][0]).toBe("/api/runs/r1?workspace=2");
  } finally { stop(); }
  expect(close).toHaveBeenCalledOnce();
});
