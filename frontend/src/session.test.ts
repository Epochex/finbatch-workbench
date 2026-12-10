import { afterEach, beforeEach, expect, it, vi } from "vitest";

let saved: Map<string, string>;
let owned: Set<string>;
let hide: ((event: { persisted: boolean }) => void)[];
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers();
  saved = new Map(); owned = new Set(); hide = [];
  vi.stubGlobal("window", { addEventListener: (name: string, fn: typeof hide[number]) => { if (name === "pagehide") hide.push(fn); } });
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
  vi.stubGlobal("navigator", { locks: { request: vi.fn(async (name: string, _options: unknown, callback: (lock: object | null) => Promise<void>) => {
    if (owned.has(name)) return callback(null);
    owned.add(name);
    try { await callback({ name }); } finally { owned.delete(name); }
  }) } });
});
afterEach(async () => {
  hide.forEach((fn) => fn({ persisted: false }));
  await Promise.resolve(); await Promise.resolve();
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
});

it("claims once for parallel requests and sends the same generation on HTTP and SSE", async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ workspace: 2, ttl_seconds: 180 }) });
  vi.stubGlobal("fetch", fetch);
  const session = await import("./session");
  await Promise.all([session.ensureWorkspace(), session.ensureWorkspace(), session.ensureWorkspace()]);
  expect(fetch).toHaveBeenCalledTimes(1);
  const claim = JSON.parse(fetch.mock.calls[0][1].body);
  expect(claim.generation).toBe(1);
  expect(claim.session_id).toMatch(/^[a-f0-9-]{36}$/);
  expect(session.sessionHeaders()).toEqual({ "X-FinBatch-Session": claim.session_id, "X-FinBatch-Generation": "1" });
  expect(session.workspaceEventPath("/api/runs/r/events")).toBe(`/api/runs/r/events?workspace=2&session_id=${claim.session_id}&generation=1`);
  await vi.advanceTimersByTimeAsync(20000);
  expect(fetch.mock.calls[1][0]).toBe("/api/workspaces/session/heartbeat");
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(claim);
  hide.forEach((fn) => fn({ persisted: false }));
  expect(fetch.mock.calls[2][0]).toBe("/api/workspaces/session/release");
  expect(fetch.mock.calls[2][1].keepalive).toBe(true);
});

it("keeps the session identity but advances generation after reload", async () => {
  saved.set("finbatch-session", "2ed70b8d-f5b0-4707-b820-a6e18a9ef1c4");
  saved.set("finbatch-generation", "7");
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ workspace: 3, ttl_seconds: 180 }) });
  vi.stubGlobal("fetch", fetch);
  await (await import("./session")).ensureWorkspace();
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ session_id: saved.get("finbatch-session"), generation: 8 });
});

it("gives a duplicated tab a new session identity", async () => {
  const old = "2ed70b8d-f5b0-4707-b820-a6e18a9ef1c4";
  saved.set("finbatch-session", old); saved.set("finbatch-generation", "7");
  owned.add(`finbatch-tab-session-${old}`);
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ workspace: 2, ttl_seconds: 180 }) });
  vi.stubGlobal("fetch", fetch);
  await (await import("./session")).ensureWorkspace();
  const claim = JSON.parse(fetch.mock.calls[0][1].body);
  expect(claim.session_id).not.toBe(old); expect(claim.generation).toBe(1);
});

it("automatically selects a free browser space while retaining the preferred archive", async () => {
  vi.stubEnv("VITE_RUNTIME", "browser");
  saved.set("finbatch-workspace", "2");
  const session = await import("./session");
  await session.ensureWorkspace();
  expect(saved.get("finbatch-workspace")).toBe("2");
  expect(owned.has("finbatch-demo-client-space-2")).toBe(true);
  hide.forEach((fn) => fn({ persisted: true }));
  expect(owned.has("finbatch-demo-client-space-2")).toBe(true);
});

it("allocates another browser space when a copied tab's preferred space is busy", async () => {
  vi.stubEnv("VITE_RUNTIME", "browser");
  saved.set("finbatch-workspace", "2"); owned.add("finbatch-demo-client-space-2");
  await (await import("./session")).ensureWorkspace();
  expect(saved.get("finbatch-workspace")).toBe("1");
});

it("reports capacity without sharing a busy browser space", async () => {
  vi.stubEnv("VITE_RUNTIME", "browser");
  for (const id of [1, 2, 3]) owned.add(`finbatch-demo-client-space-${id}`);
  const session = await import("./session");
  const waiting = expect(session.ensureWorkspace()).rejects.toThrow("三个演示会话正在使用");
  await vi.advanceTimersByTimeAsync(2000);
  await waiting;
});

it("records heartbeat failure and prevents later requests using a lost lease", async () => {
  const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ workspace: 1, ttl_seconds: 180 }) })
    .mockResolvedValue({ ok: false, json: async () => ({ detail: "演示会话已过期，请刷新页面" }) });
  vi.stubGlobal("fetch", fetch);
  const session = await import("./session");
  await session.ensureWorkspace();
  await vi.advanceTimersByTimeAsync(20000);
  await expect(session.ensureWorkspace()).rejects.toThrow("演示会话已过期");
});
