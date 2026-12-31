import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eraser, Focus, Hand, Minus, MousePointer2, Plus, ScanSearch } from "lucide-react";
import { api, errorMessage } from "../api/client";
import type { Waveform } from "../api/types";
import { channelColor } from "../lib/color";
import { clamp, formatDuration } from "../lib/format";
import { useElementSize } from "../lib/hooks";
import {
  bucketsForZoom,
  centerOn,
  formatTickTime,
  mapXToTime,
  normalizeSelection,
  nudgeStep,
  panBy,
  timeTicks,
  timeToX,
  visibleBuckets,
  visibleRange,
  zoomAt,
  zoomToSelection,
  type TimeRange,
  type TimeSelection,
} from "../lib/waveform";
import { useApp } from "../state/AppContext";
import { Button, cx } from "./ui";

interface WaveformViewProps {
  assetId: string;
  duration: number;
  channelsCount: number;
  selection: TimeSelection | null;
  onSelectionChange: (selection: TimeSelection | null) => void;
  zoom: TimeRange | null;
  onZoomChange: (zoom: TimeRange | null) => void;
  noiseRegion?: TimeSelection | null;
  height?: number;
}

const RULER_H = 22;

export function WaveformView({ assetId, duration, channelsCount, selection, onSelectionChange, zoom, onZoomChange, noiseRegion, height = 180 }: WaveformViewProps) {
  const { currentTime, seek } = useApp();
  const [wrapRef, { width }] = useElementSize<HTMLDivElement>();
  const mainRef = useRef<HTMLCanvasElement>(null);
  const overviewRef = useRef<HTMLCanvasElement>(null);
  const [waveform, setWaveform] = useState<Waveform | null>(null);
  const [waveformError, setWaveformError] = useState<string | null>(null);
  const [overview, setOverview] = useState<Waveform | null>(null);
  const [tool, setTool] = useState<"select" | "pan">("select");
  const [hoverX, setHoverX] = useState<number | null>(null);
  const dragRef = useRef<
    | { kind: "select"; startX: number; anchorTime: number; moved: boolean; pointerId: number }
    | { kind: "pan"; startX: number; startZoom: TimeRange; pointerId: number }
    | { kind: "overview"; pointerId: number; startZoom: TimeRange; startX: number; moved: boolean }
    | null
  >(null);
  const [dragging, setDragging] = useState(false);

  const cssWidth = Math.max(1, Math.round(width));
  const view = useMemo(() => visibleRange(zoom, duration), [zoom, duration]);
  const span = Math.max(view.end - view.start, 1e-9);
  const buckets = bucketsForZoom(zoom, duration, cssWidth);

  // --- data: zoomed envelope (debounced through bucket count) and overview envelope
  useEffect(() => {
    let cancelled = false;
    setWaveformError(null);
    api
      .waveform(assetId, buckets)
      .then((data) => {
        if (!cancelled) setWaveform(data);
      })
      .catch((error) => {
        if (!cancelled) setWaveformError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [assetId, buckets]);

  useEffect(() => {
    let cancelled = false;
    setOverview(null);
    api
      .waveform(assetId, 360)
      .then((data) => {
        if (!cancelled) setOverview(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [assetId]);

  const applyZoom = useCallback(
    (next: TimeRange | null) => {
      if (!next || !(duration > 0)) return onZoomChange(null);
      if (next.end - next.start >= duration * 0.999) onZoomChange(null);
      else onZoomChange(next);
    },
    [duration, onZoomChange],
  );

  // --- canvas drawing ---------------------------------------------------------
  useEffect(() => {
    const canvas = mainRef.current;
    if (!canvas || cssWidth <= 1) return;
    const dpr = window.devicePixelRatio || 1;
    const cssHeight = height;
    if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const colors = {
      bg: "#0b1017",
      lane: "#0d141d",
      laneAlt: "#0c121a",
      border: "rgba(255,255,255,0.07)",
      grid: "rgba(255,255,255,0.05)",
      ruler: "#8b98ab",
      zero: "rgba(255,255,255,0.10)",
      selectionFill: "rgba(94, 200, 255, 0.13)",
      selectionLine: "#66ccff",
      noiseFill: "rgba(186, 130, 255, 0.11)",
      noiseLine: "#b98cff",
      playhead: "#ffffff",
    };
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    const lanesTop = RULER_H;
    const lanesH = cssHeight - RULER_H;
    const chCount = Math.max(1, channelsCount || waveform?.channels_count || 1);
    const laneH = lanesH / chCount;

    // lanes
    for (let c = 0; c < chCount; c++) {
      const top = lanesTop + c * laneH;
      ctx.fillStyle = c % 2 === 0 ? colors.lane : colors.laneAlt;
      ctx.fillRect(0, top, cssWidth, laneH);
      ctx.strokeStyle = colors.zero;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(top + laneH / 2) + 0.5);
      ctx.lineTo(cssWidth, Math.round(top + laneH / 2) + 0.5);
      ctx.stroke();
    }

    // envelope columns
    if (waveform) {
      const range = visibleBuckets(waveform.buckets, zoom, duration);
      const total = waveform.buckets;
      const available = range.last - range.first;
      const pps = cssWidth;
      if (available > 0) {
        for (let c = 0; c < Math.min(chCount, waveform.channels.length); c++) {
          const channel = waveform.channels[c];
          const top = lanesTop + c * laneH;
          const centerY = top + laneH / 2;
          const half = laneH / 2 - 4;
          ctx.fillStyle = channelColor(c);
          ctx.globalAlpha = 0.9;
          for (let x = 0; x < pps; x++) {
            // Which buckets fall under this pixel column within the visible window?
            const f0 = x / pps;
            const f1 = (x + 1) / pps;
            let b0 = Math.floor(f0 * available);
            const b1 = Math.max(b0 + 1, Math.ceil(f1 * available));
            // When zoomed far in, several pixels map to one bucket: blend with sub-bucket interpolation via RMS.
            if (b1 - b0 < 1) b0 = Math.max(0, Math.min(available - 1, b1 - 1));
            let lo = Infinity;
            let hi = -Infinity;
            for (let b = b0; b < b1 && b < available; b++) {
              const idx = range.first + b;
              if (idx < 0 || idx >= total) continue;
              if (channel.min[idx] < lo) lo = channel.min[idx];
              if (channel.max[idx] > hi) hi = channel.max[idx];
            }
            if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue;
            const y1 = centerY - clamp(hi, -1, 1) * half;
            const y2 = centerY - clamp(lo, -1, 1) * half;
            ctx.fillRect(x, y1, 1, Math.max(1, y2 - y1));
          }
          ctx.globalAlpha = 1;
          // channel label
          ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
          ctx.fillStyle = channelColor(c);
          ctx.textAlign = "left";
          ctx.textBaseline = "top";
          ctx.fillText(chCount > 1 ? "CH " + (c + 1) : "MONO", 8, top + 6);
        }
      }
    }

    // noise profile overlay
    if (noiseRegion) {
      const x0 = clamp(timeToX(noiseRegion.start, cssWidth, zoom, duration), 0, cssWidth);
      const x1 = clamp(timeToX(noiseRegion.end, cssWidth, zoom, duration), 0, cssWidth);
      if (x1 > 0 && x0 < cssWidth && x1 > x0) {
        ctx.fillStyle = colors.noiseFill;
        ctx.fillRect(x0, lanesTop, x1 - x0, lanesH);
        ctx.strokeStyle = colors.noiseLine;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x0 + 0.5, lanesTop);
        ctx.lineTo(x0 + 0.5, cssHeight);
        ctx.moveTo(x1 - 0.5, lanesTop);
        ctx.lineTo(x1 - 0.5, cssHeight);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = colors.noiseLine;
        ctx.font = "600 9px ui-monospace, monospace";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        if (x1 - x0 > 64) ctx.fillText("NOISE PROFILE", x0 + 5, cssHeight - 14);
      }
    }

    // selection overlay
    if (selection) {
      const x0 = clamp(timeToX(selection.start, cssWidth, zoom, duration), 0, cssWidth);
      const x1 = clamp(timeToX(selection.end, cssWidth, zoom, duration), 0, cssWidth);
      if (x1 > 0 && x0 < cssWidth && x1 > x0) {
        ctx.fillStyle = colors.selectionFill;
        ctx.fillRect(x0, lanesTop, x1 - x0, lanesH);
        ctx.strokeStyle = colors.selectionLine;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x0 + 0.5, lanesTop);
        ctx.lineTo(x0 + 0.5, cssHeight);
        ctx.moveTo(x1 - 0.5, lanesTop);
        ctx.lineTo(x1 - 0.5, cssHeight);
        ctx.stroke();
        // handles
        ctx.fillStyle = colors.selectionLine;
        ctx.fillRect(x0 - 2, lanesTop, 4, 10);
        ctx.fillRect(x1 - 2, lanesTop, 4, 10);
        // label above selection
        ctx.font = "600 10px ui-monospace, monospace";
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        const label = formatDuration(selection.start) + " – " + formatDuration(selection.end) + "  (" + formatDuration(selection.end - selection.start) + ")";
        const labelW = ctx.measureText(label).width;
        if (x1 - x0 > labelW + 14) {
          ctx.fillStyle = "rgba(9, 14, 22, 0.85)";
          ctx.fillRect(x0 + 1, lanesTop + 5, labelW + 10, 16);
          ctx.fillStyle = "#d9f2ff";
          ctx.fillText(label, x0 + 6, lanesTop + 14);
        }
      }
    }

    // ruler and grid
    ctx.fillStyle = "#0a0f16";
    ctx.fillRect(0, 0, cssWidth, RULER_H);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H + 0.5);
    ctx.lineTo(cssWidth, RULER_H + 0.5);
    ctx.stroke();
    const ticks = timeTicks(view, Math.max(3, Math.floor(cssWidth / 110)));
    ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textBaseline = "middle";
    for (const tick of ticks) {
      const x = timeToX(tick, cssWidth, zoom, duration);
      if (x < -1 || x > cssWidth + 1) continue;
      const tx = Math.round(x) + 0.5;
      ctx.strokeStyle = colors.grid;
      ctx.beginPath();
      ctx.moveTo(tx, RULER_H);
      ctx.lineTo(tx, cssHeight);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.beginPath();
      ctx.moveTo(tx, RULER_H - 5);
      ctx.lineTo(tx, RULER_H);
      ctx.stroke();
      if (tx > 4 && tx < cssWidth - 34) {
        ctx.fillStyle = colors.ruler;
        ctx.textAlign = "left";
        ctx.fillText(formatTickTime(tick, span), tx + 4, RULER_H / 2 + 1);
      }
    }

    // playhead
    const px = timeToX(currentTime, cssWidth, zoom, duration);
    if (px >= 0 && px <= cssWidth) {
      const tx = Math.round(px) + 0.5;
      ctx.strokeStyle = colors.playhead;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(tx, 0);
      ctx.lineTo(tx, cssHeight);
      ctx.stroke();
      ctx.fillStyle = colors.playhead;
      ctx.beginPath();
      ctx.moveTo(tx - 4, 0);
      ctx.lineTo(tx + 4, 0);
      ctx.lineTo(tx, 6);
      ctx.closePath();
      ctx.fill();
    }

    // hover crosshair + time pill
    if (hoverX !== null && hoverX >= 0 && hoverX <= cssWidth) {
      const hx = Math.round(hoverX) + 0.5;
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, RULER_H);
      ctx.lineTo(hx, cssHeight);
      ctx.stroke();
      ctx.setLineDash([]);
      const time = mapXToTime(hoverX, cssWidth, zoom, duration);
      const text = formatDuration(time);
      ctx.font = "600 10px ui-monospace, monospace";
      const w = ctx.measureText(text).width + 12;
      const left = hoverX + 10 + w > cssWidth ? hoverX - w - 8 : hoverX + 8;
      ctx.fillStyle = "rgba(9, 14, 22, 0.92)";
      ctx.strokeStyle = "rgba(255,255,255,0.16)";
      ctx.beginPath();
      ctx.roundRect(Math.max(2, left), RULER_H + 6, w, 18, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e6edf7";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(text, Math.max(2, left) + 6, RULER_H + 15);
    }
  }, [waveform, cssWidth, height, zoom, duration, selection, noiseRegion, currentTime, hoverX, channelsCount, span]);

  // --- overview strip ------------------------------------------------------------
  useEffect(() => {
    const canvas = overviewRef.current;
    if (!canvas || cssWidth <= 1 || !overview) return;
    const dpr = window.devicePixelRatio || 1;
    const cssHeight = 34;
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.fillStyle = "#0a0f16";
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    const chCount = Math.min(overview.channels.length, 2);
    const laneH = cssHeight / Math.max(1, chCount);
    for (let c = 0; c < chCount; c++) {
      const channel = overview.channels[c];
      const centerY = c * laneH + laneH / 2;
      const half = laneH / 2 - 1.5;
      ctx.fillStyle = channelColor(c);
      ctx.globalAlpha = chCount > 1 ? 0.55 : 0.7;
      for (let x = 0; x < cssWidth; x++) {
        const b0 = Math.floor((x / cssWidth) * overview.buckets);
        const b1 = Math.max(b0 + 1, Math.ceil(((x + 1) / cssWidth) * overview.buckets));
        let lo = Infinity;
        let hi = -Infinity;
        for (let b = b0; b < b1 && b < overview.buckets; b++) {
          if (channel.min[b] < lo) lo = channel.min[b];
          if (channel.max[b] > hi) hi = channel.max[b];
        }
        if (!Number.isFinite(lo)) continue;
        ctx.fillRect(x, centerY - clamp(hi, -1, 1) * half, 1, Math.max(1, (clamp(hi, -1, 1) - clamp(lo, -1, 1)) * half));
      }
      ctx.globalAlpha = 1;
    }
    if (selection && duration > 0) {
      ctx.fillStyle = "rgba(94,200,255,0.16)";
      ctx.fillRect((selection.start / duration) * cssWidth, 0, ((selection.end - selection.start) / duration) * cssWidth, cssHeight);
    }
    // whole-file dim outside the viewport + viewport outline
    const vx0 = (view.start / (duration || 1)) * cssWidth;
    const vx1 = (view.end / (duration || 1)) * cssWidth;
    ctx.fillStyle = "rgba(5, 8, 12, 0.55)";
    if (vx0 > 0) ctx.fillRect(0, 0, vx0, cssHeight);
    if (vx1 < cssWidth) ctx.fillRect(vx1, 0, cssWidth - vx1, cssHeight);
    ctx.strokeStyle = "#f5a524";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.max(1, vx0 + 0.75), 1, Math.max(4, vx1 - vx0 - 1.5), cssHeight - 2);
  }, [overview, cssWidth, view.start, view.end, duration, selection]);

  // --- wheel zoom / pan (non-passive so the page does not scroll) ---------------------
  useEffect(() => {
    const canvas = mainRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      if (!(duration > 0)) return;
      event.preventDefault();
      if (event.shiftKey || tool === "pan") {
        const delta = (event.shiftKey ? event.deltaY || event.deltaX : event.deltaY || event.deltaX) || 0;
        applyZoom(panBy(zoom, (delta / cssWidth) * span, duration));
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const anchor = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const factor = Math.exp(clamp(event.deltaY, -240, 240) * 0.0022);
      applyZoom(zoomAt(zoom, factor, anchor, duration));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [zoom, duration, span, cssWidth, tool, applyZoom]);

  // --- pointer interactions ---------------------------------------------------------
  const localX = (event: React.PointerEvent<HTMLCanvasElement>): number => {
    const rect = event.currentTarget.getBoundingClientRect();
    return clamp(event.clientX - rect.left, 0, rect.width);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0 || !(duration > 0)) return;
    const canvas = event.currentTarget;
    const x = localX(event);
    canvas.setPointerCapture(event.pointerId);
    const wantPan = tool === "pan" || event.shiftKey || event.altKey;
    if (wantPan) {
      dragRef.current = { kind: "pan", startX: x, startZoom: view, pointerId: event.pointerId };
      setDragging(true);
      return;
    }
    const anchorTime = mapXToTime(x, cssWidth, zoom, duration);
    dragRef.current = { kind: "select", startX: x, anchorTime, moved: false, pointerId: event.pointerId };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const x = localX(event);
    setHoverX(x);
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === "select") {
      if (!drag.moved && Math.abs(x - drag.startX) < 3) return;
      drag.moved = true;
      const time = mapXToTime(x, cssWidth, zoom, duration);
      onSelectionChange(normalizeSelection(drag.anchorTime, time, duration));
    } else if (drag.kind === "pan") {
      const deltaSeconds = -((x - drag.startX) / cssWidth) * (drag.startZoom.end - drag.startZoom.start);
      applyZoom(panBy(drag.startZoom, deltaSeconds, duration));
    }
  };

  const finishPointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    const x = localX(event);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // capture may already be released
    }
    if (drag?.kind === "select" && !drag.moved) {
      // A plain click seeks the playhead.
      seek(mapXToTime(x, cssWidth, zoom, duration));
    }
    if (drag?.kind === "select" && drag.moved) {
      const time = mapXToTime(x, cssWidth, zoom, duration);
      const sel = normalizeSelection(drag.anchorTime, time, duration);
      // A tiny drag is treated as a click, not a selection.
      if (sel && sel.end - sel.start < Math.max(0.001, span * 0.0015)) {
        onSelectionChange(null);
        seek(sel.start);
      } else {
        onSelectionChange(sel);
      }
    }
    dragRef.current = null;
    setDragging(false);
  };

  const onDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const anchor = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    applyZoom(zoomAt(zoom, 0.5, anchor, duration));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!(duration > 0)) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const step = nudgeStep(view, event.shiftKey);
      seek(currentTime + (event.key === "ArrowRight" ? step : -step));
    } else if (event.key === "+" || event.key === "=") {
      // Mark zoom keys as handled: the Workspace transport listens on window for the same keys
      // and would otherwise zoom a second time while the canvas has focus.
      event.preventDefault();
      applyZoom(zoomAt(zoom, 0.5, 0.5, duration));
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      applyZoom(zoomAt(zoom, 2, 0.5, duration));
    } else if (event.key === "0") {
      event.preventDefault();
      applyZoom(null);
    } else if (event.key === "Escape") {
      onSelectionChange(null);
    }
  };

  // --- overview drag -------------------------------------------------------------------
  const overviewPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!(duration > 0) || event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    event.currentTarget.setPointerCapture(event.pointerId);
    const target = centerOn(view, (x / Math.max(1, rect.width)) * duration, duration);
    dragRef.current = { kind: "overview", pointerId: event.pointerId, startZoom: target, startX: x, moved: false };
    applyZoom(target);
  };
  const overviewPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag?.kind !== "overview") return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    if (Math.abs(x - drag.startX) > 0) drag.moved = true;
    const delta = ((x - drag.startX) / Math.max(1, rect.width)) * duration;
    applyZoom(panBy(drag.startZoom, delta, duration));
  };
  const overviewPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.kind === "overview") {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // ignore
      }
      dragRef.current = null;
    }
  };

  const zoomed = zoom !== null;
  const cursor = tool === "pan" ? (dragging ? "grabbing" : "grab") : "crosshair";

  return (
    <div className="waveform" ref={wrapRef}>
      <div className="waveform-toolbar">
        <div className="waveform-tools" role="group" aria-label="Waveform pointer tool">
          <button type="button" className={cx("icon-toggle", tool === "select" && "is-active")} onClick={() => setTool("select")} title="Select region / click to seek (S)" aria-label="Select region" aria-pressed={tool === "select"}>
            <MousePointer2 size={15} />
          </button>
          <button type="button" className={cx("icon-toggle", tool === "pan" && "is-active")} onClick={() => setTool("pan")} title="Pan view (P) — or hold Shift while dragging" aria-label="Pan view" aria-pressed={tool === "pan"}>
            <Hand size={15} />
          </button>
        </div>
        <div className="waveform-tools" role="group" aria-label="Zoom controls">
          <button type="button" className="icon-toggle" onClick={() => applyZoom(zoomAt(zoom, 0.5, 0.5, duration))} title="Zoom in ( + )" aria-label="Zoom in">
            <Plus size={15} />
          </button>
          <button type="button" className="icon-toggle" onClick={() => applyZoom(zoomAt(zoom, 2, 0.5, duration))} title="Zoom out ( - )" aria-label="Zoom out">
            <Minus size={15} />
          </button>
          <button type="button" className="icon-toggle" onClick={() => applyZoom(null)} disabled={!zoomed} title="Fit whole file (0)" aria-label="Fit whole file">
            <ScanSearch size={15} />
          </button>
          <button type="button" className="icon-toggle" onClick={() => applyZoom(zoomToSelection(selection, duration, zoom))} disabled={!selection} title="Zoom to selection" aria-label="Zoom to selection">
            <Focus size={15} />
          </button>
          <button type="button" className="icon-toggle" onClick={() => onSelectionChange(null)} disabled={!selection} title="Clear selection (Esc)" aria-label="Clear selection">
            <Eraser size={15} />
          </button>
        </div>
        <div className="waveform-readout">
          <span>{formatDuration(view.start)} – {formatDuration(view.end)}</span>
          <span className="dim">view {(span).toFixed(span < 1 ? 3 : 2)} s{zoomed ? " · " + (duration / span).toFixed(1) + "×" : ""}</span>
        </div>
      </div>
      <div className="waveform-canvas-wrap" style={{ height }}>
        <canvas
          ref={mainRef}
          className="waveform-canvas"
          style={{ width: "100%", height, cursor }}
          tabIndex={0}
          role="application"
          aria-label="Audio waveform. Drag to select a time region, click to seek, Ctrl or plain wheel to zoom, Shift-drag to pan, arrow keys to move the playhead."
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
          onPointerLeave={() => {
            if (!dragRef.current) setHoverX(null);
          }}
          onDoubleClick={onDoubleClick}
          onKeyDown={onKeyDown}
        />
        {!waveform && !waveformError && <div className="waveform-loading">Loading waveform…</div>}
        {waveformError && <div className="waveform-loading error">Waveform unavailable: {waveformError}</div>}
      </div>
      <div className="waveform-overview" title="Whole file — drag to move the zoom window">
        <canvas
          ref={overviewRef}
          className="waveform-overview-canvas"
          style={{ width: "100%", height: 34 }}
          aria-label="Overview of the whole recording with the visible window highlighted"
          onPointerDown={overviewPointerDown}
          onPointerMove={overviewPointerMove}
          onPointerUp={overviewPointerUp}
          onPointerCancel={overviewPointerUp}
        />
      </div>
      <div className="waveform-footer">
        {selection ? (
          <>
            <span className="mono">
              Selection <strong>{formatDuration(selection.start)} → {formatDuration(selection.end)}</strong> · length {formatDuration(selection.end - selection.start)}
            </span>
            <span className="waveform-footer-actions">
              <Button size="sm" variant="subtle" onClick={() => applyZoom(zoomToSelection(selection, duration, zoom))}>Zoom to selection</Button>
              <Button size="sm" variant="subtle" onClick={() => onSelectionChange(null)}>Clear</Button>
            </span>
          </>
        ) : (
          <span className="dim">Drag across the waveform to select a time region · click to seek · double-click to zoom in · Shift-drag or the hand tool pans · wheel zooms.</span>
        )}
      </div>
    </div>
  );
}
