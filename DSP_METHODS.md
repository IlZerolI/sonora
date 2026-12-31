# SONORA DSP Methods

All algorithms live in `backend/app/core/dsp.py` (pure NumPy/SciPy, no I/O) and are exposed through `services/analysis_service.py`, `services/processing_service.py` and `services/pipeline_service.py`. Tests for these methods are in `backend/tests/test_dsp.py`.

**Conventions**

- Audio arrays are `float32` shaped `(samples, channels)`; 1.0 is full scale (0 dBFS). Mono is the mean of channels unless stated.
- Amplitude in dB: `20·log10(max(|x|, 1e-12))`. Power in dB: `10·log10(max(P, 1e-12))`. A floor of `1e-12` (-240 dB) prevents `log(0)`.
- STFT output shape is `(frames, n_fft/2 + 1)`, complex.
- Windows available: `hann`, `hamming`, `blackman`, `blackmanharris`, `rect`. STFT/framing uses periodic windows; single-record FFT uses a symmetric window.

---

## 1. Amplitude statistics (`amplitude_stats`, `GET /api/audio/{id}/stats`)

Computed per channel and on the mono mix:

| Quantity | Definition |
| --- | --- |
| Peak | `max(abs(x))`; `peak_dbfs = 20·log10(peak)`. |
| RMS | `sqrt(mean(x²))`; `rms_dbfs = 20·log10(rms)`. |
| Mean / DC offset | `mean(x)`. |
| Crest factor | `peak / rms` (linear and dB). |
| Peak-to-RMS | `peak_dbfs − rms_dbfs`. |
| Clipping | Samples counted where `abs(x) ≥ 0.999`; `clipping_detected` if any. |
| Dynamic range (P95−P10) | `20·log10(P95(abs(x))) − 20·log10(P10(abs(x)))` over non-silent spread; this is a spread indicator, not a noise-floor measurement. |
| Silence | 20 ms non-overlapping frames; a frame is silent when its RMS < −60 dBFS. Contiguous silent frames become intervals `[start, end]`; `silent_ratio` = silent seconds / duration. |
| SNR estimate | **With a noise reference** (`noise_start_s`, `noise_end_s`): `SNR = 20·log10(rms_overall / rms_noise_region)`, `method = "noise_reference_region"`, `is_reference_based = true`. **Without one:** the 10th percentile of non-zero 20 ms frame RMS values is used as the noise floor, `method = "estimated_from_quietest_frames"`, `is_reference_based = false`. The UI labels it "SNR estimate". |

SNR is `null` when either level is numerically zero. The estimate without a reference is biased by how much of the recording is speech/active signal; it is never presented as a measured SNR.

## 2. Frequency analysis (`fft_spectrum`, `GET /api/audio/{id}/spectrum`)

1. Mix to mono; if longer than 4,000,000 samples (about 181 s at 22.05 kHz / 250 s at 16 kHz) analyse the first 4,000,000 and set `truncated = true` (reported to the client with a note).
2. Remove the mean (DC).
3. Window with the chosen window (default Hann, symmetric), zero-pad to `n_fft`. If `n_fft` is omitted: `max(4096, next_pow2(n))`, capped at `2^21`.
4. `X = rfft(x·w, n_fft)`; amplitude `|X| / Σw`, with interior bins (all non-DC bins except Nyquist for even `n_fft`) multiplied by 2 for the one-sided amplitude spectrum. Power = amplitude².
5. PSD = `|X|² / (fs·Σw²)` in units²/Hz with the same one-sided doubling.
6. Peaks: `scipy.signal.find_peaks` on magnitude with a minimum spacing of 20 Hz, frequencies ≥ 20 Hz, strongest 6 returned with magnitude (linear and dB).
7. For display the service keeps bins ≥ 20 Hz and reduces to `points` (default 1200, 64–4000): in linear mode it **max-pools** adjacent bins so narrow peaks survive; in log-frequency mode it interpolates linear magnitude onto a geometric grid (20 Hz → Nyquist) before converting to dB. Response includes `frequency_resolution_hz = fs/n_fft`.

