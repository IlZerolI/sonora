import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "../api/client";
import type { Spectrogram } from "../api/types";
import { magma } from "../lib/color";
import { formatHz, formatNumber } from "../lib/format";
import { useElementSize } from "../lib/hooks";
import { niceStep } from "../lib/waveform";

export interface SpectrogramParams {
  n_fft: number;
  hop_length: number;
  window: string;
  scale: "linear" | "log" | "mel";
  representation: "db" | "magnitude" | "power";
  n_mels: number;
  fmin: number;
  fmax: number | null;
  dynamic_range_db: number;
}

interface SpectrogramViewProps {
  assetId: string;
  params: SpectrogramParams;
  displayHeight?: number;
  reloadKey?: number;
  onData?: (data: Spectrogram) => void;
}

const MARGIN = { left: 62, right: 14, top: 10, bottom: 38 };

// 256-entry palette lookup table from the shared magma ramp.
const LUT: Uint8ClampedArray = (() => {
  const table = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = magma(i / 255);
    table[i * 3] = r;
    table[i * 3 + 1] = g;
    table[i * 3 + 2] = b;
  }
  return table;
})();

const LEGEND_STOPS = Array.from({ length: 9 }, (_, i) => {
  const [r, g, b] = magma(i / 8);
  return "rgb(" + r + "," + g + "," + b + ") " + ((i / 8) * 100).toFixed(1) + "%";
}).join(", ");

