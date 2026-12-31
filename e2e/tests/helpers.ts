// Shared helpers for the Playwright specs. Everything here talks to the app the way a user or the
// public REST API would; nothing reaches into backend internals or the repository's data/ folder.
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

/** A tiny 16-bit PCM mono WAV with a sine tone, built in memory so the suite needs no binary fixtures. */
export function wavBuffer(seconds: number, frequency: number, sampleRate = 16000): Buffer {
  const samples = Math.floor(sampleRate * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 12000), 44 + i * 2);
  }
  return buffer;
}

export interface AssetLite {
  id: string;
  name: string;
  kind: string;
  parent_id: string | null;
}

/** Uploads a generated WAV through POST /api/audio. The stored asset name is the file stem. */
export async function uploadWav(request: APIRequestContext, fileName: string, seconds = 0.6, frequency = 440): Promise<AssetLite> {
  const response = await request.post("/api/audio", {
    multipart: { file: { name: fileName, mimeType: "audio/wav", buffer: wavBuffer(seconds, frequency) } },
  });
  const body = await response.text();
  expect([200, 201], "upload " + fileName + ": " + body).toContain(response.status());
  return JSON.parse(body) as AssetLite;
}

/** Matches a string exactly (used for library rows, where "name" also prefixes "name (processed)"). */
export function exact(text: string): RegExp {
  return new RegExp("^" + text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
}

/** The bold name inside a Workspace library row. */
export function libraryName(page: Page, name: string): Locator {
  return page.locator(".item-row-wrap .item-main strong", { hasText: exact(name) });
}

/** Clicks the Workspace library row whose name matches exactly (rows may be scrolled inside their list). */
export async function clickLibraryRow(page: Page, name: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate((wanted) => {
          const wrap = Array.from(document.querySelectorAll(".item-row-wrap")).find(
            (row) => (row.querySelector(".item-main strong")?.textContent ?? "").trim() === wanted,
          );
          if (!wrap) return false;
          (wrap.querySelector(".item-row") as HTMLElement | null)?.click();
          return true;
        }, name),
      { message: "Workspace library row '" + name + "' not found", timeout: 20_000 },
    )
    .toBe(true);
}

/** The visible toast whose text contains the given string or matches the pattern. */
export function toast(page: Page, text: string | RegExp): Locator {
  return page.locator(".toast").filter({ hasText: text }).first();
}

/** Polls GET /api/jobs/{id} until the job reaches one of the given statuses. */
export async function waitForJob(request: APIRequestContext, jobId: string, statuses: string[], timeoutMs = 60_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> | null = null;
  while (Date.now() < deadline) {
    const response = await request.get("/api/jobs/" + jobId);
    expect(response.ok(), "GET /api/jobs/" + jobId + " returned " + response.status()).toBe(true);
    last = (await response.json()) as Record<string, unknown>;
    if (statuses.includes(String(last.status))) return last;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("job " + jobId + " did not reach " + statuses.join("/") + " in time (last: " + JSON.stringify(last) + ")");
}