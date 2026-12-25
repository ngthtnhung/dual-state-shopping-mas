from __future__ import annotations

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Circle, FancyArrowPatch, FancyBboxPatch, Polygon


COLORS = {
    "navy": "#183A5A",
    "navy_dark": "#0F2942",
    "gold": "#F3C64F",
    "gold_edge": "#B45309",
    "red": "#C94A32",
    "red_dark": "#991B1B",
    "teal": "#0F766E",
    "amber": "#B45309",
    "slate": "#1E293B",
    "muted": "#475569",
    "border": "#94A3B8",
    "card_bg": "#F8FAFC",
    "white": "#FFFFFF",
}


def _configure_style() -> None:
    plt.rcParams.update(
        {
            "font.family": "DejaVu Sans",
            "mathtext.fontset": "stix",
            "figure.facecolor": COLORS["white"],
            "axes.facecolor": COLORS["white"],
        }
    )


def _draw_box(
    ax: plt.Axes,
    x: float,
    y: float,
    w: float,
    h: float,
    *,
    facecolor: str,
    edgecolor: str = "none",
    lw: float = 1.0,
    linestyle: str = "-",
    radius: float = 1.1,
    zorder: int = 3,
    alpha: float = 1.0,
) -> FancyBboxPatch:
    patch = FancyBboxPatch(
        (x, y),
        w,
        h,
        boxstyle=f"round,pad=0,rounding_size={radius}",
        facecolor=facecolor,
        edgecolor=edgecolor,
        linewidth=lw,
        linestyle=linestyle,
        zorder=zorder,
        alpha=alpha,
    )
    ax.add_patch(patch)
    return patch


def _draw_parallelogram(
    ax: plt.Axes,
    x: float,
    y: float,
    w: float,
    h: float,
    *,
    skew: float = 1.8,
    facecolor: str = COLORS["gold"],
    edgecolor: str = COLORS["gold_edge"],
    lw: float = 1.1,
    zorder: int = 4,
) -> Polygon:
    pts = [
        (x + skew, y),
        (x + w, y),
        (x + w - skew, y + h),
        (x, y + h),
    ]
    poly = Polygon(
        pts,
        closed=True,
        facecolor=facecolor,
        edgecolor=edgecolor,
        linewidth=lw,
        zorder=zorder,
    )
    ax.add_patch(poly)
    return poly


def _draw_operator(
    ax: plt.Axes,
    cx: float,
    cy: float,
    symbol: str,
    *,
    radius: float = 2.0,
    edgecolor: str = COLORS["slate"],
    zorder: int = 6,
) -> None:
    circ = Circle(
        (cx, cy),
        radius=radius,
        facecolor=COLORS["white"],
        edgecolor=edgecolor,
        linewidth=1.4,
        zorder=zorder,
    )
    ax.add_patch(circ)
    ax.text(
        cx,
        cy - 0.1,
        symbol,
        ha="center",
        va="center",
        fontsize=12.5,
        fontweight="bold",
        color=COLORS["slate"],
        zorder=zorder + 1,
    )


def _draw_arrow(
    ax: plt.Axes,
    pts: list[tuple[float, float]],
    *,
    dashed: bool = False,
    color: str = COLORS["slate"],
    lw: float = 1.25,
    mutation_scale: float = 11.0,
    zorder: int = 5,
) -> None:
    if len(pts) > 2:
        xs = [p[0] for p in pts[:-1]]
        ys = [p[1] for p in pts[:-1]]
        ax.plot(
            xs,
            ys,
            linestyle="--" if dashed else "-",
            color=color,
            linewidth=lw,
            zorder=zorder,
        )
    arrow = FancyArrowPatch(
        pts[-2],
        pts[-1],
        arrowstyle="-|>",
        mutation_scale=mutation_scale,
        linestyle="--" if dashed else "-",
        color=color,
        linewidth=lw,
        shrinkA=0,
        shrinkB=0,
        zorder=zorder,
    )
    ax.add_patch(arrow)


