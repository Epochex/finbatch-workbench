import { currentWorkspace, readSession, selectWorkspace, WORKSPACES, workspaceApiPath, writeSession } from "./workspace";

type Proof = { session_id: string; generation: number };
let ready: Promise<void> | undefined;
let proof: Proof | undefined;
let lost: Error | undefined;
const releases: (() => void)[] = [];

// A document owns its locks until navigation. Storage alone cannot distinguish a duplicated tab.
async function hold(name: string): Promise<boolean> {
  if (!navigator.locks) throw new Error("浏览器未提供会话锁，请使用新版浏览器");
  return new Promise<boolean>((resolve, reject) => {
    void navigator.locks.request(name, { ifAvailable: true }, async (lock) => {
      if (!lock) { resolve(false); return; }
      await new Promise<void>((release) => { releases.push(release); resolve(true); });
    }).catch(reject);
  });
}

async function lifecycle(action: "" | "/heartbeat" | "/release", keepalive = false) {
  const response = await fetch("/api/workspaces/session" + action, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(proof), keepalive,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.detail || "演示会话已结束，请刷新页面");
  return data as { workspace: number; ttl_seconds: number };
}

async function initialize(): Promise<void> {
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  if (import.meta.env.VITE_RUNTIME === "browser") {
    const preferred = currentWorkspace();
    const order = [preferred, ...WORKSPACES.filter((id) => id !== preferred)];
    let assigned = false;
    // A reload can briefly overlap the old document's pagehide.
    for (let attempt = 0; attempt < 5 && !assigned; attempt++) {
      for (const id of order) {
        if (await hold(`finbatch-demo-client-space-${id}`)) {
          selectWorkspace(id); assigned = true; break;
        }
      }
      if (!assigned && attempt < 4) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (!assigned) throw new Error("三个演示会话正在使用，请关闭一个标签页后刷新");
  } else {
    let id = readSession("finbatch-session") || crypto.randomUUID();
    if (!navigator.locks || !await hold(`finbatch-tab-session-${id}`)) {
      id = crypto.randomUUID();
      writeSession("finbatch-generation", "0");
      if (navigator.locks) await hold(`finbatch-tab-session-${id}`);
    }
    const previous = Number(readSession("finbatch-generation") || 0);
    const generation = Number.isSafeInteger(previous) && previous >= 0 ? previous + 1 : 1;
    proof = { session_id: id, generation };
    writeSession("finbatch-session", id);
    writeSession("finbatch-generation", String(generation));
    const lease = await lifecycle("");
    if (!WORKSPACES.includes(lease.workspace as 1 | 2 | 3)) throw new Error("演示会话分配失败，请刷新页面");
    selectWorkspace(lease.workspace as 1 | 2 | 3);
    heartbeat = setInterval(() => {
      void lifecycle("/heartbeat").catch((error: unknown) => {
        lost = error instanceof Error ? error : new Error("演示会话连接已断开，请刷新页面");
        clearInterval(heartbeat);
      });
    }, 20000);
  }
  let closed = false;
  window.addEventListener("pagehide", (event) => {
    if (event.persisted || closed) return;
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    if (proof) void lifecycle("/release", true).catch(() => {});
    releases.splice(0).forEach((release) => release());
  });
}

export async function ensureWorkspace(): Promise<void> {
  if (typeof window === "undefined") return;
  ready ??= initialize().catch((error: unknown) => {
    releases.splice(0).forEach((release) => release());
    throw error;
  });
  await ready;
  if (lost) throw lost;
}

export function sessionHeaders(): Record<string, string> | undefined {
  return proof ? { "X-FinBatch-Session": proof.session_id, "X-FinBatch-Generation": String(proof.generation) } : undefined;
}

export function workspaceEventPath(path: string): string {
  const url = new URL(workspaceApiPath(path), "http://workspace.invalid");
  if (proof) {
    url.searchParams.set("session_id", proof.session_id);
    url.searchParams.set("generation", String(proof.generation));
  }
  return url.pathname + url.search;
}
