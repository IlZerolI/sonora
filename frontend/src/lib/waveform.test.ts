import { describe, expect, it } from "vitest";
import {
  bucketsForZoom,
  centerOn,
  formatTickTime,
  mapXToTime,
  niceStep,
  normalizeSelection,
  nudgeStep,
  panBy,
  timeTicks,
  timeToX,
  visibleBuckets,
  visibleRange,
  zoomAt,
  zoomToSelection,
} from "./waveform";

describe("visibleRange", () => {
  it("returns the whole file when not zoomed", () => {
    expect(visibleRange(null, 10)).toEqual({ start: 0, end: 10 });
  });
  it("clamps a zoom range to the file", () => {
    expect(visibleRange({ start: -3, end: 12 }, 10)).toEqual({ start: 0, end: 10 });
    expect(visibleRange({ start: 8, end: 2 }, 10)).toEqual({ start: 8, end: 8 });
  });
});

describe("zoomAt", () => {
  it("keeps the anchor time under the cursor", () => {
    const duration = 10;
    const before = { start: 2, end: 6 };
    const anchor = 0.25;
    const anchorTime = before.start + anchor * (before.end - before.start);
    const next = zoomAt(before, 0.5, anchor, duration);
    expect(next.end - next.start).toBeCloseTo(2, 9);
    const nextAnchorTime = next.start + anchor * (next.end - next.start);
    expect(nextAnchorTime).toBeCloseTo(anchorTime, 9);
  });

  it("clamps to the file edges and to the minimum span", () => {
    expect(zoomAt({ start: 0, end: 10 }, 0.5, 0, 10)).toEqual({ start: 0, end: 5 });
    expect(zoomAt({ start: 0, end: 10 }, 0.5, 1, 10)).toEqual({ start: 5, end: 10 });
    const tiny = zoomAt({ start: 4, end: 4.01 }, 0.0001, 0.5, 10, 0.002);
    expect(tiny.end - tiny.start).toBeCloseTo(0.002, 9);
  });

  it("zooming out stops at the full file", () => {
    expect(zoomAt({ start: 3, end: 5 }, 100, 0.5, 10)).toEqual({ start: 0, end: 10 });
  });
});

describe("panBy and centerOn", () => {
  it("shifts without changing span and clamps to the file", () => {
    expect(panBy({ start: 2, end: 4 }, 1, 10)).toEqual({ start: 3, end: 5 });
    expect(panBy({ start: 2, end: 4 }, -10, 10)).toEqual({ start: 0, end: 2 });
    expect(panBy({ start: 8, end: 10 }, 5, 10)).toEqual({ start: 8, end: 10 });
  });
  it("centres the view on a time", () => {
    const centred = centerOn({ start: 0, end: 2 }, 9.5, 10);
    expect(centred).toEqual({ start: 8, end: 10 });
  });
});

describe("nudgeStep", () => {
  it("uses 1 s and 5 s steps in a normally sized view", () => {
    expect(nudgeStep({ start: 0, end: 10 }, false)).toBe(1);
    expect(nudgeStep({ start: 0, end: 10 }, true)).toBe(5);
    expect(nudgeStep({ start: 0, end: 2 }, false)).toBe(1);
  });
  it("shrinks the step to a quarter of a zoomed view under 2 s", () => {
    expect(nudgeStep({ start: 0, end: 0.5 }, false)).toBeCloseTo(0.125, 12);
    expect(nudgeStep({ start: 0, end: 0.5 }, true)).toBeCloseTo(0.625, 12);
  });
  it("never returns zero for a degenerate range", () => {
    expect(nudgeStep({ start: 1, end: 1 }, false)).toBeGreaterThan(0);
  });
});

describe("coordinate mapping", () => {
  it("round-trips between x and time", () => {
    const zoom = { start: 2, end: 6 };
    expect(mapXToTime(50, 200, zoom, 10)).toBeCloseTo(3, 9);
    expect(timeToX(4, 200, zoom, 10)).toBeCloseTo(100, 9);
    expect(mapXToTime(-10, 200, zoom, 10)).toBe(2);
    expect(mapXToTime(999, 200, zoom, 10)).toBe(6);
  });
});

describe("selections", () => {
  it("normalises reversed or out-of-range drags", () => {
    expect(normalizeSelection(7, 2, 10)).toEqual({ start: 2, end: 7 });
    expect(normalizeSelection(-5, 20, 10)).toEqual({ start: 0, end: 10 });
    expect(normalizeSelection(3, 3, 10)).toBeNull();
    expect(normalizeSelection(3, 3.001, 10, 0.01)).toBeNull();
  });
  it("zooms to a selection with padding", () => {
    const zoom = zoomToSelection({ start: 4, end: 5 }, 10, null, 0.1);
    expect(zoom).toEqual({ start: 3.9, end: 5.1 });
    expect(zoomToSelection(null, 10, null)).toBeNull();
    const atEdge = zoomToSelection({ start: 0, end: 1 }, 10, null, 0.5);
    expect(atEdge).toEqual({ start: 0, end: 1.5 });
  });
});

describe("bucket windowing", () => {
  it("selects the buckets touched by the view", () => {
    expect(visibleBuckets(100, null, 10)).toEqual({ first: 0, last: 100 });
    expect(visibleBuckets(100, { start: 2.25, end: 3.0 }, 10)).toEqual({ first: 22, last: 30 });
    expect(visibleBuckets(100, { start: 9.99, end: 10 }, 10)).toEqual({ first: 99, last: 100 });
  });
  it("requests more buckets when zoomed in, within API limits", () => {
    const full = bucketsForZoom(null, 10, 800);
    expect(full).toBe(1600);
    const zoomed = bucketsForZoom({ start: 0, end: 1 }, 10, 800);
    expect(zoomed).toBe(8000);
    const veryZoomed = bucketsForZoom({ start: 0, end: 0.01 }, 10, 1200);
    expect(veryZoomed).toBe(8000);
    expect(bucketsForZoom(null, 10, 10)).toBe(256);
  });
});

describe("tick generation", () => {
  it("uses 1-2-5 steps", () => {
    expect(niceStep(10, 5)).toBe(2);
    expect(niceStep(1, 4)).toBe(0.2);
    expect(niceStep(0.37, 4)).toBe(0.1);
  });
  it("produces ticks inside the range", () => {
    const ticks = timeTicks({ start: 0, end: 10 }, 5);
    expect(ticks).toEqual([0, 2, 4, 6, 8, 10]);
    const zoomed = timeTicks({ start: 0.25, end: 0.5 }, 5);
    expect(zoomed[0]).toBeCloseTo(0.25, 9);
    expect(zoomed[zoomed.length - 1]).toBeLessThanOrEqual(0.5);
  });
  it("formats ticks adaptively", () => {
    expect(formatTickTime(0.01, 0.012)).toBe("10.0 ms");
    expect(formatTickTime(0.5, 1)).toBe("0.500 s");
    expect(formatTickTime(3.5, 10)).toBe("3.50 s");
    expect(formatTickTime(75, 200)).toBe("01:15.0");
  });
});
