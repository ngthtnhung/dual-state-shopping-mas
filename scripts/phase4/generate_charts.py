from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np


SYSTEM_LABELS = {
    "B1_single_llm": "B1\nSingle LLM",
    "B2_single_agent_retrieval": "B2\nReAct Agent",
    "B3_fixed_sequential_mas": "B3\nFixed MAS",
    "B4_query_adaptive_mas": "B4\nQuery router",
    "Ours_dual_conditioned_mas": "Ours\nDual state",
}

ABLATION_LABELS = {
    "Ours_dual_conditioned_mas": "Ours\n(Full)",
    "Ours_wo_catalog_gate": "w/o Catalog\nGate",
    "Ours_wo_early_exit": "w/o Early\nExit",
    "Ours_wo_review_conflict": "w/o Review &\nConflict",
}


def _configure_style() -> None:
    plt.rcParams.update(
        {
            "font.family": "DejaVu Sans",
            "font.size": 10,
            "axes.titlesize": 12,
            "axes.titleweight": "bold",
            "axes.labelsize": 10,
            "axes.edgecolor": "#CBD5E1",
            "axes.linewidth": 0.9,
            "axes.spines.top": False,
            "axes.spines.right": False,
            "grid.color": "#E2E8F0",
            "grid.linestyle": "--",
            "grid.linewidth": 0.7,
            "figure.facecolor": "white",
            "axes.facecolor": "white",
        }
    )


def _load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


STRATA = ("S1", "S2", "S3", "S4")
INK = "#102946"
TEAL = "#006F68"
BLUE = "#2059AA"
RUST = "#AC401E"


def _validate(analysis: dict[str, Any], ablation: dict[str, Any]) -> None:
    audit = analysis["annotation_audit"]
    if ablation["case_count"] != 80:
        raise ValueError("Expected 80 ablation scenarios.")
    if audit.get("complete_rows") != 400 or audit["row_count"] != 400:
        raise ValueError("Recompute Phase 4 with all 400 labels before plotting.")
    if audit["duplicate_system_query_stratum_keys"] or any(
        v["count"] for v in audit["violations"].values()
    ):
        raise ValueError("Resolve duplicate rows or annotation violations before plotting.")
    required = {(s, st) for s in SYSTEM_LABELS for st in STRATA}
    groups = analysis["by_system_and_stratum"]
    if {(g["system"], g["stratum"]) for g in groups if g["row_count"] == 20} != required:
        raise ValueError("Expected 20 scenarios per system and stratum.")
    contrasts = {(b, st, metric) for b in list(SYSTEM_LABELS)[:4] for st in STRATA
                 for metric in ("ucr", "recommendation_coverage")}
    tests = analysis["paired_tests"]
    if len(tests) != 32 or {
        (t["baseline"], t["stratum"], t["metric"]) for t in tests if t["paired_n"] == 20
    } != contrasts:
        raise ValueError("Expected all 32 tests with 20 pairs each.")
    reference = None
    for name in ABLATION_LABELS:
        rows = [r for r in ablation["results"] if r["baseline"] == name]
        cases = {(r["scenario"], r["query_id"]) for r in rows}
        if len(rows) != 80 or len(cases) != 80 or (reference is not None and cases != reference):
            raise ValueError(f"Unmatched ablation cases for {name}")
        reference = cases
        for st in STRATA:
            group = ablation["metrics"][name]["scenario_metrics"][st]
            if group["count"] != 20 or group["expected_behavior_scored_cases"] != 20:
                raise ValueError(f"Incomplete routing data for {name} {st}")


def _frame(title, note, height=5):
    fig = plt.figure(figsize=(13, height), facecolor="white")
    fig.text(.015, .95, title, color=INK, weight="bold", fontsize=17, va="top")
    fig.text(.015, .035, note, color="#354B64", fontsize=10.5, va="bottom")
    return fig


def _save(fig, folder, name):
    path = folder / f"{name}.png"
    fig.savefig(path, dpi=300)
    fig.savefig(path.with_suffix(".pdf"), metadata={"CreationDate": None})
    plt.close(fig)
    return str(path)


