import pythonFiles from "./python.generated.json";
import { parseWorkspace, workspaceDatabase } from "../workspace";

const PYODIDE_URL = new URL(import.meta.env.BASE_URL + "runtime/pyodide/pyodide.mjs", self.location.href).href;
const workspace = parseWorkspace(self.location.search);
const DB_NAME = workspaceDatabase(workspace);
const DB_PATH = "/finbatch.db";
type PyBytes = { toJs(): Uint8Array; destroy(): void };
type Python = {
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: string | Uint8Array): void };
  globals: { set(name: string, value: unknown): void };
  runPython(code: string): unknown;
  runPythonAsync(code: string): Promise<unknown>;
};
type Message = { id: number; path: string; method: string; body?: unknown; disconnect?: boolean };
type Port = {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent<Message>) => void) | null;
  start?(): void;
  close?(): void;
};
const scope = globalThis as unknown as Port & { onconnect?: (event: MessageEvent & { ports: MessagePort[] }) => void };
const clients = new Set<Port>();
const broadcast = (message: unknown) => clients.forEach((port) => port.postMessage(message));
let python: Python;
let database: IDBDatabase;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving = Promise.resolve();

async function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("database");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function restoreDatabase(): Promise<ArrayBuffer | undefined> {
  return new Promise((resolve, reject) => {
    const request = database.transaction("database").objectStore("database").get("sqlite");
    request.onsuccess = () => resolve(request.result as ArrayBuffer | undefined);
    request.onerror = () => reject(request.error);
  });
}
function saveDatabase(): Promise<void> {
  clearTimeout(saveTimer);
  const save = async () => {
    const proxy = python.runPython("runtime.repository.conn.serialize()") as PyBytes;
    const bytes = proxy.toJs().slice();
    proxy.destroy();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("database", "readwrite");
      transaction.objectStore("database").put(bytes.buffer, "sqlite");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error("浏览器记录保存中断"));
    });
  };
  saving = saving.then(save, save);
  return saving;
}
async function emitState(json: string) {
  const run = JSON.parse(json) as { status: string };
  if (run.status !== "RUNNING") await saveDatabase().catch(reportPersistenceError);
  else {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      void saveDatabase().catch(reportPersistenceError);
    }, 250);
  }
  broadcast({ type: "snapshot", run });
}
function reportPersistenceError(error: unknown) {
  broadcast({ type: "storage-error", error: { detail: "运行记录保存失败：" + String(error) } });
}
async function initializeRuntime() {
  database = await openDatabase();
  const [module, saved] = await Promise.all([
    import(/* @vite-ignore */ PYODIDE_URL) as Promise<{ loadPyodide(): Promise<Python> }>,
    restoreDatabase(),
  ]);
  python = await module.loadPyodide();
  for (const [path, source] of Object.entries(pythonFiles)) {
    python.FS.mkdirTree("/python/" + path.slice(0, path.lastIndexOf("/")));
    python.FS.writeFile("/python/" + path, source);
  }
  if (saved) python.FS.writeFile(DB_PATH, new Uint8Array(saved));
  python.globals.set("emit_state", (json: string) => {
    // Let the Python transaction finish before serializing its committed state.
    queueMicrotask(() => void emitState(json).catch(reportPersistenceError));
  });
  python.runPython(`
import sys
sys.path.insert(0, '/python')
from app.browser import BrowserRuntime
runtime = BrowserRuntime('${DB_PATH}', emit_state)
  `);
  await saveDatabase();
}
async function initialize() {
  // A shared VM serves all tabs. The lock also excludes older builds and
  // dedicated-Worker fallbacks from opening a second writable SQLite copy.
  return new Promise<void>((resolve, reject) => {
    void navigator.locks.request(DB_NAME, { ifAvailable: true }, async (lock) => {
      if (!lock) {
        reject(new Error(`空间 ${workspace} 已由另一个工作台版本打开，请关闭该空间的旧页面后刷新，或选择其他空间`));
        return;
      }
      try {
        await initializeRuntime();
        resolve();
        await new Promise(() => {});
      } catch (error) { reject(error); }
    }).catch(reject);
  });
}
const ready = initialize();
// Handled per request below; prevent an unhandled rejection before the first request.
void ready.catch(() => undefined);
let requests = Promise.resolve();
function receive(message: Message, port: Port) {
  if (message.disconnect) { clients.delete(port); port.close?.(); return; }
  requests = requests.then(async () => {
    try {
      await ready;
      python.globals.set("request_payload", JSON.stringify(message));
      const json = await python.runPythonAsync("await runtime.request_json(request_payload)");
      const result = JSON.parse(String(json)) as { data?: unknown; error?: unknown };
      if (!result.error && message.method !== "GET" && message.path !== "/schedule/evaluate")
        await saveDatabase().catch(reportPersistenceError);
      port.postMessage({ type: "response", id: message.id, ...result });
    } catch (error) {
      port.postMessage({ type: "response", id: message.id, error: { detail: String(error), status: 500 } });
    }
  });
}
function connect(port: Port) {
  clients.add(port);
  port.onmessage = (event) => receive(event.data, port);
  port.start?.();
}
if ("onconnect" in globalThis) scope.onconnect = (event) => connect(event.ports[0]);
else connect(scope);
