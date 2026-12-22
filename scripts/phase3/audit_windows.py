"""Offline diagnostic. Count requested fields visible in each three-citation window."""
import csv
import json
from collections import Counter
from hashlib import sha256

from scripts.phase3.citation_study import SOURCE, OUT, score
from scripts.phase3.evidence_window import select_citations


def measure(data):
    cases = {(r["scenario"], r["query_id"]): r for r in data["frozen_cases"]}
    for row in data["results"]:
        if row["baseline"] != "Ours_dual_conditioned_mas" or row["system_action"] != "RECOMMEND":
            continue
        case = cases[row["scenario"], row["query_id"]]
        targets = case["target_attributes"]
        for rec in row["decision"]["recommendations"][:5]:
            citations = rec["citations"]
            windows = {"first": citations[:3], "targeted": select_citations(citations, targets),
                       "all_fields": citations}
            hits = {}
            for key, window in windows.items():
                facts = [dict(source=c.get("source", ""), value=c.get("quote") or "") for c in window]
                hits[key] = score(facts, targets)
            for attr in sorted(set(targets)):
                yield dict(scenario=row["scenario"], query_id=row["query_id"],
                           product=rec["parent_asin"], attribute=attr,
                           **{k: int(attr in v) for k, v in hits.items()})


def main():
    raw = SOURCE.read_bytes()
    records = list(measure(json.loads(raw)))
    OUT.mkdir(parents=True, exist_ok=True)
    with (OUT / "audit.csv").open("w", newline="", encoding="utf8") as stream:
        writer = csv.DictWriter(stream, fieldnames=records[0].keys())
        writer.writeheader()
        writer.writerows(records)
    results = {"sha256": sha256(raw).hexdigest()}
    for scenario in sorted({r["scenario"] for r in records}):
        subset = [r for r in records if r["scenario"] == scenario]
        results[scenario] = dict(
            queries=len({r["query_id"] for r in subset}), pairs=len(subset),
            **{k: sum(r[k] for r in subset) for k in ("first", "targeted", "all_fields")},
            lost=sum(r["first"] > r["targeted"] for r in subset),
            by_attribute={key: dict(Counter(r["attribute"] for r in subset if r[key]))
                          for key in ("first", "targeted", "all_fields")})
    report = json.dumps(results, indent=2)
    (OUT / "audit.json").write_text(report, encoding="utf8")
    print(report)


if __name__ == "__main__":
    main()