def _grid(fig, labels, headers, data, colors, *, diverging=False):
    """Cells carry (fraction, displayed value, supporting detail). Missing differs from zero."""
    from matplotlib.colors import to_rgb

    ax = fig.add_axes([.01, .135, .98, .735])
    ax.set_xlim(-1.42, len(headers))
    ax.set_ylim(len(labels), -.72)
    ax.axis("off")
    for j, header in enumerate(headers):
        ax.text(j + .5, -.32, header, ha="center", va="center", fontsize=11, color=INK, weight="bold")
    for i, (label, row) in enumerate(zip(labels, data, strict=True)):
        ax.text(-1.38, i + .5, label, va="center", fontsize=11, color=INK, weight="bold")
        for j, (v, value, detail) in enumerate(row):
            if v is None:
                fill, fg = "#F1F4F8", "#64748B"
            else:
                if not np.isfinite(v) or abs(v) > 1 or (not diverging and v < 0):
                    raise ValueError(f"Unexpected proportion {v} in {label}")
                color = (TEAL if v >= 0 else RUST) if diverging else colors[j]
                k = .07 + .93 * abs(v)
                fill = 1 - (1 - np.array(to_rgb(color))) * k
                fg = "white" if abs(v) >= .67 else "#071F35"
            ax.add_patch(plt.Rectangle((j, i), 1, 1, facecolor=fill, ec="white", lw=2))
            ax.text(j + .5, i + (.35 if detail else .5), value, color=fg, fontsize=13,
                    weight="bold", va="center", ha="center")
            if detail:
                ax.text(j + .5, i + .74, detail, color=fg, fontsize=10, va="center", ha="center")


def _rate(v, n):
    if not n:
        return None, "N/A", ""
    return v, f"{v:.1%}", f"{round(v * n):,} / {int(n):,}"


def _quality(a, folder):
    fig = _frame("How often did the answers meet the evaluation criteria?",
                 "Counts show successes or errors over eligible observations. Waste counts formal questions only. N/A means no eligible question.", 5.8)
    systems = {r["system"]: r for r in a["all_systems"]}
    fields = [("egp_micro", "factual_claims_total"), ("recommendation_coverage_mean", "recommendation_coverage_n"),
              ("csr_mean", "csr_n"), ("ucr_mean", "ucr_n"), ("probe_waste_formal_ask_mean", "probe_waste_formal_ask_n")]
    data = [[_rate(systems[s][key], systems[s][denom]) for key, denom in fields] for s in SYSTEM_LABELS]
    _grid(fig, SYSTEM_LABELS.values(), ["Claims\nsupported ↑", "Laptop\nnamed ↑", "Constraints\nmet ↑",
         "Unsupported\nanswers ↓", "Questions\nwasted ↓"], data, [TEAL, BLUE, TEAL, RUST, RUST])
    return _save(fig, folder, "fig1_phase4_quality_metrics")


def _cost(labels, panels, folder, name, title, note, height):
    fig = _frame(title, note, height)
    n = len(panels)
    for j, (label, numbers, fmt) in enumerate(panels):
        width = .805 / n
        ax = fig.add_axes([.18 + j * width, .16, width - .015, .61])
        y = np.arange(len(labels))
        ax.barh(y, numbers, color=[TEAL if s.startswith("Ours_dual") else "#7296B9" for s in labels], height=.48)
        ax.set_xlim(0, max(numbers) * 1.48 or 1)
        ax.set_ylim(len(labels) - .5, -.5)
        ax.set_title(label, fontsize=11, color=INK)
        ax.set_xticks([])
        ax.set_yticks(y, [s.replace("\n", " ") for s in labels.values()] if j == 0 else [], fontsize=10)
        ax.tick_params(length=0)
        ax.spines[:].set_visible(False)
        for i, value in enumerate(numbers):
            ax.annotate(format(value, fmt), (value, i), xytext=(4, 0), textcoords="offset points",
                        va="center", color=INK, fontsize=10.5, weight="bold")
    return _save(fig, folder, name)


def _efficiency(a, folder):
    systems = {r["system"]: r for r in a["all_systems"]}
    panels = [(label, [systems[s][key] for s in SYSTEM_LABELS], fmt) for label, key, fmt in [
        ("Specialist calls", "mean_agent_calls_per_case", ".2f"),
        ("Input and output tokens", "mean_tokens_per_case", ",.0f"),
        ("Elapsed seconds", "mean_latency_seconds", ".2f")]]
    return _cost(SYSTEM_LABELS, panels, folder, "fig2_phase4_efficiency", "Cost per scenario across five systems",
                 "Each bar shows a mean over 80 scenarios. A call to the language model is counted separately from a specialist call.", 4.5)


def _strata(a, folder):
    fig = _frame("Support for individual claims and errors in whole answers",
                 "S1 and S2 use the original records. S3 and S4 hide the target fields. One unsupported claim flags the entire answer.", 4.65)
    rows = {(r["system"], r["stratum"]): r for r in a["by_system_and_stratum"]}
    data = []
    for s in SYSTEM_LABELS:
        values = [rows[s, st][key] for key in ("egp_micro", "ucr_mean") for st in STRATA]
        data.append([(v, f"{v:.1%}" if v is not None else "N/A", "") for v in values])
    _grid(fig, SYSTEM_LABELS.values(), [f"{m}\n{st}" for m in ("EGP ↑", "UCR ↓") for st in STRATA],
          data, [TEAL] * 4 + [RUST] * 4)
    return _save(fig, folder, "fig3_phase4_stratum_heatmap")


