from scripts.phase3.citation_study import render, score
from scripts.phase3.evidence_window import select_citations


def test_prefer_relevant_fields_without_changing_trace():
    rows = [
        dict(source="metadata.details.Screen Size", quote="13 inches"),
        dict(source="metadata.details.Processor", attribute="weight_portability", quote="3 GHz"),
        dict(source="metadata.details.RAM", quote="8 GB"),
        dict(source="metadata.details.Item Weight", quote="4 lb"),
    ]
    assert select_citations(rows, ["weight_portability", "ram"], 2) == [rows[3], rows[2]]
    assert rows[0]["quote"] == "13 inches"
    assert select_citations(rows, [], 0) == []


def test_duplicate_and_empty_evidence():
    row = dict(source="buyer", sentence_text="quiet", aspect_category="performance")
    assert select_citations([{}, row, row], ["performance"]) == [row]


def test_reject_bad_or_mixed_ids():
    facts = [dict(product="a"), dict(product="b")]
    for ids in [[1, 2], [0], [3], [True], "1", [1]*4]:
        assert render(ids, facts) is None
    assert render([1, 1], facts) == facts[:1]


def test_score_counts_distinct_structured_targets_only():
    ram = dict(source="metadata.details.RAM", value="8GB")
    assert score([ram, ram, dict(source="metadata.title", value="15 inches")],
                 ["ram", "display"]) == ["ram"]


def test_no_resubmission_even_after_timeout():
    import tempfile
    from pathlib import Path
    from unittest.mock import Mock
    import pytest
    from scripts.phase3.citation_study import run_once
    jobs = [("synthetic prompt", "digest")] * 40
    client = Mock()
    client.generate.side_effect = TimeoutError
    with tempfile.TemporaryDirectory(dir="outputs") as temp:
        with pytest.raises(TimeoutError):
            run_once(jobs, Path(temp), client)
        with pytest.raises(FileExistsError):
            run_once(jobs, Path(temp), client)
        assert client.generate.call_count == 1
