// Playwright global teardown: stops the managed backend (if it is still running) and removes the
// throwaway data directory created for this run.
//
// Playwright runs globalTeardown BEFORE it stops the webServer process, so the backend has to be
// stopped here first: while it is alive, its shutdown path and watchdog reopen SQLite and would
// recreate an empty data skeleton inside the directory that was just deleted.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const port = Number(process.env.SONORA_E2E_PORT || 8137);
const dataDir = path.resolve(process.env.SONORA_E2E_DATA || path.join(os.tmpdir(), "sonora-e2e-data"));
const pidFile = path.join(os.tmpdir(), "sonora-e2e-" + port + ".pid.json");
const relative = path.relative(root, dataDir);

// Safety: never remove anything inside the repository.
const isSafe = !!relative && (relative.startsWith("..") || path.isAbsolute(relative));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function killTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      try {
        process.kill(pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
  } catch (error) {
    console.warn("[e2e] could not stop process " + pid + ": " + error.message);
  }
}

function stopBackend() {
  if (!existsSync(pidFile)) return;
  let pids = {};
  try {
    pids = JSON.parse(readFileSync(pidFile, "utf8"));
  } catch {
    // A corrupt pid file leaves nothing we can stop safely.
  }
  // The Python server first, then the Node wrapper that spawned it.
  killTree(Number(pids.child));
  killTree(Number(pids.wrapper));
  try {
    unlinkSync(pidFile);
  } catch {
    // Already gone.
  }
}

function portInUse() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(400, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function sweep() {
  try {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    return true;
  } catch (error) {
    console.warn("[e2e] could not remove " + dataDir + " (it is wiped on the next run anyway): " + error.message);
    return false;
  }
}

export default async function globalTeardown() {
  if (!isSafe) return;
  stopBackend();
  // Give the stopped server a moment to release the port and its file handles.
  const deadline = Date.now() + 10_000;
  while ((await portInUse()) && Date.now() < deadline) await sleep(200);
  let removed = false;
  if (existsSync(dataDir)) removed = sweep();
  // Belt and braces: if anything wrote into the folder in the meantime, remove it again.
  for (let round = 0; round < 8 && existsSync(dataDir); round += 1) {
    await sleep(250);
    removed = sweep() || removed;
  }
  if (existsSync(dataDir)) console.warn("[e2e] " + dataDir + " is still present; it is wiped on the next run.");
  else if (removed) console.log("[e2e] removed throwaway data directory " + dataDir);
}