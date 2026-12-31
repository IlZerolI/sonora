# SONORA — Audio Intelligence Workstation

SONORA is a local-first audio intelligence and signal-processing workstation for Windows. It combines a real DSP engine (analysis, spectrograms, filters, non-destructive processing), local speech transcription (Whisper via faster-whisper), local sound-event classification (YAMNet via ONNX Runtime), Bosnian transcript evaluation (WER/CER), a reproducible classical-ML lab, a visual pipeline builder, and an in-process background job engine with a Job Center in one dark technical UI.

Everything runs on your machine. Audio is never uploaded to a third party, no telemetry is sent, and AI models are downloaded only when you explicitly press **Install** in Settings.

> **Status:** v0.1.0 plus the background job engine — functional end to end and covered by automated DSP/API/ML/job/frontend tests plus scripted headless-browser workflow checks. It is a single-user localhost tool: there is no login and no hardening for public exposure. See **Known limitations**.

---

## Screenshots

Every screenshot is a real capture of the built app running locally on the bundled 8-second test recording and a temporary copy of the workspace data (so the job ids and times are sample data, not fixtures).

| Workspace with the shortcut panel (`?`) | Job Center: a failed job with **Retry** |
| --- | --- |
| ![Workspace: waveform, transport controls, mute button and the ten-row keyboard shortcut panel](docs/screenshots/workspace.png) | ![Job Center: a failed training job selected with the Retry button, queue stats and execution log](docs/screenshots/job-center.png) |

| Command palette (Ctrl/⌘+K) | Phone layout (390 px wide) |
| --- | --- |
| ![Command palette listing pages, actions and recent jobs, with the Home/End footer hint](docs/screenshots/command-palette.png) | ![Job Center on a 390 px wide phone screen](docs/screenshots/mobile.png) |

---

## Quick start (Windows 11)

### One command

```powershell
cd C:\path\to\SONORA      # the folder where you cloned or unpacked the project
.\start.ps1
```

On first run the script creates `.venv`, installs `backend\requirements.txt`, installs frontend packages with `npm ci`, builds `frontend\dist`, starts the API on <http://127.0.0.1:8000> and opens your browser. Later runs only start the server. You can also double-click `start.bat` (it forwards its arguments to `start.ps1`).

| Option | Effect |
| --- | --- |
| `-WithModels` | Also installs `backend\requirements-optional.txt` (faster-whisper, onnxruntime). Model weights are still downloaded from **Settings → Models**. |
| `-Rebuild` | Forces a fresh `npm run build` of the frontend. |
| `-Port 8010` | Serves on another port. |
| `-NoBrowser` | Does not open the browser. |

If the port is already occupied by a running SONORA instance, the script detects it through `/api/health` and just opens the browser.

### Manual start

