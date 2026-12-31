"""Shared pytest fixtures. Uses an isolated temporary data directory."""
from __future__ import annotations

import io
import os
import shutil
import tempfile
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

_TEST_DATA = tempfile.mkdtemp(prefix="sonora_pytest_")
os.environ["SONORA_DATA_DIR"] = _TEST_DATA
os.environ["SONORA_MAX_UPLOAD_MB"] = "20"


@pytest.fixture(scope="session")
def client():
    from fastapi.testclient import TestClient
    from app.main import app

    with TestClient(app) as test_client:
        yield test_client
    shutil.rmtree(_TEST_DATA, ignore_errors=True)


def sine(freq: float, duration: float, sr: int = 16000, amplitude: float = 0.5, phase: float = 0.0) -> np.ndarray:
    t = np.arange(int(round(duration * sr)), dtype=np.float64) / sr
    return (amplitude * np.sin(2 * np.pi * freq * t + phase)).astype(np.float32)


def wav_bytes(samples: np.ndarray, sr: int = 16000, subtype: str = "PCM_16") -> bytes:
    buffer = io.BytesIO()
    sf.write(buffer, samples, sr, format="WAV", subtype=subtype)
    return buffer.getvalue()


def upload_tone(client, freq: float = 440.0, duration: float = 1.0, sr: int = 16000, amp: float = 0.5, name: str | None = None):
    payload = wav_bytes(sine(freq, duration, sr, amp), sr)
    response = client.post("/api/audio", files={"file": (name or f"tone_{int(freq)}Hz.wav", payload, "audio/wav")})
    assert response.status_code == 201, response.text
    return response.json()
