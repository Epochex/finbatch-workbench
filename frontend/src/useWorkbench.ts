import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { exportRiskCsv } from "./download";
import { subscribeRun } from "./stream";
import type { Dataset, FaultType, HitPage, Plan, Report, Run, Task } from "./types";

export const PAGE_SIZE = 8;

export function useWorkbench() {
  const [tasks, setTasks] = useState<Task[]>([]),
    [defaults, setDefaults] = useState<Task[]>([]);
  const [dataset, setDataset] = useState<Dataset | null>(null),
    [workers, setWorkers] = useState(2),
    [failure, setFailure] = useState(""),
    [faultType, setFaultType] = useState<FaultType>("EXCEPTION"),
    [faultAt, setFaultAt] = useState(50);
  const [plan, setPlan] = useState<Plan | null>(null),
    [evaluatedKey, setEvaluatedKey] = useState("");
  const [run, setRun] = useState<Run | null>(null),
    [runId, setRunId] = useState(""),
    [history, setHistory] = useState<Run[]>([]);
  const [busy, setBusy] = useState(""),
    [toast, setToast] = useState(""),
    [error, setError] = useState(""),
    [cycle, setCycle] = useState<string[]>([]);
  const [connection, setConnection] = useState("READY"),
    [report, setReport] = useState<Report | null>(null),
    [hits, setHits] = useState<HitPage | null>(null),
    [preview, setPreview] = useState<Report | null>(null),
    [previewHits, setPreviewHits] = useState<HitPage | null>(null);
  const [rule, setRule] = useState(""),
    [level, setLevel] = useState(""),
    [page, setPage] = useState(1);
  const [historical, setHistorical] = useState(false),
    [elapsed, setElapsed] = useState(0);
  const [exporting, setExporting] = useState(false);
  const exportLock = useRef(false),
    exportView = useRef(""),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const refreshSequence = useRef(0),
    selection = useRef(0);
  const key = JSON.stringify({
    tasks,
    workers,
    failure,
    faultType,
    faultAt,
    size: dataset?.size,
    seed: dataset?.seed,
  });
  const running = run?.status === "RUNNING";
  const dirty = key !== evaluatedKey;
  const viewPlan = historical ? (run?.plan ?? plan) : plan;
  const viewTasks = historical ? (run?.config_snapshot ?? tasks) : tasks;
  const body = useMemo(
    () => ({
      tasks,
      max_workers: workers,
      fail_task_id: failure || null,
      fail_type: faultType,
      fail_at: faultAt,
    }),
    [tasks, workers, failure, faultType, faultAt],
  );

  const notify = useCallback((text: string) => setToast(text), []);
  const fail = useCallback((e: unknown) => {
    setError(e instanceof Error ? e.message : String(e));
    if (e instanceof ApiError) setCycle(e.cycle);
  }, []);
  useEffect(() => {
    if (import.meta.env.VITE_RUNTIME !== "browser") return;
    let closed = false;
    let stop = () => {};
    void import("./runtime/browser").then(({ watchBrowserErrors }) => {
      if (!closed) stop = watchBrowserErrors(fail);
    });
    return () => { closed = true; stop(); };
  }, [fail]);
  const loadHistory = useCallback(async () => {
    const data = await api<{ items: Run[] }>("/runs");
    setHistory(data.items);
  }, []);
  const evaluate = useCallback(async () => {
    if (!dataset || !tasks.length) return;
    const token = ++refreshSequence.current;
    selection.current++;
    const inputKey = key;
    setBusy("evaluate");
    setError("");
    try {
      const result = await api<Plan>("/schedule/evaluate", "POST", body);
      if (token !== refreshSequence.current) return;
      setPlan(result);
      setEvaluatedKey(inputKey);
      setCycle([]);
      setHistorical(false);
      setRun(null);
      setRunId("");
      setReport(null);
      setHits(null);
      setConnection("READY");
      notify("评估完成 · 依赖与并发约束已计算");
    } catch (e) {
      if (token === refreshSequence.current) fail(e);
    } finally {
      if (token === refreshSequence.current) setBusy("");
    }
  }, [body, dataset, tasks.length, key, fail, notify]);

  useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      api<{ tasks: Task[] }>("/tasks", "GET", undefined, abort.signal),
      api<Dataset>("/dataset/summary", "GET", undefined, abort.signal),
      api<{ items: Run[] }>("/runs", "GET", undefined, abort.signal),
    ])
      .then(async ([config, data, h]) => {
        if (abort.signal.aborted) return;
        setTasks(config.tasks);
        setDefaults(config.tasks);
        setDataset(data);
        setHistory(h.items);
        const initial = await api<Plan>(
          "/schedule/evaluate",
          "POST",
          { tasks: config.tasks, max_workers: 2, fail_task_id: null },
          abort.signal,
        );
        if (abort.signal.aborted) return;
        setPlan(initial);
        setEvaluatedKey(
          JSON.stringify({
            tasks: config.tasks,
            workers: 2,
            failure: "",
            faultType: "EXCEPTION",
            faultAt: 50,
            size: data.size,
            seed: data.seed,
          }),
        );
        const active = h.items.find((r) => r.status === "RUNNING");
        if (active) {
          setRun(active);
          setRunId(active.id);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) fail(e);
      });
    return () => abort.abort();
  }, [fail]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    setCycle([]);
    setError("");
  }, [key]);
  useEffect(() => {
    if (!runId) return;
    return subscribeRun(runId, {
      receive: (snapshot) => {
        setRun(snapshot);
        setElapsed(snapshot.actual_ms);
      },
      state: setConnection,
      complete: () => {
        void loadHistory().catch(fail);
      },
      error: fail,
    });
  }, [runId, loadHistory, fail]);
  useEffect(() => {
    if (!running || !run) return;
    const start = performance.now(),
      base = run.actual_ms;
    const id = setInterval(
      () => setElapsed(base + performance.now() - start),
      80,
    );
    return () => clearInterval(id);
  }, [run, running]);
  const resultId = historical || !dirty ? runId : "";
  const t4 = run?.tasks.find((t) => t.id === "T4")?.status;
  const canExport = !!resultId && t4 === "SUCCESS";
  exportView.current = JSON.stringify([resultId, rule, level, t4]);

  async function exportCsv() {
    if (!canExport || exportLock.current) return;
    const capturedView = exportView.current,
      capturedSelection = selection.current;
    const isCurrent = () => mounted.current && capturedView === exportView.current
      && capturedSelection === selection.current;
    exportLock.current = true;
    setExporting(true);
    setError("");
    try {
      if (await exportRiskCsv(resultId, rule, level, isCurrent)) notify("CSV 已导出 · 包含当前筛选的全部命中记录");
    } catch (e) {
      if (isCurrent()) fail(e);
    } finally {
      exportLock.current = false;
      if (mounted.current) setExporting(false);
    }
  }
  useEffect(() => {
    if (!resultId) {
      setReport(null);
      return;
    }
    const controller = new AbortController();
    api<Report>(
      "/runs/" + resultId + "/risk-report",
      "GET",
      undefined,
      controller.signal,
    )
      .then(setReport)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e);
      });
    return () => controller.abort();
  }, [resultId, t4, fail]);
  useEffect(() => {
    if (!resultId) {
      setHits(null);
      return;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
    if (rule) params.set("rule", rule);
    if (level) params.set("level", level);
    api<HitPage>(
      "/runs/" + resultId + "/risk-hits?" + params,
      "GET",
      undefined,
      controller.signal,
    )
      .then(setHits)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e);
      });
    return () => controller.abort();
  }, [resultId, t4, page, rule, level, fail]);

  // Dry-Run 风控预演：未执行时对当前数据集运行同一套 T4 规则，供结果区预览
  useEffect(() => {
    if (!dataset) return;
    const controller = new AbortController();
    api<Report>("/dataset/scan-preview", "GET", undefined, controller.signal)
      .then(setPreview)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e);
      });
    return () => controller.abort();
  }, [dataset, fail]);
  useEffect(() => {
    if (!dataset || resultId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
    if (rule) params.set("rule", rule);
    if (level) params.set("level", level);
    api<HitPage>("/dataset/scan-preview/hits?" + params, "GET", undefined, controller.signal)
      .then(setPreviewHits)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e);
      });
    return () => controller.abort();
  }, [dataset, resultId, page, rule, level, fail]);

  async function start() {
    if (dirty || running || busy || historical) return;
    selection.current++;
    setBusy("start");
    setError("");
    setHistorical(false);
    setReport(null);
    setHits(null);
    try {
      const result = await api<{ run_id: string }>("/runs", "POST", body);
      const snapshot = await api<Run>("/runs/" + result.run_id);
      setRun(snapshot);
      setRunId(result.run_id);
      setRule("");
      setLevel("");
      setPage(1);
      notify("批次已启动");
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }
  async function resetData(size: number) {
    if (running) return;
    selection.current++;
    setBusy("dataset");
    setError("");
    try {
      const data = await api<Dataset>("/dataset/reset", "POST", {
        size,
        seed: dataset?.seed ?? 42,
      });
      setDataset(data);
      setHistorical(false);
      setRun(null);
      setRunId("");
      setReport(null);
      setHits(null);
      notify("数据已重建 · 请重新评估");
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }
  async function save() {
    setBusy("save");
    try {
      await api("/tasks", "PUT", { tasks });
      notify("任务配置已保存");
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  }
  async function openHistory(id: string) {
    if (running || busy) return;
    const token = ++selection.current;
    try {
      const snapshot = await api<Run>("/runs/" + id);
      if (token !== selection.current) return;
      setReport(null);
      setHits(null);
      setRun(snapshot);
      setRunId(id);
      setHistorical(true);
      setPage(1);
      setRule("");
      setLevel("");
      notify("已载入批次快照");
    } catch (e) {
      if (token === selection.current) fail(e);
    }
  }
  function leaveHistory() {
    selection.current++;
    setHistorical(false);
    setRun(null);
    setRunId("");
    setReport(null);
    setHits(null);
    setConnection("READY");
  }
  function edit(id: string, patch: Partial<Task>) {
    if (running) return;
    leaveHistory();
    setTasks((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }
  function resetConfig() {
    leaveHistory();
    setTasks(structuredClone(defaults));
    setWorkers(2);
    setFailure("");
    setFaultType("EXCEPTION");
    setFaultAt(50);
  }
  function configureFault(id: string, type: FaultType, at: number) {
    if (running) return;
    leaveHistory();
    setFailure(id);
    setFaultType(type);
    setFaultAt(at);
  }
  function changeWorkers(n: number) {
    if (running) return;
    leaveHistory();
    setWorkers(n);
  }
  function changeFailure(id: string) {
    if (running) return;
    leaveHistory();
    setFailure(id);
  }
  return {
    tasks,
    viewTasks,
    dataset,
    workers,
    setWorkers: changeWorkers,
    failure,
    setFailure: changeFailure,
    faultType,
    faultAt,
    configureFault,
    preview,
    previewHits,
    plan: viewPlan,
    run,
    history,
    busy,
    toast,
    error,
    setError,
    cycle,
    connection,
    report,
    hits,
    canExport,
    exporting,
    exportCsv,
    rule,
    setRule,
    level,
    setLevel,
    page,
    setPage,
    dirty,
    running,
    historical,
    setHistorical,
    elapsed,
    evaluate,
    start,
    resetData,
    save,
    openHistory,
    leaveHistory,
    edit,
    resetConfig,
    loadHistory,
    notify,
  };
}
export type Workbench = ReturnType<typeof useWorkbench>;
