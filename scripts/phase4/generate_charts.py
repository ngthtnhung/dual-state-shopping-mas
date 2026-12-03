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
    "B4_query_adaptive_mas": "B4\nQuery-Adaptive",
    "Ours_dual_conditioned_mas": "Ours\nDual-Conditioned",
}

ABLATION_LABELS = {
    "Ours_dual_conditioned_mas": "Ours\n(Full)",
    "Ours_wo_catalog_gate": "w/o Catalog\nGate",
    "Ours_wo_early_exit": "w/o Early\nExit",
    "Ours_wo_review_conflict": "w/o Review &\nConflict",
}

PALETTE = {
    "B1_single_llm": "#94A3B8",
    "B2_single_agent_retrieval": "#3B82F6",
    "B3_fixed_sequential_mas": "#F59E0B",
    "B4_query_adaptive_mas": "#A855F7",
    "Ours_dual_conditioned_mas": "#0F766E",
    "Ours_wo_catalog_gate": "#E11D48",
    "Ours_wo_early_exit": "#EA580C",
    "Ours_wo_review_conflict": "#6366F1",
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


def _plot_phase4_quality(analysis: dict[str, Any], out_dir: Path) -> Path:
    systems = list(SYSTEM_LABELS.keys())
    by_sys = {row["system"]: row for row in analysis["all_systems"]}

    metrics = [
        ("egp_micro", "EGP ↑\n(Evidence Precision)", "#0F766E"),
        ("recommendation_coverage_mean", "Rec. Coverage ↑", "#2563EB"),
        ("csr_mean", "CSR ↑\n(Constraint Sat.)", "#16A34A"),
        ("ucr_mean", "UCR ↓\n(Unsupported Claims)", "#DC2626"),
        ("probe_waste_mean", "Probe Waste ↓\n(Wasted Questions)", "#D97706"),
    ]

    x = np.arange(len(systems))
    width = 0.16
    fig, ax = plt.subplots(figsize=(12.5, 5.6))

    for idx, (key, label, color) in enumerate(metrics):
        offsets = x + (idx - (len(metrics) - 1) / 2) * width
        values = []
        missing_mask = []
        for sys_name in systems:
            val = by_sys[sys_name].get(key)
            if val is None:
                values.append(0.0)
                missing_mask.append(True)
            else:
                values.append(float(val) * 100.0)
                missing_mask.append(False)

        bars = ax.bar(offsets, values, width=width * 0.92, label=label, color=color, zorder=3)
        for bar, val, is_missing in zip(bars, values, missing_mask):
            text = "N/A" if is_missing else f"{val:.1f}%"
            ax.text(
                bar.get_x() + bar.get_width() / 2,
                val + 1.5,
                text,
                ha="center",
                va="bottom",
                fontsize=7.5,
                color="#475569" if is_missing else "#0F172A",
                rotation=0,
            )

    ax.set_xticks(x)
    ax.set_xticklabels([SYSTEM_LABELS[s] for s in systems], fontsize=9.5)
    ax.set_ylabel("Percentage (%)")
    ax.set_ylim(0, 112)
    ax.set_title("Phase 4 Human-Annotated Quality Metrics Across 5 Systems (n = 400 responses)")
    ax.grid(axis="y", zorder=0)
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.14), ncol=5, frameon=False, fontsize=8.8)

    fig.tight_layout()
    out_path = out_dir / "fig1_phase4_quality_metrics.png"
    fig.savefig(out_path, dpi=300, bbox_inches="tight")
    plt.close(fig)
    return out_path


