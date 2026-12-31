"""Modular audio-processing pipeline execution engine.

The engine is a deterministic ordered node graph (linear chain). It has no
dependency on the frontend visual editor: saved definitions are plain JSON and
the same runner can be called from the API, scripts or tests.
"""
from __future__ import annotations

import json
import platform
import uuid
from typing import Any, Callable

import numpy as np

from .. import config
from ..core import dsp
from ..db import db, row_to_dict, utcnow
from ..errors import BadRequest, JobCancelled, NotFound, SonoraError
from . import audio_service, classification_service, processing_service

# Optional reporting hooks used by the background job engine. Synchronous callers leave them as None.
ProgressFn = Callable[[float, str | None], None]
LogFn = Callable[[str, str], None]
CancelFn = Callable[[], bool]

TRANSFORM_NODE_TYPES = {"gain", "normalize", "fade", "trim", "resample", "channels", "filter", "noise_reduce"}
ANALYSIS_NODE_TYPES = {"segment", "extract_features", "classify", "export"}
NODE_TYPES = TRANSFORM_NODE_TYPES | ANALYSIS_NODE_TYPES


def _pipeline_dict(row: Any) -> dict[str, Any]:
    item = row_to_dict(row)
    if item is None:
        raise NotFound("Pipeline not found.")
    item["definition"] = json.loads(item.pop("definition_json") or "{}")
    return item


def list_pipelines() -> list[dict[str, Any]]:
    with db() as conn:
        rows = conn.execute("SELECT * FROM pipelines ORDER BY updated_at DESC").fetchall()
    return [_pipeline_dict(r) for r in rows]


def get_pipeline(pipeline_id: str) -> dict[str, Any]:
    with db() as conn:
        row = conn.execute("SELECT * FROM pipelines WHERE id = ?", (pipeline_id,)).fetchone()
    if row is None:
        raise NotFound(f"Pipeline '{pipeline_id}' was not found.")
    return _pipeline_dict(row)


def save_pipeline(name: str, description: str, definition: dict[str, Any], pipeline_id: str | None = None) -> dict[str, Any]:
    nodes = definition.get("nodes") or []
    if not nodes:
        raise BadRequest("A pipeline needs at least one node.")
    for node in nodes:
        if node.get("type") not in NODE_TYPES:
            raise BadRequest(f"Unknown node type '{node.get('type')}'. Supported: {', '.join(sorted(NODE_TYPES))}.")
    # Keep definitions tidy: drop keys whose value is None (for example an unset label).
    nodes = [{key: value for key, value in node.items() if value is not None} for node in nodes]
    now = utcnow()
    clean = {"version": 1, "nodes": nodes}
    if pipeline_id:
        get_pipeline(pipeline_id)
        with db() as conn:
            conn.execute(
                "UPDATE pipelines SET name = ?, description = ?, definition_json = ?, updated_at = ? WHERE id = ?",
                (name.strip()[:120], description.strip()[:1000], json.dumps(clean), now, pipeline_id),
            )
        return get_pipeline(pipeline_id)
    new_id = uuid.uuid4().hex[:12]
    with db() as conn:
        conn.execute(
            "INSERT INTO pipelines (id, name, description, definition_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (new_id, name.strip()[:120], description.strip()[:1000], json.dumps(clean), now, now),
        )
    return get_pipeline(new_id)


def delete_pipeline(pipeline_id: str) -> dict[str, Any]:
    get_pipeline(pipeline_id)
    with db() as conn:
        conn.execute("DELETE FROM pipelines WHERE id = ?", (pipeline_id,))
    return {"deleted": True, "id": pipeline_id}


def _run_values(current: np.ndarray, sr: int) -> dict[str, Any]:
    return processing_service._brief(current, sr)  # shared low-level summary


