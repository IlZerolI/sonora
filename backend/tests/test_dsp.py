"""Mathematical and behavioural tests for the pure DSP engine."""
from __future__ import annotations

import numpy as np
import pytest

from app.core import dsp


def test_dft_matches_fft():
    rng = np.random.default_rng(1)
    x = rng.normal(size=64)
    assert np.allclose(dsp.dft(x), np.fft.fft(x), atol=1e-9)


def test_fft_detects_440hz_sine():
    sr = 44100
    t = np.arange(sr) / sr
    x = (0.5 * np.sin(2 * np.pi * 440 * t))[:, None]
    result = dsp.fft_spectrum(x, sr)
    top = result["peaks"][0]
    assert abs(top["frequency_hz"] - 440.0) < 1.0
    assert 0.45 < top["magnitude"] < 0.55
    assert result["freqs"].shape == result["magnitude"].shape


def test_amplitude_statistics_and_clipping():
    sr = 16000
    x = (0.5 * np.sin(2 * np.pi * 100 * np.arange(sr) / sr))[:, None].astype(np.float32)
    stats = dsp.amplitude_stats(x, sr)
    overall = stats["overall"]
    assert abs(overall["peak"] - 0.5) < 1e-3
    assert abs(overall["rms"] - 0.5 / np.sqrt(2)) < 2e-3
    assert abs(overall["crest_factor_db"] - 3.0103) < 0.05
    assert overall["clipped_samples"] == 0
    assert overall["clipping_detected"] is False

    clipped = np.ones((100, 1), dtype=np.float32) * 1.5
    clip_stats = dsp.amplitude_stats(clipped, sr)["overall"]
    assert clip_stats["clipped_samples"] == 100
    assert clip_stats["clipping_detected"] is True
    assert clip_stats["clipped_ratio"] == 1.0


