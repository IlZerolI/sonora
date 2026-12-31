"""Bosnian-language evaluation tools: normalisation, WER/CER and benchmark records."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from ..schemas import BenchmarkRequest, BosnianEvaluationRequest
from ..services import bosnian_service

router = APIRouter(prefix="/api/bosnian", tags=["bosnian"])


class NormalizeRequest(BaseModel):
    text: str
    standard: bool = True
    fold_diacritics: bool = False


@router.post("/normalize")
def normalize(request: NormalizeRequest) -> dict[str, Any]:
    return {
        "input": request.text,
        "normalized": bosnian_service.normalize_text(request.text, standard=request.standard, fold_diacritics=request.fold_diacritics),
        "rules": {
            "standard": request.standard,
            "fold_diacritics": request.fold_diacritics,
            "steps": "NFC normalisation; lowercase; curly apostrophes to straight; diacritics preserved or folded (č/ć→c, đ→dj, š→s, ž→z); punctuation and underscores to spaces; whitespace collapsed.",
        },
    }


@router.post("/evaluate")
def evaluate(request: BosnianEvaluationRequest) -> dict[str, Any]:
    return bosnian_service.evaluate(request.reference, request.hypothesis, standard=request.normalization == "standard", fold_diacritics=request.fold_diacritics)


@router.post("/benchmark")
def benchmark(request: BenchmarkRequest) -> dict[str, Any]:
    segments = [segment.model_dump() for segment in request.segments]
    result = bosnian_service.evaluate_corpus(segments, standard=request.normalization == "standard", fold_diacritics=request.fold_diacritics)
    return bosnian_service.save_benchmark(request.dataset_name, request.model_name, result, result["normalization"])


@router.get("/benchmarks")
def list_benchmarks(limit: int = 50) -> dict[str, Any]:
    items = bosnian_service.list_benchmarks(limit=limit)
    return {"items": items, "count": len(items)}


@router.get("/benchmarks/{benchmark_id}")
def get_benchmark(benchmark_id: str) -> dict[str, Any]:
    return bosnian_service.get_benchmark(benchmark_id)


@router.get("/rules")
def rules() -> dict[str, Any]:
    return {
        "normalization": [
            "Unicode NFC normalisation.",
            "Lowercase all letters.",
            "Curly apostrophes (right single quote, left single quote, modifier apostrophe, grave accent, acute accent) become a straight apostrophe and are kept as word characters.",
            "Diacritics č, ć, đ, š, ž are preserved by default. Optional fold_diacritics maps č/ć→c, đ→dj, š→s, ž→z for sensitivity analysis only.",
            "Punctuation is replaced by a space; underscores become spaces.",
            "Whitespace is collapsed and trimmed.",
        ],
        "wer": "Word Error Rate = (substitutions + deletions + insertions) / reference words after normalisation. If the reference is empty: 0 when hypothesis is also empty, otherwise reported as 1.0 with reference_empty=true.",
        "cer": "Character Error Rate = edit distance on normalised strings with spaces removed, divided by reference characters.",
        "corpus": "Corpus WER/CER sum edits and reference units across all segments, then divide. Segment percentages are never averaged.",
        "diacritics": "With diacritics preserved, 'cesma' vs 'česma' is a substitution. The optional folded comparison shows how much error is diacritic-only.",
        "distinction": "WER/CER compare against human references. They are not model confidence scores.",
    }
