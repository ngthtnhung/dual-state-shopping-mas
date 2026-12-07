from __future__ import annotations

import concurrent.futures
import contextlib
import json
import sqlite3
from pathlib import Path

import pytest

from backend.app.config import (
    load_settings,
    normalize_ollama_host,
    parse_openai_compat_presets,
)
from backend.app.core.catalog_service import CatalogService, sanitize_details, sanitize_text
from backend.app.core.mas_engine import MasEngine, build_enriched_query
from backend.app.core.review_service import ReviewService
from scripts.phase2.catalog_profiler import _extract_specs
from scripts.phase2.conflict_evaluator import ConflictEvaluator
from scripts.phase2.evidence_agents import ReviewEvidenceAgent
from scripts.phase2.orchestrator import AdaptiveOrchestrator
from scripts.phase2.query_analyzer import QueryAnalyzer
from scripts.phase2.types import CandidateProfile, CatalogState
from scripts.phase3.ollama_client import OllamaClient

PROJECT_ROOT = Path(__file__).resolve().parents[2]
CATALOG_PATH = PROJECT_ROOT / "dataset" / "processed" / "amazon-laptops" / "laptops_catalog.jsonl"
REVIEWS_PATH = PROJECT_ROOT / "dataset" / "processed" / "amazon-laptops" / "laptops_reviews.jsonl.gz"
ABSA_MODEL_DIR = PROJECT_ROOT / "models" / "setfit-absa-laptops"


@pytest.fixture(scope="session")
def catalog_service() -> CatalogService:
    service = CatalogService(CATALOG_PATH, max_candidates=40)
    service.startup()
    yield service
    service.shutdown()


@pytest.fixture(scope="session")
def review_service(tmp_path_factory: pytest.TempPathFactory) -> ReviewService:
    index_dir = tmp_path_factory.mktemp("review_index")
    service = ReviewService(
        REVIEWS_PATH,
        model_dir=ABSA_MODEL_DIR,
        index_path=index_dir / "reviews_index.sqlite",
        max_reviews_per_product=8,
        max_candidates_for_reviews=10,
    )
    service.startup(preload_absa=True)
    yield service
    service.shutdown()


@pytest.fixture(scope="session")
def mas_engine(catalog_service: CatalogService, review_service: ReviewService) -> MasEngine:
    return MasEngine(catalog_service, review_service)


