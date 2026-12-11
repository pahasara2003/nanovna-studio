import { useEffect, useRef, useState } from "react";
import { api, type Analysis } from "../api";
import { addMarker, moveMarker, removeMarker, searchMarker, sendCommand, type Search } from "../actions";
import { eng, fmtFreq, fmtPanel, fmtZ, nearestIndex, parseFreq, readout } from "../rf";
import { MARKER_COLORS, set, toast, useStore } from "../store";
import { Button, CommitInput, Icon, Menu } from "./ui";

export default function Dock() {
  const tab = useStore((s) => s.dockTab);
  const open = useStore((s) => s.dockOpen);
  const tabs = [["markers", "Markers"], ["analysis", "Analysis"], ["console", "Console"]] as const;
  return (
    <section className={`dock${open ? "" : " dock-closed"}`}>
      <div className="dock-tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <button key={id} role="tab" type="button" aria-selected={open && tab === id} className={open && tab === id ? "on" : ""}
            onClick={() => set({ dockTab: id, dockOpen: !(open && tab === id) })}>
            {label}
          </button>
        ))}
        <div className="spacer" />
        <Button icon="dock" variant="ghost" aria-label={open ? "Collapse panel" : "Expand panel"} onClick={() => set({ dockOpen: !open })} />
      </div>
      {open && (
        <div className="dock-body">
          {tab === "markers" && <Markers />}
          {tab === "analysis" && <AnalysisView />}
          {tab === "console" && <Console />}
        </div>
      )}
    </section>
  );
}

const SEARCHES: [Search, string][] = [["min-swr", "Best match (lowest SWR)"], ["min-s11", "Lowest S11"], ["max-s21", "Highest S21"], ["min-s21", "Deepest S21 notch"]];
const minus = (t: string) => t.replace(/^-/, "−");

