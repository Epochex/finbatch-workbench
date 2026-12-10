export const WORKSPACES = [1, 2, 3] as const;
export type WorkspaceId = typeof WORKSPACES[number];

export function parseWorkspace(search: string): WorkspaceId {
  const values = new URLSearchParams(search).getAll("workspace");
  if (!values.length) return 1;
  if (values.length !== 1 || !/^[123]$/.test(values[0]))
    throw new Error("演示空间编号须为 1、2 或 3");
  return Number(values[0]) as WorkspaceId;
}

export function currentWorkspace(): WorkspaceId {
  const saved = readSession("finbatch-workspace");
  return saved === null ? selected : parseWorkspace("?workspace=" + encodeURIComponent(saved));
}

let selected: WorkspaceId = 1;
export function readSession(key: string): string | null {
  try { return sessionStorage.getItem(key); } catch { return null; }
}
export function writeSession(key: string, value: string): void {
  try { sessionStorage.setItem(key, value); } catch { /* Memory retains this document's selection. */ }
}
export function selectWorkspace(workspace: WorkspaceId): void {
  selected = workspace;
  writeSession("finbatch-workspace", String(workspace));
}

export function workspaceApiPath(path: string, workspace = currentWorkspace()): string {
  const url = new URL(path, "http://workspace.invalid");
  url.searchParams.set("workspace", String(workspace));
  return url.pathname + url.search;
}

export function entryUrl(href = location.href): string {
  const url = new URL(href);
  url.search = "";
  url.hash = "";
  return url.href;
}

export function normalizeEntry(): void {
  if (location.search || location.hash)
    history.replaceState(history.state, "", entryUrl());
}

export function workspaceDatabase(workspace: WorkspaceId): string {
  // Keep the first space's existing browser archive intact.
  return workspace === 1 ? "finbatch-python-v1" : `finbatch-python-v1-space-${workspace}`;
}
