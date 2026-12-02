/* 海报式组件：线框按钮、主操作条、分区标题、分段条、选择条、开关、数字滚动。
 * 视觉原则：无卡片底板、无切角；用细线、留白、黑块与电光黄色块组织信息。 */
import { useEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from "react";

const reduced = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ---------- 1.5px 描边线性图标 ---------- */
const paths: Record<string, ReactNode> = {
  play: <path d="M5 12h13M13 6l6 6-6 6" />,
  eval: (
    <>
      <path d="M4 18 9.5 11l4 3.5L20 6" />
      <path d="M15 6h5v5" />
    </>
  ),
  history: (
    <>
      <path d="M4 12a8 8 0 1 0 2.4-5.7" />
      <path d="M4 4v4h4M12 8v4.5l3 2" />
    </>
  ),
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  down: <path d="M12 5v14M6 13l6 6 6-6" />,
  left: <path d="M19 12H5M11 6l-6 6 6 6" />,
  right: <path d="M5 12h14M13 6l6 6-6 6" />,
  target: (
    <>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
    </>
  ),
  reset: (
    <>
      <path d="M5 12a7 7 0 1 0 2-4.9" />
      <path d="M5 4v4h4" />
    </>
  ),
  save: (
    <>
      <path d="M5 4h11l3 3v13H5z" />
      <path d="M8 4v5h7V4" />
    </>
  ),
  fault: (
    <>
      <path d="M12 3 2.5 20h19z" />
      <path d="M12 10v4.5M12 17v.5" />
    </>
  ),
};

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="square"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

/* ---------- 线框按钮 ---------- */
export function Button({
  icon,
  children,
  className = "",
  keycap,
  signal,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: string;
  keycap?: string;
  signal?: boolean;
}) {
  return (
    <button className={"btn " + className} {...rest}>
      {children && <span>{children}</span>}
      {icon && <Icon name={icon} size={16} />}
      {keycap && (
        <kbd className="keycap" aria-hidden="true">
          {keycap}
        </kbd>
      )}
      {signal && <i className="signal-dot" aria-hidden="true" />}
    </button>
  );
}

/* ---------- 主操作：整条黑块，悬停变电光黄 ---------- */
export function PrimaryAction({
  label,
  hint,
  icon,
  keycap,
  active,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  hint?: string;
  icon: string;
  keycap?: string;
  active?: boolean;
}) {
  return (
    <button className={"primary-action" + (active ? " active" : "")} {...rest}>
      <span className="pa-text">
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
      {keycap && (
        <kbd className="keycap" aria-hidden="true">
          {keycap}
        </kbd>
      )}
      <Icon name={icon} size={26} />
    </button>
  );
}

/* ---------- 分区：[01] 标题 + 粗黑线 ---------- */
export function Section({
  code,
  title,
  aside,
  menu,
  className = "",
  children,
  id,
}: {
  code: string;
  title: ReactNode;
  aside?: ReactNode;
  menu?: { label: string; icon: string; onSelect: () => void; disabled?: boolean }[];
  className?: string;
  children: ReactNode;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <section className={"section " + className} id={id}>
      <header className="section-head">
        <h2>
          <span className="code">[{code}]</span>
          {title}
        </h2>
        <div className="section-aside">
          {aside}
          {menu && (
            <div className="menu" ref={ref}>
              <button
                className="icon-btn"
                aria-label="更多操作"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                <Icon name="more" size={18} />
              </button>
              {open && (
                <div className="menu-pop" role="menu">
                  {menu.map((m) => (
                    <button
                      role="menuitem"
                      key={m.label}
                      disabled={m.disabled}
                      onClick={() => {
                        setOpen(false);
                        m.onSelect();
                      }}
                    >
                      <Icon name={m.icon} size={15} />
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </header>
      {children}
    </section>
  );
}

/* ---------- 分段刻度条 ---------- */
export function SegmentBar({
  value,
  total,
  segments,
  tone = "ink",
  label,
}: {
  value: number;
  total: number;
  segments?: number;
  tone?: "ink" | "accent" | "red";
  label?: string;
}) {
  const n = segments ?? total;
  const filled = total > 0 ? Math.round((value / total) * n) : 0;
  return (
    <span
      className={"segment-bar " + tone}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={value}
    >
      {Array.from({ length: n }, (_, i) => (
        <i key={i} className={i < filled ? "on" : ""} />
      ))}
    </span>
  );
}

/* ---------- 选择条：选中为电光黄色块，色块平移 ---------- */
export function SelectBar<T extends string | number>({
  options,
  value,
  onChange,
  label,
  disabled,
}: {
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
}) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  return (
    <div
      className="select-bar"
      role="radiogroup"
      aria-label={label}
      style={{ "--n": options.length, "--i": index } as CSSProperties}
    >
      <span className="select-thumb" aria-hidden="true" />
      {options.map((o) => (
        <button
          key={String(o.value)}
          role="radio"
          aria-checked={o.value === value}
          disabled={disabled}
          className={o.value === value ? "on" : ""}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ---------- 明暗切换 ---------- */
export function ThemeSwitch({ dark, onChange }: { dark: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      className={"theme-switch" + (dark ? " dark" : "")}
      role="switch"
      aria-checked={dark}
      aria-label="深色模式"
      onClick={() => onChange(!dark)}
    >
      <span>LIGHT</span>
      <span>DARK</span>
    </button>
  );
}

/* ---------- 数字滚动 ---------- */
export function CountUp({
  value,
  format = (v: number) => Math.round(v).toLocaleString("zh-CN"),
  duration = 600,
}: {
  value: number;
  format?: (v: number) => string;
  duration?: number;
}) {
  const [shown, setShown] = useState(reduced() ? value : 0);
  const from = useRef(shown);
  useEffect(() => {
    if (reduced()) {
      setShown(value);
      return;
    }
    const start = performance.now(),
      origin = from.current;
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const v = origin + (value - origin) * (1 - Math.pow(1 - t, 3));
      from.current = v;
      setShown(v);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value, duration]);
  return <>{format(shown)}</>;
}

/* ---------- 大数字 + 小分母 ---------- */
export function Ratio({
  value,
  total,
  unit,
  size = "xl",
}: {
  value: ReactNode;
  total?: ReactNode;
  unit?: string;
  size?: "xl" | "lg" | "md";
}) {
  return (
    <span className={"ratio " + size}>
      <b>{value}</b>
      {total !== undefined && (
        <small>
          <i>/</i>
          {total}
        </small>
      )}
      {unit && <em>{unit}</em>}
    </span>
  );
}

/* ---------- 装饰：条形码 ---------- */
export function Barcode({ seed = "FINBATCH" }: { seed?: string }) {
  const bars = [...seed.repeat(3)].map((c, i) => ((c.charCodeAt(0) * (i + 3)) % 4) + 1);
  return (
    <span className="barcode" aria-hidden="true">
      {bars.map((w, i) => (
        <i key={i} style={{ width: w }} />
      ))}
    </span>
  );
}

/* ---------- 滑条 + 数字输入：拖动粗调，输入精调；松手或回车才提交 ---------- */
export function RangeField({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  marks = [],
  disabled,
  onCommit,
  format = (v: number) => v.toLocaleString("zh-CN"),
  inputMax,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  /** 数字框允许超出滑条的上限；超出时滑条收起，只保留自定义数值 */
  inputMax?: number;
  step?: number;
  unit?: string;
  marks?: number[];
  disabled?: boolean;
  onCommit: (v: number) => void;
  format?: (v: number) => string;
}) {
  const [draft, setDraft] = useState(value);
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setDraft(value);
    setText(String(value));
  }, [value]);
  const top = inputMax ?? max;
  const clamp = (v: number, hi = top) => Math.min(hi, Math.max(min, Math.round(v / step) * step));
  const commit = (v: number) => {
    const n = clamp(v);
    setDraft(n);
    setText(String(n));
    if (n !== value) onCommit(n);
  };
  const pct = ((Math.min(draft, max) - min) / (max - min)) * 100;
  const beyond = draft > max;
  return (
    <div className={"range-field" + (beyond ? " beyond" : "") + (disabled ? " disabled" : "")}>
      <div className="range-track" style={{ "--p": `${pct}%` } as CSSProperties} aria-hidden={beyond || undefined}>
        <span className="range-fill" aria-hidden="true" />
        {marks.map((m) => (
          <button
            key={m}
            type="button"
            className={"range-mark" + (m === draft ? " on" : "")}
            style={{ left: `${((m - min) / (max - min)) * 100}%` }}
            disabled={disabled || beyond}
            onClick={() => commit(m)}
            tabIndex={-1}
          >
            <i aria-hidden="true" />
            <span>{format(m)}</span>
          </button>
        ))}
        <input
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={Math.min(draft, max)}
          disabled={disabled || beyond}
          tabIndex={beyond ? -1 : undefined}
          onChange={(e) => {
            setDraft(Number(e.target.value));
            setText(e.target.value);
          }}
          onPointerUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
          onKeyUp={(e) => commit(Number((e.target as HTMLInputElement).value))}
          onBlur={(e) => !beyond && commit(Number(e.target.value))}
        />
      </div>
      <div className="range-input">
        {inputMax != null && (
          <span className="range-custom" aria-hidden={!beyond || undefined}>
            自定义
            <button
              type="button"
              tabIndex={beyond ? 0 : -1}
              disabled={disabled || !beyond}
              onClick={(e) => {
                e.preventDefault();
                commit(max);
              }}
            >
              ← 回到滑条
            </button>
          </span>
        )}
        <input
          type="number"
          inputMode="numeric"
          aria-label={label + "（输入）"}
          min={min}
          max={top}
          step={step}
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => commit(Number(text) || min)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              commit(Number(text) || min);
              e.currentTarget.blur();
            }
            if (e.key === "Escape") setText(String(draft));
          }}
        />
        {unit && <em>{unit}</em>}
      </div>
    </div>
  );
}