def test_config_normalization_and_presets(tmp_path: Path) -> None:
    assert normalize_ollama_host("0.0.0.0:11434") == "http://localhost:11434"
    assert normalize_ollama_host(None) == "http://localhost:11434"
    assert normalize_ollama_host("http://127.0.0.1:11434/") == "http://127.0.0.1:11434"

    client = OllamaClient(host=normalize_ollama_host("0.0.0.0:11434"))
    assert client.endpoint == "http://localhost:11434/api/generate"

    secret_val = "sk-super-secret-do-not-leak-98765"
    env = {
        "OPENAI_COMPAT_PRESETS": json.dumps(
            [
                {
                    "id": "custom-gw",
                    "label": "Custom Gateway",
                    "base_url": "https://example.invalid/v1",
                    "models": ["model-a", "model-b"],
                    "api_key_env": "CUSTOM_GW_KEY",
                }
            ]
        ),
        "CUSTOM_GW_KEY": secret_val,
        "OPENAI_BASE_URL": "https://api.openai.com/v1",
        "OPENAI_MODEL": "gpt-4o-mini",
        "OPENAI_API_KEY": secret_val,
        "GEMINI_API_KEY": secret_val,
        "ANTHROPIC_API_KEY": secret_val,
    }
    presets = parse_openai_compat_presets(env)
    ids = [p.id for p in presets]
    assert "custom-gw" in ids
    assert "openai-env" in ids
    assert "gemini" in ids
    assert "openai" in ids
    assert "anthropic" in ids

    for preset in presets:
        assert preset.is_configured(env=env) is True
        public_json = json.dumps(preset.to_public_dict(env=env))
        assert secret_val not in public_json
        assert secret_val not in repr(preset)

    settings = load_settings(PROJECT_ROOT, env={**env, "OLLAMA_HOST": "0.0.0.0:11434"})
    assert settings.ollama_host == "http://localhost:11434"
    assert settings.catalog_path == CATALOG_PATH
    assert settings.reviews_path == REVIEWS_PATH

    bool_env = {
        "OPENAI_COMPAT_PRESETS": json.dumps(
            [
                {
                    "id": "p-false-str",
                    "base_url": "https://example.invalid/v1",
                    "model": "m1",
                    "requires_key": "false",
                },
                {
                    "id": "p-zero-str",
                    "base_url": "https://example.invalid/v2",
                    "model": "m1",
                    "requires_key": "0",
                },
                {
                    "id": "p-no-str",
                    "base_url": "https://example.invalid/v3",
                    "model": "m1",
                    "requires_key": "no",
                },
                {
                    "id": "p-off-str",
                    "base_url": "https://example.invalid/v4",
                    "model": "m1",
                    "requires_key": "off",
                },
                {
                    "id": "p-true-str",
                    "base_url": "http://localhost:1234/v1",
                    "model": "m1",
                    "requires_key": "true",
                },
                {
                    "id": "p-one-str",
                    "base_url": "http://localhost:1235/v1",
                    "model": "m1",
                    "requires_key": "1",
                },
                {
                    "id": "p-null-remote",
                    "base_url": "https://example.invalid/v5",
                    "model": "m1",
                    "requires_key": None,
                },
                {
                    "id": "p-null-local",
                    "base_url": "http://localhost:1236/v1",
                    "model": "m1",
                    "requires_key": None,
                },
            ]
        )
    }
    by_id = {p.id: p for p in parse_openai_compat_presets(bool_env)}
    assert by_id["p-false-str"].requires_key is False
    assert by_id["p-false-str"].is_configured(env=bool_env) is True
    assert by_id["p-zero-str"].requires_key is False
    assert by_id["p-no-str"].requires_key is False
    assert by_id["p-off-str"].requires_key is False
    assert by_id["p-true-str"].requires_key is True
    assert by_id["p-true-str"].is_configured(env=bool_env) is False
    assert by_id["p-one-str"].requires_key is True
    assert by_id["p-null-remote"].requires_key is True
    assert by_id["p-null-local"].requires_key is False


def test_catalog_service_browse_filters_detail_and_thread_safety(
    catalog_service: CatalogService,
) -> None:
    all_page = catalog_service.list_products(include_unpriced=True, page=1, page_size=12)
    assert all_page.total == 32945
    assert len(all_page.items) == 12

    priced_page = catalog_service.list_products(include_unpriced=False, page=1, page_size=12)
    assert priced_page.total == 10308

    filtered = catalog_service.list_products(
        min_ram_gb=16,
        max_price=1200.0,
        include_unpriced=False,
        sort_by="price_asc",
        page=1,
        page_size=20,
    )
    assert filtered.total > 0
    for item in filtered.items:
        assert item.price is not None and item.price <= 1200.0
        assert item.ram_gb is not None and item.ram_gb >= 16

    facets = catalog_service.get_facets()
    assert facets.total_products == 32945
    assert facets.priced_count == 10308
    assert facets.unpriced_count == 22637
    assert len(facets.stores) > 0
    assert len(facets.categories) > 0

    detail = catalog_service.get_product("B096G9XV75")
    assert detail is not None
    assert detail.parent_asin == "B096G9XV75"
    assert isinstance(detail.details, dict)
    assert len(detail.specs) > 0

    # Regression checks on real dirty catalog records
    usb_detail = catalog_service.get_product("B015XEXP2C")
    assert usb_detail is not None
    folded_keys = [k.casefold() for k in usb_detail.details.keys()]
    assert len(folded_keys) == len(set(folded_keys))

    rank_detail = catalog_service.get_product("B0BYBG1PPD")
    assert rank_detail is not None
    for val in rank_detail.details.values():
        assert isinstance(val, str)

    for mojibake_asin in ("B07P1BXH9V", "B07QR2XN4D"):
        m_detail = catalog_service.get_product(mojibake_asin)
        assert m_detail is not None
        assert "â€" not in m_detail.title
        assert "Â" not in m_detail.title

    # Helper sanity check
    assert sanitize_text('15.6â€  Full HD â€” Ready') == '15.6" Full HD — Ready'
    assert sanitize_details({"Total Usb Ports": "2", "Total USB Ports": "2"}) == {
        "Total USB Ports": "2"
    }

    # Concurrent SQLite access across threads must never raise sqlite3.ProgrammingError
    analyzer = QueryAnalyzer()
    q_state = analyzer.analyze("Asus laptop 16 GB RAM")
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futs = [
            pool.submit(catalog_service.retrieve_for_query, q_state)
            if i % 2 == 0
            else pool.submit(catalog_service.get_product, "B096G9XV75")
            for i in range(16)
        ]
        results = [f.result() for f in futs]
    assert len(results) == 16


