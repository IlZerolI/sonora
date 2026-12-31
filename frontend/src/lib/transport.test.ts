import { describe, expect, it } from "vitest";
import { DEFAULT_VOLUME, EMPTY_IN_OUT, MIN_IN_OUT_SPAN, applyInOut, isTypingTarget, mutedToggle } from "./transport";

describe("applyInOut", () => {
  it("stores the first mark and closes the region with the opposite mark", () => {
    const first = applyInOut(EMPTY_IN_OUT, "in", 1.25);
    expect(first).toEqual({ selection: null, pending: { edge: "in", time: 1.25 } });
    const second = applyInOut(first, "out", 3.5);
    expect(second).toEqual({ selection: { start: 1.25, end: 3.5 }, pending: null });
  });

  it("orders the marks by time, so O can be pressed before I", () => {
    const first = applyInOut(EMPTY_IN_OUT, "out", 4);
    expect(applyInOut(first, "in", 1.5)).toEqual({ selection: { start: 1.5, end: 4 }, pending: null });
  });

  it("moves only the pressed edge of an existing selection", () => {
    const base = { selection: { start: 2, end: 5 }, pending: null };
    expect(applyInOut(base, "in", 1)).toEqual({ selection: { start: 1, end: 5 }, pending: null });
    expect(applyInOut(base, "out", 7.5)).toEqual({ selection: { start: 2, end: 7.5 }, pending: null });
  });

  it("drops the region and keeps a pending mark when an edge would cross the other", () => {
    const base = { selection: { start: 2, end: 5 }, pending: null };
    expect(applyInOut(base, "in", 6)).toEqual({ selection: null, pending: { edge: "in", time: 6 } });
    expect(applyInOut(base, "out", 1)).toEqual({ selection: null, pending: { edge: "out", time: 1 } });
  });

  it("moves the same pending mark instead of closing a region", () => {
    const first = applyInOut(EMPTY_IN_OUT, "in", 1);
    expect(applyInOut(first, "in", 2.5)).toEqual({ selection: null, pending: { edge: "in", time: 2.5 } });
  });

  it("does not create a region shorter than the minimum span", () => {
    const first = applyInOut(EMPTY_IN_OUT, "in", 2.5);
    expect(applyInOut(first, "out", 2.505)).toEqual({ selection: null, pending: { edge: "out", time: 2.505 } });
    expect(applyInOut(first, "out", 2.505, 0.001)).toEqual({ selection: { start: 2.5, end: 2.505 }, pending: null });
    expect(applyInOut(first, "out", 2.52)).toEqual({ selection: { start: 2.5, end: 2.52 }, pending: null });
    expect(MIN_IN_OUT_SPAN).toBe(0.01);
  });

  it("ignores a non-finite time", () => {
    expect(applyInOut(EMPTY_IN_OUT, "in", Number.NaN)).toBe(EMPTY_IN_OUT);
  });
});

describe("mutedToggle", () => {
  it("mutes to 0 and remembers the level that was audible", () => {
    expect(mutedToggle(0.6, 1)).toEqual({ volume: 0, restore: 0.6 });
    expect(mutedToggle(1, 0.3)).toEqual({ volume: 0, restore: 1 });
    expect(mutedToggle(0.05, 1)).toEqual({ volume: 0, restore: 0.05 });
  });

  it("unmutes to the remembered level", () => {
    const muted = mutedToggle(0.6, 1);
    expect(mutedToggle(muted.volume, muted.restore)).toEqual({ volume: 0.6, restore: 0.6 });
    let state = { volume: 0.8, restore: 1 };
    for (let i = 0; i < 6; i++) state = mutedToggle(state.volume, state.restore);
    expect(state).toEqual({ volume: 0.8, restore: 0.8 });
  });

  it("falls back to full volume when the slider was already silent", () => {
    expect(DEFAULT_VOLUME).toBe(1);
    expect(mutedToggle(0, 1)).toEqual({ volume: 1, restore: 1 });
    expect(mutedToggle(0, 0)).toEqual({ volume: 1, restore: 1 });
  });

  it("clamps out-of-range values and survives a non-finite volume", () => {
    expect(mutedToggle(0, 2)).toEqual({ volume: 1, restore: 1 });
    expect(mutedToggle(0, -0.5)).toEqual({ volume: 1, restore: 1 });
    expect(mutedToggle(3, 1)).toEqual({ volume: 0, restore: 1 });
    expect(mutedToggle(-1, 0.4)).toEqual({ volume: 0.4, restore: 0.4 });
    expect(mutedToggle(Number.NaN, 0.4)).toEqual({ volume: 0, restore: 1 });
  });
});

describe("isTypingTarget", () => {
  it("treats form fields and editable areas as typing targets", () => {
    for (const tag of ["INPUT", "input", "TextArea", "SELECT", "option"]) expect(isTypingTarget(tag)).toBe(true);
    expect(isTypingTarget("div", true)).toBe(true);
    expect(isTypingTarget("BUTTON")).toBe(false);
    expect(isTypingTarget("canvas")).toBe(false);
    expect(isTypingTarget(undefined)).toBe(false);
  });
});