import { useEffect, useState } from "react";
import { api, type CalKit, type CalSummary, type Standard } from "../api";
import { run, setRunning } from "../actions";
import { fmtFreq } from "../rf";
import { set, toast, useStore } from "../store";
import { Button, Dialog, Field, Icon, NumberInput, Segmented, Spinner } from "./ui";

const STEPS: { id: Standard; title: string; how: string; optional?: boolean }[] = [
  { id: "open", title: "Open", how: "Open standard on port 1 (CH0)" },
  { id: "short", title: "Short", how: "Short standard on port 1" },
  { id: "load", title: "Load", how: "50 Ω load on port 1" },
  { id: "isolation", title: "Isolation", how: "Loads on both ports", optional: true },
  { id: "thru", title: "Thru", how: "Cable from port 1 to port 2 (CH1)", optional: true },
];

const DEFAULT_KIT: CalKit = { open_c_ff: 0, open_delay_ps: 0, short_l_ph: 0, short_delay_ps: 0, load_ohm: 50, thru_delay_ps: 0 };

export default function CalDialog() {
  const [tab, setTab] = useState<"app" | "device">("app");
  return (
    <Dialog title="Calibration" wide onClose={() => set({ dialog: null })}>
      <Segmented label="Calibration type" value={tab} onChange={setTab} options={[
        { value: "app", label: "App calibration" },
        { value: "device", label: "NanoVNA memory" },
      ]} />
      {tab === "app" ? <AppCal /> : <DeviceCal />}
    </Dialog>
  );
}

