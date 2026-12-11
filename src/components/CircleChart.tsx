import { useEffect, useRef, useState } from "react";
import type { Cx } from "../api";
import { fmtPanel, fmtZ, impedance, swr } from "../rf";

export interface CircleTrace {
  label: string;
  color: string;
  freq: number[];
  points: Cx[];
  dash?: boolean;
}
interface Props {
  mode: "smith" | "polar";
  traces: CircleTrace[];
  markers: { id: number; freq: number; color: string; active: boolean }[];
  onPlace: (freq: number) => void;
  onDrag: (id: number, freq: number) => void;
}

const R_CIRCLES = [0.2, 0.5, 1, 2, 5];
const X_ARCS = [0.2, 0.5, 1, 2, 5];

export default function CircleChart({ mode, traces, markers, onPlace, onDrag }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 300, h: 300 });
  const [hover, setHover] = useState<{ t: number; i: number } | null>(null);
  const drag = useRef<number | null>(null);

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(wrap.current!);
    return () => ro.disconnect();
  }, []);

  const live = traces.filter((t) => !t.dash);
  const scale = mode === "polar" ? Math.max(1, ...traces.flatMap((t) => t.points.map(([a, b]) => Math.hypot(a, b)))) : 1;
  const r = Math.max(10, Math.min(size.w, size.h) / 2 - 32);
  const cx = size.w / 2, cy = size.h / 2;
  const toPx = ([a, b]: Cx): [number, number] => [cx + (a / scale) * r, cy - (b / scale) * r];

  useEffect(() => {
    const c = canvas.current!;
    const dpr = devicePixelRatio;
    c.width = size.w * dpr;
    c.height = size.h * dpr;
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    drawGrid(ctx, mode, cx, cy, r, scale);
    for (const t of traces) {
      ctx.strokeStyle = t.color;
      ctx.lineWidth = t.dash ? 1.25 : 1.75;
      ctx.setLineDash(t.dash ? [4, 4] : []);
      ctx.globalAlpha = t.dash ? 0.7 : 1;
      ctx.beginPath();
      t.points.forEach((p, i) => {
        const [x, y] = toPx(p);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      });
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);
    }
    ctx.font = "500 11px 'Geist Mono Variable', ui-monospace, monospace";
    for (const m of markers) {
      for (const t of live) {
        const i = nearestFreq(t.freq, m.freq);
        if (i < 0) continue;
        const [x, y] = toPx(t.points[i]);
        ctx.fillStyle = "#141415";
        ctx.strokeStyle = m.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, m.active ? 5 : 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = m.color;
        ctx.fillText(`M${m.id}`, x + 7, y - 7);
      }
    }
    if (hover && traces[hover.t]) {
      const [x, y] = toPx(traces[hover.t].points[hover.i]);
      ctx.strokeStyle = "rgba(237,237,237,0.7)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.stroke();
    }
  }, [size, traces, markers, hover, mode]);

  const pick = (e: React.MouseEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    let best: { t: number; i: number; d: number } | null = null;
    traces.forEach((t, ti) => {
      if (t.dash) return;
      t.points.forEach((p, i) => {
        const [x, y] = toPx(p);
        const d = (x - mx) ** 2 + (y - my) ** 2;
        if (!best || d < best.d) best = { t: ti, i, d };
      });
    });
    return best as { t: number; i: number; d: number } | null;
  };

  const h = hover && traces[hover.t];
  const g = h ? h.points[hover!.i] : null;

  return (
    <div className="circle-chart" ref={wrap}
      onMouseMove={(e) => {
        const p = pick(e);
        setHover(p && p.d < 40 * 40 ? { t: p.t, i: p.i } : null);
        if (drag.current != null && p) onDrag(drag.current, traces[p.t].freq[p.i]);
      }}
      onMouseLeave={() => { setHover(null); drag.current = null; }}
      onMouseDown={(e) => {
        const p = pick(e);
        if (!p) return;
        const near = markers.find((m) => {
          const t = traces[p.t];
          const i = nearestFreq(t.freq, m.freq);
          if (i < 0) return false;
          const [x, y] = toPx(t.points[i]);
          const rect = canvas.current!.getBoundingClientRect();
          return Math.hypot(x - (e.clientX - rect.left), y - (e.clientY - rect.top)) < 9;
        });
        if (near) drag.current = near.id;
        else if (p.d < 40 * 40) onPlace(traces[p.t].freq[p.i]);
      }}
      onMouseUp={() => { drag.current = null; }}>
      <canvas ref={canvas} style={{ width: size.w, height: size.h }} />
      {h && g && (
        <div className="readout readout-fixed">
          <div className="readout-x">{fmtPanel(h.freq[hover!.i])}</div>
          {mode === "smith" ? (
            <>
              <div className="readout-row"><i style={{ background: h.color }} /><span>Z</span><b>{fmtZ(impedance(g))}</b></div>
              <div className="readout-row"><i style={{ opacity: 0 }} /><span>SWR</span><b>{swr(g) >= 25 ? "≥ 25" : swr(g).toFixed(3)}</b></div>
            </>
          ) : (
            <div className="readout-row"><i style={{ background: h.color }} /><span>{h.label}</span><b>{Math.hypot(g[0], g[1]).toFixed(4)} ∠ {((Math.atan2(g[1], g[0]) * 180) / Math.PI).toFixed(1)}°</b></div>
          )}
        </div>
      )}
      <div className="circle-legend">
        {traces.map((t) => (
          <span key={t.label}><i style={{ background: t.color, opacity: t.dash ? 0.6 : 1 }} />{t.label}</span>
        ))}
      </div>
    </div>
  );
}

