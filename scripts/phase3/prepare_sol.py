"""Local preparation for the paired experiment. No provider calls."""
import json
from pathlib import Path
from scripts.phase2.evaluate import EvaluationCase, _mask_catalog_attributes
from scripts.phase2.query_analyzer import QueryAnalyzer
from scripts.phase2.catalog_profiler import CatalogProfiler
from scripts.phase3 import benchmark as b

ROOT = Path("outputs/sol-study")
OLD = Path("results/phase3/phase3_baseline_results.json")


def prepare():
    ROOT.mkdir(parents=True, exist_ok=True)
    if (ROOT / "local.json").exists() or (ROOT / "requests.sqlite").exists():
        raise FileExistsError("Study already initialized. Keep its frozen inputs.")
    old = json.loads(OLD.read_bytes())
    paths = {}
    for name in ("catalog", "reviews", "queries"):
        item = old["frozen_data"][name]
        paths[name] = Path(item["path"])
        if b._sha256(paths[name]) != item["sha256"]:
            raise ValueError("Source changed: " + name)
    profiler = CatalogProfiler(paths["catalog"], max_candidates=20)
    profiler.prepare()
    cases = []
    try:
        for row in old["frozen_cases"]:
            q = QueryAnalyzer().analyze(row["query"])
            case = EvaluationCase(row["query_id"], row["query"], [], q, profiler.retrieve(q),
                                  0, row["scenario"], False)
            if row["synthetic_catalog_mask"]:
                case = _mask_catalog_attributes(case, set(case.supported_attributes), row["scenario"])
            cases.append(case)
    finally:
        profiler.close()
    parents = {p.parent_asin for c in cases for p in c.catalog_state.candidates}
    reviews, scans = b._read_reviews_for_candidates(paths["reviews"], parents, scan_limit=50000)
    print("Local review classification", len(reviews), flush=True)
    evidence, tokens = b._classify_reviews(reviews, Path("models/setfit-absa-laptops"))
    state = dict(cases=[b.asdict(c) for c in cases], evidence=evidence, scans=scans,
                 tokens=tokens, reviews=len(reviews), original=b._sha256(OLD))
    (ROOT / "local.json").write_text(json.dumps(state), encoding="utf8")
    print(len(cases), len(evidence))


if __name__ == "__main__":
    prepare()