def test_silence_detection_intervals():
    sr = 16000
    tone = np.sin(2 * np.pi * 440 * np.arange(int(0.5 * sr)) / sr).astype(np.float32) * 0.5
    x = np.concatenate([tone, np.zeros(sr // 2, dtype=np.float32), tone])[:, None]
    stats = dsp.amplitude_stats(x, sr)
    assert stats["silence"]["silent_ratio"] == pytest.approx(1 / 3, abs=0.03)
    assert any(abs(a - 0.5) < 0.03 and abs(b - 1.0) < 0.03 for a, b in stats["silence"]["intervals"])


def test_snr_with_reference_region():
    sr = 16000
    rng = np.random.default_rng(4)
    n_total = 3 * sr
    rng_noise = np.random.default_rng(5)
    prefix = rng_noise.normal(0, 0.02, sr // 2)
    # Use the prefix as the noise source, then repeat it as the noise bed so the reference is exact.
    reps = int(np.ceil(n_total / prefix.size))
    noise = np.tile(prefix, reps)[:n_total]
    t = np.arange(n_total) / sr
    signal = noise + 0.4 * np.sin(2 * np.pi * 330 * t)
    data = np.stack([signal, signal], axis=1).astype(np.float32)
    stats = dsp.amplitude_stats(data, sr, noise_start_s=0.0, noise_end_s=0.4)
    expected = 20 * np.log10(np.sqrt(np.mean(signal ** 2)) / np.sqrt(np.mean(data[: int(0.4 * sr)] ** 2)))
    assert stats["snr"]["is_reference_based"] is True
    assert stats["snr"]["method"] == "noise_reference_region"
    assert abs(stats["snr"]["estimate_db"] - expected) < 0.3
    del rng


def test_stft_dimensions_and_windows():
    sr = 16000
    x = np.random.default_rng(2).normal(size=16000).astype(np.float32)
    spec = dsp.stft(x, sr, n_fft=512, hop_length=128)
    # center padding: (16000 + 512 - 512) / 128 + 1 = 126 frames, 257 bins
    assert spec.shape == (126, 257)
    assert np.iscomplexobj(spec)
    hann = dsp.get_window("hann", 8, periodic=True)
    rectangle = dsp.get_window("rect", 8, periodic=True)
    assert hann[0] == pytest.approx(0.0, abs=1e-12)
    assert np.allclose(rectangle, 1.0)
    assert np.all(hann >= 0)
    with pytest.raises(ValueError):
        dsp.get_window("not-a-window", 8)


def test_hann_reduces_spectral_leakage():
    sr = 16000
    t = np.arange(4096) / sr
    x = np.sin(2 * np.pi * 1000.37 * t + 0.3)  # deliberately off-bin
    rect = np.abs(dsp.stft(x, sr, n_fft=1024, hop_length=512, window="rect", center=False))
    hann = np.abs(dsp.stft(x, sr, n_fft=1024, hop_length=512, window="hann", center=False))
    # Far from the 1 kHz region (around bin 64 for sr=16000, n_fft=1024), Hann leakage is far lower.
    far = slice(160, 200)
    assert float(np.mean(hann[:, far])) < float(np.mean(rect[:, far])) * 0.5


def test_spectral_features_sine():
    sr = 16000
    t = np.arange(sr) / sr
    x = 0.6 * np.sin(2 * np.pi * 1000 * t)
    spec = dsp.stft(x, sr, n_fft=1024, hop_length=256)
    mag = np.abs(spec)
    feats = dsp.spectral_features(mag, sr, 1024)
    assert abs(float(np.mean(feats["centroid"])) - 1000.0) < 35.0
    assert float(np.mean(feats["bandwidth"])) < 200.0
    assert float(np.mean(feats["rolloff"])) >= 900.0
    assert float(np.mean(feats["flatness"])) < 0.1
    assert feats["flux"][0] == 0.0
    assert np.all(feats["flux"] >= 0)


def test_mel_filterbank_and_mfcc_shapes():
    bank = dsp.mel_filterbank(16000, 1024, n_mels=40, fmin=20.0, fmax=7800.0)
    assert bank.shape == (40, 513)
    assert np.all(bank >= 0)
    assert np.all(bank.sum(axis=1) > 0)
    spec = dsp.stft(np.random.default_rng(3).normal(size=16000), 16000, n_fft=1024, hop_length=256)
    mel = dsp.mel_spectrogram(np.abs(spec) ** 2, 16000, 1024, n_mels=40)
    assert mel.shape == (spec.shape[0], 40)
    coeffs = dsp.mfcc(np.abs(spec) ** 2, 16000, 1024, n_mfcc=20, n_mels=64)
    assert coeffs.shape == (spec.shape[0], 20)
    assert np.all(np.isfinite(coeffs))
    with pytest.raises(ValueError):
        dsp.mel_filterbank(16000, 1024, n_mels=10, fmin=5000, fmax=4000)


@pytest.mark.parametrize("scale", ["linear", "log", "mel"])
@pytest.mark.parametrize("representation", ["db", "magnitude", "power"])
def test_spectrogram_display_scales(scale, representation):
    sr = 16000
    x = np.stack([0.4 * np.sin(2 * np.pi * 440 * np.arange(sr * 2) / sr), 0.3 * np.sin(2 * np.pi * 1200 * np.arange(sr * 2) / sr)], axis=1).astype(np.float32)
    result = dsp.spectrogram_display(x, sr, n_fft=512, hop_length=128, scale=scale, representation=representation, n_mels=64, width=160, height=80)
    rows, cols = result["display_shape"]
    assert len(result["data"]) == rows == len(result["freqs"])
    assert all(len(row) == cols for row in result["data"]) == True
    assert cols == len(result["times"])
    assert rows <= 80 and cols <= 160
    assert np.all(np.diff(result["freqs"]) > 0)
    assert result["times"][0] == pytest.approx(0.0, abs=1e-6)
    assert result["times"][-1] == pytest.approx(2.0, abs=1e-3)
    assert result["vmax"] >= result["vmin"]
    if representation != "db":
        assert result["vmin"] >= 0


def test_resample_preserves_duration_and_pitch():
    sr = 44100
    t = np.arange(sr) / sr
    x = (0.5 * np.sin(2 * np.pi * 440 * t))[:, None].astype(np.float32)
    y = dsp.resample(x, sr, 16000)
    assert y.shape == (16000, 1)
    assert y.dtype == np.float32
    peak = dsp.fft_spectrum(y, 16000)["peaks"][0]["frequency_hz"]
    assert abs(peak - 440) < 2.0
    same = dsp.resample(x, sr, sr)
    assert np.array_equal(same, x)
    with pytest.raises(ValueError):
        dsp.resample(x, sr, 100)


def test_channel_conversion():
    stereo = np.array([[1.0, 0.0], [0.5, 0.5], [-1.0, 1.0]], dtype=np.float32)
    mono = dsp.convert_channels(stereo, "mono")
    assert mono.shape == (3, 1)
    assert np.allclose(mono[:, 0], [0.5, 0.5, 0.0])
    back = dsp.convert_channels(mono, "stereo")
    assert back.shape == (3, 2)
    assert np.allclose(back[:, 0], back[:, 1])
    with pytest.raises(ValueError):
        dsp.convert_channels(stereo, "surround")


def test_gain_normalize_fade_trim():
    sr = 8000
    x = (0.2 * np.sin(2 * np.pi * 200 * np.arange(sr) / sr))[:, None].astype(np.float32)
    gained = dsp.apply_gain(x, 6.0)
    assert np.max(np.abs(gained)) == pytest.approx(np.max(np.abs(x)) * 10 ** (6 / 20), rel=1e-4)
    normalized = dsp.normalize_peak(x, -1.0)
    assert np.max(np.abs(normalized)) == pytest.approx(10 ** (-1 / 20), rel=1e-5)
    faded = dsp.apply_fade(x, sr, 0.05, 0.05)
    assert abs(faded[0, 0]) < 1e-6
    assert abs(faded[-1, 0]) < 1e-6
    trimmed = dsp.trim(x, sr, 0.25, 0.5)
    assert trimmed.shape == (2000, 1)
    with pytest.raises(ValueError):
        dsp.normalize_peak(np.zeros((100, 1), dtype=np.float32))
    with pytest.raises(ValueError):
        dsp.apply_fade(x, sr, 0.7, 0.7)
    with pytest.raises(ValueError):
        dsp.trim(x, sr, 2.0, 3.0)


def test_filter_response_and_application():
    sr = 16000
    spec = {"family": "iir", "type": "lowpass", "cutoff_hz": 1000.0, "order": 4, "zero_phase": True}
    response = dsp.filter_response(spec, sr, n_points=300)
    freqs = np.asarray(response["freqs"])
    db = np.asarray(response["magnitude_db"])
    assert abs(db[np.argmin(np.abs(freqs - 100))]) < 0.5
    assert db[np.argmin(np.abs(freqs - 1000))] == pytest.approx(-6.02, abs=1.5)
    assert db[np.argmin(np.abs(freqs - 6000))] < -30

    low = (0.5 * np.sin(2 * np.pi * 100 * np.arange(sr) / sr))[:, None].astype(np.float32)
    high = (0.5 * np.sin(2 * np.pi * 4000 * np.arange(sr) / sr))[:, None].astype(np.float32)
    low_out = dsp.apply_filter(low, sr, spec)
    high_out = dsp.apply_filter(high, sr, spec)
    low_rms = np.sqrt(np.mean(low_out[1000:-1000] ** 2))
    high_rms = np.sqrt(np.mean(high_out[1000:-1000] ** 2))
    assert low_rms > 0.3
    assert high_rms < 0.01
    assert low_out.shape == low.shape


def test_fir_highpass_bandpass_bandstop_and_notch():
    sr = 16000
    fir_lp = {"family": "fir", "type": "lowpass", "cutoff_hz": 800.0, "order": 101, "window": "hamming"}
    resp = dsp.filter_response(fir_lp, sr, n_points=300)
    f = np.asarray(resp["freqs"])
    m = np.asarray(resp["magnitude_db"])
    assert m[np.argmin(np.abs(f - 100))] > -0.5
    assert m[np.argmin(np.abs(f - 4000))] < -40

    t = np.arange(sr) / sr
    x = (0.4 * np.sin(2 * np.pi * 300 * t) + 0.4 * np.sin(2 * np.pi * 2000 * t))[:, None].astype(np.float32)
    hp = dsp.apply_filter(x, sr, {"family": "iir", "type": "highpass", "cutoff_hz": 1200.0, "order": 4})
    spectrum = dsp.fft_spectrum(hp, sr)
    mags = dict((round(p["frequency_hz"]), p["magnitude"]) for p in spectrum["peaks"][:5])
    assert max(mags, key=lambda k: mags[k]) > 1500  # high-frequency component dominates after high-pass

    bp = dsp.apply_filter(x, sr, {"family": "iir", "type": "bandpass", "cutoff_low_hz": 1500.0, "cutoff_high_hz": 2500.0, "order": 4})
    peaks_bp = dsp.fft_spectrum(bp, sr)["peaks"]
    assert abs(peaks_bp[0]["frequency_hz"] - 2000) < 3

    notch = {"family": "iir", "type": "notch", "cutoff_hz": 1000.0, "q": 10.0, "order": 2}
    pure = (0.5 * np.sin(2 * np.pi * 1000 * t))[:, None].astype(np.float32)
    notched = dsp.apply_filter(pure, sr, notch)
    assert np.sqrt(np.mean(notched[2000:-2000] ** 2)) < 0.08
    notch_resp = dsp.filter_response(notch, sr, n_points=500)
    nf = np.asarray(notch_resp["freqs"])
    nm = np.asarray(notch_resp["magnitude_db"])
    assert nm[np.argmin(np.abs(nf - 1000))] < -20

    with pytest.raises(ValueError):
        dsp.apply_filter(x, sr, {"family": "iir", "type": "lowpass", "cutoff_hz": 9000.0, "order": 4})
    with pytest.raises(ValueError):
        dsp.apply_filter(x, sr, {"family": "fir", "type": "bandpass", "cutoff_low_hz": 300, "cutoff_high_hz": 3000, "order": 100})
    with pytest.raises(ValueError):
        dsp.apply_filter(x, sr, {"family": "iir", "type": "lowpass", "cutoff_hz": 1000.0, "order": 20})


def test_spectral_noise_reduction_reduces_steady_noise():
    sr = 16000
    rng = np.random.default_rng(11)
    n = 2 * sr
    noise = rng.normal(0, 0.03, n)
    t = np.arange(n) / sr
    # Tone burst from 0.6-1.2 s only, so the 1.6-2.0 s tail contains noise alone.
    signal = np.where((t > 0.6) & (t < 1.2), 0.4 * np.sin(2 * np.pi * 1000 * t), 0.0)
    x = (noise + signal)[:, None].astype(np.float32)
    out = dsp.spectral_noise_reduce(x, sr, noise_start_s=0.0, noise_end_s=0.4, reduction_db=18.0, sensitivity=1.5)
    assert out.shape == x.shape
    assert np.all(np.isfinite(out))
    noise_before = np.sqrt(np.mean(x[int(1.6 * sr):, 0] ** 2))
    noise_after = np.sqrt(np.mean(out[int(1.6 * sr):, 0] ** 2))
    assert noise_after < noise_before * 0.8  # at least ~2 dB reduction in the noise-only tail
    tone_after = np.sqrt(np.mean(out[int(0.8 * sr):int(1.0 * sr), 0] ** 2))
    assert tone_after > 0.2  # the tone inside the noise profile band is largely preserved
    with pytest.raises(ValueError):
        dsp.spectral_noise_reduce(x, sr, noise_start_s=3.0, noise_end_s=4.0)


def test_segment_by_activity_finds_two_regions():
    sr = 16000
    tone = 0.4 * np.sin(2 * np.pi * 440 * np.arange(int(0.4 * sr)) / sr).astype(np.float32)
    x = np.concatenate([tone, np.zeros(int(0.3 * sr), dtype=np.float32), tone])[:, None]
    segments = dsp.segment_by_activity(x, sr, threshold_dbfs=-40, min_silence_s=0.15, min_segment_s=0.1)
    assert len(segments) == 2
    assert segments[0]["start"] == pytest.approx(0.0, abs=0.03)
    assert segments[0]["end"] == pytest.approx(0.4, abs=0.03)
    assert segments[1]["start"] == pytest.approx(0.7, abs=0.04)
    assert segments[1]["end"] == pytest.approx(1.1, abs=0.05)
    assert dsp.segment_by_activity(np.zeros((sr, 1), dtype=np.float32), sr) == []


def test_zero_crossing_rate_and_feature_vector():
    sr = 16000
    x = np.sin(2 * np.pi * 100 * np.arange(sr) / sr)[:, None].astype(np.float32)
    assert dsp.zero_crossing_rate(x) == pytest.approx(2 * 100 / sr, abs=0.0015)
    vec = dsp.extract_feature_vector(x, sr, n_mfcc=20)
    assert vec.shape == (2 * 19 + 11,)
    assert np.all(np.isfinite(vec))