`dft(x)` implements the direct `O(N²)` sum only as an educational reference; a unit test checks it matches the FFT and that a 440 Hz sine peaks at the right bin.

## 3. STFT, spectrogram display and mel/MFCC

### 3.1 STFT (`stft`)
- Reflect-pads `n_fft/2` samples on both sides when `center=True` (constant padding if the signal is shorter than the pad; signals shorter than `n_fft` are zero-padded).
- Frames via sliding window of length `n_fft` every `hop_length` samples, multiplied by a periodic window, then `rfft`.
- Frame times: `k·hop/fs` (plus half a hop when centered). Frequency bins: `rfftfreq(n_fft, 1/fs)`.

### 3.2 Mel scale and filterbank (`hz_to_mel`, `mel_filterbank`, `mel_spectrogram`, `mfcc`)
- **HTK mel scale:** `m = 2595·log10(1 + f/700)`, inverse `f = 700·(10^(m/2595) − 1)`.
- **Filterbank:** `n_mels + 2` equally spaced mel points between `fmin` (default 0) and `fmax` (default Nyquist); triangular filters on FFT bin centres using the standard bin formula `floor((n_fft+1)·f/fs)`; each triangle is area-normalised Slaney-style by `2/(f[m+1] − f[m−1])`. Output shape `(n_mels, bins)`; degenerate left/centre/right bins are nudged apart so every filter has support.
- **Mel spectrogram:** `power @ bank.T` → `(frames, n_mels)`.
- **MFCC:** `log(max(mel_power, 1e-12))`, then orthonormal DCT-II along the mel axis (`scipy.fft.dct(..., norm="ortho")`), keeping the first `n_mfcc` coefficients (c0…cN−1). Defaults: `n_fft=2048`, `hop=512`, `n_mels=64` (raised to at least `n_mfcc`).

### 3.3 Spectrogram for display (`spectrogram_display`, `GET /api/audio/{id}/spectrogram`)
1. Compute the STFT power `|X|²` with the requested `n_fft` (even, 32–32768), `hop_length` (1–16384), window (Hann default). The service caps the complex STFT at roughly 15 million values: if `ceil(n/hop)+1 > max_frames` (`min(16000, max(500, 15_000_000 // (n_fft/2+1)))`), it raises the effective hop and returns `hop_adjusted = true`, `effective_hop_length` and `hop_note`.
2. Map frequency to the chosen axis:
   - **mel** (default): project power onto `n_mels` mel filters (8–256, default 96); rows are mel-band centres.
   - **log**: interpolate log-power onto a geometric grid from `max(fmin, 20 Hz)` to `fmax` with `height` points (`exp(`) of the interpolated log value).
   - **linear**: keep bins inside `[fmin, fmax]`, max-pool to at most `height` rows.
3. Max-pool across frequency to `height` rows where needed (so narrow partials are not averaged away), then **mean-pool across time to `width` columns while still in linear power**. dB conversion happens only after pooling; averaging dB values directly would distort energy.
4. Representation: `db` → `10·log10(max(P, 1e-12))`, clipped to `[vmax − dynamic_range_db, vmax]` where `vmax` is the maximum displayed value and the range is 10–160 dB (default 80); `magnitude` → `sqrt(P)`; `power` → `P`.
5. Response: `data` as `[frequency][time]`, real axes `freqs` and `times`, `vmin/vmax`, unit, `frequency_resolution_hz = fs/n_fft`, `time_resolution_s = hop/fs`, `window_duration_s = n_fft/fs`, `frames`, `bins`, `display_shape`.

### 3.4 Spectral features (`spectral_features`, `GET /api/audio/{id}/features`)
Computed per STFT frame from magnitude `M` and power `S = M²` with frequency bins `f`:

