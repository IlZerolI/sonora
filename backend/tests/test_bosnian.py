"""Bosnian text normalisation, WER/CER and corpus aggregation tests."""
from __future__ import annotations

import pytest

from app.services import bosnian_service as bs


def test_normalization_rules():
    assert bs.normalize_text("  Dobar DAN, kako ste?  ") == "dobar dan kako ste"
    assert bs.normalize_text("Česma, Šuma i Žaba — đak!") == "česma šuma i žaba đak"
    assert bs.normalize_text("Česma, Šuma i Žaba — đak!", fold_diacritics=True) == "cesma suma i zaba djak"
    assert bs.normalize_text("Ne dam ’ga’") == "ne dam 'ga'"
    assert bs.normalize_text("Velika Slova", standard=False) == "Velika Slova"
    assert bs.normalize_text("") == ""
    assert bs.normalize_text("snake_case") == "snake case"


def test_wer_substitution():
    result = bs.evaluate("Dobar dan kako ste", "Dobar dan kako si")
    assert result["wer"]["substitutions"] == 1
    assert result["wer"]["deletions"] == 0
    assert result["wer"]["insertions"] == 0
    assert result["wer"]["value"] == pytest.approx(1 / 4)
    assert result["wer"]["percent"] == pytest.approx(25.0)


def test_wer_insertion_and_deletion():
    result = bs.evaluate("a b c d", "a x c d e")
    assert result["wer"]["substitutions"] == 1
    assert result["wer"]["insertions"] == 1
    assert result["wer"]["deletions"] == 0
    assert result["wer"]["edits"] == 2
    assert result["wer"]["value"] == pytest.approx(0.5)

    missing = bs.evaluate("jedan dva tri", "jedan tri")
    assert missing["wer"]["deletions"] == 1
    assert missing["wer"]["value"] == pytest.approx(1 / 3)


def test_wer_perfect_and_empty_hypothesis():
    perfect = bs.evaluate("Dobar dan, kako ste?", "dobar dan kako ste")
    assert perfect["wer"]["value"] == 0.0
    assert perfect["cer"]["value"] == 0.0
    empty_hyp = bs.evaluate("dva tri", "")
    assert empty_hyp["wer"]["value"] == 1.0
    assert empty_hyp["wer"]["deletions"] == 2
    with pytest.raises(Exception):
        bs.evaluate("", "nešto")


def test_cer_diacritic_sensitivity():
    result = bs.evaluate("česma", "cesma")
    assert result["cer"]["substitutions"] == 1
    assert result["cer"]["reference_units"] == 5
    assert result["cer"]["value"] == pytest.approx(0.2)
    folded = bs.evaluate("česma", "cesma", fold_diacritics=True)
    assert folded["cer"]["value"] == 0.0
    assert folded["wer"]["value"] == 0.0
    assert result["diacritic_sensitivity"]["cer_percent"] == pytest.approx(0.0, abs=1e-9)


def test_corpus_wer_is_pooled_not_averaged():
    segments = [
        {"id": "s1", "reference": "jedan dva tri četiri", "hypothesis": "jedan dva tri pet", "condition": "clean"},
        {"id": "s2", "reference": "pet šest sedam osam", "hypothesis": "pet šest sedam osam", "condition": "clean"},
    ]
    result = bs.evaluate_corpus(segments)
    # Segment WERs are 25% and 0%; pooled WER is 1/8 = 12.5%, not the 12.5? (avg would be 12.5 here) use asymmetric fixture below.
    assert result["corpus"]["wer_percent"] == pytest.approx(12.5)
    segments = [
        {"reference": "a b c", "hypothesis": "a x c"},        # 1/3
        {"reference": "a b c d e f g h i", "hypothesis": "a b c d e f g h i"},  # 0/9
    ]
    pooled = bs.evaluate_corpus(segments)
    assert pooled["corpus"]["word_reference_units"] == 12
    assert pooled["corpus"]["word_edits"] == 1
    assert pooled["corpus"]["wer_percent"] == pytest.approx(100 / 12)
    assert pooled["corpus"]["wer_percent"] != pytest.approx((100 / 3 + 0) / 2)
    assert len(pooled["segments"]) == 2


def test_character_alignment_tracks_operations():
    alignment = bs.edit_operations("kuca", "kuća")
    assert alignment["substitutions"] == 1
    assert alignment["edits"] == 1
    assert any(o["op"] == "replace" and o["ref"] == "c" and o["hyp"] == "ć" for o in alignment["ops"])
    assert bs.edit_operations("", "abc")["insertions"] == 3
