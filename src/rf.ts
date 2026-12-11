import type { Cx, Sweep } from "./api";

export type Fmt =
  | "logmag" | "phase" | "gdelay" | "linmag" | "swr" | "real" | "imag"
  | "r" | "x" | "zmag" | "l" | "c" | "q" | "smith" | "polar" | "tdr";

export type Channel = "s11" | "s21";

interface FmtInfo {
  label: string;
  unit: string;
  /** Meaningful for S21 too (otherwise S11 only). */
  s21: boolean;
  kind: "rect" | "smith" | "polar" | "tdr";
}

export const FORMATS: Record<Fmt, FmtInfo> = {
  logmag: { label: "Log magnitude", unit: "dB", s21: true, kind: "rect" },
  phase: { label: "Phase", unit: "°", s21: true, kind: "rect" },
  gdelay: { label: "Group delay", unit: "ns", s21: true, kind: "rect" },
  linmag: { label: "Linear magnitude", unit: "", s21: true, kind: "rect" },
  real: { label: "Real", unit: "", s21: true, kind: "rect" },
  imag: { label: "Imaginary", unit: "", s21: true, kind: "rect" },
  swr: { label: "SWR", unit: ":1", s21: false, kind: "rect" },
  r: { label: "Resistance R", unit: "Ω", s21: false, kind: "rect" },
  x: { label: "Reactance X", unit: "Ω", s21: false, kind: "rect" },
  zmag: { label: "Impedance |Z|", unit: "Ω", s21: false, kind: "rect" },
  l: { label: "Series inductance", unit: "nH", s21: false, kind: "rect" },
  c: { label: "Series capacitance", unit: "pF", s21: false, kind: "rect" },
  q: { label: "Q factor", unit: "", s21: false, kind: "rect" },
  smith: { label: "Smith chart", unit: "", s21: false, kind: "smith" },
  polar: { label: "Polar", unit: "", s21: true, kind: "polar" },
  tdr: { label: "Time domain (TDR)", unit: "Ω", s21: false, kind: "tdr" },
};

export const FORMAT_GROUPS: { label: string; items: Fmt[] }[] = [
  { label: "Magnitude & phase", items: ["logmag", "phase", "gdelay", "linmag", "real", "imag"] },
  { label: "Impedance (S11)", items: ["swr", "r", "x", "zmag", "l", "c", "q"] },
  { label: "Charts", items: ["smith", "polar", "tdr"] },
];

export const Z0 = 50;
const abs = ([a, b]: Cx) => Math.hypot(a, b);
export const db = (g: Cx) => 20 * Math.log10(Math.max(abs(g), 1e-12));
export const swr = (g: Cx) => {
  const m = Math.min(abs(g), 0.999999);
  return (1 + m) / (1 - m);
};
export function impedance([a, b]: Cx): Cx {
  // Z0 (1+g)/(1-g)
  const dr = 1 - a, di = -b;
  const d = dr * dr + di * di || 1e-30;
  const nr = 1 + a, ni = b;
  return [(Z0 * (nr * dr + ni * di)) / d, (Z0 * (ni * dr - nr * di)) / d];
}
const deg = ([a, b]: Cx) => (Math.atan2(b, a) * 180) / Math.PI;

/** One display trace for `fmt` of `ch`. */
export function values(fmt: Fmt, s: Sweep, ch: Channel): number[] {
  const g = s[ch];
  const f = s.freq;
  switch (fmt) {
    case "logmag": return g.map(db);
    case "phase": return g.map(deg);
    case "linmag": return g.map(abs);
    case "real": return g.map((v) => v[0]);
    case "imag": return g.map((v) => v[1]);
    case "swr": return g.map(swr);
    case "r": return g.map((v) => impedance(v)[0]);
    case "x": return g.map((v) => impedance(v)[1]);
    case "zmag": return g.map((v) => abs(impedance(v)));
    case "l": return g.map((v, i) => (impedance(v)[1] / (2 * Math.PI * f[i])) * 1e9);
    case "c": return g.map((v, i) => (-1 / (2 * Math.PI * f[i] * impedance(v)[1])) * 1e12);
    case "q": return g.map((v) => { const z = impedance(v); return Math.abs(z[1]) / Math.max(Math.abs(z[0]), 1e-9); });
    case "gdelay": {
      const ph = unwrap(g.map((v) => Math.atan2(v[1], v[0])));
      return ph.map((_, i) => {
        const a = Math.max(i - 1, 0), b = Math.min(i + 1, ph.length - 1);
        return b === a ? 0 : (-(ph[b] - ph[a]) / (2 * Math.PI * (f[b] - f[a]))) * 1e9;
      });
    }
    default: return [];
  }
}

function unwrap(p: number[]): number[] {
  const out = p.slice();
  for (let i = 1; i < out.length; i++) {
    let d = out[i] - out[i - 1];
    while (d > Math.PI) { out[i] -= 2 * Math.PI; d -= 2 * Math.PI; }
    while (d < -Math.PI) { out[i] += 2 * Math.PI; d += 2 * Math.PI; }
  }
  return out;
}

