"""Render matched report figures offline. No inference or network access."""

import argparse
import csv
import json
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from .compare_models import compare, read_scores

SYSTEMS = [
    "B1_single_llm",
    "B2_single_agent_retrieval",
    "B3_fixed_sequential_mas",
    "B4_query_adaptive_mas",
    "Ours_dual_conditioned_mas",
]
VARIANTS = [
    SYSTEMS[-1],
    "Ours_wo_catalog_gate",
    "Ours_wo_early_exit",
    "Ours_wo_review_conflict",
]
S = ["S1", "S2", "S3", "S4"]


@lru_cache(None)
def font(size, b):
    for face in (
        ("arialbd.ttf", "DejaVuSans-Bold.ttf") if b else ("arial.ttf", "DejaVuSans.ttf")
    ):
        try:
            return ImageFont.truetype(face, size)
        except OSError:
            pass
    raise OSError("Install Arial or DejaVu Sans for plotting")


def ratio(x, y):
    return x / y if y else None


def routing(a):
    return [
        sum(x["expected_behavior_met"] for x in a if x["scenario"] == s) / 20 for s in S
    ] + [
        sum(x["system_action"] == act and x["scenario"] == "S4" for x in a) / 20
        for act in ["ASK_CLARIFICATION", "ABSTAIN_DISCLOSE"]
    ]


def cost(a, ab):
    def total(k):
        return sum(r[k] for r in a)

    return (
        [total("agent_calls"), total("generation_calls")]
        if ab
        else [total("agent_calls") / 80]
    ) + [
        (total("prompt_tokens") + total("output_tokens")) / 80,
        total("latency_seconds") / 80,
    ]


def rate(rows, key):
    values = [int(r[key]) for r in rows if r[key] != ""]
    if not set(values) <= {0, 1}:
        raise ValueError(f"Nonbinary {key}")
    return ratio(sum(values), len(values))


def egp(rows):
    return ratio(
        sum(int(r["Evidence-supported factual claims"]) for r in rows),
        sum(int(r["Factual claims total"]) for r in rows),
    )


def ucr(rows):
    return rate(rows, "UCR: any unsupported claim (0/1)")


def quality(rows):
    questions = [r for r in rows if r["System action"] == "ASK_CLARIFICATION"]
    return [
        egp(rows),
        rate(rows, "Recommendation coverage (0/1)"),
        rate(rows, "CSR (0/1)"),
        ucr(rows),
        rate(questions, "Probe waste (0/1)"),
    ]


def strata(rows):
    return [
        metric([r for r in rows if r["Stratum"] == s])
        for metric in [egp, ucr]
        for s in S
    ]


def group(records, systems, cases):
    grouped = {b: [] for b in systems}
    for row in records:
        grouped[row["baseline"]].append(row)
    for name, rows in grouped.items():
        if (
            len(rows) != 80
            or {(r["scenario"], str(r["query_id"])) for r in rows} != cases
        ):
            raise ValueError(f"Unmatched scenarios for {name}")
    return grouped


