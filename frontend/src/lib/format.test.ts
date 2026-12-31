import { describe, expect, it } from "vitest";
import {
  clamp,
  formatAccuracy,
  formatBytes,
  formatDb,
  formatDuration,
  formatHz,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatSigned,
  safeFilename,
  truncate,
} from "./format";

describe("formatDuration", () => {
  it("formats minutes, seconds and milliseconds", () => {
    expect(formatDuration(0)).toBe("0:00.000");
    expect(formatDuration(1.2345)).toBe("0:01.234");
    expect(formatDuration(61.5)).toBe("1:01.500");
    expect(formatDuration(3661.002)).toBe("1:01:01.002");
  });

  it("handles rounding at the second boundary", () => {
    expect(formatDuration(59.9996)).toBe("1:00.000");
  });

  it("supports whole-second display and non-finite input", () => {
    expect(formatDuration(75.4, false)).toBe("1:15");
    expect(formatDuration(Number.NaN)).toBe("—");
  });
});

describe("formatRelativeTime", () => {
  const now = new Date(2026, 11, 30, 12, 0, 0).getTime();
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  it("uses compact relative units for recent timestamps", () => {
    expect(formatRelativeTime(ago(0), now)).toBe("just now");
    expect(formatRelativeTime(ago(30 * 1000), now)).toBe("just now");
    expect(formatRelativeTime(ago(-20 * 1000), now)).toBe("just now"); // clock skew into the future
    expect(formatRelativeTime(ago(45 * 1000), now)).toBe("1m ago");
    expect(formatRelativeTime(ago(5 * minute), now)).toBe("5m ago");
    expect(formatRelativeTime(ago(59 * minute), now)).toBe("59m ago");
    expect(formatRelativeTime(ago(hour), now)).toBe("1h ago");
    expect(formatRelativeTime(ago(23.5 * hour), now)).toBe("23h ago");
    expect(formatRelativeTime(ago(day), now)).toBe("1d ago");
    expect(formatRelativeTime(ago(6.9 * day), now)).toBe("6d ago");
  });

  it("falls back to a short date after a week, adding the year only when it differs", () => {
    const sameYear = new Date(2026, 11, 20, 12, 0, 0);
    expect(formatRelativeTime(sameYear.toISOString(), now)).toBe(sameYear.toLocaleDateString(undefined, { month: "short", day: "numeric" }));
    const lastYear = new Date(2025, 11, 20, 12, 0, 0);
    expect(formatRelativeTime(lastYear.toISOString(), now)).toBe(lastYear.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }));
  });

  it("handles missing and unreadable values", () => {
    expect(formatRelativeTime(null, now)).toBe("—");
    expect(formatRelativeTime(undefined, now)).toBe("—");
    expect(formatRelativeTime("", now)).toBe("—");
    expect(formatRelativeTime("not a date", now)).toBe("not a date");
  });
});

describe("number formatting", () => {
  it("clamps", () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-2, 0, 1)).toBe(0);
    expect(clamp(0.5, 0, 1)).toBe(0.5);
  });

  it("formats frequencies", () => {
    expect(formatHz(440)).toBe("440 Hz");
    expect(formatHz(5.5)).toBe("5.5 Hz");
    expect(formatHz(1000)).toBe("1.00 kHz");
    expect(formatHz(16000)).toBe("16.0 kHz");
    expect(formatHz(null)).toBe("—");
  });

  it("formats bytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.00 MB");
  });

  it("formats dB, percentages, accuracy and signed values", () => {
    expect(formatDb(-6.0206)).toBe("-6.02 dB");
    expect(formatPercent(12.5)).toBe("12.5%");
    expect(formatAccuracy(0.875)).toBe("87.5%");
    expect(formatAccuracy(null)).toBe("—");
    expect(formatSigned(1.5)).toBe("+1.50");
    expect(formatSigned(-1.5)).toBe("-1.50");
    expect(formatNumber(3.14159, 3)).toBe("3.142");
    expect(formatNumber(0.00001)).toMatch(/e-5/);
  });

  it("sanitises export names and truncates", () => {
    expect(safeFilename("My clip / take 2", ".wav")).toBe("My_clip_take_2.wav");
    expect(safeFilename("already.wav", ".wav")).toBe("already.wav");
    expect(safeFilename("   ", ".json")).toBe("sonora-export.json");
    expect(truncate("abcdefghij", 5)).toBe("abcd…");
    expect(truncate("abc", 5)).toBe("abc");
  });
});
