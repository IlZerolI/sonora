# Contributing to SONORA

Thanks for helping improve SONORA. This guide explains how the code is organised, the conventions it follows, and how to add things without breaking the promises the project makes: real DSP, honest labels, local-first processing, and never overwriting originals.

## 1. Ground rules

1. **No fake results.** Never return placeholder, mocked or hand-typed metrics, waveforms, classifications or transcripts for real inputs. If something is unavailable (model missing, runtime missing, out of scope), return a clear error or a labelled estimate — as the existing code does with 409 “not installed”, `is_reference_based`, and the YAMNet score note.
2. **Local-first.** Audio must never leave the machine. The only network calls allowed are explicit, user-initiated model downloads, and they must show an approximate size before downloading. Do not add telemetry, analytics, CDNs, external fonts or automatic update checks.
3. **Preserve originals.** User uploads in `data/audio/` are immutable. Anything derived is written as a new file (`data/derived/` or a dataset/experiment folder) with a new id.
4. **No secrets in the source tree.** No API keys, tokens, passwords or personal paths. Configuration belongs in environment variables or settings, never in committed files.
5. **Maths is documented.** Any new DSP or metric needs a formula and parameters documented in [DSP_METHODS.md](DSP_METHODS.md) or [ML_MODELS.md](ML_MODELS.md), plus a test with a known-property signal.
6. **Do not commit** `data/`, `frontend/dist/`, `.venv/`, `node_modules/`, `*.log` or `.env*` (already in `.gitignore`). Model weights are never checked in.

## 2. Development setup