```powershell
# from the project root
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
.\.venv\Scripts\python.exe -m pip install -r backend\requirements-optional.txt   # optional: Speech Lab + YAMNet runtimes

cd frontend
npm ci
npm run build
cd ..

cd backend
..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Open <http://127.0.0.1:8000>. The API docs are at <http://127.0.0.1:8000/docs> (Swagger UI) and <http://127.0.0.1:8000/redoc>.

Notes:

- Build the frontend **before** starting the backend, or restart the backend after the first build. FastAPI mounts `frontend/dist` at `/` only when `dist/index.html` exists at import time.
- For frontend development run `npm run dev` in `frontend/` (Vite on <http://127.0.0.1:5173>, proxying `/api` to `127.0.0.1:8000`).
- **FFmpeg** on `PATH` is optional: WAV/FLAC/OGG/AIFF are decoded with libsndfile, MP3/M4A/AAC need FFmpeg (Settings shows whether it was found).

### Requirements

- Windows 10/11 (scripts are PowerShell 5.1 compatible), Python 3.11+ (developed and tested on 3.13.14), Node.js 20+ with npm (tested with Node 24 / npm 11).
- No GPU. Speech (int8 Whisper) and YAMNet run on CPU.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `SONORA_DATA_DIR` | `<project>\data` | Where all audio, models, datasets, experiments and the SQLite database live. Tests use a temporary directory. |
| `SONORA_MAX_UPLOAD_MB` | `200` | Maximum audio import size. |
| `SONORA_JOB_WORKERS` | `2` | Default number of background job worker threads (1–8). A worker count saved from the Job Center (`job_workers` setting) takes precedence. |
| `SONORA_JOB_STALE_SECONDS` | `45` | A `running` job owned by another (dead) process is marked failed once its heartbeat is older than this. |
| `SONORA_JOB_SHUTDOWN_GRACE_SECONDS` | `6` | How long a clean shutdown waits for running jobs to stop before returning them to the queue. |
| `SONORA_JOB_LOG_LIMIT` | `2000` | Maximum execution-log lines kept per job (oldest lines are dropped). |
| `SONORA_JOB_BATCH_MAX_ASSETS` | `100` | Maximum number of recordings in one `batch_analysis` job. |
| `SONORA_JOB_WATCHDOG_SECONDS` | `5` | How often the job watchdog refreshes heartbeats and looks for lost workers. |

---

## What you can do

| Area | Highlights |
| --- | --- |
| **Workspace** | Import audio (or drop it on the player), waveform with selection, zoom, pan and seek, playback, drag-to-trim, quick gain/normalize/resample, library with originals and derived recordings. **Keyboard transport:** Space play/pause, ←/→ nudge the playhead (Shift jumps 5 s; finer when zoomed in), Home/End, I/O set or move in/out marks (a single mark stays pending until the other key closes the region, Esc cancels), L loop, **M** mute/unmute (or the speaker button beside the volume slider; unmuting restores the previous level), +/−/0 zoom, ? opens the shortcut cheat-sheet. Keys are ignored while you type in a field or use the palette. |
| **Command palette** | Press **Ctrl/⌘+K** or click **Jump to…** in the topbar. With an empty query it lists every page, quick actions (Import audio…, New job…, Refresh library) and your recent jobs; typing searches pages, actions, recordings and the job history together, highlights the match and ranks the best hit first. Enter runs the highlighted row, Esc closes, and the palette never takes focus away permanently. |
| **Signal Analysis** | Peak/RMS/crest/DC/clipping/silence statistics, SNR (reference-based or explicitly labelled estimate), FFT spectrum with peaks, spectral features (centroid, bandwidth, 85% rolloff, flatness, flux, zero-crossing rate, MFCC statistics) and energy-based activity segments. |
| **Spectrogram** | STFT spectrogram on linear, log or mel frequency axes; dB, magnitude or power units; configurable FFT size, hop, window, mel bands, frequency range, dynamic range. |
| **Filters & Processing** | Design IIR Butterworth (SOS) or windowed-sinc FIR low/high/band-pass, band-stop or notch filters with zero-phase option; view frequency response; apply filters and chains (gain, normalize, fade, trim, resample, channels, noise reduce) to produce a new 24-bit WAV while the source stays untouched. |
| **Speech Lab** | Local Whisper transcription (tiny/base/small, installed on demand), segment/word timings, and **Bosnian evaluation**: text normalisation, WER/CER with alignment, diacritic sensitivity, corpus benchmarks. **Transcribe in background** sends the same transcription to the Job Center. |
| **Sound Classification** | YAMNet AudioSet (521 classes) with mean clip scores and a timeline (per-window top classes). **Classify in background** queues the same classification as a job. |
| **ML Experiments** | Create synthetic datasets or import ZIP datasets, train logistic regression / random forest / RBF-SVM on 49-dimensional acoustic features, inspect split-aware metrics, confusion matrix, ROC/PR curves, reproduce with the same seed, predict on any recording. **Train in background** queues the same experiment as a job. |
| **Pipeline Builder** | Chain transform nodes (filter, gain, normalize, fade, trim, resample, channels, noise reduce) and analysis nodes (segment, extract features, classify, export). Save pipelines, run on the selected recording, read per-node logs, download the output WAV. **Run in background** queues the current editor definition (saved or not) as a job. |
| **Job Center** | Background processing on a persistent worker pool: transcription, sound classification, ML training, **batch audio analysis** (1–100 recordings × stats / spectrum / features / activity segments, each step independent) and pipeline runs. Every job has an id, status (queued, running, completed, failed, cancelled), live progress and stage, execution log, timings, error message and result. Cancel queued or running jobs, delete finished ones individually or all at once, **retry a finished job** with one click (**Retry** for failed or cancelled jobs, **Run again** for completed ones — it queues a fresh job with the same settings), adjust worker slots (1–8), filter by state or type, **search the history** by title, id, type, stage or error text (combined with the state and type filters; the server does the matching, case-insensitively for letters like “Š”; press **/** to jump to the search box), and reopen a job from a link (`#/jobs?job=<id>`). Each row shows a compact age (“55m ago”, “2d ago”, then a short date) with the exact finish time on hover. History and logs live in SQLite and survive restarts. While jobs are queued or running, a live count badge appears on Job Center in the sidebar from any page; the list refreshes the moment the queue changes through a shared event stream and only falls back to a slow safety-net poll when idle. |
| **Datasets** | Synthetic tone/noise generator and ZIP importer with manifest validation. |
| **Settings** | Installed models and install buttons with download sizes, storage usage, runtime/FFmpeg status, retention preference, cleanup of old derived outputs, counts of everything stored. |

