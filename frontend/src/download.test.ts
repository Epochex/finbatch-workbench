import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { downloadRiskExport, exportRiskCsv } from "./download";
import type { RiskExport } from "./types";

vi.mock("./api", () => ({ api: vi.fn() }));

const payload: RiskExport = {
  run_id: "run-1", filename: "finbatch-run-1-risk.csv", media_type: "text/csv;charset=utf-8",
  content: "\ufefftxn_id,amount_cents\r\nTX1,50000001\r\n", exported_count: 1, amount_cents: 50000001,
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

function browserDownload(click = vi.fn()) {
  const anchor = { href: "", download: "", click, remove: vi.fn() };
  const appendChild = vi.fn();
  vi.stubGlobal("document", { createElement: vi.fn(() => anchor), body: { appendChild } });
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:export");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  return { anchor, appendChild, create, revoke };
}

describe("CSV download", () => {
  it("downloads the exact UTF-8 BOM CSV and cleans up its temporary resources", async () => {
    const { anchor, appendChild, create, revoke } = browserDownload();
    downloadRiskExport(payload);
    expect(create).toHaveBeenCalledOnce();
    const blob = create.mock.calls[0][0] as Blob;
    expect(blob.type).toBe("text/csv;charset=utf-8");
    expect([...new Uint8Array(await blob.arrayBuffer()).slice(0, 3)]).toEqual([239, 187, 191]);
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await blob.arrayBuffer())).toBe(payload.content);
    expect(anchor.href).toBe("blob:export");
    expect(anchor.download).toBe(payload.filename);
    expect(appendChild).toHaveBeenCalledWith(anchor);
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor.remove).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:export");
  });

  it("cleans up the link and object URL even when the browser download fails", () => {
    const { anchor, revoke } = browserDownload(vi.fn(() => { throw new Error("download blocked"); }));
    expect(() => downloadRiskExport(payload)).toThrow("download blocked");
    expect(anchor.remove).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:export");
  });

  it("requests captured filters without pagination and discards a result after selection changes", async () => {
    const { create } = browserDownload();
    let resolve!: (value: RiskExport) => void;
    vi.mocked(api).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    let current = true;
    const pending = exportRiskCsv("run-1", "R2", "HIGH", () => current);
    expect(api).toHaveBeenCalledWith("/runs/run-1/risk-export?rule=R2&level=HIGH");
    current = false;
    resolve(payload);
    expect(await pending).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("downloads the requested run on success and propagates API failures", async () => {
    const { create } = browserDownload();
    vi.mocked(api).mockResolvedValueOnce(payload);
    expect(await exportRiskCsv("run-1", "", "", () => true)).toBe(true);
    expect(create).toHaveBeenCalledOnce();
    vi.mocked(api).mockRejectedValueOnce(new Error("T4 尚未成功完成"));
    await expect(exportRiskCsv("run-1", "", "", () => true)).rejects.toThrow("T4 尚未成功完成");
    expect(create).toHaveBeenCalledOnce();
  });

  it("rejects a response belonging to a different run", async () => {
    const { create } = browserDownload();
    vi.mocked(api).mockResolvedValueOnce({ ...payload, run_id: "other-run" });
    await expect(exportRiskCsv("run-1", "", "", () => true)).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });
});
