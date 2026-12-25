# Adaptive Multi-Agent System Supporting Online Shopping Decision-Making Based on Dual States of User Query and Product Catalog

An offline research prototype of a **Dual-Conditioned Adaptive Multi-Agent System (MAS)** for high-consideration e-commerce decision-making in the **Laptop** domain (Graduation Project, Faculty of Information Technology, Ton Duc Thang University, 2026 — Nguyen Thi Tuyet Nhung, advised by Dr. Le Van Vang). Instead of routing purely on query complexity or executing a fixed sequential pipeline, the system jointly tracks:

1. **Query State (`S_Q`)**: user intent, explicit hard constraints (`C_hard`), target attributes (`A_target`), and per-attribute query ambiguity (`U_Q`).
2. **Catalog & Evidence State (`S_E`)**: candidate metadata completeness (`Comp_meta`), normalized attribute value entropy (`Entropy`), recoverable buyer review evidence, and cross-source conflict signals (`EXPERIENTIAL_DRIFT` and `VARIANT_CONFLICT`).

By conditioning orchestration on both states simultaneously, the system chooses when to **ask a grounded clarification**, **early-exit with a cited recommendation**, **escalate to specialized evidence agents**, or **abstain/disclose evidence limitations**—preventing unanswerable clarification questions (*Probe Waste*) and unsupported product claims.

---

## Table of Contents