Your originals are never overwritten: every processing, trim, filter chain, pipeline run, ML training artifact and pipeline output is written as a new file (processed audio as 24-bit PCM WAV in `data\derived`).

---

## Project layout

```text
SONORA/
  start.ps1, start.bat        Windows launcher and setup script
  backend/
    app/
      main.py                 FastAPI app, CORS, error mapping, SPA mount
      config.py               Paths, limits, environment overrides
      db.py                   SQLite schema and helpers
      schemas.py              Pydantic request models
      errors.py               Domain errors -> HTTP status/code
      core/
        dsp.py                Pure NumPy/SciPy DSP engine (no I/O, no HTTP)
        audio_io.py           Probe/decode (libsndfile + FFmpeg), WAV writing, envelopes
      services/               Business logic: audio, processing, analysis, speech,
                              classification, bosnian, ml, pipeline, and the job
                              engine (job_service.py = job tables, job_engine.py =
                              worker threads, watchdog, handlers)
      routers/                system, audio, analysis, speech, classification,
                              bosnian, ml, pipelines, jobs
    tests/                    pytest suite (72 tests, incl. tests/test_jobs.py)
    requirements.txt          Pinned core dependencies
    requirements-optional.txt Pinned optional model runtimes
  frontend/
    src/
      pages/                  One component per workspace screen (incl. JobCenter.tsx)
      components/             Layout, CommandPalette, waveform/spectrogram canvases, charts, UI primitives
      lib/                    Formatting, colour, waveform math, job helpers, palette ranking,
                              keyboard-transport state, route helpers (+ vitest tests)
      api/                    Typed fetch client and response types
      state/                  App context (assets, selection, toasts, system info) and the
                              shared job event stream (jobsLive.ts)
      styles.css              Full dark workstation theme, responsive down to 390 px
    dist/                     Production build (generated, git-ignored)
  data/                       Runtime data (git-ignored): audio/, derived/, models/,
                              datasets/, experiments/, benchmarks/, tmp/, sonora.db
  README.md ARCHITECTURE.md DSP_METHODS.md ML_MODELS.md DATASETS.md API.md
  PRIVACY.md TESTING.md CONTRIBUTING.md LICENSE
  docs/screenshots/           README screenshots (real captures of the built app)
  .github/workflows/ci.yml    GitHub Actions: pytest, Vitest and production build
```

## Documentation map

- [ARCHITECTURE.md](ARCHITECTURE.md) — components, data flow, storage layout, database schema, design decisions.
- [DSP_METHODS.md](DSP_METHODS.md) — every analysis and processing algorithm with parameters, defaults and formulas.
- [ML_MODELS.md](ML_MODELS.md) — all models: Whisper, YAMNet, the scikit-learn lab, feature vector, metrics, provenance, licences.
- [DATASETS.md](DATASETS.md) — synthetic generator, ZIP import rules, limits, manifest format.
- [API.md](API.md) — complete REST reference with examples.
- [PRIVACY.md](PRIVACY.md) — what stays local, the only network requests, retention and cleanup.
- [TESTING.md](TESTING.md) — how to run tests and the actual verification results.
- [CONTRIBUTING.md](CONTRIBUTING.md) — conventions, how to add a node/model/endpoint, how to run checks.
- [LICENSE](LICENSE) — MIT licence for the code; third-party models keep their own (see ML_MODELS.md).

## Optional models (downloaded only on request)

| Model | Runtime | Approx. download | Installed size here | Notes |
| --- | --- | --- | --- | --- |
| whisper-tiny | faster-whisper (CTranslate2, CPU int8) | ~75 MB | 74.6 MB | Fastest; lowest accuracy. |
| whisper-base | faster-whisper | ~145 MB | not installed | Moderate CPU cost. |
| whisper-small | faster-whisper | ~484 MB | not installed | Better accuracy, slower on CPU. |
| YAMNet | ONNX Runtime (CPU) | ~16 MB | 15.3 MB | 521 AudioSet classes, see `ML_MODELS.md`. |