def run_pipeline(
    asset_id: str,
    definition: dict[str, Any] | None = None,
    pipeline_id: str | None = None,
    name: str | None = None,
    *,
    progress: ProgressFn | None = None,
    log: LogFn | None = None,
    should_cancel: CancelFn | None = None,
) -> dict[str, Any]:
    def cancelled() -> bool:
        return bool(should_cancel is not None and should_cancel())

    source = audio_service.get_asset(asset_id)
    if definition is None:
        if not pipeline_id:
            raise BadRequest("Provide a pipeline definition or a pipeline_id.")
        definition = get_pipeline(pipeline_id)["definition"]
        definition = {"nodes": definition.get("nodes", []), "version": definition.get("version", 1)}
    nodes = definition.get("nodes") or []
    if not nodes:
        raise BadRequest("Pipeline definition has no nodes.")
    if cancelled():
        raise JobCancelled()
    if progress is not None:
        progress(0.02, "Loading audio")
    data, sr = audio_service.load_audio(asset_id)
    current = data.copy()
    current_sr = int(sr)
    logs: list[dict[str, Any]] = []
    analysis: dict[str, Any] = {"segments": None, "features": None, "classification": None}
    status = "completed"
    error: str | None = None
    output_asset: dict[str, Any] | None = None
    run_id = uuid.uuid4().hex[:12]
    created = utcnow()
    started_values = _run_values(current, current_sr)

    for index, node in enumerate(nodes):
        # Cooperative cancellation between nodes. A cancelled run writes no output and no pipeline_runs row.
        if cancelled():
            raise JobCancelled()
        node_id = str(node.get("id") or f"node-{index + 1}")
        node_type = str(node.get("type") or "").lower()
        params = node.get("params") or {}
        node_label = node.get("label") or node_type
        if progress is not None:
            progress(0.05 + 0.88 * index / len(nodes), f"Node {index + 1}/{len(nodes)}: {node_label}")
        entry: dict[str, Any] = {
            "index": index,
            "node_id": node_id,
            "type": node_type,
            "label": node.get("label") or node_type,
            "params": params,
            "status": "ok",
            "timestamp": utcnow(),
        }
        try:
            if node_type not in NODE_TYPES:
                raise BadRequest(f"Unknown node type '{node_type}'.")
            if node_type in TRANSFORM_NODE_TYPES:
                before = _run_values(current, current_sr)
                current, current_sr = processing_service._apply_one(current, current_sr, node_type, params)
                current = dsp.as_2d(current)
                after = _run_values(current, current_sr)
                entry["message"] = f"{node_type} applied"
                entry["details"] = {"before": before, "after": after}
            elif node_type == "segment":
                segments = dsp.segment_by_activity(
                    current, current_sr,
                    threshold_dbfs=float(params.get("threshold_dbfs", -40.0)),
                    min_silence_s=float(params.get("min_silence_s", 0.2)),
                    min_segment_s=float(params.get("min_segment_s", 0.1)),
                )
                analysis["segments"] = segments
                entry["message"] = f"Found {len(segments)} active segment(s)"
                entry["details"] = {"count": len(segments), "segments": segments[:100], "method": "energy_vad_20ms_frames"}
            elif node_type == "extract_features":
                n_fft = int(params.get("n_fft", 2048))
                hop = int(params.get("hop_length", 512))
                if not (256 <= n_fft <= 16384) or n_fft % 2 or not (32 <= hop <= n_fft):
                    raise BadRequest("extract_features requires even n_fft 256-16384 and hop_length 32..n_fft.")
                feats = dsp.extract_feature_vector(current, current_sr, n_mfcc=int(params.get("n_mfcc", 20)), n_fft=n_fft, hop_length=hop)
                feature_obj = {
                    "representation": "MFCC mean/std (skip c0) + spectral centroid/bandwidth/rolloff/flatness/flux mean/std + ZCR",
                    "n_mfcc": int(params.get("n_mfcc", 20)),
                    "dimension": int(feats.size),
                    "values": [round(float(v), 6) for v in feats],
                }
                analysis["features"] = feature_obj
                entry["message"] = f"Extracted {feats.size}-dimensional acoustic feature vector"
                entry["details"] = {"dimension": int(feats.size)}
            elif node_type == "classify":
                try:
                    result = classification_service.classify_samples(
                        current, current_sr,
                        top_k=int(params.get("top_k", 5)),
                        timeline=bool(params.get("timeline", False)),
                        window_s=float(params.get("window_s", 0.96)),
                        hop_s=float(params.get("hop_s", 0.48)),
                    )
                except SonoraError as exc:
                    raise BadRequest(exc.message) from exc
                analysis["classification"] = {"model": result["model"], "top": result["top"], "score_note": result["score_note"]}
                entry["message"] = "Classified locally with " + result["model"]
                entry["details"] = {"top": result["top"]}
            elif node_type == "export":
                entry["message"] = "Output WAV will be saved as a new processed asset."
                entry["details"] = {"format": "WAV", "encoding": "PCM 24-bit (handled after the final node)"}
            if not np.all(np.isfinite(current)):
                raise BadRequest("Processing produced invalid samples.")
        except Exception as exc:  # noqa: BLE001
            entry["status"] = "error"
            message = exc.message if isinstance(exc, SonoraError) else str(exc)
            entry["message"] = message
            logs.append(entry)
            if log is not None:
                log(f"Node {index + 1}/{len(nodes)} ({node_label}) failed: {message}", "error")
            status = "failed"
            error = f"Node {index + 1} ({node_id}, {node_type}): {message}"
            for skipped_index, skipped in enumerate(nodes[index + 1:], start=index + 1):
                logs.append({
                    "index": skipped_index, "node_id": str(skipped.get("id") or f"node-{skipped_index + 1}"),
                    "type": str(skipped.get("type") or "").lower(), "label": skipped.get("label") or skipped.get("type"),
                    "params": skipped.get("params") or {}, "status": "skipped", "message": "Not executed because an earlier node failed.",
                    "timestamp": utcnow(),
                })
            break
        logs.append(entry)
        if log is not None:
            log(f"Node {index + 1}/{len(nodes)} ({node_label}): {entry.get('message', entry['status'])}", "info")

    if status == "completed":
        if cancelled():
            raise JobCancelled()
        if progress is not None:
            progress(0.95, "Saving output WAV")
        try:
            output_asset = audio_service.save_audio_asset(
                current, current_sr, parent_id=asset_id, operation="pipeline: " + " -> ".join(str(n.get("type")) for n in nodes),
                name=(name or f"{source['name']} (pipeline)")[:160], kind="pipeline",
            )
        except Exception as exc:  # noqa: BLE001
            status = "failed"
            error = f"Export failed: {exc}"

    versions = {
        "sonora": config.APP_VERSION,
        "python": platform.python_version(),
        "numpy": np.__version__,
    }
    with db() as conn:
        conn.execute(
            "INSERT INTO pipeline_runs (id, pipeline_id, asset_id, status, logs_json, output_asset_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (run_id, pipeline_id, asset_id, status, json.dumps({"logs": logs, "analysis": analysis, "error": error, "versions": versions, "nodes": nodes, "source": source["name"]}), output_asset["id"] if output_asset else None, created),
        )
    return {
        "id": run_id,
        "pipeline_id": pipeline_id,
        "asset_id": asset_id,
        "status": status,
        "error": error,
        "logs": logs,
        "analysis": analysis,
        "output_asset": output_asset,
        "source_asset": source,
        "started_summary": started_values,
        "final_summary": _run_values(current, current_sr) if status == "completed" else None,
        "definition": {"version": 1, "nodes": nodes},
        "software_versions": versions,
        "created_at": created,
    }


def list_runs(limit: int = 50) -> list[dict[str, Any]]:
    with db() as conn:
        rows = conn.execute("SELECT * FROM pipeline_runs ORDER BY created_at DESC LIMIT ?", (int(limit),)).fetchall()
    output = []
    for row in rows:
        item = row_to_dict(row)
        assert item is not None
        data = json.loads(item.pop("logs_json") or "{}")
        item["node_count"] = len(data.get("nodes", []))
        item["error"] = data.get("error")
        output.append(item)
    return output
