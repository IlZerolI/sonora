import type { ReactNode } from "react";
import { cx } from "./ui";

// ------------------------------------------------------------------ helpers
export interface Series {
  name: string;
  color: string;
  points: [number, number][];
  dashed?: boolean;
  fill?: boolean;
}

export interface Marker {
  x: number;
  y: number;
  label?: string;
  color?: string;
}

function compact(v: number): string {
  const a = Math.abs(v);
  if (a === 0) return "0";
  if (a >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (a >= 1e4) return (v / 1e3).toFixed(0) + "k";
  if (a >= 1000) return (v / 1000).toFixed(a >= 10000 ? 0 : 1) + "k";
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2).replace(/\.0+$|\.?0+$/g, "");
  if (a >= 0.01) return v.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return v.toExponential(1);
}

function niceTicks(min: number, max: number, count: number): number[] {
  const span = max - min;
  if (!(span > 0) || !Number.isFinite(span)) return [min];
  const raw = span / Math.max(1, count);
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / power;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * power;
  const first = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = first; v <= max + step * 1e-6 && ticks.length < 24; v += step) ticks.push(Math.round(v / step) * step);
  return ticks;
}

function logTicks(min: number, max: number): number[] {
  const lo = Math.floor(Math.log10(Math.max(min, 1e-12)));
  const hi = Math.ceil(Math.log10(Math.max(max, 1e-11)));
  const ticks: number[] = [];
  for (let e = lo; e <= hi && ticks.length < 18; e++) {
    const v = Math.pow(10, e);
    if (v >= min * 0.999 && v <= max * 1.001) ticks.push(v);
  }
  return ticks.length ? ticks : [min, max];
}

// ------------------------------------------------------------------ LineChart (SVG)
interface LineChartProps {
  series: Series[];
  xDomain?: [number, number];
  yDomain?: [number, number];
  xLabel?: string;
  yLabel?: string;
  xLog?: boolean;
  yLog?: boolean;
  xFormat?: (value: number) => string;
  yFormat?: (value: number) => string;
  height?: number;
  markers?: Marker[];
  markerLabelLimit?: number;
  legend?: boolean;
  diagonal?: boolean;
  ariaLabel?: string;
  yIncludeZero?: boolean;
}

const W = 860;
const M = { left: 62, right: 18, top: 16, bottom: 44 };

