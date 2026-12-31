// Pure state and key helpers behind the Workspace keyboard transport.
import type { TimeSelection } from "./waveform";

export type MarkEdge = "in" | "out";

export interface PendingMark {
  edge: MarkEdge;
  time: number;
}

export interface InOutState {
  selection: TimeSelection | null;
  pending: PendingMark | null;
}

/** In and out points closer than this do not form a region; the second press replaces the first mark. */
export const MIN_IN_OUT_SPAN = 0.01;

export const EMPTY_IN_OUT: InOutState = { selection: null, pending: null };

/** Volume the player returns to when unmuting without a remembered level (full volume). */
export const DEFAULT_VOLUME = 1;

/**
 * Next (volume, restore) pair after pressing the mute toggle (M or the speaker button).
 *
 * - Audible volume: mute (0) and remember the current level as the level to restore.
 * - Already muted (0): unmute to the remembered level, or to DEFAULT_VOLUME when the slider was already
 *   at 0 before the first mute. The remembered level is kept, so muting again at 0 does not lose it.
 */
export function mutedToggle(volume: number, restore: number): { volume: number; restore: number } {
  const current = Number.isFinite(volume) ? Math.min(Math.max(volume, 0), 1) : DEFAULT_VOLUME;
  if (current > 0) return { volume: 0, restore: current };
  const remembered = Number.isFinite(restore) && restore > 0 ? Math.min(restore, 1) : DEFAULT_VOLUME;
  return { volume: remembered, restore: remembered };
}

/**
 * Apply an "in" (I) or "out" (O) press at `time` and return the next selection state.
 *
 * - One mark pending for the opposite edge: the two marks form a selection, ordered by time, so
 *   pressing O before I also works.
 * - A selection exists: the pressed edge moves to `time` and the other edge stays put.
 * - Otherwise the press stores a pending mark (pressing the same edge again just moves it).
 *
 * A result shorter than `minDuration` (coincident, reversed or too-close marks) never becomes an
 * empty or inverted selection: the old region is dropped and the new mark stays pending.
 */
export function applyInOut(state: InOutState, edge: MarkEdge, time: number, minDuration: number = MIN_IN_OUT_SPAN): InOutState {
  if (!Number.isFinite(time)) return state;
  const { selection, pending } = state;

  if (pending && pending.edge !== edge) {
    const start = Math.min(pending.time, time);
    const end = Math.max(pending.time, time);
    if (end - start >= minDuration) return { selection: { start, end }, pending: null };
    return { selection: null, pending: { edge, time } };
  }

  if (selection) {
    const next = edge === "in" ? { start: time, end: selection.end } : { start: selection.start, end: time };
    if (next.end - next.start >= minDuration) return { selection: next, pending: null };
    return { selection: null, pending: { edge, time } };
  }

  return { selection: null, pending: { edge, time } };
}

/**
 * Whether a focused element should receive keys itself: text-like inputs, selects, textareas and
 * contenteditable areas. Range sliders and buttons are included on purpose so that Space and the
 * arrow keys keep their native behaviour while a form control has focus.
 */
export function isTypingTarget(tagName: string | null | undefined, isContentEditable = false): boolean {
  if (isContentEditable) return true;
  const tag = (tagName ?? "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || tag === "option";
}