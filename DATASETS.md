# SONORA Datasets

Datasets are the labelled audio collections used by **ML Experiments** (and by the `extract_features` / `classify` pipeline nodes only indirectly, through assets). SONORA can build a deterministic synthetic dataset or import a ZIP you supply. Datasets are stored under `data/datasets/<dataset_id>/` and registered in the `datasets` table.

There is no public dataset download and no bundled real-world corpus. The built-in generator exists to prove the training, splitting and evaluation pipeline works end to end; it is not a benchmark for real audio.

---

## 1. Synthetic dataset generator

`POST /api/ml/datasets/synthetic` (UI: **ML Experiments → New synthetic dataset**).

| Field | Default | Allowed |
| --- | --- | --- |
| `name` | required | 1–120 characters |
| `description` | auto-generated note | up to 1000 characters kept |
| `source` | `synthetic` | only `synthetic` |
| `samples_per_class` | 24 | 8–200 (clamped server-side as well) |
| `seed` | 1337 | integer |

### Classes and signal model

Four classes, generated in this order, each with `samples_per_class` files:

| Class | Signal |
| --- | --- |
| `tone_low` | Tone near 220 Hz |
| `tone_mid` | Tone near 1000 Hz |
| `tone_high` | Tone near 3500 Hz |
| `noise_burst` | Gaussian noise shaped by a short envelope |

All files are 0.6 s, 22,050 Hz, mono, PCM 16-bit WAV, written to `audio/<class>_<index:03d>.wav` and listed in the manifest.

**Tones.** For item `i` of class index `c`, the RNG is `numpy.random.default_rng(seed + c·100_003 + i)`, so every file is reproducible from the seed alone.
- Frequency: `base · (1 + U(−0.06, 0.06))`.
- Phase: `U(0, 2π)`; a small vibrato of depth 0.008 rad at `U(3, 7)` Hz with a random phase is added.
- Waveform: `0.32·sin(θ) + 0.12·sin(2θ + φ₂) + 0.05·sin(3θ)` plus Gaussian noise σ = 0.012.
- `θ(t) = 2π·f·t + phase + vibrato(t)`.

**Noise burst.** `x = N(0, 0.16)` multiplied by `0.25 + 0.75·exp(−(t − 0.3)² / 0.015)`, i.e. broadband noise with a Gaussian envelope centred at 0.3 s and width parameter 0.015 s².

**Fades.** Every file gets a raised-cosine fade-in of 0.02 s and fade-out of 0.04 s.

The generator writes a default description (“Synthetic 220 Hz / 1 kHz / 3.5 kHz tones plus noise bursts with randomised frequency, phase and noise. Generated locally; not real-world audio.”) unless you provide one; the UI marks these datasets as synthetic.

### What it is and is not good for

- Good for: verifying that dataset creation, feature extraction, per-class splitting, training, metrics, confusion matrix, ROC/PR curves, reproduction and artifact prediction all work.
- Not good for: any claim about real-world accuracy. Tones at 220 Hz / 1 kHz / 3.5 kHz are trivially separable by spectral centroid; expect near-perfect or perfect scores, which reflect the sanity of the pipeline, not model quality.
- With 24 samples per class and a 20% test split, the held-out test set has 4–5 items per class (8 items total in the 4-class run recorded in TESTING.md).

---

## 2. ZIP import

`POST /api/ml/datasets/import` — multipart form with `file` (the ZIP), optional `name`, optional `description`. UI: **ML Experiments → Import dataset ZIP**.

### Archive requirements

- A valid ZIP containing `manifest.csv` (columns `path`, `label`) and audio files.
- If several `manifest.csv` files exist, the shallowest one wins; its folder is the **prefix**. Only archive entries inside that prefix are considered for extraction, and the prefix is stripped from stored paths.
- Audio file extensions accepted: `.wav, .flac, .ogg, .aif, .aiff, .mp3, .m4a, .aac` (case-insensitive). Other files inside the prefix are ignored.
- `__MACOSX/` entries and files whose name starts with `._` are skipped.
- Absolute paths and any path containing `..` are rejected outright, as is any entry whose resolved target would escape the dataset's `audio/` folder (zip-slip protection).
- Entries are stored under `data/datasets/<id>/audio/`; the ZIP itself is written to `data/tmp/` first and removed afterwards.

### manifest.csv

- UTF-8 (BOM tolerated), parsed with Python's `csv.DictReader`; the header must contain `path` and `label` (case-insensitive, surrounding spaces stripped). Extra columns are ignored.
- Each row: `path` is relative to the manifest's folder, forward or back slashes accepted; `label` is trimmed and truncated to 80 characters.
- Rows with an empty `path` or `label` are skipped. Rows whose file was not extracted (not in the archive, wrong prefix, filtered by extension or size) are skipped. Duplicate `path` rows are skipped (first wins).
- Labels are sorted alphabetically; the manifest keeps `{path, label}` per item. Files are decoded lazily during feature extraction, so a broken audio file surfaces as an experiment failure with the file's path.