export function LineChart({
  series,
  xDomain,
  yDomain,
  xLabel,
  yLabel,
  xLog = false,
  yLog = false,
  xFormat = compact,
  yFormat = compact,
  height = 320,
  markers = [],
  markerLabelLimit = 8,
  legend = false,
  diagonal = false,
  ariaLabel,
  yIncludeZero = false,
}: LineChartProps) {
  const clean = series.filter((item) => item.points.length > 0);
  if (clean.length === 0) {
    return <div className="chart-empty">No data to plot.</div>;
  }
  const tx = (v: number) => (xLog ? Math.log10(Math.max(v, 1e-12)) : v);
  const ty = (v: number) => (yLog ? Math.log10(Math.max(v, 1e-12)) : v);

  let xMin = xDomain ? xDomain[0] : Infinity;
  let xMax = xDomain ? xDomain[1] : -Infinity;
  let yMin = yDomain ? yDomain[0] : Infinity;
  let yMax = yDomain ? yDomain[1] : -Infinity;
  if (!xDomain) {
    for (const item of clean) for (const [x] of item.points) { if (x < xMin) xMin = x; if (x > xMax) xMax = x; }
  }
  if (!yDomain) {
    for (const item of clean) for (const [, y] of item.points) { if (Number.isFinite(y)) { if (y < yMin) yMin = y; if (y > yMax) yMax = y; } }
    for (const marker of markers) { if (marker.y < yMin) yMin = marker.y; if (marker.y > yMax) yMax = marker.y; }
    if (yIncludeZero) { yMin = Math.min(0, yMin); yMax = Math.max(0, yMax); }
  }
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || !Number.isFinite(yMin) || !Number.isFinite(yMax)) {
    return <div className="chart-empty">No finite data to plot.</div>;
  }
  if (xMax === xMin) { xMax += 1; xMin -= 1; }
  if (yMax === yMin) { yMax += 1; yMin -= 1; }
  const yPad = (yMax - yMin) * 0.06;
  if (!yDomain) { yMax += yPad; yMin -= yPad; }

  const x0 = tx(xMin);
  const x1 = tx(xMax);
  const y0 = ty(yMin);
  const y1 = ty(yMax);
  const plotW = W - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const sx = (v: number) => M.left + ((tx(v) - x0) / (x1 - x0)) * plotW;
  const sy = (v: number) => M.top + (1 - (ty(v) - y0) / (y1 - y0)) * plotH;

  const xt = xLog ? logTicks(xMin, xMax) : niceTicks(xMin, xMax, 7);
  const yt = yLog ? logTicks(yMin, yMax) : niceTicks(yMin, yMax, 5);
  const baseline = M.top + plotH;

  const pathFor = (points: [number, number][]) => {
    const stride = Math.max(1, Math.ceil(points.length / 1400));
    let d = "";
    for (let i = 0; i < points.length; i += stride) {
      const [x, y] = points[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if ((xLog && x <= 0) || (yLog && y <= 0)) continue;
      d += (d ? "L" : "M") + sx(x).toFixed(2) + " " + sy(y).toFixed(2);
    }
    return d;
  };
  const lastIndex = (points: [number, number][]) => points.length - 1 - ((points.length - 1) % Math.max(1, Math.ceil(points.length / 1400)));

  return (
    <div className="chart">
      <svg viewBox={"0 0 " + W + " " + height} className="chart-svg" role="img" aria-label={ariaLabel || "Line chart"}>
        <rect x={M.left} y={M.top} width={plotW} height={plotH} className="chart-plot-bg" />
        {yt.map((tick) => (
          <g key={"y" + tick}>
            <line x1={M.left} x2={M.left + plotW} y1={sy(tick)} y2={sy(tick)} className="chart-grid" />
            <text x={M.left - 8} y={sy(tick)} className="chart-tick" textAnchor="end" dominantBaseline="middle">{yFormat(tick)}</text>
          </g>
        ))}
        {xt.map((tick) => (
          <g key={"x" + tick}>
            <line x1={sx(tick)} x2={sx(tick)} y1={M.top} y2={baseline} className="chart-grid" />
            <text x={sx(tick)} y={baseline + 16} className="chart-tick" textAnchor="middle">{xFormat(tick)}</text>
          </g>
        ))}
        <line x1={M.left} x2={M.left + plotW} y1={baseline} y2={baseline} className="chart-axis" />
        <line x1={M.left} x2={M.left} y1={M.top} y2={baseline} className="chart-axis" />
        {diagonal && <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} className="chart-diagonal" />}
        {clean.map((item, index) => {
          const d = pathFor(item.points);
          if (!d) return null;
          let area = "";
          if (item.fill && !xLog) {
            const last = item.points[lastIndex(item.points)];
            area = d + "L" + sx(last[0]).toFixed(2) + " " + baseline + "L" + sx(item.points[0][0]).toFixed(2) + " " + baseline + "Z";
          }
          return (
            <g key={item.name + index}>
              {area && <path d={area} fill={item.color} opacity={0.12} />}
              <path d={d} fill="none" stroke={item.color} strokeWidth={1.8} strokeDasharray={item.dashed ? "5 4" : undefined} strokeLinejoin="round" strokeLinecap="round" />
            </g>
          );
        })}
        {markers.slice(0, 60).map((marker, index) => (
          <g key={"m" + index}>
            <circle cx={sx(marker.x)} cy={sy(marker.y)} r={3.2} fill={marker.color || "#f5a524"} stroke="#0b1017" strokeWidth={1.2}>
              <title>{(marker.label ? marker.label + " · " : "") + xFormat(marker.x) + ", " + yFormat(marker.y)}</title>
            </circle>
            {marker.label && index < markerLabelLimit && (
              <text x={Math.min(sx(marker.x) + 6, W - M.right - 52)} y={sy(marker.y) - 7} className="chart-marker-label">{marker.label}</text>
            )}
          </g>
        ))}
        {xLabel && <text x={M.left + plotW / 2} y={height - 8} className="chart-axis-label" textAnchor="middle">{xLabel}</text>}
        {yLabel && <text x={14} y={M.top + plotH / 2} className="chart-axis-label" textAnchor="middle" transform={"rotate(-90 14 " + (M.top + plotH / 2) + ")"}>{yLabel}</text>}
      </svg>
      {legend && clean.length > 1 && (
        <div className="chart-legend">
          {clean.map((item, index) => (
            <span key={item.name + index} className="chart-legend-item">
              <i style={{ background: item.color }} />
              {item.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ ScoreBars
interface ScoreBarsProps {
  items: { label: string; value: number; sub?: ReactNode }[];
  max?: number;
  format?: (value: number) => string;
  color?: string;
  tone?: "accent" | "info" | "good" | "bad";
}

export function ScoreBars({ items, max = 1, format = (v) => v.toFixed(3), color, tone = "accent" }: ScoreBarsProps) {
  if (!items.length) return <div className="chart-empty">No scores.</div>;
  return (
    <ul className="score-bars">
      {items.map((item, index) => (
        <li key={item.label + index} className="score-row">
          <div className="score-head">
            <span className="score-label">{item.label}</span>
            <span className="score-value mono">{format(item.value)}</span>
          </div>
          <div className="score-track">
            <span
              className={cx("score-fill", "score-" + tone)}
              style={{ width: Math.min(100, Math.max(0, (item.value / max) * 100)).toFixed(2) + "%", ...(color ? { background: color } : {}) }}
            />
          </div>
          {item.sub && <div className="score-sub">{item.sub}</div>}
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------ MFCC mean/std bars
export function MfccBars({ items }: { items: { index: number; mean: number; std: number }[] }) {
  if (!items.length) return <div className="chart-empty">No coefficients.</div>;
  const Wm = 860;
  const Hm = 280;
  const m = { left: 56, right: 14, top: 16, bottom: 38 };
  const plotW = Wm - m.left - m.right;
  const plotH = Hm - m.top - m.bottom;
  const skip = items.slice(1); // c0 is mostly log energy and dwarfs the rest
  const values = skip.flatMap((item) => [item.mean - item.std, item.mean + item.std, 0]);
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (max === min) { max += 1; min -= 1; }
  const pad = (max - min) * 0.08;
  min -= pad;
  max += pad;
  const sy = (v: number) => m.top + (1 - (v - min) / (max - min)) * plotH;
  const step = plotW / Math.max(1, skip.length);
  const barW = Math.min(34, step * 0.56);
  const ticks = niceTicks(min, max, 5);
  return (
    <div className="chart">
      <svg viewBox={"0 0 " + Wm + " " + Hm} className="chart-svg" role="img" aria-label="MFCC mean and standard deviation per coefficient (c1 to cN)">
        <rect x={m.left} y={m.top} width={plotW} height={plotH} className="chart-plot-bg" />
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={m.left} x2={m.left + plotW} y1={sy(tick)} y2={sy(tick)} className="chart-grid" />
            <text x={m.left - 8} y={sy(tick)} className="chart-tick" textAnchor="end" dominantBaseline="middle">{compact(tick)}</text>
          </g>
        ))}
        <line x1={m.left} x2={m.left + plotW} y1={sy(0)} y2={sy(0)} className="chart-axis" />
        {skip.map((item, i) => {
          const cx = m.left + step * (i + 0.5);
          const top = sy(Math.max(item.mean, 0));
          const bottom = sy(Math.min(item.mean, 0));
          const hi = sy(item.mean + item.std);
          const lo = sy(item.mean - item.std);
          return (
            <g key={item.index}>
              <rect x={cx - barW / 2} y={top} width={barW} height={Math.max(1, bottom - top)} fill="#f5a524" opacity={0.85} rx={1}>
                <title>c{item.index}: mean {item.mean.toFixed(2)} ± {item.std.toFixed(2)}</title>
              </rect>
              <line x1={cx} x2={cx} y1={hi} y2={lo} stroke="#e6edf7" strokeWidth={1.3} />
              <line x1={cx - 4} x2={cx + 4} y1={hi} y2={hi} stroke="#e6edf7" strokeWidth={1.3} />
              <line x1={cx - 4} x2={cx + 4} y1={lo} y2={lo} stroke="#e6edf7" strokeWidth={1.3} />
              <text x={cx} y={Hm - 20} className="chart-tick" textAnchor="middle">c{item.index}</text>
            </g>
          );
        })}
        <text x={m.left + plotW / 2} y={Hm - 5} className="chart-axis-label" textAnchor="middle">MFCC coefficient index (c0 omitted: it tracks overall log energy)</text>
      </svg>
    </div>
  );
}

// ------------------------------------------------------------------ Distribution bars (datasets / counts)
export function DistributionBars({ items, unit = "items" }: { items: { label: string; count: number }[]; unit?: string }) {
  const max = Math.max(1, ...items.map((item) => item.count));
  return (
    <ul className="score-bars">
      {items.map((item) => (
        <li key={item.label} className="score-row">
          <div className="score-head">
            <span className="score-label">{item.label}</span>
            <span className="score-value mono">{item.count} {unit}</span>
          </div>
          <div className="score-track">
            <span className="score-fill score-accent" style={{ width: ((item.count / max) * 100).toFixed(2) + "%" }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
