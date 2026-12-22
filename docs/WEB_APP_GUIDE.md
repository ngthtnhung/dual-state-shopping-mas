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
  - `OpenAICompatibleClient` with built-in Google Gemini, OpenAI and Anthropic presets and optional custom `OPENAI_COMPAT_PRESETS`
  - Deterministic grounded fallback when an LLM backend is unreachable (`generated_by_llm: false` with `fallback_reason`).
- **Backend (`backend/app/`)**:
  - `GET /api/health` — catalog, review index, SetFit ABSA, and Ollama readiness
  - `GET /api/models` — configured providers and models (never leaks raw secrets)
  - `GET /api/catalog` & `GET /api/catalog/{parent_asin}` — storefront search, filters (`store`, `category`, `min_price`, `max_price`, `include_unpriced`, `min_rating`, `min_ram_gb`, `min_storage_gb`, `min_display_in`), facets, and product detail + ABSA review breakdown
  - `POST /api/sessions`, `GET /api/sessions/{session_id}`, `PATCH /api/sessions/{session_id}/model`, `POST /api/sessions/{session_id}/turns` — multi-turn advisory sessions with live mid-session model switching
  - `DELETE /api/sessions/{session_id}` ends the conversation. Sessions live in one backend process. A restart invalidates saved session IDs.
  - The storefront and showcase share one session per browser tab. When recovery fails temporarily, **Retry** loads the same session. **New chat** clears the local reference. A 404 during a turn preserves the draft for manual resubmission.
  - A session accepts one turn at a time (409 on overlap). Switching models during generation applies to the next turn. At capacity, the service evicts the least recently used idle session. If every session is busy, creation returns 503 with a `Retry-After` header in seconds.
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
- **Cloud providers**: Add the key for the desired provider to the root `.env`, then restart FastAPI and refresh the browser. The selector shows **Key required** when a key is missing. **Ready** means the key is configured. A completed turn marked **LLM Grounded** confirms that live generation succeeded.
- **Frontend**: `VITE_API_PROXY_TARGET=http://127.0.0.1:8000` (used by Vite dev server to proxy `/api/*`), or `VITE_API_BASE_URL` if serving static assets against a separate backend origin (`CORS_ORIGINS`).

| Preset | Built-in model IDs | Key from `.env` |
| --- | --- | --- |
| Google Gemini | `gemini-3.5-flash-lite`, `gemini-3.8-flash`, `gemini-4-hydrogen` | `GEMINI_API_KEY` |
| OpenAI | `gpt-6-luna` | `OPENAI_API_KEY` |
| Anthropic | `claude-sonnet-5-5` | `ANTHROPIC_API_KEY` (workspace-scoped) |