Install buttons live in **Settings → Models** (and in Speech Lab / Sound Classification when a model is missing). Nothing is downloaded at startup, and installed models can be removed by deleting the matching folder under `data\models`.

---

## Known limitations (honest list)

- **The ML accuracy numbers shown by default come from synthetic tone/noise data.** 100% test accuracy on such a dataset only proves the training, splitting and evaluation pipeline works; it says nothing about real-world audio. The held-out splits are also tiny (e.g. 8 test samples), so no confidence intervals are reported and none should be inferred.
- **YAMNet scores are not calibrated probabilities.** They are AudioSet sigmoid outputs for 521 trained classes; rare or regional sounds may be absent or mislabelled. AudioSet labels are CC BY 4.0 (see `ML_MODELS.md`).
- **Whisper's `avg_logprob` is not a confidence or accuracy measure.** Bosnian is not a dedicated Whisper training language, and WER/CER are only as meaningful as the human reference they are compared against. The bundled Bosnian example is a micro test, not a corpus.
- **Spectral noise reduction is experimental.** It is a magnitude mask with a hard gain floor; it reduces steady noise but can remove quiet detail and introduce "musical noise".
- **Predicting with a trained ML model on unrelated audio is out of domain.** Scores from `predict_proba` are not automatically calibrated.
- **No authentication.** The server binds to `127.0.0.1` and CORS is limited to localhost origins, but anyone with access to the machine can use it. Do not expose the port to a network.
- **Not everything can be deleted from the UI.** Saved pipelines can be deleted, old derived audio can be cleaned up, and finished background jobs can be deleted individually or in bulk from the Job Center. Datasets, experiments, speech/classification runs, individual recordings and installed models have no delete endpoint yet (files and rows would have to be removed by hand). Deleting a finished job removes only its history row and logs, not the audio, derived file or experiment artifact it produced.
- **Retention is a preference, not a scheduler.** Cleanup runs only when you press the button, and it only ever removes derived (processed/pipeline) assets older than the cutoff. Originals, datasets, experiments and models are never touched.
- **Pipelines are linear chains.** No branching, merging, loops or parallel branches. The `export` node is a marker in the log; on success the final working buffer is always written as a new 24-bit PCM WAV after the last node. A failed run writes no output.
- **Long recordings are bounded on purpose.** Single-spectrum analysis uses at most 4,000,000 samples; YAMNet scores the first 30 s of a clip and builds a timeline for at most 300 s; spectrogram requests may silently raise the hop length (reported as `hop_adjusted`) to stay inside a memory budget.
- **Synchronous endpoints are unchanged.** Transcription, YAMNet inference, training, pipeline runs and the original analysis calls still run inside the HTTP request and block until done, with no progress or cancellation; the background path is opt-in through the "… in background" buttons, the Job Center or `POST /api/jobs`.
- **Background jobs are in-process and deliberately bounded.** 2 worker threads by default (1–8, set with the Job Center stepper or `SONORA_JOB_WORKERS`). Transcription, classification and training each run at most one job at a time (they use process-wide models and are CPU-bound); pipelines and batch analysis share the rest of the pool. A job interrupted by a **clean** shutdown is queued to run again after the restart. A job that was running during a **crash or hard kill** is marked `failed` (`Interrupted`) on the next start and is **not** re-run automatically, because the process may have died after a partial side effect such as a written output or artifact; pending jobs do resume. Logs keep the newest 2000 lines per job, a batch is capped at 100 recordings, a stored pipeline result keeps at most 1000 activity segments, and a single backend process is assumed (no cross-process queue). Jobs never download models: a job that needs an uninstalled model fails with the usual "not installed" message. Cancellation is cooperative and takes effect at the next checkpoint (Whisper segment, YAMNet window, training step, batch step, pipeline node). Retrying a finished job queues a **new** job with the same stored settings, so the whole job runs again from the start; it does not continue from where the old one stopped and the original job stays in the history.
- **Browser checks are not a committed E2E suite.** UI flows were verified with scripted headless Chromium runs kept outside the repository; the repository's own automated tests are the 72 pytest tests and 87 vitest tests. Playback was not judged by ear.
- **CPU only, Windows-focused scripts.** macOS/Linux can run the manual commands but have no launcher script.
- **At most one Whisper model is kept in memory**, and the first request after a restart pays the model load time.

