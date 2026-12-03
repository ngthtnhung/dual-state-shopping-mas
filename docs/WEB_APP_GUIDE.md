# Web Showcase Application Guide

This guide covers the architecture, environment configuration, launch workflow, and verification suites for the **Laptop Storefront & Adaptive Multi-Agent Advisory Showcase** web application (`backend/` + `frontend/` + `e2e/`).

---

## 1. Architecture Overview

The showcase application uses a decoupled **FastAPI (Python)** backend and **Vite + React + TypeScript** frontend, integrating the existing Phase 1–3 research modules directly in-process:

- **Phase 1 Data & ABSA (`scripts/phase1/`)**:
  - `dataset/processed/amazon-laptops/laptops_catalog.jsonl` (32,945 laptop `parent_asin` entries)
  - `dataset/processed/amazon-laptops/laptops_reviews.jsonl.gz` (464,185 linked buyer reviews)
  - `models/setfit-absa-laptops` loaded once via singleton `ReviewABSAAgent`
- **Phase 2 Dual-Conditioned Orchestrator (`scripts/phase2/`)**:
  - Direct in-process calls to `AdaptiveOrchestrator`, `QueryAnalyzer`, `CatalogProfiler` (SQLite FTS5), `SpecDescriptionAgent`, `ReviewEvidenceAgent`, `ConflictEvaluator`, and `DecisionSynthesizer` across all 4 actions: `ASK_CLARIFICATION`, `ACTIVATE_EVIDENCE_AGENTS`, `RECOMMEND`, and `ABSTAIN_DISCLOSE`.
  - `ReviewService` implements the indexed read and shared SetFit cache for `ReviewEvidenceAgent`. Product details and advisory turns reuse the same loaded model.
- **Phase 3 Generation Clients (`scripts/phase3/`)**:
  - `OllamaClient` (discovers local models from `/api/tags`, normalizing `OLLAMA_HOST=0.0.0.0:11434` to `http://localhost:11434`)
  - `OpenAICompatibleClient` (env-driven presets including built-in Gemini OpenAI-compatible preset and custom `OPENAI_COMPAT_PRESETS` without exposing raw API keys)
  - Deterministic grounded fallback when an LLM backend is unreachable (`generated_by_llm: false` with `fallback_reason`).
- **Backend (`backend/app/`)**:
  - `GET /api/health` — catalog, review index, SetFit ABSA, and Ollama readiness
  - `GET /api/models` — configured providers and models (never leaks raw secrets)
  - `GET /api/catalog` & `GET /api/catalog/{parent_asin}` — storefront search, filters (`store`, `category`, `min_price`, `max_price`, `include_unpriced`, `min_rating`, `min_ram_gb`, `min_storage_gb`, `min_display_in`), facets, and product detail + ABSA review breakdown
  - `POST /api/sessions`, `GET /api/sessions/{session_id}`, `PATCH /api/sessions/{session_id}/model`, `POST /api/sessions/{session_id}/turns` — multi-turn advisory sessions with live mid-session model switching
- **Frontend (`frontend/src/`)**:
  - **HeaderModelBar**: Backend health status pill, AI Provider & Model selector, and live Switch Model button
  - **StorefrontPane & ProductDetailModal**: Catalog browser, spec/price filters, pagination, and product details. The modal shows specifications and buyer reviews while SetFit computes their aspect sentiment.
  - **AdvisoryPane**: Interactive multi-turn advisory console, quick showcase prompts, `ASK_CLARIFICATION` interactive quick-reply chips, grounded recommendation cards with Storefront detail cross-links, LLM/fallback status, rationale, and limitations
  - **TraceInspector**: Step-by-step `actions_taken` timeline, agent call & review scan counters, Query State (`S_Q`), Catalog/Evidence State (`S_E`), Conflict Evaluator alerts, and normalized Spec/ABSA Evidence citations

---

## 2. Prerequisites

- **Python**: CPython `3.12.12` on Windows x64 with CPU PyTorch and SQLite FTS5 for the reference environment.
- **Node.js & npm**: Node `22.14.0` and npm `11.6.0` for the reference environment. Both JavaScript projects use committed `package-lock.json` files.
- **Processed Phase 1 Artifacts**:
  - `dataset/processed/amazon-laptops/laptops_catalog.jsonl`
  - `dataset/processed/amazon-laptops/laptops_reviews.jsonl.gz`
  - `models/setfit-absa-laptops/`
