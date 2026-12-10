import type { Run } from "../types";
import { currentWorkspace } from "../workspace";
import workerUrl from "./browser.worker.ts?worker&url";

type RuntimeError = Error & { cycle: string[] };
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; cleanup: () => void };
type Callback = (run: Run) => void;
let worker: Worker | MessagePort | undefined;
let terminate = () => {};
let sequence = 0;
const pending = new Map<number, Pending>();
const listeners = new Map<string, Set<Callback>>();
const errorListeners = new Set<(error: Error) => void>();

function getWorker(): Worker | MessagePort {
  if (worker) return worker;
  const crash = (event: ErrorEvent) => {
    const error = new Error(event.message || "Python 运行时载入失败，请刷新重试");
    for (const request of pending.values()) { request.cleanup(); request.reject(error); }
    pending.clear();
    errorListeners.forEach((listener) => listener(error));
    terminate();
    worker = undefined;
  };
  const workspace = currentWorkspace();
  const url = new URL(workerUrl, import.meta.url);
  url.searchParams.set("workspace", String(workspace));
  if (typeof SharedWorker !== "undefined") {
    const shared = new SharedWorker(url, { type: "module", name: `finbatch-python-space-${workspace}` });
    shared.onerror = crash;
    worker = shared.port;
    terminate = () => shared.port.close();
    shared.port.start();
  } else {
    const dedicated = new Worker(url, { type: "module" });
    dedicated.onerror = crash;
    worker = dedicated;
    terminate = () => dedicated.terminate();
  }
  const current = worker;
  if (typeof window !== "undefined") window.addEventListener("pagehide", (event) => {
    if (!event.persisted) { current.postMessage({ disconnect: true }); terminate(); }
  }, { once: true });
  worker.onmessage = (event: MessageEvent<{
    type: string; id?: number; data?: unknown; run?: Run; error?: { detail: string; cycle?: string[] };
  }>) => {
    const message = event.data;
    if (message.type === "snapshot" && message.run) {
      const run = message.run;
      listeners.get(run.id)?.forEach((listener) => listener(run));
      return;
    }
    if (message.type === "storage-error") {
      const error = new Error(message.error?.detail ?? "运行记录保存失败");
      errorListeners.forEach((listener) => listener(error));
      return;
    }
    const request = pending.get(message.id ?? -1);
    if (!request) return;
    pending.delete(message.id!);
    request.cleanup();
    if (message.error) {
      const error = new Error(message.error.detail) as RuntimeError;
      error.cycle = message.error.cycle ?? [];
      request.reject(error);
    } else request.resolve(message.data);
  };
  return worker;
}

export function watchBrowserErrors(listener: (error: Error) => void): () => void {
  errorListeners.add(listener);
  return () => { errorListeners.delete(listener); };
}

export function browserRequest<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(new DOMException("请求已取消", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const current = getWorker();
    const id = ++sequence;
    const abort = () => {
      pending.delete(id);
      reject(new DOMException("请求已取消", "AbortError"));
    };
    pending.set(id, {
      resolve: (value) => resolve(value as T), reject,
      cleanup: () => signal?.removeEventListener("abort", abort),
    });
    signal?.addEventListener("abort", abort, { once: true });
    current.postMessage({ id, path, method, body });
  });
}

export function watchBrowserRun(id: string, receive: Callback): () => void {
  const callbacks = listeners.get(id) ?? new Set<Callback>();
  callbacks.add(receive);
  listeners.set(id, callbacks);
  return () => {
    callbacks.delete(receive);
    if (!callbacks.size) listeners.delete(id);
  };
}