function nearestFreq(freq: number[], f: number) {
  if (!freq.length) return -1;
  let best = 0;
  for (let i = 1; i < freq.length; i++) if (Math.abs(freq[i] - f) < Math.abs(freq[best] - f)) best = i;
  return best;
}

function drawGrid(ctx: CanvasRenderingContext2D, mode: "smith" | "polar", cx: number, cy: number, r: number, scale: number) {
  ctx.save();
  ctx.lineWidth = 1;
  const line = "rgba(237,237,237,0.06)", unit = "rgba(237,237,237,0.12)";
  ctx.strokeStyle = line;
  ctx.fillStyle = "#85858b";
  ctx.font = "10px 'Geist Mono Variable', ui-monospace, monospace";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.save();
  ctx.clip();
  if (mode === "smith") {
    for (const k of R_CIRCLES) {
      const rr = r / (1 + k);
      ctx.beginPath();
      ctx.arc(cx + r - rr, cy, rr, 0, Math.PI * 2);
      ctx.strokeStyle = k === 1 ? unit : line;
      ctx.stroke();
    }
    for (const k of X_ARCS) {
      const rr = r / k;
      for (const s of [1, -1]) {
        ctx.beginPath();
        ctx.arc(cx + r, cy - s * rr, rr, 0, Math.PI * 2);
        ctx.strokeStyle = k === 1 ? unit : line;
        ctx.stroke();
      }
    }
  } else {
    for (const k of [0.25, 0.5, 0.75]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * k, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (let a = 0; a < 180; a += 30) {
      const t = (a * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(cx - r * Math.cos(t), cy - r * Math.sin(t));
      ctx.lineTo(cx + r * Math.cos(t), cy + r * Math.sin(t));
      ctx.stroke();
    }
  }
  ctx.restore();
  ctx.strokeStyle = "rgba(237,237,237,0.18)";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - r, cy);
  ctx.lineTo(cx + r, cy);
  ctx.strokeStyle = unit;
  ctx.stroke();
  ctx.textAlign = "center";
  if (mode === "smith") {
    for (const k of R_CIRCLES) ctx.fillText(String(k), cx + r - (2 * r) / (1 + k) + 10, cy - 6);
    for (const k of [0.5, 1, 2]) {
      // label where the reactance arc meets the outer circle
      const t = 2 * Math.atan(1 / k);
      ctx.fillText(`+j${k}`, cx + r * Math.cos(t) * 1.07, cy - r * Math.sin(t) * 1.07 + 3);
      ctx.fillText(`−j${k}`, cx + r * Math.cos(t) * 1.07, cy + r * Math.sin(t) * 1.07 + 3);
    }
  } else {
    ctx.fillText(scale.toFixed(scale > 1 ? 2 : 0), cx + r - 8, cy - 4);
    ctx.fillText("90°", cx, cy - r - 5);
  }
  ctx.restore();
}
