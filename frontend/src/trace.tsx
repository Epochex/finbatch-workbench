/* 数字溯源：界面上的关键数字都可点击，展开为「公式 + 构成项」。
 * 构成项可继续下钻，悬停时用指示线连到它在界面上的出处（参数、节点、时间轴、规则…）。 */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon, Section } from "./hud";
import { label, ms, money, number } from "./lib";
import type { Workbench } from "./useWorkbench";

type Ctx = {
  open: (k: string) => void;
  point: (from: Element | null, src: string[]) => void;
};
export const TraceCtx = createContext<Ctx>({ open: () => {}, point: () => {} });

/* 可点击数字 */
export function Num({ k, children, className = "" }: { k: string; children: ReactNode; className?: string }) {
  const t = useContext(TraceCtx);
  return (
    <button
      type="button"
      className={"num-link " + className}
      data-num={k}
      data-src={"num:" + k}
      title="查看这个数字怎么来的"
      onClick={(e) => {
        e.stopPropagation();
        t.open(k);
      }}
    >
      {children}
    </button>
  );
}

/* ---------------- 解释模型 ---------------- */
type Term = {
  op?: string;
  label: ReactNode;
  sub?: ReactNode;
  value: string;
  src?: string[];
  trace?: string;
  node?: string;
  mark?: boolean;
};
type Explain = {
  title: string;
  value: string;
  formula: string;
  terms: Term[];
  note?: ReactNode;
};

const pct = (v: number, d = 1) => `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`;
const RULE_SCORE: Record<string, number> = { R1: 50, R2: 80, R3: 85, R4: 60 };

