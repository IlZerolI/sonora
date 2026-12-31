# SONORA Architecture

## 1. Overview

SONORA is a two-tier application with one runtime dependency on the network (explicit model downloads):

```text
┌──────────────────────────── Browser (localhost) ────────────────────────────┐
│  React 18 + TypeScript + Vite SPA (hash routing: #/workspace, #/analysis…)  │
│  pages/  components/  lib/  api/client.ts  state/AppContext.tsx             │
└───────────────────────────────┬─────────────────────────────────────────────┘
                                │  JSON + WAV/FileResponse over /api/*
┌───────────────────────────────▼─────────────────────────────────────────────┐
│  FastAPI app (backend/app/main.py) on 127.0.0.1:8000                        │
│   routers/  system · audio · analysis · speech · classification ·           │
│             bosnian · ml · pipelines · jobs                                 │
│   services/ thin orchestration + persistence (SQLite rows, files)           │
│   job engine  in-process worker threads + watchdog (services/job_engine.py) │
│               claiming rows from the jobs table in SQLite                   │
│   core/     dsp.py (pure NumPy/SciPy)  ·  audio_io.py (probe/decode/write)  │
└───────────────┬───────────────────────────────┬─────────────────────────────┘
                │                               │
        data/sonora.db (SQLite)        data/{audio,derived,models,datasets,
          incl. jobs + job_logs                experiments,benchmarks,tmp}/
                │
        optional, explicit downloads only: huggingface.co (Whisper weights, YAMNet ONNX + labels)
```

There is no server-side rendering, no ORM, no message queue, no container and no external database. Background jobs run in worker threads inside the same FastAPI process and use the same SQLite file as their queue and history, so there is nothing extra to install or start. The built SPA is served by the same FastAPI process from `frontend/dist`, so in production-like use there is only one process to start.

## 2. Technology choices and why

| Choice | Reason |
| --- | --- |
| **FastAPI + Pydantic v2** | Typed request models give validation (422) and interactive docs for free; plain functions are easy to test through `TestClient`. |
| **NumPy + SciPy only for DSP** | Full control over every formula, no hidden resampling or framing defaults from a high-level audio library; every primitive is unit-testable and reused by analysis, filters, features, ML and the pipeline engine. |
| **soundfile (libsndfile) + FFmpeg fallback** | Lossless formats decode without external tools; FFmpeg is used only when libsndfile cannot handle a container (MP3/M4A/AAC) and for extra probe metadata. |
| **SQLite (stdlib `sqlite3`)** | Zero-administration local metadata store. Audio blobs are never stored in the database. |
| **scikit-learn pipelines + joblib** | Standard, inspectable baselines with real `predict_proba`; fitted scaler travels inside the saved pipeline, so artifacts are self-contained and versioned. |
| **faster-whisper (CTranslate2, int8)** | CPU-friendly Whisper inference with a simple per-size download API; no GPU required. |
| **YAMNet ONNX + onnxruntime** | Small (~16 MB) general sound-event model that runs comfortably on CPU. |
| **React + Vite, no UI framework** | A bespoke dark workstation theme, custom canvas/SVG charts and waveform/spectrogram renderers; dependency surface stays small (React, React DOM, lucide-react). |
| **Hash routing** | The SPA works when served from `/` without server-side route fallbacks and keeps deep links (`#/spectrogram`) refresh-safe. |
| **Background jobs: stdlib `threading` + the `jobs` table as the queue** | Transcription, classification, training, batch analysis and pipelines are CPU-bound Python calls that release the GIL in NumPy/ONNX/native code; a small pool of daemon worker threads claiming SQLite rows gives progress, cancellation, persistence and restart recovery without Celery, Redis or a second process to supervise. Claiming uses `BEGIN IMMEDIATE` plus a per-attempt `run_token`. |
| **Windows PowerShell launcher** | The target machine is a Windows 11 laptop without developer tooling assumptions; `start.ps1` bootstraps everything. |

## 3. Backend layers

### 3.1 Core (`backend/app/core`)
- **`dsp.py`** — pure functions, no HTTP/DB imports. Amplitude statistics, DFT/FFT spectrum, STFT, mel filterbank, MFCC, spectral features, spectrogram display preparation, filter design/application/response, resample, channel conversion, gain, peak normalisation, fades, trim, energy-based activity segmentation, spectral-gating noise reduction, the fixed 49-dimensional feature vector, and the testable peak envelope helper inputs. Conventions: audio is `float32` shaped `(samples, channels)`, frequencies in Hz, linear amplitudes where 1.0 = 0 dBFS.
- **`audio_io.py`** — probing (libsndfile, then `ffprobe` JSON for extra codec info), decoding (`soundfile.read` for WAV/FLAC/OGG/AIFF, otherwise `ffmpeg` piped as `f32le`), WAV writing (`PCM_24` by default), and the min/max/RMS peak envelope used by the waveform view.

