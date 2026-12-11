import { useEffect, useMemo, useState } from "react";
import { api, type Sweep, type Tdr } from "../api";
import { FORMAT_GROUPS, FORMATS, fmtFreq, fmtPanel, fmtTick, fmtValue, nearestIndex, values, type Channel, type Fmt } from "../rf";
import { get, MARKER_COLORS, set, TRACE_COLORS, useStore, type PanelCfg } from "../store";
import { applyRange, moveMarker, placeMarker } from "../actions";
import CircleChart, { type CircleTrace } from "./CircleChart";
import RectChart, { type Series } from "./RectChart";

const freqTick = (hz: number) => {
  const a = Math.abs(hz);
  return a >= 1e9 ? `${+(hz / 1e9).toFixed(3)} G` : a >= 1e6 ? `${+(hz / 1e6).toFixed(3)} M` : a >= 1e3 ? `${+(hz / 1e3).toFixed(1)} k` : `${hz.toFixed(0)}`;
};

/** Memory resampled onto the live grid so both share one x axis. */
function resample(mem: Sweep, freq: number[], ch: Channel, fmt: Fmt): number[] {
  const v = values(fmt, mem, ch);
  const f = mem.freq;
  return freq.map((x) => {
    if (x < f[0] || x > f[f.length - 1]) return NaN;
    const i = nearestIndex(f, x);
    const j = f[i] > x ? i - 1 : i;
    if (j < 0 || j >= f.length - 1) return v[i];
    const t = (x - f[j]) / (f[j + 1] - f[j]);
    return v[j] + (v[j + 1] - v[j]) * t;
  });
}

export default function ChartPanel({ index }: { index: number }) {
  const cfg = useStore((s) => s.panels[index]);
  const frame = useStore((s) => s.frame);
  const memory = useStore((s) => s.memory);
  const markers = useStore((s) => s.markers);
  const active = useStore((s) => s.activeMarker);
  if (!cfg) return null;
  const info = FORMATS[cfg.fmt];
  const sweep = frame?.sweep ?? memory?.sweep ?? null;

  const update = (p: Partial<PanelCfg>) =>
    set((s) => ({ panels: s.panels.map((c, i) => (i === index ? { ...c, ...p } : c)) }));
  const setFmt = (fmt: Fmt) => {
    const ok = FORMATS[fmt].s21 ? cfg.channels : (["s11"] as Channel[]);
    update({ fmt, channels: ok.length ? ok : ["s11"] });
  };
  const toggle = (ch: Channel) => {
    const has = cfg.channels.includes(ch);
    const next = has ? cfg.channels.filter((c) => c !== ch) : [...cfg.channels, ch];
    if (next.length) update({ channels: next.sort() as Channel[] });
  };
  const chartMarkers = markers.map((m) => ({ id: m.id, freq: m.freq, color: MARKER_COLORS[(m.id - 1) % 8], active: m.id === active }));

  return (
    <section className="panel" aria-label={info.label}>
      <header className="panel-head">
        <div className="panel-title">
          <select className="select select-quiet" value={cfg.fmt} aria-label="Chart format" onChange={(e) => setFmt(e.target.value as Fmt)}>
            {FORMAT_GROUPS.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.items.map((f) => <option key={f} value={f}>{FORMATS[f].label}</option>)}
              </optgroup>
            ))}
          </select>
          {info.unit && info.kind === "rect" && <span className="panel-unit">{info.unit}</span>}
        </div>
        <div className="chips">
          {(["s11", "s21"] as Channel[]).map((ch) => (
            <button key={ch} type="button" className={`chip${cfg.channels.includes(ch) ? " on" : ""}`}
              disabled={ch === "s21" && !info.s21} aria-pressed={cfg.channels.includes(ch)}
              style={{ "--c": TRACE_COLORS[ch] } as React.CSSProperties} onClick={() => toggle(ch)}>
              <i />{ch.toUpperCase()}
            </button>
          ))}
          {cfg.fmt === "tdr" && (
            <select className="select select-quiet" value={cfg.tdrView ?? "impedance"} aria-label="TDR view"
              onChange={(e) => update({ tdrView: e.target.value as PanelCfg["tdrView"] })}>
              <option value="impedance">Impedance (step)</option>
              <option value="impulse">Reflection (impulse)</option>
            </select>
          )}
        </div>
      </header>
      <div className="panel-body">
        {!sweep ? (
          <Empty />
        ) : info.kind === "rect" ? (
          <RectBody cfg={cfg} sweep={sweep} memory={frame ? memory?.sweep : undefined} markers={chartMarkers} />
        ) : info.kind === "tdr" ? (
          <TdrBody sweep={sweep} view={cfg.tdrView ?? "impedance"} />
        ) : (
          <CircleChart
            mode={info.kind}
            traces={[
              ...cfg.channels.map((ch): CircleTrace => ({ label: ch.toUpperCase(), color: TRACE_COLORS[ch], freq: sweep.freq, points: sweep[ch] })),
              ...(frame && memory ? cfg.channels.map((ch): CircleTrace => ({ label: `${ch.toUpperCase()} mem`, color: TRACE_COLORS[ch], freq: memory.sweep.freq, points: memory.sweep[ch], dash: true })) : []),
            ]}
            markers={chartMarkers}
            onPlace={placeMarker}
            onDrag={moveMarker}
          />
        )}
      </div>
    </section>
  );
}

