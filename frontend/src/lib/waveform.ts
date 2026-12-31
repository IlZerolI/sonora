// Pure view-model math for the zoomable waveform editor. Kept free of DOM code so it can be unit tested.
import { clamp } from "./format";

export interface TimeSelection {
  start: number;
  end: number;
}

export interface TimeRange {
  start: number;
  end: number;
}

export const MIN_VISIBLE_S = 0.002; // 2 ms; also the smallest selection span

/** Visible window for a given zoom level. */
export function visibleRange(zoom: TimeRange | null, duration: number): TimeRange {
  if (!zoom || !(duration > 0)) return { start: 0, end: duration };
  const start = clamp(zoom.start, 0, duration);
  const end = clamp(zoom.end, start, duration);
  return { start, end };
}

/** Zoom around an anchor (fraction 0..1 of the visible width). Lower factor zooms in. */
export function zoomAt(zoom: TimeRange | null, factor: number, anchorFrac: number, duration: number, minSpan = MIN_VISIBLE_S): TimeRange {
  if (!(duration > 0)) return { start: 0, end: 0 };
  const view = visibleRange(zoom, duration);
  const fullSpan = view.end - view.start;
  const span = clamp(fullSpan * factor, Math.min(minSpan, duration), duration);
  const anchorTime = view.start + clamp(anchorFrac, 0, 1) * fullSpan;
  let start = anchorTime - clamp(anchorFrac, 0, 1) * span;
  start = clamp(start, 0, Math.max(0, duration - span));
  return { start, end: start + span };
}

/**
 * Arrow-key step for the playhead: 1 s (5 s with Shift), or a quarter of the visible window when it
 * spans less than 2 s, so a zoomed-in view can still be nudged in fine steps.
 */
export function nudgeStep(view: TimeRange, coarse: boolean): number {
  const span = Math.max(view.end - view.start, 1e-9);
  return (coarse ? 5 : 1) * (span < 2 ? span / 4 : 1);
}

/** Shift the visible window by a time delta, keeping its span and clamping to the file. */
export function panBy(zoom: TimeRange | null, deltaSeconds: number, duration: number): TimeRange {
  if (!(duration > 0)) return { start: 0, end: 0 };
  const view = visibleRange(zoom, duration);
  const span = Math.min(view.end - view.start, duration);
  const start = clamp(view.start + deltaSeconds, 0, Math.max(0, duration - span));
  return { start, end: start + span };
}

/** Move the visible window so its centre sits at the given time. */
export function centerOn(zoom: TimeRange | null, time: number, duration: number): TimeRange {
  const view = visibleRange(zoom, duration);
  const span = view.end - view.start;
  return panBy(view, time - (view.start + span / 2), duration);
}

export function mapXToTime(x: number, width: number, zoom: TimeRange | null, duration: number): number {
  const view = visibleRange(zoom, duration);
  if (!(width > 0)) return view.start;
  return view.start + clamp(x / width, 0, 1) * (view.end - view.start);
}

export function timeToX(time: number, width: number, zoom: TimeRange | null, duration: number): number {
  const view = visibleRange(zoom, duration);
  const span = view.end - view.start;
  if (!(span > 0)) return 0;
  return ((time - view.start) / span) * width;
}

/** Normalise two arbitrary times into an ordered selection clamped to the file. Returns null for an empty span. */
export function normalizeSelection(a: number, b: number, duration: number, minSpan = 0): TimeSelection | null {
  const start = clamp(Math.min(a, b), 0, Math.max(0, duration));
  const end = clamp(Math.max(a, b), 0, Math.max(0, duration));
  if (!(end - start > 0) || end - start < minSpan) return null;
  return { start, end };
}

/** Zoom to a selection, adding a little padding so the edges stay visible. */
export function zoomToSelection(selection: TimeSelection | null, duration: number, allZoom: TimeRange | null, padFrac = 0.04): TimeRange | null {
  if (!selection || !(duration > 0)) return allZoom;
  const span = selection.end - selection.start;
  if (!(span > 0)) return allZoom;
  const pad = span * padFrac;
  return { start: clamp(selection.start - pad, 0, duration), end: clamp(selection.end + pad, 0, duration) };
}

/** Bucket indexes touched by the visible window. */
export function visibleBuckets(buckets: number, zoom: TimeRange | null, duration: number): { first: number; last: number } {
  const view = visibleRange(zoom, duration);
  if (!(buckets > 0) || !(duration > 0)) return { first: 0, last: 0 };
  const first = clamp(Math.floor((view.start / duration) * buckets), 0, buckets - 1);
  const last = clamp(Math.ceil((view.end / duration) * buckets), first + 1, buckets);
  return { first, last };
}

/**
 * How many envelope buckets to request for the current zoom so that a zoomed-in window keeps
 * at least ~2 buckets per pixel (capped by the API maximum of 8000).
 */
export function bucketsForZoom(zoom: TimeRange | null, duration: number, pixelWidth: number): number {
  const view = visibleRange(zoom, duration);
  const fraction = duration > 0 ? Math.max((view.end - view.start) / duration, 1e-6) : 1;
  const needed = Math.ceil((Math.max(pixelWidth, 64) * 2) / fraction);
  return clamp(needed, 256, 8000);
}

/** Nice tick step (1, 2, 5 × 10^n) for a target number of ticks. */
export function niceStep(span: number, targetTicks: number): number {
  if (!(span > 0) || targetTicks <= 0) return 1;
  const raw = span / targetTicks;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / power;
  // Snap to the nearest 1 / 2 / 5 step (so raw 0.25 -> 0.2, not 0.5).
  const mult = norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10;
  return mult * power;
}

/** Time ticks for the waveform ruler. */
export function timeTicks(range: TimeRange, targetTicks = 8): number[] {
  const span = range.end - range.start;
  if (!(span > 0)) return [range.start];
  const step = niceStep(span, targetTicks);
  const first = Math.ceil(range.start / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let t = first; t <= range.end + step * 1e-6 && ticks.length < 64; t += step) {
    const tick = Math.round(t / step) * step;
    ticks.push(tick === 0 ? 0 : tick); // normalise -0 from tiny negative starts
  }
  return ticks;
}

/** Format an axis tick time adaptively: ms when the window is tiny, otherwise seconds. */
export function formatTickTime(t: number, span: number): string {
  if (span < 0.02) return (t * 1000).toFixed(1) + " ms";
  if (span <= 1) return t.toFixed(3) + " s";
  if (span < 20) return t.toFixed(2) + " s";
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  // Under an hour keep one decimal (mm:ss.s); longer windows drop it (hh:mm:ss style would be overkill here).
  const withTenths = span < 3600;
  return String(m).padStart(2, "0") + ":" + s.toFixed(withTenths ? 1 : 0).padStart(withTenths ? 4 : 2, "0");
}