### 3.2 Services (`backend/app/services`)
| Service | Responsibility |
| --- | --- |
| `audio_service` | Upload validation and streaming to disk, asset rows, safe path resolution (every path must stay inside `data/`), decoding by asset id, saving new derived WAV assets, cleanup of old derived assets. |
| `processing_service` | Applies a chain of transform operations (`gain, normalize, fade, trim, resample, channels, filter, noise_reduce`) to an in-memory copy, logs each step with before/after level summaries, and saves the result as a new `processed` asset. |
| `analysis_service` | Stats, spectrum, spectrogram, features, segments and filter-response for an asset, including memory-aware caps. |
| `pipeline_service` | Saved pipeline CRUD, and the linear node-chain execution engine with per-node logs and analysis outputs. It calls `processing_service._apply_one` for transform nodes, so the interactive chain and the pipeline engine share exactly the same DSP behaviour. |
| `speech_service` | faster-whisper model status/install/load, transcription, run persistence. |
| `classification_service` | YAMNet status/install/load (with SHA-256 recorded in `meta.json`), clip and timeline inference, run persistence. |
| `bosnian_service` | Text normalisation, word/character alignment, WER/CER, diacritic sensitivity, pooled corpus evaluation, benchmark records. |
| `ml_service` | Dataset creation/import/validation, feature extraction with per-dataset cache, seeded per-class splits, training, metrics, artifacts, reproduction, prediction. |
| `job_service` | Single source of truth for the `jobs` and `job_logs` tables: create with duplicate protection, list/filter/free-text search/count (the search registers a Python `contains_ci` function on the SQLite connection so that `str.casefold` handles non-ASCII text such as “Š”; plain-language type labels are matched too), progress snapshots, append-only logs (capped per job), atomic claim (`BEGIN IMMEDIATE` + `run_token`), cancellation flags, finish/requeue, delete/clear finished, and start-up reconciliation of rows left behind by a previous process. |
| `job_engine` | In-process worker pool (daemon threads `p<pid>-w<n>`), the watchdog, the `HANDLERS` registry for the five job types, and `JobContext` (`progress`, `log`, `should_cancel`/`check_cancelled`). `transcribe`, `classify` and `train_experiment` are exclusive: one running job of each type at a time. Handlers call the same service functions as the synchronous endpoints and report progress through a callback. |

### 3.3 Routers (`backend/app/routers`)
`system` (`/api/health`, `/api/system`, `/api/overview`, maintenance), `audio` and `analysis` (both under `/api/audio`), `speech` (`/api/speech`), `classification` (`/api/classification`), `bosnian` (`/api/bosnian`), `ml` (`/api/ml`), `pipelines` (`/api/pipelines`), `jobs` (`/api/jobs`, including two Server-Sent Events streams: one for the selected job, one global summary). Routers are deliberately thin: validation lives in Pydantic models and `config`/`schemas`, logic lives in services. The full endpoint list is in [API.md](API.md).

### 3.4 Cross-cutting behaviour
- **Errors.** `SonoraError` subclasses map to `{"detail": message, "code": code}`: `BadRequest` 400, `NotFound` 404, `ModelUnavailable` 409, `PipelineFailure` 400, `JobConflict` 409 `job_conflict` (cancel a finished job / delete an active one), `DuplicateJob` 409 `job_duplicate` (an identical job is already pending or running; the message names the existing job). `ValueError` → 400 `invalid_input`, `FileNotFoundError` → 404. Pydantic validation errors stay FastAPI's standard 422. Every user-facing failure message names the concrete problem and the next action (for example which model to install and its size).
- **CORS.** Allowed origins are `http://localhost:*` / `http://127.0.0.1:*` (Vite dev on 5173, preview on 4173, any other localhost port). No credentials.
- **Lifespan.** `ensure_dirs()` + `init_db()` on startup, then `job_engine.engine.start()`: it first reconciles rows left by a previous process (`job_service.recover_on_startup()`), then spawns the worker threads and the watchdog. On shutdown `engine.stop()` asks running jobs to cancel, waits up to the grace period, and returns jobs interrupted by the shutdown to `pending`. No model is loaded or downloaded at startup.
- **SPA serving and caching.** If `frontend/dist/index.html` exists when `app.main` is imported, `FrontendStaticFiles(html=True)` (a `StaticFiles` subclass in `main.py`) is mounted at `/` **after** all API routers. Hashed files under `assets/` get `Cache-Control: public, max-age=31536000, immutable`; `index.html` and anything else get `no-cache`, so a rebuilt frontend is picked up on the next load. Otherwise `GET /` returns a JSON hint to build the frontend. This is why a backend restart is required after the very first build.
- **Compression.** `app/gzip.py` provides a content-type-aware `GZipMiddleware` (wired in `main.py`: minimum size 700 bytes, level 6). It compresses only complete 200 responses whose type is JSON, JavaScript, CSS, HTML, text, XML or SVG and that carry no `Content-Encoding` or `Content-Range`. Starlette's stock middleware is deliberately not used: it would also compress `text/event-stream` (holding small live job events back in its buffer) and audio files / Range requests (already-compressed payloads). SSE streams (`/api/jobs/events`, `/api/jobs/{id}/events`) and `/api/audio/{id}/file` therefore stay uncompressed; `tests/test_api.py` checks both the middleware in isolation and the real app.