function RectBody({ cfg, sweep, memory, markers }: {
  cfg: PanelCfg; sweep: Sweep; memory?: Sweep; markers: { id: number; freq: number; color: string; active: boolean }[];
}) {
  const series = useMemo(() => {
    const out: Series[] = cfg.channels.map((ch) => ({ label: ch.toUpperCase(), color: TRACE_COLORS[ch], values: values(cfg.fmt, sweep, ch) }));
    if (memory) for (const ch of cfg.channels) out.push({ label: `${ch.toUpperCase()} mem`, color: TRACE_COLORS[ch], values: resample(memory, sweep.freq, ch, cfg.fmt), dash: true });
    return out;
  }, [cfg.fmt, cfg.channels, sweep, memory]);
  // SWR: scale to the data up to 25:1 and pin anything higher to the top edge, like the device does
  const swrTop = Math.min(25, maxOf(series.flatMap((s) => s.values), 2) * 1.05);
  const shown = cfg.fmt === "swr" ? series.map((s) => ({ ...s, values: s.values.map((v) => Math.min(v, swrTop)) })) : series;
  const swrScale = cfg.fmt === "swr" ? { yMin: 1, yMax: swrTop } : {};
  return (
    <RectChart
      xs={sweep.freq}
      series={shown}
      xTick={freqTick}
      yTick={fmtTick}
      xFormat={fmtPanel}
      yFormat={(v) => fmtValue(cfg.fmt, v)}
      markers={markers.map((m) => ({ id: m.id, x: m.freq, color: m.color, active: m.active }))}
      onPlace={placeMarker}
      onDrag={moveMarker}
      onRange={applyRange}
      fill={cfg.fmt === "logmag"}
      {...swrScale}
    />
  );
}

function TdrBody({ sweep, view }: { sweep: Sweep; view: "impedance" | "impulse" }) {
  const tdrCfg = useStore((s) => s.tdr);
  const [t, setT] = useState<Tdr | null>(null);
  useEffect(() => {
    let stale = false;
    api.timeDomain(sweep, tdrCfg.vf, tdrCfg.window).then((r) => !stale && setT(r)).catch(() => {});
    return () => { stale = true; };
  }, [sweep, tdrCfg.vf, tdrCfg.window]);
  if (!t) return <div className="empty">Time domain needs at least 8 points.</div>;
  return (
    <div className="tdr">
      <div className="tdr-bar">
        <label title="Velocity factor of the cable">Velocity
          <select className="select select-quiet" value={tdrCfg.vf} onChange={(e) => set({ tdr: { ...get().tdr, vf: +e.target.value } })}>
            {([[1, "Air 1.00"], [0.66, "Solid PE 0.66 (RG-58)"], [0.695, "PTFE 0.695"], [0.82, "Foam PE 0.82"], [0.85, "LMR-400 0.85"]] as const).map(([v, l]) => (
              <option key={l} value={v}>{l}</option>
            ))}
          </select>
        </label>
        <label>Window
          <select className="select select-quiet" value={tdrCfg.window} onChange={(e) => set({ tdr: { ...get().tdr, window: +e.target.value } })}>
            <option value={0}>Minimum (sharp)</option>
            <option value={6}>Normal</option>
            <option value={13}>Maximum (smooth)</option>
          </select>
        </label>
        <span className="tdr-peak">Largest reflection <b>{t.peak_m.toFixed(3)} m</b></span>
      </div>
      <RectChart
        xs={t.distance_m}
        series={[view === "impedance"
          ? { label: "Impedance", color: TRACE_COLORS.s11, values: t.impedance }
          : { label: "Reflection", color: TRACE_COLORS.s11, values: t.impulse }]}
        xTick={(m) => `${+m.toFixed(2)} m`}
        yTick={fmtTick}
        xFormat={(m) => `${m.toFixed(3)} m`}
        yFormat={(v) => (view === "impedance" ? `${v.toFixed(1)} Ω` : v.toFixed(4))}
        {...(view === "impedance" ? { yMin: 0, yMax: Math.min(300, maxOf(t.impedance, 100) * 1.05) } : {})}
      />
      <p className="tdr-note">Drag to zoom, double-click to reset. Most accurate when start equals the step, like 1.5 MHz to 1.5 GHz at 1000 points</p>
    </div>
  );
}

const maxOf = (v: number[], floor: number) => v.reduce((m, x) => (isFinite(x) && x > m ? x : m), floor);

function Empty() {
  const connected = useStore((s) => s.status?.connected);
  return (
    <div className="empty">
      <span>{connected ? "Waiting for the first sweep" : "No data"}</span>
      <span className="empty-sub">
        {connected ? `${fmtFreq(get().status?.config.start ?? 50e3)} to ${fmtFreq(get().status?.config.stop ?? 900e6)}` : "Connect the NanoVNA or import a Touchstone file from Memory"}
      </span>
    </div>
  );
}
