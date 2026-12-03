import { api } from "./api";
import type { RiskExport } from "./types";

export function downloadRiskExport(payload: RiskExport): void {
  const anchor = document.createElement("a");
  const url = URL.createObjectURL(new Blob([payload.content], { type: payload.media_type }));
  try {
    anchor.href = url;
    anchor.download = payload.filename;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    try { anchor.remove(); }
    finally { URL.revokeObjectURL(url); }
  }
}

export async function exportRiskCsv(
  runId: string, rule: string, level: string, isCurrent: () => boolean,
): Promise<boolean> {
  const params = new URLSearchParams();
  if (rule) params.set("rule", rule);
  if (level) params.set("level", level);
  const query = params.size ? "?" + params : "";
  const payload = await api<RiskExport>("/runs/" + encodeURIComponent(runId) + "/risk-export" + query);
  if (!isCurrent()) return false;
  if (payload.run_id !== runId) throw new Error("导出批次不匹配，请重试");
  downloadRiskExport(payload);
  return true;
}
