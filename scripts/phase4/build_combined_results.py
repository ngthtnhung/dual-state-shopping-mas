"""Build a single unified results summary combining Ollama (Llama 3) and GPT-6.2 Sol."""

import csv
import json
from pathlib import Path

from .compare_models import compare, read_scores

REPORTS = Path("reports")
SYSTEMS = [
    "B1_single_llm",
    "B2_single_agent_retrieval",
    "B3_fixed_sequential_mas",
    "B4_query_adaptive_mas",
    "Ours_dual_conditioned_mas",
]
ABLATORS = [
    "Ours_dual_conditioned_mas",
    "Ours_wo_catalog_gate",
    "Ours_wo_early_exit",
    "Ours_wo_review_conflict",
]
STRATA = ["S1", "S2", "S3", "S4"]


def _load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _summarize_phase3(path: Path, system_names: list[str]) -> dict:
    data = _load_json(path)
    results = data["results"]
    summary = {}
    for name in system_names:
        rows = [r for r in results if r["baseline"] == name]
        scored = [r["expected_behavior_met"] for r in rows if r["expected_behavior_met"] is not None]
        by_stratum = {
            s: round(
                sum(bool(r["expected_behavior_met"]) for r in rows if r["scenario"] == s)
                / sum(r["scenario"] == s for r in rows),
                4,
            )
            if name != "B1_single_llm"
            else None
            for s in STRATA
        }
        prompt_tok = sum(r["prompt_tokens"] for r in rows)
        output_tok = sum(r["output_tokens"] for r in rows)
        n = len(rows)
        summary[name] = {
            "cases": n,
            "routing_correct": sum(bool(x) for x in scored) if scored else None,
            "routing_accuracy": round(sum(bool(x) for x in scored) / len(scored), 4) if scored else None,
            "routing_by_stratum": by_stratum,
            "agent_calls_total": sum(r["agent_calls"] for r in rows),
            "tool_calls_total": sum(r.get("tool_calls", 0) for r in rows),
            "generation_calls_total": sum(r.get("generation_calls", 0) for r in rows),
            "prompt_tokens_total": prompt_tok,
            "output_tokens_total": output_tok,
            "mean_tokens_per_case": round((prompt_tok + output_tok) / n, 2),
            "mean_latency_seconds": round(sum(r["latency_seconds"] for r in rows) / n, 4),
            "actions": {
                act: sum(r["system_action"] == act for r in rows)
                for act in ("RECOMMEND", "ASK_CLARIFICATION", "ABSTAIN_DISCLOSE")
            },
        }
    return {
        "model": data.get("model"),
        "seed": data.get("seed"),
        "case_count": data.get("case_count"),
        "systems": summary,
    }


def _build_combined_summary_csv(llama_csv: Path, sol_csv: Path, out_csv: Path) -> int:
    rows = []
    for model_label, src in (("llama3", llama_csv), ("gpt-6.2-sol", sol_csv)):
        with src.open(encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            fieldnames = list(reader.fieldnames or [])
            for r in reader:
                rows.append({"model": model_label, **r})
    with out_csv.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=["model", *fieldnames])
        writer.writeheader()
        writer.writerows(rows)
    return len(rows)


def _build_combined_ablation_csv(llama_ab: dict, sol_ab: dict, out_csv: Path) -> int:
    cols = [
        "model",
        "configuration",
        "cases",
        "routing_correct",
        "routing_accuracy",
        "s1_accuracy",
        "s2_accuracy",
        "s3_accuracy",
        "s4_accuracy",
        "agent_calls_total",
        "generation_calls_total",
        "mean_tokens_per_case",
        "mean_latency_seconds",
        "recommend_count",
        "clarify_count",
        "abstain_count",
    ]
    rows = []
    for label, ab in (("llama3", llama_ab), ("gpt-6.2-sol", sol_ab)):
        for cfg in ABLATORS:
            item = ab["systems"][cfg]
            rows.append(
                {
                    "model": label,
                    "configuration": cfg,
                    "cases": item["cases"],
                    "routing_correct": item["routing_correct"],
                    "routing_accuracy": item["routing_accuracy"],
                    "s1_accuracy": item["routing_by_stratum"]["S1"],
                    "s2_accuracy": item["routing_by_stratum"]["S2"],
                    "s3_accuracy": item["routing_by_stratum"]["S3"],
                    "s4_accuracy": item["routing_by_stratum"]["S4"],
                    "agent_calls_total": item["agent_calls_total"],
                    "generation_calls_total": item["generation_calls_total"],
                    "mean_tokens_per_case": item["mean_tokens_per_case"],
                    "mean_latency_seconds": item["mean_latency_seconds"],
                    "recommend_count": item["actions"]["RECOMMEND"],
                    "clarify_count": item["actions"]["ASK_CLARIFICATION"],
                    "abstain_count": item["actions"]["ABSTAIN_DISCLOSE"],
                }
            )
    with out_csv.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=cols)
        writer.writeheader()
        writer.writerows(rows)
    return len(rows)


