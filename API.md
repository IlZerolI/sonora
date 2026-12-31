# SONORA API Reference

Base URL: `http://127.0.0.1:8000` (the port can be changed with `start.ps1 -Port`). All endpoints are under `/api` except the built frontend at `/`. Interactive docs: **`/docs`** (Swagger UI) and **`/redoc`**; the OpenAPI schema is at `/openapi.json`.

- JSON in, JSON out (`Content-Type: application/json`), except uploads (`multipart/form-data`) and audio streaming/`FileResponse` endpoints.
- **Compression:** text responses (JSON, JavaScript, CSS, HTML, text, XML, SVG) of at least 700 bytes are sent with `Content-Encoding: gzip` and `Vary: Accept-Encoding` when the client sends `Accept-Encoding: gzip`; otherwise they are sent as-is. Small bodies (for example `/api/jobs/stats`), the SSE streams (`/api/jobs/events`, `/api/jobs/{job_id}/events`) and audio files / byte-range responses are never compressed, so live events arrive immediately. Every HTTP client decodes gzip transparently; `curl` needs `--compressed` to see the decoded body.
- **Caching:** API responses carry no `Cache-Control` and should not be cached. The built frontend is different: hashed files under `/assets/` are served with `Cache-Control: public, max-age=31536000, immutable`, while `/` (`index.html`) is `no-cache` so a rebuilt app is picked up on the next load.
- No authentication. The server binds to `127.0.0.1` and CORS only allows `http(s)://localhost` / `http(s)://127.0.0.1` origins (any port, no credentials). Do not expose it to a network.
- Asset ids, run ids, dataset ids, experiment ids, pipeline ids and benchmark ids are 12 lowercase hex characters. Timestamps are ISO-8601 UTC strings.
- Heavy work — transcription, classification, training, batch analysis and pipeline runs — can run inside the request through the synchronous endpoints, or in the background through `/api/jobs` (section 10) on the Job Center's worker pool. Both paths call the same service functions and store the same kind of result.
- The examples use the built-in English test asset, source `speech_test_en`; replace ids with your own.

---

## 1. Errors

Errors return a JSON body with `detail` (human-readable, names the concrete problem and next action) and, except for validation errors, `code`:

```json
{ "detail": "YAMNet model is not installed. Open Settings > Models and press Install (~16 MB).", "code": "model_unavailable" }
```

| HTTP | `code` | Raised when |
| --- | --- | --- |
| 400 | `bad_request` | Invalid operation parameters, malformed pipeline, wrong upload type, dataset/ZIP rule violation, unsupported transcript pair, non-completed experiment reproduction |
| 400 | `invalid_input` | A `ValueError` escapes a service (for example an invalid window name) |
| 400 | `pipeline_failed` | Reserved for pipeline failures surfaced as a domain error; individual node failures are reported inside the run result with HTTP 200 (see Pipelines) |
| 404 | `not_found` | Unknown asset, pipeline, speech run, dataset, experiment, or a file missing on disk |
| 409 | `model_unavailable` | Required optional runtime/model is not installed, or inference failed at runtime |
| 409 | `job_conflict` | Cancelling a job that already finished, deleting a job that is still pending or running, or retrying a job that is still pending or running |
| 409 | `job_duplicate` | `POST /api/jobs` with `dedupe` enabled while an identical job is pending or running, or a retry whose identical job is still active; the message names the existing job id |
| 409 | `resource_in_use` | A delete or uninstall was refused because the resource is still in use: an active job references the recording (or one of its derived versions) or the dataset, a dataset is still referenced by experiments, or a file/folder could not be removed from disk |
| 422 | — | FastAPI/Pydantic request validation (standard `{"detail": [...]}` body, no `code`) |

A 409 `resource_in_use` body can carry extra keys next to `detail` and `code`: `job_ids` (active jobs that block a recording or dataset delete), `experiment_ids` and `experiment_count` (experiments that still use a dataset), or `failed_asset_id` (a recording whose file could not be removed; the error message names it and the delete can be retried after the file is released).

**Deletion rules in one place:**

- Deleting is permanent; there is no trash. The UI asks for confirmation first.
- **Recordings** cascade: deleting a recording also deletes every version derived from it (processed audio, pipeline outputs — anything whose `parent_id` chain leads back to it) and the speech and classification runs attached to any of those recordings. Job history and pipeline-run history are kept (they are history, not data). The delete is refused with 409 while a queued or running job of a recording-referencing type (`transcribe`, `classify`, `batch_analysis`, `pipeline`) references any recording in that tree.
- **Datasets** are refused with 409 while any experiment references them, or while a `train_experiment` job is queued or running for them. Delete the experiments first.
- **Experiments** can always be deleted (completed or failed); the artifact folder goes with the record. Reproduced experiments and the dataset are not touched.
- **Models** are removed from disk; the in-memory copy is dropped, and saved transcripts / classification runs are kept. Uninstalling something that is not installed is 404.
- **Pipelines** and finished **jobs** keep their existing delete endpoints. Speech/classification runs, pipeline runs and benchmarks have no individual delete endpoint.

Note: `GET /api/bosnian/benchmarks/{id}` raises a 400 (`bad_request`) when the id is unknown, and `GET /api/ml/experiments/{id}/artifact` returns 400 if the artifact file is missing.

---

## 2. System

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | `{"status":"ok","app":"SONORA","version":"0.1.0","local_first":true}` |
| GET | `/api/system` | Full status: privacy notes, storage paths and per-folder usage in MB, limits (`max_upload_mb`, `allowed_extensions`, `derived_retention_hours`), FFmpeg/FFprobe availability and paths, counts (`assets`, `originals`, `derived`, `datasets`, `experiments`, `pipelines`, `pipeline_runs`, `speech_runs`, `classification_runs`, `benchmarks`, `jobs` (all job rows) and `jobs_active` (pending + running)), model status for speech and classification, and `python.executable` |
| GET | `/api/overview` | Small dashboard payload: counts (assets, datasets, experiments, pipelines, benchmarks, `jobs`, `jobs_active`) and the 5 most recent experiments |
| POST | `/api/maintenance/retention` | Body `{"hours": <0–8760>}`. Stores the preference. **Nothing is deleted automatically**; the value is returned with `retention_hours` |
| POST | `/api/maintenance/cleanup-derived` | Body `{"max_age_hours": <0.01–8760>}`. Deletes derived (`processed` / `pipeline`) assets whose creation time is older than the cutoff: removes their files and rows. Returns `{"removed", "freed_bytes", "note"}`. Originals, datasets, experiments, models and runs are never touched |

---

