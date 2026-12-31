// Delete flows against the real backend and the built frontend. Every fixture is created through
// the public API and removed again, so the spec leaves the throwaway data directory as it found it
// and does not depend on the order of the other specs.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { clickLibraryRow, libraryName, toast, uploadWav, type AssetLite } from "./helpers";

// Registers a one-shot handler for the next window.confirm() dialog and returns a promise for its
// message. The dialog is accepted or dismissed as soon as it appears.
function nextDialog(page: Page, action: "accept" | "dismiss" = "accept"): () => Promise<string> {
  let resolve!: (message: string) => void;
  const message = new Promise<string>((done) => {
    resolve = done;
  });
  page.once("dialog", (dialog) => {
    resolve(dialog.message());
    void (action === "accept" ? dialog.accept() : dialog.dismiss()).catch(() => undefined);
  });
  return () => message;
}

// Applies a small gain and returns the derived recording the backend created ("<name> (processed)").
async function processAsset(request: APIRequestContext, assetId: string, gainDb: number): Promise<AssetLite> {
  const response = await request.post("/api/audio/" + assetId + "/process", {
    data: { operations: [{ op: "gain", params: { gain_db: gainDb } }] },
  });
  const body = await response.text();
  expect(response.status(), "process " + assetId + ": " + body).toBe(200);
  return (JSON.parse(body) as { asset: AssetLite }).asset;
}

test("Workspace: Delete recording removes the recording and all derived versions", async ({ page, request }) => {
  let rootId = "";
  try {
    const root = await uploadWav(request, "e2e_delete_root.wav", 0.6, 440);
    rootId = root.id;
    expect(root.name).toBe("e2e_delete_root");
    const child = await processAsset(request, root.id, -3);
    const grandchild = await processAsset(request, child.id, -2);
    expect(child.name).toBe("e2e_delete_root (processed)");
    expect(grandchild.name).toBe("e2e_delete_root (processed) (processed)");

    await page.goto("/#/workspace");
    await expect(page).toHaveTitle("Workspace \u00b7 SONORA");
    await clickLibraryRow(page, "e2e_delete_root");
    await expect(page.locator(".player-name")).toHaveText("e2e_delete_root");

    // One trash button per library row, next to (not inside) the row button.
    const rows = await page.locator(".item-row-wrap").count();
    expect(rows).toBeGreaterThanOrEqual(3);
    await expect(page.locator(".item-row-wrap .item-row-action")).toHaveCount(rows);
    expect(await page.locator("button button").count()).toBe(0);

    // Cancelling the confirmation keeps the recording and its derived versions.
    let dialog = nextDialog(page, "dismiss");
    await page.getByRole("button", { name: "Delete recording", exact: true }).click();
    const dismissed = await dialog();
    expect(dismissed).toContain('Delete recording "e2e_delete_root"?');
    expect(dismissed).toContain("2 derived versions made from it");
    expect(dismissed).toContain("Job and pipeline run history are kept");
    expect(dismissed).toContain("cannot be undone");
    expect((await request.get("/api/audio/" + root.id)).status()).toBe(200);
    await expect(libraryName(page, "e2e_delete_root")).toHaveCount(1);

    // Confirming removes all three recordings and reports the cascade.
    dialog = nextDialog(page, "accept");
    await page.getByRole("button", { name: "Delete recording", exact: true }).click();
    const accepted = await dialog();
    expect(accepted).toContain("2 derived versions made from it");
    const deleted = toast(page, "Deleted 'e2e_delete_root'");
    await expect(deleted).toContainText("3 recordings removed");
    await expect(deleted).toContainText(/freed/);
    for (const name of ["e2e_delete_root", "e2e_delete_root (processed)", "e2e_delete_root (processed) (processed)"]) {
      await expect(libraryName(page, name)).toHaveCount(0);
    }
    for (const id of [root.id, child.id, grandchild.id]) {
      expect((await request.get("/api/audio/" + id)).status(), "recording " + id + " should be gone").toBe(404);
    }
    rootId = "";
  } finally {
    if (rootId) await request.delete("/api/audio/" + rootId);
  }
});

