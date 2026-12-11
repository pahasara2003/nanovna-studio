import { useState } from "react";
import { api, type Correction } from "../api";
import { previousRange, refreshSettings, run, updateConfig } from "../actions";
import { fmtFreq } from "../rf";
import { set, useStore, type Layout } from "../store";
import { Button, Field, FreqInput, NumberInput, Segmented } from "./ui";

const PRESETS: [string, number, number][] = [
  ["Full range", 50e3, 900e6],
  ["Extended to 1.5 GHz", 50e3, 1.5e9],
  ["HF 1–30 MHz", 1e6, 30e6],
  ["160 m", 1.8e6, 2.0e6],
  ["80 m", 3.5e6, 4.0e6],
  ["40 m", 7.0e6, 7.3e6],
  ["20 m", 14.0e6, 14.35e6],
  ["15 m", 21.0e6, 21.45e6],
  ["10 m", 28.0e6, 29.7e6],
  ["6 m", 50e6, 54e6],
  ["FM broadcast", 88e6, 108e6],
  ["Airband", 118e6, 137e6],
  ["2 m", 144e6, 148e6],
  ["70 cm", 420e6, 450e6],
  ["LoRa / ISM 868–915", 863e6, 928e6],
  ["ADS-B 1090", 1.0e9, 1.2e9],
];

const BANDWIDTHS = [4000, 2000, 1000, 500, 333, 100, 50, 30, 10];
const POWERS: [number, string][] = [[255, "Auto"], [0, "2 mA"], [1, "4 mA"], [2, "6 mA"], [3, "8 mA"]];
const LAYOUTS: { value: Layout; label: string; title: string }[] = [
  { value: "1", label: "1", title: "One chart" },
  { value: "2h", label: "1|1", title: "Two side by side" },
  { value: "2v", label: "1/1", title: "Two stacked" },
  { value: "3", label: "1+2", title: "One large, two small" },
  { value: "4", label: "2×2", title: "Four charts" },
];

