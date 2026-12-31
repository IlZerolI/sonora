// Phone-sized viewport checks: the off-canvas navigation drawer, its focus handling, and
// horizontal overflow on the main pages (with a real recording, dataset and experiment present so
// the dense panels are rendered rather than empty states).
import { expect, test, type Page } from "@playwright/test";
import { uploadWav } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push("console: " + message.text());
  });
  return errors;
}

test("mobile drawer: opens from the menu button and closes with Escape, the backdrop and navigation", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("/#/workspace");
  await expect(page).toHaveTitle("Workspace \u00b7 SONORA");

  const sidebar = page.locator("aside.sidebar");
  const backdrop = page.locator(".sidebar-backdrop");
  const menuButton = page.locator(".menu-btn");
  await expect(menuButton).toBeVisible();
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");
  await expect(menuButton).toHaveAttribute("aria-label", "Open navigation");

  // Closed: the off-canvas drawer sits entirely outside the viewport, so it cannot cover the page.
  await expect(sidebar).not.toHaveClass(/is-open/);
  await expect(backdrop).toHaveCount(0);
  await expect
    .poll(async () => {
      const box = await sidebar.boundingBox();
      return box ? Math.round(box.x + box.width) : 1;
    })
    .toBeLessThanOrEqual(1);

  // Open with the menu button: the drawer slides in over a backdrop.
  await menuButton.click();
  await expect(sidebar).toHaveClass(/is-open/);
  await expect(backdrop).toBeVisible();
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  await expect(menuButton).toHaveAttribute("aria-label", "Close navigation");
  await expect
    .poll(async () => {
      const box = await sidebar.boundingBox();
      return box ? Math.round(box.x) : -99;
    })
    .toBeGreaterThanOrEqual(-1);

  // Escape closes the drawer and gives focus back to the menu button.
  await page.keyboard.press("Escape");
  await expect(sidebar).not.toHaveClass(/is-open/);
  await expect(backdrop).toHaveCount(0);
  await expect(menuButton).toBeFocused();

  // A click on the backdrop outside the 300px drawer also closes it.
  await menuButton.click();
  await expect(sidebar).toHaveClass(/is-open/);
  await page.mouse.click(380, 300);
  await expect(sidebar).not.toHaveClass(/is-open/);
  await expect(backdrop).toHaveCount(0);
  await expect(menuButton).toBeFocused();

  // Choosing a page in the drawer closes it and switches the view.
  await menuButton.click();
  await expect(sidebar).toHaveClass(/is-open/);
  await sidebar.getByRole("button", { name: /Job Center/ }).click();
  await expect(sidebar).not.toHaveClass(/is-open/);
  await expect(page).toHaveURL(/#\/jobs$/);
  await expect(page).toHaveTitle("Job Center \u00b7 SONORA");
  await expect(page.locator(".topbar-title h1")).toHaveText("Job Center");
  expect(errors).toEqual([]);
});

test("mobile pages do not overflow horizontally", async ({ page, request }) => {
  const errors = trackErrors(page);
  const cleanup: (() => Promise<unknown>)[] = [];
  try {
    // Seed one of each data-backed panel so tables, cards and the player are rendered.
    const asset = await uploadWav(request, "e2e_mobile_tone.wav", 0.6, 520);
    cleanup.push(() => request.delete("/api/audio/" + asset.id));
    const datasetResponse = await request.post("/api/ml/datasets/synthetic", {
      data: { name: "E2E mobile dataset", description: "layout check", samples_per_class: 8, seed: 5 },
    });
    expect(datasetResponse.status()).toBe(201);
    const dataset = (await datasetResponse.json()) as { id: string };
    cleanup.unshift(() => request.delete("/api/ml/datasets/" + dataset.id));
    const experimentResponse = await request.post("/api/ml/experiments", {
      data: { name: "E2E mobile model", dataset_id: dataset.id, model_type: "logistic_regression", test_size: 0.25, validation_size: 0.25, random_state: 5 },
    });
    const experimentText = await experimentResponse.text();
    expect(experimentResponse.status(), experimentText).toBe(201);
    const experiment = JSON.parse(experimentText) as { id: string; status: string };
    expect(experiment.status).toBe("completed");
    cleanup.unshift(() => request.delete("/api/ml/experiments/" + experiment.id));

    const routes = [
      { hash: "#/workspace", label: "Workspace", ready: ".player-name" },
      { hash: "#/jobs", label: "Job Center", ready: ".jobs-empty-detail, .job-detail-head" },
      { hash: "#/settings", label: "Settings", ready: ".model-card" },
      { hash: "#/datasets", label: "Datasets", ready: ".item-list .item-row" },
      { hash: "#/ml", label: "ML Experiments", ready: ".table-selectable tbody tr" },
    ];
    for (const route of routes) {
      await page.goto("/" + route.hash);
      await expect(page.locator(".topbar-title h1")).toHaveText(route.label);
      await expect(page).toHaveTitle(route.label + " \u00b7 SONORA");
      await expect(page.locator(route.ready).first()).toBeVisible();
      // Give bars and charts a moment to finish their first layout before measuring.
      await page.waitForTimeout(400);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "horizontal overflow in px on " + route.label).toBeLessThanOrEqual(1);
    }
    expect(errors).toEqual([]);
  } finally {
    for (const step of cleanup) await step().catch(() => undefined);
  }
});