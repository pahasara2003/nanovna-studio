import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type Cx = [number, number];
export interface Sweep {
  freq: number[];
  s11: Cx[];
  s21: Cx[];
}
export type Correction = "app" | "device" | "raw";
export interface SweepConfig {
  start: number;
  stop: number;
  points: number;
  averaging: number;
  port_ext_ps: number;
  correction: Correction;
}
export interface DeviceInfo {
  port: string;
  board: string;
  version: string;
  info: string;
  max_points: number;
}
export interface CalSummary {
  name: string;
  created: string;
  start: number;
  stop: number;
  points: number;
  has_thru: boolean;
}
export type Standard = "open" | "short" | "load" | "thru" | "isolation";
export interface Status {
  connected: boolean;
  device: DeviceInfo | null;
  running: boolean;
  /** A sweep is in progress (it finishes even after a pause). */
  sweeping: boolean;
  config: SweepConfig;
  calibration: CalSummary | null;
  cal_measured: Standard[];
  cal_measured_points: number;
  api_url: string;
}
export interface Frame {
  seq: number;
  time_ms: number;
  duration_ms: number;
  correction: Correction;
  warning: string | null;
  averaged: number;
  sweep: Sweep;
}
export interface DeviceSettings {
  power: number | null;
  bandwidth_hz: number | null;
  battery_mv: number | null;
}
export interface PortInfo {
  path: string;
  label: string;
  nanovna: boolean;
}
export interface CalKit {
  open_c_ff: number;
  open_delay_ps: number;
  short_l_ph: number;
  short_delay_ps: number;
  load_ohm: number;
  thru_delay_ps: number;
}
export interface Point {
  freq_hz: number;
  s11_db: number;
  swr: number;
  r_ohm: number;
  x_ohm: number;
  l_or_c: number;
  s21_db: number;
  s21_phase_deg: number;
}
export interface Band {
  start_hz: number;
  stop_hz: number;
  width_hz: number;
}
export interface Analysis {
  points: number;
  start_hz: number;
  stop_hz: number;
  s11: {
    best_match: Point;
    swr_below_2: Band[];
    swr_below_1_5: Band[];
    resonances: { freq_hz: number; kind: "series" | "parallel"; r_ohm: number }[];
  };
  s21: { max: Point; min: Point; passband_3db: Band | null; center_hz: number | null; q: number | null };
}
export interface Tdr {
  time_ns: number[];
  distance_m: number[];
  impulse: number[];
  impedance: number[];
  peak_m: number;
}

export const api = {
  listPorts: () => invoke<PortInfo[]>("list_ports"),
  connect: (port?: string) => invoke<Status>("connect", { port: port ?? null }),
  disconnect: () => invoke<Status>("disconnect"),
  status: () => invoke<Status>("status"),
  setRunning: (running: boolean) => invoke<Status>("set_running", { running }),
  setConfig: (config: SweepConfig) => invoke<Status>("set_config", { config }),
  singleSweep: () => invoke<void>("single_sweep"),
  deviceSettings: () => invoke<DeviceSettings>("device_settings"),
  setPower: (level: number) => invoke<DeviceSettings>("set_power", { level }),
  setBandwidth: (hz: number) => invoke<DeviceSettings>("set_bandwidth", { hz }),
  command: (line: string) => invoke<string>("device_command", { line }),
  capture: () => invoke<ArrayBuffer>("capture"),
  calMeasure: (standard: Standard) => invoke<Status>("cal_measure", { standard }),
  calReset: () => invoke<Status>("cal_reset"),
  calCompute: (kit: CalKit, name: string) => invoke<Status>("cal_compute", { kit, name }),
  calList: () => invoke<CalSummary[]>("cal_list"),
  calLoad: (name: string) => invoke<Status>("cal_load", { name }),
  calDelete: (name: string) => invoke<Status>("cal_delete", { name }),
  deviceCal: (step: string, slot?: number) => invoke<string>("device_cal", { step, slot: slot ?? null }),
  analyze: (sweep: Sweep) => invoke<Analysis | null>("analyze", { sweep }),
  timeDomain: (sweep: Sweep, vf: number, window: number) => invoke<Tdr | null>("time_domain", { sweep, vf, window }),
  exportFile: (path: string, format: string, sweep: Sweep) => invoke<void>("export_file", { path, format, sweep }),
  savePng: (path: string, data: number[]) => invoke<void>("save_png", { path, data }),
  importTouchstone: (path: string) => invoke<Sweep>("import_touchstone", { path }),
};

export const onFrame = (cb: (f: Frame) => void) => listen<Frame>("frame", (e) => cb(e.payload));
export const onStatus = (cb: (s: Status) => void) => listen<Status>("status", (e) => cb(e.payload));
export const onProgress = (cb: (p: { done: number; total: number }) => void) => listen<{ done: number; total: number }>("progress", (e) => cb(e.payload));
export const onDeviceError = (cb: (m: string) => void) => listen<string>("device-error", (e) => cb(e.payload));

export const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e));