def test_review_service_indexed_lookup_absa_and_cache(
    review_service: ReviewService,
) -> None:
    page1 = review_service.get_product_reviews(
        "B08CSHM6K1", page=1, page_size=5, analyze_absa=True
    )
    assert page1.total == 351
    assert len(page1.items) == 5
    assert page1.absa_analyzed is True
    assert any(item.absa_tags for item in page1.items)
    for item in page1.items:
        for tag in item.absa_tags:
            assert tag["sentiment"] in {"positive", "negative", "neutral", "conflict"}
            assert tag["kind"] == "review_sentiment"
            assert tag["source"] == "amazon_reviews_2023"

    hits_before = review_service.absa_cache_hits
    tokens_before = review_service.model_input_tokens
    page1_cached = review_service.get_product_reviews(
        "B08CSHM6K1", page=1, page_size=5, analyze_absa=True
    )
    assert len(page1_cached.items) == 5
    assert review_service.absa_cache_hits >= hits_before + 5
    assert review_service.model_input_tokens == tokens_before

    # Direct collect() contract test
    detail = review_service.get_product_reviews("B01F57BT48", page=1, page_size=1, analyze_absa=False)
    assert detail.total > 0
    candidate = CandidateProfile(
        product={"parent_asin": "B08CSHM6K1"},
        specs={"battery": "6.0 Hours"},
        spec_evidence=[],
        retrieval_score=1.0,
    )
    evidence, scanned = review_service.collect([candidate], {"battery", "display"})
    assert scanned > 0
    assert len(evidence) > 0
    required_keys = {
        "asin",
        "parent_asin",
        "aspect_category",
        "sentiment",
        "sentence_text",
        "rating",
        "review_title",
        "timestamp",
        "kind",
        "source",
    }
    assert required_keys.issubset(evidence[0].keys())


def test_review_service_thread_safety(review_service: ReviewService) -> None:
    asins = ["B08CSHM6K1", "B01F57BT48", "B096G9XV75", "B015XEXP2C"]

    def _worker(idx: int) -> int:
        asin = asins[idx % len(asins)]
        if idx % 2 == 0:
            page = review_service.get_product_reviews(asin, page=1, page_size=4, analyze_absa=True)
            return len(page.items)
        cand = CandidateProfile(
            product={"parent_asin": asin},
            specs={},
            spec_evidence=[],
            retrieval_score=1.0,
        )
        rows, scanned = review_service.collect([cand], {"battery", "display"})
        return scanned + len(rows)

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(_worker, range(12)))
    assert len(results) == 12


def test_mas_action_ask_clarification(mas_engine: MasEngine) -> None:
    trace = mas_engine.run_turn("good gaming laptop screen")
    assert trace.decision.action == "ASK_CLARIFICATION"
    assert "ASK_CLARIFICATION" in trace.actions_taken
    assert trace.decision.clarification is not None
    assert "display" in trace.decision.clarification["attributes"]
    assert trace.spec_agent_calls == 0
    assert trace.review_agent_calls == 0

    serialized = mas_engine.serialize_trace(trace)
    options = serialized["decision"]["clarification"]["options"]
    assert len(options) > 0
    json.dumps(serialized)


