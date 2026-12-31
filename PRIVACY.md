# SONORA Privacy

SONORA is local-first by design: your recordings, transcripts, datasets, models and experiment results stay in the `data/` folder on this computer. This document lists exactly what touches the disk and the network, and what does not.

## 1. Summary

| Question | Answer |
| --- | --- |
| Is audio uploaded anywhere? | **No.** Decoding, analysis, filtering, processing, transcription, classification and training all run in the local Python process. |
| Is there telemetry, analytics, crash reporting or usage tracking? | **No.** No analytics SDK, no remote logging, no update check. |
| What network requests does SONORA make? | Only **explicit, user-triggered model downloads** from Hugging Face (settings page / install buttons), plus whatever the browser itself does (nothing external: fonts and icons are bundled or data URIs). |
| Does anything download at startup? | **No.** `start.ps1` installs Python/npm packages on first run (standard PyPI/npm registries, only if `.venv` or `node_modules` are missing); the backend itself never downloads on import or start. |
| Can I use it offline? | **Yes**, once dependencies are installed. Every core feature (DSP, workspace, Bosnian tools, datasets, ML, pipelines) works with the network disconnected. Speech Lab and Sound Classification work offline once their model has been installed. |
| Are my original files modified? | **Never.** Uploads are stored byte-for-byte in `data/audio/`; every trim, filter, processing chain and pipeline run writes a **new** file to `data/derived/`. |
| Is there authentication? | **No.** The server binds to `127.0.0.1` only. Anyone who can use this Windows account can open the app. Do not bind it to `0.0.0.0` or expose the port. |

## 2. The only external requests

### 2.1 Whisper model download (Speech Lab)
- Trigger: pressing **Install** for tiny (~75 MB), base (~145 MB) or small (~484 MB), or `POST /api/speech/models/{size}/install`.
- Mechanism: `faster_whisper.utils.download_model(size, output_dir=data/models/whisper/<size>)`, which uses `huggingface_hub` to fetch the CTranslate2-converted Systran Whisper repository from `huggingface.co`.
- Payload: plain HTTPS GET requests for model files. **No audio, transcript, filename or local path is sent**; the only thing that leaves the machine is the model name being requested.
- After download, inference runs with `local_files_only=True`, so transcription never contacts the network.

### 2.2 YAMNet model download (Sound Classification)
- Trigger: pressing **Install YAMNet** (~16 MB) or `POST /api/classification/models/install`.
- Mechanism: `urllib.request` GET to `https://huggingface.co/audiomagic/yamnet-onnx/resolve/main/` for `yamnet.onnx` and `yamnet_class_map.csv`, with `User-Agent: SONORA/0.1 (+local research workstation)`.
- Files are written to `data/tmp/*.part` first, checked, then moved into `data/models/yamnet/`; incomplete files are removed on failure. `meta.json` stores the source, upstream reference, SHA-256 of both files and install time.
- **No audio leaves the machine.** Inference is local ONNX Runtime on CPU.

### 2.3 Package installation (first run only)
`start.ps1` (or your manual `pip install` / `npm ci`) downloads Python and npm packages from their normal registries when the virtual environment or `node_modules` is missing or out of date. This is ordinary dependency installation, not something the application does at runtime.

### 2.4 Background jobs
The background job engine (transcription, classification, training, batch analysis and pipeline jobs) runs as worker threads inside the same Python process and makes **no network requests of its own**. Jobs never download models: a job that needs a model which is not installed fails with the normal "not installed" message. Job state (parameters, progress, logs, results) is stored only in the local `data/sonora.db`.

### 2.5 What is never contacted
No ad networks, no analytics (e.g. no Google Analytics, Sentry, PostHog), no CDN fonts or scripts (the only "http" strings in the frontend are SVG XML namespace declarations in data URIs), no cloud storage, no email, no update servers.

## 3. Where data lives on disk

Everything is under one folder, `data/` by default (override with `SONORA_DATA_DIR`):