export function explain(key: string, w: Workbench, run: Workbench["run"]): Explain | null {
  const [kind, id] = key.split(":");
  const p = w.plan;
  const tasks = w.viewTasks;
  const name = (t: string) => tasks.find((x) => x.id === t)?.name ?? "";
  const pm = new Map((p?.tasks ?? []).map((x) => [x.id, x]));
  const rt = (t: string) => run?.tasks.find((x) => x.id === t);
  const workers = w.historical && run ? run.max_workers : w.workers;
  const nodeSrc = (t: string) => [`node:${t}`, `row:${t}`];
  const r = run ? w.report : w.preview;

  if (!p && !["hits", "amount", "amount-acct", "accounts", "sev", "rows", "actual", "progress"].includes(kind)) return null;

  switch (kind) {
    case "parallel": {
      const placed = p!.tasks.filter((t) => t.end_ms != null).sort((a, b) => b.end_ms! - a.end_ms!);
      return {
        title: p!.impact.fail_task ? "预计终止时刻" : "预计并行工期",
        value: ms(p!.parallel_ms),
        formula: "= max( 每个任务的预计结束时刻 )",
        terms: placed.map((t, i) => ({
          op: i ? "" : "max",
          label: `${t.id} ${t.name}`,
          sub: t.worker != null ? `槽位 W${t.worker + 1}` : undefined,
          value: ms(t.end_ms!),
          src: nodeSrc(t.id),
          trace: `end:${t.id}`,
          mark: i === 0,
        })),
        note: (
          <>
            在 {workers} 个并发槽位下逐步模拟排程，最后一个任务结束即整批结束。被熔断跳过的任务耗时计 0。
          </>
        ),
      };
    }
    case "serial":
      return {
        title: "串行合计",
        value: ms(p!.serial_ms),
        formula: "= Σ 每个任务的预估耗时",
        terms: p!.tasks.map((t, i) => ({
          op: i ? "+" : "",
          label: `${t.id} ${t.name}`,
          sub: t.estimate.method === "formula" ? "按数据量动态估算" : "配置值",
          value: ms(t.duration_ms),
          src: [`param:${t.id}`],
          trace: `dur:${t.id}`,
        })),
        note: "1 个槽位、所有任务排成一列时的总耗时，是计算并行收益的基准。",
      };
    case "dur": {
      const t = pm.get(id);
      const task = tasks.find((x) => x.id === id);
      if (!t || !task) return null;
      if (t.estimate.method === "formula") {
        const batches = Math.ceil(t.estimate.rows / 500);
        return {
          title: `${id} 预估耗时`,
          value: ms(t.duration_ms),
          formula: "= ⌈ 交易笔数 ÷ 500 ⌉ × 120 ms",
          terms: [
            { label: "交易笔数", sub: "数据集规模", value: `${number(t.estimate.rows)} 笔`, src: ["dataset"] },
            { op: "÷", label: "每批笔数", sub: "固定", value: "500 笔" },
            { op: "=", label: "批次数（向上取整）", value: `${batches} 批`, src: [`param:${id}`] },
            { op: "×", label: "单批耗时", sub: "固定", value: "120 ms" },
          ],
          note: "T4 的耗时由数据量推导，切换数据量即自动重算。",
        };
      }
      return {
        title: `${id} 预估耗时`,
        value: ms(t.duration_ms),
        formula: "= 左侧任务耗时中的配置值",
        terms: [{ label: `${id} ${task.name}`, sub: "可直接编辑", value: ms(task.duration_ms), src: [`param:${id}`] }],
      };
    }
    case "end": {
      const t = pm.get(id);
      if (!t || t.start_ms == null || t.end_ms == null) return null;
      const failed = p!.impact.fail_task === id;
      return {
        title: `${id} 预计结束`,
        value: ms(t.end_ms),
        formula: failed ? "= 开工时刻 + 耗时 × 50%（注入故障）" : "= 开工时刻 + 预估耗时",
        terms: [
          { label: "开工时刻", value: ms(t.start_ms), src: [`row:${id}`], trace: `start:${id}` },
          {
            op: "+",
            label: failed ? "执行到 50% 失败" : "预估耗时",
            value: ms(t.end_ms - t.start_ms),
            src: [`param:${id}`],
            trace: `dur:${id}`,
          },
        ],
      };
    }
    case "start": {
      const t = pm.get(id);
      if (!t || t.start_ms == null) return null;
      const deps = [...t.deps].sort((a, b) => (pm.get(b)?.end_ms ?? 0) - (pm.get(a)?.end_ms ?? 0));
      const ready = deps.length ? (pm.get(deps[0])?.end_ms ?? 0) : 0;
      return {
        title: `${id} 开工时刻`,
        value: ms(t.start_ms),
        formula: "= max( 上游结束时刻 ) + 等待槽位",
        terms: [
          ...(deps.length
            ? deps.map((d, i) => ({
                op: i ? "" : "max",
                label: `上游 ${d} 结束`,
                sub: name(d),
                value: ms(pm.get(d)?.end_ms ?? 0),
                src: nodeSrc(d),
                trace: `end:${d}`,
                mark: i === 0,
              }))
            : [{ label: "起始任务", sub: "批次开始即就绪", value: "0 ms" }]),
          { op: "+", label: "等待槽位", value: ms(t.resource_wait_ms), src: [`row:${id}`], trace: `wait:${id}` },
        ],
        note: ready + t.resource_wait_ms === t.start_ms ? undefined : "注：存在并列就绪任务时，按剩余链路长度排定先后。",
      };
    }
    case "wait": {
      const t = pm.get(id);
      if (!t || t.start_ms == null) return null;
      const ready = t.start_ms - t.resource_wait_ms;
      const busy = p!.tasks.filter(
        (x) => x.id !== id && x.start_ms != null && x.end_ms != null && x.start_ms <= ready && x.end_ms > ready,
      );
      return {
        title: `${id} 等待槽位`,
        value: ms(t.resource_wait_ms),
        formula: "= 开工时刻 − 上游全部就绪时刻",
        terms: [
          { label: "开工时刻", value: ms(t.start_ms), src: [`row:${id}`], trace: `start:${id}` },
          { op: "−", label: "上游就绪", value: ms(ready), src: [`row:${id}`] },
          ...(t.resource_wait_ms > 0
            ? busy.map((b) => ({
                op: "",
                label: `${b.id} 占用 W${(b.worker ?? 0) + 1}`,
                sub: `${number(b.start_ms!)} → ${number(b.end_ms!)} ms`,
                value: "占用",
                src: nodeSrc(b.id),
                node: b.id,
              }))
            : []),
        ],
        note:
          t.resource_wait_ms > 0 ? (
            <>
              就绪时 {workers} 个槽位全被占用。提高左侧「最大并发」可消除这段等待。
            </>
          ) : (
            "就绪时有空闲槽位，立即开工。"
          ),
      };
    }
    case "slack": {
      const t = pm.get(id);
      if (!t) return null;
      return {
        title: `${id} 浮动时间`,
        value: ms(t.slack_ms),
        formula: "= 最晚开始 LS − 最早开始 ES",
        terms: [
          { label: "最晚开始 LS", value: ms(t.ls), src: [`row:${id}`], trace: `ls:${id}` },
          { op: "−", label: "最早开始 ES", value: ms(t.es), src: [`row:${id}`], trace: `es:${id}` },
        ],
        note: t.slack_ms ? `可推迟 ${ms(t.slack_ms)}，整批完成时刻保持不变。` : "浮动为 0，即在关键路径上。",
      };
    }
    case "es": {
      const t = pm.get(id);
      if (!t) return null;
      const deps = [...t.deps].sort((a, b) => (pm.get(b)?.ef ?? 0) - (pm.get(a)?.ef ?? 0));
      return {
        title: `${id} 最早开始 ES`,
        value: ms(t.es),
        formula: "= max( 上游最早结束 EF )（槽位充足时）",
        terms: deps.length
          ? deps.map((d, i) => ({
              op: i ? "" : "max",
              label: `${d} 最早结束 EF`,
              value: ms(pm.get(d)?.ef ?? 0),
              src: nodeSrc(d),
              trace: `ef:${d}`,
              mark: i === 0,
            }))
          : [{ label: "起始任务", value: "0 ms" }],
      };
    }
    case "ef": {
      const t = pm.get(id);
      if (!t) return null;
      return {
        title: `${id} 最早结束 EF`,
        value: ms(t.ef),
        formula: "= ES + 预估耗时",
        terms: [
          { label: "最早开始 ES", value: ms(t.es), src: [`row:${id}`], trace: `es:${id}` },
          { op: "+", label: "预估耗时", value: ms(t.duration_ms), src: [`param:${id}`], trace: `dur:${id}` },
        ],
      };
    }
    case "lf": {
      const t = pm.get(id);
      if (!t) return null;
      const kids = p!.tasks.filter((x) => x.deps.includes(id)).sort((a, b) => a.ls - b.ls);
      return {
        title: `${id} 最晚结束 LF`,
        value: ms(t.lf),
        formula: kids.length ? "= min( 下游最晚开始 LS )" : "= 依赖下界（整批最早可完成时刻）",
        terms: kids.length
          ? kids.map((c, i) => ({
              op: i ? "" : "min",
              label: `${c.id} 最晚开始 LS`,
              value: ms(c.ls),
              src: nodeSrc(c.id),
              trace: `ls:${c.id}`,
              mark: i === 0,
            }))
          : [{ label: "依赖下界", value: ms(p!.dependency_ms), trace: "lower" }],
      };
    }
    case "ls": {
      const t = pm.get(id);
      if (!t) return null;
      return {
        title: `${id} 最晚开始 LS`,
        value: ms(t.ls),
        formula: "= LF − 预估耗时",
        terms: [
          { label: "最晚结束 LF", value: ms(t.lf), src: [`row:${id}`], trace: `lf:${id}` },
          { op: "−", label: "预估耗时", value: ms(t.duration_ms), src: [`param:${id}`], trace: `dur:${id}` },
        ],
      };
    }
    case "lower":
      return {
        title: "依赖下界",
        value: ms(p!.dependency_ms),
        formula: "= Σ 关键路径上各任务耗时（槽位充足时的最短工期）",
        terms: p!.critical_path.map((c, i) => ({
          op: i ? "+" : "",
          label: `${c} ${name(c)}`,
          value: ms(pm.get(c)?.duration_ms ?? 0),
          src: nodeSrc(c),
          trace: `dur:${c}`,
        })),
        note: "这条链决定整批的最短工期：缩短链上的任务，整批才会更早完成。",
      };
    case "saving": {
      const s = (1 - p!.parallel_ms / p!.serial_ms) * 100;
      return {
        title: "并行节省",
        value: `${Math.round(s)}%`,
        formula: "= ( 串行合计 − 并行工期 ) ÷ 串行合计",
        terms: [
          { label: "串行合计", value: ms(p!.serial_ms), src: ["num:serial"], trace: "serial" },
          { op: "−", label: "并行工期", value: ms(p!.parallel_ms), src: ["num:parallel"], trace: "parallel" },
          { op: "=", label: "节省时间", value: ms(p!.serial_ms - p!.parallel_ms) },
          { op: "÷", label: "串行合计", value: ms(p!.serial_ms), src: ["num:serial"], trace: "serial" },
        ],
        note: `精确值 ${s.toFixed(2)}%，界面四舍五入取整。`,
      };
    }
    case "speedup":
      return {
        title: "加速比",
        value: `${p!.speedup.toFixed(2)}×`,
        formula: "= 串行合计 ÷ 并行工期",
        terms: [
          { label: "串行合计", value: ms(p!.serial_ms), src: ["num:serial"], trace: "serial" },
          { op: "÷", label: "并行工期", value: ms(p!.parallel_ms), src: ["num:parallel"], trace: "parallel" },
        ],
      };
    case "skipped": {
      const f = p!.impact.fail_task;
      if (!f) return null;
      return {
        title: "熔断跳过",
        value: `${p!.impact.skipped.length} 个任务`,
        formula: `= ${f} 的全部下游（直接 + 间接）`,
        terms: [
          { label: `${f} 注入故障`, sub: "在 50% 进度失败", value: "失败", src: ["failure", ...nodeSrc(f)], node: f },
          ...p!.impact.skipped.map((s) => ({
            op: "→",
            label: `${s} ${name(s)}`,
            sub: `依赖 ${(pm.get(s)?.deps ?? []).filter((d) => d === f || p!.impact.skipped.includes(d)).join("、")}`,
            value: "跳过",
            src: nodeSrc(s),
            node: s,
          })),
        ],
        note: `${p!.impact.unaffected.join("、") || "—"} 与 ${f} 相互独立，照常执行。`,
      };
    }
    case "actual": {
      if (!run) return null;
      const ended = run.tasks
        .filter((t) => t.actual_end_ms != null)
        .sort((a, b) => b.actual_end_ms! - a.actual_end_ms!);
      return {
        title: w.running ? "执行中 · 已用时" : "实测耗时",
        value: ms(w.running ? w.elapsed : run.actual_ms),
        formula: w.running ? "= 当前时刻 − 批次开始" : "= max( 每个任务的实际结束时刻 )",
        terms: ended.map((t, i) => ({
          op: i ? "" : "max",
          label: `${t.id} ${t.name}`,
          sub: label[t.status],
          value: ms(t.actual_end_ms!),
          src: nodeSrc(t.id),
          trace: `act:${t.id}`,
          mark: i === 0 && !w.running,
        })),
        note: "实际时间由后端执行器推送（SSE），包含真实调度开销，所以和预计值有少量偏差。",
      };
    }
    case "act": {
      const t = rt(id);
      if (!t || t.actual_start_ms == null) return null;
      const end = t.actual_end_ms ?? w.elapsed;
      return {
        title: `${id} 实际耗时`,
        value: ms(end - t.actual_start_ms),
        formula: "= 实际结束 − 实际开始",
        terms: [
          { label: "实际结束", value: t.actual_end_ms != null ? ms(t.actual_end_ms) : "进行中", src: [`row:${id}`] },
          { op: "−", label: "实际开始", value: ms(t.actual_start_ms), src: [`row:${id}`] },
          ...(pm.get(id) ? [{ op: "vs", label: "预估耗时", value: ms(pm.get(id)!.duration_ms), src: [`param:${id}`], trace: `dur:${id}` }] : []),
        ],
      };
    }
    case "dev": {
      const t = rt(id);
      const pt = pm.get(id);
      if (!t || !pt || t.actual_start_ms == null || t.actual_end_ms == null) return null;
      const a = t.actual_end_ms - t.actual_start_ms;
      return {
        title: `${id} 耗时偏差`,
        value: pct((a / pt.duration_ms - 1) * 100),
        formula: "= 实际耗时 ÷ 预估耗时 − 1",
        terms: [
          { label: "实际耗时", value: ms(a), src: [`row:${id}`], trace: `act:${id}` },
          { op: "÷", label: "预估耗时", value: ms(pt.duration_ms), src: [`param:${id}`], trace: `dur:${id}` },
        ],
        note: "偏差超过 ±10% 会以红色标出，提示预估参数需要校准。",
      };
    }
    case "drift": {
      if (!run) return null;
      return {
        title: "实测较预计",
        value: pct((run.actual_ms / p!.parallel_ms - 1) * 100),
        formula: "= 实测耗时 ÷ 预计并行工期 − 1",
        terms: [
          { label: "实测耗时", value: ms(run.actual_ms), src: ["num:actual"], trace: "actual" },
          { op: "÷", label: "预计并行工期", value: ms(p!.parallel_ms), src: ["num:parallel"], trace: "parallel" },
        ],
      };
    }
    case "progress": {
      if (!run) return null;
      const n = run.tasks.filter((t) => t.status !== "PENDING" && t.status !== "RUNNING").length;
      return {
        title: "执行进度",
        value: `${n} / ${run.tasks.length}`,
        formula: "= 状态为 成功 / 失败 / 跳过 的任务数",
        terms: run.tasks.map((t) => ({
          label: `${t.id} ${t.name}`,
          value: label[t.status],
          src: nodeSrc(t.id),
          node: t.id,
          mark: t.status !== "PENDING" && t.status !== "RUNNING",
        })),
      };
    }
    case "hits":
    case "rows": {
      if (!r) return null;
      const sum = r.rules.reduce((a, x) => a + x.count, 0);
      return {
        title: "命中交易",
        value: `${number(r.hit_transactions)} 笔`,
        formula: "= 至少命中一条规则的交易数（去重）",
        terms: [
          { label: "T4 扫描流水", sub: "= 数据集规模", value: `${number(r.scanned)} 笔`, src: ["dataset", ...nodeSrc("T4")], trace: "dur:T4" },
          ...r.rules.map((x) => ({
            op: "∪",
            label: `${x.rule} ${x.name}`,
            sub: x.severity === "HIGH" ? "高风险规则" : "中风险规则",
            value: `${x.count} 笔`,
            src: [`rule:${x.rule}`],
          })),
        ],
        note:
          sum > r.hit_transactions
            ? `各规则合计 ${sum} 笔 > 命中 ${r.hit_transactions} 笔：有 ${sum - r.hit_transactions} 次重复命中（同一笔交易命中多条规则）。`
            : `各规则合计 ${sum} 笔，与命中数一致：每笔交易各命中一条规则。`,
      };
    }
    case "sev": {
      if (!r) return null;
      const high = id === "HIGH";
      return {
        title: high ? "高风险交易" : "中风险交易",
        value: `${r.by_severity[id] ?? 0} 笔`,
        formula: high ? "= 命中 R2 或 R3 任一条的交易" : "= 命中 R1 / R4 且等级为中的交易",
        terms: r.rules
          .filter((x) => (x.severity === "HIGH") === high)
          .map((x, i) => ({
            op: i ? "∪" : "",
            label: `${x.rule} ${x.name}`,
            sub: `分数 ${RULE_SCORE[x.rule] ?? x.score ?? "—"}`,
            value: `${x.count} 笔`,
            src: [`rule:${x.rule}`],
          })),
        note: "一笔交易的等级取其命中规则中的最高等级，分数取最高分。",
      };
    }
    case "accounts":
      if (!r) return null;
      return {
        title: "涉及账户",
        value: `${r.affected_accounts} 个`,
        formula: "= 命中交易的账户去重计数",
        terms: [
          { label: "命中交易", value: `${number(r.hit_transactions)} 笔`, src: ["num:hits"], trace: "hits" },
          { op: "→", label: "按账户去重", sub: "见明细表「账户」列", value: `${r.affected_accounts} 个`, src: ["col:account"] },
        ],
      };
    case "amount": {
      if (!r) return null;
      const total = r.risk_amount_cents || 1;
      const sev = r.amount_by_severity ?? {};
      const share = (c: number) => `${((c / total) * 100).toFixed(1)}%`;
      const big = r.largest ?? [];
      const top = big[0];
      return {
        title: "命中金额合计",
        value: money(r.risk_amount_cents),
        formula: "= Σ 命中交易金额 = 高风险金额 + 中风险金额",
        terms: [
          {
            label: "高风险交易",
            sub: `${r.by_severity.HIGH ?? 0} 笔 · 占 ${share(sev.HIGH ?? 0)}`,
            value: money(sev.HIGH ?? 0),
            src: ["num:sev:HIGH"],
            trace: "sev:HIGH",
            mark: (sev.HIGH ?? 0) >= (sev.MEDIUM ?? 0),
          },
          {
            op: "+",
            label: "中风险交易",
            sub: `${r.by_severity.MEDIUM ?? 0} 笔 · 占 ${share(sev.MEDIUM ?? 0)}`,
            value: money(sev.MEDIUM ?? 0),
            src: ["num:sev:MEDIUM"],
            trace: "sev:MEDIUM",
            mark: (sev.MEDIUM ?? 0) > (sev.HIGH ?? 0),
          },
          {
            op: "≡",
            label: "按账户拆分",
            sub: `${r.affected_accounts} 个账户分别求和`,
            value: money(r.risk_amount_cents),
            src: ["col:account"],
            trace: "amount-acct",
          },
          ...big.map((h, i) => ({
            op: i ? "" : "⊃",
            label: <span className="mono">{h.txn_id}</span>,
            sub: `${i ? "" : "金额最大的交易 · "}${h.account_id} · ${h.rules.join(" ")}`,
            value: money(h.amount_cents),
            src: [`txn:${h.txn_id}`, ...h.rules.map((x) => `rule:${x}`)],
          })),
        ],
        note: top ? (
          <>
            金额最大的一笔 {money(top.amount_cents)}（{top.rules.join("、")}）占合计 {share(top.amount_cents)}；前{" "}
            {big.length} 笔合计 {share(big.reduce((a, h) => a + h.amount_cents, 0))}。合计即本批待复核的资金规模。
          </>
        ) : (
          "合计即本批待复核的资金规模。"
        ),
      };
    }
    case "amount-acct": {
      if (!r) return null;
      const list = r.accounts_by_amount ?? [];
      const listed = list.reduce((a, x) => a + x.amount_cents, 0);
      const restN = r.affected_accounts - list.length;
      return {
        title: "命中金额 · 按账户",
        value: money(r.risk_amount_cents),
        formula: "= Σ 每个账户的命中金额",
        terms: [
          ...list.map((a, i) => ({
            op: i ? "+" : "",
            label: <span className="mono">{a.account_id}</span>,
            sub: `${a.count} 笔 · ${a.rules.join(" ")}${a.risk_level === "HIGH" ? " · 高风险户" : ""}`,
            value: money(a.amount_cents),
            src: [`acct:${a.account_id}`],
            mark: i === 0,
          })),
          ...(restN > 0
            ? [{ op: "+", label: `其余 ${restN} 个账户`, value: money(r.risk_amount_cents - listed) }]
            : []),
        ],
        note: list[0]
          ? `${list[0].account_id} 贡献 ${((list[0].amount_cents / (r.risk_amount_cents || 1)) * 100).toFixed(1)}% 的命中金额，是优先复核对象。`
          : undefined,
      };
    }
  }
  return null;
}