| Feature | Formula | Unit |
| --- | --- | --- |
| Centroid | `Σ f·S / Σ S` | Hz |
| Bandwidth | `sqrt(Σ (f − centroid)²·S / Σ S)` | Hz |
| Rolloff (85%) | smallest `f` where cumulative power ≥ 0.85·total | Hz |
| Flatness | `exp(mean(ln(S + ε))) / mean(S + ε)` (geometric / arithmetic mean) | 0–1 ratio |
| Flux | `‖M̂[t] − M̂[t−1]‖₂` where `M̂ = M / ‖M‖₂` per frame; first frame = 0 | normalised L2 change |
| Zero-crossing rate | sign changes of the mono signal / (N − 1) | crossings per sample |

The features endpoint uses STFT parameters `n_fft` 256–16384 (even), `hop_length` 32…`n_fft`, `n_mels` 8–256, `n_mfcc` 8–64 (defaults 2048 / 512 / 64 / 20). It returns mean/std/min/max for each spectral feature, a down-sampled centroid and flatness series (≤160 points) for charts, and mean/std for every MFCC coefficient. The raw per-frame matrices are not sent to the browser.

## 4. Filters (`normalize_filter_spec`, `_design_filter`, `apply_filter`, `filter_response`)

### 4.1 Specification (`FilterSpec`)
| Field | Default | Allowed |
| --- | --- | --- |
| `family` | `iir` | `iir` (Butterworth, second-order sections) or `fir` (windowed-sinc) |
| `type` | `lowpass` | `lowpass, highpass, bandpass, bandstop, notch` |
| `cutoff_hz` | 1000 | 0 < f < Nyquist (low/high-pass cutoff; notch centre) |
| `cutoff_low_hz`, `cutoff_high_hz` | 300, 3400 | 0 < low < high < Nyquist (band-pass / band-stop) |
| `order` | 4 (IIR) / 101 (FIR) | IIR 1–12; FIR tap count 3–4097 (odd for band/notch filters) |
| `q` | 8 | > 0.1 (notch only) |
| `zero_phase` | `true` | true → forward-backward filtering |
| `window` | `hamming` | FIR only: `hamming, hann, blackman, kaiser` (Kaiser β = 8.6) |

**Notch** is implemented as a band-stop whose edges are `f0 ± f0/(2Q)`; edges that reach ≤ 0 Hz or ≥ Nyquist are rejected with a clear message ("increase Q or change the centre frequency").

### 4.2 Design
- **IIR:** `scipy.signal.butter(order, cutoff, btype, output="sos", fs=fs)`. Filters are designed at the asset's actual sample rate.
- **FIR:** `scipy.signal.firwin(numtaps=order, cutoff, pass_zero=…, window=…, fs=fs)`; `pass_zero` is true for low-pass, band-stop and notch. Odd tap counts are enforced for band filters to avoid a zero at Nyquist.

### 4.3 Application
- **IIR, zero-phase:** `sosfiltfilt` with SciPy's default odd-extension padding length; if the recording is shorter than that padding, it falls back to causal `sosfilt` (documented in the UI).
- **IIR, causal:** `sosfilt`.
- **FIR, zero-phase:** `filtfilt(b, [1], x)` when the signal is longer than `3·len(b)`; otherwise causal `lfilter`.
- Channels are filtered independently along the sample axis; output is `float32`.

Zero-phase (forward-backward) filtering squares the magnitude response (twice the dB attenuation, i.e. an order-4 Butterworth behaves like an 8th-order magnitude roll-off) and cancels phase distortion. The UI and API expose this explicitly.

### 4.4 Frequency response (`filter_response`, `POST /api/audio/{id}/filter-response`)
Evaluated by `sosfreqz` / `freqz` on 32–2000 (default 400) log-spaced frequencies from `min(10 Hz, fs/4)` to Nyquist at the asset's sample rate, **without modifying audio**. For zero-phase designs the plotted magnitude is `|H|²` and the phase is zero, matching what is actually applied. Coefficients (`b` or `sos`) are returned too. This endpoint backs the Filters page response plot and is covered by tests.

## 5. Non-destructive transforms (`processing_service`, `POST /api/audio/{id}/process`)