def test_mas_action_recommend_early_exit_and_evidence_enriched(
    mas_engine: MasEngine,
) -> None:
    early_trace = mas_engine.run_turn("Apple MacBook 16 GB RAM 512 GB SSD")
    assert early_trace.decision.action == "RECOMMEND"
    assert early_trace.spec_agent_calls == 0
    assert early_trace.review_agent_calls == 0
    assert len(early_trace.decision.recommendations) > 0
    assert all(rec["citations"] for rec in early_trace.decision.recommendations)

    ev_trace = mas_engine.run_turn(
        "gaming laptop battery experience", enable_review_agent=True
    )
    assert "ACTIVATE_EVIDENCE_AGENTS" in ev_trace.actions_taken
    assert "ACTIVATE_REVIEW_ABSA_AGENT" in ev_trace.actions_taken
    assert ev_trace.spec_agent_calls == 1
    assert ev_trace.review_agent_calls == 1
    assert ev_trace.review_source_records_scanned > 0
    assert ev_trace.decision.action in {"RECOMMEND", "ABSTAIN_DISCLOSE"}


def test_mas_action_activate_evidence_agents_decision(mas_engine: MasEngine) -> None:
    trace = mas_engine.run_turn(
        "18.4 inch 32 GB RAM 1 TB SSD battery life",
        enable_review_agent=False,
    )
    assert trace.decision.action == "ACTIVATE_EVIDENCE_AGENTS"
    assert "ACTIVATE_EVIDENCE_AGENTS" in trace.actions_taken
    assert "Evidence is missing for: battery." in trace.decision.limitations


def test_mas_uses_phase2_review_evidence_agent(mas_engine: MasEngine, monkeypatch) -> None:
    calls = []
    collect = ReviewEvidenceAgent.collect

    def observe(agent, candidates, attributes):
        calls.append(attributes)
        return collect(agent, candidates, attributes)

    monkeypatch.setattr(ReviewEvidenceAgent, "collect", observe)
    trace = mas_engine.run_turn("gaming laptop battery experience")

    assert len(calls) == 1
    assert "battery" in calls[0]
    assert trace.review_source_records_scanned > 0


def test_mas_action_abstain_disclose_paths(mas_engine: MasEngine) -> None:
    zero_cand = mas_engine.run_turn(
        "laptop with 64 GB RAM and 100 hours of battery life under $200"
    )
    assert zero_cand.decision.action == "ABSTAIN_DISCLOSE"
    assert zero_cand.catalog_state.preliminary_candidate_count == 0

    unresolved = mas_engine.run_turn(
        "laptop with good battery life and 256 GB RAM",
        enable_review_agent=False,
    )
    assert unresolved.decision.action == "ABSTAIN_DISCLOSE"
    assert "Unresolved ambiguous attributes: battery." in unresolved.decision.limitations

    conflict_abstain = mas_engine.run_turn(
        "laptop with good battery life and 256 GB RAM",
        enable_review_agent=True,
    )
    assert conflict_abstain.decision.action == "ABSTAIN_DISCLOSE"
    assert "DISCLOSE_CONFLICT" in conflict_abstain.actions_taken
    assert len(conflict_abstain.conflicts) >= 1

    missing_unrecoverable = mas_engine.run_turn(
        "18.4 inch 16 GB RAM 1 TB SSD price",
        enable_review_agent=True,
    )
    assert missing_unrecoverable.decision.action == "ABSTAIN_DISCLOSE"
    assert "Evidence is missing for: price." in missing_unrecoverable.decision.limitations


def test_mas_empty_search_terms_graceful(mas_engine: MasEngine) -> None:
    for query in ("good laptop", "laptop"):
        trace = mas_engine.run_turn(query)
        assert trace.decision.action == "ABSTAIN_DISCLOSE"
        assert trace.catalog_state.preliminary_candidate_count == 0
        assert any("recognizable" in lim.casefold() for lim in trace.decision.limitations)