| Path | Contents |
| --- | --- |
| `data/audio/` | Original uploads, unchanged, named `<asset_id>.<ext>` |
| `data/derived/` | Processed, trimmed, filtered and pipeline outputs as 24-bit PCM WAV |
| `data/models/whisper/<size>/` | Downloaded Whisper model files |
| `data/models/yamnet/` | `yamnet.onnx`, `yamnet_class_map.csv`, `meta.json` |
| `data/datasets/<id>/` | Dataset audio, manifest copies and feature cache `.npz` |
| `data/experiments/<id>/` | `model.joblib` and `config.json` |
| `data/tmp/` | In-progress uploads, ZIP datasets and `.part` downloads (removed on completion or failure) |
| `data/sonora.db` | SQLite metadata: asset rows, transcript text and segments, classification results, dataset manifests, experiment configs and metrics, pipeline definitions and run logs, benchmark records, retention and worker settings, and the background job queue and history (job parameters, progress, stage, result payloads, error messages and execution logs) |

The browser also stores the id of the last selected recording in `localStorage`. Nothing else is persisted client-side (no cookies, no accounts).

## 4. Retention and deletion

- **Originals** stay in `data/audio/` until you delete them. SONORA never removes them on its own and cleanup explicitly skips them; they go only when you press **Delete recording** in the Workspace (which also removes every derived version of that recording and the transcripts/classification runs attached to them) or delete the files yourself.
- **Derived outputs** accumulate as you process audio. **Settings → Storage → Cleanup** calls `POST /api/maintenance/cleanup-derived` and deletes only derived assets (`processed` / `pipeline` kind) older than the age you specify, removing their files in `data/derived/` and their rows. It asks for confirmation and reports how many were removed and how much space was freed.
- The **retention preference** (`retention_hours`, default 0 = keep) is stored and shown but **does not run on a schedule**. Nothing is deleted in the background; the button is the only trigger.
- **Finished background jobs** stay in `data/sonora.db` (row plus execution-log lines and the stored result) until you delete them. In the Job Center you can delete a finished job or clear all finished jobs (`DELETE /api/jobs/{id}`, `DELETE /api/jobs/finished`); queued or running jobs cannot be deleted, only cancelled. Deleting a job removes its history, logs and stored result payload only. It does **not** delete the recordings, derived audio, pipeline output assets or experiment artifacts the job produced, and it never touches originals.
- **What you can delete in the app:** a recording together with its derived versions and the speech/classification runs attached to them (**Delete recording** in the Workspace, or the trash button on a library row for just that recording — refused with 409 while a job is using it); a dataset once no experiment references it and no training job is using it (**Delete dataset** on the Datasets page — refused with 409 otherwise); an experiment together with its model artifact (**Delete experiment** in ML Experiments); an installed Whisper or YAMNet model (**Remove** in Settings — saved transcripts and classification runs are kept); a saved pipeline; and a finished job. Every delete in the UI asks for confirmation first and names what will disappear. Deletion is permanent: there is no trash or undo. **Not deletable in the app:** individual speech or classification runs (they go with their recording), pipeline-run history and Bosnian benchmarks; remove those by deleting the matching rows and folders under `data/` while the server is stopped.
- **Remove everything:** stop the server, then delete the `data/` folder (or the folder `SONORA_DATA_DIR` points to). The next start recreates an empty data directory.

## 5. Data that is sensitive

- Uploaded audio is stored unencrypted on disk, like any other file in your user profile. If recordings are confidential, rely on your Windows account and disk encryption (BitLocker).
- Speech transcripts (`speech_runs.text`, segment text) and classification results are stored in `data/sonora.db` and rendered in the UI history lists.
- Datasets may contain personal audio; experiment artifacts (`model.joblib`) are scikit-learn pickles that can embed training feature statistics but not the audio itself.
- Backups or cloud sync of this folder (for example OneDrive syncing the project directory) are controlled by you, not by SONORA.

## 6. Browser and network exposure

- In the default setup the FastAPI server serves both the API and the built frontend from `http://127.0.0.1:<port>`. Playback streams WAV/audio files from that same localhost origin.
- CORS allows only `localhost` / `127.0.0.1` origins (any port) and sends no credentials. There is no CSRF token because there are no cookies or sessions; the threat model is “single user on a trusted machine”.
- The API has **no authentication or authorisation**. Any process running as your Windows user can call it. Do not change the host to `0.0.0.0` and do not forward the port.
- The ZIP importer rejects absolute paths, `..` components and entries resolving outside the dataset folder, and caps archive size (300 MB), extracted size (400 MB) and item count (600). Asset and dataset paths are containment-checked before file access.

## 7. Changes to this policy

If a future version adds any other network call (for example model hubs, update checks or telemetry), it must be documented here and disclosed in Settings before use. As shipped in v0.1.0, the list in section 2 is complete.
