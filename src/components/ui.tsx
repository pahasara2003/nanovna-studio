import { useEffect, useRef, useState, type ReactNode } from "react";
import { fmtFreq, parseFreq } from "../rf";

const PATHS: Record<string, string> = {
  play: "M7 5v14l11-7z",
  pause: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z",
  single: "M6 5v14M10 5v14l9-7z",
  plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  unplug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4M3 3l18 18",
  target: "M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 1 0 8a4 4 0 1 1 0-8",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  upload: "M12 20V9M7 14l5-5 5 5M5 4h14",
  screen: "M4 5h16v11H4zM9 20h6M12 16v4",
  terminal: "M4 5h16v14H4zM8 10l3 2-3 2M13 15h3",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  check: "M5 12.5l4.5 4.5L19 7",
  chevron: "M8 10l4 4 4-4",
  layers: "M12 4l8 4.5-8 4.5-8-4.5zM4 13l8 4.5 8-4.5",
  search: "M10.5 4a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13M15.5 15.5L20 20",
  back: "M10 7l-5 5 5 5M5 12h10a4 4 0 0 1 4 4v1",
  copy: "M8 8h11v12H8zM5 16V4h11",
  battery: "M3 8h15v8H3zM20 11v2",
  trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  dock: "M4 5h16v14H4zM4 14h16",
  bolt: "M13 3L5 13h6l-1 8 8-10h-6z",
};

export function Icon({ name, size = 16 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      className={name === "play" || name === "pause" || name === "single" ? "icon-fill" : undefined}>
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Button({ icon, children, variant = "default", ...rest }: {
  icon?: string; variant?: "default" | "primary" | "ghost" | "danger"; children?: ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`btn btn-${variant}${children ? "" : " btn-icon"}`} {...rest}>
      {icon && <Icon name={icon} />}
      {children && <span>{children}</span>}
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: string; title?: string }[]; onChange: (v: T) => void; label?: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} title={o.title}
          className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}{hint && <span className="field-hint">{hint}</span>}</span>
      {children}
    </label>
  );
}

/** Text input that commits on Enter/blur and reverts invalid text. */
export function CommitInput({ value, format, parse, onCommit, ...rest }: {
  value: number; format: (v: number) => string; parse: (s: string) => number; onCommit: (v: number) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [text, setText] = useState(format(value));
  const [bad, setBad] = useState(false);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(format(value));
  }, [value, format]);
  const commit = () => {
    const v = parse(text);
    if (isFinite(v)) {
      setBad(false);
      if (v !== value) onCommit(v);
      setText(format(v));
    } else {
      setBad(true);
    }
  };
  return (
    <input className={`input${bad ? " input-bad" : ""}`} value={text} spellCheck={false} {...rest}
      onFocus={(e) => { focused.current = true; e.currentTarget.select(); }}
      onBlur={() => { focused.current = false; commit(); }}
      onChange={(e) => { setText(e.target.value); setBad(false); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") { setText(format(value)); setBad(false); e.currentTarget.blur(); }
      }} />
  );
}

export const FreqInput = (p: { value: number; onCommit: (v: number) => void; "aria-label"?: string }) => (
  <CommitInput {...p} format={fmtFreq} parse={parseFreq} />
);

export const NumberInput = (p: { value: number; onCommit: (v: number) => void; digits?: number; "aria-label"?: string }) => (
  <CommitInput value={p.value} onCommit={p.onCommit} aria-label={p["aria-label"]}
    format={(v) => (p.digits != null ? v.toFixed(p.digits) : String(v))}
    parse={(s) => (s.trim() === "" ? NaN : Number(s))} />
);

export function Menu({ label, icon, items }: {
  label: string; icon?: string; items: ({ label: string; onClick: () => void; disabled?: boolean } | "sep")[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <Button icon={icon} variant="ghost" aria-haspopup="menu" aria-expanded={open} title={label} aria-label={label} onClick={() => setOpen(!open)}>
        {label}
      </Button>
      {open && (
        <div className="menu-pop" role="menu">
          {items.map((it, i) =>
            it === "sep" ? <div key={i} className="menu-sep" /> : (
              <button key={i} role="menuitem" type="button" disabled={it.disabled}
                onClick={() => { setOpen(false); it.onClick(); }}>
                {it.label}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog${wide ? " dialog-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <header className="dialog-head">
          <h2>{title}</h2>
          <Button icon="close" variant="ghost" aria-label="Close" onClick={onClose} />
        </header>
        <div className="dialog-body">{children}</div>
      </div>
    </div>
  );
}