def _plot_phase4_efficiency(analysis: dict[str, Any], out_dir: Path) -> Path:
    systems = list(SYSTEM_LABELS.keys())
    by_sys = {row["system"]: row for row in analysis["all_systems"]}
    short_labels = ["B1\nLLM", "B2\nReAct", "B3\nFixed", "B4\nQuery", "Ours\nDual"]
    colors = [PALETTE[s] for s in systems]

    agent_calls = [float(by_sys[s]["mean_agent_calls_per_case"]) for s in systems]
    tokens = [float(by_sys[s]["mean_tokens_per_case"]) for s in systems]
    latency = [float(by_sys[s]["mean_latency_seconds"]) for s in systems]

    fig, axes = plt.subplots(1, 3, figsize=(14, 4.6))

    # Panel 1: Mean Agent Calls
    bars0 = axes[0].bar(short_labels, agent_calls, color=colors, width=0.58, zorder=3)
    axes[0].set_title("Mean Agent Calls / Case ↓")
    axes[0].set_ylabel("Calls per Case")
    axes[0].set_ylim(0, max(agent_calls) * 1.25)
    axes[0].grid(axis="y", zorder=0)
    for bar, val in zip(bars0, agent_calls):
        axes[0].text(bar.get_x() + bar.get_width() / 2, val + 0.05, f"{val:.2f}", ha="center", va="bottom", fontsize=9)

    # Panel 2: Mean Tokens
    bars1 = axes[1].bar(short_labels, tokens, color=colors, width=0.58, zorder=3)
    axes[1].set_title("Mean LLM Tokens / Case ↓")
    axes[1].set_ylabel("Prompt + Output Tokens")
    axes[1].set_ylim(0, max(tokens) * 1.22)
    axes[1].grid(axis="y", zorder=0)
    for bar, val in zip(bars1, tokens):
        axes[1].text(bar.get_x() + bar.get_width() / 2, val + 55, f"{val:,.0f}", ha="center", va="bottom", fontsize=9)

    # Panel 3: Mean Latency
    bars2 = axes[2].bar(short_labels, latency, color=colors, width=0.58, zorder=3)
    axes[2].set_title("Mean Latency / Case (s) ↓")
    axes[2].set_ylabel("Seconds")
    axes[2].set_ylim(0, max(latency) * 1.22)
    axes[2].grid(axis="y", zorder=0)
    for bar, val in zip(bars2, latency):
        axes[2].text(bar.get_x() + bar.get_width() / 2, val + 0.2, f"{val:.2f}s", ha="center", va="bottom", fontsize=9)

    for ax in axes:
        ax.tick_params(axis="x", labelsize=9.2)

    fig.suptitle("Computational Cost & Efficiency Comparison (5 Systems, 80 Cases Each)", fontsize=13, fontweight="bold", y=1.03)
    fig.tight_layout()
    out_path = out_dir / "fig2_phase4_efficiency.png"
    fig.savefig(out_path, dpi=300, bbox_inches="tight")
    plt.close(fig)
    return out_path


def _plot_stratum_breakdown(analysis: dict[str, Any], out_dir: Path) -> Path:
    systems = list(SYSTEM_LABELS.keys())
    strata = ["S1", "S2", "S3", "S4"]
    stratum_titles = {
        "S1": "S1\nClear + Full",
        "S2": "S2\nVague + Full",
        "S3": "S3\nClear + Missing",
        "S4": "S4\nVague + Missing",
    }
    lookup = {(row["system"], row["stratum"]): row for row in analysis["by_system_and_stratum"]}

    fig, axes = plt.subplots(1, 2, figsize=(13.5, 4.8))
    metric_specs = [
        ("egp_micro", "Evidence-Grounded Precision (EGP %) by Stratum ↑", "YlGnBu"),
        ("ucr_mean", "Unsupported Claim Rate (UCR %) by Stratum ↓", "YlOrRd"),
    ]

    for ax, (key, title, cmap) in zip(axes, metric_specs):
        matrix = np.zeros((len(systems), len(strata)))
        for i, sys_name in enumerate(systems):
            for j, stratum in enumerate(strata):
                val = lookup[(sys_name, stratum)].get(key)
                matrix[i, j] = (float(val) * 100.0) if val is not None else np.nan

        im = ax.imshow(matrix, cmap=cmap, vmin=0, vmax=100, aspect="auto")
        ax.set_xticks(np.arange(len(strata)))
        ax.set_xticklabels([stratum_titles[s] for s in strata], fontsize=8.8)
        ax.set_yticks(np.arange(len(systems)))
        ax.set_yticklabels([SYSTEM_LABELS[s].replace("\n", " — ") for s in systems], fontsize=8.8)
        ax.set_title(title)

        for i in range(len(systems)):
            for j in range(len(strata)):
                val = matrix[i, j]
                txt = "N/A" if np.isnan(val) else f"{val:.1f}%"
                text_color = "white" if (not np.isnan(val) and val >= 60) else "#0F172A"
                ax.text(j, i, txt, ha="center", va="center", color=text_color, fontsize=9, fontweight="bold")

        fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04, label="%")

    fig.tight_layout()
    out_path = out_dir / "fig3_phase4_stratum_heatmap.png"
    fig.savefig(out_path, dpi=300, bbox_inches="tight")
    plt.close(fig)
    return out_path


