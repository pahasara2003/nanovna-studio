import { useEffect, useRef } from "react";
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
  xFormat: (x: number) => string;
  xLabel?: string;
  yFormat: (y: number) => string;
  markers?: ChartMarker[];
  onPlace?: (x: number) => void;
  onDrag?: (id: number, x: number) => void;
  /** Drag across the plot. Without it the drag zooms the axis locally (double-click resets). */
  onRange?: (x0: number, x1: number) => void;
  yMin?: number;
  yMax?: number;
}

const AXIS = { stroke: "#8b95a5", grid: { stroke: "#20262f", width: 1 }, ticks: { stroke: "#2a313b", width: 1, size: 4 }, font: "11px Inter, system-ui, sans-serif" };

export default function RectChart(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const live = useRef(props);
  live.current = props;
  const shape = props.series.map((s) => `${s.label}|${s.color}|${s.dash}`).join(",") + `|${!!props.onRange}|${props.yMin}|${props.yMax}|${props.xLabel}`;

  // (re)build when the set of series changes; data updates go through setData below
  useEffect(() => {
    const el = host.current!;
    const p = live.current;
    const opts: uPlot.Options = {
      width: el.clientWidth || 300,
      height: el.clientHeight || 200,
      pxAlign: 0,
      legend: { live: true },
      cursor: {
        drag: { x: true, y: false, setScale: !p.onRange },
        points: { size: 6 },
        focus: { prox: 30 },
      },
      focus: { alpha: 0.35 },
      scales: {
        x: { time: false },
        y: p.yMin != null || p.yMax != null
          ? { range: (_u, lo, hi) => [p.yMin ?? lo, p.yMax ?? hi] as uPlot.Range.MinMax }
          : { range: (_u, lo, hi) => pad(lo, hi) },
      },
      axes: [
        { ...AXIS, values: (_u, ticks) => ticks.map((t) => live.current.xFormat(t)), space: 70 },
        { ...AXIS, values: (_u, ticks) => ticks.map((t) => live.current.yFormat(t)), size: 62, space: 32 },
      ],
      series: [
        { label: p.xLabel ?? "Freq", value: (_u, v) => (v == null ? "—" : live.current.xFormat(v)) },
        ...p.series.map((s) => ({
          label: s.label,
          stroke: s.color,
          width: s.dash ? 1.25 : 1.75,
          dash: s.dash ? [4, 4] : undefined,
          points: { show: false },
          value: (_u: uPlot, v: number | null) => (v == null ? "—" : live.current.yFormat(v)),
        })),
      ],
      hooks: {
        draw: [(u) => drawMarkers(u, live.current)],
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

  return <div className="rect-chart" ref={host} />;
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
  ctx.font = `${600} ${11 * dpr}px Inter, system-ui, sans-serif`;
  for (const m of p.markers) {
    const x = Math.round(u.valToPos(m.x, "x", true));
    if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) continue;
    ctx.strokeStyle = m.color;
    ctx.globalAlpha = m.active ? 0.9 : 0.55;
    ctx.lineWidth = dpr;
    ctx.setLineDash(m.active ? [] : [3 * dpr, 3 * dpr]);
    ctx.beginPath();
    ctx.moveTo(x + 0.5, top);
    ctx.lineTo(x + 0.5, top + height);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    // intersection dots
    const i = nearest(p.xs, m.x);
    p.series.forEach((s) => {
      const v = s.values[i];
      if (!isFinite(v) || s.dash) return;
      const y = u.valToPos(v, "y", true);
      ctx.fillStyle = "#0e1116";
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.arc(x, y, 3.5 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
    // flag
    const label = `M${m.id}`;
    const w = ctx.measureText(label).width + 8 * dpr;
    ctx.fillStyle = m.color;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, top + 2 * dpr, w, 16 * dpr, 3 * dpr);
    ctx.fill();
    ctx.fillStyle = "#0e1116";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x, top + 10.5 * dpr);
  }
  ctx.restore();
}

function nearest(xs: number[], x: number) {
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
  return best;
}