def test_mas_multiturn_clarification_to_recommendation(mas_engine: MasEngine) -> None:
    turn1 = mas_engine.run_turn("good gaming laptop screen")
    assert turn1.decision.action == "ASK_CLARIFICATION"
    clarif_attrs = turn1.decision.clarification["attributes"]
    assert "display" in clarif_attrs

    enriched = build_enriched_query(
        [
            {"user_message": "good gaming laptop screen", "clarification_attributes": clarif_attrs},
            {"user_message": "15.6 inch", "clarification_attribute": "display"},
        ]
    )
    turn2 = mas_engine.run_turn(enriched)
    assert turn2.decision.action == "RECOMMEND"
    assert len(turn2.decision.recommendations) > 0
    assert any(
        c.attribute == "display" and c.value == 15.6 and c.unit == "IN"
        for c in turn2.query_state.hard_constraints
    )

    refined = build_enriched_query(
        [
            {"user_message": "Asus laptop with 16 GB RAM"},
            {"user_message": "32 GB RAM", "clarification_attribute": "ram"},
        ]
    )
    refined_state = QueryAnalyzer().analyze(refined)
    ram_constraints = [c for c in refined_state.hard_constraints if c.attribute == "ram"]
    assert len(ram_constraints) == 1
    assert ram_constraints[0].value == 32.0
    assert ram_constraints[0].unit == "GB"


def test_mas_real_review_conflict_evaluation(
    catalog_service: CatalogService,
    review_service: ReviewService,
) -> None:
    # Build real CandidateProfiles from laptops_catalog.jsonl for B08H7Z96MJ and B08CSHM6K1
    # (real catalog products with experiential drift in laptops_reviews.jsonl.gz)
    candidates: list[CandidateProfile] = []
    for asin in ("B08H7Z96MJ", "B08CSHM6K1"):
        detail = catalog_service.get_product(asin)
        assert detail is not None
        raw_product = {
            "parent_asin": detail.parent_asin,
            "title": detail.title,
            "price": detail.price,
            "average_rating": detail.average_rating,
            "details": detail.details,
            "features": detail.features,
            "description": detail.description,
        }
        specs, spec_evidence = _extract_specs(raw_product)
        for attr in ("battery", "ram"):
            if attr not in specs and detail.specs.get(attr):
                specs[attr] = detail.specs[attr]
        candidates.append(CandidateProfile(raw_product, specs, spec_evidence, 1.0))

    evidence, scanned = review_service.collect(candidates, {"battery", "ram"})
    assert scanned > 0
    assert len(evidence) > 0

    conflict_eval = ConflictEvaluator(min_reviews=3, negative_ratio_threshold=0.67)
    conflicts = conflict_eval.evaluate(candidates, evidence)
    assert len(conflicts) >= 1
    kinds = {c.kind for c in conflicts}
    assert kinds & {"EXPERIENTIAL_DRIFT", "VARIANT_CONFLICT"}
    for conflict in conflicts:
        assert conflict.parent_asin in {"B08H7Z96MJ", "B08CSHM6K1"}
        assert conflict.attribute in {"battery", "ram"}
        assert conflict.confidence > 0
        assert len(conflict.evidence) >= 3

    orchestrator = AdaptiveOrchestrator(
        catalog_service.profiler,
        review_agent=review_service,
        conflict_evaluator=conflict_eval,
    )
    query_state = QueryAnalyzer().analyze("laptop battery experience")
    catalog_state = CatalogState(
        candidates=candidates,
        preliminary_candidate_count=len(candidates),
        completeness={"battery": 1.0},
        entropy={"battery": 0.5},
    )
    trace = orchestrator.run_states(query_state, catalog_state)
    assert "DISCLOSE_CONFLICT" in trace.actions_taken
    assert trace.decision.action == "ABSTAIN_DISCLOSE"
    assert len(trace.conflicts) >= 1


