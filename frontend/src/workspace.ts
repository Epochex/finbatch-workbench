export const WORKSPACES = [1, 2, 3] as const;
export type WorkspaceId = typeof WORKSPACES[number];

export function parseWorkspace(search: string): WorkspaceId {
  const values = new URLSearchParams(search).getAll("workspace");
  if (!values.length) return 1;
  if (values.length !== 1 || !/^[123]$/.test(values[0]))
    throw new Error("演示空间编号须为 1、2 或 3，请选择下方空间进入");
  return Number(values[0]) as WorkspaceId;
}

export function currentWorkspace(): WorkspaceId {
  return parseWorkspace(typeof location === "undefined" ? "" : location.search);
}

export function workspaceApiPath(path: string, workspace = currentWorkspace()): string {
  const url = new URL(path, "http://workspace.invalid");
  url.searchParams.set("workspace", String(workspace));
  return url.pathname + url.search;
}

export function workspaceLink(workspace: WorkspaceId, href = location.href): string {
  const url = new URL(href);
  url.searchParams.set("workspace", String(workspace));
  return url.href;
}

export function workspaceDatabase(workspace: WorkspaceId): string {
  // Keep the first space's existing browser archive intact.
  return workspace === 1 ? "finbatch-python-v1" : `finbatch-python-v1-space-${workspace}`;
}
