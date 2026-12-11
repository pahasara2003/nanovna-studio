import { useEffect } from "react";
import { api, errText, onDeviceError, onFrame, onProgress, onStatus } from "./api";
import { addMarker, refreshPorts, refreshSettings, setRunning, single } from "./actions";
import { fmtFreq } from "./rf";
import { get, set, toast, useStore } from "./store";
import CalDialog from "./components/CalDialog";
import CaptureDialog from "./components/CaptureDialog";
import ChartPanel from "./components/ChartPanel";
import Dock from "./components/Dock";
import Sidebar from "./components/Sidebar";
import TopBar from "./components/TopBar";
import { Icon, Spinner } from "./components/ui";

const COUNT = { "1": 1, "2h": 2, "2v": 2, "3": 3, "4": 4 } as const;

export default function App() {
  const layout = useStore((s) => s.layout);
  const dialog = useStore((s) => s.dialog);

  useEffect(() => {
    api.status().then((status) => set({ status })).catch((e) => toast(errText(e)));
    refreshPorts();
    const subs = [
      onFrame((frame) => {
        set({ frame });
        // unplaced markers, or ones left outside a new sweep range, move to the middle of the sweep
        const f = frame.sweep.freq;
        const out = (x: number) => !x || x < f[0] || x > f[f.length - 1];
        if (get().markers.some((m) => out(m.freq))) {
          const mid = f[Math.floor(f.length / 2)];
          set((s) => ({ markers: s.markers.map((m) => (out(m.freq) ? { ...m, freq: mid } : m)) }));
        }
      }),
      onStatus((status) => {
        const was = get().status?.connected;
        set({ status });
        if (was && !status.connected) {
          toast("NanoVNA disconnected");
          refreshPorts();
        }
      }),
      onDeviceError((m) => toast(m)),
      onProgress((progress) => set({ progress })),
    ];
    const battery = setInterval(() => get().status?.connected && !get().busy && refreshSettings(), 60_000);
    const keys = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, select, textarea") || get().dialog || e.ctrlKey || e.metaKey || e.altKey) return;
      const st = get().status;
      if (e.code === "Space" && st?.connected) { e.preventDefault(); setRunning(!st.running); }
      if (e.key === "s" && st?.connected && !st.running) single();
      if (e.key === "m") addMarker();
    };
    window.addEventListener("keydown", keys);
    return () => {
      subs.forEach((p) => p.then((un) => un()));
      clearInterval(battery);
      window.removeEventListener("keydown", keys);
    };
  }, []);

  return (
    <div className="app">
      <TopBar />
      <div className="main">
        <Sidebar />
        <div className="work">
          <SweepBar />
          <div className={`grid grid-${layout}`}>
            {Array.from({ length: COUNT[layout] }, (_, i) => <ChartPanel key={i} index={i} />)}
          </div>
          <Dock />
        </div>
      </div>
      <StatusBar />
      {dialog === "cal" && <CalDialog />}
      {dialog === "capture" && <CaptureDialog />}
      <Toasts />
    </div>
  );
}

function StatusBar() {
  const status = useStore((s) => s.status);
  const frame = useStore((s) => s.frame);
  const busy = useStore((s) => s.busy);
  const label = { app: "App cal", device: "Device cal", raw: "Uncorrected" } as const;
  return (
    <footer className="statusbar">
      <span>
        {busy || (status?.sweeping && !status.running) ? <Spinner size={12} /> : <i className={`dot ${status?.running ? "dot-run" : status?.connected ? "dot-on" : ""}`} />}
        {busy ?? (status?.running ? "Sweeping" : status?.sweeping ? "Finishing sweep" : status?.connected ? "Paused" : "Not connected")}
      </span>
      {frame && (
        <>
          <span className="mono">{frame.sweep.freq.length} pts · {fmtFreq(frame.sweep.freq[0])} – {fmtFreq(frame.sweep.freq[frame.sweep.freq.length - 1])}</span>
          <span className="mono">#{frame.seq} · {(frame.duration_ms / 1000).toFixed(2)} s{frame.averaged > 1 ? ` · avg ${frame.averaged}` : ""}</span>
          <span className={frame.correction === "raw" ? "warn" : ""}>{label[frame.correction]}</span>
          {frame.warning && <span className="warn">{frame.warning}</span>}
        </>
      )}
      <span className="spacer" />
      <span className="keys"><kbd>Space</kbd> run <kbd>S</kbd> single <kbd>M</kbd> marker</span>
      {status?.api_url && (
        <button type="button" className="api-link" title="Local HTTP API for scripts and AI agents. Click to copy."
          onClick={() => navigator.clipboard.writeText(status.api_url).then(() => toast("API URL copied", "info"))}>
          <Icon name="bolt" size={14} /> Agent API <span className="mono">{status.api_url.replace("http://", "")}</span>
        </button>
      )}
    </footer>
  );
}

/** Thin bar over the charts that fills as the firmware scans of a sweep come in. */
function SweepBar() {
  const p = useStore((s) => s.progress);
  const sweeping = useStore((s) => s.status?.sweeping);
  const last = useStore((s) => s.frame?.duration_ms ?? 800);
  if (!p) return <div className="sweepbar" />;
  const finished = p.done >= p.total;
  // ease toward the end of the scan now running, timed from the last sweep
  const target = finished ? 1 : (p.done + 1) / p.total;
  return (
    <div className={`sweepbar${finished && !sweeping ? " sweepbar-idle" : ""}`}>
      <i key={finished ? "end" : `${p.done}/${p.total}`}
        style={{ "--from": `${(p.done / p.total) * 100}%`, "--to": `${target * 100}%`, "--t": `${finished ? 120 : last / p.total}ms` } as React.CSSProperties} />
    </div>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) }))}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