def _draw_legend(ax: plt.Axes) -> None:
    _draw_box(
        ax,
        2.5,
        81.5,
        62.5,
        21.0,
        facecolor=COLORS["card_bg"],
        edgecolor=COLORS["slate"],
        lw=1.3,
        linestyle="--",
        radius=1.0,
        zorder=2,
    )
    # Column 1: Connectors & Operators
    _draw_arrow(ax, [(4.2, 95.3), (10.2, 95.3)], lw=1.4)
    ax.text(11.6, 95.3, "State & Evidence Flow", va="center", fontsize=8.4, color=COLORS["slate"])

    _draw_arrow(ax, [(4.2, 90.8), (10.2, 90.8)], dashed=True, lw=1.4)
    ax.text(11.6, 90.8, "Early-Exit / Feedback", va="center", fontsize=8.4, color=COLORS["slate"])

    _draw_operator(ax, 7.2, 85.8, r"$\otimes$", radius=1.5)
    ax.text(
        11.6,
        85.8,
        r"Joint Conditioning ($\mathcal{S}_Q \times \mathcal{S}_E$)",
        va="center",
        fontsize=8.2,
        color=COLORS["slate"],
    )

    # Column 2: Block Semantics & Evidence Fusion
    _draw_box(ax, 36.8, 96.1, 4.2, 2.4, facecolor=COLORS["navy"], radius=0.4, zorder=4)
    ax.text(42.2, 97.3, "Agent / Processing Module", va="center", fontsize=8.4, color=COLORS["slate"])

    _draw_parallelogram(ax, 36.8, 92.3, 4.4, 2.4, skew=0.7, facecolor=COLORS["gold"], zorder=4)
    ax.text(42.2, 93.5, "Scoring & Threshold Gate", va="center", fontsize=8.4, color=COLORS["slate"])

    _draw_box(ax, 36.8, 88.5, 4.2, 2.4, facecolor=COLORS["red"], radius=0.4, zorder=4)
    ax.text(42.2, 89.7, "Conflict & Safety Gate", va="center", fontsize=8.4, color=COLORS["slate"])

    _draw_box(ax, 36.8, 84.6, 4.2, 2.4, facecolor=COLORS["teal"], radius=0.4, zorder=4)
    ax.text(42.2, 85.8, "State / Advisory Output", va="center", fontsize=8.4, color=COLORS["slate"])
    _draw_box(ax, 4.2, 98.5, 5.4, 2.4, facecolor="#334155", radius=0.4, zorder=4)
    ax.text(11.6, 99.7, "Input / Data Source", va="center", fontsize=8.4, color=COLORS["slate"])
    _draw_operator(ax, 38.9, 100.4, r"$\oplus$", radius=1.25)
    ax.text(
        42.2,
        100.4,
        "Evidence Fusion",
        va="center",
        fontsize=8.4,
        color=COLORS["slate"],
    )


