// Job Center flows against a real pipeline job that fails during validation. The job is queued
// through the public API, inspected in the UI, retried, and both copies are deleted through the UI.
import { expect, test } from "@playwright/test";
import { toast, uploadWav, waitForJob } from "./helpers";

const SOURCE = "e2e_job_source";
const CHAIN = "E2E broken chain";
const TITLE = "Pipeline '" + CHAIN + "' on '" + SOURCE + "'";
// n_fft 999 is not a power of two, so extract_features rejects the chain before any audio is written.
const BAD_NODES = [
  { id: "n1", type: "extract_features", params: { n_fft: 999 } },
  { id: "n2", type: "export", params: {} },
];

test("Job Center: a failed job shows its error, can be retried and both copies can be deleted", async ({ page, request }) => {
  let assetId = "";
  const jobIds: string[] = [];
  try {
    const asset = await uploadWav(request, SOURCE + ".wav", 0.6, 300);
    assetId = asset.id;

    const created = await request.post("/api/jobs", {
      data: { type: "pipeline", params: { asset_id: asset.id, name: CHAIN, definition: { version: 1, nodes: BAD_NODES } }, dedupe: false },
    });
    const createdText = await created.text();
    expect(created.status(), createdText).toBe(201);
    const job = JSON.parse(createdText) as { id: string; title: string; status: string };
    expect(job.title).toBe(TITLE);
    jobIds.push(job.id);
    const failed = await waitForJob(request, job.id, ["failed"]);
    expect(String(failed.error)).toContain("n_fft");

    // The list shows the job; opening it shows the failure notice, the error and the retry action.
    await page.goto("/#/jobs");
    await expect(page).toHaveTitle("Job Center \u00b7 SONORA");
    const row = page.locator(".job-list .job-row").filter({ hasText: TITLE });
    await expect(row).toHaveCount(1);
    await row.click();

    const detail = page.getByRole("region", { name: "Job " + job.id, exact: true });
    await expect(detail).toBeVisible();
    await expect(detail.locator(".job-detail-title")).toHaveText(TITLE);
    await expect(detail.locator(".job-row-top")).toContainText("Failed");
    await expect(detail).toContainText("The job failed");
    await expect(detail).toContainText("n_fft");

    // Retry queues a fresh copy with the same parameters and title.
    const retryResponse = page.waitForResponse(
      (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/jobs/" + job.id + "/retry",
    );
    await detail.getByRole("button", { name: "Retry", exact: true }).click();
    const retry = await retryResponse;
    expect(retry.status()).toBe(201);
    const retried = (await retry.json()) as { id: string; title: string };
    expect(retried.id).not.toBe(job.id);
    expect(retried.title).toBe(TITLE);
    jobIds.push(retried.id);
    await expect(toast(page, "Queued again: " + TITLE + ".")).toBeVisible();

    // Wait for the copy to fail on the server, then for the detail card to settle on it.
    await waitForJob(request, retried.id, ["failed"]);
    const retriedDetail = page.getByRole("region", { name: "Job " + retried.id, exact: true });
    await expect(retriedDetail).toBeVisible();
    await expect(retriedDetail.locator(".job-row-top")).toContainText("Failed");
    await expect(retriedDetail).toContainText("n_fft");
    await expect(page.locator(".job-list .job-row").filter({ hasText: TITLE })).toHaveCount(2);

    // Delete asks for confirmation first; Keep backs out and leaves the job alone.
    const deleteButton = retriedDetail.getByRole("button", { name: "Delete", exact: true });
    await deleteButton.click();
    await expect(retriedDetail.getByRole("button", { name: "Confirm delete", exact: true })).toBeVisible();
    await retriedDetail.getByRole("button", { name: "Keep", exact: true }).click();
    await expect(deleteButton).toBeVisible();
    expect((await request.get("/api/jobs/" + retried.id)).status()).toBe(200);

    // Confirming deletes the retried job and its logs, and the detail moves to the remaining copy.
    const deleteRetried = page.waitForResponse(
      (response) => response.request().method() === "DELETE" && new URL(response.url()).pathname === "/api/jobs/" + retried.id,
    );
    await deleteButton.click();
    await retriedDetail.getByRole("button", { name: "Confirm delete", exact: true }).click();
    expect((await deleteRetried).status()).toBe(200);
    await expect(toast(page, "Deleted job " + retried.id + " and its logs.")).toBeVisible();
    jobIds.splice(jobIds.indexOf(retried.id), 1);
    expect((await request.get("/api/jobs/" + retried.id)).status()).toBe(404);
    await expect(page.locator(".job-list .job-row").filter({ hasText: TITLE })).toHaveCount(1);

    // The original failed job is selected next and can be deleted the same way.
    const originalDetail = page.getByRole("region", { name: "Job " + job.id, exact: true });
    await expect(originalDetail).toBeVisible();
    const deleteOriginal = page.waitForResponse(
      (response) => response.request().method() === "DELETE" && new URL(response.url()).pathname === "/api/jobs/" + job.id,
    );
    await originalDetail.getByRole("button", { name: "Delete", exact: true }).click();
    await originalDetail.getByRole("button", { name: "Confirm delete", exact: true }).click();
    expect((await deleteOriginal).status()).toBe(200);
    await expect(toast(page, "Deleted job " + job.id + " and its logs.")).toBeVisible();
    jobIds.splice(jobIds.indexOf(job.id), 1);
    expect((await request.get("/api/jobs/" + job.id)).status()).toBe(404);
    await expect(page.locator(".job-list .job-row")).toHaveCount(0);
  } finally {
    for (const id of jobIds) await request.delete("/api/jobs/" + id);
    if (assetId) await request.delete("/api/audio/" + assetId);
  }
});