test("Workspace: the trash button on a library row deletes just that recording", async ({ page, request }) => {
  let rowId = "";
  try {
    const row = await uploadWav(request, "e2e_delete_row.wav", 0.5, 660);
    rowId = row.id;
    expect(row.name).toBe("e2e_delete_row");

    await page.goto("/#/workspace");
    const trash = page.getByRole("button", { name: "Delete recording e2e_delete_row", exact: true });
    await expect(trash).toBeVisible();
    await expect(page.locator(".item-row-wrap .item-row-action")).toHaveCount(await page.locator(".item-row-wrap").count());

    const dialog = nextDialog(page, "accept");
    await trash.click();
    const prompt = await dialog();
    expect(prompt).toContain('Delete recording "e2e_delete_row"?');
    expect(prompt).toContain("It has no derived versions.");
    const deleted = toast(page, "Deleted 'e2e_delete_row'");
    await expect(deleted).toContainText("1 recording removed");
    await expect(deleted).not.toContainText("transcript");
    await expect(libraryName(page, "e2e_delete_row")).toHaveCount(0);
    expect((await request.get("/api/audio/" + row.id)).status()).toBe(404);
    rowId = "";
  } finally {
    if (rowId) await request.delete("/api/audio/" + rowId);
  }
});

test("Datasets and ML Experiments: a dataset in use is refused until its experiment is deleted", async ({ page, request }) => {
  let datasetId = "";
  let experimentId = "";
  try {
    const datasetResponse = await request.post("/api/ml/datasets/synthetic", {
      data: { name: "E2E delete dataset", description: "created by the delete spec", samples_per_class: 8, seed: 11 },
    });
    const datasetText = await datasetResponse.text();
    expect(datasetResponse.status(), datasetText).toBe(201);
    const dataset = JSON.parse(datasetText) as { id: string; item_count: number };
    datasetId = dataset.id;
    expect(dataset.item_count).toBeGreaterThanOrEqual(8);

    const experimentResponse = await request.post("/api/ml/experiments", {
      data: { name: "E2E delete model", dataset_id: dataset.id, model_type: "logistic_regression", test_size: 0.25, validation_size: 0.25, random_state: 3 },
    });
    const experimentText = await experimentResponse.text();
    expect(experimentResponse.status(), experimentText).toBe(201);
    const experiment = JSON.parse(experimentText) as { id: string; status: string };
    expect(experiment.status).toBe("completed");
    experimentId = experiment.id;

    // Datasets: the detail card carries the delete button. Cancelling keeps the dataset.
    await page.goto("/#/datasets");
    await expect(page).toHaveTitle("Datasets \u00b7 SONORA");
    const datasetRow = page.locator(".item-list .item-row").filter({ hasText: "E2E delete dataset" });
    await expect(datasetRow).toHaveCount(1);
    await datasetRow.click();
    const deleteDataset = page.getByRole("button", { name: "Delete dataset", exact: true });
    await expect(deleteDataset).toBeVisible();

    let dialog = nextDialog(page, "dismiss");
    await deleteDataset.click();
    let prompt = await dialog();
    expect(prompt).toContain('Delete dataset "E2E delete dataset"?');
    expect(prompt).toContain("(" + dataset.item_count + " audio clips, manifest and cached features)");
    expect(prompt).toContain("delete those experiments first");
    expect(prompt).toContain("cannot be undone");
    expect((await request.get("/api/ml/datasets/" + dataset.id)).status()).toBe(200);

    // Confirming while the experiment still exists is refused with 409; the message names the experiment.
    dialog = nextDialog(page, "accept");
    await deleteDataset.click();
    await dialog();
    const inlineError = page.locator(".inline-error").filter({ hasText: "Delete those experiments in ML Experiments first" });
    await expect(inlineError).toContainText("used by 1 experiment");
    await expect(inlineError).toContainText("E2E delete model");
    await expect(toast(page, "Dataset delete failed")).toContainText("Delete those experiments in ML Experiments first");
    expect((await request.get("/api/ml/datasets/" + dataset.id)).status()).toBe(200);

    // ML Experiments: delete the experiment that uses the dataset (and its model artifact).
    await page.goto("/#/ml");
    await expect(page).toHaveTitle("ML Experiments \u00b7 SONORA");
    // The ML page has two selectable tables: the experiment list, and the compact compare table that
    // repeats every completed experiment side by side. Target the list table only.
    const experimentRow = page.locator("table.table-selectable:not(.table-compact) tbody tr").filter({ hasText: "E2E delete model" });
    await expect(experimentRow).toHaveCount(1);
    await experimentRow.click();
    const deleteExperiment = page.getByRole("button", { name: "Delete experiment", exact: true });
    await expect(deleteExperiment).toBeVisible();
    const experimentCard = page.locator(".card").filter({ has: deleteExperiment });
    await expect(experimentCard).toContainText("E2E delete model");
    await expect(experimentCard).toContainText(/held-out test accuracy/i);

    dialog = nextDialog(page, "accept");
    await deleteExperiment.click();
    prompt = await dialog();
    expect(prompt).toContain('Delete experiment "E2E delete model"?');
    expect(prompt).toContain("model artifact (model.joblib, config.json)");
    expect(prompt).toContain("dataset it was trained on is not changed");
    const experimentToast = toast(page, "Deleted experiment 'E2E delete model'");
    await expect(experimentToast).toContainText(/freed/);
    await expect(experimentRow).toHaveCount(0);
    expect((await request.get("/api/ml/experiments/" + experiment.id)).status()).toBe(404);
    expect((await request.get("/api/ml/experiments/" + experiment.id + "/artifact")).status()).toBe(404);
    experimentId = "";

    // Datasets: with no experiment left, deleting the dataset succeeds and frees its folder.
    await page.goto("/#/datasets");
    await expect(datasetRow).toHaveCount(1);
    await datasetRow.click();
    await expect(deleteDataset).toBeVisible();
    dialog = nextDialog(page, "accept");
    await deleteDataset.click();
    prompt = await dialog();
    expect(prompt).toContain('Delete dataset "E2E delete dataset"?');
    const datasetToast = toast(page, "Deleted dataset 'E2E delete dataset'");
    await expect(datasetToast).toContainText(/files removed/);
    await expect(datasetToast).toContainText(/freed/);
    await expect(datasetRow).toHaveCount(0);
    expect((await request.get("/api/ml/datasets/" + dataset.id)).status()).toBe(404);
    datasetId = "";
  } finally {
    if (experimentId) await request.delete("/api/ml/experiments/" + experimentId);
    if (datasetId) await request.delete("/api/ml/datasets/" + datasetId);
  }
});

