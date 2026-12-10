import { workspaceApiPath } from "./workspace";
import { ensureWorkspace, sessionHeaders } from "./session";

export class ApiError extends Error {
  cycle: string[];
  constructor(message: string, cycle: string[] = []) {
    super(message);
    this.cycle = cycle;
  }
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  await ensureWorkspace();
  signal?.throwIfAborted();
  if (import.meta.env.VITE_RUNTIME === "browser") {
    const { browserRequest } = await import("./runtime/browser");
    try {
      return await browserRequest<T>(path, method, body, signal);
    } catch (error) {
      if (error instanceof Error && "cycle" in error)
        throw new ApiError(error.message, (error as Error & { cycle: string[] }).cycle);
      throw error;
    }
  }
  const response = await fetch(workspaceApiPath(`/api${path}`), {
    method,
    headers: body === undefined ? sessionHeaders() : { ...sessionHeaders(), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await response.json();
  if (!response.ok)
    throw new ApiError(
      data.detail || data.title || `HTTP ${response.status}`,
      data.cycle || [],
    );
  return data as T;
}