## 3. Audio assets

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/audio?kind=&limit=` | List assets, newest first. `kind`: `original`, `processed`, `pipeline` (omit for all). `limit` 1–1000, default 200. Returns `{items, count}`. Each item has `id, name, original_name, path, media_type, format, encoding, sample_rate, channels, duration, num_samples, bit_depth, size_bytes, kind, parent_id, operation, created_at, url, download_url` |
| POST | `/api/audio` | Multipart upload, field `file`. **201** with the new asset. The original bytes are stored unchanged in `data/audio/<id>.<ext>` |
| GET | `/api/audio/{id}?include_stats=true` | Asset metadata; `include_stats=true` (default) adds amplitude `stats` computed from the decoded source |
| GET | `/api/audio/{id}/file?download=false` | Streams the stored audio (`audio/wav`, `audio/mpeg`, …). `download=1` sets a `Content-Disposition` attachment named `<name><ext>`. Supports range requests through Starlette's `FileResponse` |
| GET | `/api/audio/{id}/waveform?buckets=1600` | Peak envelope for the waveform view. `buckets` 32–8000 (default 1600). Returns `asset_id, sample_rate, duration, channels_count`, `buckets, num_samples` and `channels`: one entry per channel with `min`, `max` and `rms` arrays of length `buckets` (clamped down to the sample count for very short files) |
| GET | `/api/audio/{id}/download-info` | `{download_url, media_type, note}` |
| POST | `/api/audio/{id}/process` | Apply an operation chain to a **copy**; returns the new derived asset, per-step logs and a comparison (see below) |
| DELETE | `/api/audio/{id}` | Permanently deletes the recording, every version derived from it and the speech/classification runs attached to them. 404 for an unknown id; 409 `resource_in_use` while an active job uses any recording in the tree or a file cannot be removed. Returns `{deleted: true, id, name, deleted_asset_ids, assets_deleted, speech_runs_deleted, classification_runs_deleted, freed_bytes, files_missing, note}`. Files are removed before the database rows, so a failed delete leaves the records intact |

`DELETE /api/audio/{id}` example response:

```json
{
  "deleted": true, "id": "60cbbb8555e7", "name": "take-1",
  "deleted_asset_ids": ["60cbbb8555e7", "a1b2c3d4e5f6"],
  "assets_deleted": 2, "speech_runs_deleted": 1, "classification_runs_deleted": 0,
  "freed_bytes": 480000, "files_missing": 0,
  "note": "Audio files and the transcripts/classification results attached to them were removed."
}
```

### 3.1 Upload rules
Accepted extensions: `.wav, .mp3, .flac, .ogg, .m4a, .aac, .aif, .aiff`. Maximum size: `SONORA_MAX_UPLOAD_MB` (default 200 MB). The upload is streamed to `data/tmp` in 1 MB chunks, rejected as soon as it exceeds the limit, then moved to `data/audio/`. A file whose container cannot be probed or decoded is rejected with 400 and both temp and final files are removed. The original file is never rewritten.

### 3.2 `POST /api/audio/{id}/process`

```json
{
  "name": "Denoised (optional name)",
  "operations": [
    { "op": "filter", "params": { "family": "iir", "type": "highpass", "cutoff_hz": 80, "order": 4, "zero_phase": true } },
    { "op": "normalize", "params": { "target_dbfs": -1.0 } },
    { "op": "fade", "params": { "fade_in_s": 0.02, "fade_out_s": 0.05 } }
  ]
}
```

`operations` needs at least one item; unknown ops and invalid parameters return 400 naming the failing step. The response:

```json
{
  "source_asset_id": "…",
  "asset": { "id": "…", "kind": "processed", "operation": "filter -> normalize -> fade", "sample_rate": 16000, "encoding": "PCM_24", "…": "…" },
  "steps": [
    { "index": 0, "op": "filter", "params": { "…": "…" }, "ok": true, "input_sample_rate": 16000,
      "sample_rate": 0, "channels": 0, "num_samples": 0, "duration": 0.0, "peak": 0.0, "peak_dbfs": 0.0, "rms": 0.0, "rms_dbfs": 0.0 }
  ],
  "comparison": {
    "original": { "sample_rate": 0, "channels": 0, "num_samples": 0, "duration": 0.0, "peak": 0.0, "peak_dbfs": 0.0, "rms": 0.0, "rms_dbfs": 0.0 },
    "processed": { "…": "…" },
    "delta": { "peak_dbfs": 0.0, "rms_dbfs": 0.0, "duration": 0.0, "sample_rate": 0.0, "channels": 0.0, "num_samples": 0.0 },
    "original_asset_id": "…", "processed_asset_id": "…"
  },
  "note": "A new WAV file was written; the original recording was not modified."
}
```

(Numeric fields above are zeroed placeholders showing the shape only; real values are computed from your audio.)

**Operations and parameters** (defaults in parentheses):

| `op` | `params` |
| --- | --- |
| `gain` | `gain_db` (0). No limiter; float values may exceed full scale, so normalise afterwards if needed |
| `normalize` | `target_dbfs` (−1.0; −60…0). Scales absolute peak. Silent input is rejected |
| `fade` | `fade_in_s` (0), `fade_out_s` (0). Raised-cosine. Sum cannot exceed duration |
| `trim` | `start_s` (0), `end_s` (optional, default end). Sample-accurate `[round(start·fs), round(end·fs))` |
| `resample` | `target_sample_rate` (16000; 4000–192000). Polyphase rational resampling |
| `channels` | `mode` (`mono`): `mono` or `stereo` |
| `filter` | `FilterSpec` fields: `family` (`iir`), `type` (`lowpass`), `cutoff_hz` (1000), `cutoff_low_hz` (300), `cutoff_high_hz` (3400), `order` (null → IIR 4, FIR 101), `q` (8, notch), `zero_phase` (true), `window` (`hamming`; FIR: hamming, hann, blackman, kaiser) |
| `noise_reduce` | `noise_start_s` (0), `noise_end_s` (0.3), `reduction_db` (12; 0–60), `sensitivity` (1.5; > 0), `n_fft` (1024), `hop_length` (256). Experimental spectral gating; the region is assumed to contain noise only |

See [DSP_METHODS.md](DSP_METHODS.md) sections 4–5 for the exact maths.

---

## 4. Analysis

All under `/api/audio/{asset_id}` and read-only (they decode the asset in memory; nothing is written).

| Method | Path | Parameters (defaults) | Returns |
| --- | --- | --- | --- |
| GET | `/stats` | `noise_start_s`, `noise_end_s` (optional, both ≥ 0) | Amplitude statistics on the mono mix and per channel: peak/RMS (linear and dBFS), crest factor, DC, clipping count, P95−P10 dynamic range, silence intervals and ratio, and SNR. With a noise region, `method = "noise_reference_region"`, `is_reference_based = true`; without, the quietest-frame estimate with `method = "estimated_from_quietest_frames"`, `is_reference_based = false` |
| GET | `/spectrum` | `n_fft` (optional; 256–262144, auto `max(4096, next_pow2(n))` capped at 2²¹), `window` (`hann`), `log_freq` (false), `points` (1200; 64–4000) | `freqs, magnitude, magnitude_db, peaks` (up to 6 with frequency, magnitude, dB), `n_fft, window, frequency_resolution_hz, log_freq, points, truncated, truncated_note, unit` |
| GET | `/spectrogram` | `n_fft` (2048; even 32–32768), `hop_length` (512; 1–16384), `window` (`hann`), `scale` (`mel`; one of mel, log, linear), `representation` (`db`; one of db, magnitude, power), `n_mels` (96; 8–256), `fmin` (0), `fmax` (Nyquist), `width` (1000; 16–4000), `height` (320; 16–2000), `dynamic_range_db` (80; 10–160) | `data` as `[frequency][time]`, `freqs, times, vmin, vmax, unit, scale, representation`, `frequency_resolution_hz, time_resolution_s, window_duration_s, frames, bins, display_shape`, plus `requested_hop_length, effective_hop_length, hop_adjusted, hop_note, duration, sample_rate`. Time pooling uses mean power, frequency pooling max power |
| GET | `/features` | `n_fft` (2048; even 256–16384), `hop_length` (512; 32…`n_fft`), `window` (`hann`), `n_mels` (64; 8–256), `n_mfcc` (20; 8–64) | `frames, bins, parameters`, `spectral` (centroid_hz, bandwidth_hz, rolloff85_hz, flatness, flux — each mean/std/min/max), `zero_crossing_rate`, `centroid_series` and `flatness_series` (≤ 160 points), `mfcc` (`[{index, mean, std}]`), `units` |
| GET | `/segments` | `threshold_dbfs` (−40; −100…0), `min_silence_s` (0.2; 0–10), `min_segment_s` (0.1; 0–10) | Energy-based activity regions: `segments` (`[{start, end, duration}]`), `count, method = "energy_vad_20ms_frames"`, parameters |
| POST | `/filter-response` | Body: `FilterSpec` fields plus `n_points` (400; 32–2000) | Frequency response computed at the asset's sample rate without touching audio: `freqs, magnitude_db, phase_rad`, `spec` (normalised design description), `coefficients` (`b` or `sos`), `asset_id, sample_rate`. Zero-phase designs report `abs(H)²` and zero phase |

Example: `GET /api/audio/{id}/stats?noise_start_s=0&noise_end_s=0.5`.

---

## 5. Speech Lab (`/api/speech`)

| Method | Path | Body / params | Description |
| --- | --- | --- | --- |
| GET | `/status` | — | Runtime and model status: `id, name, provider, backend_installed, backend_version, runtime_version, license, source, installed, models[]` (per size: `id, size_mb_approx, params, note, installed, installed_size_mb, download_estimate_mb, path`), `languages, notes` |
| POST | `/models/{size}/install` | `size` = tiny, base or small | Runs faster-whisper's `download_model` into `data/models/whisper/<size>`. Blocks until done (tens of seconds to minutes). 409 when the faster-whisper runtime is not installed. Returns the updated status |
| DELETE | `/models/{size}` | `size` = tiny, base or small | Removes `data/models/whisper/<size>` and drops the in-memory model. 400 for an unknown size, 404 when it is not installed, 409 `resource_in_use` if the files cannot be removed. Saved transcripts are kept. Returns `{uninstalled: true, size, freed_mb, status}` |
| POST | `/transcribe/{asset_id}` | Body optional: `{ "model_size": "tiny", "language": null, "beam_size": 5, "word_timestamps": false }` | 409 if the model size is not installed; 400 for a recording under 0.1 s; 400 if `model_size` is not tiny/base/small. Returns the saved run |
| GET | `/runs?asset_id=&limit=30` | — | Run summaries (segments stripped), newest first |
| GET | `/runs/{run_id}` | — | Full run including `segments` (with `words` when requested) and `confidence_note` |

Transcription response:

```json
{
  "id": "…", "asset_id": "…", "model": "faster-whisper/tiny", "model_size": "tiny", "device": "cpu", "compute_type": "int8",
  "language": "en", "language_probability": 0.98, "language_probability_note": "Model-provided language identification score; not an accuracy metric.",
  "duration": 8.0, "duration_after_vad": 8.0,
  "segments": [
    { "index": 0, "id": 0, "start": 0.0, "end": 2.1, "text": "Hello.", "avg_logprob": -0.31, "no_speech_prob": 0.02, "compression_ratio": 1.1 }
  ],
  "text": "Hello. …",
  "confidence_note": "avg_logprob is Whisper's average log-probability for a segment. It is not a calibrated confidence or a measured word accuracy.",
  "created_at": "…"
}
```

---

## 6. Sound Classification (`/api/classification`)

| Method | Path | Body / params | Description |
| --- | --- | --- | --- |
| GET | `/status` | — | YAMNet status: `id, name, provider, runtime_installed, runtime_version, installed, files_ok, model_path, size_mb_approx, installed_size_mb, labels_count, license, source, upstream, meta, notes` |
| POST | `/models/install` | — | Downloads `yamnet.onnx` + `yamnet_class_map.csv` into `data/models/yamnet/` and writes `meta.json` with SHA-256 digests. 409 if onnxruntime is missing. Returns status |
| DELETE | `/models` | — | Removes `data/models/yamnet` (an incomplete download can be removed too) and forgets the in-memory session. 404 when it is not installed, 409 `resource_in_use` if the files cannot be removed. Saved classification runs are kept. Returns `{uninstalled: true, freed_mb, status}` |
| POST | `/classify/{asset_id}` | Body optional: `{ "top_k": 5, "timeline": true, "window_s": 0.975, "hop_s": 0.48 }` — ranges: `top_k` 1–12, `window_s` 0.1–10, `hop_s` 0.05–10 | 409 before touching the asset if the model is missing; 400 if the runtime fails on the model. Persists a run. Returns the run result |
| GET | `/runs?asset_id=&limit=20` | — | Saved runs, newest first |

Classification response (clip + timeline):

```json
{
  "model": "YAMNet (AudioSet, 521 classes) via ONNX Runtime", "model_id": "yamnet-onnx", "model_version": "yamnet v1 ONNX export (audiomagic/yamnet-onnx)",
  "license": "Apache-2.0; AudioSet labels CC BY 4.0",
  "top": [ { "index": 0, "mid": "/m/09x0r", "label": "Speech", "score": 0.941 } ],
  "timeline": [ { "start": 0.0, "end": 0.975, "top": { "index": 0, "mid": "/m/09x0r", "label": "Speech", "score": 0.93 }, "alternatives": [ "…two more…" ] } ],
  "frames_analyzed": 9, "model_frames": 9, "duration": 8.0, "duration_analyzed_s": 8.0,
  "clip_truncated": false, "timeline_truncated": false, "window_s": 0.975, "hop_s": 0.48,
  "score_note": "Scores are AudioSet sigmoid outputs in [0, 1] for 521 trained classes. They are multi-label model scores, not calibrated probabilities or a guarantee that the class is present.",
  "runtime": { "provider": "CPUExecutionProvider", "onnxruntime": "1.32.0" }
}
```

The saved run adds `id`, `asset_id` and `created_at` to the fields above. Saved run summaries (`GET /api/classification/runs`) expose `id, asset_id, model, created_at, top, score_note, frame_count` (`frame_count` = number of timeline windows). Scores are **not calibrated probabilities**.

---

## 7. Bosnian evaluation (`/api/bosnian`)

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| POST | `/normalize` | `{ "text": "…", "standard": true, "fold_diacritics": false }` | `{input, normalized, rules}` |
| POST | `/evaluate` | `{ "reference": "…", "hypothesis": "…", "normalization": "standard", "fold_diacritics": false }` | Word and character error rates with alignments (below) |
| POST | `/benchmark` | `{ "dataset_name": "unspecified", "model_name": "unspecified", "normalization": "standard", "fold_diacritics": false, "segments": [ { "id": null, "reference": "…", "hypothesis": "…", "condition": null, "accent": null, "duration_s": null } ] }` — at least one segment | Pooled corpus evaluation, saved and returned with `id`, `metrics`, `details`, `created_at` |
| GET | `/benchmarks?limit=50` | — | `{items, count}` (newest first, summaries) |
| GET | `/benchmarks/{benchmark_id}` | — | One record. **400 `bad_request`** if the id does not exist |
| GET | `/rules` | — | Human-readable statement of the normalisation steps, WER/CER definitions, corpus pooling and the reference-based interpretation |

Evaluation response:

```json
{
  "normalization": { "standard": true, "fold_diacritics": false, "rules": "NFC, lowercase, curly->straight apostrophes, punctuation->space, whitespace collapse, diacritics preserved" },
  "reference_normalized": "čuo sam šum rijeke i pjesmu ptica",
  "hypothesis_normalized": "cuo sam sum rijeke i pjesmu ptica",
  "wer": { "value": 0.2857, "percent": 28.57, "substitutions": 2, "deletions": 0, "insertions": 0, "edits": 2,
           "reference_units": 7, "hypothesis_units": 7, "reference_empty": false,
           "operations": { "total": 7, "truncated": false, "items": [ { "op": "replace", "ref": "čuo", "hyp": "cuo" } ] } },
  "cer": { "value": 0.0741, "percent": 7.41, "substitutions": 2, "deletions": 0, "insertions": 0, "edits": 2,
           "reference_units": 27, "hypothesis_units": 27, "reference_empty": false, "operations": { "…": "…" } },
  "diacritic_sensitivity": { "note": "Metrics with diacritics folded to ASCII-friendly forms, for error analysis only.", "wer_percent": 0.0, "cer_percent": 0.0 }
}
```

- WER is over normalised word tokens; CER is over normalised characters **with spaces removed**. Both use exact Levenshtein alignment with backtrace (operations trimmed to 250 words / 500 characters; pairs over ~25 million alignment cells are rejected with 400).
- `diacritic_sensitivity` is `null` when `fold_diacritics` is already true. With `normalization: "none"` only whitespace is collapsed.
- An empty reference in `/evaluate` returns 400. In `/benchmark`, any segment with an empty reference returns 400 naming the segment.
- Corpus WER/CER in `/benchmark` pool edits and reference units across segments (never average percentages); results include `corpus`, `by_condition` (pooled per `condition` value) and per-segment rows.

---

## 8. ML lab (`/api/ml`)

| Method | Path | Body / params | Returns |
| --- | --- | --- | --- |
| GET | `/datasets` | — | `{items, count}` — dataset summaries |
| POST | `/datasets/synthetic` | `{ "name": "…", "description": "", "source": "synthetic", "samples_per_class": 24, "seed": 1337 }` (`samples_per_class` 8–200) | **201** with the dataset including `items`. See [DATASETS.md](DATASETS.md) |
| POST | `/datasets/import` | Multipart: `file` (ZIP, required), `name` (optional), `description` (optional) | **201** with the dataset. 400 for every ZIP rule violation |
| GET | `/datasets/{dataset_id}` | — | Dataset detail with `items` (manifest) |
| DELETE | `/datasets/{dataset_id}` | — | Deletes the dataset folder (audio, manifest, cached features) and its record. 409 `resource_in_use` while any experiment references it (`experiment_ids`, `experiment_count`) or a `train_experiment` job is active (`job_ids`); 404 for an unknown id. Returns `{deleted: true, id, name, files_removed, freed_bytes, note}` |
| GET | `/experiments?dataset_id=&limit=100` | `limit` 1–500 | `{items, count}` |
| POST | `/experiments` | Body below | **201** with the completed experiment |
| GET | `/experiments/{experiment_id}` | — | Experiment including `config` and `results` |
| DELETE | `/experiments/{experiment_id}` | — | Deletes the experiment record and its artifact folder (completed or failed). Other experiments and the dataset are not touched; 409 `resource_in_use` if the folder cannot be removed. Returns `{deleted: true, id, name, freed_bytes, note}`; the artifact endpoint then returns 404 |
| POST | `/experiments/{experiment_id}/reproduce` | — | **201** with a new experiment trained from the stored config (`config.reproduced_from` links back). 400 if the original is not completed |
| GET | `/experiments/{experiment_id}/artifact` | — | `model.joblib` as a download |
| POST | `/experiments/{experiment_id}/predict/{asset_id}` | — | `{experiment_id, asset_id, predicted_label, scores: [{label, score}], feature_dimension, note}` |

`POST /api/ml/experiments` body:

```json
{
  "name": "Tone baseline",
  "dataset_id": "…",
  "model_type": "logistic_regression",
  "test_size": 0.2,
  "validation_size": 0.2,
  "random_state": 42,
  "n_mfcc": 20,
  "hyperparameters": { "C": 1.0 }
}
```

- `model_type`: `logistic_regression` (`C`), `random_forest` (`n_estimators` 10–1000, `max_depth` 1–50 or null), `svm_rbf` (`C`, `gamma` > 0 / `"scale"` / `"auto"`).
- `test_size`, `validation_size`: each > 0 and < 0.5 in the schema; the service additionally requires 0.05–0.4 and a sum ≤ 0.8. `n_mfcc` 13–40. Every class needs at least 3 items.
- Response `results` contains `labels, feature_dimension, dataset_items, per_class_counts, splits` (per split: total and per-class counts), `train` (`accuracy, n_samples, note`), `validation` and `test` metric blocks, `test_is_held_out`, `software_versions, notes`. A metric block contains `accuracy, balanced_accuracy, macro_precision, macro_recall, macro_f1, weighted_precision, weighted_recall, weighted_f1, per_class[], confusion_matrix, labels, n_samples, roc_auc_ovr_macro, pr_auc_macro, roc_curves[], pr_curves[], notes[]`. See [ML_MODELS.md](ML_MODELS.md) for metric definitions and caveats.
- A failed fit is recorded as a `failed` experiment row and returns 400 with `Experiment failed: …`.

---

## 9. Pipelines (`/api/pipelines`)

| Method | Path | Body / params | Returns |
| --- | --- | --- | --- |
| GET | `/api/pipelines` | — | `{items, count}` sorted by last update. Each item: `id, name, description, definition, created_at, updated_at` |
| POST | `/api/pipelines` | `{ "name": "…", "description": "", "definition": { "version": 1, "nodes": [ … ] } }` | **201** with the saved pipeline. 400 if there are no nodes or a node type is unknown |
| GET | `/api/pipelines/{pipeline_id}` | — | One pipeline; 404 if unknown |
| PUT | `/api/pipelines/{pipeline_id}` | Same body as POST | Updated pipeline. The id is kept; 404 if unknown |
| DELETE | `/api/pipelines/{pipeline_id}` | — | `{"deleted": true, "id": "…"}`; 404 if unknown |
| POST | `/api/pipelines/run` | Body: `asset_id` (required), `definition` (object or null), `pipeline_id` (string or null), `name` (string or null) | Run result (HTTP 200), described below |
| GET | `/api/pipelines/runs?limit=50` | `limit` 1–200 | `{items, count}` — recent runs, newest first |

### 9.1 Definition format

```json
{
  "version": 1,
  "nodes": [
    { "id": "n1", "type": "filter", "label": "High-pass 80 Hz", "params": { "family": "iir", "type": "highpass", "cutoff_hz": 80, "order": 4 } },
    { "id": "n2", "type": "normalize", "label": "Peak −1 dBFS", "params": { "target_dbfs": -1.0 } },
    { "id": "n3", "type": "export" }
  ]
}
```

- **Transform nodes** (same `params` as `POST /api/audio/{id}/process`): `gain, normalize, fade, trim, resample, channels, filter, noise_reduce`. Each is applied to the running working copy and logs `details.before` / `details.after` summaries.
- **Analysis nodes:** `segment` (`threshold_dbfs`, `min_silence_s`, `min_segment_s`; result in `analysis.segments`), `extract_features` (`n_mfcc`; result in `analysis.features` with the vector and its dimension), `classify` (`top_k`, `timeline`, `window_s`, `hop_s`; result in `analysis.classification`; a missing YAMNet model fails this node with a message naming the install action), `export` (marker only — the final working buffer is always written as a new 24-bit PCM WAV after the last node).
- Pipelines are **linear chains**; there is no branching, merging, looping or parallel execution. Nodes run in array order.

### 9.2 Execution

- `run` takes the ad-hoc `definition` if present; otherwise it loads `pipeline_id`. If neither is supplied: 400 “Provide a pipeline definition or a pipeline_id.” Unknown asset: 404. Saved-pipeline runs are linked to `pipeline_id`; ad-hoc runs have `pipeline_id: null`.
- The source asset is decoded once and copied; the pipeline never writes to the source.
- After each node the engine verifies all samples are finite. The **first failing node** marks the run `failed`, records the error text, marks every later node `skipped`, writes **no** output file and still returns HTTP 200 with the run record (only invalid request shapes return 4xx).
- On success the final buffer is saved as a new asset with `kind = "pipeline"`, `operation = "pipeline: filter -> normalize -> export"`, `parent_id = asset_id`, and the run is appended to `pipeline_runs`.

Run response:

```json
{
  "id": "…", "pipeline_id": null, "asset_id": "…", "status": "completed", "error": null,
  "logs": [
    { "index": 0, "node_id": "n1", "type": "filter", "label": "High-pass 80 Hz", "params": { "…": "…" }, "status": "ok",
      "message": "filter applied", "details": { "before": { "…": "…" }, "after": { "…": "…" } }, "timestamp": "…" }
  ],
  "analysis": { "segments": null, "features": null, "classification": null },
  "output_asset": { "id": "…", "kind": "pipeline", "…": "…" },
  "source_asset": { "id": "…", "name": "speech_test_en", "…": "…" },
  "started_summary": { "sample_rate": 0, "channels": 0, "num_samples": 0, "duration": 0.0, "peak": 0.0, "peak_dbfs": 0.0, "rms": 0.0, "rms_dbfs": 0.0 },
  "final_summary": { "…": "…" },
  "definition": { "version": 1, "nodes": [ "…" ] },
  "software_versions": { "sonora": "0.1.0", "python": "3.13.14", "numpy": "2.2.1" },
  "created_at": "…"
}
```

---

## 10. Background jobs (`/api/jobs`)

The same heavy operations can run on the background job engine instead of inside the HTTP request. A job is written to SQLite first, picked up by a worker thread, reports progress, stage and log lines, can be cancelled, and keeps its result and history across restarts. Jobs never download models and never modify original audio. In the UI they are managed in the **Job Center** (`#/jobs`).

