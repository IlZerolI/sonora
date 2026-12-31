import { describe, expect, it } from "vitest";
import { foldText, highlightRanges, nextPaletteIndex, paletteShortcutLabel, rankPaletteEntries, scorePaletteEntry, wrapIndex } from "./command";

describe("foldText", () => {
  it("lowercases, strips diacritics and folds đ", () => {
    expect(foldText("Šum Rijeke")).toBe("sum rijeke");
    expect(foldText("Đak Čudnovati")).toBe("dak cudnovati");
    expect(foldText("  Već  ")).toBe("  vec  ");
  });
});

describe("palette scoring", () => {
  const entries = [
    { label: "Pipeline Builder", keywords: ["chain", "nodes"] },
    { label: "Speech Lab", keywords: ["whisper", "transcribe", "bosnian"] },
    { label: "Workspace", keywords: ["player", "audio", "listen"] },
    { label: "Ad-hoc pipeline take", keywords: ["audio"] },
  ];

  it("scores label prefix over word-start over inside matches", () => {
    expect(scorePaletteEntry("pipeline", entries[0])).toBe(110); // 100 + starts-with bonus
    expect(scorePaletteEntry("builder", entries[0])).toBe(80);
    expect(scorePaletteEntry("ilde", entries[0])).toBe(60);
    expect(scorePaletteEntry("pipe", entries[3])).toBe(80);
    expect(scorePaletteEntry("pipeline builder", entries[0])).toBe(200); // prefix 100 + word start 80 + exact bonus 20
  });

  it("matches keywords at a lower weight than the label", () => {
    expect(scorePaletteEntry("whis", entries[1])).toBe(40);
    expect(scorePaletteEntry("scri", entries[1])).toBe(25);
    expect(scorePaletteEntry("whisper lab", entries[1])).toBe(120); // keyword + label word start
    expect(scorePaletteEntry("sum", { label: "Šum rijeke" })).toBe(110);
  });

  it("needs every token and tolerates extra whitespace", () => {
    expect(scorePaletteEntry("  speech   lab ", entries[1])).toBe(200);
    expect(scorePaletteEntry("speech zzz", entries[1])).toBe(0);
    expect(scorePaletteEntry("zzz", entries[1])).toBe(0);
    expect(scorePaletteEntry("", entries[1])).toBe(1);
  });

  it("ranks matches, keeps ties in their original order and respects the limit", () => {
    expect(rankPaletteEntries("pipe", entries).map((entry) => entry.label)).toEqual(["Pipeline Builder", "Ad-hoc pipeline take"]);
    expect(rankPaletteEntries("audio", entries).map((entry) => entry.label)).toEqual(["Workspace", "Ad-hoc pipeline take"]);
    expect(rankPaletteEntries("pipe", entries, 1).map((entry) => entry.label)).toEqual(["Pipeline Builder"]);
    expect(rankPaletteEntries("pipe", entries, 0)).toEqual([]);
    expect(rankPaletteEntries("zzz", entries)).toEqual([]);
  });
});

describe("highlightRanges", () => {
  it("finds tokens regardless of case and diacritics in the original text", () => {
    expect(highlightRanges("Speech Lab", "spe")).toEqual([{ start: 0, end: 3 }]);
    expect(highlightRanges("Šum rijeke", "sum")).toEqual([{ start: 0, end: 3 }]);
    expect(highlightRanges("Đak Čudnovati", "dak cud")).toEqual([{ start: 0, end: 3 }, { start: 4, end: 7 }]);
    expect(highlightRanges("İstanbul", "ist")).toEqual([{ start: 0, end: 3 }]);
  });

  it("keeps separate tokens apart and merges overlapping or touching ones", () => {
    expect(highlightRanges("Ad-hoc pipeline", "pipe hoc")).toEqual([{ start: 3, end: 6 }, { start: 7, end: 11 }]);
    expect(highlightRanges("pipeline", "pipe line")).toEqual([{ start: 0, end: 8 }]);
    expect(highlightRanges("pipeline pipe", "pipe")).toEqual([{ start: 0, end: 4 }, { start: 9, end: 13 }]);
  });

  it("returns nothing for a blank query or no match", () => {
    expect(highlightRanges("Speech Lab", "")).toEqual([]);
    expect(highlightRanges("Speech Lab", "   ")).toEqual([]);
    expect(highlightRanges("Speech Lab", "zzz")).toEqual([]);
    expect(highlightRanges("", "speech")).toEqual([]);
  });
});

describe("wrapIndex", () => {
  it("wraps at both ends and starts from either end when nothing is selected", () => {
    expect(wrapIndex(0, -1, 5)).toBe(4);
    expect(wrapIndex(4, 1, 5)).toBe(0);
    expect(wrapIndex(-1, 1, 5)).toBe(0);
    expect(wrapIndex(-1, -1, 5)).toBe(4);
    expect(wrapIndex(7, 0, 5)).toBe(2);
    expect(wrapIndex(0, 1, 0)).toBe(-1);
  });
});

describe("nextPaletteIndex", () => {
  it("wraps with the arrow keys and ignores an empty list", () => {
    expect(nextPaletteIndex("ArrowDown", 4, 5)).toBe(0);
    expect(nextPaletteIndex("ArrowUp", 0, 5)).toBe(4);
    expect(nextPaletteIndex("ArrowDown", -1, 5)).toBe(0);
    expect(nextPaletteIndex("ArrowUp", -1, 5)).toBe(4);
    expect(nextPaletteIndex("ArrowDown", 0, 1)).toBe(0);
    expect(nextPaletteIndex("ArrowUp", 0, 1)).toBe(0);
    expect(nextPaletteIndex("ArrowDown", 0, 0)).toBeNull();
    expect(nextPaletteIndex("Home", 0, 0)).toBeNull();
  });

  it("jumps to the first and last option with Home and End", () => {
    expect(nextPaletteIndex("Home", 7, 20)).toBe(0);
    expect(nextPaletteIndex("End", 2, 20)).toBe(19);
    expect(nextPaletteIndex("Home", -1, 3)).toBe(0);
    expect(nextPaletteIndex("End", 0, 1)).toBe(0);
  });

  it("clamps a stale cursor and ignores other keys", () => {
    expect(nextPaletteIndex("ArrowUp", 99, 3)).toBe(1);
    expect(nextPaletteIndex("ArrowDown", 99, 3)).toBe(0);
    expect(nextPaletteIndex("Enter", 0, 3)).toBeNull();
    expect(nextPaletteIndex("Escape", 0, 3)).toBeNull();
    expect(nextPaletteIndex("Tab", 0, 3)).toBeNull();
    expect(nextPaletteIndex("a", 0, 3)).toBeNull();
    expect(nextPaletteIndex(" ", 0, 3)).toBeNull();
  });
});

describe("paletteShortcutLabel", () => {
  it("shows ⌘K on Apple devices and Ctrl K elsewhere", () => {
    expect(paletteShortcutLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("⌘K");
    expect(paletteShortcutLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("Ctrl K");
    expect(paletteShortcutLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)")).toBe("⌘K");
  });
});