| Op | Parameters (defaults) | Behaviour |
| --- | --- | --- |
| `gain` | `gain_db` (0) | Multiply samples by `10^(dB/20)`. No clipping applied (values may exceed 1.0 in float; derive/normalise afterwards). |
| `normalize` | `target_dbfs` (−1.0) | Scale so the absolute peak equals `10^(target/20)`; target −60…0 dBFS. A silent signal is rejected. |
| `fade` | `fade_in_s` (0), `fade_out_s` (0) | Raised-cosine ramps: in `0.5 − 0.5·cos(π·t)` from 0→1, out `0.5 + 0.5·cos(π·t)` from 1→0, with `t` linearly spanning [0, 1]; lengths rounded to samples. `fade_in + fade_out` cannot exceed duration. |
| `trim` | `start_s` (0), `end_s` (optional) | Sample-accurate slicing `[round(start·fs), round(end·fs))`; start beyond the end or an empty region is rejected. |
| `resample` | `target_sample_rate` (16000) | Polyphase rational resampling (`scipy.signal.resample_poly`) with the reduced ratio `target/gcd : fs/gcd`; target 4000–192000 Hz; returns new sample rate. |
| `channels` | `mode` (`mono`) | `mono`: mean of channels. `stereo`: mono → duplicated to two channels; stereo unchanged; more than 2 channels → first two. |
| `filter` | `FilterSpec` fields | See section 4. |
| `noise_reduce` | `noise_start_s` (0), `noise_end_s` (0.3), `reduction_db` (12), `sensitivity` (1.5), `n_fft` (1024), `hop_length` (256) | Experimental spectral gating, below. |

Each step is applied to the in-memory working copy in order; after every step a summary is logged (`sample_rate`, `channels`, `num_samples`, `duration`, `peak`, `peak_dbfs`, `rms`, `rms_dbfs`). After the chain the result is written as a **new** 24-bit PCM WAV asset with `parent_id` and `operation = "op1 -> op2"; the source is not modified.

### 5.1 Spectral-gating noise reduction (experimental)
For each channel independently:
1. STFT with Hann window, `n_fft` 1024, hop 256 (`scipy.signal.stft`, zero-padded).
2. Noise profile = mean magnitude over frames whose centre time lies in `[noise_start_s, noise_end_s)`; if no frame centre falls inside, the frame nearest the region's midpoint is used. The region is assumed to contain **noise only**.
3. Threshold `T = sensitivity · noise_profile`; gain mask `g = clip((|X| − T) / max(|X|, ε), 10^(−reduction_db/20), 1)`. Bins below threshold get the floor gain; bins more than `(1 − 10^(−reduction/20))` above it pass unchanged.
4. Inverse STFT with the same window/hop (`boundary=True` to mirror the zero padding); output trimmed/padded to the input length.

`reduction_db` is limited to 0–60 dB; `sensitivity` > 0. The method can lower steady background noise, but it also attenuates quiet signal components and can produce isolated time-frequency "musical noise" artifacts. A unit test checks that steady noise is reduced; it is not a substitute for a trained denoiser and is labelled experimental in the UI.

## 6. Activity segmentation (`segment_by_activity`)

Simple energy VAD, also used by the `segment` pipeline node:
1. Mono, 20 ms non-overlapping frames, RMS per frame.
2. A frame is active when `RMS ≥ 10^(threshold_dbfs/20)` (default −40 dBFS).
3. Contiguous active runs separated by fewer than `min_silence_s` (default 0.2 s) worth of frames are merged.
4. Segments shorter than `min_segment_s` (default 0.1 s) are dropped; boundaries are clamped to duration.

This is not speech detection: steady music or noise above the threshold is "active". The API returns `method = "energy_vad_20ms_frames"` and the parameters used.

## 7. Fixed feature vector for ML (`extract_feature_vector`)

Deliberately a compact, deterministic, **unlearned** baseline representation (not an embedding):

1. Convert to mono and resample to 22,050 Hz if needed; pad to at least 256 samples.
2. STFT: `n_fft=2048`, `hop_length=512`, Hann; magnitude `M`, power `M²`.
3. MFCC with `n_mfcc` (13–40, default 20; values below 13 are raised to 13) and `n_mels = max(64, n_mfcc)`. For coefficients c1…c(n_mfcc−1) (c0 excluded — it carries overall loudness): **mean and standard deviation** → `2·(n_mfcc − 1)` values.
4. Spectral features centroid, bandwidth, rolloff, flatness, flux: **mean and standard deviation** each → 10 values.
5. Zero-crossing rate → 1 value.

Total dimension = `2·n_mfcc + 9` (**49** at the default `n_mfcc=20`; 35 at 13, 89 at 40). NaNs/infinities are replaced by 0. The same function is used for dataset items, pipeline `extract_features` nodes and single-asset prediction, so training and inference features cannot drift apart.

## 8. Waveform envelope (`peak_envelope`, `GET /api/audio/{id}/waveform`)

For each channel, the recording is split into `buckets` (32–8000, default 1600) equal sample ranges; each bucket returns `min`, `max` and `rms`. The frontend draws min/max bars plus an RMS overlay and never receives full PCM. The browser uses the same envelope to translate pointer positions into time; exact sample boundaries are computed again on the server when trimming.

## 9. Bosnian text normalisation and error rates (`services/bosnian_service.py`)

### 9.1 Normalisation (`normalize_text`)
Standard mode (`normalization="standard"`, the default):
1. Unicode NFC; lowercase.
2. Curly apostrophes (right single quote, left single quote, modifier letter apostrophe, grave accent, acute accent) → straight `'`; apostrophes are kept as word characters.
3. **Diacritics are preserved** by default. With `fold_diacritics=true` (for sensitivity analysis only): `č→c, ć→c, đ→dj, š→s, ž→z`.
4. Punctuation → space; underscores → space.
5. Collapse whitespace and trim.

