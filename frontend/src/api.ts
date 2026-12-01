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
  const response = await fetch(`/api${path}`, {
    method,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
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
