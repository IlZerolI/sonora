"""Bosnian text normalisation and ASR error metrics (WER, CER, character alignment).

Rules are deterministic and documented in DSP_METHODS.md / UI. Corpus-level
WER and CER are computed from summed edits and summed reference units, never by
averaging per-segment percentages.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Any

from ..db import db, row_to_dict, utcnow
from ..errors import BadRequest

APOSTROPHE_MAP = str.maketrans({chr(0x2019): "'", chr(0x2018): "'", chr(0x02BC): "'", chr(0x0060): "'", chr(0x00B4): "'"})
DIACRITIC_FOLD = str.maketrans({"č": "c", "ć": "c", "đ": "dj", "š": "s", "ž": "z"})
_PUNCT_RE = re.compile(r"[^\w\s']", flags=re.UNICODE)


def normalize_text(text: str, standard: bool = True, fold_diacritics: bool = False) -> str:
    """Normalise Bosnian/Croatian/Serbian Latin text for error-rate scoring.

    Standard mode: NFC, lowercase, curly apostrophes -> ', diacritics preserved
    unless fold_diacritics=True (č/ć -> c, đ -> dj, š -> s, ž -> z), punctuation
    replaced by spaces, underscores -> spaces, whitespace collapsed.
    """
    value = str(text or "")
    if not standard:
        return re.sub(r"\s+", " ", value).strip()
    value = unicodedata.normalize("NFC", value).lower().translate(APOSTROPHE_MAP)
    if fold_diacritics:
        value = value.translate(DIACRITIC_FOLD)
    value = _PUNCT_RE.sub(" ", value)
    value = value.replace("_", " ")
    return re.sub(r"\s+", " ", value).strip()


def edit_operations(reference: str, hypothesis: str) -> dict[str, Any]:
    """Levenshtein alignment with counts and a backtraced operation list."""
    ref, hyp = str(reference), str(hypothesis)
    n, m = len(ref), len(hyp)
    if n * m > 25_000_000:
        raise BadRequest("Sequence pair is too long for exact alignment (limit ~25 million cells).")
    # dp[i][j] = distance between ref[:i] and hyp[:j]
    dp = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        dp[i][0] = i
    for j in range(m + 1):
        dp[0][j] = j
    for i in range(1, n + 1):
        ri = ref[i - 1]
        row, prev = dp[i], dp[i - 1]
        for j in range(1, m + 1):
            cost = 0 if ri == hyp[j - 1] else 1
            row[j] = min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
    ops: list[dict[str, str]] = []
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and dp[i][j] == dp[i - 1][j - 1] + (0 if ref[i - 1] == hyp[j - 1] else 1):
            kind = "equal" if ref[i - 1] == hyp[j - 1] else "replace"
            ops.append({"op": kind, "ref": ref[i - 1], "hyp": hyp[j - 1]})
            i -= 1
            j -= 1
        elif i > 0 and dp[i][j] == dp[i - 1][j] + 1:
            ops.append({"op": "delete", "ref": ref[i - 1], "hyp": ""})
            i -= 1
        else:
            ops.append({"op": "insert", "ref": "", "hyp": hyp[j - 1]})
            j -= 1
    ops.reverse()
    substitutions = sum(1 for o in ops if o["op"] == "replace")
    deletions = sum(1 for o in ops if o["op"] == "delete")
    insertions = sum(1 for o in ops if o["op"] == "insert")
    return {
        "ops": ops,
        "substitutions": substitutions,
        "deletions": deletions,
        "insertions": insertions,
        "edits": substitutions + deletions + insertions,
        "reference_length": n,
        "hypothesis_length": m,
    }


def _rate(edits: int, reference_length: int, hypothesis_length: int) -> tuple[float, bool]:
    if reference_length == 0:
        return (0.0 if hypothesis_length == 0 else 1.0), True
    return float(edits / reference_length), False


def error_metrics(reference: str, hypothesis: str, standard: bool = True, fold_diacritics: bool = False) -> dict[str, Any]:
    """Word and character error rates with a transparent normalisation record."""
    ref_norm = normalize_text(reference, standard=standard, fold_diacritics=fold_diacritics)
    hyp_norm = normalize_text(hypothesis, standard=standard, fold_diacritics=fold_diacritics)
    ref_words = ref_norm.split() if ref_norm else []
    hyp_words = hyp_norm.split() if hyp_norm else []
    # Word-level alignment treats tokens as symbols, so spaces inside tokens are irrelevant.
    word_ops = _token_alignment(ref_words, hyp_words)
    word_sub = sum(1 for o in word_ops if o["op"] == "replace")
    word_del = sum(1 for o in word_ops if o["op"] == "delete")
    word_ins = sum(1 for o in word_ops if o["op"] == "insert")
    word_edits = word_sub + word_del + word_ins
    wer, word_ref_empty = _rate(word_edits, len(ref_words), len(hyp_words))

    ref_chars = ref_norm.replace(" ", "")
    hyp_chars = hyp_norm.replace(" ", "")
    char_align = edit_operations(ref_chars, hyp_chars)
    cer, char_ref_empty = _rate(char_align["edits"], char_align["reference_length"], char_align["hypothesis_length"])

    return {
        "normalization": {
            "standard": bool(standard),
            "fold_diacritics": bool(fold_diacritics),
            "rules": "NFC, lowercase, curly->straight apostrophes, punctuation->space, whitespace collapse"
            + (", diacritics folded (č/ć→c, đ→dj, š→s, ž→z)" if fold_diacritics else ", diacritics preserved"),
        },
        "reference_normalized": ref_norm,
        "hypothesis_normalized": hyp_norm,
        "wer": {
            "value": wer,
            "percent": wer * 100.0,
            "substitutions": word_sub,
            "deletions": word_del,
            "insertions": word_ins,
            "edits": word_edits,
            "reference_units": len(ref_words),
            "hypothesis_units": len(hyp_words),
            "reference_empty": word_ref_empty,
            "operations": _trim_ops(word_ops, 250),
        },
        "cer": {
            "value": cer,
            "percent": cer * 100.0,
            "substitutions": char_align["substitutions"],
            "deletions": char_align["deletions"],
            "insertions": char_align["insertions"],
            "edits": char_align["edits"],
            "reference_units": char_align["reference_length"],
            "hypothesis_units": char_align["hypothesis_length"],
            "reference_empty": char_ref_empty,
            "operations": _trim_ops(char_align["ops"], 500),
        },
        "diacritic_sensitivity": _diacritic_note(reference, hypothesis, fold_diacritics),
    }


def _diacritic_note(reference: str, hypothesis: str, fold: bool) -> dict[str, Any] | None:
    if fold:
        return None
    folded = error_metrics(reference, hypothesis, standard=True, fold_diacritics=True)
    return {
        "note": "Metrics with diacritics folded to ASCII-friendly forms, for error analysis only.",
        "wer_percent": folded["wer"]["percent"],
        "cer_percent": folded["cer"]["percent"],
    }


def _token_alignment(ref: list[str], hyp: list[str]) -> list[dict[str, str]]:
    n, m = len(ref), len(hyp)
    if n * m > 25_000_000:
        raise BadRequest("Transcript pair is too long for exact alignment.")
    dp = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        dp[i][0] = i
    for j in range(m + 1):
        dp[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            dp[i][j] = min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    ops: list[dict[str, str]] = []
    i, j = n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and dp[i][j] == dp[i - 1][j - 1] + (0 if ref[i - 1] == hyp[j - 1] else 1):
            kind = "equal" if ref[i - 1] == hyp[j - 1] else "replace"
            ops.append({"op": kind, "ref": ref[i - 1], "hyp": hyp[j - 1]})
            i -= 1
            j -= 1
        elif i > 0 and dp[i][j] == dp[i - 1][j] + 1:
            ops.append({"op": "delete", "ref": ref[i - 1], "hyp": ""})
            i -= 1
        else:
            ops.append({"op": "insert", "ref": "", "hyp": hyp[j - 1]})
            j -= 1
    ops.reverse()
    return ops


def _trim_ops(ops: list[dict[str, str]], limit: int) -> dict[str, Any]:
    return {"items": ops[:limit], "total": len(ops), "truncated": len(ops) > limit}


def evaluate(reference: str, hypothesis: str, standard: bool = True, fold_diacritics: bool = False) -> dict[str, Any]:
    if not str(reference).strip():
        raise BadRequest("Reference transcript is empty. WER/CER need at least one reference unit.")
    return error_metrics(reference, hypothesis, standard=standard, fold_diacritics=fold_diacritics)


def evaluate_corpus(segments: list[dict[str, Any]], standard: bool = True, fold_diacritics: bool = False) -> dict[str, Any]:
    """Evaluate multiple segments and aggregate edits/reference units properly."""
    if not segments:
        raise BadRequest("At least one transcript segment is required.")
    rows = []
    totals = {"word_edits": 0, "word_ref": 0, "word_hyp": 0, "char_edits": 0, "char_ref": 0, "char_hyp": 0}
    totals_ops = {"substitutions": 0, "deletions": 0, "insertions": 0}
    conditions: dict[str, dict[str, float | int]] = {}
    for index, segment in enumerate(segments):
        ref = str(segment.get("reference") or "")
        hyp = str(segment.get("hypothesis") or "")
        if not ref.strip():
            raise BadRequest(f"Segment {index + 1} has an empty reference transcript.")
        metrics = error_metrics(ref, hyp, standard=standard, fold_diacritics=fold_diacritics)
        row = {
            "id": segment.get("id") or f"seg-{index + 1:03d}",
            "condition": segment.get("condition"),
            "accent": segment.get("accent"),
            "duration_s": segment.get("duration_s"),
            "wer_percent": metrics["wer"]["percent"],
            "cer_percent": metrics["cer"]["percent"],
            "word_edits": metrics["wer"]["edits"],
            "word_reference_units": metrics["wer"]["reference_units"],
            "char_edits": metrics["cer"]["edits"],
            "char_reference_units": metrics["cer"]["reference_units"],
            "reference_normalized": metrics["reference_normalized"],
            "hypothesis_normalized": metrics["hypothesis_normalized"],
            "error_operations": [o for o in metrics["wer"]["operations"]["items"] if o["op"] != "equal"][:50],
            "diacritic_sensitivity": metrics["diacritic_sensitivity"],
        }
        rows.append(row)
        totals["word_edits"] += metrics["wer"]["edits"]
        totals["word_ref"] += metrics["wer"]["reference_units"]
        totals["word_hyp"] += metrics["wer"]["hypothesis_units"]
        totals["char_edits"] += metrics["cer"]["edits"]
        totals["char_ref"] += metrics["cer"]["reference_units"]
        totals["char_hyp"] += metrics["cer"]["hypothesis_units"]
        for key in totals_ops:
            totals_ops[key] += metrics["wer"][key]
        cond = str(segment.get("condition") or "unspecified")
        bucket = conditions.setdefault(cond, {"word_edits": 0, "word_ref": 0, "char_edits": 0, "char_ref": 0, "segments": 0, "total_duration_s": 0.0})
        bucket["word_edits"] += metrics["wer"]["edits"]
        bucket["word_ref"] += metrics["wer"]["reference_units"]
        bucket["char_edits"] += metrics["cer"]["edits"]
        bucket["char_ref"] += metrics["cer"]["reference_units"]
        bucket["segments"] += 1
        if segment.get("duration_s"):
            bucket["total_duration_s"] += float(segment["duration_s"])
    corpus_wer, _ = _rate(totals["word_edits"], totals["word_ref"], totals["word_hyp"])
    corpus_cer, _ = _rate(totals["char_edits"], totals["char_ref"], totals["char_hyp"])
    by_condition = {}
    for cond, bucket in conditions.items():
        by_condition[cond] = {
            "wer_percent": (bucket["word_edits"] / bucket["word_ref"] * 100.0) if bucket["word_ref"] else None,
            "cer_percent": (bucket["char_edits"] / bucket["char_ref"] * 100.0) if bucket["char_ref"] else None,
            "segments": bucket["segments"],
            "total_duration_s": bucket["total_duration_s"],
            "word_edits": bucket["word_edits"],
            "word_reference_units": bucket["word_ref"],
        }
    return {
        "corpus": {
            "wer": corpus_wer,
            "wer_percent": corpus_wer * 100.0,
            "cer": corpus_cer,
            "cer_percent": corpus_cer * 100.0,
            "word_edits": totals["word_edits"],
            "word_reference_units": totals["word_ref"],
            "word_substitutions": totals_ops["substitutions"],
            "word_deletions": totals_ops["deletions"],
            "word_insertions": totals_ops["insertions"],
            "char_edits": totals["char_edits"],
            "char_reference_units": totals["char_ref"],
            "segments": len(rows),
        },
        "by_condition": by_condition,
        "segments": rows,
        "normalization": {
            "standard": bool(standard),
            "fold_diacritics": bool(fold_diacritics),
            "rules": "NFC, lowercase, punctuation removed, whitespace collapsed, diacritics preserved" if standard and not fold_diacritics else ("no normalisation" if not standard else "diacritics folded"),
        },
        "interpretation": "Corpus WER/CER pool edits and reference units across segments. Lower is better; 0% is an exact match after normalisation.",
    }


def save_benchmark(dataset_name: str, model_name: str, result: dict[str, Any], normalization: dict[str, Any]) -> dict[str, Any]:
    import json
    import uuid

    benchmark_id = uuid.uuid4().hex[:12]
    metrics = {
        "corpus": result["corpus"],
        "by_condition": result["by_condition"],
        "normalization": normalization,
        "reference_type": "human-authored reference transcripts supplied by the user; not model confidence",
    }
    details = {"segments": result["segments"], "interpretation": result["interpretation"]}
    with db() as conn:
        conn.execute(
            "INSERT INTO benchmarks (id, dataset_name, model_name, metrics_json, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (benchmark_id, dataset_name, model_name, json.dumps(metrics), json.dumps(details), utcnow()),
        )
    return get_benchmark(benchmark_id)


def get_benchmark(benchmark_id: str) -> dict[str, Any]:
    import json

    with db() as conn:
        row = conn.execute("SELECT * FROM benchmarks WHERE id = ?", (benchmark_id,)).fetchone()
    if row is None:
        raise BadRequest(f"Benchmark '{benchmark_id}' was not found.")
    item = row_to_dict(row)
    assert item is not None
    item["metrics"] = json.loads(item.pop("metrics_json") or "{}")
    item["details"] = json.loads(item.pop("details_json") or "{}")
    return item


def list_benchmarks(limit: int = 50) -> list[dict[str, Any]]:
    import json

    with db() as conn:
        rows = conn.execute("SELECT * FROM benchmarks ORDER BY created_at DESC LIMIT ?", (int(limit),)).fetchall()
    output = []
    for row in rows:
        item = row_to_dict(row)
        assert item is not None
        item["metrics"] = json.loads(item.pop("metrics_json") or "{}")
        item.pop("details_json", None)
        output.append(item)
    return output
