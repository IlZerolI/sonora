# SONORA Testing and Verification

This page records how the project is tested and the **actual results observed on the development machine** (Windows 11, Python 3.13.14, Node 24 / npm 11, CPU only). Results are copied from terminal and script output, not estimated. Re-running on another machine will give slightly different timings and, for UI checks, different ids.

## 1. Automated tests in the repository

### 1.1 Backend — pytest (78 tests)

```powershell
cd C:\path\to\SONORA\backend
..\.venv\Scripts\python.exe -m pytest -q
```

**Last result:**

```text
78 passed, 2 warnings in 34.43s
```

(Summary line as printed by `pytest -q`; the progress dots and the two warnings printed above it are omitted here.)

(The v0.1.0 baseline of 47 tests ran in 6.7–14.4 s. With the job-engine tests the full suite takes about 23–25 s: `tests/test_jobs.py` alone needs roughly 20–23 s because several tests deliberately wait on worker threads, polling intervals and heartbeats. `tests/test_jobs.py` was also run three more times on its own after the last change: 19 passed each time, 20.2–22.6 s. The UI/speed pass added two tests to `tests/test_api.py` (gzip middleware; gzip and cache headers on the real app), making 68; after that the full suite passed twice in a row (23.10 s and 28.10 s). The job-search pass added one more test to `tests/test_jobs.py` (free-text search), making 69; the full suite passed in 23.92 s. The fourth pass (command palette and Workspace keyboard transport) changed no backend code; the full suite passed again in 19.76 s. The fifth pass added three tests to `tests/test_jobs.py` (retrying a failed job from its stored parameters, rejecting active jobs and a duplicate active retry, and unknown ids or inputs that were deleted), making 72; the full suite passed in 28.59 s, and the three retry tests alone passed in 5.93 s. The deletion pass added `tests/test_delete.py` with 6 tests (see the table), making 78 collected cases.)

The two warnings are benign and expected:

| Warning | Source | Why it appears |
| --- | --- | --- |
| `DeprecationWarning: The anyio.abc.BlockingPortal alias is deprecated` | `starlette/testclient.py` via `tests/test_api.py::test_health_and_system` | Emitted by the installed Starlette/anyio inside FastAPI's `TestClient`, not by SONORA code |
| `UserWarning: y_pred contains classes not in y_true` | `sklearn.metrics` via `tests/test_ml.py::test_metric_calculations` | The test deliberately passes a prediction for a class absent from `y_true` to verify metrics handle that case with notes instead of crashing |

`tests/conftest.py` points `SONORA_DATA_DIR` at a fresh temporary directory and sets `SONORA_MAX_UPLOAD_MB=20`, so the suite never touches your real `data/` folder. Because the temporary data directory has no installed models, the model-dependent API tests assert the honest 409 responses (“not installed … press Install”) rather than pretending to run Whisper or YAMNet.

**What is covered** (70 test functions, 78 collected cases with parametrisation):