export function nearestIndex(freq: number[], f: number): number {
  let lo = 0, hi = freq.length - 1;
  if (hi < 0) return -1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (freq[m] < f) lo = m; else hi = m;
  }
  return Math.abs(freq[lo] - f) <= Math.abs(freq[hi] - f) ? lo : hi;
}

const PREFIX: [number, string][] = [[1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"], [1e-15, "f"]];

/** Engineering notation: 1.234 µH, 47.0 pF. */
export function eng(v: number, unit: string, digits = 4): string {
  if (!isFinite(v)) return "—";
  if (v === 0) return `0 ${unit}`;
  const a = Math.abs(v);
  const [m, p] = PREFIX.find(([m]) => a >= m * 0.9995) ?? PREFIX[PREFIX.length - 1];
  return `${(v / m).toPrecision(digits)} ${p}${unit}`;
}

/** 14.2 MHz, 50 kHz, 1.5 GHz: trailing zeros trimmed, Hz precision kept. */
export function fmtFreq(hz: number, maxDecimals = 6): string {
  if (!isFinite(hz)) return "—";
  const [m, p] = hz >= 1e9 ? [1e9, "GHz"] : hz >= 1e6 ? [1e6, "MHz"] : hz >= 1e3 ? [1e3, "kHz"] : [1, "Hz"];
  const s = (hz / m).toFixed(Math.min(maxDecimals, Math.round(Math.log10(m))));
  return `${s.includes(".") ? s.replace(/\.?0+$/, "") : s} ${p}`;
}

/** Parse "14.2M", "146.52 MHz", "1.5g", "50k", "7100000". Returns NaN if invalid. */
export function parseFreq(text: string): number {
  const m = text.trim().toLowerCase().replace(/\s+/g, "").match(/^([0-9]*\.?[0-9]+)(g|m|k)?(hz)?$/);
  if (!m) return NaN;
  const mul = m[2] === "g" ? 1e9 : m[2] === "m" ? 1e6 : m[2] === "k" ? 1e3 : 1;
  return Math.round(parseFloat(m[1]) * mul);
}

export const fmtValue = (fmt: Fmt, v: number | null | undefined) => valueText(fmt, v).replace(/^-/, "−");

function valueText(fmt: Fmt, v: number | null | undefined): string {
  if (v == null || !isFinite(v)) return "—";
  switch (fmt) {
    case "logmag": return `${v.toFixed(2)} dB`;
    case "phase": return `${v.toFixed(1)}°`;
    case "gdelay": return `${v.toFixed(3)} ns`;
    case "swr": return v >= 25 ? "≥ 25" : `${v.toFixed(v >= 10 ? 1 : 3)}:1`;
    case "r": case "x": case "zmag": return eng(v, "Ω");
    case "l": return eng(v * 1e-9, "H");
    case "c": return eng(v * 1e-12, "F");
    case "tdr": return `${v.toFixed(1)} Ω`;
    default: return v.toPrecision(4);
  }
}

/** Human readout of one sweep point, for markers and the Smith chart hover. */
export function readout(s: Sweep, i: number) {
  const g = s.s11[i], t = s.s21[i], f = s.freq[i];
  const z = impedance(g);
  const w = 2 * Math.PI * f;
  return {
    freq: f,
    s11db: db(g),
    swr: swr(g),
    z,
    zmag: abs(z),
    lc: z[1] >= 0 ? eng(z[1] / w, "H") : eng(-1 / (w * z[1]), "F"),
    q: Math.abs(z[1]) / Math.max(Math.abs(z[0]), 1e-9),
    s21db: db(t),
    s21deg: deg(t),
    s11deg: deg(g),
  };
}

const num = (v: number) => eng(v, "", 4).replace(" ", "");
export const fmtZ = ([r, x]: Cx) => `${num(r)} ${x < 0 ? "−" : "+"} j${num(Math.abs(x))} Ω`;

/** Front-panel readout: fixed decimals in groups of three, like a bench analyzer display. */
export function fmtPanel(hz: number): string {
  if (!isFinite(hz) || hz <= 0) return "—";
  const [m, unit, dec] = hz >= 1e9 ? [1e9, "GHz", 6] : hz >= 1e6 ? [1e6, "MHz", 6] : hz >= 1e3 ? [1e3, "kHz", 3] : [1, "Hz", 0];
  const [i, f = ""] = (hz / m).toFixed(dec).split(".");
  return `${i}${f ? "." + f.replace(/(\d{3})(?=\d)/g, "$1 ") : ""} ${unit}`;
}

/** Compact axis tick: 70k, 2.5, −20. The unit is shown once in the panel header. */
export function fmtTick(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${+(v / 1e9).toPrecision(3)}G` : a >= 1e6 ? `${+(v / 1e6).toPrecision(3)}M` : a >= 1e3 ? `${+(v / 1e3).toPrecision(3)}k` : `${+v.toPrecision(3)}`;
  return s.replace("-", "−");
}
