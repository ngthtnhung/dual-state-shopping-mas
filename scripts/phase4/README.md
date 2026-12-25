# Phase 4 annotation and matched ablation

Run these commands from the repository root. Use CPython 3.12.12 on Windows x64 to reproduce the verified environment.

## Generate the figures from the completed annotations

With the dependencies and input files below in place, run `python -m scripts.phase4.generate_charts --recompute` from the repository root. This verifies the label CSV and ablation JSON against the manifest, rebuilds the analysis JSON and summary CSV, and writes the following figures to `results/figures/`. No language model calls are needed.

The unified cross-model summary (`Llama 3` + `GPT-6.2 Sol`) and all finalized artifacts are consolidated under [`results/`](../../results/) — see [`results/combined_results.json`](../../results/combined_results.json), [`results/combined_summary.csv`](../../results/combined_summary.csv), and [`results/combined_ablation.csv`](../../results/combined_ablation.csv).

| Figure | Filename prefix | Question |
|---|---|---|
| 5.1 | fig4 | Which route changes when a component is removed? |
| 5.2 | fig5 | How do calls, tokens and elapsed time change? |
| 5.3 | fig1 | How many responses or claims meet each criterion? |
| 5.4 | fig2 | What does each system cost per scenario? |
| 5.5 | fig3 | Which strata have unsupported claims? |
| Supplement | fig6 | Which paired differences survive Holm adjustment? |

## Reproduce the saved evaluation

The following frozen files from the original run are committed at their repository-relative paths. The checksums identify the exact snapshots used for reproduction. Raw source datasets and trained model weights remain external.

| Artifact | Path | Use |
|---|---|---|
| Frozen baseline output | `results/phase3/phase3_baseline_results.json` | Rebuild the workbook template and recover complete evidence |
| Matched ablation output | `results/phase3-ablation/phase3_baseline_results.json` | Reproduce routing and cost figures |
| Completed labels | `results/phase4/phase4_annotation_completed.csv` | Recompute Phase 4 statistics |
| Completed workbook | `results/phase4/phase4_annotation_completed.xlsx` | Read the rubric, formulas, and annotation notes |

```powershell
Get-Content scripts/phase4/inputs.sha256 | ForEach-Object {
    $expected, $path = $_ -split '  ', 2
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256 -ErrorAction Stop).Hash -ne $expected) {
        throw "Artifact checksum mismatch: $path"
    }
}
```

Install the pinned workbook and plotting environment with `uv`.

```powershell
uv venv --python 3.12.12 outputs/phase4-venv
$phase4Python = '.\outputs\phase4-venv\Scripts\python.exe'
uv pip install --python $phase4Python -r scripts/phase4/requirements.txt
uv pip check --python $phase4Python
```

Run analysis and plotting against the saved inputs. The commands write to `outputs/phase4-reproduced/` so the original snapshots remain available for comparison.

```powershell
$out = 'outputs/phase4-reproduced'
& $phase4Python -m scripts.phase4.analyze_annotations --input results/phase4/phase4_annotation_completed.csv --output-json "$out/phase4_annotation_analysis.json" --output-csv "$out/phase4_annotation_summary.csv"
& $phase4Python -m scripts.phase4.generate_charts --phase4-analysis "$out/phase4_annotation_analysis.json" --ablation-results results/phase3-ablation/phase3_baseline_results.json --output-dir "$out/figures"
```

Expect 400 labels, 80 rows per system, 100 rows per stratum, and six figures in PNG and PDF. Use the new analysis JSON and summary CSV when citing this label snapshot. The default analysis checks the input digest against `inputs.sha256` and requires a label for each response. When supplying a separate export for exploration, use a different input and output path. The analysis distinguishes structural violations from review flags that require human interpretation.

To rebuild a blank workbook with the rubric, use a separate output path. For independent labeling, export only the **Annotation** sheet as UTF-8 CSV, with the cached EGP values and all headers. Keep the original workbook to retain formulas and notes. Inspect the Phase 3 JSON when Excel truncates evidence in column R.

```powershell
& $phase4Python -m scripts.phase4.prepare_annotation_workbook --input results/phase3/phase3_baseline_results.json --output "$out/phase4_annotation_template.xlsx"
```

## Rerun model generation