**Types:** `transcribe`, `classify`, `train_experiment`, `batch_analysis`, `pipeline`.

**States:** `pending → running → completed | failed | cancelled`. `pending` and `running` are *active*. Cancelling a `pending` job finishes it immediately as `cancelled` (`stage: "Cancelled before start"`); cancelling a `running` job sets `cancel_requested` and the worker stops at its next checkpoint, keeping the progress reached and saving no result. Cancelling a finished job returns 409 `job_conflict`.

### 10.1 Endpoints

| Method | Path | Body / params | Returns |
| --- | --- | --- | --- |
| GET | `/api/jobs` | `status` (`pending`, `running`, `completed`, `failed`, `cancelled`, `active`), `type`, `q` (free-text search, see below), `limit` (1–500, default 100), `offset` | `{items, count, total, limit, offset}`, newest first. List items omit `result`. Unknown `status`/`type` → 400; `q` longer than 200 characters → 422 |
| POST | `/api/jobs` | A job request, see 10.2 | **201** with the job. 409 `job_duplicate` if an identical job is active and `dedupe` is not `false` |
| GET | `/api/jobs/stats` | — | `{counts: {pending, running, completed, failed, cancelled, active, total}, engine: {running, workers, worker_threads_alive, worker_slots, active_jobs, max_workers, stale_after_s, shutdown_grace_s, exclusive_types, log_limit}}` |
| PUT | `/api/jobs/workers` | `{"workers": 1..8}` | `{engine, counts}` — resizes the pool immediately and stores the preference (`job_workers` setting) |
| DELETE | `/api/jobs/finished` | — | `{deleted, job_ids, removed_log_lines, skipped_active}` — deletes every finished job and its logs; active jobs are untouched |
| GET | `/api/jobs/events` | — | **SSE** stream: `event: update` with `{counts, workers, active: [{id, type, stage, progress}]}` whenever that state changes; `: keep-alive` comment every 15 s; the stream ends after 1 hour. Never gzipped. The web app keeps one such stream open per tab (sidebar activity badge and Job Center list refresh) |
| GET | `/api/jobs/{job_id}` | — | One job including `params` and `result` |
| GET | `/api/jobs/{job_id}/progress` | — | Small snapshot: `id, status, progress, stage, error, cancel_requested, log_count, created_at, started_at, finished_at, heartbeat_at, duration_s, queue_s` |
| GET | `/api/jobs/{job_id}/logs` | `offset`, `limit` (1–2000, default 500), `after_id` (only lines with a larger log id — incremental polling) | `{job_id, items: [{id, ts, level, message}], count, total, offset, limit}` |
| POST | `/api/jobs/{job_id}/cancel` | — | The updated job; 409 `job_conflict` if it already finished |
| POST | `/api/jobs/{job_id}/retry` | — (no body) | **201** with a new pending job built from the stored type and parameters of a finished job (same title; dedupe on). The original job is left unchanged. 409 `job_conflict` if the job is still pending or running; 409 `job_duplicate` (with the active job's id) if an identical retry is already pending or running; 404 if the job is unknown or its recording, dataset or saved pipeline no longer exists (“Cannot retry job '<id>': …”); 400 `bad_request` if the stored type is unknown or the stored parameters no longer validate |
| DELETE | `/api/jobs/{job_id}` | — | `{deleted: true, id, removed_log_lines}`; 409 `job_conflict` while active; 404 if unknown |
| GET | `/api/jobs/{job_id}/events` | — | **SSE** stream for one job: `event: progress` on every change, then `event: end` with the final snapshot and the stream closes. `event: error` if the job is deleted while streaming. `: keep-alive` comment every 15 s; the stream closes after at most 1 hour |

Job objects contain `id, type, title, status, progress` (0–100), `stage, error, cancel_requested, worker, attempts, log_count, dedupe_key, created_at, started_at, finished_at, heartbeat_at, duration_s, queue_s, has_result`, plus `params` (list and detail) and `result` (detail only; `null` unless the job completed).

**Search (`q`).** `GET /api/jobs?q=...` narrows the list to jobs whose `title`, `id`, `type`, `stage` or `error` contains the text, case-insensitively for non-ASCII letters as well (`str.casefold`, registered on the SQLite connection as `contains_ci`; SQLite `LIKE` alone would miss “Š” vs “š”), and also matches the plain-language type names `transcription`, `classification`, `training` and `batch analysis`. Leading and trailing whitespace is trimmed, inner runs of whitespace collapse to one space, and a blank `q` is ignored. The value is capped at 200 characters (longer → 422) and `%` or `_` are literal characters, not wildcards. It combines with `status` and `type` (AND) and with `limit`/`offset`; `total` is the number of matching jobs and the response shape is unchanged. Example: `GET /api/jobs?status=failed&q=training` returns the failed training jobs; `GET /api/jobs?q=75a97` finds a job by an id fragment. The Job Center search box sends `q` after a 250 ms debounce.

**Retry (`POST /api/jobs/{job_id}/retry`).** A finished job (`completed`, `failed` or `cancelled`) can be run again from its stored type, title and parameters without resending them. The server rebuilds the original job request from the stored parameters (`_retry_request` picks the request model for the job's type) and runs it through the same `_prepare` validation as a new job, so the referenced recording, dataset or saved pipeline must still exist and the parameters must still be valid. The result is a **new** job with its own id, queued with `dedupe` on; the original job keeps its result or error, and nothing is resumed from the middle of the old run. Because the parameters are unchanged, a job that failed for a reason that still holds fails again the same way (a retried pipeline job records another pipeline run and another failed attempt). The request takes no body. The Job Center detail shows this as **Retry** for failed and cancelled jobs and **Run again** for completed ones.

### 10.2 Request bodies

Every request has `type`, `params` and an optional `dedupe` (default `true`).

```json
{ "type": "transcribe",       "params": { "asset_id": "…", "model_size": "tiny", "language": null, "beam_size": 5, "word_timestamps": false } }
{ "type": "classify",         "params": { "asset_id": "…", "top_k": 5, "timeline": true, "window_s": 0.96, "hop_s": 0.48 } }
{ "type": "train_experiment", "params": { "name": "mfcc-baseline", "dataset_id": "…", "model_type": "logistic_regression", "test_size": 0.2, "validation_size": 0.2, "random_state": 42, "n_mfcc": 20, "hyperparameters": {} } }
{ "type": "batch_analysis",   "params": { "asset_ids": ["…", "…"], "analyses": ["stats", "spectrum", "features", "segments"] } }
{ "type": "pipeline",         "params": { "asset_id": "…", "pipeline_id": "…" } }
{ "type": "pipeline",         "params": { "asset_id": "…", "name": "Ad-hoc pipeline", "definition": { "version": 1, "nodes": [ "…" ] } } }
```

| Type | Parameter rules |
| --- | --- |
| `transcribe` | `model_size`: `tiny` / `base` / `small`; `language`: 2-letter code, `auto` or `null`; `beam_size` 1–10; `word_timestamps` bool. The model must already be installed — otherwise the job fails with the same “not installed” message as the synchronous endpoint; nothing is downloaded |
| `classify` | `top_k` 1–12; `window_s` > 0.1 and ≤ 10; `hop_s` > 0.05 and ≤ 10; `timeline` bool. YAMNet must be installed |
| `train_experiment` | Same fields, defaults and hyperparameter rules as `POST /api/ml/experiments`; a blank name is rejected with 400 at creation |
| `batch_analysis` | 1–100 asset ids (duplicates removed), 1–4 analyses out of `stats, spectrum, features, segments`. Each step is independent: a failing step is recorded in `items[].errors` and the job still completes with a summary of what succeeded |
| `pipeline` | Either `pipeline_id` (saved pipeline) or `definition` (at least one node; node types validated like `POST /api/pipelines/run`). Missing both → 400; unknown node type → 400; empty `nodes` → 400 |

Validation happens when the job is created: unknown asset/pipeline/dataset → 404 `not_found`, malformed body → 422. The stored `params` are the normalised values (for example `language: null` for `auto`).

**Duplicate protection.** With `dedupe` on, the engine fingerprints `(type, params)` and rejects a request with **409** while an identical job is `pending` or `running`:

```json
{ "code": "job_duplicate", "detail": "An identical job is already active (job 6a1410260ad0). Wait for it to finish, cancel it, or resubmit with dedupe disabled." }
```

Finished jobs never block a new request. Send `"dedupe": false` to force a second copy.

### 10.3 Execution model

- **Workers.** Default 2 worker threads (1–8, set at runtime with `PUT /api/jobs/workers` or the Job Center stepper; environment override `SONORA_JOB_WORKERS`). `transcribe`, `classify` and `train_experiment` are **exclusive**: at most one job of each of those types runs at a time, because their models are process-wide singletons and the work is CPU-bound. `pipeline` and `batch_analysis` share the rest of the pool.
- **Progress, stages and logs.** Handlers report a percentage, a short stage label (`Loading model`, `Transcribing`, `QA pipeline: features`, `Writing summary`, …) and log lines (capped at 2000 per job; older lines are dropped). Transcription, classification and training advance per segment / frame / step; pipelines and batches advance per node / asset / analysis.
- **Cancellation checkpoints.** Cancellation is checked before each Whisper segment, YAMNet window, training step, batch step and pipeline node. A cancelled job keeps its progress, stores no result, and writes no pipeline output or `pipeline_runs` row.
- **Results.** On success the handler's return value is stored as `result`, in the same shape as the synchronous endpoint response: transcript run (`segments`, `text`, `language`, …), classification run (`top`, `timeline`, …), experiment (`id`, `results`, `artifact_path`, …), pipeline run (`id`, `logs`, `analysis`, `output_asset`, …; segments capped at 1000 with `segments_truncated` / `segments_total`) or batch `{summary, items[]}`. A failing pipeline run or training run marks the job `failed`: the error text is stored in `error` and written to the log as an `error` line, and the progress reached is kept.
- **Clean shutdown.** `Ctrl+C` / SIGTERM ends the FastAPI lifespan, which stops the pool: running jobs are asked to cancel, and jobs interrupted by the shutdown are returned to `pending` (progress reset, log line “Interrupted by shutdown; queued to run again…”) so they run again after the restart — unless you had already requested cancellation, in which case they finish as `cancelled`.
- **Unclean stop and restart recovery.** At start-up, jobs that were `running` when the previous process died are marked `failed` with stage `Interrupted` and an explicit explanation, and are **not** re-run automatically (a crash may have happened after partial side effects such as a saved output file). Jobs that were `pending` stay pending and are picked up. A job whose cancellation had been requested before the restart is finalised as `cancelled` without running again. A running job that belongs to a different, still-alive backend process with a fresh heartbeat is left alone.
- **Watchdog.** Every 5 s the watchdog refreshes the heartbeats of its own active jobs and marks any other `running` job whose heartbeat is older than 45 s (`stale_after_s`) as `failed` with stage `Worker lost`.
- **Consistency.** Claiming a job uses `BEGIN IMMEDIATE` and a per-attempt `run_token`; progress, logs, results and cancellation only apply to the attempt that holds the token, so a stale worker cannot overwrite a newer attempt. One backend process is assumed (there is no cross-process queue or shared cache).
- **Not checked at creation.** A job whose recording, dataset or model is deleted or uninstalled before it runs fails at its first step with the service's normal 404/409 message recorded in `error`.

Example — create, poll and read logs:

```powershell
$body = @{ type = "batch_analysis"; params = @{ asset_ids = @($assetId); analyses = @("stats", "spectrum") } } | ConvertTo-Json -Depth 5
$job = Invoke-RestMethod -Method Post -Uri "$base/api/jobs" -ContentType "application/json" -Body $body
Invoke-RestMethod "$base/api/jobs/$($job.id)/progress"
Invoke-RestMethod "$base/api/jobs/$($job.id)/logs?after_id=0"
Invoke-RestMethod -Method Post -Uri "$base/api/jobs/$($job.id)/cancel"
```

A live stream can be watched with `curl.exe -N "$base/api/jobs/$($job.id)/events"` or with `EventSource` in the browser, as the Job Center does.

---

## 11. Examples

PowerShell 7+ (or Windows PowerShell 5.1 with `Invoke-RestMethod`):

```powershell
$base = "http://127.0.0.1:8000"

# health and system status
Invoke-RestMethod "$base/api/health"
$sys = Invoke-RestMethod "$base/api/system"; $sys.counts; $sys.models.classification.installed

# upload and remember the new id
$asset = Invoke-RestMethod "$base/api/audio" -Method Post -Form @{ file = Get-Item .\clip.wav }
$id = $asset.id

# analysis
Invoke-RestMethod "$base/api/audio/$id/stats" | ConvertTo-Json -Depth 4
Invoke-RestMethod "$base/api/audio/$id/spectrum?points=400&log_freq=true"
Invoke-RestMethod "$base/api/audio/$id/spectrogram?scale=mel&representation=db&width=800&height=256"
Invoke-RestMethod "$base/api/audio/$id/segments?threshold_dbfs=-35"

# frequency response of a zero-phase 4th-order Butterworth low-pass at 2 kHz (no audio written)
$fr = @{ family = "iir"; type = "lowpass"; cutoff_hz = 2000; order = 4; zero_phase = $true; n_points = 200 } | ConvertTo-Json
Invoke-RestMethod "$base/api/audio/$id/filter-response" -Method Post -ContentType "application/json" -Body $fr

# process a copy: high-pass 80 Hz, then normalise to -1 dBFS
$body = @{ operations = @(
  @{ op = "filter"; params = @{ family = "iir"; type = "highpass"; cutoff_hz = 80; order = 4 } },
  @{ op = "normalize"; params = @{ target_dbfs = -1.0 } }
) } | ConvertTo-Json -Depth 6
$result = Invoke-RestMethod "$base/api/audio/$id/process" -Method Post -ContentType "application/json" -Body $body
$result.asset.id; $result.steps[-1].peak_dbfs

# optional models (explicit downloads)
Invoke-RestMethod "$base/api/classification/models/install" -Method Post
Invoke-RestMethod "$base/api/classification/classify/$id" -Method Post -ContentType "application/json" -Body '{"top_k":5,"timeline":true}'
Invoke-RestMethod "$base/api/speech/models/tiny/install" -Method Post
Invoke-RestMethod "$base/api/speech/transcribe/$id" -Method Post -ContentType "application/json" -Body '{"model_size":"tiny","language":"en"}'

# ML: synthetic dataset -> train -> reproduce -> predict (use an id from the dataset response)
$ds = @{ name = "demo-tones"; samples_per_class = 16; seed = 7 } | ConvertTo-Json
$dataset = Invoke-RestMethod "$base/api/ml/datasets/synthetic" -Method Post -ContentType "application/json" -Body $ds
$exp = @{ name = "logreg-demo"; dataset_id = $dataset.id; model_type = "logistic_regression"; random_state = 42 } | ConvertTo-Json
$trained = Invoke-RestMethod "$base/api/ml/experiments" -Method Post -ContentType "application/json" -Body $exp
$trained.results.test.accuracy
$copy = Invoke-RestMethod "$base/api/ml/experiments/$($trained.id)/reproduce" -Method Post
$copy.results.test.accuracy -eq $trained.results.test.accuracy
Invoke-RestMethod "$base/api/ml/experiments/$($trained.id)/predict/$id" -Method Post

# pipeline: save then run the saved definition
$def = @{ name = "HP + normalise"; description = "demo"; definition = @{ version = 1; nodes = @(
  @{ id = "n1"; type = "filter"; params = @{ family = "iir"; type = "highpass"; cutoff_hz = 80; order = 4 } },
  @{ id = "n2"; type = "normalize"; params = @{ target_dbfs = -1.0 } },
  @{ id = "n3"; type = "export" }
) } } | ConvertTo-Json -Depth 8
$pipe = Invoke-RestMethod "$base/api/pipelines" -Method Post -ContentType "application/json" -Body $def
$run = @{ asset_id = $id; pipeline_id = $pipe.id } | ConvertTo-Json
$ran = Invoke-RestMethod "$base/api/pipelines/run" -Method Post -ContentType "application/json" -Body $run
$ran.status; $ran.output_asset.id; $ran.final_summary.peak_dbfs

# Bosnian WER/CER
$eval = @{ reference = "Čuo sam šum rijeke i pjesmu ptica."; hypothesis = "Cuo sam sum rijeke i pjesmu ptica." } | ConvertTo-Json
$m = Invoke-RestMethod "$base/api/bosnian/evaluate" -Method Post -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($eval))
$m.wer.percent; $m.cer.percent; $m.diacritic_sensitivity.wer_percent
```

`curl.exe` equivalents on Windows:

```powershell
curl.exe -s http://127.0.0.1:8000/api/health
curl.exe -s -X POST http://127.0.0.1:8000/api/audio -F "file=@clip.wav"
curl.exe -s "http://127.0.0.1:8000/api/audio/<id>/stats" -o stats.json
curl.exe -s -X POST http://127.0.0.1:8000/api/audio/<id>/process -H "Content-Type: application/json" -d "{\"operations\":[{\"op\":\"normalize\",\"params\":{\"target_dbfs\":-1.0}}]}"
curl.exe -s -X POST http://127.0.0.1:8000/api/classification/models/install
```

Notes:
- Windows PowerShell 5.1 may mis-encode non-ASCII characters in string bodies (Bosnian diacritics); send UTF-8 bytes as shown, use PowerShell 7+, or use `curl.exe` with a UTF-8 JSON file (`-d "@eval.json"`). The web UI always sends UTF-8.
- `curl.exe` on Windows has no single-quote string quoting in PowerShell; the examples above avoid it.

---

## 12. Endpoint index

```text
GET    /api/health
GET    /api/system
GET    /api/overview
POST   /api/maintenance/retention
POST   /api/maintenance/cleanup-derived

GET    /api/audio
POST   /api/audio
GET    /api/audio/{asset_id}
GET    /api/audio/{asset_id}/file
GET    /api/audio/{asset_id}/waveform
POST   /api/audio/{asset_id}/process
DELETE /api/audio/{asset_id}
GET    /api/audio/{asset_id}/download-info
POST   /api/audio/{asset_id}/filter-response
GET    /api/audio/{asset_id}/stats
GET    /api/audio/{asset_id}/spectrum
GET    /api/audio/{asset_id}/spectrogram
GET    /api/audio/{asset_id}/features
GET    /api/audio/{asset_id}/segments

GET    /api/speech/status
POST   /api/speech/models/{size}/install
DELETE /api/speech/models/{size}
POST   /api/speech/transcribe/{asset_id}
GET    /api/speech/runs
GET    /api/speech/runs/{run_id}

GET    /api/classification/status
POST   /api/classification/models/install
DELETE /api/classification/models
POST   /api/classification/classify/{asset_id}
GET    /api/classification/runs

POST   /api/bosnian/normalize
POST   /api/bosnian/evaluate
POST   /api/bosnian/benchmark
GET    /api/bosnian/benchmarks
GET    /api/bosnian/benchmarks/{benchmark_id}
GET    /api/bosnian/rules

GET    /api/ml/datasets
POST   /api/ml/datasets/synthetic
POST   /api/ml/datasets/import
GET    /api/ml/datasets/{dataset_id}
DELETE /api/ml/datasets/{dataset_id}
GET    /api/ml/experiments
POST   /api/ml/experiments
GET    /api/ml/experiments/{experiment_id}
DELETE /api/ml/experiments/{experiment_id}
POST   /api/ml/experiments/{experiment_id}/reproduce
GET    /api/ml/experiments/{experiment_id}/artifact
POST   /api/ml/experiments/{experiment_id}/predict/{asset_id}

GET    /api/pipelines
POST   /api/pipelines
GET    /api/pipelines/runs
POST   /api/pipelines/run
GET    /api/pipelines/{pipeline_id}
PUT    /api/pipelines/{pipeline_id}
DELETE /api/pipelines/{pipeline_id}

GET    /api/jobs
POST   /api/jobs
GET    /api/jobs/stats
PUT    /api/jobs/workers
DELETE /api/jobs/finished
GET    /api/jobs/events
GET    /api/jobs/{job_id}
GET    /api/jobs/{job_id}/progress
GET    /api/jobs/{job_id}/logs
POST   /api/jobs/{job_id}/cancel
POST   /api/jobs/{job_id}/retry
DELETE /api/jobs/{job_id}
GET    /api/jobs/{job_id}/events
```