- **Optional Local LLM**: [Ollama](https://ollama.com/) running locally (`http://localhost:11434`) with at least one pulled model (e.g. `ollama pull llama3:latest`), or an OpenAI-compatible / Gemini API key configured in `.env`. (When no LLM is reachable, the backend automatically returns deterministic grounded fallback responses.)

Restore the artifacts using the [Phase 1 instructions](../README.md#phase-1-data-preparation--setfit-absa-training) or the original research bundle. The [SHA-256 manifest](./phase1-artifacts.sha256) identifies the exact catalog, reviews and SetFit files used for verification. Use the same weights for the documented conflict and recommendation fixtures.

---

## 3. Environment Setup

### Python Virtual Environment (`.venv`)

From a fresh checkout on Windows PowerShell with `uv` installed:

```powershell
uv venv --python 3.12.12 .venv
uv pip install --python .venv/Scripts/python.exe -r backend/requirements.txt -c requirements-windows-cpu.constraints.txt
uv pip check --python .venv/Scripts/python.exe
```

### Frontend & E2E Dependencies

```powershell
npm --prefix frontend ci
npm --prefix e2e ci
cd e2e
npx playwright install chromium
cd ..
```

### Configuration (`.env`)

Copy `.env.example` to `.env` at the repository root and edit only the values you need:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Key environment variables:
- **Ollama**: `LLM_PROVIDER=ollama`, `OLLAMA_HOST=http://localhost:11434`, `OLLAMA_MODEL=llama3:latest`, `OLLAMA_TIMEOUT_SECONDS=180`, `OLLAMA_BYPASS_PROXY=true`.
- **OpenAI-Compatible / Gemini**: Set `GEMINI_API_KEY` for the built-in Gemini preset, or set `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL` / `OPENAI_MODELS`, or `OPENAI_COMPAT_PRESETS` (JSON list/object).
- **Frontend**: `VITE_API_PROXY_TARGET=http://127.0.0.1:8000` (used by Vite dev server to proxy `/api/*`), or `VITE_API_BASE_URL` if serving static assets against a separate backend origin (`CORS_ORIGINS`).

---

## 4. Launching the Web Application

Open two terminals from `d:\ecommerce`:

### Terminal 1 — FastAPI Backend (`:8000`)

```powershell
.\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
```

> First startup creates the SQLite review index (`REVIEW_INDEX_PATH`, defaulting to `%TEMP%\ecommerce_showcase_cache\reviews_index.sqlite`) and builds the `CatalogProfiler` FTS5 index. Later startups reuse the review index when the source file is unchanged. Set `PRELOAD_ABSA=true` to load SetFit before serving requests.

### Terminal 2 — Vite React Frontend (`:5173`)

```powershell
cd frontend
npm run dev
```

Open `http://127.0.0.1:5173` in a browser. `Invoke-RestMethod http://127.0.0.1:5173/api/health` checks the Vite proxy and API together. Wait for `catalog_ready` and `reviews_ready` to become true before running E2E. `absa_loaded` becomes true after the first review analysis when `PRELOAD_ABSA=false`.

If port `8000` is already occupied, launch `uvicorn` on an alternate port (e.g. `--port 8010`) and start Vite with `$env:VITE_API_PROXY_TARGET = "http://127.0.0.1:8010"`.

To demonstrate both Phase 3 clients with a locally installed model, add a preset like this to the root `.env` and restart FastAPI. Replace `llama3:latest` with an installed text model if needed. The two providers use different API protocols against the same local weights.

```dotenv
OLLAMA_HOST=http://127.0.0.1:11434
OLLAMA_MODEL=llama3:latest
OPENAI_COMPAT_PRESETS=[{"id":"ollama-openai","label":"Ollama OpenAI API","base_url":"http://127.0.0.1:11434/v1","models":["llama3:latest"],"requires_key":false}]
```

Before sending the first query, select a provider and model. During an existing conversation, select the new option and click **Switch Model**. Earlier turns retain their provider, model, and preset. The advisory pane shows whether the answer came from the LLM or the grounded fallback.

The showcase requests up to 384 output tokens per LLM call. The decision trace carries the complete structured recommendations, evidence, and conflict disclosures.

### Demo journeys

1. Search for `Lenovo`, set a maximum price of `900`, and use **View Details** to inspect specifications, customer reviews, and aspect sentiment. The dataset is an Amazon Reviews 2023 snapshot and prices are in USD.
2. Start a fresh advisory session with `good student laptop ram`. Reply with `at least 16 GB RAM and 512 GB SSD under $1000` to inspect how the answer resolves the ambiguity and produces cited recommendations.
3. Reset the session and ask `Apple MacBook Pro MXK62LL battery experience`. Open **Decision trace** to inspect the discrepancy between the catalog battery claim and customer reviews. **Previous Evidence** and **Next Evidence** browse the supporting records in groups of eight.

---

## 5. Verification & Test Commands

Run from `d:\ecommerce`:

### Offline Phase 1–4 Unit Tests (`unittest`)

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

### Backend In-Process Integration & FastAPI Tests (`pytest`)

```powershell
.\.venv\Scripts\python.exe -m pytest backend/tests -v
```

### Frontend Typecheck & Production Build

```powershell
npm --prefix frontend run typecheck
npm --prefix frontend run build
```

### End-to-End Browser & DOM/Geometry Audit (`e2e/`)

Run the suite with both services available. Tests for model switching need two configured selections. The local preset above exercises both provider clients. Set `E2E_API_URL` and `E2E_BASE_URL` when using alternate ports. Playwright can use its installed Chromium or the executable selected by `E2E_CHROMIUM_PATH`.

```powershell
cd e2e
npm run typecheck
npm run self-test
npm run list
npm run test:e2e
```

To run the 14 acceptance checks for the storefront, advisory, providers, and responsive layout on their own:

```powershell
npm run test:e2e -- -g 'Tier 4|T1-F3-04|T1-F4-0[35]|T1-F8|T2-F8-05' --timeout=120000
```

Playwright writes the browser report to `e2e/playwright-report/`. The full user journeys save screenshots to `e2e/screenshots/`. To rerun these journeys on their own, run `npm run test:e2e -- tests/tier4_real_world_audits.spec.ts` from `e2e`.