Example:

```text
my-dataset/
  manifest.csv
  audio/
    cat_01.wav
    cat_02.wav
    dog_01.wav
    dog_02.wav
```

```csv
path,label
audio/cat_01.wav,cat
audio/cat_02.wav,cat
audio/dog_01.wav,dog
audio/dog_02.wav,dog
```

Imported with no `name`, the dataset takes the ZIP filename without its extension.

### Validation and limits

| Rule | Value | Failure |
| --- | --- | --- |
| Maximum ZIP size | 300 MB | 400 |
| Maximum manifest size | 2 MB | 400 |
| Maximum extracted audio | 400 MB (sum of uncompressed entry sizes) | 400 |
| Maximum audio files in ZIP | 600 | 400 |
| Minimum valid manifest rows | 6 | 400 “Dataset needs at least 6 valid manifest rows pointing to audio files.” |
| Minimum classes | 2 | 400 “Dataset needs at least two classes.” |
| Not a ZIP / empty | — | 400 |
| Missing manifest / columns | — | 400 |

On any failure the partially created dataset directory and the temporary ZIP are removed; no dataset row is registered.

**Why these lower bounds?** Training requires each class to be present in train, validation and test, so every class needs at least 3 items; at least 6 items and 2 classes is the smallest useful imported dataset, and the trainer enforces the per-class rule afterwards.

---

## 3. What a dataset record contains

`GET /api/ml/datasets` returns, per dataset: `id` (12 hex), `name`, `description`, `source` (`synthetic` or `zip:<filename>`), `path` (relative to `data/`), `item_count`, `label_count`, `class_distribution` (`[{label, count}]`, sorted by label), `is_synthetic`, `created_at`, `features_cached` (whether any feature cache exists), and `items` on the detail endpoint (`GET /api/ml/datasets/{id}`).

The manifest is stored in SQLite as JSON; its SHA-256 over sorted `label\tpath` lines is recorded in every experiment trained on it, so you can tell whether a reproduced experiment used the same data.

### Feature cache

During training, features are computed once per item with `dsp.extract_feature_vector` (see [ML_MODELS.md](ML_MODELS.md) section 3.1) and saved to `data/datasets/<id>/features_v1_mfcc<N>.npz` (`X`, `y`, `labels`, `paths`). The cache key contains the feature version and `n_mfcc`, so changing `n_mfcc` or a future feature-vector version never reuses stale features. The second training run on the same dataset and `n_mfcc` is fast because it reads the cache. The cache is not invalidated automatically if you edit dataset files on disk by hand; delete the `.npz` file in that case.

---

## 4. Working with your own data: honest guidance

- Start with at least a few dozen items per class; the 6-item minimum only makes the trainer runnable.
- Put all items of the same recording session in one split if you can; SONORA's per-class random split can leak near-duplicate clips (e.g. overlapping segments of one lecture) into train and test, inflating scores.
- Audio is resampled to 22,050 Hz and reduced to 49 features per clip (MFCC statistics over the whole clip, no time localisation). The clip length is not fixed: the STFT statistics are computed over whatever frames the clip contains, so 0.6 s tones and 10 s field recordings are both accepted, but the vector does not encode duration directly.
- MP3/M4A/AAC items need FFmpeg on `PATH`; WAV/FLAC/OGG/AIFF are decoded by libsndfile.
- To remove a dataset use **Delete dataset** on the Datasets page (or `DELETE /api/ml/datasets/{id}`), which removes its row and the whole `data/datasets/<id>` folder (audio, manifest, cached features). It is refused with 409 `resource_in_use` while any experiment still references the dataset or a training job is using it: delete those experiments in ML Experiments first (they are listed in the error). There is no force delete; deleting rows or folders by hand behind the app's back leaves experiments that cannot be reproduced.

---

## 5. Dataset lifecycle at a glance

```text
synthetic request ──► generate WAVs + manifest ──► register row ─┐
ZIP upload ──► validate + extract ──► parse manifest ──► register ─┤
                                                                 ▼
                                           POST /api/ml/experiments
                                                                 │
                     features (cached .npz) ──► per-class seeded splits
                                                                 │
                                  StandardScaler + classifier fitted on train
                                                                 │
                                   validation + test metrics, artifact, row
```

**Deletion:** `DELETE /api/ml/datasets/{id}` (**Delete dataset** on the Datasets page) removes the folder and the row once no experiment references the dataset and no training job is queued or running for it; otherwise it is refused with 409 `resource_in_use` and lists the blocking experiments or jobs. Deleting an experiment (`DELETE /api/ml/experiments/{id}`, **Delete experiment** in ML Experiments) removes only that experiment and its artifact folder; the dataset stays.
