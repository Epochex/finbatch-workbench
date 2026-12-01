import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Graph, Timeline } from "./charts";
import { label, money, ms, number, symbol } from "./lib";
import { useWorkbench } from "./useWorkbench";
import type { Workbench } from "./useWorkbench";

function Heading({
  index,
  children,
  aside,
}: {
  index: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="panel-heading">
      <h2>
        <span>{index}</span>
        {children}
      </h2>
      {aside}
    </div>
  );
}
function Glyph() {
  return (
    <svg viewBox="0 0 44 44" aria-hidden="true">
      <path d="M4 5h35v7H12v8h23v7H12v12H4z" fill="currentColor" />
      <path d="M20 29h19v10H20z" fill="none" stroke="currentColor" />
    </svg>
  );
}

function Controls({ w }: { w: Workbench }) {
  const [expanded, setExpanded] = useState("");
  return (
    <aside className="controls">
      <div className="control-heading">
        <span className="eyebrow">01 / CONFIGURATION</span>
        <h2>
          定义执行秩序<span>↘</span>
        </h2>
      </div>
      <div className="control-section">
        <div className="field-heading">
          <label>最大并发数</label>
          <b className="mono">{String(w.workers).padStart(2, "0")}</b>
        </div>
        <div className="worker-choices" role="group" aria-label="最大并发数">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <button
              key={n}
              disabled={w.running}
              aria-pressed={w.workers === n}
              className={w.workers === n ? "selected" : ""}
              onClick={() => {
                w.setWorkers(n);
                w.setHistorical(false);
              }}
            >
              {n}
            </button>
          ))}
        </div>
        <p className="micro">
          {w.plan
            ? `图宽度 ${w.plan.graph_width} · ${w.workers > w.plan.graph_width ? "当前并发已覆盖最大反链" : "按依赖分配执行槽位"}`
            : "选择可用执行槽位"}
        </p>
      </div>
      <div className="control-section">
        <label className="field-label">
          故障注入 <span>FAILURE TEST</span>
        </label>
        <div className="fault-choices" role="group" aria-label="故障注入">
          {["", "T1", "T2", "T3", "T4", "T5", "T6"].map((id) => (
            <button
              key={id}
              disabled={w.running}
              aria-pressed={w.failure === id}
              className={w.failure === id ? "selected" : ""}
              onClick={() => {
                w.setFailure(id);
                w.setHistorical(false);
              }}
            >
              {id || "无"}
            </button>
          ))}
        </div>
        {w.failure && (
          <p className="fault-note">× {w.failure} 将在 50% 进度时失败</p>
        )}
      </div>
      <div className="task-config-head">
        <span>任务定义</span>
        <span className="micro">耗时 / 依赖</span>
      </div>
      <div className="task-config">
        {w.tasks.map((t) => (
          <div className="task-editor" key={t.id}>
            <div className="task-editor-top">
              <b className="task-code">{t.id}</b>
              <span>{t.name}</span>
              <label className="duration">
                <input
                  aria-label={`${t.id} 预估耗时`}
                  type="number"
                  min="1"
                  max="60000"
                  disabled={w.running || t.duration_mode === "DYNAMIC"}
                  value={
                    t.duration_mode === "DYNAMIC"
                      ? Math.ceil((w.dataset?.size ?? 3000) / 500) * 120
                      : t.duration_ms
                  }
                  onChange={(e) =>
                    w.edit(t.id, { duration_ms: Number(e.target.value) })
                  }
                />
                <small>ms</small>
              </label>
            </div>
            <button
              className="dep-trigger"
              disabled={w.running}
              aria-expanded={expanded === t.id}
              onClick={() => setExpanded(expanded === t.id ? "" : t.id)}
            >
              <span>
                {t.duration_mode === "DYNAMIC" ? "动态 · " : ""}依赖{" "}
                {t.deps.join(" + ") || "无"}
              </span>
              <span>{expanded === t.id ? "−" : "+"}</span>
            </button>
            {expanded === t.id && (
              <div className="deps">
                <span>选择上游任务</span>
                {w.tasks
                  .filter((p) => p.id !== t.id)
                  .map((p) => (
                    <label key={p.id}>
                      <input
                        type="checkbox"
                        checked={t.deps.includes(p.id)}
                        disabled={w.running}
                        onChange={(e) =>
                          w.edit(t.id, {
                            deps: e.target.checked
                              ? [...t.deps, p.id]
                              : t.deps.filter((d) => d !== p.id),
                          })
                        }
                      />
                      <span>{p.id}</span>
                    </label>
                  ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="control-buttons">
        <button
          className="secondary"
          disabled={!!w.busy || w.running}
          onClick={() => void w.evaluate()}
        >
          {w.busy === "evaluate" ? "计算中…" : "调度评估"} <span>↗</span>
        </button>
        <button
          className="primary"
          disabled={
            w.dirty ||
            !!w.busy ||
            w.running ||
            w.historical ||
            !w.plan ||
            !!w.cycle.length
          }
          onClick={() => void w.start()}
        >
          {w.running ? "执行中…" : "启动执行"}{" "}
          <span>{w.running ? "◉" : "→"}</span>
        </button>
      </div>
      <div className="config-actions">
        <button
          disabled={w.running || !!w.cycle.length || !!w.busy}
          onClick={() => void w.save()}
        >
          保存配置
        </button>
        <button disabled={w.running || !!w.busy} onClick={w.resetConfig}>
          恢复配置
        </button>
      </div>
      <p
        className={w.dirty ? "config-status dirty" : "config-status"}
        role="status"
      >
        {w.dirty ? "◌ 配置已变更，请重新评估" : "✓ 当前配置已评估"}
      </p>
      <div className="dataset-panel">
        <div className="field-heading">
          <label>交易数据集</label>
          <span className="mono">{number(w.dataset?.size ?? 0)}</span>
        </div>
        <div className="dataset-choices">
          {[1000, 3000, 5000].map((n) => (
            <button
              disabled={w.running || !!w.busy}
              key={n}
              className={w.dataset?.size === n ? "selected" : ""}
              onClick={() => void w.resetData(n)}
            >
              {n / 1000}K
            </button>
          ))}
        </div>
        <p className="micro">300 个账户 / SEED {w.dataset?.seed ?? 42}</p>
        <div className="type-bars">
          {Object.entries(w.dataset?.transactions_by_type ?? {}).map(
            ([type, n]) => (
              <span
                key={type}
                title={`${type}: ${number(n)}`}
                style={{ flex: n }}
              />
            ),
          )}
        </div>
        <div className="micro spread">
          <span>买入 · 卖出 · 转账</span>
          <span>SQLite</span>
        </div>
      </div>
    </aside>
  );
}

function Risk({ w }: { w: Workbench }) {
  const t4 = w.run?.tasks.find((t) => t.id === "T4");
  const successful = t4?.status === "SUCCESS";
  const report = w.report;
  const maximum = Math.max(1, ...Object.values(report?.by_rule ?? {}));
  return (
    <section className="risk-section" id="risk">
      <Heading index="03">
        风控扫描结果
        <aside className="panel-meta">
          {w.run ? (
            <>
              <span className="mono">RUN / {w.run.id}</span>
              <span className={"status-tag " + (t4?.status ?? "")}>
                {symbol[t4?.status ?? "PENDING"]}{" "}
                {label[t4?.status ?? "PENDING"]}
              </span>
            </>
          ) : (
            <span>等待执行 T4</span>
          )}
        </aside>
      </Heading>
      <div className="risk-content">
        <div className="risk-summary">
          <div className="risk-head-number">
            <span className="micro">命中交易 / HITS</span>
            <strong>
              {successful ? number(report?.hit_count ?? 0) : "—"}
              <small>笔</small>
            </strong>
          </div>
          <div className="risk-substats">
            <span>
              已扫描 <b>{successful ? number(report?.scanned ?? 0) : "—"}</b>
            </span>
            <span>
              风险金额{" "}
              <b>{successful ? money(report?.risk_amount_cents ?? 0) : "—"}</b>
            </span>
          </div>
          <div className="rule-distribution">
            {["R1", "R2", "R3", "R4"].map((id, i) => (
              <button
                key={id}
                className={w.rule === id ? "active" : ""}
                disabled={!successful}
                aria-pressed={w.rule === id}
                onClick={() => {
                  w.setRule(w.rule === id ? "" : id);
                  w.setPage(1);
                }}
              >
                <span>
                  <b>{id}</b>
                  {["单笔大额", "高风险账户", "拆分转账", "高频异动"][i]}
                </span>
                <i>
                  <em
                    style={{
                      width: `${((report?.by_rule[id] ?? 0) / maximum) * 100}%`,
                    }}
                  />
                </i>
                <strong>{successful ? (report?.by_rule[id] ?? 0) : "—"}</strong>
              </button>
            ))}
          </div>
        </div>
        <div className="risk-details">
          <div className="risk-toolbar">
            <div className="filters" role="group" aria-label="风险等级筛选">
              {[
                ["", "全部等级"],
                ["HIGH", "高风险"],
                ["MEDIUM", "中风险"],
              ].map(([v, l]) => (
                <button
                  key={v}
                  disabled={!successful}
                  className={w.level === v ? "active" : ""}
                  aria-pressed={w.level === v}
                  onClick={() => {
                    w.setLevel(v);
                    w.setPage(1);
                  }}
                >
                  {l}
                </button>
              ))}
              {w.rule && (
                <button
                  onClick={() => {
                    w.setRule("");
                    w.setPage(1);
                  }}
                >
                  {w.rule} ×
                </button>
              )}
            </div>
            <span className="micro mono">
              {number(w.hits?.total ?? 0)} RECORDS
            </span>
          </div>
          {successful ? (
            <>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>流水号 / 账户</th>
                      <th>类型</th>
                      <th className="numeric">金额（CNY）</th>
                      <th>风险</th>
                      <th>规则</th>
                    </tr>
                  </thead>
                  <tbody>
                    {w.hits?.items.map((h) => (
                      <tr key={h.txn_id}>
                        <td>
                          <span className="txn mono">{h.txn_id}</span>
                          <small className="account mono">{h.account_id}</small>
                        </td>
                        <td>
                          {
                            { BUY: "买入", SELL: "卖出", TRANSFER: "转账" }[
                              h.txn_type
                            ]
                          }
                        </td>
                        <td className="numeric mono">
                          {money(h.amount_cents)}
                        </td>
                        <td>
                          <span className={"risk-level " + h.severity}>
                            {h.severity === "HIGH" ? "高风险" : "中风险"}
                          </span>
                        </td>
                        <td>
                          {h.rules.map((r) => (
                            <span key={r} className="rule-chip">
                              {r}
                            </span>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {w.hits?.total === 0 && (
                  <div className="no-matches">当前筛选无命中交易</div>
                )}
              </div>
              <div className="pagination">
                <span className="micro">规则分别计数 · 交易去重展示</span>
                <div>
                  <button
                    aria-label="上一页"
                    disabled={w.page <= 1}
                    onClick={() => w.setPage(w.page - 1)}
                  >
                    ←
                  </button>
                  <span className="mono">
                    {w.page} /{" "}
                    {Math.max(1, Math.ceil((w.hits?.total ?? 0) / 5))}
                  </span>
                  <button
                    aria-label="下一页"
                    disabled={w.page * 5 >= (w.hits?.total ?? 0)}
                    onClick={() => w.setPage(w.page + 1)}
                  >
                    →
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="risk-empty">
              <svg viewBox="0 0 100 70" aria-hidden="true">
                <path
                  d="M5 60 50 5l45 55ZM5 60 70 40 50 5 35 45 95 60M35 45 70 40"
                  fill="none"
                  stroke="currentColor"
                />
              </svg>
              <div>
                <strong>
                  {t4?.status === "RUNNING"
                    ? `正在扫描 · ${t4.progress}/${t4.total_batches} 批`
                    : t4?.status === "FAILED"
                      ? "扫描中断，结果未提交"
                      : t4?.status === "SKIPPED"
                        ? "上游失败，扫描已跳过"
                        : "将数据转化为风险证据"}
                </strong>
                <p>
                  {t4?.error ?? "启动执行后，在此查看规则命中与异常交易明细。"}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function History({ w, close }: { w: Workbench; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key === "Tab") {
        const nodes = ref.current?.querySelectorAll<HTMLButtonElement>(
          "button:not(:disabled)",
        );
        if (!nodes?.length) return;
        const first = nodes[0],
          last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
        if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    return () => {
      document.removeEventListener("keydown", handler);
      previous?.focus();
    };
  }, [close]);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        className="history-drawer"
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-title"
      >
        <header>
          <div>
            <span className="eyebrow">ARCHIVE / RUN HISTORY</span>
            <h2 id="history-title">运行档案</h2>
          </div>
          <button aria-label="关闭运行历史" onClick={close}>
            ×
          </button>
        </header>
        <div className="history-list">
          {w.history.length === 0 ? (
            <p className="history-empty">
              完成一次执行后，这里会保留配置、排期和风控结果。
            </p>
          ) : (
            w.history.map((r, i) => (
              <button
                className="history-item"
                key={r.id}
                disabled={w.running}
                onClick={() => {
                  void w.openHistory(r.id);
                  close();
                }}
              >
                <span className="history-index">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <div>
                  <b className="mono">{r.id}</b>
                  <p>
                    {new Date(r.started_at).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                      hour12: false,
                    })}
                  </p>
                  <small>
                    {number(r.dataset.size)} 笔 / {r.max_workers} WORKERS /{" "}
                    {r.fail_task_id ? "故障 " + r.fail_task_id : "正常执行"}
                  </small>
                </div>
                <span className={"history-result " + r.status}>
                  {label[r.status]}
                  <strong>{ms(r.actual_ms)}</strong>
                </span>
                <span>↗</span>
              </button>
            ))
          )}
        </div>
        <footer>完整配置与结果按运行快照保存</footer>
      </div>
    </div>
  );
}

export default function App() {
  const w = useWorkbench(),
    [hover, setHover] = useState(""),
    [historyOpen, setHistoryOpen] = useState(false);
  const p = w.plan;
  const scenario = !!p?.impact.fail_task;
  const savings = p ? Math.round((1 - p.parallel_ms / p.serial_ms) * 100) : 0;
  const visibleRun = w.run && (w.historical || !w.dirty) ? w.run : null;
  return (
    <div className="app">
      <nav className="rail" aria-label="工作区导航">
        <a className="rail-logo" href="#" aria-label="FinBatch 工作台">
          <Glyph />
        </a>
        <a
          className="rail-nav active"
          href="#workspace"
          aria-label="调度工作台"
        >
          <span>⊞</span>
          <small>01</small>
        </a>
        <a className="rail-nav" href="#risk" aria-label="风控结果">
          <span>⌁</span>
          <small>02</small>
        </a>
        <button
          className="rail-nav"
          onClick={() => {
            void w.loadHistory();
            setHistoryOpen(true);
          }}
          aria-label="运行历史"
        >
          <span>◷</span>
          <small>03</small>
        </button>
        <div className="rail-caption">SYSTEMS / DATA / DECISIONS</div>
        <span className="rail-bottom">CN</span>
      </nav>
      <header className="topbar">
        <a href="#" className="brand">
          FINBATCH<span>®</span>
        </a>
        <span className="topbar-divider" />
        <span className="product-name">金融日终风控调度工作台</span>
        <div className="topbar-right">
          <span className={"connection " + (w.running ? "live" : "")}>
            <i />
            {w.connection}
          </span>
          <span className="today mono">
            {new Date().toLocaleDateString("en-CA", {
              timeZone: "Asia/Shanghai",
            })}
          </span>
          <button
            className="history-button"
            onClick={() => {
              void w.loadHistory();
              setHistoryOpen(true);
            }}
          >
            运行档案 <span>↗</span>
          </button>
        </div>
      </header>
      <main id="workspace">
        <section className="hero">
          <div className="hero-title">
            <span className="eyebrow">END-OF-DAY / RISK ORCHESTRATION</span>
            <h1>
              RISK<span>/</span>
              <br />
              CONTROL<span className="title-dot">.</span>
            </h1>
            <p>预演每条路径，掌握每次执行。</p>
          </div>
          <div className="hero-measure">
            <div className="measure-caption">
              <span>{scenario ? "故障场景终止时间" : "预计并行工期"}</span>
              <span className="mono">
                PARALLEL /{" "}
                {String(w.historical ? w.run?.max_workers : w.workers).padStart(
                  2,
                  "0",
                )}{" "}
                WORKERS
              </span>
            </div>
            <div className="measure-number">
              {p ? (p.parallel_ms / 1000).toFixed(3) : "—"}
              <small>s</small>
              <span className="measure-arrow">↗</span>
            </div>
            <div className="comparison">
              <div>
                <span>{scenario ? "全图" : "串行"}</span>
                <i style={{ width: "100%" }} />
                <b>{p ? ms(p.serial_ms) : "—"}</b>
              </div>
              <div className="parallel">
                <span>{scenario ? "终止" : "并行"}</span>
                <i
                  style={{
                    width: `${p ? (p.parallel_ms / p.serial_ms) * 100 : 0}%`,
                  }}
                />
                <b>{p ? ms(p.parallel_ms) : "—"}</b>
              </div>
            </div>
          </div>
          <div className="hero-side">
            <span className="eyebrow">
              {scenario ? "CASCADE IMPACT" : "EFFICIENCY GAIN"}
            </span>
            <strong>
              {scenario ? p?.impact.skipped.length : savings}
              <small>{scenario ? "任务" : "%"}</small>
            </strong>
            <span>{scenario ? "下游熔断影响" : "预计节省耗时"}</span>
            <div className="hero-barcode" />
            <div className="hero-coordinates">
              <span>06 TASKS</span>
              <span>04 RULES</span>
            </div>
          </div>
        </section>
        <div className="workbench">
          <Controls w={w} />
          <div className="main-panels">
            <div className="execution-bar" aria-live="polite">
              <div>
                <i
                  className={"run-indicator " + (w.running ? "running" : "")}
                />
                <b>{visibleRun ? label[visibleRun.status] : "调度预演"}</b>
                <span>
                  {visibleRun
                    ? visibleRun.id
                    : w.dirty
                      ? "参数已修改"
                      : "依赖图已就绪"}
                </span>
                {w.historical && (
                  <>
                    <span className="archive-tag">历史快照</span>
                    <button className="return-current" onClick={w.leaveHistory}>
                      返回当前配置 ↗
                    </button>
                  </>
                )}
              </div>
              <div>
                <span>
                  实际{" "}
                  <b className="mono">
                    {visibleRun
                      ? ms(w.running ? w.elapsed : visibleRun.actual_ms)
                      : "—"}
                  </b>
                </span>
                <span>
                  {scenario ? "故障预演" : "加速比"}{" "}
                  <b className="mono">
                    {scenario
                      ? p?.impact.fail_task
                      : (p?.speedup.toFixed(2) ?? "—") + "×"}
                  </b>
                </span>
              </div>
            </div>
            {(w.error || w.cycle.length > 0) && (
              <div className="error-banner" role="alert">
                <span>
                  × {w.error}
                  {w.cycle.length > 0 && <b>{w.cycle.join(" → ")}</b>}
                </span>
                <button
                  aria-label="关闭错误提示"
                  onClick={() => w.setError("")}
                >
                  ×
                </button>
              </div>
            )}
            {scenario && p && (
              <div className="impact-banner">
                <b>故障预演 / {p.impact.fail_task}</b>
                <span>
                  跳过 {p.impact.skipped.join("、") || "无"} · 独立分支继续执行
                </span>
              </div>
            )}
            <div className="visual-panels">
              <section className="graph-panel">
                <Heading index="02/A">
                  任务依赖拓扑
                  <aside className="legend">
                    <i />
                    关键路径
                  </aside>
                </Heading>
                {w.tasks.length ? (
                  <Graph
                    w={{ ...w, run: visibleRun }}
                    hover={hover}
                    setHover={setHover}
                  />
                ) : (
                  <div className="loading-grid">正在载入执行图…</div>
                )}
                <div className="critical-path">
                  <span>CRITICAL PATH</span>
                  <div>
                    {p?.critical_path.map((id, i) => (
                      <span key={id}>
                        {i > 0 && <i>→</i>}
                        <b>{id}</b>
                      </span>
                    ))}
                  </div>
                  <small>{p ? ms(p.dependency_ms) : "—"}</small>
                </div>
              </section>
              <section className="timeline-panel">
                <Heading index="02/B">
                  执行时间轴
                  <aside className="micro mono">
                    {w.running ? "LIVE / " + ms(w.elapsed) : "TIME / ms"}
                  </aside>
                </Heading>
                {p ? (
                  <Timeline
                    w={{ ...w, run: visibleRun }}
                    hover={hover}
                    setHover={setHover}
                  />
                ) : (
                  <div className="loading-grid">选择参数后点击调度评估</div>
                )}
                <div className="timeline-legend">
                  <span>
                    <i className="ghost" />
                    预计
                  </span>
                  <span>
                    <i className="solid" />
                    实际
                  </span>
                  <span>
                    <i className="hatch" />
                    资源等待
                  </span>
                  <span>
                    <i className="whisker" />
                    浮动
                  </span>
                </div>
              </section>
            </div>
            <Risk
              w={{
                ...w,
                run: visibleRun,
                report: visibleRun ? w.report : null,
                hits: visibleRun ? w.hits : null,
              }}
            />
          </div>
        </div>
        <footer className="page-footer">
          <span>FINBATCH / FINANCIAL SYSTEMS LAB</span>
          <span>
            依赖清晰 · 执行可见 · 结果可追溯 <b>↗</b>
          </span>
        </footer>
      </main>
      {w.toast && (
        <div className="toast" role="status">
          <span>✓</span>
          {w.toast}
          <button aria-label="关闭反馈" onClick={() => w.notify("")}>
            ×
          </button>
        </div>
      )}
      {historyOpen && <History w={w} close={() => setHistoryOpen(false)} />}
    </div>
  );
}
