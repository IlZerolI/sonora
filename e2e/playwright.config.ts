import { defineConfig, devices } from "@playwright/test";
import os from "node:os";
import path from "node:path";

// End-to-end tests run against the real FastAPI backend, which also serves the built frontend
// (frontend/dist), using a throwaway data directory. They never read or write the repository's
// data/ folder: scripts/start-backend.mjs refuses a data directory inside the repository and wipes
// the temp folder before every run.
//
//   npm run build --prefix frontend     (once, or after frontend changes)
//   npm ci --prefix e2e && npx --prefix e2e playwright install chromium
//   npm test --prefix e2e
//
// Environment overrides:
//   SONORA_E2E_PORT     port for the managed backend (default 8137)
//   SONORA_E2E_PYTHON   Python interpreter for the backend (default: .venv in the repo, then python3/python)
//   SONORA_E2E_URL      use an already running server instead of starting one (its data is then used as-is)
//   SONORA_E2E_DATA     data directory for the managed backend (default: <tmp>/sonora-e2e-data)
const port = Number(process.env.SONORA_E2E_PORT || 8137);
const externalUrl = process.env.SONORA_E2E_URL;
const baseURL = externalUrl || "http://127.0.0.1:" + port;
const dataDir = process.env.SONORA_E2E_DATA || path.join(os.tmpdir(), "sonora-e2e-data");

export default defineConfig({
  testDir: "./tests",
  outputDir: "./test-results",
  globalTeardown: externalUrl ? undefined : "./scripts/clean-data.mjs",
  // One shared backend and one data directory: specs run one at a time, in a stable order.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: externalUrl
    ? undefined
    : {
        command: "node scripts/start-backend.mjs",
        url: baseURL + "/api/health",
        reuseExistingServer: false,
        timeout: 90_000,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          SONORA_E2E_PORT: String(port),
          SONORA_E2E_DATA: dataDir,
          ...(process.env.SONORA_E2E_PYTHON ? { SONORA_E2E_PYTHON: process.env.SONORA_E2E_PYTHON } : {}),
        },
      },
});