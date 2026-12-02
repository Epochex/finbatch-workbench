/* 故障注入二级面板：打开时遮挡工作台其余部分，确认后收回。
 * 三步：目标节点 → 故障类型 → 触发进度；下方实时给出时间与影响范围的预判。 */
import { useEffect, useRef, useState } from "react";
import { Button, Icon, RangeField } from "./hud";
import { ms, number } from "./lib";
import type { FaultType, Task } from "./types";
import type { Workbench } from "./useWorkbench";

export const FAULTS: Record<FaultType, { label: string; code: string; desc: string }> = {
  EXCEPTION: { label: "程序异常", code: "ERR", desc: "运行到指定进度抛出未处理异常，立即判定失败。" },
  TIMEOUT: { label: "执行超时", code: "T/O", desc: "运行到指定进度后停止响应，一直占用槽位，直到超时上限（预估 ×3 + 1.5 s）才被终止。" },
  DATA: { label: "数据校验失败", code: "DQ", desc: "在指定进度发现不合法记录，主动中止，避免把脏数据写给下游。" },
  OOM: { label: "内存溢出", code: "OOM", desc: "在指定进度内存超出配额，进程被系统终止。" },
};
const PRESETS = [0, 25, 50, 75, 90];

function downstream(tasks: Task[], id: string) {
  const out = new Set<string>([id]);
  for (let i = 0; i < tasks.length; i++)
    for (const t of tasks) if (t.deps.some((d) => out.has(d))) out.add(t.id);
  out.delete(id);
  return [...out].sort();
}

export function FaultDialog({ w, close }: { w: Workbench; close: () => void }) {
  const [target, setTarget] = useState(w.failure || "T4");
  const [type, setType] = useState<FaultType>(w.faultType);
  const [at, setAt] = useState(w.faultAt);
  const [leaving, setLeaving] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const tasks = w.tasks;
  const task = tasks.find((t) => t.id === target);
  const pt = w.plan?.tasks.find((t) => t.id === target);
  const est = pt?.duration_ms ?? task?.duration_ms ?? 0;
  const limit = est * 3 + 1500;
  const skip = downstream(tasks, target);
  const safe = tasks.map((t) => t.id).filter((x) => x !== target && !skip.includes(x));
  const runFor = type === "TIMEOUT" ? limit : Math.max(1, Math.floor((est * at) / 100));

  const dismiss = (apply?: () => void) => {
    setLeaving(true);
    window.setTimeout(() => {
      apply?.();
      close();
    }, 180);
  };
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        dismiss();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={"fault-layer" + (leaving ? " leaving" : "")}>
      <div className="fault-backdrop" onClick={() => dismiss()} />
      <div className="fault-sheet" role="dialog" aria-modal="true" aria-labelledby="fault-title" ref={panel}>
        <header className="fault-head">
          <span className="code">[C]</span>
          <h2 id="fault-title">故障注入</h2>
          <button className="icon-btn" aria-label="取消" onClick={() => dismiss()}>
            <Icon name="close" size={18} />
          </button>
        </header>

        <section className="fault-step">
          <h3>
            <i>01</i>目标节点
          </h3>
          <div className="fault-nodes" role="radiogroup" aria-label="目标节点">
            {tasks.map((t, i) => {
              const n = downstream(tasks, t.id).length;
              return (
                <button
                  key={t.id}
                  role="radio"
                  aria-checked={target === t.id}
                  className={target === t.id ? "on" : ""}
                  data-autofocus={target === t.id || (!target && i === 0) ? "" : undefined}
                  onClick={() => setTarget(t.id)}
                >
                  <b>{t.id}</b>
                  <span>{t.name}</span>
                  <small>{n ? `波及 ${n} 个下游` : "末端，无下游"}</small>
                </button>
              );
            })}
          </div>
        </section>

        <section className="fault-step">
          <h3>
            <i>02</i>故障类型
          </h3>
          <div className="fault-types" role="radiogroup" aria-label="故障类型">
            {(Object.keys(FAULTS) as FaultType[]).map((k) => (
              <button key={k} role="radio" aria-checked={type === k} className={type === k ? "on" : ""} onClick={() => setType(k)}>
                <em>{FAULTS[k].code}</em>
                <span>
                  <b>{FAULTS[k].label}</b>
                  <small>{FAULTS[k].desc}</small>
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="fault-step">
          <h3>
            <i>03</i>触发进度
          </h3>
          <RangeField label="触发进度" value={at} min={0} max={99} unit="%" marks={PRESETS} format={(v) => `${v}%`} onCommit={setAt} />
          <div className="fault-gauge" aria-hidden="true">
            <span className="fg-run" style={{ width: `${at}%` }} />
            {type === "TIMEOUT" && <span className="fg-hang" style={{ left: `${at}%` }} />}
            <i style={{ left: `${at}%` }} />
          </div>
        </section>

        <section className="fault-forecast" aria-live="polite">
          <p>
            <b>{target}</b> {task?.name} 预估 {ms(est)}。
            {type === "TIMEOUT" ? (
              <>
                运行到 {at}% 后卡住，占用槽位直到 <b>{number(limit)} ms</b> 上限才判定失败，比正常耗时多占 {ms(limit - est)}。
              </>
            ) : (
              <>
                开工后约 <b>{number(runFor)} ms</b> 在 {at}% 处以「{FAULTS[type].label}」失败。
              </>
            )}
          </p>
          <p>
            {skip.length ? (
              <>
                熔断跳过 <b className="red">{skip.join("、")}</b>
              </>
            ) : (
              "没有下游任务会被跳过"
            )}
            ；{safe.length ? `${safe.join("、")} 不受影响` : "其余任务均受影响"}。
            {(target === "T4" || skip.includes("T4")) && " T4 不会产出风控结果。"}
          </p>
        </section>

        <footer className="fault-foot">
          {w.failure && (
            <Button icon="reset" onClick={() => dismiss(() => w.configureFault("", "EXCEPTION", 50))}>
              清除故障
            </Button>
          )}
          <span className="spacer" />
          <Button onClick={() => dismiss()}>取消</Button>
          <button className="fault-confirm" onClick={() => dismiss(() => w.configureFault(target, type, at))}>
            确认注入
            <Icon name="right" size={18} />
          </button>
        </footer>
      </div>
    </div>
  );
}