function Markers() {
  const markers = useStore((s) => s.markers);
  const active = useStore((s) => s.activeMarker);
  const frame = useStore((s) => s.frame);
  const memory = useStore((s) => s.memory);
  const sweep = frame?.sweep ?? memory?.sweep;
  return (
    <div className="markers">
      <table className="table">
        <thead>
          <tr>
            <th>Marker</th><th>Frequency</th><th className="num">S11</th><th className="num">SWR</th><th className="num">Impedance</th><th className="num">|Z|</th>
            <th className="num">Series L or C</th><th className="num">Q</th><th className="num">S21</th><th className="num">S21 phase</th><th></th>
          </tr>
        </thead>
        <tbody>
          {markers.map((m) => {
            const i = sweep ? nearestIndex(sweep.freq, m.freq) : -1;
            const r = sweep && i >= 0 && m.freq ? readout(sweep, i) : null;
            return (
              <tr key={m.id} className={m.id === active ? "on" : ""} onClick={() => set({ activeMarker: m.id })}>
                <td><span className="mk" style={{ background: MARKER_COLORS[(m.id - 1) % 8] }}>M{m.id}</span></td>
                <td className="freq-cell">
                  <CommitInput className="input input-mono" aria-label={`Marker ${m.id} frequency`} value={m.freq} format={(v) => (v ? fmtPanel(v) : "")}
                    parse={parseFreq} onCommit={(v) => moveMarker(m.id, v)} placeholder="Click a chart" />
                </td>
                <td className="num">{r ? `${minus(r.s11db.toFixed(2))} dB` : "—"}</td>
                <td className="num">{r ? (r.swr >= 25 ? "≥ 25" : r.swr.toFixed(3)) : "—"}</td>
                <td className="num">{r ? fmtZ(r.z) : "—"}</td>
                <td className="num">{r ? eng(r.zmag, "Ω") : "—"}</td>
                <td className="num">{r ? r.lc : "—"}</td>
                <td className="num">{r ? r.q.toFixed(2) : "—"}</td>
                <td className="num">{r ? `${minus(r.s21db.toFixed(2))} dB` : "—"}</td>
                <td className="num">{r ? `${minus(r.s21deg.toFixed(1))}°` : "—"}</td>
                <td className="row-tools">
                  <Menu label="Find" icon="search" items={SEARCHES.map(([k, l]) => ({ label: l, disabled: !sweep, onClick: () => searchMarker(m.id, k) }))} />
                  <Button icon="close" variant="ghost" title="Remove marker" aria-label={`Remove marker ${m.id}`} onClick={(e) => { e.stopPropagation(); removeMarker(m.id); }} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="markers-foot">
        <Button icon="plus" variant="ghost" onClick={() => addMarker()} disabled={markers.length >= 8}>Add marker</Button>
        <span className="muted">Click a chart to move the selected marker, drag a marker line to slide it</span>
      </div>
    </div>
  );
}

const f3 = (hz: number) => fmtFreq(hz, 3);

function AnalysisView() {
  const frame = useStore((s) => s.frame);
  const memory = useStore((s) => s.memory);
  const sweep = frame?.sweep ?? memory?.sweep;
  const [a, setA] = useState<Analysis | null>(null);
  useEffect(() => {
    if (!sweep) return;
    let stale = false;
    api.analyze(sweep).then((r) => !stale && setA(r)).catch(() => {});
    return () => { stale = true; };
  }, [sweep]);
  if (!sweep || !a) return <div className="empty">No data yet.</div>;
  const b = a.s11.best_match;
  const bands = (list: Analysis["s11"]["swr_below_2"]) =>
    list.length ? list.map((x) => <div key={x.start_hz}>{f3(x.start_hz)} – {f3(x.stop_hz)} <span className="muted">({f3(x.width_hz)})</span></div>) : <span className="muted">none</span>;
  return (
    <div className="analysis">
      <div className="card card-lead">
        <h4>Best match</h4>
        <div className="big">{fmtPanel(b.freq_hz)}</div>
        <dl>
          <dt>SWR</dt><dd>{b.swr >= 25 ? "≥ 25" : `${b.swr.toFixed(3)}:1`}</dd>
          <dt>Return loss</dt><dd>{(-b.s11_db).toFixed(2)} dB</dd>
          <dt>Impedance</dt><dd>{fmtZ([b.r_ohm, b.x_ohm])}</dd>
        </dl>
      </div>
      <div className="card">
        <h4>SWR bandwidth</h4>
        <dl>
          <dt>SWR ≤ 2</dt><dd>{bands(a.s11.swr_below_2)}</dd>
          <dt>SWR ≤ 1.5</dt><dd>{bands(a.s11.swr_below_1_5)}</dd>
        </dl>
      </div>
      <div className="card">
        <h4>Resonances <span className="muted">where X = 0</span></h4>
        {a.s11.resonances.length ? (
          <ul className="res">
            {a.s11.resonances.slice(0, 8).map((r) => (
              <li key={r.freq_hz}>{f3(r.freq_hz)} <span className="muted">{r.kind}, R {eng(r.r_ohm, "Ω")}</span></li>
            ))}
          </ul>
        ) : <span className="muted">none in range</span>}
      </div>
      <div className="card">
        <h4>Transmission S21</h4>
        <dl>
          <dt>Highest</dt><dd>{minus(a.s21.max.s21_db.toFixed(2))} dB at {f3(a.s21.max.freq_hz)}</dd>
          <dt>Lowest</dt><dd>{minus(a.s21.min.s21_db.toFixed(2))} dB at {f3(a.s21.min.freq_hz)}</dd>
          <dt>−3 dB band</dt><dd>{a.s21.passband_3db ? `${f3(a.s21.passband_3db.start_hz)} – ${f3(a.s21.passband_3db.stop_hz)}` : <span className="muted">no passband</span>}</dd>
          {a.s21.q != null && <><dt>Center / Q</dt><dd>{f3(a.s21.center_hz!)} · Q {a.s21.q.toFixed(1)}</dd></>}
        </dl>
      </div>
      <div className="card card-actions">
        <Button icon="copy" variant="ghost" onClick={() => navigator.clipboard.writeText(JSON.stringify(a, null, 2)).then(() => toast("Analysis copied as JSON", "info"))}>
          Copy JSON
        </Button>
      </div>
    </div>
  );
}

const QUICK = ["info", "version", "vbat", "bandwidth", "power", "cal", "sweep", "help"];

function Console() {
  const log = useStore((s) => s.consoleLog);
  const connected = useStore((s) => s.status?.connected);
  const [line, setLine] = useState("");
  const [hist, setHist] = useState<string[]>([]);
  const [h, setH] = useState(-1);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [log]);
  const send = (cmd: string) => {
    if (!cmd.trim()) return;
    setHist((x) => [cmd, ...x.filter((c) => c !== cmd)].slice(0, 50));
    setH(-1);
    setLine("");
    sendCommand(cmd);
  };
  return (
    <div className="console">
      <div className="console-log">
        {log.length === 0 && <div className="muted">Commands go straight to the NanoVNA firmware shell. Try <code>help</code></div>}
        {log.map((l, i) => (
          <div key={i} className={l.error ? "err" : ""}>
            <div className="cmd">ch&gt; {l.cmd}</div>
            <pre>{l.out}</pre>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="console-input">
        <Icon name="terminal" />
        <input className="input" value={line} disabled={!connected} placeholder={connected ? "Firmware command" : "Connect to use the console"}
          aria-label="Firmware command" spellCheck={false}
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") send(line);
            if (e.key === "ArrowUp" && hist[h + 1] != null) { setH(h + 1); setLine(hist[h + 1]); e.preventDefault(); }
            if (e.key === "ArrowDown") { const n = Math.max(h - 1, -1); setH(n); setLine(n < 0 ? "" : hist[n]); e.preventDefault(); }
          }} />
        <div className="chips">
          {QUICK.map((q) => <button key={q} type="button" className="chip" disabled={!connected} onClick={() => send(q)}>{q}</button>)}
        </div>
      </div>
    </div>
  );
}