function AppCal() {
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const [kit, setKit] = useState<CalKit>(() => JSON.parse(localStorage.getItem("nanovna-calkit") ?? "null") ?? DEFAULT_KIT);
  const [name, setName] = useState(() => `cal ${new Date().toISOString().slice(0, 10)}`);
  const [saved, setSaved] = useState<CalSummary[]>([]);
  const [kitOpen, setKitOpen] = useState(false);
  const reload = () => api.calList().then(setSaved).catch(() => {});
  useEffect(() => { reload(); }, []);
  useEffect(() => localStorage.setItem("nanovna-calkit", JSON.stringify(kit)), [kit]);
  if (!status) return null;
  const c = status.config;
  const stale = status.cal_measured_points !== 0 && status.cal_measured_points !== c.points;
  const done = stale ? [] : status.cal_measured;
  const ready = ["open", "short", "load"].every((s) => done.includes(s as Standard));

  const measure = (std: Standard) =>
    run(`Measuring ${std}…`, () => api.calMeasure(std)).then((s) => s && set({ status: s }));
  const apply = () =>
    run("Computing…", () => api.calCompute(kit, name)).then((s) => {
      if (!s) return;
      set({ status: s });
      reload();
      toast(`Calibration "${name}" saved and applied`, "info");
    });

  return (
    <div className="cal">
      <p className="cal-lead">
        Calibrates <b>{fmtFreq(c.start)} – {fmtFreq(c.stop)}</b> at <b>{c.points} points</b>. Later sweeps anywhere inside this range are corrected,
        with any number of points. Each standard averages 3 raw sweeps.
        {!status.connected && <span className="warn"> Connect the NanoVNA first.</span>}
      </p>
      <div className="cal-steps">
        {STEPS.map((s, i) => {
          const ok = done.includes(s.id);
          return (
            <div key={s.id} className={`cal-step${ok ? " ok" : ""}`}>
              <div className="cal-step-num">{ok ? <Icon name="check" size={14} /> : i + 1}</div>
              <div className="cal-step-text">
                <b>{s.title}{s.optional && <span className="muted"> optional</span>}</b>
                <span>{s.how}</span>
              </div>
              <Button variant={ok ? "ghost" : "default"} disabled={!status.connected || !!busy} onClick={() => measure(s.id)}>
                {busy === `Measuring ${s.id}…` ? <span className="btn-busy"><Spinner />Measuring</span> : ok ? "Redo" : "Measure"}
              </Button>
            </div>
          );
        })}
      </div>
      {stale && <p className="warn">The sweep changed since the last measurement: measure the standards again.</p>}

      <button type="button" className="disclosure" aria-expanded={kitOpen} onClick={() => setKitOpen(!kitOpen)}>
        <Icon name="chevron" size={14} /> Calibration kit {kit.open_c_ff || kit.short_l_ph || kit.open_delay_ps || kit.short_delay_ps || kit.load_ohm !== 50 || kit.thru_delay_ps ? "(custom)" : "(ideal standards)"}
      </button>
      {kitOpen && (
        <div className="kit-grid">
          <Field label="Open C0" hint="fF"><NumberInput value={kit.open_c_ff} onCommit={(v) => setKit({ ...kit, open_c_ff: v })} /></Field>
          <Field label="Open delay" hint="ps"><NumberInput value={kit.open_delay_ps} onCommit={(v) => setKit({ ...kit, open_delay_ps: v })} /></Field>
          <Field label="Short L0" hint="pH"><NumberInput value={kit.short_l_ph} onCommit={(v) => setKit({ ...kit, short_l_ph: v })} /></Field>
          <Field label="Short delay" hint="ps"><NumberInput value={kit.short_delay_ps} onCommit={(v) => setKit({ ...kit, short_delay_ps: v })} /></Field>
          <Field label="Load" hint="Ω"><NumberInput value={kit.load_ohm} onCommit={(v) => v > 0 && setKit({ ...kit, load_ohm: v })} /></Field>
          <Field label="Thru delay" hint="ps"><NumberInput value={kit.thru_delay_ps} onCommit={(v) => setKit({ ...kit, thru_delay_ps: v })} /></Field>
          <Button variant="ghost" onClick={() => setKit(DEFAULT_KIT)}>Reset to ideal</Button>
        </div>
      )}

      <div className="cal-apply">
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} /></Field>
        <Button variant="primary" icon="check" disabled={!ready || !!busy} onClick={apply}>Save &amp; apply</Button>
        <Button variant="ghost" disabled={!status.cal_measured.length} onClick={() => api.calReset().then((s) => set({ status: s }))}>Start over</Button>
      </div>

      <h4 className="cal-sub">Saved calibrations</h4>
      {saved.length === 0 ? <p className="muted">None yet.</p> : (
        <table className="table">
          <tbody>
            {saved.map((s) => (
              <tr key={s.name} className={status.calibration?.name === s.name ? "on" : ""}>
                <td><b>{s.name}</b></td>
                <td>{fmtFreq(s.start)} – {fmtFreq(s.stop)}</td>
                <td>{s.points} pts</td>
                <td>{s.has_thru ? "S11 + S21" : "S11 only"}</td>
                <td className="muted">{new Date(+s.created).toLocaleString()}</td>
                <td className="row-tools">
                  <Button variant="ghost" onClick={() => run(null, () => api.calLoad(s.name)).then((st) => st && set({ status: st }))}>
                    {status.calibration?.name === s.name ? "Active" : "Apply"}
                  </Button>
                  <Button variant="ghost" icon="trash" aria-label={`Delete ${s.name}`}
                    onClick={() => confirm(`Delete calibration "${s.name}"?`) && run(null, () => api.calDelete(s.name)).then((st) => { if (st) set({ status: st }); reload(); })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const DEV_STEPS: { id: string; label: string; how: string }[] = [
  { id: "reset", label: "Start", how: "Clears the device cal and sets its sweep to this range (up to 101 points)" },
  { id: "open", label: "Open", how: "Open on port 1" },
  { id: "short", label: "Short", how: "Short on port 1" },
  { id: "load", label: "Load", how: "Load on port 1" },
  { id: "isoln", label: "Isolation", how: "Loads on both ports (optional)" },
  { id: "thru", label: "Thru", how: "Port 1 to port 2 (optional)" },
  { id: "done", label: "Finish", how: "Compute and apply on the device" },
];

function DeviceCal() {
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const [done, setDone] = useState<string[]>([]);
  const [slot, setSlot] = useState(0);
  const [log, setLog] = useState("");
  const off = !status?.connected;
  const step = (id: string, s?: number) =>
    run(`Device ${id}…`, () => api.deviceCal(id, s)).then((out) => {
      if (out === undefined) return;
      setLog(out || "ok");
      setDone((d) => (id === "reset" ? ["reset"] : [...d, id]));
      api.status().then((st) => set({ status: st }));
    });
  return (
    <div className="cal">
      <p className="cal-lead">
        Stores a calibration inside the NanoVNA, used when the device runs on its own and by <b>Device cal</b> correction here.
        Sweeping pauses during the procedure.
      </p>
      <div className="cal-steps">
        {DEV_STEPS.map((s, i) => (
          <div key={s.id} className={`cal-step${done.includes(s.id) ? " ok" : ""}`}>
            <div className="cal-step-num">{done.includes(s.id) ? <Icon name="check" size={14} /> : i + 1}</div>
            <div className="cal-step-text"><b>{s.label}</b><span>{s.how}</span></div>
            <Button disabled={off || !!busy || (s.id !== "reset" && !done.includes("reset"))} onClick={() => step(s.id)}>
              {busy === `Device ${s.id}…` ? <span className="btn-busy"><Spinner />Working</span> : s.id === "reset" ? "Start" : "Measure"}
            </Button>
          </div>
        ))}
      </div>
      <div className="cal-apply">
        <Field label="Slot">
          <select className="select" value={slot} onChange={(e) => setSlot(+e.target.value)}>
            {[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>Slot {n}</option>)}
          </select>
        </Field>
        <Button variant="primary" disabled={off || !done.includes("done")} onClick={() => step("save", slot)}>Save to slot</Button>
        <Button disabled={off} onClick={() => step("recall", slot)}>Recall slot</Button>
        <Button variant="ghost" icon="play" disabled={off || status?.running} onClick={() => setRunning(true)}>Resume sweeping</Button>
      </div>
      {log && <pre className="cal-log">{log}</pre>}
    </div>
  );
}