export function SpectrogramView({ assetId, params, displayHeight = 420, reloadKey = 0, onData }: SpectrogramViewProps) {
  const [wrapRef, { width }] = useElementSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<{ key: string; image: ImageData } | null>(null);
  const [data, setData] = useState<Spectrogram | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hover, setHover] = useState<{ col: number; row: number; x: number; y: number } | null>(null);
  const onDataRef = useRef(onData);
  onDataRef.current = onData;

  const requestWidth = Math.max(320, Math.min(2000, Math.round(width || 900)));
  const { n_fft, hop_length, window: win, scale, representation, n_mels, fmin, fmax, dynamic_range_db } = params;

  useEffect(() => {
    if (!assetId || !width) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .spectrogram(assetId, {
        n_fft,
        hop_length,
        window: win,
        scale,
        representation,
        n_mels,
        fmin,
        fmax: fmax ?? undefined,
        width: requestWidth,
        height: displayHeight,
        dynamic_range_db,
      })
      .then((result) => {
        if (cancelled) return;
        setData(result);
        onDataRef.current?.(result);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [assetId, requestWidth, displayHeight, n_fft, hop_length, win, scale, representation, n_mels, fmin, fmax, dynamic_range_db, reloadKey]);

  // Clear hover when the data changes so stale cells are never reported.
  useEffect(() => setHover(null), [data]);

  const cssW = Math.max(300, Math.round(width || 300));
  const cssH = displayHeight;
  const plot = { x: MARGIN.left, y: MARGIN.top, w: cssW - MARGIN.left - MARGIN.right, h: cssH - MARGIN.top - MARGIN.bottom };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !data || plot.w <= 10 || plot.h <= 10) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const rows = data.data.length;
    const cols = rows ? data.data[0].length : 0;
    const vmin = data.vmin;
    const vmax = data.vmax;
    const range = vmax - vmin || 1;

    // Build (or reuse) the colour-mapped bitmap at native matrix resolution.
    const key = data.asset_id + "|" + rows + "x" + cols + "|" + vmin + "|" + vmax + "|" + data.scale + "|" + data.representation + "|" + data.n_fft + "|" + data.effective_hop_length + "|" + data.times[data.times.length - 1];
    let image: ImageData;
    if (imageRef.current && imageRef.current.key === key) {
      image = imageRef.current.image;
    } else {
      image = ctx.createImageData(cols, rows);
      const pixels = image.data;
      for (let r = 0; r < rows; r++) {
        const sourceRow = data.data[r];
        const targetRow = rows - 1 - r; // low frequencies at the bottom
        for (let c = 0; c < cols; c++) {
          const value = sourceRow[c];
          const t = Number.isFinite(value) ? (value - vmin) / range : 0;
          const idx = Math.max(0, Math.min(255, Math.round(t * 255))) * 3;
          const p = (targetRow * cols + c) * 4;
          pixels[p] = LUT[idx];
          pixels[p + 1] = LUT[idx + 1];
          pixels[p + 2] = LUT[idx + 2];
          pixels[p + 3] = 255;
        }
      }
      imageRef.current = { key, image };
    }

    // Draw the bitmap into the plot rectangle, then overlay axes.
    const off = document.createElement("canvas");
    off.width = cols;
    off.height = rows;
    off.getContext("2d")?.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, 0, 0, cols, rows, plot.x, plot.y, plot.w, plot.h);

    // axes frame
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 1;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.fillStyle = "#8b98ab";

    // x ticks (time)
    const duration = data.times.length ? data.times[data.times.length - 1] : data.duration;
    const step = niceStep(duration || 1, Math.max(3, Math.floor(plot.w / 90)));
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let t = 0; t <= duration + step * 1e-6; t += step) {
      const x = plot.x + (t / (duration || 1)) * plot.w;
      if (x < plot.x - 1 || x > plot.x + plot.w + 1) continue;
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, plot.y + plot.h);
      ctx.lineTo(Math.round(x) + 0.5, plot.y + plot.h + 4);
      ctx.stroke();
      const label = duration >= 60 ? Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0") : t.toFixed(step < 1 ? (step < 0.1 ? 2 : 1) : 0) + " s";
      ctx.fillText(label, Math.max(plot.x + 12, Math.min(plot.x + plot.w - 12, x)), plot.y + plot.h + 7);
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("time", plot.x + plot.w - 26, plot.y + plot.h + 24);

    // y ticks (frequency): evenly spaced rows; for mel/log scales rows are spaced evenly in that scale.
    const tickCount = Math.min(7, Math.max(3, Math.floor(plot.h / 46)));
    ctx.textAlign = "right";
    for (let i = 0; i <= tickCount; i++) {
      const fraction = i / tickCount;
      const row = Math.max(0, Math.min(rows - 1, Math.round(fraction * (rows - 1))));
      const y = plot.y + plot.h - fraction * plot.h;
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.beginPath();
      ctx.moveTo(plot.x - 4, Math.round(y) + 0.5);
      ctx.lineTo(plot.x, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.fillStyle = "#8b98ab";
      ctx.fillText(formatHz(data.freqs[row]), plot.x - 8, Math.max(plot.y + 6, Math.min(plot.y + plot.h - 6, y)));
    }

    // hover crosshair + cell outline
    if (hover && hover.col >= 0 && hover.col < cols && hover.row >= 0 && hover.row < rows) {
      const cx = plot.x + ((hover.col + 0.5) / cols) * plot.w;
      const cy = plot.y + plot.h - ((hover.row + 0.5) / rows) * plot.h;
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, plot.y);
      ctx.lineTo(cx, plot.y + plot.h);
      ctx.moveTo(plot.x, cy);
      ctx.lineTo(plot.x + plot.w, cy);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [data, cssW, cssH, hover, plot.x, plot.y, plot.w, plot.h]);

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!data) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const rows = data.data.length;
    const cols = rows ? data.data[0].length : 0;
    if (x < plot.x || x > plot.x + plot.w || y < plot.y || y > plot.y + plot.h || !rows || !cols) {
      setHover(null);
      return;
    }
    const col = Math.min(cols - 1, Math.floor(((x - plot.x) / plot.w) * cols));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((1 - (y - plot.y) / plot.h) * rows)));
    setHover({ col, row, x, y });
  };

  const hoverInfo = useMemo(() => {
    if (!data || !hover) return null;
    const value = data.data[hover.row]?.[hover.col];
    if (value === undefined) return null;
    const t0 = data.times[hover.col];
    const t1 = data.times[hover.col + 1] ?? (data.times.length ? t0 + (data.times[data.times.length - 1] / Math.max(1, data.times.length - 1)) : t0);
    const freq = data.freqs[hover.row];
    const unit = data.unit || (data.representation === "db" ? "dBFS" : data.representation === "power" ? "power" : "magnitude");
    return { time: t0, timeEnd: t1, freq, value, unit };
  }, [data, hover]);

  const scaleLabel = data ? data.scale + " · " + data.representation : "";
  const rowSpacing = data?.scale === "mel" ? "mel-spaced rows (equal vertical distance = equal mel interval)" : data?.scale === "log" ? "log-spaced rows" : "linearly spaced frequency rows";

  return (
    <div className="sgram" ref={wrapRef}>
      <div className="sgram-stage" style={{ height: cssH }}>
        <canvas
          ref={canvasRef}
          className="sgram-canvas"
          style={{ width: "100%", height: cssH }}
          aria-label={"Spectrogram of the recording, " + scaleLabel + " scale. Hover to read time, frequency and value."}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHover(null)}
        />
        {hoverInfo && hover && (
          <div
            className="sgram-tooltip"
            style={{
              left: Math.min(Math.max(8, hover.x + 14), Math.max(8, cssW - 190)) + "px",
              top: Math.max(8, hover.y - 58) + "px",
            }}
          >
            <div><span>time</span><strong>{hoverInfo.time.toFixed(3)} s</strong></div>
            <div><span>freq</span><strong>{formatHz(hoverInfo.freq)}</strong></div>
            <div><span>{hoverInfo.unit}</span><strong>{formatNumber(hoverInfo.value, 1)}</strong></div>
          </div>
        )}
        {loading && <div className="sgram-overlay">{data ? "Updating…" : "Computing spectrogram…"}</div>}
        {error && <div className="sgram-overlay error">{error}</div>}
      </div>
      {data && (
        <>
          <div className="sgram-legend">
            <span className="mono">{formatNumber(data.vmin, 1)}</span>
            <span className="sgram-gradient" style={{ background: "linear-gradient(90deg, " + LEGEND_STOPS + ")" }} aria-hidden />
            <span className="mono">{formatNumber(data.vmax, 1)} {data.unit}</span>
            <span className="dim legend-note">{data.scale === "mel" ? "Mel filterbank energy" : data.scale === "log" ? "Log-frequency axis" : "Linear frequency axis"} · {rowSpacing}</span>
          </div>
          <dl className="sgram-meta">
            <div><dt>Display matrix</dt><dd className="mono">{data.display_shape[0]} × {data.display_shape[1]}</dd></div>
            <div><dt>STFT frames × bins</dt><dd className="mono">{data.frames} × {data.bins}</dd></div>
            <div><dt>n_fft / window</dt><dd className="mono">{data.n_fft} · {data.window}</dd></div>
            <div><dt>Effective hop</dt><dd className="mono">{data.effective_hop_length} samples · {Math.round(data.time_resolution_s * 1000)} ms</dd></div>
            <div><dt>Frequency resolution</dt><dd className="mono">{formatNumber(data.frequency_resolution_hz, 2)} Hz</dd></div>
            <div><dt>Range plotted</dt><dd className="mono">0 – {formatHz(data.fmax ?? data.sample_rate / 2)}</dd></div>
          </dl>
          {data.hop_adjusted && data.hop_note && <p className="inline-note warn">Hop length was adjusted by the backend: {data.hop_note}</p>}
        </>
      )}
    </div>
  );
}