def _plot_matched_ablation_routing(ablation_report: dict[str, Any], out_dir: Path) -> Path:
    systems = [s for s in ABLATION_LABELS if s in ablation_report["metrics"]]
    strata = ["S1", "S2", "S3", "S4"]

    fig, axes = plt.subplots(1, 2, figsize=(13.5, 5.0))

    # Panel A: Expected-route rate across S1-S4
    x = np.arange(len(strata))
    width = 0.19
    for idx, sys_name in enumerate(systems):
        offsets = x + (idx - (len(systems) - 1) / 2) * width
        rates = [
            (ablation_report["metrics"][sys_name]["scenario_metrics"][st]["expected_behavior_rate"] or 0.0) * 100.0
            for st in strata
        ]
        bars = axes[0].bar(
            offsets,
            rates,
            width=width * 0.9,
            label=ABLATION_LABELS[sys_name].replace("\n", " "),
            color=PALETTE[sys_name],
            zorder=3,
        )
        for bar, val in zip(bars, rates):
            axes[0].text(
                bar.get_x() + bar.get_width() / 2,
                val + 1.8,
                f"{val:.0f}%",
                ha="center",
                va="bottom",
                fontsize=7.8,
            )

    axes[0].set_xticks(x)
    axes[0].set_xticklabels(["S1\nClear+Full", "S2\nVague+Full", "S3\nClear+Miss", "S4\nVague+Miss"])
    axes[0].set_ylabel("Policy Compliance Rate (%)")
    axes[0].set_ylim(0, 115)
    axes[0].set_title("A. Policy Routing Compliance by Stratum (Matched Ablation)")
    axes[0].grid(axis="y", zorder=0)
    axes[0].legend(loc="lower center", bbox_to_anchor=(0.5, -0.25), ncol=2, frameon=False, fontsize=8.5)

    # Panel B: S4 Clarification vs Abstain behavior (Catalog Gate effect)
    x2 = np.arange(len(systems))
    w2 = 0.34
    clarify_s4 = [
        (ablation_report["metrics"][s]["scenario_metrics"]["S4"]["clarification_rate"] or 0.0) * 100.0
        for s in systems
    ]
    abstain_s4 = [
        (ablation_report["metrics"][s]["scenario_metrics"]["S4"]["abstain_disclose_rate"] or 0.0) * 100.0
        for s in systems
    ]
    b_clar = axes[1].bar(x2 - w2 / 2, clarify_s4, width=w2, label="Ask Clarification (Wasted on S4)", color="#E11D48", zorder=3)
    b_abst = axes[1].bar(x2 + w2 / 2, abstain_s4, width=w2, label="Abstain / Disclose (Safe on S4)", color="#0F766E", zorder=3)
    for bars in (b_clar, b_abst):
        for bar in bars:
            val = bar.get_height()
            axes[1].text(bar.get_x() + bar.get_width() / 2, val + 1.8, f"{val:.0f}%", ha="center", va="bottom", fontsize=8.5)

    axes[1].set_xticks(x2)
    axes[1].set_xticklabels([ABLATION_LABELS[s] for s in systems], fontsize=8.8)
    axes[1].set_ylabel("Rate on S4 (%)")
    axes[1].set_ylim(0, 115)
    axes[1].set_title("B. S4 (Vague + Missing Data): Probe vs. Safe Abstain")
    axes[1].grid(axis="y", zorder=0)
    axes[1].legend(loc="lower center", bbox_to_anchor=(0.5, -0.25), ncol=2, frameon=False, fontsize=8.5)

    fig.tight_layout()
    out_path = out_dir / "fig4_matched_ablation_routing.png"
    fig.savefig(out_path, dpi=300, bbox_inches="tight")
    plt.close(fig)
    return out_path