The listed Gemini models have a Free Tier subject to project quota. The Google endpoints for Gemini 2.5 Flash and 2.5 Pro started routing to 3.5 Flash-Lite and 3.8 Flash respectively on December 1, 2026. OpenAI and Anthropic API use requires billing. [Google pricing](https://aistudio.google.com/docs/pricing) · [Google deprecations](https://aistudio.google.com/docs/deprecations) · [OpenAI model](https://developers.openai.com/api/docs/models/gpt-6-luna) · [Claude model](https://platform.claude.com/docs/en/models/sonnet-5-5/overview)

To override a built-in preset, set its ID (`gemini`, `openai` or `anthropic`) in the single-line `OPENAI_COMPAT_PRESETS` JSON. An older custom `gemini` entry in `.env` still takes precedence. Remove it to use the defaults or update its `models` list. `OPENAI_BASE_URL` with `OPENAI_MODEL` or `OPENAI_MODELS` remains available for an explicitly configured endpoint.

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

### Alternate ports when 8000 is occupied

If Uvicorn reports `WinError 10048` on port `8000`, run FastAPI on `8010` and Vite on `5174`. If `curl.exe -fsS http://127.0.0.1:5174/api/health` already returns `"status":"ok"`, open the existing demo at `http://127.0.0.1:5174/`.

Run these commands in two separate **Command Prompt** windows from the repository root.

**Terminal 1 — FastAPI**

```cmd
.venv\Scripts\python.exe -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8010
```

**Terminal 2 — Vite**

```cmd
set "VITE_API_PROXY_TARGET=http://127.0.0.1:8010"
npm.cmd --prefix frontend run dev -- --port 5174 --strictPort
```

Open `http://127.0.0.1:5174/` after the health check succeeds. In PowerShell, set the proxy with `$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:8010'` before running the same `npm.cmd` command.

If the Windows temp drive is low on space, set a temporary directory on the project drive before starting FastAPI. Run these lines in the backend **Command Prompt** before the Uvicorn command:

```cmd
if not exist "D:\ecommerce\outputs\showcase-runtime" mkdir "D:\ecommerce\outputs\showcase-runtime"
set "TEMP=D:\ecommerce\outputs\showcase-runtime"
set "TMP=%TEMP%"
```

To demonstrate both Phase 3 clients with a locally installed model, add a preset like this to the root `.env` and restart FastAPI. Replace `llama3:latest` with an installed text model if needed. The two providers use different API protocols against the same local weights.

```dotenv
OLLAMA_HOST=http://127.0.0.1:11434
OLLAMA_MODEL=llama3:latest
OPENAI_COMPAT_PRESETS=[{"id":"ollama-openai","label":"Ollama OpenAI API","base_url":"http://127.0.0.1:11434/v1","models":["llama3:latest"],"requires_key":false}]
```

Open **AI settings** in the chatbot or on the Showcase page. Select a provider and model, then click **Switch Model** before or during a conversation. Earlier turns retain their provider, model, and preset.

The showcase requests up to 384 output tokens per call for Ollama, OpenAI and Anthropic, and up to 1,024 for Gemini to allow for thinking tokens. The decision trace carries the complete structured recommendations, evidence, and conflict disclosures.

### Navigation and interface language

- **Store** (`/`) opens the catalog by default. Use **Filters** to reveal advanced criteria and **Laptop advice** to open the shopping chatbot in the bottom corner.
- **Showcase** (`/showcase`) displays the full advisory console beside the trace. The **See how the assistant works** link opens this page with the live conversation from the shopping chatbot. The session is shared while navigating within the app.
- Select **Tiếng Việt** or **English** in the top bar. The browser remembers the setting and sends it with each turn. A Vietnamese shopping query also requests a Vietnamese answer from the model and the deterministic fallback. The API adapts common Vietnamese shopping phrases and specifications to the existing laptop analyzer. Catalog titles, evidence identifiers, and original buyer quotes stay in their source language.
- A full shopping request after an answered turn starts another search in the current chat. Clarification answers such as `dưới 5 pound` refine the current search. A sample prompt starts a new search and **Reset Session** clears the conversation. See the enriched query in Showcase to verify which criteria were applied.
- When deploying the frontend build, configure SPA fallback so direct requests to `/showcase` serve `index.html`. Vite dev and preview servers handle this by default.

### Demo journeys

1. Search for `Lenovo`, open **Filters**, set a maximum price of `900`, and use **View Details** to inspect specifications, customer reviews, and aspect sentiment. The dataset is an Amazon Reviews 2023 snapshot and prices are in USD.
2. Start a fresh advisory session with `Tìm giúp tôi một chiếc laptop tốt, nhẹ để đi học`. Reply with `dưới 5 pound` or select a quick reply. Then type `Find me a good lightweight laptop` and verify that the old 5-pound limit does not carry into the new search.
3. Reset the session and ask `Apple MacBook Pro MXK62LL battery experience`. Open **See how the assistant works** to inspect the discrepancy between the catalog battery claim and customer reviews. **Previous Evidence** and **Next Evidence** browse the supporting records in groups of eight.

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

If the Windows temp drive is low on space, use a fresh directory on the workspace drive for both the SQLite catalog index and review fixtures:

```powershell
$testTemp = Join-Path $PWD ('.pytest_cache/showcase-' + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $testTemp | Out-Null
$env:TEMP = $testTemp
$env:TMP = $testTemp
.\.venv\Scripts\python.exe -m pytest -q tests backend/tests --basetemp "$testTemp/fixtures"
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

To verify the bilingual storefront and the shared chat on ports 8010 and 5174, run from the repository root:

```powershell
$env:E2E_API_URL = 'http://127.0.0.1:8010'
$env:E2E_BASE_URL = 'http://127.0.0.1:5174'
npm.cmd --prefix e2e run test:e2e -- storefront_experience
```

Playwright writes the browser report to `e2e/playwright-report/`. The storefront experience tests save desktop and mobile screenshots to `e2e/test-results/`. The full user journeys save screenshots to `e2e/screenshots/`. To rerun the full journeys, run `npm run test:e2e -- tests/tier4_real_world_audits.spec.ts` from `e2e`.
