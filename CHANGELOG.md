# Changelog

All notable changes to SONORA are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [semantic versioning](https://semver.org/) for the application version reported by `/api/health` and shown in the UI. While the project is in `0.x`, minor releases may change or remove behaviour.

## [Unreleased]

Nothing yet.

## [0.1.0] - 2026-12-31

First public state of the project: a local-first audio intelligence and signal-processing workstation for Windows (FastAPI backend, React + TypeScript frontend, SQLite, NumPy/SciPy DSP, optional local Whisper and YAMNet runtimes).

### Added

- **Audio workspace.** Upload (multipart, streamed to disk, size limit), probe/decode with libsndfile and optional FFmpeg, waveform peak envelope, byte-range streaming, download, a library of originals and derived recordings, non-destructive filter/trim/gain processing chains that write new 24-bit WAV files, and keyboard transport with in/out marks and loop.
- **DSP analysis.** Signal statistics, FFT spectrum with peaks, spectral features (centroid, bandwidth, rolloff, flatness, flux, zero-crossing rate, MFCC statistics), activity segments, STFT spectrograms on linear/log/mel axes, IIR (Butterworth SOS) and windowed-sinc FIR filter design with response plots, and experimental spectral-gating noise reduction.
- **Speech Lab.** Local Whisper transcription through faster-whisper (tiny/base/small installed on demand from Settings), segment and optional word timings, and Bosnian transcript evaluation (normalisation, WER/CER with alignment, diacritic sensitivity, corpus benchmarks).
- **Sound Classification.** YAMNet (AudioSet, 521 classes) through ONNX Runtime, installed on demand, with clip scores and a timeline of per-window top classes.
- **ML Experiments.** Synthetic tone/noise datasets (48 items by default) and ZIP dataset import with manifest validation, 49-dimensional acoustic feature vectors, seeded per-class splits, logistic regression / random forest / RBF-SVM training, split-aware metrics, confusion matrix, ROC and precision–recall curves, artifact download, reproduction from the stored config, and prediction on any recording.
- **Pipeline Builder.** Linear node chains mixing transforms (filter, gain, normalize, fade, trim, resample, channels, noise reduce) and analysis nodes (segment, extract features, classify, export), saved pipelines, per-node logs and downloadable output WAV.
- **Background job engine and Job Center.** In-process worker pool with a persistent SQLite queue and execution logs; five job types (`transcribe`, `classify`, `train_experiment`, `batch_analysis`, `pipeline`); live progress over Server-Sent Events; cancel, retry (a fresh job from the stored settings), worker-slot control, state and type filters, free-text search, deep links, crash and restart recovery, and graceful-shutdown requeue.
- **In-app deletion and model removal.** `DELETE /api/audio/{id}` deletes a recording with every derived version and the transcripts/classification runs attached to them; `DELETE /api/ml/datasets/{id}` deletes a dataset once no experiment references it and no training job is using it; `DELETE /api/ml/experiments/{id}` deletes an experiment and its artifact; `DELETE /api/speech/models/{size}` and `DELETE /api/classification/models` remove downloaded model files while keeping saved runs. Refusals use HTTP 409 with `code: "resource_in_use"` and name the blocking jobs or experiments. The UI adds **Delete recording** in the Workspace header, a trash button on each library row, **Delete dataset**, **Delete experiment**, and **Remove** on installed model cards; all ask for confirmation first and show refusals inline.
- **Interface.** Dark technical UI with a command palette (Ctrl/⌘+K) for pages, actions, recordings and jobs, a Job Center, Settings (models, storage usage, retention preference, cleanup of old derived outputs, runtime and FFmpeg status), a mobile drawer layout working down to 390 px, a skip link, route titles, focus handling and an error boundary with recovery buttons.
- **Tests.** 78 pytest tests (DSP, Bosnian evaluation, ML, HTTP API, job engine, deletion), 112 Vitest tests (pure helpers in `src/lib/` plus `jsdom` component tests for the copy button, toast timers and the error boundary), and a committed Playwright end-to-end suite in `e2e/` (9 tests: deletion flows, Job Center failure/retry/delete, mobile drawer and horizontal overflow, shell navigation, command palette and skip link). The end-to-end suite drives the built app against a throwaway data directory and removes it on teardown.
- **CI and repository hygiene.** GitHub Actions workflow (`.github/workflows/ci.yml`) with `backend` (pytest on Windows, core requirements only), `frontend` (Vitest and production build) and `e2e` (Playwright on Ubuntu with Chromium), read-only token permissions, per-ref concurrency cancellation and Playwright result upload on failure; monthly Dependabot updates for pip, both npm packages and GitHub Actions; MIT licence; project documentation (`README.md`, `ARCHITECTURE.md`, `DSP_METHODS.md`, `ML_MODELS.md`, `DATASETS.md`, `API.md`, `PRIVACY.md`, `TESTING.md`, `CONTRIBUTING.md`, this changelog).
- **Windows launcher.** `start.ps1` (with `start.bat`) creates the virtual environment, installs dependencies, builds the frontend, starts the server and opens the browser; `-WithModels`, `-Rebuild`, `-Port` and `-NoBrowser` options.

### Known limitations at this release

- No authentication; the server binds to `127.0.0.1` and is meant for a single user on a local machine.
- Optional Whisper and YAMNet runtimes/models are not installed by default, and no test downloads them automatically.
- ML accuracy numbers from the bundled synthetic datasets are a pipeline sanity check, not a claim about real-world audio; YAMNet scores are uncalibrated AudioSet sigmoids; Whisper's `avg_logprob` is not an accuracy measure.
- Individual speech/classification runs, pipeline-run history and Bosnian benchmarks cannot be deleted from the UI; datasets that experiments still reference cannot be deleted until those experiments are removed.
- The GitHub Actions workflow has not been executed on GitHub yet (no remote configured at the time of writing); all results in `TESTING.md` were observed locally on Windows.
- Playback quality was not evaluated by ear, and there is no GPU inference path.

<!-- No comparison/release links yet: the repository has no public remote or release tags. Add them here once one exists. -->