Install the [research environment](../../README.md#installation) and restore the [processed inputs and SetFit weights](../../docs/phase1-artifacts.sha256). Note that loading the frozen SetFit classification head (`models/setfit-absa-laptops/model_head.pkl`, serialized with `scikit-learn 1.7.2`) under the pinned `scikit-learn 1.9.1` environment emits an expected `InconsistentVersionWarning`; do not overwrite `model_head.pkl` if you need to preserve the verified `docs/phase1-artifacts.sha256` checksums. For the original model family, start Ollama and use `llama3:latest`. Keep the same saved model and inputs for comparable inference. Record the model tag and digest, provider, seed, sampling arguments, and case-manifest hash with each new run. A model tag can resolve to different weights over time, and latency depends on hardware and runtime.

```powershell
$researchPython = '.\.venv\Scripts\python.exe'
& $researchPython -m scripts.phase3.benchmark --provider ollama --model llama3:latest --sample-size 160 --cases-per-stratum 20 --seed 42 --output-dir outputs/phase3-rerun
$ablations = 'Ours_dual_conditioned_mas,Ours_wo_catalog_gate,Ours_wo_early_exit,Ours_wo_review_conflict'
& $researchPython -m scripts.phase3.benchmark --provider ollama --model llama3:latest --sample-size 160 --cases-per-stratum 20 --seed 42 --systems $ablations --output-dir outputs/phase3-ablation-rerun
```

Each full run uses 80 scenarios across S1–S4. The matched ablation contains 320 system-case results. Compare `frozen_data.case_manifest_sha256` between the runs before comparing their metrics. The saved reports share `d783f152c3e6b31c37c165c8ecdf51fd1f3952e8b3990c7597014fb793a69258`. S3 and S4 use controlled metadata masking. The ablation figures report automatic routing and cost metrics. The response labels and paired tests describe the five baseline systems.

For an OpenAI-compatible run, set `OPENAI_API_KEY` in the environment when your provider requires it. Pass the endpoint and a model served there. This example uses Ollama's local `/v1` endpoint and writes to a separate directory. The benchmark profiles the full 160-query sample before limiting generation to one case per stratum, so catalog profiling can take several minutes even for this smoke test.

```powershell
& $researchPython -m scripts.phase3.benchmark --provider openai_compatible --api-base-url http://127.0.0.1:11434/v1 --model llama3:latest --sample-size 160 --cases-per-stratum 1 --review-scan-limit 500 --timeout 60 --systems Ours_dual_conditioned_mas --output-dir outputs/phase3-openai-smoke
```

Use the saved baseline JSON and its matching completed CSV to reproduce the annotation results. Fresh benchmark responses require their own labels.

## Results from the saved inputs

The labels were prepared with AI assistance. The current CSV passed the structural audit on all 400 rows. The audit flagged 27 rows with probe labels outside the formal clarification action and 111 rows with conflict labels but no structured conflict. Treat these as review flags when interpreting the corresponding metrics.

| System | Constraint satisfaction | Recommendation coverage | Responses with unsupported claims | Evidence grounding precision, micro |
|---|---:|---:|---:|---:|
| B1 | 0.00% | 93.75% | 100.00% | 0.00% |
| B2 | 30.30% | 51.25% | 63.75% | 85.63% |
| B3 | 33.33% | 52.50% | 65.00% | 83.19% |
| B4 | 18.18% | 53.75% | 62.50% | 47.86% |
| Ours | 18.18% | 51.25% | 67.50% | 68.44% |

Constraint satisfaction uses 33 applicable rows per system. Recommendation coverage and unsupported-claim rate use 80 rows per system. Micro EGP divides supported claims by all factual claims within each system.

| Matched configuration | Expected-route rate | Agent calls | LLM tokens per case | Mean latency |
|---|---:|---:|---:|---:|
| Ours | 100% | 80 | 2,008.36 | 5.46 s |
| Without catalog gate | 75% | 40 | 1,769.60 | 5.10 s |
| Without early exit | 75% | 120 | 2,004.69 | 4.66 s |
| Without review and conflict evaluation | 100% | 40 | 2,021.79 | 4.78 s |

Each ablation row uses the same 80 scenarios. Removing either gate lowered the expected-route rate by 25 percentage points. The full system and the variant without review and conflict evaluation tied on this routing metric. Use the response audit separately when discussing answer quality.

## Interpreting the paired tests

The proposed policy wasted 5 of 20 formal questions. B4 wasted 26 of 40. The corresponding rates across all annotated questions are 6/22 and 26/41. Figure 1 uses formal questions. Systems without a formal question have no rate.

Of 32 paired tests, only S4 recommendation coverage differed at the 5% level after Holm adjustment (4/20 for the proposed policy and 20/20 for B1, adjusted p = 0.000977). Coverage measures whether an answer identifies a laptop. It does not establish that the evidence supports the answer.
