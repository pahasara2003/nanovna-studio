import { open, save } from "@tauri-apps/plugin-dialog";
import { api, errText, type SweepConfig } from "./api";
import { fmtFreq, nearestIndex, values, type Channel, type Fmt } from "./rf";
import { get, set, toast } from "./store";

/** Run an async action, report failures as a toast, and mark the app busy meanwhile. */
export async function run<T>(label: string | null, fn: () => Promise<T>): Promise<T | undefined> {
  if (label) set({ busy: label });
  try {
    return await fn();
  } catch (e) {
    toast(errText(e));
    return undefined;
  } finally {
    if (label) set({ busy: null });
  }
}

export async function refreshPorts() {
  const ports = await run(null, api.listPorts);
  if (ports) set({ ports });
}

export async function connect(port?: string) {
  const status = await run("Connecting…", () => api.connect(port));
  if (!status) return;
  set({ status });
  refreshSettings();
  // keep the sweep the user had last time
  const last = localStorage.getItem("nanovna-studio-config");
  if (last) await updateConfig(JSON.parse(last), false);
}

export async function refreshSettings() {
  const settings = await run(null, api.deviceSettings);
  if (settings) set({ settings });
}

export async function updateConfig(patch: Partial<SweepConfig>, remember = true) {
  const cur = get().status?.config;
  if (!cur) return;
  const next = { ...cur, ...patch };
  const status = await run(null, () => api.setConfig(next));
  if (status) {
    set({ status });
    if (remember) localStorage.setItem("nanovna-studio-config", JSON.stringify(status.config));
  }
}

/** Drag across a frequency chart: zoom the sweep there, remembering the old range. */
export function applyRange(a: number, b: number) {
  const c = get().status?.config;
  if (!c || !get().status?.connected) return;
  const lo = Math.max(10_000, Math.round(Math.min(a, b))), hi = Math.round(Math.max(a, b));
  if (hi - lo < 1000) return;
  set((s) => ({ rangeHistory: [...s.rangeHistory.slice(-19), [c.start, c.stop]] }));
  updateConfig({ start: lo, stop: hi });
  toast(`Sweep zoomed to ${fmtFreq(lo)} – ${fmtFreq(hi)}`, "info");
}

export function previousRange() {
  const h = get().rangeHistory;
  const last = h[h.length - 1];
  if (!last) return;
  set({ rangeHistory: h.slice(0, -1) });
  updateConfig({ start: last[0], stop: last[1] });
}

export async function setRunning(running: boolean) {
  const status = await run(null, () => api.setRunning(running));
  if (status) set({ status });
}

export const single = () => run(null, api.singleSweep);

// ---- markers -------------------------------------------------------------

const snap = (f: number) => {
  const s = get().frame?.sweep ?? get().memory?.sweep;
  if (!s) return f;
  return s.freq[nearestIndex(s.freq, f)] ?? f;
};

export function placeMarker(freq: number) {
  const { markers, activeMarker } = get();
  const id = activeMarker ?? markers[0]?.id;
  if (id == null) return addMarker(freq);
  set({ markers: markers.map((m) => (m.id === id ? { ...m, freq: snap(freq) } : m)), activeMarker: id });
}

export function moveMarker(id: number, freq: number) {
  set((s) => ({ markers: s.markers.map((m) => (m.id === id ? { ...m, freq: snap(freq) } : m)), activeMarker: id }));
}

export function addMarker(freq?: number) {
  const { markers } = get();
  if (markers.length >= 8) return toast("Up to 8 markers", "info");
  const id = [1, 2, 3, 4, 5, 6, 7, 8].find((n) => !markers.some((m) => m.id === n))!;
  const s = get().frame?.sweep;
  const f = freq ?? (s ? s.freq[Math.floor(s.freq.length / 2)] : 0);
  set({ markers: [...markers, { id, freq: snap(f) }].sort((a, b) => a.id - b.id), activeMarker: id });
}

export function removeMarker(id: number) {
  set((s) => ({ markers: s.markers.filter((m) => m.id !== id), activeMarker: s.activeMarker === id ? null : s.activeMarker }));
}

export type Search = "min-swr" | "max-s21" | "min-s21" | "min-s11";
export function searchMarker(id: number, kind: Search) {
  const s = get().frame?.sweep ?? get().memory?.sweep;
  if (!s) return;
  const [fmt, ch, sign]: [Fmt, Channel, number] =
    kind === "min-swr" ? ["swr", "s11", -1] : kind === "max-s21" ? ["logmag", "s21", 1] : kind === "min-s21" ? ["logmag", "s21", -1] : ["logmag", "s11", -1];
  const v = values(fmt, s, ch);
  let best = 0;
  v.forEach((x, i) => { if (sign * x > sign * v[best]) best = i; });
  moveMarker(id, s.freq[best]);
}

// ---- files -----------------------------------------------------------------

export async function exportData(format: "s1p" | "s2p" | "csv" | "json", source: "live" | "memory" = "live") {
  const sweep = source === "live" ? get().frame?.sweep : get().memory?.sweep;
  if (!sweep) return toast("Nothing to export yet");
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const path = await save({ defaultPath: `nanovna-${stamp}.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
  if (!path) return;
  // api.exportFile resolves to undefined, so map success to true to tell it apart from a failure
  if (await run("Saving…", () => api.exportFile(path, format, sweep).then(() => true))) toast(`Saved ${path}`, "info");
}

export async function importMemory() {
  const path = await open({ multiple: false, filters: [{ name: "Touchstone", extensions: ["s1p", "s2p", "S1P", "S2P"] }] });
  if (!path) return;
  const sweep = await run("Loading…", () => api.importTouchstone(path));
  if (sweep) {
    set({ memory: { name: path.split(/[\\/]/).pop()!, sweep } });
    toast(`Loaded ${sweep.freq.length} points as memory trace`, "info");
  }
}

export function storeMemory() {
  const f = get().frame;
  if (!f) return toast("No sweep to store yet");
  set({ memory: { name: `Sweep #${f.seq}`, sweep: f.sweep } });
}

export async function sendCommand(cmd: string) {
  try {
    const out = await api.command(cmd);
    set((s) => ({ consoleLog: [...s.consoleLog.slice(-300), { cmd, out }] }));
  } catch (e) {
    set((s) => ({ consoleLog: [...s.consoleLog.slice(-300), { cmd, out: errText(e), error: true }] }));
  }
}