def _summarize_paired_ids(path: Path) -> dict:
    with path.open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    out = {}
    for name in SYSTEMS:
        sub = [r for r in rows if r["System"] == name]
        if not sub:
            continue
        out[name] = {
            "matched_recommend_cases": len(sub),
            "llama3_id_hits": sum(int(r["Original"]) for r in sub),
            "sol_id_hits": sum(int(r["Revised"]) for r in sub),
        }
    return out


def build() -> None:
    p1_cov = _load_json(REPORTS / "phase1-summary/catalog_coverage.json")
    p1_absa = _load_json(REPORTS / "phase1-summary/phase1_training_summary.json")
    p2 = _load_json(REPORTS / "phase2-evaluation/phase2_evaluation.json")
    citation = _load_json(REPORTS / "citation-study/audit.json")

    p3_llama = _summarize_phase3(REPORTS / "phase3/phase3_baseline_results.json", SYSTEMS)
    p3_sol = _summarize_phase3(REPORTS / "phase3/phase3_sol_results.json", SYSTEMS)
    ab_llama = _summarize_phase3(REPORTS / "phase3-ablation/phase3_baseline_results.json", ABLATORS)
    ab_sol = _summarize_phase3(REPORTS / "phase3-ablation/phase3_sol_results.json", ABLATORS)

    comparison = compare(
        read_scores(REPORTS / "phase4/phase4_annotation_completed.csv"),
        read_scores(REPORTS / "phase4/phase4_sol_scored.csv"),
    )

    p4_llama_analysis = _load_json(REPORTS / "phase4/phase4_annotation_analysis.json")
    paired_tests = [
        t
        for t in p4_llama_analysis.get("paired_tests", [])
        if t.get("holm_adjusted_p", 1.0) < 0.05
    ]

    combined = {
        "schema_version": 1,
        "models": ["llama3:latest (Ollama)", "gpt-6.2-sol (OpenAI API)"],
        "note": (
            "Llama 3 and GPT-6.2 Sol ran on the same 80 scenarios (S1-S4, 20/stratum, seed 42). "
            "The two configurations also differed in retrieval, masking, citation instructions, "
            "and CSR denominators (33 parsed constraints for Llama 3 vs. 60 direct-read requests for Sol), "
            "so claim-grounding differences cannot be attributed to the model alone."
        ),
        "phase1": {
            "catalog_coverage": p1_cov,
            "setfit_absa": {
                "base_model": p1_absa["base_model"],
                "train_examples": p1_absa["train_examples"],
                "validation_examples": p1_absa["validation_examples"],
                "seed": p1_absa["seed"],
                "accuracy": round(p1_absa["validation_metrics"]["accuracy"], 4),
                "macro_f1": round(p1_absa["validation_metrics"]["macro_f1"], 4),
                "weighted_f1": round(p1_absa["validation_metrics"]["per_class"]["weighted avg"]["f1-score"], 4),
                "per_class": {
                    cls: {
                        "precision": round(p1_absa["validation_metrics"]["per_class"][cls]["precision"], 4),
                        "recall": round(p1_absa["validation_metrics"]["per_class"][cls]["recall"], 4),
                        "f1": round(p1_absa["validation_metrics"]["per_class"][cls]["f1-score"], 4),
                        "support": int(p1_absa["validation_metrics"]["per_class"][cls]["support"]),
                    }
                    for cls in p1_absa["labels"]
                },
            },
        },
        "phase2": {
            "chosen_thresholds": p2["chosen_thresholds"],
            "calibration_metrics": p2["calibration_metrics"],
            "evaluation_scenario_runs": p2["evaluation_scenario_runs"],
            "strata_counts": p2["strata_counts"],
            "catalog_index_build_seconds": p2["catalog_index_build_seconds"],
        },
        "phase3_main": {
            "llama3": p3_llama,
            "gpt_6_2_sol": p3_sol,
        },
        "phase3_ablation": {
            "llama3": ab_llama,
            "gpt_6_2_sol": ab_sol,
        },
        "phase4_cross_model_quality": comparison,
        "phase4_significant_paired_tests_llama3": paired_tests,
        "citation_window_audit": citation,
        "paired_candidate_ids": _summarize_paired_ids(REPORTS / "phase4/paired_ids.csv"),
    }

    out_json = REPORTS / "combined_results.json"
    out_json.write_text(json.dumps(combined, indent=2), encoding="utf-8")
    n_sum = _build_combined_summary_csv(
        REPORTS / "phase4/phase4_annotation_summary.csv",
        REPORTS / "phase4/phase4_sol_summary.csv",
        REPORTS / "combined_summary.csv",
    )
    n_ab = _build_combined_ablation_csv(ab_llama, ab_sol, REPORTS / "combined_ablation.csv")
    print(f"Wrote {out_json} ({out_json.stat().st_size:,} bytes)")
    print(f"Wrote reports/combined_summary.csv ({n_sum} rows)")
    print(f"Wrote reports/combined_ablation.csv ({n_ab} rows)")


if __name__ == "__main__":
    build()
