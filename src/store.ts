import { useSyncExternalStore } from "react";
import type { DeviceSettings, Frame, PortInfo, Status, Sweep } from "./api";
import type { Channel, Fmt } from "./rf";

export interface PanelCfg {
  fmt: Fmt;
  channels: Channel[];
  /** TDR panels: show step impedance or impulse. */
  tdrView?: "impedance" | "impulse";
}
export interface Marker {
  id: number;
  freq: number;
}
export type Layout = "1" | "2h" | "2v" | "3" | "4";
export interface Memory {
  name: string;
  sweep: Sweep;
}
export interface Toast {
  id: number;
  kind: "error" | "info";
  text: string;
}

export interface State {
  status: Status | null;
  ports: PortInfo[];
  settings: DeviceSettings | null;
  frame: Frame | null;
  memory: Memory | null;
  layout: Layout;
  panels: PanelCfg[];
  markers: Marker[];
  activeMarker: number | null;
  dockTab: "markers" | "analysis" | "console";
  dockOpen: boolean;
  tdr: { vf: number; window: number };
  rangeHistory: [number, number][];
  dialog: null | "cal" | "capture";
  toasts: Toast[];
  consoleLog: { cmd: string; out: string; error?: boolean }[];
  busy: string | null;
  /** Firmware scans done / total for the sweep in progress. */
  progress: { done: number; total: number } | null;
}

export const MARKER_COLORS = ["#f2f4f7", "#ff8a65", "#7cc4ff", "#c3e88d", "#f78fb3", "#ffd166", "#b39ddb", "#80deea"];
export const TRACE_COLORS = { s11: "#f5c542", s21: "#3dd6c6" } as const;

const PERSIST: (keyof State)[] = ["layout", "panels", "markers", "dockTab", "dockOpen", "tdr"];
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem("nanovna-studio") ?? "{}") as Partial<State>;
  } catch {
    return {};
  }
})();

let state: State = {
  status: null,
  ports: [],
  settings: null,
  frame: null,
  memory: null,
  layout: "4",
  panels: [
    { fmt: "logmag", channels: ["s11", "s21"] },
    { fmt: "smith", channels: ["s11"] },
    { fmt: "swr", channels: ["s11"] },
    { fmt: "phase", channels: ["s11", "s21"] },
  ],
  markers: [{ id: 1, freq: 0 }],
  activeMarker: 1,
  dockTab: "markers",
  dockOpen: true,
  tdr: { vf: 0.66, window: 6 },
  rangeHistory: [],
  dialog: null,
  toasts: [],
  consoleLog: [],
  busy: null,
  progress: null,
  ...saved,
};

const subs = new Set<() => void>();

export function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...p };
  if (PERSIST.some((k) => k in p)) {
    localStorage.setItem("nanovna-studio", JSON.stringify(Object.fromEntries(PERSIST.map((k) => [k, state[k]]))));
  }
  subs.forEach((f) => f());
}

export const get = () => state;

export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(
    (cb) => (subs.add(cb), () => subs.delete(cb)),
    () => sel(state),
  );
}

let toastId = 0;
export function toast(text: string, kind: Toast["kind"] = "error") {
  const id = ++toastId;
  set((s) => ({ toasts: [...s.toasts.filter((t) => t.text !== text), { id, kind, text }] }));
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === "error" ? 6000 : 3000);
}