`normalization="none"` only collapses whitespace — no case folding, no punctuation removal.

### 9.2 WER and CER (`error_metrics`, `POST /api/bosnian/evaluate`)
- **WER** = `(S + D + I) / N_ref_words` from a minimum-edit-distance alignment of normalised word tokens (Levenshtein DP with backtrace). Token comparisons are exact; with diacritics preserved, `cuo` vs `čuo` is one substitution.
- **CER** = edit distance between the normalised strings **with spaces removed**, divided by the number of reference characters. Character operations are backtraced (substitutions, deletions, insertions).
- Empty reference: rate is 0 when the hypothesis is also empty, otherwise 1.0, and `reference_empty=true` is set.
- Alignment pairs longer than about 25 million cells are rejected (400) to bound memory; returned operations are trimmed to 250 (words) / 500 (characters).
- **Diacritic sensitivity:** when diacritics are preserved, the result includes the WER/CER that would be obtained with folding, so users can see how much of the error is diacritic-only. When folding is already on this field is `null`.

Example (verified in the UI): reference `Čuo sam šum rijeke i pjesmu ptica.` vs hypothesis `Cuo sam sum rijeke i pjesmu ptica.` → preserved: WER 28.57% (2 edits / 7 words), CER 7.41% (2 edits / 27 characters), S=2 D=0 I=0; folded: WER 0.00%, CER 0.00%.

### 9.3 Corpus evaluation (`evaluate_corpus`, `POST /api/bosnian/benchmark`)
Each segment is evaluated with the same normalisation; corpus WER/CER are **pooled**: total edits divided by total reference units across all segments. Per-segment percentages are never averaged. The benchmark record stores dataset name, model name, normalisation settings, pooled metrics, per-segment results and creation time. WER/CER measure agreement with a human reference; they are not model confidence scores.

## 10. Precision, performance and limits

- Working precision is `float64` inside the DSP functions; arrays are returned/stored as `float32`; derived WAVs are written as 24-bit integer PCM (libsndfile clips to [−1, 1) if a float value exceeds full scale after a positive gain or filter overshoot).
- Spectral-gating noise reduction and `peak_envelope` loop over frames/buckets in Python; acceptable for typical lengths (seconds to a few minutes), slower for very long files.
- YAMNet and Whisper resample to 16 kHz internally with the same polyphase resampler and only normalise level if the peak exceeds 1.0 (Whisper: scaled to 0.98); neither applies automatic gain or denoising to your stored files.