def test_mas_multiturn_repro_a_partial_clarification_preserves_other_vague(
    mas_engine: MasEngine,
) -> None:
    turn1 = mas_engine.run_turn("lightweight good laptop screen")
    assert turn1.decision.action == "ASK_CLARIFICATION"
    assert turn1.decision.clarification is not None
    t1_attrs = list(turn1.decision.clarification["attributes"])
    assert {"display", "weight_portability"}.issubset(t1_attrs)

    enriched_t2 = build_enriched_query(
        [
            {"user_message": "lightweight good laptop screen", "clarification_attributes": t1_attrs},
            {"user_message": "15 inch", "clarification_attribute": "display"},
        ]
    )
    assert "lightweight" in enriched_t2.casefold()
    assert "screen" not in enriched_t2.casefold()
    assert "good" not in enriched_t2.casefold()

    turn2 = mas_engine.run_turn(enriched_t2)
    assert turn2.query_state.uncertainty.get("display") == 0.0
    assert turn2.query_state.uncertainty.get("weight_portability") == 0.65
    assert turn2.decision.action == "ASK_CLARIFICATION"
    assert turn2.decision.clarification is not None
    t2_attrs = list(turn2.decision.clarification["attributes"])
    assert t2_attrs == ["weight_portability"]

    enriched_t3 = build_enriched_query(
        [
            {"user_message": "lightweight good laptop screen", "clarification_attributes": t1_attrs},
            {"user_message": "15 inch", "clarification_attribute": "display", "clarification_attributes": t2_attrs},
            {"user_message": "under 3.5 pounds", "clarification_attribute": "weight_portability"},
        ]
    )
    turn3 = mas_engine.run_turn(enriched_t3)
    assert turn3.query_state.uncertainty.get("display") == 0.0
    assert turn3.query_state.uncertainty.get("weight_portability") == 0.0
    assert turn3.decision.action == "RECOMMEND"
    assert len(turn3.decision.recommendations) > 0


def test_mas_multiturn_repro_b_secondary_vague_no_false_abstain(
    mas_engine: MasEngine,
) -> None:
    turn1 = mas_engine.run_turn("fast laptop with good battery life")
    assert turn1.decision.action == "ASK_CLARIFICATION"
    assert turn1.decision.clarification is not None
    t1_attrs = list(turn1.decision.clarification["attributes"])
    assert "battery" in t1_attrs

    enriched_t2 = build_enriched_query(
        [
            {"user_message": "fast laptop with good battery life", "clarification_attributes": t1_attrs},
            {"user_message": "10 hours", "clarification_attribute": "battery"},
        ]
    )
    for enable_review in (True, False):
        turn2 = mas_engine.run_turn(enriched_t2, enable_review_agent=enable_review)
        assert turn2.query_state.uncertainty.get("battery") == 0.0
        assert turn2.query_state.uncertainty.get("performance") == 0.65
        assert turn2.decision.action == "RECOMMEND"
        assert "Unresolved ambiguous attributes: battery." not in turn2.decision.limitations


def test_mas_multiturn_trailing_vague_and_empty_search_terms_guard(
    mas_engine: MasEngine,
) -> None:
    # Trailing vague term immediately before appended Turn 2 constraint
    enriched_batt = build_enriched_query(
        [
            {"user_message": "laptop with good battery life, fast", "clarification_attributes": ["battery"]},
            {"user_message": "10 hours", "clarification_attribute": "battery"},
        ]
    )
    trace_batt = mas_engine.run_turn(enriched_batt)
    assert trace_batt.query_state.uncertainty.get("battery") == 0.0
    assert trace_batt.query_state.uncertainty.get("performance") == 0.65
    assert trace_batt.decision.action == "RECOMMEND"

    enriched_ram = build_enriched_query(
        [
            {"user_message": "gaming laptop, lightweight", "clarification_attributes": ["weight_portability"]},
            {"user_message": "16 GB RAM", "clarification_attribute": "ram"},
        ]
    )
    trace_ram = mas_engine.run_turn(enriched_ram)
    assert trace_ram.query_state.uncertainty.get("ram") == 0.0
    assert trace_ram.query_state.uncertainty.get("weight_portability") == 0.65

    # Bare-alias strip empty search_terms guard (display + price)
    enriched_disp = build_enriched_query(
        [
            {"user_message": "good laptop screen", "clarification_attributes": ["display"]},
            {"user_message": "15 inch", "clarification_attribute": "display"},
        ]
    )
    assert len(QueryAnalyzer.search_terms(enriched_disp)) > 0
    trace_disp = mas_engine.run_turn(enriched_disp)
    assert trace_disp.decision.action == "RECOMMEND"
    assert len(trace_disp.decision.recommendations) > 0

    enriched_3turn = build_enriched_query(
        [
            {"user_message": "affordable good laptop screen", "clarification_attributes": ["display", "price"]},
            {"user_message": "15 inch", "clarification_attribute": "display", "clarification_attributes": ["price"]},
            {"user_message": "under $800", "clarification_attribute": "price"},
        ]
    )
    assert len(QueryAnalyzer.search_terms(enriched_3turn)) > 0
    trace_3turn = mas_engine.run_turn(enriched_3turn)
    assert trace_3turn.query_state.uncertainty.get("display") == 0.0
    assert trace_3turn.query_state.uncertainty.get("price") == 0.0
    assert {c.attribute for c in trace_3turn.query_state.hard_constraints} >= {"display", "price"}
    assert trace_3turn.decision.action == "RECOMMEND"

    # Single-turn explicit constraint adjacent to unrelated vague modifier
    single_trace = mas_engine.run_turn(
        "laptop with 256 GB RAM and good battery life",
        enable_review_agent=False,
    )
    assert single_trace.query_state.uncertainty.get("ram") == 0.0
    assert single_trace.query_state.uncertainty.get("battery") == 0.65