/* ---------------- 溯源面板 ---------------- */
export function TracePanel({
  w,
  run,
  stack,
  setStack,
  onNode,
}: {
  w: Workbench;
  run: Workbench["run"];
  stack: string[];
  setStack: (s: string[]) => void;
  onNode: (id: string) => void;
}) {
  const ctx = useContext(TraceCtx);
  const head = useRef<HTMLDivElement>(null);
  const key = stack[stack.length - 1];
  const ex = explain(key, w, run);
  const rest = () => ctx.point(head.current, ["num:" + key]);
  useLayoutEffect(() => {
    rest();
    return () => ctx.point(null, []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const back = () => setStack(stack.slice(0, -1));
  const go = (t: Term) => {
    if (t.trace) setStack([...stack, t.trace]);
    else if (t.node) onNode(t.node);
    else if (t.src) {
      const el = document.querySelector(t.src.map((s) => `[data-src~="${s}"]`).join(","));
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };
  return (
    <Section
      code="溯源"
      className="inspector trace-panel"
      title={ex?.title ?? "数字溯源"}
      aside={
        <button className="icon-btn" aria-label="关闭溯源" onClick={() => setStack([])}>
          <Icon name="close" size={16} />
        </button>
      }
    >
      <nav className={"crumbs" + (stack.length < 2 ? " solo" : "")} aria-label="溯源路径">
        <button className="crumb-back" aria-label="返回上一层" onClick={back}>
          <Icon name="left" size={14} />
        </button>
        {stack.map((k, i) => (
          <span key={i}>
            {i > 0 && <i aria-hidden="true">/</i>}
            {i < stack.length - 1 ? (
              <button onClick={() => setStack(stack.slice(0, i + 1))}>{explain(k, w, run)?.title ?? k}</button>
            ) : (
              <b>{ex?.title ?? k}</b>
            )}
          </span>
        ))}
      </nav>
      {!ex ? (
        <p className="insp-note">完成调度评估或执行后，这里展开这个数字的计算过程。</p>
      ) : (
        <div className="drill-body" key={key}>
          <div className="trace-head" ref={head}>
            <b>{ex.value}</b>
            <code>{ex.formula}</code>
          </div>
          <ol className="terms">
            {ex.terms.map((t, i) => {
              const act = t.trace || t.node || t.src;
              return (
                <li key={i} className={t.mark ? "mark" : ""}>
                  <span className="term-op">{t.op}</span>
                  <button
                    className="term"
                    disabled={!act}
                    onMouseEnter={(e) => t.src && ctx.point(e.currentTarget.parentElement, t.src)}
                    onFocus={(e) => t.src && ctx.point(e.currentTarget.parentElement, t.src)}
                    onMouseLeave={rest}
                    onBlur={rest}
                    onClick={() => go(t)}
                  >
                    <span className="term-label">
                      {t.label}
                      {t.sub && <small>{t.sub}</small>}
                    </span>
                    <b>{t.value}</b>
                    {act && <Icon name={t.trace ? "right" : "target"} size={14} />}
                  </button>
                </li>
              );
            })}
          </ol>
          {ex.note && <p className="insp-note">{ex.note}</p>}
          <p className="insp-hint">
            <Icon name="target" size={14} />
            悬停构成项，指示线连到它在界面上的出处；带 → 的可继续下钻。
          </p>
        </div>
      )}
    </Section>
  );
}

/* ---------------- 指示线覆盖层 ----------------
 * 走线规则：从溯源项的外侧边出线 → 进入面板旁的竖向走廊 → 在目标的垂直中线处水平接到目标近侧边。
 * 线只在面板外的空隙里竖走，避免穿过面板内容；多条线在走廊里错开 6 px。
 * 页面在 2K / 4K 下整体 zoom，测量值是缩放后的屏幕坐标，绘制前统一除以 zoom。 */
type Box = { x: number; y: number; w: number; h: number };
type Geo = { a: Box; p: Box; bs: Box[]; vw: number; vh: number; z: number };
export function PointerLayer({ from, src }: { from: Element | null; src: string[] }) {
  const [geo, setGeo] = useState<Geo | null>(null);
  const sig = src.join(" ");
  useEffect(() => {
    if (!from || !src.length) {
      setGeo(null);
      return;
    }
    const sel = src.map((s) => `[data-src~="${s}"]`).join(",");
    const els = [...document.querySelectorAll(sel)].filter(
      (e) => !e.closest(".trace-panel") && e !== from && !from.contains(e),
    );
    els.forEach((e) => e.classList.add("traced"));
    const panel = from.closest(".trace-panel") ?? from;
    let frame = 0;
    const box = (r: DOMRect): Box => ({ x: r.left, y: r.top, w: r.width, h: r.height });
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        setGeo({
          a: box(from.getBoundingClientRect()),
          p: box(panel.getBoundingClientRect()),
          bs: els.map((e) => box(e.getBoundingClientRect())).filter((b) => b.w > 0),
          vw: window.innerWidth,
          vh: window.innerHeight,
          z: parseFloat(getComputedStyle(document.documentElement).zoom) || 1,
        }),
      );
    };
    measure();
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
      els.forEach((e) => e.classList.remove("traced"));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, sig]);
  if (!geo || !geo.bs.length) return null;
  const { a, p, vw, vh, z } = geo;
  const k = (v: number) => +(v / z).toFixed(1);
  const sy = a.y + a.h / 2;
  return (
    <svg className="pointer-layer" width={k(vw)} height={k(vh)} aria-hidden="true">
      {geo.bs.map((b, i) => {
        const off = b.y + b.h < 0 || b.y > vh;
        const right = b.x >= p.x + p.w;
        const sx = right ? a.x + a.w : a.x;
        const gx = right ? Math.min(vw - 6, p.x + p.w + 12 + i * 6) : Math.max(6, p.x - 12 - i * 6);
        let ex: number, ey: number, d: string;
        if (off) {
          ex = gx;
          ey = b.y < 0 ? 16 : vh - 16;
          d = `M${k(sx)} ${k(sy)}H${k(gx)}V${k(ey)}`;
        } else if (b.x >= p.x - 1 && b.x + b.w <= p.x + p.w + 1) {
          // 目标与面板同一栏（如面板下方的风控摘要）：沿走廊到目标上 / 下方的行间空隙，再横移到目标正上 / 下方落下，不压住同行标签
          const below = b.y > sy;
          const lane = below ? b.y - 8 : b.y + b.h + 8;
          ex = b.x + b.w / 2;
          ey = below ? b.y - 3 : b.y + b.h + 3;
          d = `M${k(sx)} ${k(sy)}H${k(gx)}V${k(lane)}H${k(ex)}V${k(ey)}`;
        } else if (b.x < gx && gx < b.x + b.w) {
          // 目标横跨走廊（窄屏时面板与目标上下堆叠）：竖线直接落到目标上 / 下边
          ex = gx;
          ey = b.y > sy ? b.y - 4 : b.y + b.h + 4;
          d = `M${k(sx)} ${k(sy)}H${k(gx)}V${k(ey)}`;
        } else {
          ex = b.x + b.w <= gx ? b.x + b.w + 4 : b.x - 4;
          ey = b.y + b.h / 2;
          d = `M${k(sx)} ${k(sy)}H${k(gx)}V${k(ey)}H${k(ex)}`;
        }
        const leftHalf = ex < vw / 2;
        return (
          <g key={i}>
            {!off && <rect className="pl-box" x={k(b.x - 3)} y={k(b.y - 3)} width={k(b.w + 6)} height={k(b.h + 6)} />}
            <path className="pl-line" d={d} />
            <rect className="pl-end" x={k(ex) - 3.5} y={k(ey) - 3.5} width="7" height="7" />
            {off && (
              <text className="pl-off" x={k(ex) + (leftHalf ? 10 : -10)} y={k(ey) + 4} textAnchor={leftHalf ? "start" : "end"}>
                {b.y < 0 ? "↑ 在上方" : "↓ 在下方"} · 点击定位
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
