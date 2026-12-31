// Desktop shell checks: page titles, the brand, the full navigation, the workspace welcome state
// and the command palette (keyboard shortcut, page jump, Escape to close).
import { expect, test } from "@playwright/test";
import { exact } from "./helpers";

const NAV_LABELS = [
  "Workspace",
  "Signal Analysis",
  "Spectrogram",
  "Filters & Processing",
  "Speech Lab",
  "Sound Classification",
  "ML Experiments",
  "Pipeline Builder",
  "Job Center",
  "Datasets",
  "Settings",
];

test("shell: brand, navigation, page titles and the workspace welcome state", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push("console: " + message.text());
  });

  const library = await request.get("/api/audio");
  expect(library.ok()).toBe(true);
  const count = ((await library.json()) as { count: number }).count;

  await page.goto("/#/workspace");
  await expect(page).toHaveTitle("Workspace \u00b7 SONORA");
  await expect(page.locator(".brand-name")).toHaveText("SONORA");
  await expect(page.locator(".sidebar-version")).toContainText("SONORA");
  await expect(page.locator(".local-pill")).toContainText("Local-first");

  const nav = page.getByRole("navigation", { name: "Pages" });
  await expect(nav.locator("button.nav-item")).toHaveCount(NAV_LABELS.length);
  for (const [index, label] of NAV_LABELS.entries()) {
    await expect(nav.locator("button.nav-item").nth(index).locator("span", { hasText: exact(label) }).first()).toHaveText(label);
  }
  await expect(nav.getByRole("button", { name: "Workspace", exact: true })).toHaveAttribute("aria-current", "page");

  // On a fresh data directory the workspace shows the large dropzone; with recordings it shows the player.
  if (count === 0) {
    await expect(page.locator(".dropzone-large")).toBeVisible();
  } else {
    await expect(page.locator(".player-name")).toBeVisible();
  }

  // Sidebar navigation switches the view, the URL hash and the browser tab title together.
  await nav.getByRole("button", { name: /Job Center/ }).click();
  await expect(page).toHaveURL(/#\/jobs$/);
  await expect(page).toHaveTitle("Job Center \u00b7 SONORA");
  await expect(page.locator(".topbar-title h1")).toHaveText("Job Center");
  await expect(nav.getByRole("button", { name: /Job Center/ })).toHaveAttribute("aria-current", "page");

  // Command palette: Ctrl+K opens it; choosing a page result navigates and closes it.
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  const settingsItem = palette.locator(".palette-item").filter({ has: page.locator(".palette-label", { hasText: exact("Settings") }) });
  await expect(settingsItem).toHaveCount(1);
  await settingsItem.click();
  await expect(palette).toHaveCount(0);
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(page).toHaveTitle("Settings \u00b7 SONORA");
  await expect(page.locator(".topbar-title h1")).toHaveText("Settings");
  await expect(nav.getByRole("button", { name: "Settings", exact: true })).toHaveAttribute("aria-current", "page");

  // Escape closes the palette without changing the page.
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(page).toHaveTitle("Settings \u00b7 SONORA");
  expect(errors).toEqual([]);
});

test("shell: the skip link is the first tab stop and moves focus into the page", async ({ page }) => {
  await page.goto("/#/workspace");
  await expect(page.locator(".topbar-title h1")).toHaveText("Workspace");
  await page.keyboard.press("Tab");
  const skipLink = page.locator(".skip-link");
  await expect(skipLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
  await expect(page).toHaveURL(/#\/workspace$/);
});