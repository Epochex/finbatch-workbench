export type Status = "PENDING" | "RUNNING" | "SUCCESS" | "FAILED" | "SKIPPED";
export type Task = {
  id: string;
  name: string;
  duration_ms: number;
  deps: string[];
  duration_mode: "FIXED" | "DYNAMIC";
};
export type PlanTask = {
  id: string;
  name: string;
  deps: string[];
  duration_ms: number;
  start_ms: number | null;
  end_ms: number | null;
  es: number;
  ef: number;
  ls: number;
  lf: number;
  slack_ms: number;
  is_critical: boolean;
  worker: number | null;
  resource_wait_ms: number;
  will_skip: boolean;
  estimate: { method: string; rows: number; duration_ms: number };
};
export type Plan = {
  serial_ms: number;
  parallel_ms: number;
  dependency_ms: number;
  lower_bound_ms: number;
  speedup: number;
  graph_width: number;
  critical_path: string[];
  constrained_chain: { task: string; wait: string }[];
  priorities: Record<string, number>;
  tasks: PlanTask[];
  impact: { fail_task: string | null; skipped: string[]; unaffected: string[] };
};
export type TaskRun = {
  id: string;
  name: string;
  status: Status;
  actual_start_ms: number | null;
  actual_end_ms: number | null;
  error: string | null;
  result: { scanned?: number; hit_count?: number; message?: string } | null;
  progress: number;
  total_batches: number;
  worker: number | null;
};
export type Dataset = {
  size: number;
  seed: number;
  account_count: number;
  total_amount_cents: number;
  transactions_by_type: Record<string, number>;
  accounts_by_risk: Record<string, number>;
};
export type Run = {
  id: string;
  status: "RUNNING" | "SUCCEEDED" | "FAILED";
  max_workers: number;
  fail_task_id: string | null;
  started_at: string;
  finished_at: string | null;
  actual_ms: number;
  plan: Plan;
  tasks: TaskRun[];
  seq: number;
  summary: Record<Status, number>;
  dataset: Dataset;
  config_snapshot: Task[];
};
export type Hit = {
  txn_id: string;
  account_id: string;
  txn_type: "BUY" | "SELL" | "TRANSFER";
  amount_cents: number;
  risk_level: string;
  trade_time: string;
  rules: string[];
  score: number;
  severity: "HIGH" | "MEDIUM";
};
export type Report = {
  scanned: number;
  hit_count: number;
  hit_transactions: number;
  risk_amount_cents: number;
  affected_accounts: number;
  by_rule: Record<string, number>;
  by_severity: Record<string, number>;
  rules: {
    rule: string;
    name: string;
    severity: string;
    score?: number;
    count: number;
  }[];
};
export type HitPage = {
  items: Hit[];
  total: number;
  page: number;
  page_size: number;
};