def generate_diagram(output_dir: Path) -> list[Path]:
    _configure_style()
    fig, ax = plt.subplots(figsize=(21, 11.2))
    ax.set_xlim(0, 206)
    ax.set_ylim(2, 106)
    ax.set_aspect("equal")
    ax.axis("off")

    # =========================================================================
    # TOP ROW: Legend + Action 1 (ASK_CLARIFICATION) + ConflictEvaluator Zoom
    # =========================================================================
    _draw_legend(ax)

    # Action 1: ASK_CLARIFICATION
    _draw_box(
        ax,
        69.5,
        84.0,
        45.5,
        15.5,
        facecolor=COLORS["teal"],
        edgecolor=COLORS["navy_dark"],
        lw=1.3,
        radius=1.5,
        zorder=4,
    )
    ax.text(
        92.25,
        96.4,
        "Action 1: ASK_CLARIFICATION",
        ha="center",
        va="center",
        fontsize=10.0,
        fontweight="bold",
        color=COLORS["white"],
        zorder=5,
    )
    ax.text(
        92.25,
        91.5,
        r"Clarify iff $\mathcal{A}_{\mathrm{clar}} \neq \varnothing$  (Prevents Probe Waste)",
        ha="center",
        va="center",
        fontsize=8.4,
        color="#CCFBF1",
        zorder=5,
    )
    ax.text(
        92.25,
        87.1,
        r"Grounded question over $\mathcal{A}_{\mathrm{clar}}$ + simulated/user reply $u_{\mathrm{ans}}$",
        ha="center",
        va="center",
        fontsize=7.9,
        color=COLORS["white"],
        zorder=5,
    )

    # Zoomed-in ConflictEvaluator Internal Algorithm (Top-Right)
    _draw_box(
        ax,
        127.0,
        81.5,
        76.5,
        21.0,
        facecolor=COLORS["card_bg"],
        edgecolor=COLORS["muted"],
        lw=1.2,
        linestyle="--",
        radius=1.2,
        zorder=2,
    )
    ax.text(
        165.25,
        99.8,
        "ConflictEvaluator Internal Algorithm",
        ha="center",
        va="top",
        fontsize=10.2,
        fontweight="bold",
        color=COLORS["slate"],
        zorder=4,
    )
    # Rule 1 pill
    _draw_box(ax, 129.0, 90.6, 72.5, 6.2, facecolor=COLORS["white"], edgecolor="#FCA5A5", lw=1.0, radius=0.8, zorder=3)
    ax.text(
        130.3,
        93.7,
        r"1. Experiential Drift:  $\mathrm{spec}_p(a)\neq\varnothing \;\wedge\; N_{p,a}\geq 3 \;\wedge\; \frac{N_{p,a}^{(-)}}{N_{p,a}} \geq 0.67$",
        ha="left",
        va="center",
        fontsize=8.2,
        color=COLORS["red_dark"],
        zorder=4,
    )
    # Rule 2 pill
    _draw_box(ax, 129.0, 83.1, 72.5, 6.2, facecolor=COLORS["white"], edgecolor="#FCA5A5", lw=1.0, radius=0.8, zorder=3)
    ax.text(
        130.3,
        86.2,
        r"2. Variant Conflict (asin vs. parent_asin):  $\exists v_1, v_2:\; N_{v_i,a}\geq 3 \;\wedge\; \mathrm{maj}(v_1)=+ \;\wedge\; \mathrm{maj}(v_2)=-$",
        ha="left",
        va="center",
        fontsize=7.9,
        color=COLORS["red_dark"],
        zorder=4,
    )

    # =========================================================================
    # STAGE 1: DUAL-STATE PROFILING (Analyze & Retrieve)
    # =========================================================================
    _draw_box(
        ax,
        2.5,
        8.0,
        63.5,
        67.0,
        facecolor=COLORS["card_bg"],
        edgecolor=COLORS["border"],
        lw=1.3,
        linestyle="--",
        radius=1.4,
        zorder=1,
    )
    ax.text(
        42.5,
        73.0,
        "1. Dual-State Profiling (Analyze & Retrieve)",
        ha="center",
        va="top",
        fontsize=10.5,
        fontweight="bold",
        color=COLORS["slate"],
        zorder=3,
    )

    # Input: User Query & Offline Store
    _draw_box(ax, 4.2, 49.0, 14.3, 12.0, facecolor="#334155", radius=1.0, zorder=4)
    ax.text(11.35, 56.8, "User Query", ha="center", va="center", fontsize=9.2, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(11.35, 52.3, r"$q_t$ (text)", ha="center", va="center", fontsize=8.5, color="#E2E8F0", zorder=5)

    _draw_box(ax, 4.2, 22.0, 14.3, 17.5, facecolor="#334155", edgecolor=COLORS["navy_dark"], lw=1.0, radius=1.0, zorder=4)
    ax.text(11.35, 35.8, "Offline Store", ha="center", va="center", fontsize=9.0, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(11.35, 31.2, r"$\mathcal{D}_{\mathrm{cat}}$: 32,945", ha="center", va="center", fontsize=7.9, color="#E2E8F0", zorder=5)
    ax.text(11.35, 27.6, "(SQLite FTS5)", ha="center", va="center", fontsize=7.5, color="#CBD5E1", zorder=5)
    ax.text(11.35, 24.1, r"$\mathcal{D}_{\mathrm{rev}}$: 464,185", ha="center", va="center", fontsize=7.9, color="#E2E8F0", zorder=5)

    # Upper Sub-branch: Query State S_Q
    _draw_box(ax, 20.5, 44.5, 44.0, 24.5, facecolor=COLORS["white"], edgecolor="#CBD5E1", lw=1.0, radius=1.0, zorder=2)
    ax.text(42.5, 67.3, r"Query State Module ($\mathcal{S}_Q$)", ha="center", va="top", fontsize=9.0, fontweight="bold", color=COLORS["teal"], zorder=3)

    _draw_box(ax, 22.0, 48.0, 13.5, 16.0, facecolor=COLORS["navy"], radius=0.9, zorder=4)
    ax.text(28.75, 60.5, "QueryAnalyzer", ha="center", va="center", fontsize=8.6, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(28.75, 55.6, r"Extract $\mathcal{C}_{\mathrm{hard}}, \mathcal{A}_{\mathrm{target}}$", ha="center", va="center", fontsize=7.5, color="#E2E8F0", zorder=5)
    ax.text(28.75, 51.3, "Norm: GB, IN, HR, G", ha="center", va="center", fontsize=7.1, color="#CBD5E1", zorder=5)

    _draw_parallelogram(ax, 37.3, 48.5, 15.8, 15.0, skew=1.4, facecolor=COLORS["gold"], zorder=4)
    ax.text(45.2, 60.3, "Ambiguity", ha="center", va="center", fontsize=8.2, fontweight="bold", color=COLORS["slate"], zorder=5)
    ax.text(45.2, 56.5, r"$U_Q(a)=0.65$ (vague)", ha="center", va="center", fontsize=7.1, color=COLORS["slate"], zorder=5)
    ax.text(45.2, 53.3, r"$0.0$ ($\mathcal{C}_{\mathrm{hard}}$) | $0.35$ (else)", ha="center", va="center", fontsize=6.9, color=COLORS["slate"], zorder=5)
    ax.text(45.2, 50.3, r"(window $\leq 24$ chars)", ha="center", va="center", fontsize=6.6, color=COLORS["muted"], zorder=5)

    _draw_box(ax, 54.6, 50.0, 8.6, 12.0, facecolor=COLORS["teal"], radius=0.9, zorder=4)
    ax.text(58.9, 58.2, r"$\mathcal{S}_Q$", ha="center", va="center", fontsize=11.0, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(58.9, 53.3, r"$(\mathcal{C}_{\mathrm{hard}}, U_Q)$", ha="center", va="center", fontsize=7.2, color="#CCFBF1", zorder=5)

    # Lower Sub-branch: Catalog State S_E
    _draw_box(ax, 20.5, 11.0, 44.0, 30.5, facecolor=COLORS["white"], edgecolor="#CBD5E1", lw=1.0, radius=1.0, zorder=2)
    ax.text(46.0, 39.8, r"Catalog & Evidence State Module ($\mathcal{S}_E$)", ha="center", va="top", fontsize=9.0, fontweight="bold", color=COLORS["teal"], zorder=3)

    _draw_box(ax, 22.0, 14.5, 13.5, 21.5, facecolor=COLORS["navy"], radius=0.9, zorder=4)
    ax.text(28.75, 32.8, "CatalogProfiler", ha="center", va="center", fontsize=8.5, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(28.75, 28.4, r"Filter $p \models \mathcal{C}_{\mathrm{hard}}$", ha="center", va="center", fontsize=7.6, color="#E2E8F0", zorder=5)
    ax.text(28.75, 23.0, r"Top-$K$: $s = 0.85\,\mathrm{lex}$", ha="center", va="center", fontsize=7.3, color="#E2E8F0", zorder=5)
    ax.text(28.75, 18.2, r"$+ 0.15\,(r_p / 5)$", ha="center", va="center", fontsize=7.3, color="#CBD5E1", zorder=5)

    _draw_parallelogram(ax, 36.8, 14.8, 16.8, 20.8, skew=1.0, facecolor=COLORS["gold"], zorder=4)
    ax.text(44.8, 31.8, "Coverage & Entropy", ha="center", va="center", fontsize=7.3, fontweight="bold", color=COLORS["slate"], zorder=5)
    ax.text(45.2, 26.2, r"$\mathrm{Comp}=\frac{1}{|\mathcal{K}|}\sum \mathbb{I}[\mathrm{spec}\neq\varnothing]$", ha="center", va="center", fontsize=7.0, color=COLORS["slate"], zorder=5)
    ax.text(45.2, 19.3, r"$\hat{H}=-\frac{\sum P(\omega)\ln P(\omega)}{\ln|\Omega_a|}$", ha="center", va="center", fontsize=7.2, color=COLORS["slate"], zorder=5)

    _draw_box(ax, 54.6, 19.0, 8.6, 12.5, facecolor=COLORS["teal"], radius=0.9, zorder=4)
    ax.text(58.9, 27.5, r"$\mathcal{S}_E$", ha="center", va="center", fontsize=11.0, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(58.9, 22.4, r"$(\mathcal{K}, \mathrm{Comp}, \hat{H})$", ha="center", va="center", fontsize=7.0, color="#CCFBF1", zorder=5)

    # Arrows inside Stage 1
    _draw_arrow(ax, [(18.5, 56.0), (22.0, 56.0)])
    _draw_arrow(ax, [(18.5, 53.0), (19.5, 53.0), (19.5, 30.0), (21.9, 30.0)])
    _draw_arrow(ax, [(18.5, 26.5), (22.0, 26.5)])
    _draw_arrow(ax, [(35.5, 56.0), (37.8, 56.0)])
    _draw_arrow(ax, [(52.5, 56.0), (54.6, 56.0)])
    _draw_arrow(ax, [(35.5, 25.2), (37.15, 25.2)])
    _draw_arrow(ax, [(53.3, 25.2), (54.6, 25.2)])
    # QueryState feeds into CatalogProfiler
    _draw_arrow(ax, [(25.0, 47.8), (25.0, 36.3)], lw=1.15)

    # =========================================================================
    # STAGE 2: DUAL-CONDITIONED ADAPTIVE ORCHESTRATOR
    # =========================================================================
    # Stacked background cards (like Spatio-Temporal Module in reference)
    _draw_box(ax, 70.6, 10.2, 78.6, 65.8, facecolor="#F1F5F9", edgecolor="#94A3B8", lw=1.0, radius=1.4, zorder=1)
    _draw_box(ax, 69.8, 9.2, 78.6, 65.8, facecolor="#F8FAFC", edgecolor="#64748B", lw=1.1, radius=1.4, zorder=1)
    _draw_box(ax, 69.0, 8.0, 78.6, 66.0, facecolor=COLORS["white"], edgecolor=COLORS["slate"], lw=1.5, radius=1.4, zorder=2)

    ax.text(
        115.5,
        72.1,
        "2. Dual-Conditioned Orchestrator (Joint Policy Gates)",
        ha="center",
        va="top",
        fontsize=10.1,
        fontweight="bold",
        color=COLORS["slate"],
        zorder=3,
    )

    # Sub-box 2A: Joint Clarification Gate
    _draw_box(ax, 71.0, 20.5, 35.5, 47.0, facecolor="#F8FAFC", edgecolor=COLORS["border"], lw=1.0, radius=1.0, zorder=2)
    ax.text(105.5, 65.7, r"2A. Clarification ($\mathcal{G}_{\mathrm{clar}}$)", ha="right", va="top", fontsize=8.8, fontweight="bold", color=COLORS["slate"], zorder=3)

    _draw_operator(ax, 74.5, 43.0, r"$\otimes$", radius=2.0)

    _draw_parallelogram(ax, 78.4, 37.5, 26.8, 19.5, skew=1.5, facecolor=COLORS["gold"], zorder=4)
    ax.text(91.8, 53.0, r"Clarifiable Attributes $\mathcal{A}_{\mathrm{clar}}$", ha="center", va="center", fontsize=8.1, fontweight="bold", color=COLORS["slate"], zorder=5)
    ax.text(91.8, 47.5, r"$U_Q(a)\geq 0.5 \;\wedge\; \mathrm{Comp}(a)\geq 0.5$", ha="center", va="center", fontsize=7.5, color=COLORS["slate"], zorder=5)
    ax.text(91.8, 42.3, r"$\wedge\; \hat{H}(a)\geq 0.3$", ha="center", va="center", fontsize=7.5, color=COLORS["slate"], zorder=5)

    # Unresolved attributes note box inside 2A
    _draw_box(ax, 78.4, 22.8, 26.8, 11.2, facecolor=COLORS["white"], edgecolor="#FCA5A5", lw=1.0, radius=0.8, zorder=3)
    ax.text(91.8, 30.8, r"$\mathcal{A}_{\mathrm{unres}} = \{a \mid U_Q(a)\geq 0.5 \wedge a \notin \mathcal{A}_{\mathrm{clar}}\}$", ha="center", va="center", fontsize=7.2, fontweight="bold", color=COLORS["red_dark"], zorder=4)
    ax.text(91.8, 25.8, "Blocks Probe Waste when catalog lacks data", ha="center", va="center", fontsize=6.7, color=COLORS["muted"], zorder=4)

    # Arrows from Stage 1 into ⊗ and into Gate
    _draw_arrow(ax, [(63.2, 56.0), (74.5, 56.0), (74.5, 45.0)])
    _draw_arrow(ax, [(63.2, 25.2), (74.5, 25.2), (74.5, 41.0)])
    _draw_arrow(ax, [(76.5, 43.0), (79.15, 43.0)])
    _draw_arrow(ax, [(91.8, 37.5), (91.8, 34.0)], color=COLORS["red"], lw=1.1)

    # Upward arrow from 2A to Action 1: ASK_CLARIFICATION (cleanly to the left of titles)
    _draw_arrow(ax, [(80.0, 57.3), (80.0, 83.7)], color=COLORS["teal"], lw=1.5)
    ax.text(
        78.9,
        78.5,
        r"$\mathcal{A}_{\mathrm{clar}} \neq \varnothing$",
        ha="right",
        va="center",
        fontsize=8.6,
        fontweight="bold",
        color=COLORS["teal"],
        bbox=dict(boxstyle="round,pad=0.2", facecolor=COLORS["white"], edgecolor="none"),
        zorder=6,
    )

    # Dashed Multi-Turn Feedback loop from Action 1 back to User Query q_t
    _draw_arrow(
        ax,
        [(69.5, 91.5), (66.8, 91.5), (66.8, 78.2), (11.35, 78.2), (11.35, 61.0)],
        dashed=True,
        color=COLORS["teal"],
        lw=1.35,
    )
    ax.text(
        40.0,
        79.4,
        r"Multi-Turn Clarification Feedback: $q_{t+1} \leftarrow q_t \oplus u_{\mathrm{ans}}$",
        ha="center",
        va="center",
        fontsize=8.3,
        fontweight="bold",
        color=COLORS["teal"],
        bbox=dict(boxstyle="round,pad=0.2", facecolor=COLORS["white"], edgecolor="none"),
        zorder=6,
    )

    # Sub-box 2B: Evidence-State Gate & Specialist Agents
    _draw_box(ax, 110.2, 20.5, 36.0, 47.0, facecolor="#F8FAFC", edgecolor=COLORS["border"], lw=1.0, radius=1.0, zorder=2)
    ax.text(128.2, 65.7, r"2B. Evidence Gate & Agents ($\mathcal{G}_{\mathrm{evid}}$)", ha="center", va="top", fontsize=8.8, fontweight="bold", color=COLORS["slate"], zorder=3)

    _draw_parallelogram(ax, 111.7, 36.8, 12.8, 19.0, skew=1.1, facecolor=COLORS["gold"], zorder=4)
    ax.text(118.1, 51.0, r"$\mathcal{A}_{\mathrm{miss}}$ &", ha="center", va="center", fontsize=8.0, fontweight="bold", color=COLORS["slate"], zorder=5)
    ax.text(118.1, 47.0, r"$I_{\mathrm{exp}}(q)$", ha="center", va="center", fontsize=8.0, fontweight="bold", color=COLORS["slate"], zorder=5)
    ax.text(118.1, 41.4, r"$\mathrm{Comp}<1$", ha="center", va="center", fontsize=7.3, color=COLORS["slate"], zorder=5)

    # Arrow from 2A to 2B
    _draw_arrow(ax, [(104.7, 47.0), (111.95, 47.0)])
    ax.text(
        108.35,
        49.2,
        r"$\mathcal{A}_{\mathrm{clar}}=\varnothing$",
        ha="center",
        va="bottom",
        fontsize=7.2,
        fontweight="bold",
        color=COLORS["slate"],
        bbox=dict(boxstyle="round,pad=0.12", facecolor=COLORS["white"], edgecolor="none"),
        zorder=6,
    )

    # Specialist Agents inside 2B
    _draw_box(ax, 127.3, 49.5, 14.4, 11.8, facecolor=COLORS["navy"], radius=0.9, zorder=4)
    ax.text(134.5, 57.6, "SpecAgent", ha="center", va="center", fontsize=8.3, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(134.5, 52.8, r"if $\mathcal{A}_{\mathrm{miss}}\neq\varnothing$", ha="center", va="center", fontsize=7.3, color="#E2E8F0", zorder=5)

    _draw_box(ax, 127.3, 27.5, 14.4, 16.0, facecolor=COLORS["navy"], radius=0.9, zorder=4)
    ax.text(134.5, 39.8, "ReviewAgent", ha="center", va="center", fontsize=8.3, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(134.5, 35.8, "+ SetFit ABSA", ha="center", va="center", fontsize=7.5, fontweight="bold", color="#93C5FD", zorder=5)
    ax.text(134.5, 30.8, r"$\mathcal{A}_{\mathrm{miss}}\neq\varnothing \vee I_{\mathrm{exp}}$", ha="center", va="center", fontsize=7.1, color="#E2E8F0", zorder=5)

    _draw_operator(ax, 144.2, 44.5, r"$\oplus$", radius=1.75)

    # Arrows inside 2B
    _draw_arrow(ax, [(124.0, 50.5), (125.6, 50.5), (125.6, 55.4), (127.3, 55.4)])
    _draw_arrow(ax, [(124.4, 42.5), (125.6, 42.5), (125.6, 35.5), (127.3, 35.5)])
    _draw_arrow(ax, [(141.7, 55.4), (144.2, 55.4), (144.2, 46.25)])
    _draw_arrow(ax, [(141.7, 35.5), (144.2, 35.5), (144.2, 42.75)])

    # Action 2 label badge cleanly inside 2B bottom (right of Early-Exit drop)
    _draw_box(ax, 120.2, 21.8, 24.8, 3.6, facecolor="#EFF6FF", edgecolor="#93C5FD", lw=0.8, radius=0.6, zorder=6)
    ax.text(
        132.6,
        23.6,
        "Action 2: ACTIVATE_EVIDENCE_AGENTS",
        ha="center",
        va="center",
        fontsize=6.3,
        fontweight="bold",
        color=COLORS["navy"],
        zorder=7,
    )

    # Early-Exit Skip Connection along bottom (dashed)
    _draw_arrow(
        ax,
        [(118.1, 36.8), (118.1, 11.8), (160.5, 11.8), (160.5, 21.0)],
        dashed=True,
        color=COLORS["navy"],
        lw=1.45,
    )
    ax.text(
        134.0,
        16.0,
        r"Skip specialists:  $\mathcal{A}_{\mathrm{miss}}=\varnothing \;\wedge\; I_{\mathrm{exp}}=0$",
        ha="center",
        va="center",
        fontsize=8.2,
        fontweight="bold",
        color=COLORS["navy"],
        bbox=dict(boxstyle="round,pad=0.22", facecolor="#EFF6FF", edgecolor="#93C5FD", lw=0.8),
        zorder=6,
    )

    # =========================================================================
    # STAGE 3: CONFLICT CHECK & DECISION SYNTHESIS
    # =========================================================================
    _draw_box(
        ax,
        150.5,
        8.0,
        53.0,
        67.0,
        facecolor=COLORS["card_bg"],
        edgecolor=COLORS["border"],
        lw=1.3,
        linestyle="--",
        radius=1.4,
        zorder=1,
    )
    ax.text(
        177.0,
        73.0,
        "3. Conflict Check & Decision Synthesis",
        ha="center",
        va="top",
        fontsize=10.5,
        fontweight="bold",
        color=COLORS["slate"],
        bbox=dict(boxstyle="round,pad=0.25", facecolor=COLORS["card_bg"], edgecolor="none"),
        zorder=6,
    )

    # ConflictEvaluator (Terra-cotta red)
    _draw_box(ax, 153.0, 50.0, 20.0, 17.5, facecolor=COLORS["red"], radius=1.0, zorder=4)
    ax.text(163.0, 62.5, "ConflictEvaluator", ha="center", va="center", fontsize=8.8, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(163.0, 57.5, r"Detect $\mathcal{X}_{\mathrm{conf}}$", ha="center", va="center", fontsize=8.0, color="#FEE2E2", zorder=5)
    ax.text(163.0, 53.0, "(Drift / Variant)", ha="center", va="center", fontsize=7.6, color="#FEE2E2", zorder=5)

    # Zoom lines from ConflictEvaluator up to Zoom Callout Box (behind Stage 3 title pill)
    ax.plot([154.0, 154.0, 151.0], [67.5, 77.5, 81.5], linestyle="--", color=COLORS["muted"], linewidth=1.0, zorder=2)
    ax.plot([172.0, 172.0, 199.0, 199.0], [67.5, 68.7, 68.7, 81.5], linestyle="--", color=COLORS["muted"], linewidth=1.0, zorder=2)

    # DecisionSynthesizer (Navy)
    _draw_box(ax, 153.0, 21.0, 20.0, 21.0, facecolor=COLORS["navy"], radius=1.0, zorder=4)
    ax.text(163.0, 37.5, "DecisionSynthesizer", ha="center", va="center", fontsize=8.4, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(163.0, 32.5, r"Policy $\pi^*(\mathcal{S}_Q, \mathcal{S}_E, \mathcal{X}_{\mathrm{conf}})$", ha="center", va="center", fontsize=7.5, color="#E2E8F0", zorder=5)
    ax.text(163.0, 27.0, "Top-5 Citations +", ha="center", va="center", fontsize=7.4, color="#CBD5E1", zorder=5)
    ax.text(163.0, 23.6, "LLM / Fallback", ha="center", va="center", fontsize=7.4, color="#CBD5E1", zorder=5)

    # Action 4: ABSTAIN_DISCLOSE (Terra-cotta red)
    _draw_box(ax, 176.5, 45.5, 25.0, 22.0, facecolor=COLORS["red"], edgecolor=COLORS["red_dark"], lw=1.1, radius=1.1, zorder=4)
    ax.text(189.0, 63.5, "Action 4:", ha="center", va="center", fontsize=8.5, fontweight="bold", color="#FEE2E2", zorder=5)
    ax.text(189.0, 59.5, "ABSTAIN_DISCLOSE", ha="center", va="center", fontsize=8.8, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(189.0, 54.0, r"$\mathcal{K}=\varnothing \vee \mathcal{X}_{\mathrm{conf}}\neq\varnothing$", ha="center", va="center", fontsize=7.4, color=COLORS["white"], zorder=5)
    ax.text(189.0, 50.0, r"$\vee\;\mathcal{A}_{\mathrm{unres}}\neq\varnothing \vee \mathcal{A}_{\mathrm{miss}}'\neq\varnothing$", ha="center", va="center", fontsize=7.4, color=COLORS["white"], zorder=5)

    # Action 3: RECOMMEND (Teal)
    _draw_box(ax, 176.5, 19.0, 25.0, 22.0, facecolor=COLORS["teal"], edgecolor=COLORS["navy_dark"], lw=1.1, radius=1.1, zorder=4)
    ax.text(189.0, 37.0, "Action 3:", ha="center", va="center", fontsize=8.5, fontweight="bold", color="#CCFBF1", zorder=5)
    ax.text(189.0, 33.0, "RECOMMEND", ha="center", va="center", fontsize=9.2, fontweight="bold", color=COLORS["white"], zorder=5)
    ax.text(189.0, 27.5, r"Supported & $\mathcal{X}_{\mathrm{conf}}=\varnothing$", ha="center", va="center", fontsize=7.6, color=COLORS["white"], zorder=5)
    ax.text(189.0, 23.2, r"Cited Top-5 + Response $\hat{y}$", ha="center", va="center", fontsize=7.5, color="#CCFBF1", zorder=5)

    # Arrows connecting Stage 2 -> Stage 3 -> Actions
    _draw_arrow(ax, [(145.95, 44.5), (149.2, 44.5), (149.2, 58.7), (153.0, 58.7)])
    _draw_arrow(ax, [(163.0, 50.0), (163.0, 42.0)])
    _draw_arrow(ax, [(173.0, 35.5), (174.8, 35.5), (174.8, 56.5), (176.5, 56.5)], color=COLORS["red"])
    _draw_arrow(ax, [(173.0, 30.0), (176.5, 30.0)], color=COLORS["teal"])

    # Bottom caption banner inside figure margin
    ax.text(
        103.0,
        4.3,
        "Dual-Conditioned Adaptive MAS Overview: Joint Query-Catalog Decision Policy, Evidence Escalation, Early-Exit, and Conflict Verification",
        ha="center",
        va="center",
        fontsize=9.5,
        fontstyle="italic",
        color=COLORS["muted"],
    )

    output_dir.mkdir(parents=True, exist_ok=True)
    saved: list[Path] = []
    for ext, dpi in (("png", 400), ("pdf", None), ("svg", None)):
        out_path = output_dir / f"fig0_dual_state_architecture.{ext}"
        save_kwargs = {"bbox_inches": "tight", "pad_inches": 0.18}
        if dpi is not None:
            save_kwargs["dpi"] = dpi
        fig.savefig(out_path, **save_kwargs)
        saved.append(out_path)
    plt.close(fig)
    return saved


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate the Dual-State Adaptive MAS architectural & algorithmic overview diagram."
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path("results/figures"),
    )
    args = parser.parse_args()
    paths = generate_diagram(args.output_dir)
    print(json.dumps({"generated_diagram": [str(p) for p in paths]}, indent=2))


if __name__ == "__main__":
    main()
