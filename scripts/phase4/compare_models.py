"""Compute paired results offline from the two completed annotation exports."""
import csv
import json
from collections import Counter
from pathlib import Path


def read_scores(path):
    scores = {}
    with path.open(encoding="utf-8-sig", newline="") as source:
        for row in csv.DictReader(source):
            key = row["System"], row["Stratum"], row["Query ID"]
            if key in scores:
                raise ValueError(f"Duplicate record {key}")
            named, ucr, total, supported, missing = (
                int(row[col]) for col in (
                    "Recommendation coverage (0/1)", "UCR: any unsupported claim (0/1)",
                    "Factual claims total", "Evidence-supported factual claims",
                    "Unsupported/contradicted factual claims",
                )
            )
            if (named not in (0, 1) or min(supported, missing) < 0
                    or total != supported + missing or ucr != int(missing > 0)):
                raise ValueError(f"Inconsistent labels {key}")
            scores[key] = (row["Query"], named, ucr, total, supported)
    return scores


def compare(left, right):
    if left.keys() != right.keys() or any(left[k][0] != right[k][0] for k in left):
        raise ValueError("The two exports do not cover the same requests")
    systems = sorted({k[0] for k in left})
    cases = {(k[1], k[2]) for k in left}
    if (len(systems) != 5 or len(left) != 400 or
            Counter(s for s, _ in cases) != {f"S{i}": 20 for i in range(1, 5)}):
        raise ValueError("Expected five systems and 20 shared scenarios per stratum")
    results = {}
    for name in systems:
        keys = [k for k in left if k[0] == name]
        results[name] = {}
        for model, scores in (("Llama 3", left), ("GPT-6.2 Sol", right)):
            named, ucr, total, supported = map(sum, zip(*(scores[k][1:] for k in keys)))
            results[name][model] = dict(
                responses=len(keys), named=named, unsupported_responses=ucr,
                claims=total, supported=supported,
                egp_micro=round(supported / total, 6) if total else None,
            )
        counts = Counter((left[k][1], right[k][1]) for k in keys)
        results[name]["coverage"] = dict(
            both=counts[1, 1], llama_only=counts[1, 0],
            sol_only=counts[0, 1], neither=counts[0, 0],
        )
    return results


if __name__ == "__main__":
    sol_csv = Path("reports/phase4-sol/Annotation_Sol_scored.csv")
    if not sol_csv.exists():
        sol_csv = Path("outputs/sol-study/review/Annotation_Sol_scored.csv")
    comparison = compare(
        read_scores(Path("reports/phase4/phase4_annotation_completed.csv")),
        read_scores(sol_csv),
    )
    print(json.dumps(comparison, indent=2))