def test_catalog_service_restart_after_shutdown(tmp_path: Path) -> None:
    catalog_file = tmp_path / "mini_catalog.jsonl"
    products = [
        {
            "parent_asin": "B0MINICAT1",
            "title": "Acme AeroBook 15.6 inch 16 GB RAM 512 GB SSD",
            "store": "Acme",
            "main_category": "Computers",
            "categories": ["Electronics", "Laptops"],
            "price": 899.0,
            "average_rating": 4.6,
            "rating_number": 42,
            "details": {"RAM": "16 GB", "Standing screen display size": "15.6 Inches"},
            "features": ["16 GB DDR5", "512 GB NVMe SSD"],
            "description": ["Lightweight aluminum laptop"],
            "images": [],
        },
        {
            "parent_asin": "B0MINICAT2",
            "title": "Beta WorkStation 14 inch 32 GB RAM 1 TB SSD",
            "store": "Beta",
            "main_category": "Computers",
            "categories": ["Electronics", "Laptops"],
            "price": 1399.0,
            "average_rating": 4.8,
            "rating_number": 18,
            "details": {"RAM": "32 GB", "Standing screen display size": "14 Inches"},
            "features": ["32 GB RAM", "1 TB SSD"],
            "description": ["High-memory workstation laptop"],
            "images": [],
        },
    ]
    catalog_file.write_text(
        "\n".join(json.dumps(item) for item in products) + "\n",
        encoding="utf-8",
    )

    svc = CatalogService(catalog_file, max_candidates=10)
    try:
        svc.startup()
        assert svc.ready is True
        assert svc.product_count == 2
        facets1 = svc.get_facets()
        page1 = svc.list_products(page=1, page_size=10)
        detail1 = svc.get_product("B0MINICAT1")
        q_state = QueryAnalyzer().analyze("Acme laptop 16 GB RAM")
        c_state1 = svc.retrieve_for_query(q_state)
        assert facets1.total_products == 2
        assert page1.total == 2
        assert detail1 is not None and detail1.parent_asin == "B0MINICAT1"
        assert c_state1.preliminary_candidate_count >= 1
    finally:
        svc.shutdown()

    assert svc.ready is False
    assert svc.product_count == 0
    assert svc.profiler._index is None
    assert svc.profiler._index_directory is None

    # Restart on the same instance
    try:
        svc.startup()
        assert svc.ready is True
        assert svc.product_count == 2
        facets2 = svc.get_facets()
        page2 = svc.list_products(page=1, page_size=10)
        detail2 = svc.get_product("B0MINICAT2")
        c_state2 = svc.retrieve_for_query(QueryAnalyzer().analyze("Acme laptop 16 GB RAM"))
        assert facets2.total_products == 2
        assert page2.total == 2
        assert detail2 is not None and detail2.parent_asin == "B0MINICAT2"
        assert c_state2.preliminary_candidate_count >= 1
    finally:
        svc.shutdown()

    assert svc.ready is False
    assert svc.product_count == 0
    assert svc.profiler._index is None
    assert svc.profiler._index_directory is None