```powershell
cd C:\path\to\SONORA
# backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
.\.venv\Scripts\python.exe -m pip install -r backend\requirements-optional.txt   # only if you work on Speech/Classification
# frontend (terminal 1)
cd frontend; npm ci; npm run dev        # http://127.0.0.1:5173, proxies /api to 127.0.0.1:8000
# backend (terminal 2)
cd backend; ..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Vite's dev server proxies `/api` to `127.0.0.1:8000`; the backend serves `frontend/dist` only if it existed when `app.main` was imported, so after `npm run build` restart the backend (or use `start.ps1 -Rebuild`). Keep the root `.gitignore` as-is: `.venv/`, `node_modules/`, `frontend/dist/`, `data/`, `*.log` and `.env*` must never be committed. Run the checks in section 5 before opening a pull request; the GitHub Actions workflow (`.github/workflows/ci.yml`) runs the same pytest, Vitest and build steps on every push and pull request.

## 3. Code conventions

### Backend (Python 3.11+, tested on 3.13)
- **`app/core/dsp.py` is pure.** NumPy/SciPy only; no FastAPI, no database, no file I/O. Inputs are `float32` arrays shaped `(samples, channels)` (use `dsp.as_2d`), 1.0 = full scale. Return plain arrays/dicts.
- **`app/core/audio_io.py`** is the only place that probes, decodes or writes audio files.
- **Services** (`app/services/*_service.py`) own business logic, database rows and file paths. Reuse across features: the pipeline engine calls `processing_service._apply_one`, and dataset training, the `extract_features` node and prediction all call `dsp.extract_feature_vector`.
- **Routers** are thin: parse/validate the request, call one service function, return its dict. Request bodies live in `app/schemas.py` as Pydantic v2 models; query parameters go in the router signature with `Query(...)` bounds.
- **Background jobs** live in `app/services/job_service.py` (the only place that reads or writes the `jobs` and `job_logs` tables) and `app/services/job_engine.py` (worker threads, watchdog, `HANDLERS`). A handler calls the same service function as the synchronous endpoint and reports progress, logs and cancellation through its `JobContext`; never put DSP or model logic in a handler, and never run job SQL outside `job_service.py`. Heavy operations are synchronous by default and opt-in as jobs (see 4.7).
- **Errors:** raise `BadRequest` (400), `NotFound` (404), `ModelUnavailable` (409), `PipelineFailure` (400), `JobConflict` (409, cancelling a finished job or deleting an active one) or `DuplicateJob` (409, an identical job is already pending or running; a subclass of `JobConflict` that adds `extra={"job_id": …}`) from `app/errors.py`. Messages must tell the user what went wrong and what to do next, in plain language. `main.py` maps them to `{"detail", "code"}`.
- **Timestamps** come from `db.utcnow()`; ids are `uuid.uuid4().hex[:12]`.
- **Paths:** resolve every user-derived or database path against `config.DATA_DIR` (or the dataset folder) and check containment; never trust a path from a request or a ZIP entry.
- Use `from __future__ import annotations`, type hints on public functions, and short docstrings explaining the method or the caveat. Existing code avoids ORM and global state other than the lazy model caches (`_LOADED`, `_SESSION`), the job engine singleton (`job_engine.engine`) and lock objects.

### Frontend (React 18 + TypeScript strict + Vite)
- Function components with hooks; pages live in `src/pages/`, reusable pieces in `src/components/`, pure helpers in `src/lib/`.
- All HTTP goes through `src/api/client.ts` (`api.*` methods, typed in `src/api/types.ts`). Pages load data with `useAsync(loader, deps, enabled)` and show explicit loading/error/empty states.
- Global state (selected asset, asset list, toasts, system info) is in `src/state/AppContext.tsx`; keep page-local state local.
- Styling is one hand-written `src/styles.css` using CSS custom properties for colours, spacing and radii. Match the existing dark workstation look; use existing utility classes (`panel`, `btn`, `stat-grid`, `chip`, `field` …) before adding new CSS. Keep layouts working down to 390 px wide (check the 980 px and 520 px breakpoints).
- Put numeric formatting in `src/lib/format.ts` and colour selection in `src/lib/color.ts` instead of duplicating `toFixed` logic in pages. Units and caveats belong next to the numbers, not only in tooltips: label estimates, uncalibrated scores, synthetic datasets and out-of-domain predictions.
- `tsc -b` is strict with `noUnusedLocals` and `noUnusedParameters`; the build fails on unused code.
- Icons are `lucide-react`; charts are custom SVG/HTML in `src/components/charts.tsx`; waveform and spectrogram are canvas components.
- Delete/uninstall prompts and result summaries live in `src/lib/library.ts` so every page words them the same way; keep new helpers there (or in another `src/lib/` module) with tests. Destructive buttons ask with the native `window.confirm` first, and 409 `resource_in_use` responses are shown inline (`.inline-error`, `role="alert"`), not as a generic failure.
- Vitest's default environment is `node` (pure helpers). A component test that needs the DOM opts in per file with `// @vitest-environment jsdom` as its first line, imports `@testing-library/jest-dom/vitest` explicitly and calls `cleanup` in `afterEach` (see `src/components/ui.test.tsx`).

## 4. How to add things

### 4.1 A new DSP transform / pipeline node
1. Implement the pure function in `backend/app/core/dsp.py` with explicit units and parameter validation (`ValueError` for bad input).
2. Add a branch in `processing_service._apply_one` (parameter defaults, validation, mapping `ValueError`/`TypeError` to `BadRequest`).
3. Add the op name to `TRANSFORM_NODE_TYPES` in `pipeline_service.py` if it should be a pipeline node; the pipeline engine reuses `_apply_one` automatically.
4. Add parameter controls on the frontend: `components/processParams.tsx` (Filters page) and the node palette/params in `pages/PipelineBuilder.tsx`.
5. Document parameters and formulas in `DSP_METHODS.md` (section 5 table) and add a pytest case with a property that can be checked (residual energy in the stop band, RMS drop, zero crossing count, exact sample count after trim, …).

### 4.2 A new analysis node
Add the type to `ANALYSIS_NODE_TYPES` in `pipeline_service.py`, handle it in `run_pipeline` (fill `analysis[...]`, set a clear `entry["message"]`), describe it in `API.md` section 9 and the palette in `PipelineBuilder.tsx`, and test it through `test_api.py::test_pipeline_success_failure_and_save_reload` or a new test.

### 4.3 A new endpoint
1. Pydantic request model in `schemas.py` (or router-local for simple bodies) with bounds.
2. Service function with the logic.
3. Thin router function in the matching `routers/*.py`; use `status_code=201` for creations and `FileResponse` for files.
4. Typed method and response types in `frontend/src/api/`.
5. Tests: happy path, invalid input (400 with a clear `detail`), missing id (404), model missing (409) where relevant. If the resource can be deleted, test the refusal paths too (409 `resource_in_use` via `ResourceInUse`, with the blocking ids in `extra`) — `backend/tests/test_delete.py` is the template.
6. Update `API.md` (table, parameters, response shape, endpoint index) and the docs map if needed.

### 4.4 A new ML model or metric
- Models: add to `_build_model` in `ml_service.py`, the `ExperimentRequest.model_type` literal (or relax it to `str` with service-side validation), and `MLExperiments.tsx`. Validate hyperparameters with explicit `BadRequest` messages.
- Metrics: extend `_metrics`; every aggregated metric needs per-class where it makes sense, and undefined cases (one-class split, absent class) must return `None` plus a note rather than a fabricated 0. Document the definition and caveat in `ML_MODELS.md` section 3.4 and show it with its meaning in the UI.
- Any change to the feature vector must bump the cache key (`features_v1_…` in `dataset_features`) and be documented in `ML_MODELS.md` section 3.1.

### 4.5 A new model download (careful)
Downloads must be explicit and user-triggered from Settings. Show the approximate size in the UI before the download, allow only known sources via HTTPS, check the resulting file (size sanity, and SHA-256 recorded in `meta.json` where the source is trusted), remove partial files on failure, and document the licence and source in `ML_MODELS.md` and `PRIVACY.md`. Never auto-download at startup and never pass user audio to a third party.

### 4.6 A new page / route
Add the page under `src/pages/`, register it in `src/nav.ts` (sidebar groups: Workbench / Intelligence / System) and the route switch in `App.tsx`. Make sure it fits the 390 px layout (no fixed-width tables; use wrap-friendly grids) and shows honest empty/error states.

### 4.7 A new background job type

Background jobs are in-process worker threads that claim rows from the `jobs` table. Adding a type means teaching the engine about it and telling the user at creation time what is wrong with their request:

1. **Type name** — add it to `JOB_TYPES` in `job_service.py`.
2. **Handler** — write `_handle_<name>(ctx: JobContext) -> dict` in `job_engine.py` and register it in the `HANDLERS.update({...})` block. Read `ctx.params`, call the existing service function, and pass `progress=ctx.progress`, `should_cancel=ctx.should_cancel` (or call `ctx.check_cancelled()` between work units). Report with `ctx.progress(fraction_0_to_1, "Short stage")` and `ctx.log("message")`. Return a JSON-serialisable result, kept bounded (large series belong in their own table or folder, summarised in the result). Raise an exception with a clear message to fail the job; do not catch and swallow errors.
3. **Params model** — add a `…JobParams` model and a `…JobRequest` (`type: Literal["<name>"]`, `params`, `dedupe: bool = True`) to the `JobCreateRequest` discriminated union in `schemas.py`.
4. **Validation at creation** — add a branch to `_prepare` in `routers/jobs.py` that validates against the existing services (unknown asset → 404), normalises the params that are stored and fingerprinted for duplicate detection, and returns a readable job title.
5. **Frontend** — add the type to `JobType` (`api/types.ts`) and `JOB_TYPE_OPTIONS` (`lib/jobs.ts`), add its fields and submit label to `NewJobForm` and a result view to `JobResult` in `pages/JobCenter.tsx`, and optionally a "… in background" button on the tool page that calls `api.createJob` and `openJobCenter(job.id)`.
6. **Tests** — in `backend/tests/test_jobs.py`: success, failure (error + log + progress kept), cancellation at a checkpoint, request validation, and duplicate detection on the normalised params. Monkeypatch the service function or register a throwaway handler to avoid needing real models.
7. **Docs** — `API.md` section 10 (type list, request body, parameter rules) and `ARCHITECTURE.md` section 7.8 if the execution model changes.

## 5. Tests and checks before you finish

```powershell
cd backend;  ..\.venv\Scripts\python.exe -m pytest -q          # 78 tests
cd ..\frontend; npm test; npm run build                          # 112 tests, tsc -b + vite build

# end-to-end (after the frontend build above; first time only: npm ci and npx playwright install chromium)
cd ..\e2e; npm ci; npm test                                       # 9 Playwright tests, ~25 s
```

- Backend tests run against a temporary `SONORA_DATA_DIR` and must not depend on your installed models or real data.
- Frontend tests: pure helpers in `src/lib/` get a Vitest test whenever they are added or changed; React behaviour that is testable without a browser (copy fallback, toast timers, the error boundary) gets a `jsdom` component test. Keep the default environment `node`.
- For UI changes, run the app and walk the affected page in a browser at desktop width and at 390×844. Check the browser console for errors and the network tab for failed requests. Add or adjust a Playwright spec in `e2e/tests/` when the change touches a flow the suite already covers (deletion, the Job Center failure/retry/delete path, the mobile drawer and overflow, shell navigation, the command palette, the skip link). The suite starts its own backend on port 8137 with a throwaway data directory under `%TEMP%`; it never touches `data/`. `SONORA_E2E_URL` points it at an already running server instead (no wipe, no teardown).
- Use `start.ps1 -NoBrowser -Port 8011` if port 8000 is taken.

Update documentation in the same change:

| Change | Docs to update |
| --- | --- |
| DSP / transform | `DSP_METHODS.md` |
| Model, feature vector, metric | `ML_MODELS.md`; `PRIVACY.md` if any network call changes |
| Dataset generation or import rules | `DATASETS.md` |
| Endpoint or request/response field | `API.md`, `ARCHITECTURE.md` if flows change |
| Background job type or job execution rules | `API.md` section 10, `ARCHITECTURE.md` section 7.8, `TESTING.md` if counts change |
| Delete/uninstall behaviour or a new `resource_in_use` rule | `API.md` section 1 (error table and deletion rules) and the resource's section, `ARCHITECTURE.md` section 3, `README.md` (if user-visible), `TESTING.md` counts |
| A new or changed Playwright flow | `TESTING.md` section 1.3 (spec table, test count, last result), `README.md` verification snapshot, `CHANGELOG.md` |
| Storage layout, DB schema, new folder | `ARCHITECTURE.md`, `PRIVACY.md` |
| Test counts, commands or observed results | `TESTING.md`, and the verification snapshot in `README.md` |
| Anything user-visible | `README.md` |

## 6. Style and hygiene checklist

- [ ] No secrets, personal paths or tokens; no `.env` committed.
- [ ] No fabricated numbers in code, tests, docs or UI copy; estimates and uncalibrated scores are labelled where they are shown.
- [ ] New/changed maths has a formula in the docs and a property test.
- [ ] Errors name the problem and the next action; they use the `SonoraError` subclasses.
- [ ] Files written by a request are new files; originals untouched. Paths containment-checked.
- [ ] Slow new work can run as a background job with progress and cancellation checkpoints (4.7), and the job never downloads a model or deletes anything.
- [ ] `pytest`, `npm test`, `npm run build` all pass, and `npm test` in `e2e/` passes when the change touches something the Playwright suite covers (rebuild the frontend first).
- [ ] Responsive check at 390 px and desktop; no console errors.
- [ ] Docs updated as in the table above.

## 7. Licence

SONORA is released under the [MIT License](LICENSE). By contributing, you agree that your contributions are licensed under the same terms.
