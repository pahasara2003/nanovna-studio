import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

export interface Series {
  label: string;
  color: string;
  values: number[];
  dash?: boolean;
}
export interface ChartMarker {
  id: number;
  x: number;
  color: string;
  active: boolean;
}

interface Props {
  xs: number[];
  series: Series[];
  /** Axis ticks (compact). */
  xTick: (x: number) => string;
  yTick: (y: number) => string;
  /** Hover readout (full precision). */
  xFormat: (x: number) => string;
  yFormat: (y: number) => string;
  markers?: ChartMarker[];
  onPlace?: (x: number) => void;
  onDrag?: (id: number, x: number) => void;
  /** Drag across the plot. Without it the drag zooms the axis locally (double-click resets). */
  onRange?: (x0: number, x1: number) => void;
  yMin?: number;
  yMax?: number;
  /** Faint fill under the main trace. */
  fill?: boolean;
}

const MONO = "11px 'Geist Mono Variable', ui-monospace, monospace";
const AXIS = {
  stroke: "#85858b",
  grid: { stroke: "rgba(237,237,237,0.06)", width: 1 },
  ticks: { stroke: "rgba(237,237,237,0.10)", width: 1, size: 4 },
  font: MONO,
};

export default function RectChart(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const live = useRef(props);
  live.current = props;
  const [hover, setHover] = useState<{ i: number; left: number; top: number } | null>(null);
  const shape = props.series.map((s) => `${s.label}|${s.color}|${s.dash}`).join(",") + `|${!!props.onRange}|${props.yMin}|${props.yMax}|${props.fill}`;

  // (re)build when the set of series changes; data updates go through setData below
  useEffect(() => {
    const el = host.current!;
    const p = live.current;
    const main = p.fill === false ? -1 : p.series.findIndex((s) => !s.dash);
    const opts: uPlot.Options = {
      width: el.clientWidth || 300,
      height: el.clientHeight || 200,
      pxAlign: 0,
      padding: [12, 16, 0, 0],
      legend: { show: false },
      cursor: {
        drag: { x: true, y: false, setScale: !p.onRange },
        points: { size: 7, width: 2, fill: "#141415" },
        x: true,
        y: false,
      },
      scales: {
        x: { time: false },
        y: p.yMin != null || p.yMax != null
          ? { range: (_u, lo, hi) => [p.yMin ?? lo, p.yMax ?? hi] as uPlot.Range.MinMax }
          : { range: (_u, lo, hi) => pad(lo, hi) },
      },
      axes: [
        { ...AXIS, values: (_u, ticks) => ticks.map((t) => live.current.xTick(t)), space: 72, size: 32 },
        { ...AXIS, values: (_u, ticks) => ticks.map((t) => live.current.yTick(t)), size: 52, space: 36, gap: 8 },
      ],
      series: [
        {},
        ...p.series.map((s, i) => ({
          stroke: s.color,
          width: s.dash ? 1.25 : 1.5,
          dash: s.dash ? [4, 4] : undefined,
          alpha: s.dash ? 0.6 : 1,
          points: { show: false },
          // one quiet same-hue fill under the main trace
          fill: i === main ? (u: uPlot) => {
            const g = u.ctx.createLinearGradient(0, u.bbox.top, 0, u.bbox.top + u.bbox.height);
            g.addColorStop(0, s.color + "1f");
            g.addColorStop(1, s.color + "00");
            return g;
          } : undefined,
          fillTo: (u: uPlot) => u.scales.y.min ?? 0,
        })),
      ],
      hooks: {
        draw: [(u) => drawMarkers(u, live.current)],
        setCursor: [
          (u) => {
            const { idx, left, top } = u.cursor;
            setHover(idx == null || left == null || left < 0 ? null : { i: idx, left: left + u.bbox.left / devicePixelRatio, top: (top ?? 0) + u.bbox.top / devicePixelRatio });
          },
        ],
        setSelect: [
          (u) => {
            const cb = live.current.onRange;
            if (!cb || u.select.width < 8) return;
            const a = u.posToVal(u.select.left, "x"), b = u.posToVal(u.select.left + u.select.width, "x");
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
            cb(a, b);
          },
        ],
      },
    };
    const u = new uPlot(opts, data(p), el);
    plot.current = u;

    // marker placement (click) and dragging (grab a marker line)
    let drag: number | null = null;
    let down: [number, number] | null = null;
    const xAt = (e: MouseEvent) => u.posToVal(e.clientX - u.over.getBoundingClientRect().left, "x");
    const onDown = (e: MouseEvent) => {
      down = [e.clientX, e.clientY];
      const left = e.clientX - u.over.getBoundingClientRect().left;
      const hit = live.current.markers?.find((m) => Math.abs(u.valToPos(m.x, "x") - left) < 6);
      if (hit && live.current.onDrag) {
        drag = hit.id;
        e.stopPropagation(); // keep uPlot from starting a range selection
        e.preventDefault();
      }
    };
    const onMove = (e: MouseEvent) => {
      if (drag != null) live.current.onDrag?.(drag, xAt(e));
    };
    const onUp = (e: MouseEvent) => {
      const click = down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4;
      if (drag == null && click && e.target === u.over) live.current.onPlace?.(xAt(e));
      drag = null;
      down = null;
    };
    u.over.addEventListener("mousedown", onDown, true);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    const ro = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      u.destroy();
      plot.current = null;
    };
  }, [shape]);

  useEffect(() => {
    plot.current?.setData(data(props), true);
  }, [props.xs, props.series]);

  useEffect(() => {
    plot.current?.redraw(false, false);
  }, [props.markers]);

  const w = host.current?.clientWidth ?? 0;
  const flip = hover && hover.left > w - 200;
  return (
    <div className="rect-chart" ref={host}>
      {hover && props.xs[hover.i] != null && (
        <div className="readout" style={{ left: hover.left, top: Math.max(8, hover.top - 24), transform: flip ? "translateX(calc(-100% - 14px))" : "translateX(14px)" }}>
          <div className="readout-x">{props.xFormat(props.xs[hover.i])}</div>
          {props.series.map((s) => (
            <div key={s.label} className="readout-row">
              <i style={{ background: s.color, opacity: s.dash ? 0.5 : 1 }} />
              <span>{s.label}</span>
              <b>{isFinite(s.values[hover.i]) ? props.yFormat(s.values[hover.i]) : "—"}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function data(p: Props): uPlot.AlignedData {
  return [p.xs, ...p.series.map((s) => s.values.map((v) => (isFinite(v) ? v : null)))] as uPlot.AlignedData;
}

function pad(lo: number | null, hi: number | null): uPlot.Range.MinMax {
  if (lo == null || hi == null) return [0, 1];
  if (hi - lo < 1e-9) return [lo - 1, hi + 1];
  const p = (hi - lo) * 0.08;
  return [lo - p, hi + p];
}

function drawMarkers(u: uPlot, p: Props) {
  if (!p.markers?.length) return;
  const ctx = u.ctx;
  const { top, height } = u.bbox;
  const dpr = devicePixelRatio;
  ctx.save();
  ctx.font = `500 ${11 * dpr}px 'Geist Mono Variable', ui-monospace, monospace`;
  for (const m of p.markers) {
    const x = Math.round(u.valToPos(m.x, "x", true));
    if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) continue;
    ctx.strokeStyle = m.color;
    ctx.globalAlpha = m.active ? 0.8 : 0.4;
    ctx.lineWidth = dpr;
    ctx.setLineDash(m.active ? [] : [3 * dpr, 3 * dpr]);
    ctx.beginPath();
    ctx.moveTo(x + 0.5, top + 20 * dpr);
    ctx.lineTo(x + 0.5, top + height);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    const i = nearest(p.xs, m.x);
    p.series.forEach((s) => {
      const v = s.values[i];
      if (!isFinite(v) || s.dash) return;
      const y = u.valToPos(v, "y", true);
      ctx.fillStyle = "#141415";
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.arc(x, y, 4 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
    // flag: marker colour tag with dark mono text
    const label = `M${m.id}`;
    const w = ctx.measureText(label).width + 12 * dpr;
    ctx.fillStyle = m.color;
    ctx.globalAlpha = m.active ? 1 : 0.7;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, top, w, 18 * dpr, 4 * dpr);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#141415";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x, top + 9.5 * dpr);
  }
  ctx.restore();
}

function nearest(xs: number[], x: number) {
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
  return best;
}