| File | Tests | Coverage |
| --- | --- | --- |
| `tests/test_dsp.py` | 18 functions | DFT vs FFT reference, 440 Hz peak bin, amplitude statistics and clipping, silence intervals, SNR with a noise reference, STFT dimensions and windows, Hann leakage reduction, spectral features on a sine, mel filterbank + MFCC shapes, spectrogram display across scale/representation combinations, resampling preserves duration/pitch, channel conversion, gain/normalize/fade/trim, filter response and application, FIR high/low/band/stop/notch designs, spectral-gating noise reduction lowers steady noise, activity segmentation finds two regions, zero-crossing rate and the 49-dim feature vector |
| `tests/test_bosnian.py` | 7 functions | Normalisation rules (diacritics preserved/folded, apostrophes, punctuation), WER substitution, insertion/deletion, perfect and empty hypotheses, CER diacritic sensitivity, corpus WER pooled not averaged, character alignment operations |
| `tests/test_ml.py` | 6 functions | Synthetic dataset metadata and file layout, seeded per-class splits are disjoint and present in every split, metric calculations with absent classes, train → reproduce → predict (identical results, artifact reload), missing/corrupt model is reported, invalid model configurations rejected |
| `tests/test_api.py` | 10 functions | Health and system payloads; full upload → stats/spectrum/spectrogram/features/segments/waveform → process → filter-response → download workflow; invalid requests return clear 4xx errors; pipeline success, failure (no output written, later nodes skipped) and save/reload/delete; optional models report 409 without downloading; ZIP import + training via HTTP; Bosnian and privacy endpoints; retention cleanup never deletes originals; gzip middleware on a tiny app (large JSON compressed with `Vary: Accept-Encoding` and a correct round-trip, identity and small bodies left alone, SSE stream never compressed) and on the real app (`/api/system` gzipped with the job counts intact, audio file not compressed, `/` → `no-cache`, hashed `assets/*.js` → gzip + `public, max-age=31536000, immutable`) |
| `tests/test_delete.py` | 6 functions | Deleting a recording removes every derived descendant and the speech/classification runs attached to them (the original's file and rows are gone, job history rows are kept); deleting a recording is refused with 409 `resource_in_use` while an active job of an asset-using type references it or a descendant; deleting a dataset is refused with 409 while an experiment references it (the error lists `experiment_ids`) and succeeds once the experiment is deleted (folder and row gone, artifact 404); a failed experiment without an artifact can be deleted; dataset delete is refused while a `train_experiment` job is active; uninstalling Whisper and YAMNet removes the model folders and flips the status to not installed while keeping transcripts and classification runs |
| `tests/test_jobs.py` | 23 functions | Job engine over HTTP with the real `JobEngine` threads: full lifecycle and SSE streams (per-job `progress`/`end`, global `update`); a failing handler stores `error`, an error log line and keeps progress; cancelling a pending job (immediate) and a running job (cooperative, progress kept, no result), including the real classify handler cancelled between windows and the real transcribe handler cancelled mid-decode; duplicate active jobs rejected with 409 `job_duplicate` and accepted when dedupe is off; list filters, delete rules (active → 409, terminal → deleted with logs) and clear-finished; restart recovery marks interrupted `running` jobs `failed`/`Interrupted` and runs the queued ones; recovery leaves jobs owned by another live process alone; graceful shutdown requeues the interrupted job and it resumes after restart; worker count controls real parallelism and invalid counts are rejected; exclusive types never run two at a time; a handler exception or a missing handler does not kill the worker; monotonic progress and incremental log polling; request validation (bad type, blank name, bad language, empty analyses, unknown node type, …); the real classify and transcribe handlers against fake model runtimes; a background training job and a batch-analysis job; free-text job search (`q`: Unicode-aware case-insensitive matching in title, id, type, stage and error, plain-language type labels, combination with the status/type filters and paging, literal `%`, blank searches ignored, 422 above 200 characters); retrying a failed job creates a new job (201) with the same type, title and parameters and runs it again (the retry fails the same way and records another failed attempt); retrying a pending or running job is rejected with 409 `job_conflict`, and a second retry while an identical one is still active with 409 `job_duplicate` naming the active retry; retrying an unknown job is 404, and a retry whose recording was deleted is 404 with a message naming the original job |

### 1.2 Frontend — Vitest (112 tests, including jsdom component tests) and type-checked build

```powershell
cd C:\path\to\SONORA\frontend
npm test          # vitest run
npm run build     # tsc -b && vite build
```

**Last result:**

```text
✓ src/lib/color.test.ts            (4 tests)
✓ src/lib/transport.test.ts        (12 tests)
✓ src/lib/command.test.ts          (13 tests)
✓ src/lib/waveform.test.ts         (18 tests)
✓ src/lib/library.test.ts          (12 tests)
✓ src/lib/jobs.test.ts             (24 tests)
✓ src/lib/format.test.ts           (11 tests)
✓ src/lib/nav.test.ts              (5 tests)
✓ src/components/ui.test.tsx       (5 tests)
✓ src/state/AppContext.test.tsx    (4 tests)
✓ src/App.test.tsx                 (4 tests)

Test Files  11 passed (11)
     Tests  112 passed (112)
```

(On the development machine the run takes about 10 s: jsdom setup for the three component files and real timers for the toast/timer tests dominate; the `node` helper tests take milliseconds each. The earlier seventh-file baseline of 87 tests ran in about 1.1 s.)

The Vitest environment is `node`: the tests cover the pure helpers in `src/lib/` — time/level/byte formatting, score-to-colour mapping, waveform pointer/time math (selection clamping, zoom/pan, hit-testing), and the Job Center helpers in `jobs.ts` (tab filters, status labels and badge tones — including "Queued" for pending and "Cancelling…" for a running job with a cancel request — type labels, progress clamping, when a job can be cancelled or deleted, `#/jobs?job=<id>` hash round-trip, appending only newer log lines, log timestamp formatting, the adaptive poll delay for active/idle/connected states, the queue-counts signature that decides when a live update reloads the list, the job-search helpers — whitespace normalisation and length cap, the list summary line with and without a search, and empty-state copy for a search, a filter or a fresh install — `formatRelativeTime` (`just now`, `45m ago`, `3h ago`, `2d ago`, then a short date, with clock skew and missing values handled) and the Job Center deep-link helpers (`jobNewRequested`, `jobCenterHash`: `#/jobs`, `#/jobs?job=<id>`, `#/jobs?new=1`, with a job id winning over the new-job flag). The fourth pass added `command.test.ts` (`foldText`, `scorePaletteEntry`, `rankPaletteEntries` ranking and limits, `wrapIndex` wraparound including the empty list and starting offset −1, `highlightRanges`, `paletteShortcutLabel` for Ctrl and ⌘) and `transport.test.ts` (`applyInOut`: pending opposite mark → sorted selection, moving one edge of an existing selection, same-edge press moving the pending mark, a region shorter than the minimum or reversed being dropped back to a pending mark, non-finite time ignored, and `isTypingTarget` for input/textarea/select/option/contenteditable), and extended `waveform.test.ts` with `nudgeStep` (1 s / 5 s steps, quarter of the visible span below 2 s). The fifth pass added `nav.test.ts` (`routeFromHash` for every route, query strings, an unknown hash and the empty hash; `routeLabel` for every route and an unknown route) and extended `command.test.ts` (`nextPaletteIndex`: ArrowDown/ArrowUp wrapping at both ends, Home, End, an empty list and an out-of-range active index), `jobs.test.ts` (`jobRetryLabel`: Retry for failed and cancelled, Run again for completed, null for pending/running) and `transport.test.ts` (`mutedToggle`: an audible level is muted and remembered, unmuting at 0 restores it, a zero memory falls back to 1, out-of-range and non-finite values are clamped). The deletion pass added `library.test.ts` (12 tests: `descendantIds` lists derived recordings breadth-first and terminates on a corrupt cycle; the delete prompts and messages for recordings, datasets and experiments — counts, singular/plural, the experiment guard wording, artifact wording only for completed experiments, freed bytes — `uninstallModelPrompt` naming the model, the freed size and that saved runs are kept, and `plural`). It also added React component tests that opt into `jsdom` with a `// @vitest-environment jsdom` file header, import `@testing-library/jest-dom/vitest` explicitly and call `cleanup` in `afterEach`; the default environment stays `node`:

- `components/ui.test.tsx` (5 tests): `CopyButton` copies, shows “Copied” and resets after 1.6 s; clicking again restarts the full window; unmounting clears the pending timer; a rejected async clipboard falls back to a temporary textarea + `execCommand('copy')`; and the textarea is removed even when `execCommand` throws.
- `state/AppContext.test.tsx` (4 tests): toasts auto-dismiss after 5.5 s (info/success) or 10 s (error); early dismiss clears the pending timer; unmounting the provider clears every timer; only the four newest toasts survive a burst.
- `App.test.tsx` (4 tests): `ErrorBoundary` shows the crash card with the error message and both recovery buttons; **Try again** recovers once the view stops throwing; **Reload page** calls the injected `onReload` once; and a throwing lazy page shows the crash card inside the app shell while navigation stays available.

Canvas drawing and most React pages (including `JobCenter.tsx`, `CommandPalette.tsx`, `Workspace.tsx`, `Datasets.tsx`, `MLExperiments.tsx` and `Settings.tsx`) are still not unit-tested in the repository; they were exercised through the browser checks below and the committed Playwright suite (section 1.3).

**Production build (deletion pass; 3.62 s on the run right after the change — three later runs took 6.9–9.0 s under background load and produced identical hashes):**

```text
dist/index.html                             0.92 kB │ gzip:   0.56 kB
dist/assets/index-K645J6rV.css             56.43 kB │ gzip:  11.47 kB
dist/assets/index-CY_Wepo0.js             199.75 kB │ gzip:  64.12 kB
dist/assets/JobCenter-DK06foOz.js          43.61 kB │ gzip:  13.29 kB
dist/assets/Workspace-BWl2hONC.js          40.69 kB │ gzip:  12.38 kB
dist/assets/SpeechLab-2tbohmlN.js          34.16 kB │ gzip:  10.00 kB
dist/assets/MLExperiments-DVHvA4tY.js      28.41 kB │ gzip:   8.58 kB
dist/assets/Settings-BloCW41s.js           22.12 kB │ gzip:   6.48 kB
dist/assets/PipelineBuilder-nvSGArnW.js    19.13 kB │ gzip:   6.07 kB
dist/assets/SignalAnalysis-CJzo3n6M.js     16.73 kB │ gzip:   5.44 kB
dist/assets/SoundClassification-DNxExu1t.js 14.79 kB │ gzip:  5.10 kB
dist/assets/Filters-DY2dQX3k.js            14.15 kB │ gzip:   4.77 kB
dist/assets/Spectrogram-CyywGXky.js        13.06 kB │ gzip:   5.21 kB
dist/assets/Datasets-C_1nEJns.js           13.40 kB │ gzip:   4.69 kB
dist/assets/processParams-DPQiyBhP.js      11.58 kB │ gzip:   4.30 kB
dist/assets/charts-WcYvviV6.js              7.57 kB │ gzip:   2.85 kB
dist/assets/library-BmRLh_Xu.js             2.36 kB │ gzip:   0.99 kB
... (small shared/icon chunks: waveform, page, hooks, color, transport, arrow-up, waves, trash-2, play, rotate-ccw, clock-3, download, activity, database, save, …)
✓ built in 3.62s
```

Every page is its own lazily loaded chunk (11 page chunks), so the entry file only carries the shell: 451.51 kB in one bundle before, and now 199.75 kB entry + 43.61 kB Job Center chunk (+ small shared chunks) for `#/jobs`. The third pass's search box and relative timestamps accounted for about 0.6 kB in the Job Center chunk and 0.4 kB in the stylesheet. The fourth pass added the command palette to the shell (mounted in `Layout`), which is why the entry grew from 179.80 to 197.18 kB (+17.38 kB raw, +5.87 kB gzip) and the stylesheet from 48.87 to 55.94 kB (+7.07 kB raw, +1.20 kB gzip) for the palette, trigger, shortcut panel and their responsive rules. Workspace grew from 34.08 to 39.11 kB (+5.03 kB raw, +1.37 kB gzip) for the keyboard transport and shortcut cheat-sheet. The fifth pass (shell accessibility, palette Home/End, job retry, Workspace mute) moved the entry from 197.18 to 199.28 kB (+2.10 kB raw, +0.62 kB gzip) and the stylesheet from 55.94 to 56.27 kB (+0.33 kB raw, +0.07 kB gzip) for the skip link, focus and mute-button rules; Job Center grew from 42.66 to 43.61 kB (+0.95 kB raw, +0.29 kB gzip) for the Retry button and the `/` search shortcut, and Workspace from 39.11 to 39.80 kB (+0.69 kB raw, +0.07 kB gzip) for the Mute button and the tenth shortcut row. The deletion pass added the delete/uninstall buttons, the shared `lib/library.ts` helpers (split out as a 2.36 kB chunk shared by Workspace, Datasets, ML Experiments and Settings) and their styles: Workspace 39.80 → 40.69 kB, ML Experiments 26.78 → 28.41 kB, Settings 20.72 → 22.12 kB, Datasets 12.73 → 13.40 kB, entry 199.28 → 199.75 kB, stylesheet 56.27 → 56.43 kB. The other page chunks are listed in the measurement table in 3.6.

`tsc -b` runs with strict TypeScript (`noUnusedLocals`, `noUnusedParameters`) and passed with no errors.

### 1.3 End-to-end — Playwright (9 tests, committed)

```powershell
cd C:\path\to\SONORA\frontend
npm ci
npm run build
cd ..\e2e
npm ci
npx playwright install chromium      # once per machine; downloads Playwright's Chromium
npm test                             # playwright test
```

`e2e/` is a separate npm package (its own `package.json` and `package-lock.json`, devDependency `@playwright/test ^1.66.1`). The suite drives the **built** app in a real Chromium against the real FastAPI backend; nothing is mocked.

- **Configuration** (`e2e/playwright.config.ts`): one project (Desktop Chrome), `workers: 1`, `fullyParallel: false` (one shared backend and data directory), `retries: 1` on CI and `0` locally, `forbidOnly` on CI, 60 s per-test and 15 s per-expect timeouts, the `list` reporter, trace and screenshot kept on failure only, 90 s web-server timeout. Default port is 8137.
- **Managed backend** (`scripts/start-backend.mjs`, the `webServer.command`): wipes and recreates the throwaway data directory, refuses a directory inside the repository (in particular the real `data/`), refuses to start when `frontend/dist/index.html` is missing (build the frontend first), picks Python from `SONORA_E2E_PYTHON`, then the repository's `.venv`, then `python`/`python3`, and starts `uvicorn app.main:app` on `127.0.0.1:<port>` with `SONORA_DATA_DIR` pointing at the throwaway directory. It records both PIDs in `<tmp>/sonora-e2e-<port>.pid.json`.
- **Teardown** (`scripts/clean-data.mjs`, the `globalTeardown`): Playwright runs global teardown *before* it stops `webServer`, so the script stops the backend process tree itself through the PID file (the Python server, then the Node wrapper), waits until the port is free, deletes the throwaway data directory and confirms it stays gone. The first version let Playwright stop the server and was rewritten after the backend's own shutdown path recreated an empty folder skeleton right after deletion; with the PID-file teardown a run leaves no directory, no listener on 8137 and no shutdown noise in the log.
- **Safety:** the suite never reads or writes the repository's `data/`. With `SONORA_E2E_URL` set, the suite uses an already running server as-is: no managed backend, no wipe and no data-directory teardown, and the Settings test then drops its "zero models installed" assertion because that server's data is not fresh (the other specs create and delete their own recordings, datasets, experiments and jobs through the API).

| Variable | Default | Purpose |
| --- | --- | --- |
| `SONORA_E2E_PORT` | `8137` | Port of the managed backend (and of the default `baseURL`). |
| `SONORA_E2E_PYTHON` | `.venv` in the repo, then `python` / `python3` | Python interpreter that has `backend/requirements.txt` installed. The CI job sets `python`. |
| `SONORA_E2E_URL` | — | Use this running server (for example `http://127.0.0.1:8000`) instead of starting one. |
| `SONORA_E2E_DATA` | `<tmp>/sonora-e2e-data` | Data directory of the managed backend. Must be outside the repository. |

| Spec | Tests | What is verified |
| --- | --- | --- |
| `tests/delete.spec.ts` | 4 | **Workspace header:** a recording with two derived versions is deleted after the confirm dialog (the cancel path is exercised first and deletes nothing), the list shrinks accordingly, the toast reads `3 recordings removed`, and the API returns 404 for the recording and both derived versions. **Row trash button:** deletes just that recording, and the message says it had no derived versions. **Datasets / ML Experiments:** deleting a dataset in use is refused with the inline `role="alert"` error naming the one experiment (`used by 1 experiment`, `Delete those experiments in ML Experiments first`); deleting the experiment removes its artifact (404) and then the dataset delete succeeds. **Settings:** the explanation notice is shown, Remove buttons exist only on `.model-card.is-installed` cards, and on a fresh data directory zero models are installed. |
| `tests/jobs.spec.ts` | 1 | A failed pipeline job created through the API (invalid `n_fft`) is selected in the Job Center detail: status Failed, `The job failed`, and the error text naming `n_fft`. **Retry** posts a new job (201, toast `Queued again: …`), the new job fails the same way, **Delete → Keep** keeps it, **Delete → Confirm delete** removes it (toast `Deleted job <id> and its logs.`, API 404), then the original is selected automatically and deleted, leaving zero rows in `.job-list`. |
| `tests/mobile.spec.ts` | 2 | At 390×844 with touch: the closed drawer sits off-screen; the menu button opens it (`.sidebar.is-open`, `.sidebar-backdrop`, `aria-expanded`); Escape closes it and returns focus to the menu button; clicking the backdrop closes it; the Job Center nav button closes the drawer and opens `#/jobs` with the right title; zero console and page errors. Workspace, Job Center, Settings, Datasets and ML Experiments do not overflow horizontally (≤ 1 px) with a seeded recording, a synthetic dataset and a completed logistic-regression experiment (cleaned up in `finally`). |
| `tests/shell.spec.ts` | 2 | Title, brand, the 11-button `Pages` navigation, Workspace auto-selecting a recording (or the welcome dropzone on an empty library), sidebar navigation to the Job Center, and the command palette (Control+k → search `Settings` → open → `#/settings` → Escape). The skip link is the first Tab stop, gets focus, and Enter moves focus to `#main-content`. |

**Last result:**

```text
9 passed (24.5s)
```

That run left no `sonora-e2e-data` directory behind, nothing listening on port 8137, and no `no such table` / traceback lines from the backend. The run before it passed 9 tests in 20.2 s but leaked an empty data skeleton, which is what prompted the PID-file teardown. The very first run failed one test (8 passed, 1 failed): the selector `.table-selectable tbody tr` on the ML page matched the experiment twice because the compact "compare experiments" table repeats every completed experiment; scoping it to `table.table-selectable:not(.table-compact) tbody tr` fixed it and the delete spec passed 4/4 on its own before the full suite was re-run.

**CI:** the `e2e` job in `.github/workflows/ci.yml` runs on `ubuntu-latest` (Python 3.13, Node 22, `npm ci && npm run build` in `frontend`, `npm ci` and `npx playwright install --with-deps chromium` in `e2e`, `npx playwright test`, and `e2e/test-results` uploaded as an artifact on failure, kept 7 days). **This workflow has never been executed on GitHub** — the repository has no remote yet — so the Linux/CI path is configured and YAML-validated only; the results above are from Windows.

---

## 2. Launcher verification

`start.ps1` was parsed with the PowerShell 5.1 parser (no syntax errors) and checked to contain only ASCII bytes, because Windows PowerShell 5.1 reads BOM-less scripts as ANSI.

| Check | Result |
| --- | --- |
| `start.ps1 -NoBrowser` while SONORA was already on port 8000 | Detected the running instance via `/api/health`, printed “SONORA is already running at http://127.0.0.1:8000”, exit code 0; pip install was a no-op and the existing frontend build was reused |
| Real start on `-Port 8011 -NoBrowser` | Uvicorn started from `backend/` (server process 21304), `GET /api/health` → `{"status":"ok","app":"SONORA","version":"0.1.0","local_first":true}`, `GET /` → 200 with 915 bytes (the built `index.html`); the test instance was then stopped and the port released |
| `backend/requirements-optional.txt` | `pip install --dry-run -r requirements-optional.txt` resolves with all requirements already satisfied (`faster-whisper==1.2.1`, `onnxruntime==1.32.0`) |

## 3. Live UI verification (scripted headless Chromium)

The built app was driven through a real Chromium session against the real backend (no mocked API) using the browser-automation harness. **These QA scripts live outside the repository** (in the agent's temporary folder) and are not part of `npm test`; they are reported here as evidence of what was exercised.

| Flow | What was done | Observed result |
| --- | --- | --- |
| Route sweep (v0.1.0, before the Job Center existed) | Open all 10 routes, collect console errors and failed requests | All render; 0 console errors; 0 failed requests |
| Speech Lab | Install whisper-tiny (74.6 MB), transcribe the bundled 8 s English test recording | Toast “Transcription finished locally in 8.0 s.”; 2 segments; text “Hello. This is a test of the Sonora Audio Workstation. The quick brown fox jumps over the lazy dog.” |
| Sound Classification | Install YAMNet (15.3 MB, 521 classes) and classify the speech recording | Toast “Classified locally. Top label: Speech (94.1%).”; top rows Speech 0.941, Narration 0.017, Speech synthesizer 0.015, Conversation 0.006, Inside small room 0.004 (raw AudioSet sigmoid scores, shown with the not-calibrated note) |
| Filters & Processing | Build a filter chain, apply it, read response plot and step log | New derived asset with peak −5.69 dBFS and RMS −22.39 dBFS in the step comparison; original unchanged |
| Signal Analysis | Open the four analysis tabs on the test asset | Stats, spectrum peaks, spectral features and activity segments all populated from the API |
| Workspace trim | Drag-select on the waveform, trim to selection | Selection `0:02.398 → 0:05.434 (3.037 s)`; created derived asset “Ad-hoc pipeline · Trim” |
| Synthetic dataset | Create “ui-synthetic-tones” in ML Experiments | 48 items, 4 classes × 12 |
| ZIP import | Import a generated 2-class ZIP with manifest | “ui-import-smoke”: 6 items, 2 classes |
| ML train / reproduce / predict | Logistic regression “ui-logreg-4242” with seed 4242; reproduce; predict on the speech asset | 8 test samples, accuracy 100.0%, balanced accuracy 1.000, macro F1 1.000 (synthetic tones — pipeline sanity only); reproduced experiment identical; prediction on speech gave `tone_low` 1.0000, demonstrating out-of-domain overconfidence and why the UI warns about it |
| Pipeline Builder | Run the default 3-node pipeline, inspect logs, save as “ui-pipeline-smoke” | Run completed as “Ad-hoc pipeline”: output 24-bit, 22,050 Hz, 8.008 s, peak −1.00 dBFS, RMS −17.00 dBFS; saved pipeline listed |
| Settings | Model cards, storage usage, FFmpeg/FFprobe status, retention and cleanup dialog | whisper-tiny 74.6 MB; YAMNet 15.3 MB (521 classes); storage 93.22 MB; FFmpeg and FFprobe found on PATH; cleanup dialog cancel and accept paths work (0 removed because nothing was old enough); retention saved as 0 h (keep) |
| Bosnian evaluation | Evaluate reference “Čuo sam šum rijeke i pjesmu ptica.” against hypothesis “Cuo sam sum rijeke i pjesmu ptica.” | Preserved: WER 28.57% (2 edits / 7 words), CER 7.41% (2 / 27), S=2 D=0 I=0. Folded diacritics: WER 0.00%, CER 0.00% |

### 3.1 Mobile layout (390×844)

After responsive CSS fixes (topbar wrapping, asset selector shrinking, pipeline palette wrapping, node-header wrapping), the 390×844 sweep was re-run:

- All 10 routes that existed at the time (the Job Center was checked separately, see 3.5): `overflowPx: 0`, no elements wider than the viewport, menu opens the sidebar drawer (sidebar at x = 0, backdrop present, 10 nav items), 0 console errors, 0 failed requests.
- Screenshots reviewed: mobile Workspace (topbar actions fit on one row below the title), mobile Pipeline Builder (node headers wrap cleanly), desktop Workspace and desktop Pipeline Builder (node headers keep title, label field, type select and tools on one line; 12 palette chips, 107 px wide).

### 3.2 What the browser checks do not establish

- **Audio playback was not judged by ear.** The player, stream URL and playhead logic were exercised for presence and state, but subjective output quality is not verified by an automated script.
- Rendering was verified by screenshots at desktop and 390×844; other viewport sizes and browsers (Firefox, Safari, Edge-specific paths) were not individually swept.
- The original QA scripts are not committed; to reproduce these flows, either repeat them manually in the browser or use the committed Playwright suite (section 1.3), which covers a subset of them.

### 3.3 Background job engine — API checks (live server, temporary data copy)

For all job-engine checks the backend was started with `SONORA_DATA_DIR` pointing at a **temporary copy** of the data folder (`%TEMP%\sonora_qa\data`, made with the installed whisper-tiny and YAMNet models), so the real `data/` was never modified by a job. A Python script using `httpx` (kept outside the repository) drove the live HTTP API of the real server:

| Check | Observed result |
| --- | --- |
| Health and queue | `GET /api/health` ok; `/api/jobs/stats` showed the engine running with its worker slots |
| Request validation | Unknown job type, `beam_size` out of range, empty `analyses`, invalid worker count → 422; unknown asset and unknown job id → 404; unknown `status` filter → 400 |
| Worker pool resize | `PUT /api/jobs/workers {"workers":3}` → `worker_slots [0,1,2]`, then back to 2 |
| `pipeline` job | Completed; 7 log lines; result contained `id`, `status: "completed"`, `logs`, `analysis`, `output_asset`, `definition` |
| Duplicate protection | Identical request while the first job was active → **409** `code: "job_duplicate"`, message “An identical job is already active (job <id>). Wait for it to finish, cancel it, or resubmit with dedupe disabled.”; the same request with `"dedupe": false` → **201** |
| `transcribe` job | Completed with `faster-whisper/tiny`, language `en`, 2 segments, the expected sentence text |
| `classify` job | Completed; top label `Speech`, 16 timeline windows |
| `batch_analysis` job | 3 recordings × 3 analyses → `assets 3, steps_ok 9, steps_failed 0, assets_ok 3, assets_with_errors 0` |
| `train_experiment` job | Logistic regression on a synthetic dataset → experiment `4c98cd59f2fd`, test accuracy 1.0 (synthetic data, pipeline sanity only) |
| Exclusive types | A second transcription submitted while the first was running stayed `pending` (stage `Queued`) even though a worker slot was free; cancelling it as pending finished it immediately as `cancelled`, stage “Cancelled before start” |
| Cancel a running job | `POST /api/jobs/{id}/cancel` → 200, still `running` with `cancel_requested: true`; final state `cancelled`, stage `Cancelled`, progress 8.0 kept, no result; logs: “Worker p…-w… started the job (attempt 1).”, “Transcribing with faster-whisper/tiny (language: auto, beam 5).”, “Job cancelled by request.” |
| Cancel a finished job | 409 `job_conflict` |
| Delete a finished job | `DELETE /api/jobs/{id}` → `{deleted: true, id, removed_log_lines}`; `GET` on the same id then → 404 |
| Per-job SSE | `GET /api/jobs/{id}/events` → `text/event-stream`, events `progress` then `end` |
| Global SSE | `GET /api/jobs/events` → `update` event with keys `active, counts, workers` |
| Listing | Newest first |
| Clear finished | `DELETE /api/jobs/finished` removed 18 jobs and 114 log lines; counts were then all zero |
| Failing handler | `train_experiment` (SVM RBF) with `gamma: "totally-invalid"` → `failed`, progress kept at 62.0, stage `Failed`, `error: "Experiment failed: could not convert string to float: 'totally-invalid'"`, error log line `Job failed: …` |

### 3.4 Crash and restart recovery (live, hard kill)

A batch analysis of 13 recordings × 4 analyses (at 29.8 %, `running`) and a transcription (at 8.0 %, `running`) were in progress, with one more transcription `pending`. The backend process was then **killed hard** (`taskkill /F /T`, no graceful shutdown). SQLite still showed the two jobs as `running` and the third as `pending`. After starting the backend again on the same data directory:

- Both interrupted jobs were `failed`, stage `Interrupted`, with the message “The backend stopped while this job was running (attempt N). It was marked failed and was not run again automatically because it may have been interrupted after a partial side effect. Submit it again if you still need the result.”
- The pending transcription was picked up by a worker and completed (2 segments).
- No job was left `running`.

The graceful path (`engine.stop()` requeues the interrupted job, user cancel wins, it resumes after restart) is covered by the pytest suite (`test_graceful_shutdown_requeues_running_job_and_resumes_after_restart`); it was not delivered live because the QA server was started hidden without a console to send Ctrl+C to.

### 3.5 Job Center browser checks (scripted headless Chromium, built app)

| Flow | What was done | Observed result |
| --- | --- | --- |
| Page load, 1440×1000 | Open `#/jobs` | Stats grid, tabs (Active, Queued, Running, Completed, Failed, Cancelled, All), job rows and the detail card of the selected job all populated from the API |
| New job → cancel | “New job” (form lists the five types) → “Queue transcription” → “Cancel job” | New job opened with the `live` badge; a temporary “Cancellation requested” notice appeared; final badge `Cancelled`, notice “Job cancelled…”, log line “Job cancelled by request.”, Cancel button gone |
| Duplicate submit | Submit the identical transcription while the first was still active | Inline error with the exact `job_duplicate` message; the detail stayed on the first job, which then completed (100 %, Result “Transcript run … Detected language en (probability 0.67) … Segments 2 …”). The 409 network entry was the only console error in the run (deliberate) |
| Pipeline from the form | Pipeline type with a saved pipeline | Completed with the `live` badge seen, result table and logs; list count 7 → 8 |
| Deep link | Open `#/jobs?job=28c88546f18c` and reload | That job is selected (`aria-current` row, matching detail id) |
| Tabs / type filter | Failed tab; type filter `pipeline` | Failed tab listed the 3 failed jobs; the pipeline filter showed 1 row |
| Delete | “Delete” → “Confirm delete” | Selected job removed, list 8 → 7, detail moved to the next job |
| Clear finished | “Clear finished (7)” → “Delete finished jobs” | 0 rows, stats zero, empty state, detail gone |
| Worker stepper | − / + in the worker strip | 2 → 3 → 2; the API reported 3 workers / slots [0,1,2] while at 3 and 2 afterwards |
| Mobile 390×844 | Open `#/jobs` and a job detail | `scrollWidth 390 == innerWidth`, no element wider than the viewport, single-column layout, logs visible |
| Tool pages | Speech Lab, Sound Classification, ML Experiments, Pipeline Builder | Each has one enabled background button. Clicking Pipeline Builder “Run in background” navigated to `#/jobs?job=25969d9dfd93`; detail “Pipeline 'Ad-hoc pipeline' on 'speech_test_en (pipeline) · chain (pipeline)'” completed with result table and 7 log lines; toast “Queued pipeline 'Ad-hoc pipeline' in the Job Center.”; 0 console errors |
| Final build smoke | After the last two frontend edits and a fresh build: `#/jobs` → “New job” → Pipeline → “Queue pipeline” | Job `75a97df1fc0d` “Pipeline 'ui-pipeline-smoke' on 'Ad-hoc pipeline'”; `live` badge seen; completed after 1.28 s; the list went 5 → 6 rows and COMPLETED 3 → 4 at the moment of completion; 7 log lines; 0 console errors/warnings, 0 failed requests |

Screenshots were reviewed for the desktop detail (failed job), the cancel flow with the form open, the clamped row subtitle, the mobile top / list / detail / bottom, the pipeline job started from the builder, and the final smoke run. No visual defects were found. The only aborted request in the logs was the old job's SSE stream being closed on purpose when the selection changed.

### 3.6 UI polish and speed pass (before / after, built app)

Goal: make the Job Center (and the shared shell around it) faster and nicer on desktop and phones without changing any endpoint contract or removing behaviour. All numbers below were measured on the same machine with the backend on `127.0.0.1:8000` (temporary data copy, 6 jobs: 4 completed, 1 failed, 1 cancelled) and, for browser numbers, scripted headless Chromium at 1440×1000 with the cache cleared and disabled.

**What changed**

- Backend: content-type-aware gzip (`app/gzip.py`: JSON, JavaScript, CSS, HTML, text, XML, SVG of at least 700 bytes; never SSE or audio); `Cache-Control: public, max-age=31536000, immutable` for hashed files under `assets/` and `no-cache` for `index.html`; `/api/system` and `/api/overview` run all `COUNT(*)` queries on one SQLite connection; `ensure_dirs()` only calls `mkdir` for folders that are missing.
- Frontend: every page is lazy-loaded (`React.lazy` + `Suspense`); one shared `/api/jobs/events` stream per tab (`state/jobsLive.ts`) drives a sidebar activity badge on the Job Center nav item and the Job Center list refresh; adaptive polling (1.5 s while work is active or the stream is down, an 8 s safety-net poll while idle and connected); per-job log tailing via `after_id` when the live snapshot's `log_count` grows; JSON comparison before `setState` so identical poll results do not re-render; memoized rows, result view and log view; JSON pretty-printing only when a section is opened; a log view that follows the newest line while the reader stays at the bottom; a small icon per job type; an Active tile that is highlighted (tone + live dot) only while work is active; and a compact 2-column stat grid on phones.

**Backend timings and payloads** (node `fetch`, p50 of repeated requests, one run right after the restart)

| Request | Before | After |
| --- | --- | --- |
| `GET /api/system` | 66 ms | 39.7 ms (avg 38.5, max 54.8) |
| `GET /api/overview` | 32 ms | 17.9 ms; 14,125 B → 2,084 B on the wire |
| `GET /api/jobs?limit=50` (20×) | 15.6 ms, 4,407 B | 15.7 ms; 4,407 B → 1,387 B on the wire (`content-encoding: gzip`) |
| `GET /api/jobs/{id}` pipeline detail | 12–17 ms, 4,459 B | 15.9 ms; 1,323 B on the wire |
| `GET /api/jobs/{id}` batch detail (21 KB) | 21,068 B | 15.6 ms; 4,354 B on the wire |
| `GET /api/jobs/{id}/logs?limit=2000` | 10.7 ms | 15.6 ms; 963 B → 427 B on the wire |
| `GET /api/jobs/stats` / `/progress` | 14 ms | 14.8 ms / 15.5 ms (bodies under 700 B, not compressed) |
| `GET /` | 915 B, no cache header | 550 B on the wire (gzip), `Cache-Control: no-cache` |
| `GET /assets/index-*.js` (entry) | one 451.5 kB bundle, no cache header | 179,794 B (gzip), `Cache-Control: public, max-age=31536000, immutable` |
| `GET /assets/index-*.css` | 47.4 kB, no cache header | 48,453 B → 10,083 B on the wire (gzip), immutable |
| `GET /api/jobs/events` with `Accept-Encoding: gzip` | `text/event-stream` | `text/event-stream; charset=utf-8`, no `content-encoding`, `Cache-Control: no-cache`; the first `update` event arrives in the first chunk read |

The per-request job endpoints did not get faster on the server — their work is a single indexed SQLite read — and the differences shown are within run-to-run noise; the gain there is the smaller payload on the wire. `/api/system` and `/api/overview` are genuinely faster because they open one SQLite connection instead of eleven.

**Browser measurements** (same script logic before and after)

| Measure | Before | After |
| --- | --- | --- |
| JavaScript decoded on `#/jobs` | 451,505 B in one file, served uncompressed | 231,438 B in 10 files: entry 179,794 B, Job Center chunk 42,187 B, small shared/icon chunks; about 73 kB over the wire with gzip (≈ 84% less than before) |
| CSS decoded | 47,398 B, served uncompressed | 48,453 B (10,083 B on the wire) |
| Time to job rows / DOMContentLoaded (cold, cache disabled, single run) | 60 ms / 79 ms | 68 ms / 91 ms |
| Idle `/api/jobs*` requests | 8 calls per 6 s (2 on every 1.5 s tick) | 2 calls per 8 s (stats + list safety-net poll). The 6.5 s window opened after the page had settled caught exactly one such tick and nothing else; queue changes arrive through the shared SSE stream instead |
| Lazy loading | one bundle carried every page | `#/jobs` loads only the shell + Job Center chunk; clicking Workspace loaded `Workspace-*.js` and its helpers (color, waveform, icons) on demand |
| Console errors/warnings, failed requests | 0 / 0 | 0 / 0 |

The cold-load wall time on localhost was already around 60–90 ms and stays in that range, so it is not claimed as a win; the measurable gains are bytes (gzip + code splitting), cacheability of the hashed assets and the near-elimination of idle polling.

**Flows re-checked in the same run (desktop 1440×1000, then 390×844)**

| Flow | Observed result |
| --- | --- |
| Idle state | 6 rows; stats `Active 0 · Queued 0 · Running 0 · Completed 4 · Failed 1 · Cancelled 1`; Active tile not highlighted; no sidebar badge |
| Queue changes while the Job Center is idle | 6 pipeline jobs queued from outside the page (`POST /api/jobs`, `dedupe: false`): the sidebar badge appeared on the Job Center item and, after navigating away, on the Workspace page as well (`● 2`, title and aria-label `2 active jobs`); back on the Job Center the list already showed 12 rows without a manual refresh |
| Completion | Rows stayed 12; stats `Active 0 … Completed 10`; badge gone — without pressing Refresh |
| Detail | Type icon present next to `Pipeline`; 7 log lines; both JSON blocks empty while collapsed (0 characters each) and the result block 5,403 characters after opening "Full result (JSON)" |
| Delete | "Delete" → "Confirm delete": rows 12 → 11, toast "Deleted job … and its logs." |
| Mobile 390×844 | Stat tiles in 2 columns × 3 rows (175×76 px, 18 px values, `9px 11px` padding); `overflow: 0`; the sidebar drawer opens with the full nav |
| Lazy chunks | `Workspace-*.js`, `color-*.js`, `waveform-*.js`, `download-*.js`, `waves-*.js` loaded only on the first visit to Workspace |

Screenshots reviewed: desktop Job Center, desktop with the result JSON open, Workspace with the sidebar badge, mobile top (stat grid and controls) and the mobile drawer. No visual defects were found. The jobs queued during the run were deleted afterwards (one through the UI delete flow, the rest with `DELETE /api/jobs/{id}`), so the QA data copy is back to its 6 original jobs. The pipeline jobs had saved small derived output recordings while running; those stay in the disposable copy, as they did from the earlier QA runs.

**Not measured:** other browsers, real phones, slower machines, and behaviour with hundreds of jobs. A multi-minute idle soak was not run; the idle cadence is confirmed by the poll interval in code, the unit test for `jobPollDelayMs`, and the single tick seen in the 6.5 s window.

### 3.7 Route audit, job search and relative timestamps (built app)

**Route audit (before this pass).** All 11 routes were opened at 1440×1000 and 390×844 against the temporary data copy: 0 console errors/warnings, 0 failed requests, 0 page horizontal overflow. Content times were 207–488 ms on desktop and 242–525 ms on mobile; JavaScript decoded was 205–235 kB per route; every page-data endpoint answered in 5–35 ms p50 (`/api/system` 34.2 ms, `/api/jobs?limit=50` 15.3 ms / 4,407 B, `/api/overview` 16.4 ms, `/api/ml/experiments?limit=100` 16.1 ms / 19,717 B). The mobile Signal Analysis table is 540 px wide inside its own horizontal scroll container (`.table-wrap`), by design. No app error and no slow endpoint were found, so this pass became a usability improvement to the job history.

**Automation flake note.** During the audit, 3 of 22 audit page loads and 3 of 24 probe loads waited about 57.5 s before `DOMContentLoaded` (57.4–57.7 s each, on different routes, desktop and mobile). A heartbeat inside the page showed the renderer had not begun executing (`ticks: 0`, `dcl: 0`) while the server log showed every request answered within milliseconds, and the same routes load in 100–450 ms on every other attempt. During the first search run below the Chromium process was closed from outside mid-script (all four browser-automation runs of the audit and this pass were independent one-shot launches on a machine that was also running other agents' processes and OneDrive sync); on the retry all screenshots were captured. These stalls are attributed to the automation/browser layer under machine load, not to SONORA code, and were not reproducible as product behaviour.

**What changed**

- Backend: `GET /api/jobs` accepts `q` (free text, trimmed and whitespace-collapsed, max 200 characters → 422 above that). It matches the title, id, type key, stage and error text, plus the plain-language type names (`transcription`, `classification`, `training`, `batch analysis`) so “training” finds `train_experiment` jobs. Matching is done in Python via `str.casefold()` registered on the SQLite connection as `contains_ci` (SQLite `LIKE` does not fold non-ASCII letters such as “Š”), so wildcards are literal. The condition ANDs with `status`/`type` and composes with `limit`/`offset`; the response shape (`items, count, total, limit, offset`) is unchanged.
- Frontend: a search field in the Job Center list card (same row as the tabs), debounced 250 ms (clearing applies immediately), with an × button and Esc to clear. Status tab, type filter and search are all sent to the server; the card subtitle reports the match count (`2 jobs match “pipeline” · newest first`) and the empty state names the search, mentions an active status filter and offers a “Clear search” button.
- Job rows show a compact relative time (`just now`, `5m ago`, `3h ago`, `2d ago`, then `Dec 12` or `Dec 12, 2025` for another year) refreshed by a 60 s ticker; the full clock moved to the tooltip (`Finished …` / `Created …`).

**Before → after**

| | Before | After |
| --- | --- | --- |
| Narrowing the history | status tabs + type select only; to find a job by asset name or error text you scrolled the list | free-text box searches title, id, type, stage and error on the server, combined with the tabs and type filter |
| Feedback while filtering | — | subtitle shows the number of matches; a miss explains the search and offers “Clear search” |
| Row timestamp | full clock (`09:29 PM`) on every row, same weight as the badges | `55m ago` / `1h ago`; exact time on hover |
| `GET /api/jobs?q=pipeline&limit=50` (12 requests) | endpoint had no search parameter | 200, p50 15.5 ms, 1,695 B (vs 16.8 ms / 4,407 B for the unfiltered list); `q=zzz` 18.4 ms, 54 B |
| Job Center chunk / CSS | 42.19 kB / 48.45 kB | 42.82 kB / 48.87 kB; 50 frontend tests (was 44) |

**Observed in the built app** (scripted headless Chromium, 1440×1000 then 390×844, 6 stored jobs: 2 pipeline, 2 transcribe, 1 train_experiment, 1 batch_analysis)

| Check | Result |
| --- | --- |
| Initial list | 6 rows; subtitle “6 jobs in this view · newest first”; row times `55m ago`, `1h ago` ×5 with tooltip `Finished Dec 30, 2026, 09:29 PM`; search box focused ring, placeholder “Search title, id, type, stage or error”, `maxlength` 120 |
| Debounce | typing `pip` sent **0** `/api/jobs` requests in the first 250 ms, then one `GET /api/jobs?q=pip&limit=50`; typing `eline` sent one more, `q=pipeline` — 8 keystrokes, 2 requests |
| Search `pipeline` | 2 rows (both Pipeline); subtitle “2 jobs match “pipeline” · newest first” |
| Type label `training` | 1 row (Training) |
| Job id fragment `75a97` | 1 row |
| Stage `failed` | 1 row (the failed Training job) |
| Asset name `speech_test_en` | 3 rows (1 Pipeline + 2 Transcription) |
| Search + type filter | `speech_test_en` + type Transcription → 2 rows; request `/api/jobs?type=transcribe&q=speech_test_en&limit=50` |
| Search + status tab | `pipeline` + Failed tab → 0 rows, empty state “No jobs match “pipeline” … with status failed”; clearing the search kept the tab and showed the 1 failed job |
| No match `zzz` | 0 rows; subtitle “0 jobs match “zzz” · newest first”; empty state “No jobs match “zzz”” with a “Clear search” button that restored 6 rows |
| Clearing | × button → 6 rows, button disappears; Esc in the field → 6 rows |
| Mobile 390×844 | search field, rows and empty state fit (`scrollWidth 390 == innerWidth`, no element overflow), same results and copy; timestamps right-aligned on the rows |
| Console errors/warnings, failed requests | 0 / 0 |

Screenshots reviewed: desktop list with `pipeline` and with the `zzz` empty state, mobile list card with `pipeline` and with the empty state. No visual defects were found. This pass created and deleted no jobs; the QA copy still has its 6 jobs and 26 assets.

**Not measured:** search behaviour with hundreds of jobs (the QA copy has 6; the `contains_ci` scan is linear in the job count and the history is capped by normal use), non-Latin case folding beyond the tested “Č/Š” examples, and the 60 s ticker rolling a timestamp over live (the formatting boundaries are unit-tested).

### 3.8 Command palette and Workspace keyboard transport (built app)

**What changed**

- **Command palette (Ctrl/⌘+K).** The topbar now starts with a "Jump to…" trigger (`Ctrl K` hint on wide screens; icon-only 36 px button at 1280 px and below and on phones), and Ctrl/⌘+K anywhere toggles a single jump dialog (`components/CommandPalette.tsx`, mounted once in `Layout.tsx`). With an empty query it lists **Pages** (the 11 sidebar routes in order), **Actions** and the 8 most recent jobs. Typing ranks pages and actions together with `scorePaletteEntry` from `lib/command.ts` (word-prefix and substring scoring over accent-folded text; matched characters are shown with `<mark>`), caps them at 15, lists up to 5 local recordings (folded substring match) and appends jobs from the server (`GET /api/jobs?q=<term>&limit=8`, debounced 180 ms with a stale-response guard). The three actions are **Import audio…** (opens the hidden file input), **New job…** and **Refresh library** (reloads assets and system info, toast "Library refreshed."). Choosing a recording selects it and navigates to Workspace; choosing a job opens `#/jobs?job=<id>`; a footer line says how many jobs match or that there are none. The list is an ARIA combobox/listbox with `aria-activedescendant`; ArrowUp/Down wrap, Enter runs, Escape closes, Tab is prevented, the backdrop closes on mousedown, body scrolling is locked while open and focus returns to the trigger. Query and highlighted row reset every time it closes.
- **`?new=1` Job Center deep link.** `openJobCenter(null, true)` (the "New job…" action) and the hash `#/jobs?new=1` (bookmark, link, `hashchange`) open the New job form. `jobNewRequested` and `jobCenterHash` in `lib/jobs.ts` compute and parse the hash; the flag is removed with `history.replaceState` as soon as it is consumed, so a reload does not reopen the form. A job id wins over the flag (`#/jobs?job=<id>` is kept and the form is shown over it). On a fresh `#/jobs` load the page's existing auto-select of the newest job still runs, so the hash becomes `#/jobs?job=<first>` (expected, not a defect).
- **Workspace keyboard transport.** `pages/Workspace.tsx` adds a window-level key handler, skipped when Ctrl/⌘/Alt is held, when the event was already handled, or while a typing target has focus (`isTypingTarget` in `lib/transport.ts`: input, textarea, select, option, contenteditable — so the volume slider, speed select, rename/trim fields and the command palette keep their own keys): **Space** play/pause (repeat ignored), **←/→** nudge the playhead 1 s (Shift: 5 s), **Home/End**, **I/O** set or move in/out marks (`applyInOut`), **L** loop on/off, **Esc** clear the selection and any pending mark and close the cheat-sheet, **+ / =** zoom in, **- / _** zoom out, **0** reset zoom, **?** toggle the shortcut cheat-sheet. The arrow step adapts to the zoomed view (`nudgeStep` in `lib/waveform.ts`: quarter of the visible span when it is under 2 s, otherwise 1 s / 5 s). A single I or O shows a pending mark in the selection bar ("In point 0:02.000 — Press O to close the region, or Esc to cancel."); Clear is enabled for a pending mark too. The nine-row shortcut panel is also opened from the "Shortcuts ?" button next to the transport (aria-expanded/controls) and the play button tooltip now reads "Play (Space)". `transport.ts` (with a `minDuration` of 0.01 s): a pending mark of the opposite edge closes a region ordered by time (O before I works); with a region present, I or O moves only its own edge; if that would make the region shorter than 0.01 s or reversed, the old region is dropped and the new mark stays pending rather than creating an empty or inverted selection; pressing the same edge twice just moves the pending mark.
- **Defect found and fixed during this pass.** With the waveform canvas focused, `+`/`-` zoomed twice: the canvas has its own key handler for zoom keys, and the new window listener applied the same key a second time (the canvas handler did not call `preventDefault`). `WaveformView.tsx` now calls `preventDefault()` for `+`, `=`, `-`, `_` and `0`, so the window handler ignores them; arrows, Space, I/O, L and Escape from the canvas still reach the window handler, and Escape still closes the cheat-sheet.

**Observed in the built app** (scripted headless Chromium against the temporary data copy, 6 jobs: 2 pipeline, 2 transcribe, 1 train_experiment, 1 batch_analysis; 0 console errors/warnings and 0 failed requests in every run)

| Suite | What it exercised | Result |
| --- | --- | --- |
| Palette (16 steps, 1440×1000) | Trigger `aria-label` "Search or jump to (Ctrl K)", text "Jump to… Ctrl K", 36×158 px; open via trigger → focus in the input, `body` overflow hidden, sections Pages / Actions / Recent jobs (20 rows: 11 + 3 + 6), footer "6 jobs · newest first"; ArrowUp from the first row wraps to row 19, ArrowDown to row 0; typing `pipe` → Pipeline Builder first (kind PAGE, `<mark>` on "Pipe"), 5 recordings, jobs last, footer "2 jobs match", exactly one `/api/jobs?q=pipe&limit=8` and none for the partial terms; ArrowUp wrap → last job → Enter → `#/jobs?job=25969d9dfd93` with the detail title equal to the row, palette closed, overflow restored, focus back on the trigger; Ctrl+K reopens with an empty query (20 rows) and closes; Esc closes; `speech` → Speech Lab first, 4 recordings, "3 jobs match", clicking recording `speech_test_en` → `#/workspace` with asset `b60a82395def` selected; New job… from Workspace shows the form and cleans `?new=1`; on Jobs with a selected job the palette New job… reopens the form and keeps `#/jobs?job=<id>`; fresh load `#/jobs?new=1` shows the form and the hash becomes `#/jobs?job=75a97df1fc0d` (flag removed, plain reload does not reopen); `hashchange` to `#/jobs?new=1` opens the form and removes the flag; Import audio… opens the file chooser and closes the palette; Refresh library shows the toast and requests `/api/jobs?limit=8` and `/api/jobs?q=refresh&limit=8`; `zzz` → "No matches for “zzz”" with footer "No matching jobs", no active option, ArrowDown/Enter no-op; backdrop mousedown closes; Tab prevented; clicking Signal Analysis → `#/analysis` | 16/16 OK |
| Workspace keys (15 steps, 1440×1000, `speech_test_en`) | Initial total 0:08.008, play title "Play (Space)", toggle aria-expanded false / controls `workspace-shortcuts`; Space plays (button becomes Pause, playhead advances > 0.3 s, page does not scroll) and pauses; main button click then Space pauses (one toggle, no double fire); Home 0:00.000, → 0:01.000, → 0:02.000, Shift+→ 0:07.000, → 0:08.000, End at the audio element's duration (displayed 0:08.007; the header rounds the stored 8.008 s to 0:08.008), → stays, Home, Shift+← stays at 0; I at 2 s → pending "In point 0:02.000" with the close/cancel hint, Clear enabled; O at 5 s → "Selection 0:02.000 → 0:05.000 (3.000 s)"; Esc → "No selection", Clear disabled; O at 6 s then I at 4 s → sorted "0:04.000 → 0:06.000"; I at 1 s → "0:01.000 → 0:06.000", O at End → "0:01.000 → 0:08.007"; I,I → one pending In point; I on the pending mark again → still In point; a region 0:03.000 → 0:08.007 then I at End → region dropped, pending "In point 0:08.007", Esc clears; L false → true → false; zoom readouts 8.01 s → 4.00 s · 2.0× → 2.00 s · 4.0× → 1.00 s · 8.0×; in the 1 s view → moves 0.250 s and Shift+→ 1.251 s; `-` → 2.00 s · 4.0×, `0` → 8.01 s; `?` opens the 9-row panel, `?` closes, the button opens it, Esc closes; with the volume slider focused Space is ignored and ArrowLeft changes volume, not the playhead; with the speed select focused I and L are ignored; typing `il?+-0 o ` and Space in the palette leaves the transport untouched; clicking the canvas at 25% seeks to ≈2.002 s and focuses the canvas, → +1 s, `+`, `+`, `-`, `0` each apply once (4.00 s · 2.0×, 2.00 s · 4.0×, 4.00 s · 2.0×, 8.01 s), Space plays/pauses; Ctrl+K from the Job Center search (text "tra" typed) opens the palette, Esc returns focus to the search with its text intact | 15/15 OK |
| Mobile and mid-width (5 steps, 390×844 and 1100×800) | 390×844 Jobs: 36×36 icon-only trigger (label and kbd `display:none`), select and Import audio on one row, no horizontal overflow; palette opens from the trigger, panel inside 390×844, Pages / Actions / Recent jobs, `speech` → "3 jobs match", rows ellipsized inside the panel; clicking a job closes the palette and opens `#/jobs?job=<id>` with the matching detail title; 390×844 Workspace: Shortcuts button in the viewport, panel in one column with 9 rows, no overflow; 1100×800 Jobs: trigger icon-only 36 px, select capped at 220 px, title and actions do not collide, no overflow | 5/5 OK |

Screenshots reviewed: desktop palette empty, with `pipe`, empty state for `zzz`; pending mark, region and shortcut panel on desktop Workspace; mobile Jobs topbar, mobile palette (empty and `speech`), mobile shortcut panel, mobile Workspace; mid-width Jobs. No visual defects were found. This pass created and deleted nothing in the QA copy (it still has 6 jobs and 26 assets).

**Not measured:** the job-search-failure case inside the palette was not exercised live (the QA server's `/api/jobs` always answered 200; the failure path only leaves the jobs section empty and is not unit-tested); the ⌘K label branch is chosen from the platform and is unit-tested only (`paletteShortcutLabel`), the browser runs were on Windows/Chromium; no screen-reader or IME checks were made (ARIA combobox/listbox attributes and `aria-activedescendant` were checked through the DOM); playback was not judged by ear (Space was verified through the button label/title and the advancing `currentTime`); End lands on the audio element's reported duration, which Chromium gives as 8.007 s for this 8.008 s file, one millisecond short in the displayed readout; one palette run on a loaded machine missed the `filechooser` event within 6 s (an isolated retry passed and the timeout was raised to 15 s; later full runs passed); and job search inside the palette relies on the same `GET /api/jobs?q=` endpoint measured in 3.7, it was not re-measured with hundreds of jobs.

### 3.9 Fifth pass: 50 goals (built app)

The fifth pass was a self-assigned list of 50 goals in seven groups: shell and accessibility (1–10), command palette (11–16), Job Center retry (17–26), Workspace mute (27–31), polish and audits (32–36), documentation (37–44) and verification (45–50). The browser runs used the built app (`dist/` from `npm run build`) served on port 8010 against the temporary copy `%TEMP%\sonora_qa\data`, not the real `data/`.

**Goals and how each was checked**

| # | Goal | How it was checked | Result |
| --- | --- | --- | --- |
| 1 | One source of truth for page names (`routeLabel` in `nav.ts`) | `nav.test.ts` (5 tests: `routeFromHash` for every route, query strings, unknown and empty hashes; `routeLabel` for every route and an unknown route); `tsc -b` | Achieved |
| 2 | Browser tab title follows the route (`<page> · SONORA`) | Desktop QA: “Workspace · SONORA” on load, “Job Center · SONORA” after palette navigation, “Settings · SONORA” after a sidebar click; mobile QA: “Settings · SONORA” after drawer navigation | Achieved |
| 3 | Skip link is the first Tab stop and moves focus to `<main>` | Desktop QA: first Tab shows `.skip-link` at top 10 / left 10, 156×38 px; Enter focuses `MAIN#main-content`, hash stays `#/workspace`, outline `none`. Mobile QA: box left 10, right 166, top 10, bottom 48 at 390×844; Enter focuses main | Achieved |
| 4 | `<main>` is focusable and receives focus on route changes (not on first load) | Desktop QA: focus on `MAIN#main-content` after palette Enter, sidebar click and skip link; mobile QA: focus on main after drawer navigation | Achieved |
| 5 | Off-canvas drawer exposes its state (`aria-expanded`, `aria-controls`, `aria-label`; nav `aria-label="Pages"`) | Mobile QA: closed `aria-expanded="false"` / label “Open navigation”; open `aria-expanded="true"` / label “Close navigation”; `aria-controls="main-nav"`; nav label “Pages” | Achieved |
| 6 | Escape closes the drawer and returns focus to the menu button; the × button and the backdrop close it and restore focus too | Mobile QA: Escape, backdrop click at (362, 420) and `.sidebar-close` each close the drawer and leave focus on `.menu-btn`; drawer box left 0, width 300 | Achieved |
| 7 | Shortcuts are advertised: `aria-keyshortcuts` on the palette trigger (`Control+K`) and on the Workspace shortcuts button (`?`) | Desktop QA reads `Control+K` from the palette trigger's `aria-keyshortcuts`; the `aria-keyshortcuts` on the Workspace shortcuts button was read in the source only (the `?` key and the button itself were exercised in the fourth and fifth pass browser runs) | Achieved |
| 8 | Crash screen is announced and offers a way out (`role="alert"`, “Reload page”) | Code read only (`App.tsx`); the crash card was **not** triggered in the browser | Achieved in code, not exercised |
| 9 | Remove dead code and timer leaks (`useMediaQuery` deleted; `CopyButton` reset timer and toast timers cleared on unmount) | `tsc -b` (unused locals/params are errors) and code read; **not** exercised in a browser | Achieved in code, not exercised |
| 10 | Every raw `<button>` has an explicit `type`; skip link and main-focus styles in the stylesheet | Source audit: 53 raw `<button>` tags in `frontend/src` (51 when the audit was first run, before the Retry and Mute buttons were added), 0 without an explicit `type`; screenshots of the skip link | Achieved |
| 11 | `nextPaletteIndex(key, activeIndex, total)` handles ArrowDown/ArrowUp, Home, End, wrapping, the empty list and an out-of-range active index | `command.test.ts` | Achieved |
| 12 | Unit tests for the new palette index logic | `npx vitest run`: `command.test.ts` 13 tests passed (10 before) | Achieved |
| 13 | Palette ArrowUp/ArrowDown/Home/End use the helper | 16-step palette QA: End → last option, arrows wrap; `tsc -b` clean | Achieved |
| 14 | Palette footer names Home and End | Desktop QA footer: “6 jobs · newest first ↑ ↓ navigate Home End first / last ↵ open esc close”; screenshot | Achieved |
| 15 | Re-run the full palette regression suite on the new build | `qa_palette.mjs`: 16/16 OK, 0 console errors/warnings, 0 failed requests | Achieved |
| 16 | Palette still fits a 390×844 phone and End works there | Mobile QA: panel left 10, right 380, width 370; End → `command-palette-option-19` | Achieved |
| 17 | Retrying re-validates a job's stored parameters with the request model for its type (`_retry_request`) | `test_retry_failed_job_creates_new_job_with_same_parameters` and the other retry tests | Achieved |
| 18 | `POST /api/jobs/{job_id}/retry` returns 201 with a **new** job built from the stored type and parameters, same title | Pytest; browser QA: retrying failed `2cd2e6526f0f` produced `55ae12d493fa`, “Train 'QA bad gamma' (svm_rbf)” | Achieved |
| 19 | Pending or running jobs cannot be retried (409 `job_conflict`) | `test_retry_rejects_active_jobs_and_duplicate_active_retry` | Achieved |
| 20 | Dedupe on retry: a second retry while an identical retry is active → 409 `job_duplicate` | Same test | Achieved |
| 21 | Unknown job → 404; a job whose recording/dataset/saved pipeline was deleted → 404 “Cannot retry job '<id>': …” | `test_retry_unknown_job_and_missing_inputs` | Achieved |
| 22 | Three new retry tests in `tests/test_jobs.py` | `pytest -q tests/test_jobs.py -k retry`: 3 passed in 5.93 s; full suite 72 passed | Achieved |
| 23 | API client gains `retryJob(id)` | `tsc -b` clean; used by the Retry button in the browser run | Achieved |
| 24 | `jobRetryLabel`: “Retry” for failed/cancelled, “Run again” for completed, `null` for active jobs | 3 unit tests in `jobs.test.ts` (24 passed); browser shows “Retry” on the failed job and the actions “Run again” and “Delete” on the completed job selected after deleting the retry | Achieved |
| 25 | Job Center detail shows the Retry button first (primary, with spinner while posting), toasts, selects the new job and refreshes the list | Desktop QA: Retry button on the failed job → toast “Queued again: Train 'QA bad gamma' (svm_rbf).”, detail switched to the new job, list grew from 6 to 7 rows | Achieved |
| 26 | A retried failed job really runs again (and fails the same way); the QA job is deleted again through the UI | Desktop QA: `55ae12d493fa` ran and ended `failed` with the same experiment error; Delete → toast “Deleted job 55ae12d493fa and its logs.”, list back to 6 rows, selection fell back to `75a97df1fc0d` | Achieved |
| 27 | `mutedToggle(volume, restore)` remembers the audible level, restores it from 0, falls back to 1 with no memory, clamps and ignores non-finite values | `transport.test.ts` | Achieved |
| 28 | Unit tests for mute behaviour | 4 new tests; `transport.test.ts` 12 passed (8 before) | Achieved |
| 29 | Mute button beside the volume slider: `aria-pressed`, constant label “Mute”, dynamic title “Mute (M)” / “Unmute (M)”, muted icon while muted | Desktop QA reads `aria-pressed="false"`, label “Mute”, title “Mute (M)”, `lucide-volume2`; after muting `aria-pressed="true"`, title “Unmute (M)”, `lucide-volume-x` | Achieved |
| 30 | **M** toggles mute; unmuting restores the previous level; M is ignored while a typing target (the slider, a field) has focus; repeat ignored | Desktop QA: M muted 0.35 → 0 and unmuted back to 0.35; a click does the same; M with the slider focused was ignored; with the slider at 0, M restored the remembered 0.35 | Achieved |
| 31 | Shortcut panel lists M and explains it (now ten rows); the note mentions the speaker button | Desktop QA: 10 rows including “M — Mute or unmute; unmuting restores the previous volume”; note text; screenshots | Achieved |
| 32 | `/` jumps to the Job Center search box from anywhere on the page and is not typed into it; `/` inside the box stays a normal character; Escape clears the search | Desktop QA: from the page, `/` focused the search and typed nothing (empty box), “gamma” filtered to 1 row; `/` typed in the box gave “gamma/”; Escape cleared → 6 rows; hint attributes `aria-keyshortcuts="/"` and title present | Achieved |
| 33 | Toast timers are tracked and cleared when a toast is dismissed or the provider unmounts | Code read only (`AppContext.tsx`); **not** exercised in a browser | Achieved in code, not exercised |
| 34 | Icon-button audit: every icon-only button has an accessible name | Audit script: 53 buttons, 29 icon-only, all 29 named; the 6 buttons it flagged as unnamed were text buttons whose labels are dynamic children (read individually — false positives) | Achieved |
| 35 | Form-field audit: every input, select and textarea has a label | First audit: 64 fields, 3 hidden file inputs unnamed. Fixed with `aria-label="Import audio file"` in `Layout.tsx` (1) and `Workspace.tsx` (2). Re-audit: 60 labelled + 4 wrapped in a `<label>`, 0 unwrapped | Achieved |
| 36 | Repeatable build: two consecutive builds give the same file names, sizes and SHA-256 hashes; strict types and tests clean | `npm run build` twice: identical listings and hashes; `tsc -b` exit 0; 87 Vitest tests pass | Achieved |
| 37 | TESTING.md 1.1: backend results, history sentence, 64 functions / 72 cases, `test_jobs.py` row | This page | Achieved |
| 38 | TESTING.md 1.2: Vitest block (87 tests, new helper descriptions), pass-5 build listing and size commentary | This page | Achieved |
| 39 | TESTING.md 3.9: this record | This page | Achieved |
| 40 | TESTING.md 3.10: the “no retry button” limitation rewritten to describe what retry does and does not do | This page | Achieved |
| 41 | TESTING.md 4–5: QA copy state, live `data/` untouched, “72 + 87 passing tests” | This page | Achieved |
| 42 | API.md: `POST /api/jobs/{job_id}/retry` in the endpoints table, the endpoint index and the error table notes | API.md section 10 and 12 | Achieved |
| 43 | ARCHITECTURE.md: frontend notes (4) and the extension table rows (9) | ARCHITECTURE.md | Achieved |
| 44 | README.md: highlights, test counts, build sizes, pass-5 sentence in the verification snapshot | README.md | Achieved |
| 45 | Full backend suite | `pytest -q`: 72 passed, 2 warnings in 28.59 s | Achieved |
| 46 | Full frontend check | `tsc -b` clean; `vitest run`: 7 files, 87 passed (1.07 s); `npm run build` 3.87 s | Achieved |
| 47 | Desktop browser suite on the new build | `qa_p5.mjs` (1440×1000): 14/14 OK, 0 console errors/warnings, 0 failed requests | Achieved |
| 48 | Mobile browser suite on the new build | `qa_p5_mobile.mjs` (390×844): 6/6 OK, no horizontal overflow on Jobs, Settings or Workspace (`scrollWidth = innerWidth = body = 390`), 0 errors | Achieved |
| 49 | Palette regression suite and QA copy restored | `qa_palette.mjs`: 16/16 OK; QA copy back at 26 assets, 6 jobs, 23 pipeline runs, 8 experiments, 2 datasets, 2 pipelines | Achieved |
| 50 | Final sweep: documentation checks, QA server logs, stop the QA server, confirm the real `data/` and every other port/process untouched | See “Final sweep” below: docs check clean, QA logs empty, QA copy at 26 assets / 6 jobs, QA server stopped, real `data/` matches section 4 | Achieved |

**Observed suites** (all against the temporary QA copy on port 8010; every run reported 0 console errors/warnings and 0 failed requests)

| Suite | Steps | What it exercised | Result |
| --- | --- | --- | --- |
| Desktop, 1440×1000 (`qa_p5.mjs`) | 14 | Tab title and skip link on load; Enter on the skip link; palette trigger `aria-keyshortcuts` and label; palette Home/End, arrow wrapping and footer hint; palette navigation (title, focus, hash `#/jobs?job=75a97df1fc0d`); sidebar navigation (Settings then Job Center); `/` focuses and filters the job search, `/` in the field, Escape clears; Retry a failed job (toast, new job, run to failed, 7 rows); delete the QA retry job (6 rows, completed job offers “Run again”); Mute button semantics; M mutes and unmutes to 0.35; Mute click and M ignored with the slider focused; M at 0 restores 0.35 and the panel has 10 rows | 14/14 OK |
| Mobile, 390×844 (`qa_p5_mobile.mjs`) | 6 | Menu button state, drawer closed, no overflow; drawer opens and Escape closes it with focus returned; backdrop click and × button close it and restore focus; navigating from the drawer changes route and title, closes it and focuses main; skip link inside the viewport with Enter focusing main; palette fits with End working and Workspace has no overflow | 6/6 OK |
| Palette regression (`qa_palette.mjs`, from the fourth pass) | 16 | Trigger, open, arrow wrap, query ranking, Enter on a wrapped job, Ctrl+K, recording jump, New job… from Workspace, New job… on Jobs, `#/jobs?new=1` deep link and hashchange, Import audio…, Refresh library, empty state, Tab trapped, page result click | 16/16 OK |

Screenshots reviewed (all nine, not only captured): desktop skip link, palette with Home/End footer, Job Center after the retry (Retry button, new job selected, toast), Workspace muted, Workspace shortcut panel with the M row; mobile Jobs, drawer open, skip link focused, Workspace. No visual defects were found. The mobile runs also confirmed `scrollWidth = innerWidth = body scrollWidth = 390` on Jobs, Settings and Workspace.

**QA copy after the pass.** The desktop run created one job (the retry `55ae12d493fa` from failed `2cd2e6526f0f`) and deleted it in the same run. A direct query of the QA database afterwards showed 26 assets, 6 jobs (`75a97df1fc0d`, `25969d9dfd93`, `fa363ffa2ca2`, `2cd2e6526f0f`, `e8d472a9303e`, `bc7f966add79` — the same six as before the pass), 23 pipeline runs, 8 experiments, 2 datasets and 2 pipelines. The live `data/` folder was not used by any of these runs.

**Final sweep.** After the documentation edits: `pytest -q` → 72 passed, 2 warnings in 28.59 s; `vitest run` → 7 files, 87 passed (1.07 s); `doc_check.js` → all nine Markdown files are valid UTF-8 with balanced code fences, LF line endings, no BOM, no tabs and no stray escape sequences. The QA server's stdout and stderr logs (`qa_srv_p5.log`, `qa_srv_p5_err.log`) were empty (0 bytes) after every run — no traceback, no 500 and no error was logged. The QA database was re-read after the runs: 26 assets, 6 jobs, 23 pipeline runs, 8 experiments, 2 datasets, 2 pipelines, 7 speech runs, 4 classification runs, 1 benchmark. The QA server on 127.0.0.1:8010 and its launcher process were then stopped; nothing listens on 8010 any more, and no other port or process was touched. The real `data/` folder was read (read-only) afterwards and matches section 4: 5 assets, 2 datasets, 2 experiments, 2 pipelines, 2 pipeline runs, 2 speech runs, 2 classification runs, 1 benchmark, with the `whisper` and `yamnet` model folders present; its database has no `jobs` table, because the job-engine build has never opened it.

**Not measured or not exercised**

- The crash card (`role="alert"`, “Reload page”) was not triggered live: forcing a render crash in the built app was out of scope for this pass; the change is a code read.
- Timer cleanups (`CopyButton` unmount, toast dismiss/unmount) were not exercised in a browser; they are code reads backed by the strict type check and the full test suite, not by a component test (the repository has no DOM test environment).
- No screen-reader or accessibility-tree audit tool was run. ARIA attributes and focus targets were read from the DOM in the browser runs; the button and form-field audits were heuristic scripts whose flagged items were each read by hand.
- The “unnamed” buttons reported by the icon-button script were text buttons with conditional children, not icon-only buttons; the audit therefore proves the 29 icon-only buttons are named, not that every visible label was reviewed.
- `/` was exercised on the Job Center page only (the handler is mounted with that page); on other pages `/` does nothing.
- Retry was exercised in the browser on one failed `train_experiment` job; the other job types' retry paths are covered only through the shared request-model validation and the backend tests.
- Browser zoom, OS font scaling, high-contrast mode and reduced-motion preferences were not tested.
- `qa_keys.mjs` from the fourth pass asserts the nine-row shortcut panel and is superseded by this pass's checks (the panel now has ten rows).

### 3.10 What the job checks do not establish

- **Graceful shutdown requeue was not delivered live** (no console on the hidden QA server); it is covered by pytest only, as noted in 3.4.
- **Two backend processes on one data folder** were not run live; leaving another live process's job alone is covered by an automated test only.
- **Memory and timing under very long jobs were not profiled.** The live batch was 13 recordings × 4 analyses and the live recording 8 s; the 2000-line log cap and the 100-recording batch limit were exercised through tests/configuration, not by producing 2000 live log lines.
- **The watchdog's 45 s stale threshold was not waited out live**; the watchdog and heartbeat logic are covered by the automated tests.
- **Retry does not continue from where a job stopped.** The Job Center's Retry / Run again button (and `POST /api/jobs/{job_id}/retry`) queues a *new* job from the stored type and parameters: it gets a new id, the whole job runs again from the start, and the original job stays in the history with its result or error. Retrying is refused for pending or running jobs (409 `job_conflict`), for a second retry while an identical retry is still active (409 `job_duplicate`), and when the job's recording, dataset or saved pipeline no longer exists (404). A job that failed for a reason that still holds fails again the same way; a retried pipeline job records another pipeline run.

---

## 4. State of `data/` after verification

The project's real `data/` directory keeps the verification records so the app opens with content to look at (all created through the UI or by the bundled test generator; nothing hand-written into the database):

- 5 assets: 1 original (`speech_test_en`, an 8 s English test recording) and 4 derived (pipeline and trim outputs).
- Datasets: `ui-synthetic-tones` (48 items, directory `f8dfbdaab093`) and `ui-import-smoke` (6 items).
- 2 experiments (original + reproduced), 2 pipelines (`p` and `ui-pipeline-smoke`), 2 pipeline runs, 2 speech runs, 2 classification runs, 1 Bosnian benchmark.
- Installed models: whisper-tiny (74.6 MB) and YAMNet (15.35 MB, 521 labels); base and small are not installed.

Live `GET /api/system` at the time of writing:

```json
{"assets":5,"originals":1,"derived":4,"datasets":2,"experiments":2,"pipelines":2,"pipeline_runs":2,"speech_runs":2,"classification_runs":2,"benchmarks":1}
```

Storage usage reported: audio 0.34 MB, derived 1.71 MB, models 89.94 MB, datasets 1.38 MB; retention preference 0 h. The Settings cleanup check during UI QA reported 93.22 MB total before the second dataset existed; the live numbers above are the final state. These files are in `.gitignore`; they are not part of the source.

The background job engine checks (3.3–3.5), the speed/UI pass (3.6) and the route audit / search pass (3.7) ran against a temporary copy of this folder selected with `SONORA_DATA_DIR`, not against the real one, so the real `data/` was not changed by them and still shows the counts above. The jobs the speed pass queued were deleted afterwards, leaving the copy at its 6 jobs; the search pass created and deleted no jobs. The fourth pass (command palette and Workspace keyboard transport) ran against the same temporary copy and created and deleted nothing either: the palette's Import audio… check only opened (and cancelled) the file picker, Refresh library only re-read the lists, and New job… only opened the form; after the pass the copy still had 26 assets and 6 jobs. The fifth pass ran against the same copy: its browser run retried the failed training job `2cd2e6526f0f` (new job `55ae12d493fa`, `train_experiment`, “Train 'QA bad gamma' (svm_rbf)”), watched it run to `failed` again and then deleted it from the Job Center in the same run; the copy is back at 26 assets, 6 jobs, 23 pipeline runs, 8 experiments, 2 datasets and 2 pipelines, and the real `data/` still shows the counts above. The copy under `%TEMP%\sonora_qa` is disposable.

The sixth pass (in-app deletion, model removal, committed E2E suite) kept the same discipline: every browser check ran against the copy under `%TEMP%\sonora_qa` and the Playwright suite used a throwaway directory under `%TEMP%` (`sonora-e2e-data` by default, deleted by its teardown). During the deletion browser check a baseline recording of the copy was deleted by mistake and restored from a copy made before the check (`qa_restore.py`, metadata rows plus audio file); the copy was then verified back at its baseline — 26 assets, 6 jobs, 2 datasets, 8 experiments, 43 job logs (plus 23 pipeline runs, 7 speech runs, 4 classification runs, 2 pipelines and 1 benchmark) — with the QA Whisper and YAMNet models left installed. The real `data/` directory was not written to: after the pass, no file under it had a modification time from the preceding two hours.

## 5. Honest interpretation of results

- **78 + 112 + 9 passing tests** show that the DSP maths, API contracts, ML pipeline, job engine, helper logic, React timers/copy fallback/error boundary and the main browser flows (deletion, job failure → retry → delete, mobile drawer, shell navigation) behave as specified. They do not prove numerical correctness against an external oracle beyond the specific properties tested (FFT vs DFT, known sine frequencies, duration preservation, alignment counts, etc.).
- **The Playwright suite is a smoke suite, and the CI workflow has never run on GitHub.** The 9 E2E tests passed on Windows against the built app in 24.5 s with a throwaway data directory; the `e2e` job in `.github/workflows/ci.yml` (Ubuntu, Python 3.13, Node 22) is configured for the same commands but the repository has no remote yet, so nothing in the workflow — pytest on Windows, Vitest/build on Ubuntu, the E2E job or Dependabot — has actually been executed by GitHub Actions. The Playwright tests do not play audio and never install Whisper/YAMNet (the CI job installs core requirements only), so model install/uninstall is covered by pytest and the QA runs above, not by the committed E2E suite.
- **100% accuracy on synthetic tones is not an accuracy claim about real audio.** It is a pipeline sanity check on a trivially separable dataset with an 8-item test split. No confidence intervals exist.
- **YAMNet and Whisper outputs are model outputs**, reproduced here as observed with the named model sizes; YAMNet scores are uncalibrated AudioSet sigmoids and Whisper's `avg_logprob` is not an accuracy measure.
- **One short English clip and one 6-item synthetic-style ZIP** are smoke tests, not benchmarks of accuracy, speed or robustness. Long recordings, unusual formats, corrupted files and non-English speech were not exhaustively tested.
- **The job engine was verified for the local single-process case.** Cancellation, duplicate rejection, exclusive model types, worker resize, crash recovery, graceful-shutdown requeue and history deletion are covered, but the engine is in-process by design: a second backend sharing the same database, a full or read-only disk, or a corrupted `sonora.db` were not tested.
- No test asserts anything about audio quality; ENF/spectral claims, denoising effectiveness beyond a steady-noise reduction check, and playback quality are outside what was verified.