## Verification snapshot

- Backend: **72 passed, 2 warnings** (`pytest -q`, 28.59 s), including 23 tests for the job engine in `tests/test_jobs.py` (among them free-text job search and three tests for retrying jobs) and 2 for gzip compression / static cache headers in `tests/test_api.py`.
- Frontend: **87 passed** in 7 files (`vitest run`, 1.07 s); `tsc -b` clean; production build succeeds in 3.87 s with one lazily loaded chunk per page (entry JS 199.28 kB / 64.06 kB gzip, Job Center chunk 43.61 kB / 13.29 kB gzip, Workspace chunk 39.80 kB / 12.11 kB gzip, CSS 56.27 kB / 11.43 kB gzip; before the split the single bundle was 451.51 kB / 129.67 kB gzip). The entry and stylesheet grew in the fourth pass because the command palette lives in the app shell, and slightly again in the fifth pass for the skip link, Retry and Mute buttons.
- Live checks: the 10 earlier routes and their flows were verified in the v0.1.0 pass (see [TESTING.md](TESTING.md)). For this milestone the four tool pages that gained a background button (Speech Lab, Sound Classification, ML Experiments, Pipeline Builder) and the new **Job Center** (`#/jobs`) were re-checked in the built app against the real backend on a temporary copy of `data/`, with zero console errors and zero failed requests. The job engine was exercised end to end through the live API (all five job types completed, duplicate rejection, cancelling queued and running jobs, a forced failure, a hard-kill + restart recovery) and in the browser (Job Center cancel flow, duplicate error, running a pipeline job from the form and from Pipeline Builder, worker resize 2 → 3 → 2, hash deep links, tabs and type filter, delete / clear finished, and the 390×844 mobile layout). A later UI and speed pass re-measured both ends on the built app: responses are gzipped (for example `/api/jobs?limit=50` 4,407 B → 1,387 B on the wire), hashed frontend assets are cached immutably, `/api/system` went from 66 ms to 39.7 ms (p50), the first load of `#/jobs` decodes 231 kB of JavaScript instead of 451 kB, idle polling dropped from 8 calls per 6 s to a 2-call safety-net every 8 s, and the phone stat grid is 2 columns. A third pass audited all 11 routes (0 console errors, 0 failed requests, 0 horizontal overflow at 1440×1000 and 390×844; page-data endpoints 5–35 ms p50) and added Job Center search plus relative row timestamps, re-checked in the built app. A fourth pass added the global command palette (Ctrl/⌘+K: pages, actions, recordings, jobs, plus a `#/jobs?new=1` deep link for the New job form) and the Workspace keyboard transport with a `?` cheat-sheet; both were verified in the built app at 1440×1000, 1100×800 and 390×844 with 0 console errors, 0 failed requests and 0 horizontal overflow, and the temporary QA copy was left untouched (6 jobs, 26 assets). One defect found in that pass (zoom keys applied twice while the waveform canvas had focus) was fixed and re-verified. A fifth pass (50 self-assigned goals: shell accessibility — skip link, focus on route change, tab titles, drawer ARIA, Escape and focus restore — palette Home/End, a Job Center Retry button backed by `POST /api/jobs/{job_id}/retry`, a Workspace Mute button and M key, `/` to jump to the job search, icon-button and form-field audits, docs and a verification sweep) was verified the same way: desktop 14/14, mobile 6/6 and palette 16/16 scripted steps, 0 console errors, 0 failed requests and 0 horizontal overflow at 390×844; the retry job the browser run created was deleted in the same run, leaving the QA copy at 26 assets and 6 jobs. The crash-screen announcement and the timer cleanups are code-checked only. Details and actual values are in [TESTING.md](TESTING.md). GitHub Actions runs the same checks on every push and pull request (`.github/workflows/ci.yml`): pytest in a clean Python 3.13 environment without the optional model runtimes (verified locally: 72 passed in 33.34 s), and Vitest plus the production build on Node 22.

---

## License

[MIT](LICENSE) © 2026 Zero. You can use, modify and redistribute SONORA, including commercially, as long as the copyright and permission notice is kept in copies. Model weights are not part of this repository and keep their own licences (see [ML_MODELS.md](ML_MODELS.md)).