export default function Sidebar() {
  const status = useStore((s) => s.status);
  const settings = useStore((s) => s.settings);
  const layout = useStore((s) => s.layout);
  const history = useStore((s) => s.rangeHistory);
  const frame = useStore((s) => s.frame);
  const [mode, setMode] = useState<"startstop" | "centerspan">("startstop");
  const c = status?.config;
  const off = !status?.connected;

  const center = c ? (c.start + c.stop) / 2 : 0;
  const span = c ? c.stop - c.start : 0;
  const segments = c && status?.device ? Math.ceil(c.points / status.device.max_points) : 1;

  return (
    <aside className="sidebar">
      <section className="side-section">
        <h3>Sweep</h3>
        <Segmented label="Frequency entry" value={mode} onChange={setMode}
          options={[{ value: "startstop", label: "Start / Stop" }, { value: "centerspan", label: "Center / Span" }]} />
        {c && (mode === "startstop" ? (
          <div className="stack">
            <Field label="Start" inline><FreqInput aria-label="Start frequency" value={c.start} onCommit={(v) => updateConfig({ start: v })} /></Field>
            <Field label="Stop" inline><FreqInput aria-label="Stop frequency" value={c.stop} onCommit={(v) => updateConfig({ stop: v })} /></Field>
          </div>
        ) : (
          <div className="stack">
            <Field label="Center" inline><FreqInput aria-label="Center frequency" value={center} onCommit={(v) => updateConfig({ start: Math.round(v - span / 2), stop: Math.round(v + span / 2) })} /></Field>
            <Field label="Span" inline><FreqInput aria-label="Span" value={span} onCommit={(v) => updateConfig({ start: Math.round(center - v / 2), stop: Math.round(center + v / 2) })} /></Field>
          </div>
        ))}
        <div className="row2">
          <Field label="Points" hint={segments > 1 ? `${segments} scans` : undefined}>
            <select className="select" value={c?.points ?? 201} disabled={!c} onChange={(e) => updateConfig({ points: +e.target.value })}>
              {[...new Set([51, 101, 201, 401, 801, 1001, 1601, 2001, 4001, c?.points ?? 201])].sort((a, b) => a - b).map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="Averaging">
            <select className="select" value={c?.averaging ?? 1} disabled={!c} onChange={(e) => updateConfig({ averaging: +e.target.value })}>
              {[1, 2, 4, 8, 16, 32].map((n) => <option key={n} value={n}>{n === 1 ? "Off" : `${n} sweeps`}</option>)}
            </select>
          </Field>
        </div>
        <div className="row-actions">
          <select className="select" value="" disabled={!c} aria-label="Band presets"
            onChange={(e) => { const p = PRESETS[+e.target.value]; if (p) updateConfig({ start: p[1], stop: p[2] }); }}>
            <option value="" disabled>Band presets</option>
            {PRESETS.map(([n, a, b], i) => <option key={n} value={i}>{n} · {fmtFreq(a)}–{fmtFreq(b)}</option>)}
          </select>
          <Button icon="back" variant="ghost" disabled={!history.length} onClick={previousRange} title="Back to the previous range">Back</Button>
        </div>
        <p className="side-note">Drag across a chart to zoom in</p>
      </section>

      <section className="side-section">
        <h3>Stimulus</h3>
        <div className="row2">
          <Field label="IF bandwidth">
            <select className="select" disabled={off} value={nearest(BANDWIDTHS, settings?.bandwidth_hz ?? 1000)}
              onChange={(e) => run("Setting IF bandwidth", () => api.setBandwidth(+e.target.value)).then((s) => s && set({ settings: s }))}>
              {BANDWIDTHS.map((b) => <option key={b} value={b}>{b >= 1000 ? `${b / 1000} kHz` : `${b} Hz`}</option>)}
            </select>
          </Field>
          <Field label="Output power">
            <select className="select" disabled={off} value={settings?.power ?? 255}
              onChange={(e) => run("Setting output power", () => api.setPower(+e.target.value)).then((s) => s && set({ settings: s }))}>
              {POWERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        </div>
        <p className="side-note">
          Narrower is quieter but slower{frame && <> · last sweep <span className="mono">{(frame.duration_ms / 1000).toFixed(2)} s</span></>}
        </p>
        {!off && <button type="button" className="link" onClick={refreshSettings}>Refresh from device</button>}
      </section>

      <section className="side-section">
        <h3>Correction</h3>
        <Segmented<Correction> label="Correction" value={c?.correction ?? "device"} onChange={(v) => updateConfig({ correction: v })}
          options={[
            { value: "app", label: "App cal", title: "This app's calibration: any points, any range inside it" },
            { value: "device", label: "Device cal", title: "The calibration stored in the NanoVNA" },
            { value: "raw", label: "Raw", title: "No correction" },
          ]} />
        <p className="side-note">
          {status?.calibration
            ? <><b>{status.calibration.name}</b> · {fmtFreq(status.calibration.start)} – {fmtFreq(status.calibration.stop)} · {status.calibration.points} pts{status.calibration.has_thru ? " · thru" : ""}</>
            : "No app calibration loaded"}
        </p>
        <Button icon="target" onClick={() => set({ dialog: "cal" })}>Calibrate</Button>
        <Field label="Port extension" hint={c && c.port_ext_ps ? `≈ ${(c.port_ext_ps * 0.2998).toFixed(1)} mm in air` : "ps, one way"}>
          <NumberInput aria-label="Port extension in picoseconds" value={c?.port_ext_ps ?? 0} onCommit={(v) => updateConfig({ port_ext_ps: v })} />
        </Field>
      </section>

      <section className="side-section">
        <h3>Layout</h3>
        <div className="layouts" role="radiogroup" aria-label="Chart layout">
          {LAYOUTS.map((l) => (
            <button key={l.value} type="button" role="radio" aria-checked={layout === l.value} title={l.title} aria-label={l.title}
              className={layout === l.value ? "on" : ""} onClick={() => set({ layout: l.value })}>
              <LayoutGlyph layout={l.value} />
            </button>
          ))}
        </div>
      </section>
    </aside>
  );
}

/** Tiny picture of each grid layout. */
function LayoutGlyph({ layout }: { layout: Layout }) {
  const cells: Record<Layout, [number, number, number, number][]> = {
    "1": [[0, 0, 20, 14]],
    "2h": [[0, 0, 9, 14], [11, 0, 9, 14]],
    "2v": [[0, 0, 20, 6], [0, 8, 20, 6]],
    "3": [[0, 0, 11, 14], [13, 0, 7, 6], [13, 8, 7, 6]],
    "4": [[0, 0, 9, 6], [11, 0, 9, 6], [0, 8, 9, 6], [11, 8, 9, 6]],
  };
  return (
    <svg width="20" height="14" viewBox="0 0 20 14" aria-hidden="true">
      {cells[layout].map(([x, y, w, h], i) => <rect key={i} x={x + 0.5} y={y + 0.5} width={w - 1} height={h - 1} rx="1.5" fill="none" stroke="currentColor" />)}
    </svg>
  );
}

const nearest = (opts: number[], v: number) => opts.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