## 4. Frontend architecture

- **Entry:** `src/main.tsx` → `App.tsx` (error boundary + `AppProvider` + `Layout`). `App.tsx` renders the page matching the hash route inside a per-route error boundary; unknown hashes fall back to Workspace. Every page is loaded with `React.lazy` and wrapped in `Suspense` (fallback: a card with a spinner), so the first load downloads only the app shell plus the open page's own Vite chunk.
- **Shell and accessibility (`components/Layout.tsx`, `App.tsx`, `nav.ts`):** a “Skip to main content” link is the first focusable element in the shell; Enter moves focus to `<main id="main-content" tabIndex={-1}>` without changing the route. `<main>` also receives focus on every route change except the first load, and `document.title` is set to `<page> · SONORA` from `routeLabel(route)` in `nav.ts`. On narrow screens the menu button carries `aria-expanded`, `aria-controls="main-nav"` and an “Open navigation” / “Close navigation” label, and the nav has `aria-label="Pages"`; Escape closes the drawer and returns focus to the menu button, and the × button and the backdrop close it and restore focus the same way. The palette trigger and the Workspace shortcuts button advertise their keys with `aria-keyshortcuts`. The hidden file inputs (topbar import, Workspace replace/drop) carry `aria-label="Import audio file"`. `.skip-link`, `.page:focus { outline: none; }` and the `.volume-mute` button live in `styles.css`.
- **State (`state/AppContext.tsx`):** selected asset id (persisted in `localStorage`), asset list with refresh, system info, upload action with toasts, global toasts. Pages fetch their own data through `useAsync(loader, deps, enabled)`, which keeps previous data visible while refreshing and exposes `loading/error/reload`.
- **API client (`api/client.ts`):** single typed wrapper around `fetch` with a JSON `request` helper, `ApiError {status, code}`, multipart helpers for uploads, URL builders for audio streaming (`/api/audio/{id}/file`) and downloads, job calls (`createJob, cancelJob, retryJob, deleteJob, clearFinishedJobs, jobStats, setJobWorkers, jobLogs, jobProgress`), and the two `EventSource` URLs (`jobEventsUrl`, `jobsEventsUrl`). Types mirror backend responses in `api/types.ts`.
- **Routing (`nav.ts`):** eleven routes in three sidebar groups — Workbench (Workspace, Signal Analysis, Spectrogram, Filters & Processing), Intelligence (Speech Lab, Sound Classification, ML Experiments, Pipeline Builder), System (Job Center, Datasets, Settings). The Job Center also accepts a deep link `#/jobs?job=<id>` (used by every "run in background" button) and keeps the hash in step with the selected job so a reload reopens it. `#/jobs?new=1` (or `openJobCenter(null, true)`, used by the palette's New job… action) opens the New job form; the flag is consumed and removed with `history.replaceState` so a reload does not reopen it, and a job id wins over the flag (`jobNewRequested` and `jobCenterHash` in `lib/jobs.ts`, unit-tested).
- **Command palette (`components/CommandPalette.tsx`, `lib/command.ts`):** one dialog mounted in `Layout.tsx`, toggled by the topbar "Jump to…" trigger or Ctrl/⌘+K (the label comes from `paletteShortcutLabel`). With an empty query it lists Pages (the `NAV` routes in order), three Actions (Import audio… → the hidden file input in `Layout`, New job… → `openJobCenter(null, true)`, Refresh library) and the 8 newest jobs. A query ranks pages and actions together (`rankPaletteEntries` over `scorePaletteEntry`/`foldText`, capped at 15), lists up to 5 local recordings, and appends jobs from `GET /api/jobs?q=<term>&limit=8` (debounced 180 ms with a stale-response sequence guard). Matched text is shown with `<mark>` from `highlightRanges`. Keyboard and focus behaviour: ARIA combobox + listbox with `aria-activedescendant`, ArrowUp/Down wrap and Home/End jump to the first/last row via `nextPaletteIndex` (the footer hint lists them), Enter runs the active item, Escape/backdrop closes, Tab is prevented, body scroll is locked while open and focus returns to the trigger when it closes; query and active row reset on close. Recordings select the asset and navigate to Workspace; jobs navigate to `#/jobs?job=<id>`.
- **Live queue stream (`state/jobsLive.ts`):** one shared `EventSource` to `/api/jobs/events` per browser tab, reference-counted, opened on first use and closed after the last, exposed through `useJobsLive()` (`useSyncExternalStore`). The `update` event carries queue counts, the worker count and the active jobs. The sidebar (`components/Layout.tsx`) uses it to show a pulsing count badge on the Job Center nav item **from any page** while jobs are queued or running, and the badge disappears when the queue empties. If the stream errors, the browser reconnects and the state reports `connected: false` so callers fall back to polling.
- **Job Center (`pages/JobCenter.tsx`):** stats (the Active tile is highlighted with a live dot only while work is active), worker-slot stepper, tabs by state, type filter, a **debounced search box** (250 ms; Esc or the × clears at once; `/` from anywhere on the page focuses it and selects its text, while `/` typed inside stays a normal character) whose text, tab and type are all applied server-side through `GET /api/jobs?q=…`, with the match count in the card subtitle and a search-aware empty state with a “Clear search” button, "new job" form for all five types, detail card with progress bar, stage, notices, per-type result view, key/value details and a live log. For a finished job the first action in the detail is **Retry** (failed, cancelled) or **Run again** (completed), chosen by `jobRetryLabel` in `lib/jobs.ts`; it posts to `/api/jobs/{id}/retry` (`retryJob`), shows a spinner while posting, toasts “Queued again: …”, selects the new job, refreshes the list and reports errors as “Could not retry the job: …”. The list and stats refresh **adaptively**: every 1.5 s while work is queued/running or the shared stream is down, otherwise only an 8 s safety-net poll — plus an immediate refresh whenever an `update` event shows changed queue counts (`jobPollDelayMs` and `jobCountsSignature` in `lib/jobs.ts`, both unit-tested). Identical poll results are compared by JSON and skipped, so an idle page does not re-render. The selected active job follows the per-job SSE stream (`progress`, then `end`); a progress event whose `log_count` grew fetches the detail and only the log tail (`after_id`), a terminal event refreshes detail and list at once, and the detail poll is skipped while that stream is live. Rows, the result view and the log view are memoized; job rows show a compact relative time (`formatRelativeTime`: “just now”, “5m ago”, “3h ago”, “2d ago”, then a short date) kept fresh by a 60 s ticker, with the full clock in the tooltip; the pretty-printed JSON blocks are only stringified when opened; the log view follows the newest line while the reader stays at the bottom. Polling pauses while the tab is hidden.
- **Rendering:** the waveform (`WaveformView`) and spectrogram (`SpectrogramView`) are canvas components; charts/curves/confusion matrices are SVG/HTML (`components/charts.tsx`). The waveform is drawn from a server-computed peak envelope (default 1600 buckets of min/max/RMS per channel); full PCM never reaches the browser. Playback streams the original file through an `<audio>` element and keeps the live playhead/time selection in React state.
- **Workspace keyboard transport (`pages/Workspace.tsx`, `lib/transport.ts`, `nudgeStep` in `lib/waveform.ts`):** a window-level `keydown` listener (installed before the early "no asset selected" return) maps Space to play/pause, ←/→ to a 1 s nudge (Shift: 5 s) whose step adapts to the zoomed view, Home/End, I/O to in/out marks via `applyInOut`, L to loop, **M** to mute or unmute (`mutedToggle`: an audible level is remembered and restored from 0, falling back to 1), Escape to clear the selection/pending mark and close the cheat-sheet, +/=, -/_ and 0 to zoom in/out/reset, and ? to the ten-row shortcut panel (also a "Shortcuts ?" button beside the transport). It ignores Ctrl/⌘/Alt combinations, already-handled events (`defaultPrevented`), key repeat for Space and M, and typing targets (`isTypingTarget`). The speaker button beside the volume slider is the same mute toggle (`aria-pressed`, constant `aria-label="Mute"`, title “Mute (M)” / “Unmute (M)”, a muted speaker icon while muted); the panel's note mentions it. The waveform canvas handles arrows and zoom keys itself while focused and calls `preventDefault()` on the zoom keys so the window listener does not apply them twice; Escape from the canvas is left un-prevented so the cheat-sheet still closes. A single I or O is kept as a pending mark shown in the selection bar ("In point … Press O to close the region, or Esc to cancel.").
- **Styling (`styles.css`):** one hand-written stylesheet (CSS custom properties, no utility framework). Palette: background `#070b11` / panel `#0e141d`, amber accent `#f5a524`, cyan `#4cc9f0`, green `#7ee081`, red `#f87171`, purple `#c084fc`. Responsive breakpoints at 1240 px (two-column grids collapse), 980 px (sidebar becomes an off-canvas drawer with backdrop; topbar wraps), 680/520/440 px (denser stats, hidden "Recording" label, single-column stats). The Job Center's six stat tiles (`.stat-grid.jobs-stats`) are an exception: at 680 px and below they become a compact two-column grid (smaller padding, 18 px values) that also overrides the single-column `.stat-grid` rule below 440 px. The command palette adds a `@media (max-width: 1280px) and (min-width: 981px)` rule that makes its topbar trigger icon-only (36 px) and caps the selected-asset `<select>` at 220 px so the topbar title and actions do not collide on laptop widths; at 680 px and below the trigger is a 36 px icon-only button, the palette is compact, and the Workspace shortcut grid becomes one column. Verified with zero horizontal overflow at 390×844 on the ten earlier routes and on the Job Center, and again after the palette and shortcut panel at 390×844 and 1100×800.
- **Toast/notice language.** Results that are measurements are labelled as such; estimates, non-calibrated scores and synthetic-data caveats are surfaced next to the numbers, not hidden.
- **Build:** `tsc -b && vite build` with strict TypeScript (`noUnusedLocals`, `noUnusedParameters`). Tests use Vitest in a `node` environment for the pure helpers in `src/lib/`.

## 5. Storage layout

```text
data/
  audio/            originals, unchanged bytes, named <asset_id>.<original ext>
  derived/          every processed/pipeline/pipeline-trim output, <asset_id>.wav (PCM 24-bit)
  models/
    whisper/<size>/ downloaded faster-whisper model (model.bin, tokenizer files, …)
    yamnet/         yamnet.onnx, yamnet_class_map.csv, meta.json (source, SHA-256, installed_at)
  datasets/<id>/    audio/… + features_v1_mfcc<N>.npz cache (synthetic uses PCM 16-bit WAV)
  experiments/<id>/ model.joblib + config.json
  benchmarks/       reserved directory (benchmark rows are stored in SQLite)
  tmp/              in-progress uploads, dataset ZIPs, .part download files
  sonora.db         SQLite metadata, including the job queue/history (jobs, job_logs)
```

Background jobs add no folder: their queue, progress, logs and results live in `sonora.db`, and a job's output (a processed recording, a pipeline output asset, a training artifact) is stored by the same services and in the same folders as a synchronous run.

`SONORA_DATA_DIR` overrides the root (the test suite points it at a temp directory, which is why tests never see installed models and model-dependent calls return 409). All asset paths are stored relative to `data/` and resolved with containment checks against `data/` (or the dataset directory).

## 6. Database schema (`data/sonora.db`)

| Table | Key columns | Notes |
| --- | --- | --- |
| `assets` | `id` (12-hex), `name`, `original_name`, `path`, `media_type`, `format`, `encoding`, `sample_rate`, `channels`, `duration`, `num_samples`, `bit_depth`, `size_bytes`, `kind`, `parent_id`, `operation`, `created_at` | `kind` is `original`, `processed` or `pipeline`. `parent_id` links derived audio to its source. |
| `speech_runs` | `id`, `asset_id`, `model`, `language`, `language_probability`, `duration`, `segments_json`, `text`, `created_at` | Full segment/word data is kept. |
| `classification_runs` | `id`, `asset_id`, `model`, `results_json`, `created_at` | Stores top classes, timeline and the score caveat. |
| `datasets` | `id`, `name`, `description`, `source`, `path`, `manifest_json`, `item_count`, `label_count`, `created_at` | `source` is `synthetic` or `zip:<filename>`. |
| `experiments` | `id`, `name`, `dataset_id`, `config_json`, `results_json`, `artifact_path`, `status`, `created_at` | Config includes seed, splits, hyperparameters, manifest hash, software versions. |
| `pipelines` | `id`, `name`, `description`, `definition_json`, `created_at`, `updated_at` | Definitions are plain JSON: `{version: 1, nodes: [{id, type, label?, params}]}`. |
| `pipeline_runs` | `id`, `pipeline_id`, `asset_id`, `status`, `logs_json`, `output_asset_id`, `created_at` | `logs_json` also stores analysis outputs, error, node snapshot and versions. Runs are append-only. |
| `benchmarks` | `id`, `dataset_name`, `model_name`, `metrics_json`, `details_json`, `created_at` | Bosnian corpus evaluations. |
| `jobs` | `id` (12-hex), `type`, `title`, `params_json`, `status`, `progress`, `stage`, `result_json`, `error`, `dedupe_key`, `worker_id`, `run_token`, `attempts`, `cancel_requested`, `created_at`, `started_at`, `finished_at`, `heartbeat_at` | `status` is `pending`, `running`, `completed`, `failed` or `cancelled`; `progress` is 0–100. Indexes on `(status, created_at)` and `dedupe_key`. `dedupe_key` is the fingerprint of `(type, params)` checked against active rows; `run_token` identifies the attempt that currently owns the row (see 7.8). |
| `job_logs` | `id` (autoincrement), `job_id`, `ts`, `level`, `message` | Append-only execution log per job, capped at `JOB_LOG_LIMIT` (default 2000) lines; older lines are dropped. `id` is global so clients can poll incrementally with `after_id`. |
| `settings` | `key`, `value` | `retention_hours` and `job_workers` (worker count chosen at runtime; falls back to `SONORA_JOB_WORKERS` or the default of 2). |

Row-level helpers (`db()` context manager, `row_to_dict`, `json_loads`, `get_setting/set_setting`) keep routers free of SQL details.

## 7. Key data flows

### 7.1 Import → analysis
1. `POST /api/audio` streams the upload in 1 MB chunks to `data/tmp`, enforcing the size limit, then moves the untouched file into `data/audio/<id>.<ext>`. On any failure both partial and final files are removed.
2. `probe_audio` (libsndfile, then ffprobe; decoding as a last resort) fills metadata; a row with `kind='original'` is inserted.
3. The browser requests `/api/audio/{id}/waveform` (peak envelope) and `/api/audio/{id}/stats` (amplitude statistics); the asset's `stats` inside `GET /api/audio/{id}` are computed on demand from the decoded source.

### 7.2 Processing and trimming
- The Workspace "Trim to selection" and quick actions call `POST /api/audio/{id}/process` with one operation. The backend decodes the source, applies operations to an in-memory working copy, writes a **new** 24-bit WAV to `data/derived`, inserts a `processed` asset with `parent_id`, and returns step logs plus an original/processed comparison. The original file and row are never written.
- The Filters page applies chains the same way and shows the returned step log and level comparison.

### 7.3 Pipeline execution
1. The Pipeline Builder holds the current definition in component state (nodes with local ids, type, label, params). "Run" sends that definition as-is (saved or not) with the selected asset id; "Save" persists it to `pipelines`.
2. `pipeline_service.run_pipeline` loads the source once, then walks nodes in order:
   - Transform nodes call the shared `_apply_one` and log `before`/`after` summaries.
   - `segment` stores energy-VAD regions; `extract_features` stores the feature vector; `classify` runs YAMNet on the current working audio and stores top classes + caveat; `export` is a marker.
   - After every node the engine checks that samples are finite. The first failing node marks the run `failed`, records the error, marks remaining nodes `skipped`, and **no output file is written**.
3. On success the final buffer is written as a new `pipeline` asset; the run (logs, analysis, versions, node snapshot) is appended to `pipeline_runs`. Output file is also downloaded via `/api/audio/{id}/file?download=1`.

### 7.4 Speech transcription
`POST /api/speech/transcribe/{asset_id}` → check model directory (`data/models/whisper/<size>/model.bin`) → decode asset → mono float32, resampled to 16 kHz if needed, peak-normalised only if it exceeds 1.0 → lazy-load the model with `WhisperModel(..., device="cpu", compute_type="int8", local_files_only=True)` (one model kept resident; loading another clears the previous) → `transcribe(...)` → persist `speech_runs` → return text, segments, optional words and the log-probability caveat.

### 7.5 Classification
`POST /api/classification/classify/{asset_id}` → load YAMNet ONNX session lazily → mono 16 kHz → clip scores averaged over YAMNet's own frames → top-k → optional timeline windows → persist `classification_runs` → return scores with the "not calibrated" caveat. The model is checked before the asset is loaded, so a missing model always produces 409 (which the UI turns into an install prompt).

### 7.6 ML experiment
`POST /api/ml/experiments` → dataset manifest validated → features loaded from `features_v1_mfcc<N>.npz` or computed item by item (decode → resample to 22.05 kHz → 49-dim vector) and cached → per-class seeded permutation split (test, then validation, then train) → `Pipeline(StandardScaler, classifier)` fitted on train only → metrics on validation and held-out test → joblib artifact + config.json → row in `experiments`. Reproduction re-runs training from the stored config; prediction loads the artifact and scores one asset.

### 7.7 Bosnian evaluation
`/api/bosnian/evaluate` normalises both strings deterministically, aligns words and characters (Levenshtein backtrace), and returns WER/CER with S/D/I counts, alignment operations, and a diacritic-sensitivity note (what WER/CER would be if diacritics were folded). `/api/bosnian/benchmark` pools edits/reference units across segments before dividing, then stores the record.

### 7.8 Background jobs
The synchronous endpoints stay exactly as they are; the job engine is an additional path for the same operations.

1. **Create.** `POST /api/jobs` with `type` and `params` (see [API.md](API.md) section 10). The router validates and normalises the parameters (`schemas.py`, `routers/jobs.py::_prepare`), so a bad language code, blank experiment name, unknown node type or unknown asset is rejected immediately. `job_service.create_job` then fingerprints `(type, params)`: if an identical job is `pending` or `running` and `dedupe` is not `false`, it raises `DuplicateJob` (409 `job_duplicate`, naming the active job); otherwise the row is inserted as `pending` with stage `Queued` and the workers are notified.
2. **Claim.** A free worker calls `job_service.claim_next(worker_id)` inside `BEGIN IMMEDIATE`, so two workers can never take the same row and a worker never takes a second job of a type in `EXCLUSIVE_TYPES` (`transcribe`, `classify`, `train_experiment`) while one is running. Claiming sets `status=running`, a fresh `run_token`, increments `attempts`, records `started_at` and `heartbeat_at`. The worker logs `Worker <id> started the job (attempt N).`
3. **Run.** The handler registered in `job_engine.HANDLERS[type]` receives a `JobContext` and calls the same service function as the synchronous endpoint, passing `ctx.progress` and `ctx.should_cancel` where the service supports them (Whisper segments, YAMNet windows, training steps, batch steps, pipeline nodes). `ctx.progress(fraction, stage)` writes `progress` (0–100) and `stage`; `ctx.log(message, level)` appends to `job_logs`. Every write is guarded by the attempt's `run_token`, so a stale worker can never overwrite a newer attempt. `transcribe` and `classify` store the same run dict/runs as their synchronous counterparts; `batch_analysis` is new (1–100 recordings × 1–4 analyses, each step independent, failures collected per item) and `pipeline` returns the run result with `analysis.segments` capped at 1000 entries.
4. **Finish.** Success stores the handler's return value in `result_json`, sets `status=completed`, `progress=100`, `finished_at`, and logs `Job completed.` A user cancel (pending jobs are finished immediately as `cancelled` with stage `Cancelled before start`; running jobs get `cancel_requested=1`) is observed at the next checkpoint: the handler raises `JobCancelled`, progress reached so far is kept, no result or output is stored, and `stage=Cancelled` with the log line `Job cancelled by request.` Any other exception marks the job `failed`, keeps the progress reached, sets `stage=Failed`, stores the message in `error` and logs `Job failed: <message>`. A pipeline run whose status is not `completed` counts as a failure (`PipelineFailure`).
5. **Live updates.** The two SSE endpoints are server-side DB watchers, so every browser tab sees the same persisted state and no event can be lost between a write and a subscription. `GET /api/jobs/{id}/events` reads a progress snapshot every 0.35 s, emits `progress` only when it changed, emits `end` and closes once the job is terminal, and emits `error` if the job is deleted mid-stream. `GET /api/jobs/events` reads `{counts, workers, active}` every 0.75 s and emits `update` on change. Both send a keep-alive comment every 15 s and close after at most 1 hour (the client reconnects). Neither stream is gzipped, so each event leaves the server as soon as it is written. In the web app the global stream is opened once per tab by `state/jobsLive.ts` (sidebar badge + Job Center list refresh); the Job Center opens the per-job stream only for the selected, non-terminal job and otherwise falls back to polling `/progress` and `/logs?after_id=<last id>`. Clients that do not use SSE can always poll those two endpoints.
6. **Shutdown and recovery.** On a clean stop the engine sets `cancel_reason="shutdown"` for its running jobs, gives them `JOB_SHUTDOWN_GRACE_SECONDS` (default 6) to stop, and **requeues** any job interrupted that way back to `pending` (unless the user had already requested cancellation, which wins) so it runs again after the restart. A pending job is simply still `pending`. On an **unclean** stop the next start's `recover_on_startup()` marks previously-`running` jobs `failed` with stage `Interrupted` and an explanation, and does **not** run them again: the process may have died after a partial side effect (a written output file, a saved artifact). Pending jobs are left pending and are picked up. A running job whose cancel had been requested before the restart is finalised `cancelled`. A running job owned by a different, still-alive backend process with a fresh heartbeat is left alone.
7. **Watchdog.** Every `JOB_WATCHDOG_SECONDS` (default 5) the watchdog refreshes `heartbeat_at` for this engine's active jobs and marks any other `running` row whose heartbeat is older than `JOB_STALE_SECONDS` (default 45) as `failed` with stage `Worker lost`.
8. **History.** Finished jobs stay in the table with their logs and result payload; they can be deleted one at a time or all at once (`DELETE /api/jobs/finished`, which only touches terminal rows and reports how many active rows were skipped). Deleting a job deletes its row and log lines only; audio, derived assets and experiment artifacts produced by the job are not deleted.

## 8. Notable design decisions and trade-offs

- **Linear pipelines as plain JSON, engine independent of the editor.** The saved definition is the contract; the visual editor is one client. Tests run the engine directly.
- **Shared transform code** between ad-hoc processing and pipelines avoids two implementations of the same DSP.
- **Deterministic splits by class with `numpy.random.default_rng(seed)`** rather than `train_test_split`: every class is guaranteed to appear in test and validation when it has enough items, and reproduction is exact.
- **No automatic model downloads and lazy loading** keep startup fast and RAM low; optional runtimes are Python packages, weights are files under `data/models`.
- **Caching** on the server exists only for ML dataset features (keyed by dataset id and `n_mfcc`) and for the loaded model objects in memory. In the browser, hashed frontend assets (`assets/*`) are cached immutably while `index.html` is revalidated on every load; API responses carry no cache headers. Text responses of 700 bytes or more are gzipped on the way out (never SSE or audio), which costs a little CPU per request in exchange for much smaller JSON, JS and CSS payloads on localhost and slower disks.
- **Synchronous endpoints stay; heavy work can also run on the background engine.** Each operation keeps its plain request/response endpoint (simple, easy to script and test), and the same service function can be submitted as a job for progress, logs, cancellation and a persistent result. The background path is opt-in per action ("… in background" buttons in Speech Lab, Sound Classification, ML Experiments and Pipeline Builder; or `POST /api/jobs`). The cost is a second way to start the same work and a worker pool to keep consistent, which is why the job handlers contain no DSP/model logic of their own. Jobs never download models: a job that needs an uninstalled model fails with the service's normal 409 message.
- **Job crash policy: fail visibly, do not auto-retry.** A job interrupted by an unclean stop is marked `failed` / `Interrupted` on the next start instead of being re-run silently, because a crash can happen after a partial side effect. Only a graceful shutdown requeues the job it interrupted. This favours "no duplicate or half-applied results" over "finish automatically at all costs".
- **Bounded job resources.** Workers default to 2 and are capped at 8 (`JOB_WORKERS_MAX`); logs are capped per job (`JOB_LOG_LIMIT`, default 2000 lines, oldest dropped); a batch takes at most `JOB_BATCH_MAX_ASSETS` (default 100) recordings; a stored pipeline result keeps at most 1000 segments. One backend process is assumed: the engine is in-process, and the `worker_id` PID + heartbeat checks only protect against a second process touching the same rows, they are not a distributed queue.
- **Single-user localhost trust model**: IDs are random hex, paths are containment-checked, and the ZIP importer defends against zip-slip, but there is no authentication or rate limiting.

## 9. Where to extend what

| Task | Files |
| --- | --- |
| New DSP transform | `core/dsp.py` (+ `services/processing_service.py`, `services/pipeline_service.py` node sets, `components/processParams.tsx`, `pages/PipelineBuilder.tsx` palette, tests) |
| New pipeline analysis node | `services/pipeline_service.py` (`ANALYSIS_NODE_TYPES`, `run_pipeline` loop), schema/meta in frontend |
| New API route | router in `routers/`, service function, Pydantic model in `schemas.py`, typed client in `frontend/src/api/` |
| New metric/curve | `services/ml_service.py` (`_metrics`), charts in `components/charts.tsx` |
| New storage table | `db.py` `SCHEMA`, then a service and router |
| New command-palette action or shortcut | `components/CommandPalette.tsx` (pages come from `NAV` in `nav.ts`; add actions to the action list and wire them in `Layout.tsx`'s `CommandPalette` props), scoring in `lib/command.ts` + `command.test.ts`, key handling in `pages/Workspace.tsx` + `lib/transport.ts` |
| Page names, tab title, skip link or focus handling | `nav.ts` (`routeLabel`), `components/Layout.tsx`, `App.tsx`, `styles.css` (`.skip-link`, `.page:focus`) |
| Retry semantics or the Retry button | `routers/jobs.py` (`retry_job`, `_retry_request`, `_RETRY_REQUEST_MODELS`), `lib/jobs.ts` (`jobRetryLabel`), `api/client.ts` (`retryJob`), `pages/JobCenter.tsx` (`retrySelected`) |
| Mute button or the M key | `pages/Workspace.tsx`, `lib/transport.ts` (`mutedToggle`), the shortcut rows and note in the same page component |
| New background job type | `services/job_service.py` (`JOB_TYPES`), `services/job_engine.py` (`HANDLERS` entry using `JobContext.progress/log/check_cancelled`), `schemas.py` + `routers/jobs.py` (`_prepare` and the request union), frontend `api/types.ts` (`JobType`), `lib/jobs.ts` (`JOB_TYPE_OPTIONS`), `pages/JobCenter.tsx` (`NewJobForm`, `JobResult`), tests in `tests/test_jobs.py`, docs in `API.md` section 10 |
