// Pure helpers behind the global command palette (Ctrl/⌘+K).
export interface PaletteSearchEntry {
  id?: string;
  label: string;
  hint?: string;
  keywords?: string[];
}

// Letters and digits in any script; a token that starts at the beginning of the text or right after
// a non-word character counts as a word-start match ("pipeline" in "ui-pipeline-smoke").
const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * Lowercase, strip diacritics and fold the Bosnian/Croatian/Serbian "đ" so that "sum" finds "Šum"
 * and "d" finds "đ". Only used for matching; display text is never modified.
 */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function tokenize(query: string): string[] {
  return foldText(query).split(/\s+/).filter(Boolean);
}

function scoreIn(haystack: string, token: string, prefix: number, wordStart: number, inside: number): number {
  const index = haystack.indexOf(token);
  if (index < 0) return 0;
  if (index === 0) return prefix;
  return WORD_CHAR.test(haystack.charAt(index - 1)) ? inside : wordStart;
}

/**
 * Relevance of one entry for a query: every whitespace-separated token must match somewhere, either
 * in the label (start 100, word start 80, inside 60) or in a keyword (start/word start 40, inside
 * 25). The token scores are summed, with a small bonus when the whole query is the label's start
 * or the full label. Returns 0 when a token is missing; an empty query scores every entry as 1.
 */
export function scorePaletteEntry(query: string, entry: PaletteSearchEntry): number {
  const tokens = tokenize(query);
  if (tokens.length === 0) return 1;
  const label = foldText(entry.label);
  const keywords = (entry.keywords ?? []).map((keyword) => foldText(keyword)).filter(Boolean);
  let total = 0;
  for (const token of tokens) {
    let best = scoreIn(label, token, 100, 80, 60);
    for (const keyword of keywords) {
      const keywordScore = scoreIn(keyword, token, 40, 40, 25);
      if (keywordScore > best) best = keywordScore;
    }
    if (best === 0) return 0;
    total += best;
  }
  const phrase = tokens.join(" ");
  if (label === phrase) total += 20;
  else if (label.startsWith(phrase)) total += 10;
  return total;
}

/** Entries that match the query, best first; ties keep their original order. */
export function rankPaletteEntries<T extends PaletteSearchEntry>(query: string, entries: readonly T[], limit: number = entries.length): T[] {
  if (limit <= 0) return [];
  return entries
    .map((entry, index) => ({ entry, index, score: scorePaletteEntry(query, entry) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((row) => row.entry);
}

/**
 * Move a list cursor by `delta`, wrapping around at both ends. With no selectable rows the cursor is
 * -1; from -1, moving down selects the first row and moving up selects the last.
 */
export function wrapIndex(current: number, delta: number, total: number): number {
  if (!(total > 0)) return -1;
  if (current < 0) {
    if (delta === 0) return -1;
    return delta > 0 ? 0 : total - 1;
  }
  return (((current + delta) % total) + total) % total;
}

/**
 * Active option after a palette navigation key. ArrowDown/ArrowUp wrap around the list, Home and End
 * jump to the first and last option. Returns null when the key is not a navigation key or the list
 * is empty, so the caller leaves the cursor untouched.
 */
export function nextPaletteIndex(key: string, activeIndex: number, total: number): number | null {
  if (!(total > 0)) return null;
  const current = Math.min(Math.max(activeIndex, -1), total - 1);
  switch (key) {
    case "ArrowDown":
      return wrapIndex(current, 1, total);
    case "ArrowUp":
      return wrapIndex(current, -1, total);
    case "Home":
      return 0;
    case "End":
      return total - 1;
    default:
      return null;
  }
}

/**
 * Ranges of `text` (UTF-16 offsets into the original string) covered by any token of `query`,
 * ignoring case and diacritics. Overlapping or touching ranges are merged. Used to wrap matches in
 * <mark> without changing the displayed text.
 */
export function highlightRanges(text: string, query: string): { start: number; end: number }[] {
  const tokens = tokenize(query);
  if (tokens.length === 0 || text.length === 0) return [];

  // Fold one code point at a time and remember which slice of the original produced each folded
  // character, so offsets stay correct when "Š" folds to "s" or "İ" folds to "i".
  let folded = "";
  const origin: { start: number; end: number }[] = [];
  let offset = 0;
  for (const codePoint of Array.from(text)) {
    const piece = foldText(codePoint);
    const end = offset + codePoint.length;
    for (let i = 0; i < piece.length; i += 1) {
      folded += piece.charAt(i);
      origin.push({ start: offset, end });
    }
    offset = end;
  }
  if (folded.length === 0) return [];

  const found: { start: number; end: number }[] = [];
  for (const token of tokens) {
    let from = 0;
    while (from + token.length <= folded.length) {
      const at = folded.indexOf(token, from);
      if (at < 0) break;
      found.push({ start: origin[at].start, end: origin[at + token.length - 1].end });
      from = at + token.length;
    }
  }
  found.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: { start: number; end: number }[] = [];
  for (const range of found) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

/** Key hint for the palette trigger: "⌘K" on Apple devices, "Ctrl K" elsewhere. */
export function paletteShortcutLabel(userAgent: string = typeof navigator !== "undefined" ? navigator.userAgent : ""): string {
  return /Mac|iPhone|iPad|iPod/i.test(userAgent) ? "⌘K" : "Ctrl K";
}