def generate(output_dir, sol_dir=None):
    if sol_dir is None:
        sol_csv = Path("reports/phase4/phase4_sol_scored.csv")
        sol_main_json = Path("reports/phase3/phase3_sol_results.json")
        sol_ablation_json = Path("reports/phase3-ablation/phase3_sol_results.json")
    else:
        sol_csv = sol_dir / "review/Annotation_Sol_scored.csv"
        sol_main_json = sol_dir / "main/phase3_baseline_results.json"
        sol_ablation_json = sol_dir / "ablation/phase3_baseline_results.json"
    paths = [
        Path("reports/phase4/phase4_annotation_completed.csv"),
        sol_csv,
    ]
    scores = [read_scores(f) for f in paths]
    compare(*scores)
    cases = {(s, q) for _, s, q in scores[0]}
    labels = []
    for path in paths:
        with path.open(encoding="utf-8-sig", newline="") as source:
            labels.append(list(csv.DictReader(source)))

    def scored(fn):
        return [
            [fn([r for r in a if r["System"] == b]) for a in labels] for b in SYSTEMS
        ]

    def load(json_path, systems):
        records = json.loads(json_path.read_bytes())["results"]
        return group(records, systems, cases)

    main_runs = [
        load(p, SYSTEMS)
        for p in [Path("reports/phase3/phase3_baseline_results.json"), sol_main_json]
    ]
    variants = [
        load(p, VARIANTS)
        for p in [
            Path("reports/phase3-ablation/phase3_baseline_results.json"),
            sol_ablation_json,
        ]
    ]

    def data(ab, fn):
        return [
            [fn(run[b]) for run in (variants if ab else main_runs)]
            for b in (VARIANTS if ab else SYSTEMS)
        ]

    output_dir.mkdir(parents=True, exist_ok=True)
    heights = {"5_1": 714, "5_2": 587, "5_3": 810, "5_4": 623, "5_5": 652}
    im = dr = dy = dx = names = left = None
    navy = "#173755"
    colors = ["#566F91", "#007468"]
    W = 2400

    def txt(x, y, s, size=41, b=False, c=navy, anchor="mm"):
        dr.text((x, y), str(s), font=font(size, b), fill=c, anchor=anchor)

    def box(x, y, w, h, c):
        dr.rectangle((x, y, x + w - 1, y + h - 1), fill=c)

    main = ["B1  Single LLM", "B2  ReAct", "B3  Fixed", "B4  Query only", "Proposed"]
    abl = [
        "Full policy",
        "No catalog gate",
        "No early exit",
        "No review or",
        "conflict checks",
    ]

    def start(i, ab, cols):
        nonlocal im, dr, dy, dx, names, left
        h = heights[i]
        im = Image.new("RGB", (W, h), "white")
        dr = ImageDraw.Draw(im)
        left = 456
        names = abl[:4] if ab else main
        dy = (h - 110) // len(names)
        dx = (W - left) // len(cols)
        for k, (name, col) in enumerate(zip(["Llama 3", "GPT-6.2 Sol"], colors)):
            box(9, 9 + 48 * k, 34, 34, col)
            txt(60, 26 + 48 * k, name, 39, True, col, "lm")
        for j, c in enumerate(cols):
            x = left + (j + 0.5) * dx
            for l, t in enumerate(c.split("|")):
                txt(x, 55 + (l - 0.5) * 45 if "|" in c else 54, t, 39, True)
        for k, n in enumerate(names):
            y = 108 + k * dy
            box(0, y, W, dy - 3, "#F0F5F8" if k % 2 == 0 else "#FAFBFC")
            if ab and k == 3:
                txt(10, y + dy / 2 - 21, n, 39, True, navy, "lm")
                txt(10, y + dy / 2 + 21, abl[-1], 39, True, navy, "lm")
            else:
                txt(10, y + dy / 2, n, 41, True, navy, "lm")

    def finish(i):
        im.save(output_dir / f"figure_{i}.png", dpi=(300, 300))

    def heat(i, ab, cols, values):
        start(i, ab, cols)
        for k, pair in enumerate(values):
            for m, row in enumerate(pair):
                for j, v in enumerate(row):
                    x = left + j * dx + 4
                    y = 108 + k * dy + m * (dy - 4) // 2
                    h = (dy - 4) // 2
                    t = 0 if v is None else v
                    fill = tuple(
                        round(246 + (int(colors[m][a : a + 2], 16) - 246) * t)
                        for a in (1, 3, 5)
                    )
                    box(x, y, dx - 6, h - 2, fill)
                    box(x, y, 10, h - 2, colors[m])
                    txt(
                        x + dx / 2,
                        y + h / 2,
                        "N/A" if v is None else f"{v*100:.1f}%",
                        min(41, h - 5),
                        True,
                        "white" if t >= 0.67 else navy,
                    )
        finish(i)

    def bars(i, ab, cols, values):
        start(i, ab, cols)
        for k, pair in enumerate(values):
            for m, row in enumerate(pair):
                for j, v in enumerate(row):
                    maxv = max(r[j] for a in values for r in a)
                    width = (dx - 151) * v / (maxv or 1)
                    x = left + j * dx + 12
                    y = 108 + k * dy + (m + 0.5) * (dy - 4) / 2
                    if v:
                        box(x, y - 14, width, 28, colors[m])
                    txt(
                        x + width + 12,
                        y,
                        (
                            f"{v:,.0f}"
                            if (ab and j < 3 or not ab and j == 1)
                            else f"{v:.2f}"
                        ),
                        36,
                        True,
                        navy,
                        "lm",
                    )
        finish(i)

    heat(
        "5_1",
        True,
        ["S1|Clear", "S2|Vague", "S3|Masked", "S4|Masked", "S4|Asked", "S4|Abstained"],
        data(True, routing),
    )
    bars(
        "5_2",
        True,
        [
            "Specialist calls|Total",
            "LLM calls|Total",
            "Tokens|Per case",
            "Seconds*|Per case",
        ],
        data(True, lambda a: cost(a, True)),
    )
    bars(
        "5_4",
        False,
        ["Specialist calls", "Input + output tokens", "Seconds*"],
        data(False, lambda a: cost(a, False)),
    )
    heat(
        "5_3",
        False,
        [
            "Supported|claims",
            "Laptop|named",
            "Constraints|met*",
            "Unsupported|answers",
            "Questions|wasted",
        ],
        scored(quality),
    )
    heat("5_5", False, [k + "|" + s for k in ["EGP", "UCR"] for s in S], scored(strata))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sol-dir", type=Path, default=None)
    parser.add_argument(
        "--output-dir", type=Path, default=Path("reports/figures/paired")
    )
    args = parser.parse_args()
    generate(args.output_dir, args.sol_dir)