test("Settings: model removal is explained and Remove only appears on installed models", async ({ page }) => {
  await page.goto("/#/settings");
  await expect(page).toHaveTitle("Settings \u00b7 SONORA");
  await expect(page.locator(".model-card").first()).toBeVisible();

  const notice = page.locator(".notice").filter({ hasText: "Model downloads are explicit" });
  await expect(notice).toContainText("Remove deletes those files again; saved transcripts and classification runs are kept.");

  const counts = await page.evaluate(() => {
    const text = (button: Element) => (button.textContent ?? "").trim();
    const buttons = (selector: string) => Array.from(document.querySelectorAll(selector + " button")).filter((button) => text(button) === "Remove").length;
    return {
      cards: document.querySelectorAll(".model-card").length,
      installed: document.querySelectorAll(".model-card.is-installed").length,
      removeButtons: buttons(".model-card"),
      removeOnUninstalled: buttons(".model-card:not(.is-installed)"),
    };
  });
  expect(counts.cards).toBeGreaterThan(0);
  expect(counts.removeOnUninstalled).toBe(0);
  expect(counts.removeButtons).toBe(counts.installed);
  // The suite normally runs on a throwaway data directory where nothing has been downloaded yet.
  if (!process.env.SONORA_E2E_URL) expect(counts.installed).toBe(0);
});