def _plot_matched_ablation_cost(ablation_report: dict[str, Any], out_dir: Path) -> Path:
    systems = [s for s in ABLATION_LABELS if s in ablation_report["metrics"]]
    labels = [ABLATION_LABELS[s] for s in systems]
    colors = [PALETTE[s] for s in systems]
    case_count = ablation_report["case_count"]

    mean_calls = [ablation_report["metrics"][s]["total_agent_calls"] / case_count for s in systems]
    s1_calls = []
    for sys_name in systems:
        s1_rows = [
            row for row in ablation_report["results"]
            if row["baseline"] == sys_name and row["scenario"] == "S1"
        ]
        s1_calls.append(
            sum(row["agent_calls"] for row in s1_rows) / len(s1_rows) if s1_rows else 0.0
        )

    mean_tokens = [
        (ablation_report["metrics"][s]["prompt_tokens"] + ablation_report["metrics"][s]["output_tokens"]) / case_count
        for s in systems
    ]
    mean_latency = [ablation_report["metrics"][s]["mean_latency_seconds"] for s in systems]

    fig, axes = plt.subplots(1, 3, figsize=(14, 4.7))

    # Panel 1: Overall vs S1 Agent Calls
    x = np.arange(len(systems))
    w = 0.36
    b1 = axes[0].bar(x - w / 2, mean_calls, width=w, label="All Strata (80 cases)", color="#0F766E", zorder=3)
    b2 = axes[0].bar(x + w / 2, s1_calls, width=w, label="S1 Only (Early-Exit target)", color="#EA580C", zorder=3)
    for bars in (b1, b2):
        for bar in bars:
            val = bar.get_height()
            axes[0].text(bar.get_x() + bar.get_width() / 2, val + 0.05, f"{val:.2f}", ha="center", va="bottom", fontsize=8.3)
    axes[0].set_xticks(x)
    axes[0].set_xticklabels(labels, fontsize=8.5)
    axes[0].set_ylabel("Agent Calls / Case")
    axes[0].set_ylim(0, max(max(mean_calls), max(s1_calls)) * 1.28)
    axes[0].set_title("A. Agent Calls (Overall vs. S1) ↓")
    axes[0].grid(axis="y", zorder=0)
    axes[0].legend(frameon=False, fontsize=8)

    # Panel 2: Mean Tokens
    bars_t = axes[1].bar(labels, mean_tokens, color=colors, width=0.56, zorder=3)
    axes[1].set_title("B. Mean LLM Tokens / Case ↓")
    axes[1].set_ylabel("Prompt + Output Tokens")
    axes[1].set_ylim(0, max(mean_tokens) * 1.22)
    axes[1].grid(axis="y", zorder=0)
    for bar, val in zip(bars_t, mean_tokens):
        axes[1].text(bar.get_x() + bar.get_width() / 2, val + 45, f"{val:,.0f}", ha="center", va="bottom", fontsize=8.8)

    # Panel 3: Mean Latency
    bars_l = axes[2].bar(labels, mean_latency, color=colors, width=0.56, zorder=3)
    axes[2].set_title("C. Mean Latency / Case (s) ↓")
    axes[2].set_ylabel("Seconds")
    axes[2].set_ylim(0, max(mean_latency) * 1.22)
    axes[2].grid(axis="y", zorder=0)
    for bar, val in zip(bars_l, mean_latency):
        axes[2].text(bar.get_x() + bar.get_width() / 2, val + 0.18, f"{val:.2f}s", ha="center", va="bottom", fontsize=8.8)

    for ax in axes[1:]:
        ax.tick_params(axis="x", labelsize=8.5)

    fig.suptitle(f"Matched Ablation: Computational Cost & Workflow Efficiency (n = {case_count} cases)", fontsize=13, fontweight="bold", y=1.03)
    fig.tight_layout()
    out_path = out_dir / "fig5_matched_ablation_cost.png"
    fig.savefig(out_path, dpi=300, bbox_inches="tight")
    plt.close(fig)
    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate publication-ready figures for Phase 4 and Matched Ablation.")
    parser.add_argument(
        "--phase4-analysis",
        type=Path,
        default=Path("reports/phase4/phase4_annotation_analysis.json"),
    )
    parser.add_argument(
        "--ablation-results",
        type=Path,
        default=Path("reports/phase3-ablation/phase3_baseline_results.json"),
    )
    parser.add_argument("--output-dir", type=Path, default=Path("reports/figures"))
    args = parser.parse_args()

    _configure_style()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    generated: list[str] = []

    if args.phase4_analysis.exists():
        analysis = _load_json(args.phase4_analysis)
        generated.append(str(_plot_phase4_quality(analysis, args.output_dir)))
        generated.append(str(_plot_phase4_efficiency(analysis, args.output_dir)))
        generated.append(str(_plot_stratum_breakdown(analysis, args.output_dir)))

    if args.ablation_results.exists():
        ablation = _load_json(args.ablation_results)
        generated.append(str(_plot_matched_ablation_routing(ablation, args.output_dir)))
        generated.append(str(_plot_matched_ablation_cost(ablation, args.output_dir)))

    print(json.dumps({"generated_figures": generated}, indent=2))


if __name__ == "__main__":
    main()
