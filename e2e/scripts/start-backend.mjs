// Launches the SONORA backend for the Playwright suite. It serves the built frontend from
// frontend/dist and uses a throwaway data directory that is wiped before every run.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const backendDir = path.join(root, "backend");
const distIndex = path.join(root, "frontend", "dist", "index.html");

const port = String(process.env.SONORA_E2E_PORT || "8137");
const dataDir = path.resolve(process.env.SONORA_E2E_DATA || path.join(os.tmpdir(), "sonora-e2e-data"));

// Safety: never operate on a directory inside the repository (in particular never the real ./data).
const relative = path.relative(root, dataDir);
if (!relative || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
  console.error("[e2e] refusing to use a data directory inside the repository: " + dataDir);
  process.exit(1);
}
if (!existsSync(distIndex)) {
  console.error("[e2e] frontend/dist/index.html is missing. Run 'npm run build' in frontend/ first: the suite tests the built app.");
  process.exit(1);
}

function findPython() {
  if (process.env.SONORA_E2E_PYTHON) return process.env.SONORA_E2E_PYTHON;
  const venv = process.platform === "win32" ? path.join(root, ".venv", "Scripts", "python.exe") : path.join(root, ".venv", "bin", "python");
  if (existsSync(venv)) return venv;
  return process.platform === "win32" ? "python" : "python3";
}

rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
mkdirSync(dataDir, { recursive: true });

// The teardown script (scripts/clean-data.mjs) stops this process tree through this pid file before
// deleting the data directory, because Playwright runs global teardown before it stops the webServer.
const pidFile = path.join(os.tmpdir(), "sonora-e2e-" + port + ".pid.json");

const python = findPython();
console.log("[e2e] starting the backend on http://127.0.0.1:" + port + " with data dir " + dataDir);
const child = spawn(python, ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", port], {
  cwd: backendDir,
  stdio: "inherit",
  env: { ...process.env, SONORA_DATA_DIR: dataDir, PYTHONUNBUFFERED: "1" },
});

try {
  writeFileSync(pidFile, JSON.stringify({ wrapper: process.pid, child: child.pid ?? null }));
} catch (error) {
  console.warn("[e2e] could not write " + pidFile + ": " + error.message + " (the data directory is still wiped on the next run)");
}

function clearPidFile() {
  try {
    const current = JSON.parse(readFileSync(pidFile, "utf8"));
    if (current.wrapper === process.pid) unlinkSync(pidFile);
  } catch {
    // Missing or already removed by the teardown script.
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}
child.on("error", (error) => {
  clearPidFile();
  console.error("[e2e] could not start '" + python + "': " + error.message + " (set SONORA_E2E_PYTHON to a Python with backend/requirements.txt installed)");
  process.exit(1);
});
child.on("exit", (code, signal) => {
  clearPidFile();
  process.exit(code ?? (signal ? 1 : 0));
});