def _routing(a, folder):
    fig = _frame("What changes when a component is removed?",
                 "The first four columns show agreement with the routing rule. The last two show the action taken on vague requests with missing data.", 5.1)
    data = []
    for s in ABLATION_LABELS:
        groups = a["metrics"][s]["scenario_metrics"]
        values = [_rate(groups[st]["expected_behavior_rate"], groups[st]["count"]) for st in STRATA]
        data.append(values + [_rate(groups["S4"][k], groups["S4"]["count"])
                              for k in ("clarification_rate", "abstain_disclose_rate")])
    _grid(fig, ABLATION_LABELS.values(), ["S1\nClear", "S2\nVague", "S3\nClear, masked", "S4\nVague, masked",
          "S4\nAsked", "S4\nWithheld"], data, [TEAL] * 4 + [RUST, BLUE])
    return _save(fig, folder, "fig4_matched_ablation_routing")


def _ablation_cost(a, folder):
    rows = [a["metrics"][s] for s in ABLATION_LABELS]
    panels = [
        ("Specialist calls", [r["total_agent_calls"] for r in rows], ",.0f"),
        ("LLM calls", [r["generation_calls"] for r in rows], ",.0f"),
        ("Tokens per case", [(r["prompt_tokens"] + r["output_tokens"]) / a["case_count"] for r in rows], ",.0f"),
        ("Seconds per case", [r["mean_latency_seconds"] for r in rows], ".2f"),
    ]
    return _cost(ABLATION_LABELS, panels, folder, "fig5_matched_ablation_cost", "Cost of each configuration on the same 80 scenarios",
                 "Calls are totals. Tokens and elapsed time are averages. These measurements come from the ablation run.", 4.55)


def _paired(a, folder):
    fig = _frame("Paired differences between the proposed system and each baseline",
                 "Values are percentage points, proposed minus baseline. Each cell uses 20 pairs. An asterisk marks an adjusted p below 0.05.", 5.8)
    tests = {(t["baseline"], t["metric"], t["stratum"]): t for t in a["paired_tests"]}
    labels = list(SYSTEM_LABELS)[:4]
    data = []
    for s in labels:
        row = []
        for metric in ("recommendation_coverage", "ucr"):
            for st in STRATA:
                test = tests[s, metric, st]
                delta = test["ours_rate"] - test["baseline_rate"]
                p = test["holm_adjusted_p"]
                row.append((delta if metric == "recommendation_coverage" else -delta,
                            f"{delta * 100:+.0f}" + ("*" if p < .05 else ""), f"p {p:.4f}"))
        data.append(row)
    _grid(fig, [SYSTEM_LABELS[s] for s in labels], [f"{m}\n{st}" for m in ("Coverage ↑", "UCR ↓") for st in STRATA],
          data, [], diverging=True)
    fig.text(.015, .883, "Teal favors the proposed system. Rust favors the baseline. Holm adjustment covers all 32 tests.", color=INK)
    return _save(fig, folder, "fig6_paired_tests")


def main() -> None:
    parser = argparse.ArgumentParser(description="Render the complete Phase 4 evaluation.")
    parser.add_argument("--phase4-analysis", type=Path, default=Path("results/phase4/phase4_annotation_analysis.json"))
    parser.add_argument("--ablation-results", type=Path, default=Path("results/phase3-ablation/phase3_baseline_results.json"))
    parser.add_argument("--output-dir", type=Path, default=Path("results/figures"))
    parser.add_argument("--recompute", action="store_true",
                        help="Verify the frozen inputs and refresh the analysis from the canonical CSV first.")
    args = parser.parse_args()
    _configure_style()
    if args.recompute:
        from scripts.phase4.analyze_annotations import DEFAULT_INPUT, verify_snapshot, write_analysis

        verify_snapshot(DEFAULT_INPUT)
        verify_snapshot(args.ablation_results, "results/phase3-ablation/phase3_baseline_results.json")
        analysis = write_analysis(DEFAULT_INPUT, args.phase4_analysis,
                                  args.phase4_analysis.with_name("phase4_annotation_summary.csv"))
    else:
        analysis = _load_json(args.phase4_analysis)
    ablation = _load_json(args.ablation_results)
    _validate(analysis, ablation)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    generated = [plot(data, args.output_dir) for plot, data in [
        (_quality, analysis), (_efficiency, analysis), (_strata, analysis),
        (_routing, ablation), (_ablation_cost, ablation), (_paired, analysis),
    ]]
    print(json.dumps({"generated_figures": generated}, indent=2))


if __name__ == "__main__":
    main()