- [Overview](#overview)
- [Key Experimental Results](#key-experimental-results)
- [Web Showcase Application](#web-showcase-application)
- [System Architecture](#system-architecture)
  - [Execution Loop & Routing Gates](#execution-loop--routing-gates)
  - [Core Components](#core-components)
- [Repository Structure & Module Directory](#repository-structure--module-directory)
- [Prerequisites & Input Requirements](#prerequisites--input-requirements)
  - [Software Requirements](#software-requirements)
  - [Required Input Datasets & Download Links](#required-input-datasets--download-links)
- [Installation](#installation)
- [Usage by Phase](#usage-by-phase)
  - [Phase 1: Data Preparation & SetFit ABSA Training](#phase-1-data-preparation--setfit-absa-training)
  - [Phase 2: Dual-Conditioned MAS Pipeline & Routing Calibration](#phase-2-dual-conditioned-mas-pipeline--routing-calibration)
  - [Phase 3: Multi-System Benchmark (Llama 3 & GPT-6.2 Sol)](#phase-3-multi-system-benchmark-llama-3--gpt-62-sol)
  - [Phase 4: Response Annotation Workbook & Statistical Analysis Tooling](#phase-4-response-annotation-workbook--statistical-analysis-tooling)
- [Testing](#testing)
- [Data Sources & Citations](#data-sources--citations)
- [License](#license)

---

## Overview

Conventional multi-agent shopping assistants either invoke every specialist agent sequentially (incurring unnecessary latency and token overhead on simple queries) or route solely based on input query text while assuming the product catalog is complete and conflict-free. In real-world e-commerce catalogs, technical specifications are frequently incomplete across product variants (`asin`) or contradicted by buyer experiences in reviews.

This repository implements a 4-phase experimental framework:

- **[Phase 1](#phase-1-data-preparation--setfit-absa-training)** prepares Amazon laptop and VACOS data and trains the SetFit sentiment model.
- **[Phase 2](#phase-2-dual-conditioned-mas-pipeline--routing-calibration)** implements adaptive routing and threshold calibration across four query-catalog strata.
- **[Phase 3](#phase-3-multi-system-benchmark-llama-3--gpt-62-sol)** compares five architectures (`B1`–`B4`, `Ours`) and four matched ablation configurations across two model configurations — local `llama3:latest` (Ollama) and `GPT-6.2 Sol` (OpenAI API) — with review-grounded simulated users.
- **[Phase 4](./scripts/phase4/README.md)** validates the manually annotated response sets (400 records per configuration), computes paired exact McNemar tests with Holm-Bonferroni adjustment, and reproduces all thesis figures.

---

## Key Experimental Results

All results below match the finalized graduation project report and are consolidated into a single unified output under [`results/`](./results/):

- **Unified single-file outputs (Llama 3 + GPT-6.2 Sol):** [`results/combined_results.json`](./results/combined_results.json) (all phases, ablation, cross-model comparison, paired tests, citation audit, and candidate IDs), [`results/combined_summary.csv`](./results/combined_summary.csv) (40 rows: 5 systems × 4 strata × 2 models), and [`results/combined_ablation.csv`](./results/combined_ablation.csv) (8 rows: 4 ablation variants × 2 models). Regenerate with `python -m scripts.phase4.build_combined_results`.

### 1. Phase 1 Component Validation (`results/phase1-summary/`)

- **Catalog & Review Linkage** ([`catalog_coverage.json`](./results/phase1-summary/catalog_coverage.json)): **32,945** unique laptop `parent_asin` listings (filtered from 1,610,012 Amazon Electronics metadata records) linked to **464,185** reviews (from 43,886,944 records), with **0** missing `parent_asin` or variant `asin` keys. Attribute mention coverage across listings: RAM **99.31%** (32,719), Display **98.96%** (32,604), Weight/Portability **94.46%** (31,119), Battery **78.83%** (25,969).
- **VACOS_NLQ v2 Queries**: **1,695** processed laptop queries (**1,426** with vague spans; 23 uncategorized spans retained as `UNKNOWN`).
- **SetFit ABSA** ([`phase1_training_summary.json`](./results/phase1-summary/phase1_training_summary.json)): `paraphrase-mpnet-base-v2` trained on **1,870** pairs and evaluated on **488** held-out SemEval-2014 laptop validation pairs (5-fold `StratifiedGroupKFold` by sentence, seed 42): **78.07% accuracy** (381/488), **0.640 macro-F1** (weighted-F1 **0.782**). Per-class F1: Positive **0.887** (n=199), Negative **0.806** (n=177), Neutral **0.583** (n=103), Conflict **0.286** (n=9).

### 2. Phase 2 Calibration & Routing Validation (`results/phase2-evaluation/`)

Grid calibration over 80 calibration queries selected **`(U_Q >= 0.5, Comp_meta >= 0.5, H_norm >= 0.3)`** maximizing precision-weighted `F0.5` (**0.9009**; precision 0.9756, recall 0.6897, F1 0.8081, calibration Probe Waste 2.44%). On **104** held-out scenario runs (`S1`: 27, `S2`: 25, `S3`: 27, `S4`: 25), the policy achieved **100% / 100% / 100% / 100%** routing compliance with **0.00%** routing Probe Waste, **52/52** planned Spec/Review dispatches, and **1.962 s** mean routing latency (p50 1.744 s, p95 3.613 s; FTS5 index build 33.448 s separate).

### 3. Five-System Benchmark: Llama 3 vs. GPT-6.2 Sol (`results/phase3*`, `results/phase4*`)

Five systems were evaluated on the same **80 frozen scenarios** (`S1`–`S4`, 20 per stratum, 50 distinct query IDs) under two model configurations: **Llama 3** (`llama3:latest` via local Ollama) and **GPT-6.2 Sol** (via OpenAI API), yielding **400 annotated records per configuration**:

| System | Routing Accuracy (L3 / Sol) | Specialist Calls (L3 / Sol) | Mean Tokens/Case (L3 / Sol) | Mean Latency (L3) | Named Laptops (L3 / Sol) | CSR* (L3 / Sol) | UCR (L3 / Sol) | EGP Micro (L3 / Sol) | Formal Probe Waste (L3 / Sol) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **B1 · Single LLM** | N/A | 0 / 0 | 506 / 307 | 9.01 s | 75/80 · 0/80 | 0.0% (0/33) / 0.0% (0/60) | 80/80 · 2/80 | 0.0% (0/1,241) / 0.0% (0/4) | N/A |
| **B2 · ReAct** | 46.25% / 40.00% | 33 / 34 | 2,503 / 785 | 9.79 s | 41/80 · 51/80 | 30.3% (10/33) / 8.3% (5/60) | 51/80 · 3/80 | 85.6% (846/988) / 98.5% (197/200) | N/A |
| **B3 · Fixed MAS** | 30.00% / 30.00% | 160 / 160 | 2,279 / 846 | 6.62 s | 42/80 · 71/80 | 33.3% (11/33) / 8.3% (5/60) | 52/80 · 5/80 | 83.2% (752/904) / 97.7% (253/259) | N/A |
| **B4 · Query Router** | 47.50% / 47.50% | 44 / 44 | 1,776 / 590 | 7.80 s | 43/80 · 26/80 | 18.2% (6/33) / 0.0% (0/60) | 50/80 · 1/80 | 47.9% (402/840) / 99.0% (95/96) | 65.0% (26/40) / 50.0% (20/40) |
| **Proposed (Dual-State)** | **100.00% / 98.75%** | **80 / 82** | **2,000 / 611** | 7.26 s | 41/80 · 36/80 | 18.2% (6/33) / 1.7% (1/60) | 54/80 · 2/80 | **68.4% (644/941) / 98.4% (123/125)** | **25.0% (5/20; 0% S4) / 0.0% (0/20)** |

*\*CSR uses **33** parser-extracted explicit-constraint rows for Llama 3 and **60** direct-read explicit-request rows for GPT-6.2 Sol. Llama 3 tool calls: B1 0, B2 113, B3 320, B4 124, Proposed **80** (−75% vs. B3). Configurations also differed in retrieval, masking, and prompt instructions, so higher EGP on Sol cannot be attributed to the model alone.*

![Response Quality by System (Llama 3 vs. GPT-6.2 Sol)](./results/figures/paired/figure_5_3.png)

![Mean Computational Cost per Scenario (Llama 3 vs. GPT-6.2 Sol)](./results/figures/paired/figure_5_4.png)

![Grounding Precision and Unsupported Claims by Stratum (Llama 3 vs. GPT-6.2 Sol)](./results/figures/paired/figure_5_5.png)

- **Paired Tests (Llama 3, exact McNemar with Holm adjustment across `m = 32` contrasts):** Only `Proposed vs. B1` on `S4` recommendation coverage remained significant after Holm correction (**20.0% vs. 100.0%**, 0 vs. 16 discordant pairs, exact `p = 0.000031`, Holm **`p = 0.000977`**). No adjusted `UCR` contrast reached the 5% level.
- **Paired Cross-Model Coverage** ([`results/combined_results.json`](./results/combined_results.json), [`results/phase4/comparison.csv`](./results/phase4/comparison.csv)): The proposed system named a laptop in both configurations in 22 scenarios, only with Llama 3 in 19, only with Sol in 14, and in neither in 25.

### 4. Matched Ablation Study (80 scenarios, seed 42)

| Configuration | Routing Accuracy (L3 / Sol) | Specialist Calls (L3 / Sol) | LLM Calls | Mean Tokens/Case (L3 / Sol) | Mean Latency (L3) | S4 Asked |
|---|---:|---:|---:|---:|---:|---:|
| **Full policy** | **100.0% (80/80) / 98.75% (79/80)** | **80 / 82** | 91 | 2,008 / 611 | 5.46 s | **0.0%** |
| **No catalog gate** | 75.0% (60/80) / 73.75% (59/80) | 40 / 42 | 105 | 1,770 / 656 | 5.10 s | **100.0% (20/20)** |
| **No early exit** | 75.0% (60/80) / 75.00% (60/80) | 120 / 120 | 91 | 2,005 / 624 | 4.66 s | 0.0% |
| **No review or conflict checks** | 100.0% (80/80) / 98.75% (79/80) | 40 / 41 | 91 | 2,022 / 591 | 4.78 s | 0.0% |

Removing the catalog gate triggered **20/20** unhelpful clarification questions in `S4`. Removing early exit raised specialist calls by **50%** (`80 → 120` on Llama 3, `82 → 120` on Sol) and missed every `S1` route. Removing review analysis and conflict checks preserved routing accuracy but eliminated `S3` disclosures (**4 → 0** on Llama 3; **5 → 0** on Sol).

![Routing by Stratum and Decisions in S4 across Ablations](./results/figures/paired/figure_5_1.png)

![Resource Use Across Ablation Configurations](./results/figures/paired/figure_5_2.png)

### 5. Query-Aware Citation Window & Paired Candidate IDs (`results/citation-study/`, `results/phase4/`)

Prioritizing requested attributes in the citation window ([`audit.json`](./results/citation-study/audit.json)) increased attribute-evidence coverage from **38.7% (`89/230`)** to **81.7% (`188/230`)** in `S1`, and from **3.7% (`5/135`)** to **63.0% (`85/135`)** in `S3`. Among scenarios where both configurations issued a `RECOMMEND` action ([`paired_ids.csv`](./results/phase4/paired_ids.csv)), matched candidate IDs rose from **4/44 → 44/44** (B2), **4/71 → 71/71** (B3), **1/25 → 25/25** (B4), and **0/35 → 35/35** (Dual State).

![Share of paired recommendation actions containing a matching candidate identifier](./results/figures/paired/paired_ids.png)

*The figure uses only scenarios with a recommendation action in both configurations. Coverage in the table above also counts identifiable model names and follow-up answers.*

---

## Web Showcase Application

An interactive full-stack showcase web application (**FastAPI** backend in `backend/` + **Vite/React/TypeScript** frontend in `frontend/` + **Playwright** E2E suite in `e2e/`) connects directly in-process to the Phase 1–3 catalog, SetFit ABSA review agent, `AdaptiveOrchestrator`, `OllamaClient`, and `OpenAICompatibleClient`.

- **Setup, environment variables (`.env.example`), launch commands, and E2E testing**: see **[`docs/WEB_APP_GUIDE.md`](./docs/WEB_APP_GUIDE.md)**.

---

## System Architecture

![Dual-Conditioned Adaptive MAS Architecture](./results/figures/fig0_dual_state_architecture.png)

### Execution Loop & Routing Gates

1. **Query-State Gate (`QueryAnalyzer` + `CatalogProfiler` → `AdaptiveOrchestrator`)**:
   - Evaluates per-attribute ambiguity `U_Q(a)` alongside candidate metadata coverage `Comp_meta(a)` and normalized value entropy `Entropy(a)`.
   - Triggers `ASK_CLARIFICATION` **only** when an attribute is ambiguous (`U_Q >= 0.5`), well-covered in candidate metadata (`Comp_meta >= 0.5`), and sufficiently diverse across candidates (`Entropy >= 0.3`). If catalog data cannot differentiate products on that attribute, clarification is suppressed to prevent *Probe Waste*.
2. **Evidence-State Gate (`AdaptiveOrchestrator`)**:
   - **Early-Exit**: When explicit constraints and target attributes are already satisfied by structured catalog metadata, the orchestrator bypasses review scanning and routes directly to `DecisionSynthesizer`.
   - **Evidence Escalation**: When target specifications are missing in metadata or require experiential verification, the orchestrator dispatches `SpecDescriptionAgent` and `ReviewEvidenceAgent`.
3. **Conflict Feedback & Decision Synthesis (`ConflictEvaluator` → `DecisionSynthesizer`)**:
   - Detects majority negative buyer sentiment contradicting listed specs (`EXPERIENTIAL_DRIFT`) and diverging sentiment across variant ASINs under the same `parent_asin` (`VARIANT_CONFLICT`).
   - Synthesizes one of four terminal actions: `ASK_CLARIFICATION`, `ACTIVATE_EVIDENCE_AGENTS`, `RECOMMEND` (with source-linked citations), or `ABSTAIN_DISCLOSE` (when evidence is missing or irreconcilably conflicted).

### Core Components

| Component | Source File | Responsibility |
|---|---|---|
| **Amazon Data Pipeline** | [`scripts/phase1/prepare_amazon.py`](./scripts/phase1/prepare_amazon.py) | Streams `meta_Electronics.jsonl` and `review_Electronics.jsonl.gz`, filters laptop `parent_asin` records, links variant reviews, and computes keyword coverage. |
| **VACOS Query Pipeline** | [`scripts/phase1/prepare_vacos_queries.py`](./scripts/phase1/prepare_vacos_queries.py) | Extracts laptop natural language queries from `VACOS_NLQ_v2`, preserving key-fact BIO tags and vague-span BIO annotations. |
| **SetFit ABSA Trainer** | [`scripts/phase1/train_setfit_absa.py`](./scripts/phase1/train_setfit_absa.py) | Fine-tunes `paraphrase-mpnet-base-v2` on SemEval-2014 laptop aspect-sentiment pairs using a grouped stratified validation split. |
| **Review ABSA Agent** | [`scripts/phase1/review_absa_agent.py`](./scripts/phase1/review_absa_agent.py) | Combines spaCy sentencizer + `PhraseMatcher` aspect extraction with SetFit inference to produce offset-linked review evidence. |
| **Query Analyzer** | [`scripts/phase2/query_analyzer.py`](./scripts/phase2/query_analyzer.py) | Parses hard numeric constraints (RAM, storage, display size, USD price, battery runtime, weight), target attributes, and uncertainty scores `U_Q`. |
| **Catalog Profiler** | [`scripts/phase2/catalog_profiler.py`](./scripts/phase2/catalog_profiler.py) | Retrieves candidates via SQLite FTS5, filters hard constraints, extracts specs, and computes completeness and normalized Shannon entropy. |
| **Adaptive Orchestrator** | [`scripts/phase2/orchestrator.py`](./scripts/phase2/orchestrator.py) | Implements the dual-conditioned routing gates (`Query-State Gate` and `Evidence-State Gate`) and manages agent dispatch. |
| **Evidence Agents** | [`scripts/phase2/evidence_agents.py`](./scripts/phase2/evidence_agents.py) | `SpecDescriptionAgent` (metadata extraction) and `ReviewEvidenceAgent` (bounded review stream scanning + SetFit ABSA). |
| **Conflict Evaluator** | [`scripts/phase2/conflict_evaluator.py`](./scripts/phase2/conflict_evaluator.py) | Identifies `EXPERIENTIAL_DRIFT` and `VARIANT_CONFLICT` across metadata and variant-level review evidence. |
| **Decision Synthesizer** | [`scripts/phase2/decision_synthesizer.py`](./scripts/phase2/decision_synthesizer.py) | Produces final grounded decisions (`ASK_CLARIFICATION`, `RECOMMEND`, `ABSTAIN_DISCLOSE`) and records audit traces (`RunTrace`). |
| **Phase 2 Evaluator** | [`scripts/phase2/evaluate.py`](./scripts/phase2/evaluate.py) | Calibrates routing thresholds using precision-weighted `F0.5` and evaluates routing behavior across strata `S1`–`S4`. |
| **Phase 3 Benchmark & Sol Study** | [`scripts/phase3/benchmark.py`](./scripts/phase3/benchmark.py), [`sol_study.py`](./scripts/phase3/sol_study.py) | Evaluates 5 systems (`B1`–`B4`, `Ours`) and matched ablations across Ollama ([`ollama_client.py`](./scripts/phase3/ollama_client.py)) and OpenAI API ([`openai_compatible_client.py`](./scripts/phase3/openai_compatible_client.py)) with [`simulated_users.py`](./scripts/phase3/simulated_users.py) and query-aware [`evidence_window.py`](./scripts/phase3/evidence_window.py). |
| **Phase 4 Annotation & Figures** | [`scripts/phase4/prepare_annotation_workbook.py`](./scripts/phase4/prepare_annotation_workbook.py), [`analyze_annotations.py`](./scripts/phase4/analyze_annotations.py) | Exports 400-row Excel annotation workbooks, validates completed labels, runs paired exact McNemar tests, and generates publication charts & architecture diagrams. |

---

## Repository Structure & Module Directory

```text
dual-state-shopping-mas/
├── README.md                                      # Main project documentation & architecture guide
├── requirements.txt                               # Python dependencies for pipeline, training, and tests
├── requirements-windows-cpu.constraints.txt       # Verified Windows x64 CPU dependency constraints
├── .gitignore                                     # Excludes datasets, weights, local outputs, and report work files
├── results/                                       # All finalized experimental results (Llama 3 + GPT-6.2 Sol)
│   ├── combined_results.json                      # Unified single-file summary (Phases 1-4, ablation, cross-model)
│   ├── combined_summary.csv                       # Unified 40-row summary table (5 systems × 4 strata × 2 models)
│   ├── combined_ablation.csv                      # Unified 8-row ablation table (4 variants × 2 models)
│   ├── phase1-summary/                            # Catalog coverage & SetFit ABSA validation summaries (JSON)
│   ├── phase2-evaluation/                         # Calibration grid & 104-run S1-S4 routing evaluation
│   ├── phase3/                                    # 5-system benchmark results (Llama 3 + phase3_sol_results.json)
│   ├── phase3-ablation/                           # Matched ablation results (Llama 3 + phase3_sol_results.json)
│   ├── phase4/                                    # Completed annotations, workbooks, McNemar & Sol claim audit
│   ├── citation-study/                            # Query-aware citation window coverage audit (S1 & S3)
│   └── figures/                                   # Architecture diagram (fig0), Llama-3 charts (fig1-6) & paired/ (5.1-5.6)
├── docs/                                          # Technical documentation & OpenAPI specification
│   ├── openapi.json                               # Synced FastAPI OpenAPI 3.1 schema (10 endpoints)
│   ├── web-app-architecture.html                  # Interactive system & web architecture overview
│   ├── WEB_APP_GUIDE.md                           # Web application setup & runtime guide
│   └── phase1-artifacts.sha256                    # SHA-256 manifest for Phase 1 artifacts & model weights
├── backend/                                       # FastAPI backend API & in-process MAS runtime
│   ├── requirements.txt                           # Backend web runtime dependencies
│   ├── app/                                       # FastAPI app, routers, schemas, services, core wrappers
│   └── tests/                                     # Pytest backend integration & lightweight unit suites
├── frontend/                                      # React 18 + TypeScript + Vite storefront & showcase UI
│   ├── package.json                               # Frontend scripts (dev, build, typecheck, test)
│   └── src/                                       # StorefrontPane, AdvisoryPane, TraceInspector, Modal, i18n
├── e2e/                                           # Playwright end-to-end & DOM/geometry audit suite
│   ├── src/                                       # Fixtures, API client, DOM & button auditors
│   └── tests/                                     # 6 Playwright spec files covering storefront & advisory
├── scripts/
│   ├── phase1/                                    # Phase 1: Offline data preparation & SetFit ABSA
│   │   ├── prepare_amazon.py                      # Amazon Reviews 2023 laptop catalog & review linker
│   │   ├── prepare_vacos_queries.py               # CHIIR '21 VACOS_NLQ v2 query & BIO normalizer
│   │   ├── train_setfit_absa.py                   # SetFit ABSA training & grouped validation
│   │   ├── text_utils.py                          # Shared HTML tag/entity cleaner (clean_html_text)
│   │   └── review_absa_agent.py                   # Aspect span extractor & SetFit inference wrapper
│   ├── phase2/                                    # Phase 2: Dual-Conditioned Adaptive MAS
│   │   ├── __main__.py                            # CLI entrypoint for single-query inference
│   │   ├── types.py                               # Dataclasses for states, evidence, conflicts, and traces
│   │   ├── query_analyzer.py                      # Hard-constraint & query ambiguity analyzer
│   │   ├── catalog_profiler.py                    # FTS5 candidate retrieval, completeness & entropy profiler
│   │   ├── orchestrator.py                        # Dual-gated adaptive orchestrator
│   │   ├── evidence_agents.py                     # SpecDescriptionAgent & ReviewEvidenceAgent
│   │   ├── conflict_evaluator.py                  # Cross-source & cross-variant conflict detector
│   │   ├── decision_synthesizer.py                # Grounded decision synthesis & citation formatter
│   │   └── evaluate.py                            # Threshold calibration & 4-strata routing evaluation
│   ├── phase3/                                    # Phase 3: Multi-system benchmark & user simulation
│   │   ├── ollama_client.py                       # Loopback-only HTTP client for local Ollama LLM
│   │   ├── openai_compatible_client.py            # OpenAI-compatible /chat/completions client (OpenAI/Gemini/Anthropic)
│   │   ├── simulated_users.py                     # Review-grounded synthetic user personas
│   │   ├── evidence_window.py                     # Query-aware citation window selector (38.7% -> 81.7% S1 coverage)
│   │   ├── benchmark.py                           # 5-system comparative benchmark & matched ablation runner
│   │   ├── sol_study.py                           # Guarded GPT-6.2 Sol benchmark & ablation runner with request ledger
│   │   └── sol_ledger.py                          # Deterministic request deduplication & budget protection
│   └── phase4/                                    # Phase 4: Response annotation & statistical analysis tooling
│       ├── README.md                              # Phase 4 detailed guide
│       ├── inputs.sha256                          # SHA-256 manifest for frozen Phase 3/4 evaluation inputs
│       ├── prepare_annotation_workbook.py         # Excel workbook & rubric generator (400 response rows)
│       ├── analyze_annotations.py                 # Annotation QA validator & paired exact McNemar tests
│       ├── generate_charts.py                     # Publication figure generator (PNG/PDF)
│       ├── generate_architecture_diagram.py       # System architecture diagram generator
│       ├── build_combined_results.py              # Builds unified combined_results.json & combined CSVs
│       ├── compare_models.py                      # Cross-model paired score validator & aggregator
│       ├── paired_charts.py                       # Paired Llama 3 vs. GPT-6.2 Sol figure generator (Figures 5.1-5.5)
│       └── sol_plot.py / sol_summary.py           # Sol postprocessing & paired ID chart generator
└── tests/                                         # Phase 1-4 unit test suite (runs offline without external data or LLM)
    ├── test_phase1_data.py
    ├── test_review_absa_agent.py
    ├── test_phase2_system.py
    ├── test_phase2_evaluation.py
    ├── test_phase3.py
    ├── test_evidence_window.py
    ├── test_sol_specs.py
    ├── test_phase4_annotation.py
    └── test_phase4_analysis.py
```

---

## Prerequisites & Input Requirements

### Software Requirements

- **Operating System**: Windows, macOS, or Linux.
- **Python**: The reference environment uses CPython `3.12.12` on Windows x64 with CPU PyTorch. Use a Python build with SQLite FTS5 support.
- **LLM service**: Phase 3 generation supports both local [Ollama](https://ollama.com/) (`llama3:latest`) and OpenAI-compatible API endpoints (`GPT-6.2 Sol` via OpenAI API, configured in `.env`).

### Required Input Datasets & Download Links

Raw datasets (~11.2 GB total), processed catalog/review artifacts (~250 MB), and trained model weights are **not tracked in Git** due to GitHub's 100 MB file limit and upstream redistribution licenses. Download the datasets from their official sources and place them at the paths below:

| Source Dataset | Size | Expected Local Path | Official Download Source |
|---|---:|---|---|
| **Amazon Reviews 2023 (Electronics Metadata)** | ~5.0 GB | `dataset/amazon-review/meta_Electronics.jsonl` | [Amazon Reviews 2023 (Electronics `meta_Electronics.jsonl.gz`)](https://amazon-reviews-2023.github.io/) — unzip to `.jsonl` |
| **Amazon Reviews 2023 (Electronics Reviews)** | ~6.2 GB | `dataset/amazon-review/review_Electronics.jsonl.gz` | [Amazon Reviews 2023 (Electronics `Electronics.jsonl.gz`)](https://amazon-reviews-2023.github.io/) — rename to `review_Electronics.jsonl.gz` |
| **CHIIR '21 VACOS_NLQ v2** | ~6.7 MB | `dataset/chiir21_naturallanguagequeries/VACOS_NLQ_v2/VACOS_NLQ_data.json` | [ACM CHIIR '21 / GESIS VACOS_NLQ](https://doi.org/10.1145/3406522.3446043) (CC BY-NC-SA 3.0) |
| **SemEval-2014 Laptop ABSA** | ~0.4 MB | `dataset/semeval/` | [Hugging Face `tomaarsen/setfit-absa-semeval-laptops`](https://huggingface.co/datasets/tomaarsen/setfit-absa-semeval-laptops) via `load_dataset(...).save_to_disk('dataset/semeval')` |

---

## Installation

From a fresh checkout on Windows PowerShell with [uv](https://docs.astral.sh/uv/) installed, use the tested constraints for the research environment. Phase 4 workbook and figure reproduction can use the smaller standalone environment in the [Phase 4 guide](./scripts/phase4/README.md).

```powershell
uv venv --python 3.12.12 .venv
uv pip install --python .venv/Scripts/python.exe -r requirements.txt -c requirements-windows-cpu.constraints.txt
uv pip check --python .venv/Scripts/python.exe
```

Verify the installation by running the offline unit test suite:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

In the commands below, `python` means the interpreter in `.venv`. Activate it with `.\.venv\Scripts\Activate.ps1` or use its full path explicitly.

---

## Usage by Phase

### Phase 1: Data Preparation & SetFit ABSA Training

1. **Filter Amazon Laptop metadata and link reviews by `parent_asin`**:
   ```powershell
   python -m scripts.phase1.prepare_amazon
   ```
   Outputs are written to `dataset/processed/amazon-laptops/` (`laptops_catalog.jsonl`, `laptop_parent_asins.txt`, `laptops_reviews.jsonl.gz`, and `catalog_coverage.json`).

2. **Normalize VACOS laptop queries and BIO annotations**:
   ```powershell
   python -m scripts.phase1.prepare_vacos_queries
   ```
   Outputs `dataset/processed/vacos_laptops_bio.jsonl` and `dataset/processed/vacos_laptops_bio.summary.json`.

3. **Download SemEval-2014 dataset and train the SetFit ABSA classifier**:
   ```powershell
   python -c "from datasets import load_dataset; ds = load_dataset('tomaarsen/setfit-absa-semeval-laptops'); ds.save_to_disk('dataset/semeval')"
   python -m scripts.phase1.train_setfit_absa
   ```
   Saves the trained SetFit model and validation metrics to `models/setfit-absa-laptops/`.

   > **Compatibility Note (`scikit-learn` version warning)**: The frozen classification head `models/setfit-absa-laptops/model_head.pkl` was serialized with `scikit-learn 1.7.2`, while the current Windows CPU constraint set pins `scikit-learn 1.9.1`. Loading the saved model therefore emits an expected `InconsistentVersionWarning` (`LogisticRegression` 1.7.2 → 1.9.1). The artifact is intentionally kept unmodified to preserve exact SHA-256 reproducibility (`docs/phase1-artifacts.sha256`); retrain or re-export weights only if deploying outside the frozen thesis benchmark.

4. **(Optional) Run standalone Review ABSA extraction over filtered reviews**:
   ```powershell
   python -m scripts.phase1.review_absa_agent
   ```

---

### Phase 2: Dual-Conditioned MAS Pipeline & Routing Calibration

1. **Run single-query inference**:
   ```powershell
   python -m scripts.phase2 "laptop with at least 16 GB RAM under 1000 USD"
   ```
   Prints a JSON `RunTrace` containing parsed constraints, per-attribute uncertainty, catalog completeness and entropy, selected orchestration route, extracted citations/conflicts, and the synthesized decision.

2. **Run threshold calibration and 4-strata (`S1`–`S4`) routing evaluation**:
   ```powershell
   python -m scripts.phase2.evaluate --sample-size 160 --seed 42
   ```
   Sweeps uncertainty, coverage, and entropy thresholds on the calibration split (optimizing precision-weighted `F0.5`) and evaluates routing compliance on held-out queries across:
   - `S1` (Clear Query, Complete Catalog → Early-Exit Recommend)
   - `S2` (Ambiguous Query, Differentiable Catalog → Grounded Clarification)
   - `S3` (Clear Query, Masked/Missing Metadata → Evidence Agent Escalation)
   - `S4` (Ambiguous Query, Masked/Missing Metadata → Zero Probe-Waste & Safe Abstain/Disclose)

---

### Phase 3: Multi-System Benchmark (Llama 3 & GPT-6.2 Sol)

1. **Local Ollama (`llama3:latest`):** Ensure Ollama is running locally and pull the model:

```powershell
ollama pull llama3:latest
python -m scripts.phase3.benchmark --sample-size 160 --cases-per-stratum 20 --seed 42
```

2. **GPT-6.2 Sol.** Run from the repository root after the local benchmark. Keep the original dataset files, review index and trained SetFit model available. Prepare a fresh study directory once. Skip preparation if `outputs/sol-study/local.json` already exists.

```powershell
python -m scripts.phase3.prepare_sol
python -m scripts.phase3.sol_study --check
```

Only a new paid run needs `OPENAI_API_KEY` in the local `.env`. Check current pricing before using `python -m scripts.phase3.sol_study --run`. The ledger estimates costs with fixed rates. Preserve `requests.sqlite` to prevent duplicate requests. Skip this step for an existing `complete.json`.

3. **Offline export.** Install the Phase 4 dependencies and run these commands with the original Phase 3 results and the completed Sol study. Export regenerates the unscored workbook. Keep completed judgments in separate files.

```powershell
python -m scripts.phase3.export_sol
python -m scripts.phase4.sol_summary
python -m scripts.phase4.sol_plot
```

The paired figure is written to `outputs/sol-study/paired_ids.png`. To calculate the aggregate scores from the committed completed CSV exports, run `python -m scripts.phase4.compare_models` (reads `results/phase4/phase4_annotation_completed.csv` and `results/phase4/phase4_sol_scored.csv`). To rebuild the unified single-file outputs (`results/combined_results.json`, `results/combined_summary.csv`, `results/combined_ablation.csv`), run `python -m scripts.phase4.build_combined_results`. To regenerate the five paired thesis figures (Figures 5.1–5.5) offline into `results/figures/paired/`, run `python -m scripts.phase4.paired_charts`.

See the [matched ablation and provider commands](./scripts/phase4/README.md#rerun-model-generation) for the four-system matched ablation run.

---

### Phase 4: Response Annotation Workbook & Statistical Analysis Tooling

With the [Phase 4 inputs and dependencies](scripts/phase4/README.md) installed, run `python -m scripts.phase4.generate_charts --recompute` to verify the CSV and ablation inputs, recompute the paired tests and export six figures in PDF and PNG.

The [Phase 4 reproduction guide](./scripts/phase4/README.md) lists the frozen input files, checksums, pinned dependencies, and commands to regenerate the current statistics and figures.

All finalized Phase 1–4 results for both **Llama 3** and **GPT-6.2 Sol**, the unified summary outputs (`results/combined_results.json`, `results/combined_summary.csv`, `results/combined_ablation.csv`), the citation-window audit, and all paired report figures (Figures 5.1–5.5 and `paired_ids.png`) are consolidated under [`results/`](./results/). Raw datasets and trained model weights remain external.

1. **Generate the Excel annotation workbook from Phase 3 results**:
   ```powershell
   python -m scripts.phase4.prepare_annotation_workbook --output outputs/phase4-reproduced/phase4_annotation_template.xlsx
   ```
   The new template contains 400 system-case rows (80 cases × 5 systems), an **Annotation Rubric** sheet, and automatic summary formulas.

2. **Analyze completed response annotations and run paired statistical tests**:
   ```powershell
   python -m scripts.phase4.analyze_annotations --input results/phase4/phase4_annotation_completed.csv --output-json outputs/phase4-reproduced/phase4_annotation_analysis.json --output-csv outputs/phase4-reproduced/phase4_annotation_summary.csv
   ```
   Performs structural QA validation and computes paired per-stratum exact McNemar tests with Holm-Bonferroni correction.

---

## Testing

The verification suite spans offline research unit tests, FastAPI backend tests, Vitest frontend tests, and Playwright E2E audits:

```powershell
# Tier 1: Offline Phase 1–4 unit tests (no datasets or LLM server required)
python -m unittest discover -s tests -v

# Tier 2: FastAPI backend integration & unit tests
python -m pytest backend/tests -v

# Tier 3: Frontend build & Vitest unit tests
npm --prefix frontend run test
npm --prefix frontend run build
```

---

## Data Sources & Citations

- **Amazon Reviews 2023**: Hou et al., *Bridging Language and Items for Retrieval and Recommendation*, [https://amazon-reviews-2023.github.io/](https://amazon-reviews-2023.github.io/)
- **VACOS_NLQ**: Papenmeier et al., *Dataset of Natural Language Queries for E-Commerce*, CHIIR 2021, [doi:10.1145/3406522.3446043](https://doi.org/10.1145/3406522.3446043) (CC BY-NC-SA 3.0)
- **SemEval-2014 Laptop ABSA**: [`tomaarsen/setfit-absa-semeval-laptops`](https://huggingface.co/datasets/tomaarsen/setfit-absa-semeval-laptops)
- **Base Sentence Transformer**: [`sentence-transformers/paraphrase-mpnet-base-v2`](https://huggingface.co/sentence-transformers/paraphrase-mpnet-base-v2)

---

## License

Please comply with the respective licenses and terms of use of Amazon Reviews 2023, VACOS_NLQ (CC BY-NC-SA 3.0), SemEval-2014, and upstream pretrained models. Third-party datasets and model weights are not bundled or redistributed in this repository.
