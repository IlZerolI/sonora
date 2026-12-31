// Pure formatting helpers shared by every page.

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function formatDuration(seconds: number, milliseconds = true): string {
  if (!Number.isFinite(seconds)) return "—";
  const sign = seconds < 0 ? "-" : "";
  const total = Math.abs(seconds);
  if (!milliseconds) {
    // Round to whole seconds first so 59.6 s becomes 1:00 instead of 0:60.
    const totalSec = Math.round(total);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const secPart = String(s).padStart(2, "0");
    if (h > 0) return sign + String(h) + ":" + String(m).padStart(2, "0") + ":" + secPart;
    return sign + String(m) + ":" + secPart;
  }
  // Round the fractional second (not the whole value) so 1.2345 s truncates to .234 the way binary
  // doubles represent it, then propagate any carry (59.9996 s -> 1:00.000) into minutes and hours.
  let h = Math.floor(total / 3600);
  let m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  let whole = Math.floor(s);
  let ms = Math.round((s - whole) * 1000);
  if (ms === 1000) { ms = 0; whole += 1; }
  if (whole === 60) { whole = 0; m += 1; }
  if (m === 60) { m = 0; h += 1; }
  const secPart = String(whole).padStart(2, "0") + "." + String(ms).padStart(3, "0");
  if (h > 0) return sign + String(h) + ":" + String(m).padStart(2, "0") + ":" + secPart;
  return sign + String(m) + ":" + secPart;
}

export function formatSeconds(seconds: number | null | undefined, digits = 2): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  return seconds.toFixed(digits) + " s";
}

export function formatNumber(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs !== 0 && (abs < 0.001 || abs >= 1e6)) return value.toExponential(2);
  return value.toFixed(digits);
}

export function formatDb(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toFixed(digits) + " dB";
}

export function formatDbfs(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toFixed(digits) + " dBFS";
}

export function formatHz(hz: number | null | undefined): string {
  if (hz === null || hz === undefined || !Number.isFinite(hz)) return "—";
  const abs = Math.abs(hz);
  if (abs >= 1000) return (hz / 1000).toFixed(abs >= 10000 ? 1 : 2) + " kHz";
  return (abs < 10 ? hz.toFixed(1) : hz.toFixed(0)) + " Hz";
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + " MB";
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toFixed(digits) + "%";
}

export function formatAccuracy(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return (value * 100).toFixed(1) + "%";
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/**
 * Compact relative time for lists and cards: "just now", "5m ago", "3h ago", "2d ago", then a short
 * date ("Dec 12", or "Dec 12, 2025" for another year). Pass `now` to keep callers and tests deterministic.
 */
export function formatRelativeTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "—";
  const date = new Date(iso);
  const time = date.getTime();
  if (Number.isNaN(time)) return iso;
  const diff = now - time;
  if (diff < 45000) return "just now"; // tiny clock skew into the future counts as "just now"
  const minutes = Math.max(1, Math.floor(diff / 60000));
  if (minutes < 60) return minutes + "m ago";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h ago";
  const days = Math.floor(hours / 24);
  if (days < 7) return days + "d ago";
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

export function formatSigned(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return (value > 0 ? "+" : "") + value.toFixed(digits);
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)) + "…";
}

export function safeFilename(name: string, extension: string): string {
  const clean = name.trim().replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "sonora-export";
  return clean.endsWith(extension) ? clean : clean + extension;
}

export function downloadText(filename: string, text: string, mime = "text/plain"): void {
  const blob = new Blob([text], { type: mime + ";charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
