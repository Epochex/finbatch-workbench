import { describe, expect, it } from "vitest";
import { parseWorkspace, workspaceApiPath, workspaceDatabase, workspaceLink, WORKSPACES } from "./workspace";

describe("demo workspace links and identity", () => {
  it("preserves the default archive and provides three distinct database identities", () => {
    expect(parseWorkspace("")).toBe(1);
    expect(parseWorkspace("?theme=dark")).toBe(1);
    expect(workspaceDatabase(1)).toBe("finbatch-python-v1");
    expect(new Set(WORKSPACES.map(workspaceDatabase)).size).toBe(3);
    for (const id of WORKSPACES) expect(parseWorkspace(`?workspace=${id}`)).toBe(id);
  });

  it.each(["", "0", "4", "01", "2.0", "-1", "1/2", "../2", " 2", "2 "])(
    "rejects ambiguous or unsupported space value %j", (value) => {
      expect(() => parseWorkspace("?workspace=" + encodeURIComponent(value))).toThrow("演示空间");
    },
  );

  it("rejects duplicate space selectors instead of picking one silently", () => {
    expect(() => parseWorkspace("?workspace=1&workspace=2")).toThrow("演示空间");
  });

  it("preserves report filters and replaces any previous API selector", () => {
    expect(workspaceApiPath("/api/runs/a/risk-export?rule=R3&workspace=1", 2))
      .toBe("/api/runs/a/risk-export?rule=R3&workspace=2");
  });

  it("creates a shareable link without losing the site base path or other URL state", () => {
    const href = "https://example.com/finbatch-workbench/?lang=zh&workspace=1#results";
    expect(workspaceLink(3, href)).toBe("https://example.com/finbatch-workbench/?lang=zh&workspace=3#results");
  });
});