def test_review_service_corruption_recovery_and_small_cache(tmp_path: Path) -> None:
    reviews_file = tmp_path / "mini_reviews.jsonl"
    index_path = tmp_path / "reviews_index.sqlite"
    rows = []
    for i in range(20):
        parent = "B0TESTCOR1" if i < 12 else "B0TESTCOR2"
        rows.append(
            {
                "parent_asin": parent,
                "asin": f"B0VAR{i:04d}",
                "rating": 5.0 if i % 2 == 0 else 2.0,
                "title": f"Review {i} battery and display",
                "text": (
                    f"Unit {i}: Battery life lasts 10 hours on a single charge and the 15.6 inch display "
                    "screen stays bright and crisp for everyday work and travel."
                ),
                "timestamp": 1_700_000_000_000 + i,
                "helpful_vote": 20 - i,
                "verified_purchase": True,
                "user_id": f"user-{i}",
            }
        )
    reviews_file.write_text(
        "\n".join(json.dumps(r) for r in rows) + "\n",
        encoding="utf-8",
    )

    svc = ReviewService(
        reviews_file,
        model_dir=ABSA_MODEL_DIR,
        index_path=index_path,
        max_reviews_per_product=8,
        max_candidates_for_reviews=4,
        cache_max_entries=3,
    )
    try:
        svc.startup(preload_absa=True)
        page = svc.get_product_reviews("B0TESTCOR1", page=1, page_size=10, analyze_absa=True)
        assert page.total == 12
        assert len(page.items) == 10
        assert all(isinstance(item.absa_tags, list) for item in page.items)
        assert len(svc._absa_cache) <= 3

        cands = [
            CandidateProfile({"parent_asin": "B0TESTCOR1"}, {}, [], 1.0),
            CandidateProfile({"parent_asin": "B0TESTCOR2"}, {}, [], 0.9),
        ]
        evidence, scanned = svc.collect(cands, {"battery", "display"})
        assert scanned == 16
        assert len(evidence) > 0
        assert len(svc._absa_cache) <= 3
    finally:
        svc.shutdown()

    def _verify_rebuilt() -> None:
        rebuilt_svc = ReviewService(
            reviews_file,
            model_dir=ABSA_MODEL_DIR,
            index_path=index_path,
            cache_max_entries=3,
        )
        try:
            rebuilt_svc.startup(preload_absa=False)
            p = rebuilt_svc.get_product_reviews("B0TESTCOR1", page=1, page_size=10, analyze_absa=False)
            assert p.total == 12
            p2 = rebuilt_svc.get_product_reviews("B0TESTCOR2", page=1, page_size=10, analyze_absa=False)
            assert p2.total == 8
        finally:
            rebuilt_svc.shutdown()
        with contextlib.closing(sqlite3.connect(index_path)) as check_conn:
            idx_row = check_conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_reviews_parent_helpful_ts'"
            ).fetchone()
            assert idx_row is not None
            assert check_conn.execute("SELECT COUNT(*) FROM reviews").fetchone()[0] == 20

    # Mode 1: 0-byte file
    index_path.write_bytes(b"")
    _verify_rebuilt()

    # Mode 2: garbage bytes
    index_path.write_bytes(b"not a valid sqlite database payload" * 32)
    _verify_rebuilt()

    # Mode 3: half-truncated file
    raw = index_path.read_bytes()
    index_path.write_bytes(raw[: len(raw) // 2])
    _verify_rebuilt()

    # Mode 4: partial row deletion
    with contextlib.closing(sqlite3.connect(index_path)) as corrupt_conn:
        corrupt_conn.execute("DELETE FROM reviews WHERE id > 2")
        corrupt_conn.commit()
    _verify_rebuilt()

    # Mode 5: dropped secondary index
    with contextlib.closing(sqlite3.connect(index_path)) as corrupt_conn:
        corrupt_conn.execute("DROP INDEX idx_reviews_parent_helpful_ts")
        corrupt_conn.commit()
    _verify_rebuilt()

    # Mode 6: zeroed interior/leaf B-tree page (after page 1)
    raw_bytes = bytearray(index_path.read_bytes())
    assert len(raw_bytes) >= 4096 * 3
    page_offset = 4096 * 2
    raw_bytes[page_offset : page_offset + 4096] = b"\x00" * 4096
    index_path.write_bytes(bytes(raw_bytes))
    _verify_rebuilt()
