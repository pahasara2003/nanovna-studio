import { useEffect, useState } from "react";
import { api } from "../api";
import { connect, exportData, importMemory, refreshPorts, run, setRunning, single, storeMemory } from "../actions";
import { set, useStore } from "../store";
import { Button, Icon, Menu, Spinner } from "./ui";

export default function TopBar() {
  const status = useStore((s) => s.status);
  const ports = useStore((s) => s.ports);
  const settings = useStore((s) => s.settings);
  const memory = useStore((s) => s.memory);
  const frame = useStore((s) => s.frame);
  const busy = useStore((s) => s.busy);
  const [port, setPort] = useState("");

  useEffect(() => {
    if (!port && ports[0]) setPort(ports[0].path);
  }, [ports, port]);

  const dev = status?.device;
  const running = !!status?.running;
  // after Pause, or during a single sweep, the current sweep still has to finish
  const finishing = !running && !!status?.sweeping;
  return (
    <header className="topbar">
      <div className="brand">
        <img src="/icon.png" alt="" width={20} height={20} />
        <span>NanoVNA Studio</span>
      </div>

      <div className="conn">
        {status?.connected && dev ? (
          <div className="device" title={dev.info}>
            <i className={`dot ${running ? "dot-run" : "dot-on"}`} />
            <span className="device-name">{dev.board}</span>
            <span className="device-meta">fw {dev.version} · {dev.port.replace("/dev/", "")}</span>
            {settings?.battery_mv != null && (
              <span className="device-meta batt"><Icon name="battery" size={14} />{(settings.battery_mv / 1000).toFixed(2)} V</span>
            )}
            <button type="button" className="device-off" title="Disconnect" aria-label="Disconnect"
              onClick={() => run(null, api.disconnect).then((s) => s && set({ status: s, settings: null }))}>
              <Icon name="unplug" size={14} />
            </button>
          </div>
        ) : (
          <>
            <select className="select" value={port} onFocus={refreshPorts} onChange={(e) => setPort(e.target.value)} aria-label="Serial port">
              {ports.length === 0 && <option value="">No NanoVNA found</option>}
              {ports.map((p) => <option key={p.path} value={p.path}>{p.label} · {p.path.replace("/dev/", "")}</option>)}
            </select>
            <Button icon={busy === "Connecting" ? undefined : "plug"} variant="primary" disabled={!!busy} onClick={() => connect(port || undefined)}>
              {busy === "Connecting" && <Spinner />}
              {busy === "Connecting" ? "Connecting" : "Connect"}
            </Button>
          </>
        )}
      </div>

      <div className="transport" role="group" aria-label="Sweep">
        <button type="button" className={`seg-btn${running ? " on" : ""}`} disabled={!status?.connected || finishing}
          onClick={() => setRunning(!running)} title={running ? "Pause (Space)" : "Run (Space)"}>
          {finishing ? <Spinner /> : <Icon name={running ? "pause" : "play"} size={14} />}
          <span>{running ? "Pause" : finishing ? "Stopping" : "Run"}</span>
        </button>
        <button type="button" className="seg-btn" disabled={!status?.connected || running || finishing} onClick={single} title="Single sweep (S)">
          {finishing ? <Spinner /> : <Icon name="single" size={14} />}
          <span>{finishing ? "Measuring" : "Single"}</span>
        </button>
      </div>

      <div className="spacer" />

      <div className="tools">
        <Menu label={memory ? memory.name : "Memory"} icon="layers" items={[
          { label: "Store current sweep", onClick: storeMemory, disabled: !frame },
          { label: "Import Touchstone", onClick: importMemory },
          "sep",
          { label: "Export memory as S2P", onClick: () => exportData("s2p", "memory"), disabled: !memory },
          { label: "Clear memory", onClick: () => set({ memory: null }), disabled: !memory },
        ]} />
        <Menu label="Export" icon="download" items={[
          { label: "Touchstone S1P", onClick: () => exportData("s1p"), disabled: !frame },
          { label: "Touchstone S2P", onClick: () => exportData("s2p"), disabled: !frame },
          { label: "CSV with derived values", onClick: () => exportData("csv"), disabled: !frame },
          { label: "JSON", onClick: () => exportData("json"), disabled: !frame },
        ]} />
        <Button icon="screen" variant="ghost" disabled={!status?.connected} title="Device screen" onClick={() => set({ dialog: "capture" })}>
          Screen
        </Button>
      </div>
    </header>
  );
}
