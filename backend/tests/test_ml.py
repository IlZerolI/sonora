"""Dataset splitting, metric, reproducibility and artifact tests."""
from __future__ import annotations

import json
from pathlib import Path

import joblib
import numpy as np
import pytest

from app import config
from app.errors import BadRequest
from app.services import ml_service


@pytest.fixture(scope="module")
def dataset():
    # The service clamps synthetic datasets to at least 8 clips per class (4 classes -> 32 clips).
    return ml_service.create_synthetic_dataset("Test synthetic tones", samples_per_class=8, seed=123)


def test_synthetic_dataset_metadata(dataset):
    assert dataset["is_synthetic"] is True
    assert dataset["item_count"] == 32
    assert dataset["label_count"] == 4
    assert dataset["source"] == "synthetic"
    assert "Synthetic" in dataset["provenance_note"]
    counts = {row["label"]: row["count"] for row in dataset["class_distribution"]}
    assert counts == {"noise_burst": 8, "tone_high": 8, "tone_low": 8, "tone_mid": 8}
    for item in dataset["items"]:
        assert (Path(config.DATASET_DIR) / dataset["id"] / item["path"]).is_file()


def test_split_is_seeded_stratified_and_disjoint(dataset):
    X, y, labels, paths = ml_service.dataset_features(dataset["id"], n_mfcc=20)
    assert X.shape[0] == 32 and X.shape[1] == 49
    assert len(labels) == 4 and len(paths) == 32
    first = ml_service._split_dataset(y, labels, 0.25, 0.25, seed=99)
    second = ml_service._split_dataset(y, labels, 0.25, 0.25, seed=99)
    for key in ("train", "validation", "test"):
        assert np.array_equal(first[key], second[key])
        assert set(y[first[key]].tolist()) == {0, 1, 2, 3}
    sets = [set(first[key].tolist()) for key in ("train", "validation", "test")]
    assert sets[0].isdisjoint(sets[1]) and sets[0].isdisjoint(sets[2]) and sets[1].isdisjoint(sets[2])
    assert sum(len(s) for s in sets) == 32
    assert [len(first[key]) for key in ("train", "validation", "test")] == [16, 8, 8]
    with pytest.raises(BadRequest):
        ml_service._split_dataset(np.array([0, 0, 1, 1, 1]), ["a", "b"], 0.2, 0.2, 1)


def test_metric_calculations():
    labels = ["a", "b", "c"]
    y_true = np.array([0, 0, 1, 1, 2, 2])
    y_pred = np.array([0, 1, 1, 1, 2, 0])
    y_prob = np.eye(3)[y_true] * 0.8 + 0.1 / 3
    metrics = ml_service._metrics(y_true, y_pred, y_prob, labels)
    assert metrics["accuracy"] == pytest.approx(4 / 6)
    cm = np.asarray(metrics["confusion_matrix"])
    assert cm.shape == (3, 3)
    assert cm.sum() == 6
    assert cm.trace() == 4
    # class a: predicted at indices 0 and 5, true at indices 0 and 1 -> tp=1, fp=1, fn=1
    row_a = next(r for r in metrics["per_class"] if r["label"] == "a")
    assert row_a["precision"] == pytest.approx(0.5)
    assert row_a["recall"] == pytest.approx(0.5)
    assert row_a["f1"] == pytest.approx(0.5)
    assert row_a["support"] == 2
    assert metrics["roc_auc_ovr_macro"] is not None and metrics["roc_auc_ovr_macro"] > 0.8
    assert metrics["pr_auc_macro"] is not None
    assert len(metrics["roc_curves"]) == 3 and len(metrics["pr_curves"]) == 3
    # one-class split: ROC-AUC is undefined and must not be fabricated
    single = ml_service._metrics(np.array([0, 0]), np.array([0, 1]), np.array([[0.8, 0.2], [0.6, 0.4]]), ["a", "b"])
    assert single["roc_auc_ovr_macro"] is None
    assert any("single class" in n.lower() for n in single["notes"])


def test_train_reproduce_and_predict(dataset):
    experiment = ml_service.train_experiment(
        name="Logistic smoke", dataset_id=dataset["id"], model_type="logistic_regression",
        test_size=0.25, validation_size=0.25, random_state=7, n_mfcc=20,
    )
    assert experiment["status"] == "completed"
    results = experiment["results"]
    assert results["splits"]["train"]["total"] == 16
    assert results["splits"]["validation"]["total"] == 8
    assert results["splits"]["test"]["total"] == 8
    assert results["test"]["accuracy"] == pytest.approx(1.0)
    assert results["test"]["macro_f1"] == pytest.approx(1.0)
    assert results["feature_dimension"] == 49
    assert experiment["config"]["random_state"] == 7
    assert experiment["config"]["software_versions"]["scikit-learn"]

    artifact = joblib.load(ml_service.experiment_artifact_path(experiment["id"]))
    assert artifact["labels"] == dataset["classes"]
    assert artifact["experiment_id"] == experiment["id"]
    assert (Path(config.EXPERIMENT_DIR) / experiment["id"] / "config.json").is_file()

    reproduced = ml_service.reproduce_experiment(experiment["id"])
    assert reproduced["config"]["reproduced_from"] == experiment["id"]
    assert reproduced["results"]["test"]["accuracy"] == pytest.approx(results["test"]["accuracy"])
    assert reproduced["results"]["test"]["macro_f1"] == pytest.approx(results["test"]["macro_f1"])
    assert reproduced["results"]["test"]["confusion_matrix"] == results["test"]["confusion_matrix"]
    assert reproduced["config"]["dataset_manifest_sha256"] == experiment["config"]["dataset_manifest_sha256"]

    # Prediction API on a synthetic asset using the trained artifact.
    from app.services import audio_service

    sample_path = Path(config.DATASET_DIR) / dataset["id"] / dataset["items"][12]["path"]
    data, sr = __import__("app.core.audio_io", fromlist=["decode_audio"]).decode_audio(sample_path)
    asset = audio_service.save_audio_asset(data, sr, parent_id=None, operation="test fixture", name="synthetic sample", kind="processed")
    prediction = ml_service.predict_with_experiment(experiment["id"], asset["id"])
    assert prediction["predicted_label"] in dataset["classes"]
    assert len(prediction["scores"]) == 4
    assert sum(s["score"] for s in prediction["scores"]) == pytest.approx(1.0, abs=1e-5)


def test_model_loading_failure_is_reported(dataset):
    experiment = ml_service.train_experiment(
        name="Corrupt me", dataset_id=dataset["id"], model_type="random_forest",
        test_size=0.25, validation_size=0.25, random_state=1, n_mfcc=20, hyperparameters={"n_estimators": 20},
    )
    artifact = ml_service.experiment_artifact_path(experiment["id"])
    artifact.write_bytes(b"not a joblib artifact")
    with pytest.raises(BadRequest) as excinfo:
        ml_service.predict_with_experiment(experiment["id"], "does-not-matter")
    assert "Could not load model artifact" in str(excinfo.value)


def test_invalid_model_configuration(dataset):
    with pytest.raises(BadRequest):
        ml_service.train_experiment(name="bad", dataset_id=dataset["id"], model_type="neural_magic")
    with pytest.raises(BadRequest):
        ml_service.train_experiment(name="bad", dataset_id=dataset["id"], model_type="logistic_regression", test_size=0.6)
    with pytest.raises(BadRequest):
        ml_service.train_experiment(name="bad", dataset_id=dataset["id"], model_type="logistic_regression", hyperparameters={"C": -5})
