import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BatteryMedium, Braces, Check, ChevronDown, Copy, Crosshair, Download, Layers, Monitor, PanelBottom, Pause, Play,
  Plug, Plus, Search, SquareTerminal, StepForward, Trash2, Undo2, Unplug, Upload, X, type LucideIcon,
} from "lucide-react";
import { fmtPanel, parseFreq } from "../rf";

const ICONS = {
  play: Play, pause: Pause, single: StepForward, plug: Plug, unplug: Unplug, target: Crosshair,
  download: Download, upload: Upload, screen: Monitor, terminal: SquareTerminal, plus: Plus, close: X,
  check: Check, chevron: ChevronDown, layers: Layers, search: Search, back: Undo2, copy: Copy,
  battery: BatteryMedium, trash: Trash2, dock: PanelBottom, bolt: Braces,
} satisfies Record<string, LucideIcon>;

export function Icon({ name, size = 16 }: { name: keyof typeof ICONS; size?: number }) {
  const C = ICONS[name];
  return <C size={size} strokeWidth={1.5} aria-hidden="true" />;
}

/** Small ring spinner for work in progress. */
export const Spinner = ({ size = 14 }: { size?: number }) => (
  <i className="spinner" style={{ width: size, height: size }} role="progressbar" aria-label="Working" />
);

export function Button({ icon, children, variant = "default", ...rest }: {
  icon?: keyof typeof ICONS; variant?: "default" | "primary" | "ghost" | "danger"; children?: ReactNode;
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

export function Field({ label, hint, inline, children }: { label: string; hint?: ReactNode; inline?: boolean; children: ReactNode }) {
  return (
    <label className={`field${inline ? " field-inline" : ""}`}>
      <span className="field-label">{label}{hint && <span className="field-hint">{hint}</span>}</span>
      {children}
    </label>
  );
}

/** Text input that commits on Enter/blur and reverts invalid text. */
export function CommitInput({ value, format, parse, onCommit, className = "input", ...rest }: {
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
    <input className={`${className}${bad ? " input-bad" : ""}`} value={text} spellCheck={false} {...rest}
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
  <CommitInput {...p} className="input input-mono" format={fmtPanel} parse={parseFreq} />
);

export const NumberInput = (p: { value: number; onCommit: (v: number) => void; digits?: number; "aria-label"?: string }) => (
  <CommitInput value={p.value} onCommit={p.onCommit} aria-label={p["aria-label"]}
    format={(v) => (p.digits != null ? v.toFixed(p.digits) : String(v))}
    parse={(s) => (s.trim() === "" ? NaN : Number(s))} />
);

export function Menu({ label, icon, items }: {
  label: string; icon?: keyof typeof ICONS; items: ({ label: string; onClick: () => void; disabled?: boolean } | "sep")[];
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
