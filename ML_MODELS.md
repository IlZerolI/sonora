# SONORA Models

SONORA uses two pretrained neural models for the intelligence features and trains classical scikit-learn baselines for the ML lab. Nothing is downloaded or loaded at startup; every download is an explicit **Install** action, and every model runs on CPU.

| Model | Used by | Runtime | Download | Installed here | Licence |
| --- | --- | --- | --- | --- | --- |
| Whisper (tiny / base / small), CTranslate2 conversion | Speech Lab | faster-whisper on CPU, int8 | ~75 MB / ~145 MB / ~484 MB | tiny: 74.6 MB | MIT (faster-whisper and OpenAI Whisper weights) |
| YAMNet v1 (ONNX export) | Sound Classification | onnxruntime on CPU | ~16 MB | 15.3 MB | Apache-2.0; AudioSet label map CC BY 4.0 |
| Trained lab models | ML Experiments | scikit-learn 1.6.1 | none | per experiment | created locally |

---

## 1. Speech recognition — faster-whisper

**What it is.** [faster-whisper](https://github.com/SYSTRAN/faster-whisper) runs OpenAI Whisper models through CTranslate2. SONORA pins `faster-whisper==1.2.1` in `backend/requirements-optional.txt` and converts audio to 16 kHz mono float32 before inference.

| Size | Parameters | Approx. download | Installed size (this machine) | Notes shown in the UI |
| --- | --- | --- | --- | --- |
| `tiny` (default) | 39 M | ~75 MB | 74.6 MB | Fastest CPU option; lowest accuracy, including for Bosnian. |
| `base` | 74 M | ~145 MB | not installed | Moderate CPU cost; modest multilingual improvement. |
| `small` | 244 M | ~484 MB | not installed | Better multilingual accuracy on many recordings; slower on CPU. |

The sizes are real model directories, not UI placeholders: the install button calls `faster_whisper.utils.download_model(size, output_dir=data/models/whisper/<size>)`, and the installed size is measured from the files on disk. The status endpoint reports `installed` only when `model.bin` exists, and whether the `faster-whisper` package is importable.

### Installation and loading
1. Runtime: `.venv\Scripts\python.exe -m pip install -r backend\requirements-optional.txt` (or `start.ps1 -WithModels`).
2. Weights: **Settings → Models → Install** for tiny/base/small. The download goes to `data/models/whisper/<size>` and is the only network request for this feature.
3. First transcription loads the model with `WhisperModel(path, device="cpu", compute_type="int8", cpu_threads=0, local_files_only=True)`. `local_files_only=True` guarantees that a transcription request can never trigger a download.
4. At most one Whisper size is kept resident; loading another clears the previous one. The first request after a restart pays the load time.
5. **Removal:** **Settings → Models → Remove** (or `DELETE /api/speech/models/{size}`) deletes `data/models/whisper/<size>`, drops the resident copy of that size and keeps every saved transcript. Uninstalling never touches the `faster-whisper` runtime package, and a size that is not installed returns 404.

### Request behaviour
- `POST /api/speech/transcribe/{asset_id}` accepts `model_size` (tiny | base | small), `language` (optional; `auto` or omitted = detect), `beam_size` 1–10 (default 5) and `word_timestamps` (default false).
- The UI offers `bs, hr, sr, en, de, fr, es, it, tr, ar, ru, zh, ja`; the API also accepts any other two-letter language code, and faster-whisper accepts the codes Whisper supports.
- Transcribe is called with `vad_filter=False` and `condition_on_previous_text=True`. Recordings under 0.1 s are rejected.
- Audio preparation: mono mix, polyphase resample to 16 kHz if needed, and peak normalisation to 0.98 only when the peak exceeds 1.0. Nothing is written back to the asset.
- `transcribe` returns `text`, `language`, `language_probability`, `duration`, and per-segment `start`, `end`, `text`, `avg_logprob`, `no_speech_prob`, `compression_ratio`, plus word timings when requested.
- Runs are stored in the `speech_runs` table and listed under `GET /api/speech/runs`.

### Caveats you should rely on
- **`avg_logprob` is not a confidence score or an accuracy measure.** It is Whisper's average log-probability for a segment. The API and UI label it that way.
- **Bosnian is not a dedicated Whisper training language.** Whisper's multilingual models handle Bosnian/Serbian/Croatian to varying degrees; treat raw transcripts as drafts and measure them against human references with the Bosnian evaluation tools. `language_probability` is the model's language-identification score, not recognition accuracy.
- **WER/CER are measures of agreement with a human reference**, not model confidence. A perfect WER on a short controlled clip only means the model and the reference matched there (see [DSP_METHODS.md](DSP_METHODS.md) section 9 and [TESTING.md](TESTING.md)).
- Tiny is fast and noticeably weaker than small, especially for inflected South Slavic text and diacritics. If accuracy matters and CPU time allows, install `small`.
- CPU-only: no GPU path is implemented or tested. The synchronous endpoint runs inside the HTTP request with no progress reporting or cancellation; for long recordings use **Transcribe in background** in Speech Lab (or `POST /api/jobs` with type `transcribe`), which reports progress per segment and can be cancelled at segment boundaries.

---

## 2. Sound classification — YAMNet (ONNX)

**What it is.** YAMNet is Google's AudioSet-trained sound-event classifier (521 classes). SONORA uses the ONNX export published at <https://huggingface.co/audiomagic/yamnet-onnx>, derived from the upstream TensorFlow Hub model (version 1, Apache-2.0).

| Item | Value |
| --- | --- |
| Files | `yamnet.onnx` + `yamnet_class_map.csv` from `https://huggingface.co/audiomagic/yamnet-onnx/resolve/main/` |
| Downloaded size | ~16 MB shown before install; the ONNX file was 15.3 MB here |
| Runtime | `onnxruntime==1.32.0`, CPUExecutionProvider |
| Input | waveform float32, 16 kHz mono |
| Output | frame-level scores over 521 classes; SONORA averages over the frames |
| Provenance | `data/models/yamnet/meta.json` records model id, source URL, upstream note, SHA-256 of both files (computed after download) and install time |
| Licence | Apache-2.0 (model); AudioSet class labels CC BY 4.0 |

### Installation and loading
- **Settings → Models → Install YAMNet**, or `POST /api/classification/models/install`. Files download to `data/models/yamnet/`; nothing is fetched at startup, and inference never downloads.
- The install checks that the ONNX file exceeds 10 MB before the model is considered present. Partial downloads are removed on failure. The labels CSV is parsed into class index → AudioSet mid and display name.
- A missing model produces HTTP 409 with the message “YAMNet model is not installed. Open Settings > Models and press Install (~16 MB).” The UI turns that into the install prompt.
- **Removal:** **Settings → Models → Remove** (or `DELETE /api/classification/models`) deletes `data/models/yamnet` — an incomplete download can be removed too — forgets the in-memory ONNX session and keeps every saved classification run. Removing when nothing is installed returns 404; files that cannot be deleted return 409 `resource_in_use`.

### Inference
1. Mono mix, resample to 16 kHz if needed, replace non-finite samples, normalise to 0.98 only if peak > 1.0.
2. **Clip scores:** the first 30 s of audio is scored (shorter clips are zero-padded to at least 0.975 s). Scores are averaged over YAMNet's frames across time. If longer than 30 s, `clip_truncated = true` is returned and shown.
3. **Timeline:** sliding windows of `window_s` (default 0.975 s, min 0.1) with hop `hop_s` (default 0.48 s) over at most the first 300 s (`timeline_truncated` when cut). Each window stores the mean top-3 classes. Windows are zero-padded to 0.975 s; a final fragment shorter than 0.1 s is dropped.
4. `top_k` returns 1–12 classes (default 5) with index, AudioSet `mid`, label and score.
5. Runs are persisted in `classification_runs` (results, timeline, model id, caveat) and listed via `GET /api/classification/runs`.

### Caveats you should rely on
- **Scores are not calibrated probabilities.** They are AudioSet sigmoid outputs in [0, 1] for 521 classes trained on YouTube audio. A score of 0.94 for “Speech” means the model's sigmoid for that class is high, not that there is a 94% chance speech is present. The API returns this as `score_note` and the UI shows it next to results.
- It is a multi-label model: several classes can be plausible at once.
- Rare, local, synthetic or heavily processed sounds may be missing or mislabelled; the 521 classes do not cover everything.
- Long clips are summarised over the first 30 s for clip scores. Use the timeline or process a trimmed copy to inspect later sections.

---

## 3. Classical ML lab (scikit-learn 1.6.1)

The ML lab trains small supervised baselines on the **fixed 49-dimensional feature vector** described below. It is deliberately separate from Whisper/YAMNet: the learner is trained only on datasets you create or import in SONORA.

### 3.1 Feature vector

`dsp.extract_feature_vector(data, sr, n_mfcc)` in `backend/app/core/dsp.py` is the single function used for dataset items, the pipeline `extract_features` node and single-asset prediction, so training and inference features cannot drift apart.

1. Mix to mono; resample to 22,050 Hz if needed; pad to at least 256 samples.
2. STFT with `n_fft=2048`, `hop_length=512`, Hann window; magnitude `M`, power `S = M²`.
3. MFCC with `n_mfcc` coefficients (API allows 13–40, default 20) and `n_mels = max(64, n_mfcc)`. Coefficient c0 (overall loudness) is excluded; coefficients c1…c(n_mfcc−1) give **mean and standard deviation** → `2·(n_mfcc − 1)` values.
4. Spectral centroid, bandwidth, 85% rolloff, flatness and flux: **mean and standard deviation** each → 10 values.
5. Zero-crossing rate → 1 value.
6. NaN/infinity replaced by 0.

**Dimension = `2·n_mfcc + 9`** → **49** at the default `n_mfcc=20` (35 at 13, 89 at 40). It is an unlearned, deterministic summary, not a learned embedding. The exact formulas are in [DSP_METHODS.md](DSP_METHODS.md) sections 3.4 and 7.

### 3.2 Dataset preparation and splits

- Items come from a SONORA dataset manifest (see [DATASETS.md](DATASETS.md)). Features for every item are computed once and cached at `data/datasets/<id>/features_v1_mfcc<N>.npz`; the cache key includes the feature version and `n_mfcc`.
- Labels are sorted alphabetically and mapped to integer indices.
- **Splits are per class with a seeded RNG** (`numpy.random.default_rng(random_state)`): for each class, indices are permuted and the first `round(n·test_size)` go to test, the next `round(n·validation_size)` to validation, and the remainder to training. Each class needs at least 3 items; fractions must be 0.05–0.4 each and sum to at most 0.8 (API defaults 0.2 / 0.2).
- Every class with enough items therefore appears in all three splits, unlike a purely random row split on small data.
- The pipeline is `StandardScaler → classifier`, fitted on the training split only. Validation and test rows never influence the scaler.
- Feature extraction is deterministic and unlearned, so computing features for all items does not leak labels.

### 3.3 Models and hyperparameters

| `model_type` | scikit-learn class | Hyperparameters (API defaults) | Validated ranges |
| --- | --- | --- | --- |
| `logistic_regression` | `LogisticRegression(solver="lbfgs", max_iter=3000, random_state=seed)` | `C` (default 1.0) | `C > 0` |
| `random_forest` | `RandomForestClassifier(random_state=seed, n_jobs=1)` | `n_estimators` 200, `max_depth` null | `n_estimators` 10–1000; `max_depth` 1–50 or null/“none” |
| `svm_rbf` | `SVC(kernel="rbf", probability=True, random_state=seed)` | `C` 1.0, `gamma` “scale” | `C > 0`; `gamma` > 0, “scale” or “auto” |

SVM probabilities come from Platt scaling fitted by scikit-learn's `probability=True` internal cross-validation, so they are less direct than logistic regression's softmax outputs. `StandardScaler` is included because SVM and logistic regression are scale-sensitive; random forests are not, but share the same pipeline for consistency.

### 3.4 Metrics

Reported on the **validation** split and on the held-out **test** split, plus training accuracy (labelled as not a generalisation metric):

- accuracy and balanced accuracy;
- macro and weighted precision, recall and F1 (zero-division-safe);
- per-class precision, recall, F1 and support;
- confusion matrix (rows = true, columns = predicted, labels in sorted order);
- one-vs-rest ROC curve and AUC per class, macro average `roc_auc_ovr_macro`;
- precision–recall curve and average precision per class, mean `pr_auc_macro`;
- curves are down-sampled to at most 50 points for display.

If a class is absent from an evaluation split, its curve is undefined and is skipped with a note. If a split has only one class, ROC-AUC and PR curves are omitted with a note. No confidence intervals are computed.

### 3.5 Artifacts and reproducibility

Each completed experiment stores:
- `data/experiments/<id>/model.joblib` — a dict with the fitted `Pipeline` (scaler + classifier), sorted `labels`, `feature_config` (`n_mfcc`), `model_type`, experiment id and software versions. The scaler travels inside the pipeline, so prediction needs only this file.
- `data/experiments/<id>/config.json` — name, dataset id, model type, split fractions, `random_state`, `n_mfcc`, hyperparameters.
- A row in `experiments` with the full config and results, including dataset source, manifest SHA-256, split counts per class, software versions (Python, numpy, scipy, scikit-learn, SONORA), and `reproduced_from`.

**Reproduce** (`POST /api/ml/experiments/{id}/reproduce`) re-runs training from the stored config on the same dataset. Same dataset, seed, splits, features and library versions produce an identical model and metrics; a new experiment row is created and linked through `reproduced_from`. If the dataset directory or its cache has been removed, reproduction fails with a clear message rather than inventing results.

**Predict** (`POST /api/ml/experiments/{id}/predict/{asset_id}`) loads the artifact, computes the same feature vector for one recording, and returns the predicted label and every class's `predict_proba` score, sorted descending.

**Delete** (`DELETE /api/ml/experiments/{id}`, **Delete experiment** in ML Experiments) removes the experiment row and its `data/experiments/<id>` folder, artifact included; it works for failed experiments that never produced an artifact. Other experiments (including ones reproduced from it, which keep their `reproduced_from` id as history) and the dataset are not touched. A dataset that is still referenced by at least one experiment cannot be deleted (`DELETE /api/ml/datasets/{id}` returns 409 `resource_in_use` with the blocking `experiment_ids`); delete those experiments first.

### 3.6 Caveats you should rely on
- **The built-in synthetic datasets are for validating the pipeline, not for measuring real-world accuracy.** Tone-vs-tone classification is easy; 100% test accuracy on a synthetic dataset says the features, split and fitting work, not that the model is useful on speech, music or environmental sound.
- **Held-out splits are small.** With 24 synthetic items per class and 20% test, the test split has 4–5 items per class (8 total in the 4-class UI run reported in TESTING.md). One mistake moves accuracy by 12.5 percentage points. No confidence intervals are reported.
- **Out-of-domain prediction is not trustworthy.** A model trained on synthetic tones returns confident-looking probabilities for any audio, including speech. The UI labels these as out-of-domain unless the audio resembles the training data.
- **Scores are not automatically calibrated.** `predict_proba` values are model outputs; calibration depends on the training data and model family.
- **No hyperparameter search.** Values are what you pass; validation metrics are for monitoring, and automatic selection of the best configuration is not implemented.
- **Artifacts are joblib pickles.** Load only artifacts produced on this machine; do not share or accept `model.joblib` files from untrusted sources.
