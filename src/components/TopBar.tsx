import { useEffect, useState } from "react";
import { api } from "../api";
import { connect, exportData, importMemory, refreshPorts, run, setRunning, single, storeMemory } from "../actions";
import { set, useStore } from "../store";
import { Button, Icon, Menu } from "./ui";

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
  return (
    <header className="topbar">
      <div className="brand">
        <img src="/icon.png" alt="" width={22} height={22} />
        <span>NanoVNA Studio</span>
      </div>

      <div className="conn">
        {status?.connected && dev ? (
          <>
            <span className="device-pill" title={dev.info}>
              <i className="dot dot-on" />
              <b>{dev.board}</b>
              <span className="muted">fw {dev.version}</span>
              <span className="muted">{dev.port.replace("/dev/", "")}</span>
              {settings?.battery_mv != null && (
                <span className="muted batt"><Icon name="battery" size={14} />{(settings.battery_mv / 1000).toFixed(2)} V</span>
              )}
            </span>
            <Button icon="unplug" variant="ghost" onClick={() => run(null, api.disconnect).then((s) => s && set({ status: s, settings: null }))}>
              Disconnect
            </Button>
          </>
        ) : (
          <>
            <select className="select" value={port} onFocus={refreshPorts} onChange={(e) => setPort(e.target.value)} aria-label="Serial port">
              {ports.length === 0 && <option value="">No NanoVNA found</option>}
              {ports.map((p) => <option key={p.path} value={p.path}>{p.label} · {p.path.replace("/dev/", "")}</option>)}
            </select>
            <Button icon="plug" variant="primary" disabled={!!busy} onClick={() => connect(port || undefined)}>
              {busy === "Connecting…" ? "Connecting…" : "Connect"}
            </Button>
          </>
        )}
      </div>

      <div className="transport">
        <Button icon={status?.running ? "pause" : "play"} variant={status?.running ? "default" : "primary"} disabled={!status?.connected}
          onClick={() => setRunning(!status?.running)} title={status?.running ? "Pause (Space)" : "Run (Space)"}>
          {status?.running ? "Pause" : "Run"}
        </Button>
        <Button icon="single" disabled={!status?.connected || status?.running} onClick={single} title="Single sweep (S)">Single</Button>
      </div>

      <div className="spacer" />

      <div className="tools">
        <Menu label={memory ? `Memory: ${memory.name}` : "Memory"} icon="layers" items={[
          { label: "Store current sweep", onClick: storeMemory, disabled: !frame },
          { label: "Import Touchstone…", onClick: importMemory },
          "sep",
          { label: "Export memory as .s2p…", onClick: () => exportData("s2p", "memory"), disabled: !memory },
          { label: "Clear memory", onClick: () => set({ memory: null }), disabled: !memory },
        ]} />
        <Menu label="Export" icon="download" items={[
          { label: "Touchstone S1P (S11)…", onClick: () => exportData("s1p"), disabled: !frame },
          { label: "Touchstone S2P (S11, S21)…", onClick: () => exportData("s2p"), disabled: !frame },
          { label: "CSV with derived values…", onClick: () => exportData("csv"), disabled: !frame },
          { label: "JSON…", onClick: () => exportData("json"), disabled: !frame },
        ]} />
        <Button icon="screen" variant="ghost" disabled={!status?.connected} title="Device screen" onClick={() => set({ dialog: "capture" })}>Device screen</Button>
      </div>
    </header>
  );
}
