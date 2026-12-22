from __future__ import annotations

import io
import json
import threading
import time
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError

import pytest
from fastapi.testclient import TestClient

from backend.app.config import Settings, load_settings
from backend.app.core.catalog_service import CatalogService
from backend.app.core.mas_engine import MasEngine
from backend.app.core.review_service import ReviewService
from backend.app.main import create_app
from backend.app.schemas.advisory import (
    ConflictDTO,
    DecisionDTO,
    RecommendationDTO,
    TraceDTO,
    QueryStateDTO,
    CatalogStateDTO,
)
from backend.app.schemas.models import ActiveModelDTO
from backend.app.services.advisory_service import (
    AdvisoryService,
    SessionBusyError,
    SessionCapacityError,
    SessionNotFoundError,
)
from backend.app.services.model_registry import ModelRegistry, scrub_secrets
from scripts.phase1.review_absa_agent import DEFAULT_ASPECT_DICTIONARY, ReviewABSAAgent
from scripts.phase1.text_utils import clean_html_text
from scripts.phase2.catalog_profiler import CatalogProfiler
from scripts.phase2.evidence_agents import ReviewEvidenceAgent
from scripts.phase2.query_analyzer import QueryAnalyzer
from scripts.phase2.types import CandidateProfile
from scripts.phase3.ollama_client import Generation, OllamaClient
from scripts.phase3.openai_compatible_client import OpenAICompatibleClient

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def test_clean_html_text_strips_tags_breaks_and_entities() -> None:
    raw = "Great screen!<br /><br /><b>Battery</b> lasts long.<br><ul><li>16GB RAM</li><li>512GB &amp; SSD</li></ul>"
    cleaned = clean_html_text(raw)
    assert "<br" not in cleaned.lower()
    assert "<b>" not in cleaned.lower()
    assert "<li>" not in cleaned.lower()
    assert "&amp;" not in cleaned
    assert "Great screen!\n\nBattery lasts long.\n16GB RAM\n512GB & SSD" == cleaned

    # Plain text without HTML stays byte-identical (preserves offsets)
    plain = "Good battery life, e.g. 10 hours. Price < 1000."
    assert clean_html_text(plain) == plain

    # HTML entity quotes in laptop titles
    assert clean_html_text("ASUS 14&quot; FHD &amp; Touch") == 'ASUS 14" FHD & Touch'


def test_review_absa_extract_spans_cleans_br_tags() -> None:
    class _DummyModel:
        def predict(self, texts: list[str]) -> list[str]:
            return ["positive"] * len(texts)

    agent = ReviewABSAAgent(sentiment_model=_DummyModel())
    spans = agent.extract_spans("Battery life is awesome!<br /><br />The screen is crisp.")
    assert len(spans) == 2
    assert all("<br" not in span["sentence_text"].lower() for span in spans)


def test_query_analyzer_parses_usd_suffix_and_sets_canonical_unit() -> None:
    analyzer = QueryAnalyzer()
    cases = [
        ("laptop with at least 16 GB RAM under 1000 USD", 1000.0, "lte"),
        ("laptop under 1000$", 1000.0, "lte"),
        ("laptop at most 850 dollars", 850.0, "lte"),
        ("laptop under $1,200", 1200.0, "lte"),
    ]
    for query, expected_price, expected_op in cases:
        state = analyzer.analyze(query)
        price_constraints = [c for c in state.hard_constraints if c.attribute == "price"]
        assert len(price_constraints) == 1, f"Failed for {query!r}"
        assert price_constraints[0].value == expected_price
        assert price_constraints[0].operator == expected_op
        assert price_constraints[0].unit == "USD"
        assert "price" in state.target_attributes

    readme_state = analyzer.analyze("laptop with at least 16 GB RAM under 1000 USD")
    assert [(c.attribute, c.operator, c.value, c.unit) for c in readme_state.hard_constraints] == [
        ("ram", "gte", 16.0, "GB"),
        ("price", "lte", 1000.0, "USD"),
    ]
    assert "usd" not in QueryAnalyzer.search_terms("laptop with at least 16 GB RAM under 1000 USD")


def test_review_evidence_agent_supported_aspects_matches_absa_dictionary(tmp_path: Path) -> None:
    assert ReviewEvidenceAgent.supported_aspects == frozenset(DEFAULT_ASPECT_DICTIONARY.keys())
    assert "storage" not in ReviewEvidenceAgent.supported_aspects

    reviews_file = tmp_path / "reviews.jsonl"
    reviews_file.write_text(
        json.dumps({"parent_asin": "P1", "text": "Great storage SSD."}) + "\n",
        encoding="utf-8",
    )
    agent = ReviewEvidenceAgent(reviews_file)
    candidate = CandidateProfile({"parent_asin": "P1"}, {}, [], 1.0)
    evidence, scanned = agent.collect([candidate], {"storage"})
    assert evidence == []
    assert scanned == 0


def test_openapi_json_matches_live_create_app_schema() -> None:
    openapi_path = PROJECT_ROOT / "docs" / "openapi.json"
    assert openapi_path.is_file(), "docs/openapi.json must exist"
    saved = json.loads(openapi_path.read_text(encoding="utf-8"))
    live = create_app().openapi()
    assert live == saved


def test_openai_compatible_client_429_retry_delay_is_capped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sleeps: list[float] = []
    attempts = 0

    def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    def fake_urlopen(request: Any, *, timeout: float) -> io.BytesIO:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise HTTPError(
                url=request.full_url,
                code=429,
                msg="Too Many Requests",
                hdrs={"Retry-After": "60"},
                fp=io.BytesIO(b'{"error":"rate limited"}'),
            )
        return io.BytesIO(b'{"choices":[{"message":{"content":"Recovered after retry"}}]}')

    monkeypatch.setattr("scripts.phase3.openai_compatible_client.time.sleep", fake_sleep)
    monkeypatch.setattr("scripts.phase3.openai_compatible_client.urlopen", fake_urlopen)

    client = OpenAICompatibleClient(
        model="gpt-test",
        base_url="https://api.example.invalid/v1",
        api_key="sk-fake-key-12345678",
        max_retries=1,
        max_retry_delay=5.0,
    )
    gen = client.generate("hello", system="sys")
    assert gen.text == "Recovered after retry"
    assert attempts == 2
    assert sleeps == [5.0]


def test_ollama_client_retries_transient_error_once_and_skips_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sleeps: list[float] = []
    attempts = 0

    def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    def fake_urlopen(request: Any, *, timeout: float) -> io.BytesIO:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise URLError("connection reset")
        return io.BytesIO(
            json.dumps({"response": "Ollama ok", "prompt_eval_count": 5, "eval_count": 3}).encode("utf-8")
        )

    monkeypatch.setattr("scripts.phase3.ollama_client.time.sleep", fake_sleep)
    monkeypatch.setattr("scripts.phase3.ollama_client.urlopen", fake_urlopen)

    client = OllamaClient(model="llama3:latest", max_retries=1, retry_delay_seconds=0.25)
    gen = client.generate("hi", system="sys")
    assert gen.text == "Ollama ok"
    assert attempts == 2
    assert sleeps == [0.25]

    # HTTP 404 should fail immediately without retrying
    attempts_404 = 0

    def fake_urlopen_404(request: Any, *, timeout: float) -> io.BytesIO:
        nonlocal attempts_404
        attempts_404 += 1
        raise HTTPError(request.full_url, 404, "Not Found", hdrs={}, fp=io.BytesIO(b"missing"))

    monkeypatch.setattr("scripts.phase3.ollama_client.urlopen", fake_urlopen_404)
    with pytest.raises(RuntimeError):
        client.generate("hi", system="sys")
    assert attempts_404 == 1


def test_scrub_secrets_and_config_numeric_validation(tmp_path: Path) -> None:
    msg = (
        "Failed calling https://api.example.com/v1/chat?key=MY_QUERY_SECRET&alt=json "
        "with header x-api-key: anthropic-secret-999 and Authorization: Bearer tok12345678"
    )
    redacted = scrub_secrets(msg)
    assert "MY_QUERY_SECRET" not in redacted
    assert "anthropic-secret-999" not in redacted
    assert "tok12345678" not in redacted
    assert "?key=[REDACTED]" in redacted

    for bad_timeout in ("0", "-5", "nan", "inf", "abc"):
        with pytest.raises(ValueError, match="OLLAMA_TIMEOUT_SECONDS"):
            load_settings(tmp_path, env={"OLLAMA_TIMEOUT_SECONDS": bad_timeout})

    for bad_max in ("0", "-10", "not-an-int"):
        with pytest.raises(ValueError, match="MAS_MAX_CANDIDATES"):
            load_settings(tmp_path, env={"MAS_MAX_CANDIDATES": bad_max})


def test_catalog_profiler_persistent_cache_and_whole_token_matching(tmp_path: Path) -> None:
    catalog_file = tmp_path / "mini_catalog.jsonl"
    index_file = tmp_path / "catalog_index.sqlite"
    rows = [
        {
            "parent_asin": "B0PROGRAM1",
            "title": "Office Laptop with preinstalled program and frame",
            "price": 599.0,
            "average_rating": 4.9,
            "details": {"RAM": "16 GB"},
            "features": ["Runs every program smoothly"],
        },
        {
            "parent_asin": "B0REALRAM1",
            "title": "Creator Laptop 16 GB RAM 512 GB SSD",
            "price": 799.0,
            "average_rating": 4.5,
            "details": {"RAM Memory Installed Size": "16 GB", "Hard Disk Size": "512 GB"},
            "features": ["16 GB RAM"],
        },
    ]
    catalog_file.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

    p1 = CatalogProfiler(catalog_file, index_path=index_file)
    try:
        p1.prepare()
        assert index_file.is_file()
        query = QueryAnalyzer().analyze("laptop with at least 16 GB RAM under 1000 USD")
        res = p1.retrieve(query)
        asins = [c.parent_asin for c in res.candidates]
        assert "B0REALRAM1" in asins
        # "ram" is present in B0PROGRAM1 details key, so test a word only appearing as a substring:
        q_prog = QueryAnalyzer().analyze("laptop ram")
        res_prog = p1.retrieve(q_prog)
        assert any(c.parent_asin == "B0REALRAM1" for c in res_prog.candidates)
    finally:
        p1.close()

    # Reuse existing persistent index on second instance
    p2 = CatalogProfiler(catalog_file, index_path=index_file)
    try:
        p2.prepare()
        assert p2.active_db_path == index_file
        q_sub = QueryAnalyzer().analyze("laptop gram")
        # "gram" is a substring of "program", NOT a standalone token -> must not match B0PROGRAM1!
        res_sub = p2.retrieve(q_sub)
        assert [c.parent_asin for c in res_sub.candidates] == []
    finally:
        p2.close()


def _write_mini_dataset(tmp_path: Path) -> tuple[Path, Path]:
    catalog_path = tmp_path / "catalog.jsonl"
    reviews_path = tmp_path / "reviews.jsonl"
    products = [
        {
            "parent_asin": "B0MINI0001",
            "title": "Acme 14&quot; ProBook 16 GB RAM 512 GB SSD",
            "store": "Acme",
            "main_category": "Computers",
            "categories": ["Computers &amp; Accessories", "Laptops"],
            "price": 799.0,
            "average_rating": 4.6,
            "rating_number": 25,
            "details": {"RAM": "16 GB", "Screen Size": "14 Inches", "Hard Disk Size": "512 GB"},
            "features": ["<b>Fast</b> 16 GB RAM<br />512 GB SSD"],
            "description": ["<ul><li>Lightweight chassis</li><li>Long battery</li></ul>"],
            "images": [{"variant": "MAIN", "hi_res": "https://example.invalid/img1.jpg"}],
        },
        {
            "parent_asin": "B0MINI0002",
            "title": "Beta Gaming 15.6 inch 32 GB RAM 1 TB SSD",
            "store": "Beta",
            "main_category": "Computers",
            "categories": ["Laptops"],
            "price": 1299.0,
            "average_rating": 4.8,
            "rating_number": 12,
            "details": {"RAM": "32 GB", "Screen Size": "15.6 Inches", "Hard Disk Size": "1 TB"},
            "features": ["32 GB RAM", "1 TB SSD"],
            "description": ["High performance"],
            "images": [],
        },
    ]
    reviews = [
        {
            "parent_asin": "B0MINI0001",
            "asin": "B0VAR00001",
            "rating": 5.0,
            "title": "Great &amp; portable",
            "text": f"Review {i}: Battery life is great.<br /><br />Display is sharp.",
            "timestamp": 1_700_000_000_000 + i,
            "helpful_vote": 20 - i,
            "verified_purchase": True,
            "user_id": f"u{i}",
        }
        for i in range(15)
    ]
    catalog_path.write_text("\n".join(json.dumps(p) for p in products) + "\n", encoding="utf-8")
    reviews_path.write_text("\n".join(json.dumps(r) for r in reviews) + "\n", encoding="utf-8")
    return catalog_path, reviews_path


def test_advisory_service_ttl_lru_delete_lock_responsiveness_and_vi_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    catalog_path, reviews_path = _write_mini_dataset(tmp_path)
    cat_svc = CatalogService(catalog_path, max_candidates=10, index_path=tmp_path / "cat.sqlite")
    rev_svc = ReviewService(reviews_path, index_path=tmp_path / "rev.sqlite")
    cat_svc.startup()
    rev_svc.startup(preload_absa=False)
    try:
        settings = Settings(
            project_root=tmp_path,
            catalog_path=catalog_path,
            reviews_path=reviews_path,
            absa_model_dir=tmp_path / "unused_model",
            review_index_path=tmp_path / "rev.sqlite",
            catalog_index_path=tmp_path / "cat.sqlite",
            ollama_host="http://127.0.0.1:11434",
            default_ollama_model="llama3:latest",
            ollama_timeout_seconds=5.0,
            openai_presets=(),
        )
        registry = ModelRegistry(settings, env={})
        mas = MasEngine(cat_svc, rev_svc)
        advisory = AdvisoryService(mas, registry, max_sessions=2, session_ttl_seconds=0.15)

        # LRU cap: creating 3 sessions evicts the oldest
        s1 = advisory.create_session()
        s2 = advisory.create_session()
        s3 = advisory.create_session()
        with pytest.raises(SessionNotFoundError):
            advisory.get_session(s1.session_id)
        assert advisory.get_session(s2.session_id).session_id == s2.session_id
        assert advisory.get_session(s3.session_id).session_id == s3.session_id

        # DELETE session
        advisory.delete_session(s2.session_id)
        with pytest.raises(SessionNotFoundError):
            advisory.get_session(s2.session_id)
        with pytest.raises(SessionNotFoundError):
            advisory.delete_session(s2.session_id)

        # TTL expiration
        time.sleep(0.2)
        with pytest.raises(SessionNotFoundError):
            advisory.get_session(s3.session_id)

        # Lock responsiveness: GET & PATCH must NOT block while run_turn is waiting on LLM
        advisory_long = AdvisoryService(mas, registry, max_sessions=1, session_ttl_seconds=60.0)
        sess = advisory_long.create_session()
        entered_llm = threading.Event()
        release_llm = threading.Event()

        class _SlowClient:
            def generate(self, prompt: str, *, system: str) -> Generation:
                entered_llm.set()
                release_llm.wait(timeout=5.0)
                return Generation(text="Grounded [B0MINI0001] answer.", prompt_tokens=10, output_tokens=5, elapsed_seconds=0.1)

        monkeypatch.setattr(registry, "create_client", lambda active: _SlowClient())

        turn_result: list[Any] = []
        turn_errors: list[Exception] = []

        def _run() -> None:
            try:
                turn_result.append(
                    advisory_long.run_turn(
                        sess.session_id,
                        message="16 GB RAM 512 GB SSD laptop under 1000 USD",
                    )
                )
            except Exception as exc:
                turn_errors.append(exc)

        worker = threading.Thread(target=_run)
        worker.start()
        assert entered_llm.wait(timeout=3.0), "LLM call did not start in time"

        # GET and PATCH succeed immediately while LLM is still blocked!
        t0 = time.perf_counter()
        snap = advisory_long.get_session(sess.session_id)
        sw = advisory_long.switch_model(sess.session_id, provider="ollama", model="qwen2.5:7b")
        elapsed = time.perf_counter() - t0
        assert snap.session_id == sess.session_id
        assert sw.active_model.model == "qwen2.5:7b"
        assert elapsed < 0.5

        with pytest.raises(SessionCapacityError):
            advisory_long.create_session()

        # Concurrent turn on same session raises SessionBusyError
        with pytest.raises(SessionBusyError):
            advisory_long.run_turn(sess.session_id, message="another query")

        release_llm.set()
        worker.join(timeout=5.0)
        assert not turn_errors
        assert len(turn_result) == 1
        assert turn_result[0].decision.action == "RECOMMEND"
        assert advisory_long.get_session(sess.session_id).active_model.model == "qwen2.5:7b"
        assert advisory_long.create_session().session_id != sess.session_id

        # Enriched Vietnamese fallback includes rating, specs, and specific conflict summary
        fb = AdvisoryService._build_fallback_response(
            decision_dto=DecisionDTO(
                action="RECOMMEND",
                recommendations=[
                    RecommendationDTO(
                        parent_asin="B0MINI0001",
                        title='Acme 14" ProBook',
                        price=799.0,
                        average_rating=4.6,
                        specs={"ram": "16 GB", "storage": "512 GB SSD"},
                    )
                ],
                rationale=["Đề xuất có dẫn chứng."],
            ),
            trace_dto=TraceDTO(
                query_state=QueryStateDTO(text="laptop"),
                catalog_state=CatalogStateDTO(preliminary_candidate_count=1, candidate_count=1),
                conflicts=[
                    ConflictDTO(
                        kind="EXPERIENTIAL_DRIFT",
                        parent_asin="B0MINI0001",
                        attribute="battery",
                        summary="Battery claim differs from reviews.",
                        confidence=0.85,
                    )
                ],
            ),
            active_model=ActiveModelDTO(provider="ollama", model="llama3:latest"),
            elapsed_seconds=0.1,
            fallback_reason="timeout",
            response_language="vi",
        )
        assert "đánh giá 4.6/5" in fb.text
        assert "RAM: 16 GB" in fb.text
        assert "Thông báo xung đột:" in fb.text
        assert "Battery claim differs from reviews." in fb.text
    finally:
        rev_svc.shutdown()
        cat_svc.shutdown()


def test_lightweight_api_endpoints_reviews_delete_and_rate_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    catalog_path, reviews_path = _write_mini_dataset(tmp_path)
    monkeypatch.setattr(
        ModelRegistry,
        "create_client",
        lambda self, active: type(
            "_FastClient",
            (),
            {
                "generate": lambda _s, prompt, *, system: Generation(
                    text="Grounded [B0MINI0001] answer.",
                    prompt_tokens=10,
                    output_tokens=5,
                    elapsed_seconds=0.01,
                )
            },
        )(),
    )
    settings = Settings(
        project_root=tmp_path,
        catalog_path=catalog_path,
        reviews_path=reviews_path,
        absa_model_dir=tmp_path / "unused_model",
        review_index_path=tmp_path / "rev.sqlite",
        catalog_index_path=tmp_path / "cat.sqlite",
        ollama_host="http://127.0.0.1:11434",
        default_ollama_model="llama3:latest",
        ollama_timeout_seconds=1.0,
        openai_presets=(),
        turn_rate_limit_per_minute=1.0,
        turn_rate_limit_burst=1,
    )
    app = create_app(settings, env={})
    with TestClient(app) as client:
        # Catalog card cleans HTML entities in title
        cat = client.get("/api/catalog").json()
        assert cat["total"] == 2
        acme = next(item for item in cat["items"] if item["parent_asin"] == "B0MINI0001")
        assert "&quot;" not in acme["title"]
        assert '14"' in acme["title"]

        # Product detail cleans HTML in features, description, and reviews
        detail = client.get("/api/catalog/B0MINI0001", params={"analyze_absa": False}).json()
        assert all("<br" not in f.lower() and "<b>" not in f.lower() for f in detail["product"]["features"])
        assert all("<ul>" not in d.lower() for d in detail["product"]["description"])
        assert all("<br" not in r["text"].lower() for r in detail["reviews"])

        # Lightweight paginated reviews endpoint
        rev_p1 = client.get(
            "/api/catalog/B0MINI0001/reviews",
            params={"review_page": 1, "review_page_size": 10, "analyze_absa": False},
        )
        assert rev_p1.status_code == 200
        p1_data = rev_p1.json()
        assert p1_data["reviews_total"] == 15
        assert len(p1_data["reviews"]) == 10
        assert p1_data["page"] == 1

        rev_p2 = client.get(
            "/api/catalog/B0MINI0001/reviews",
            params={"review_page": 2, "review_page_size": 10, "analyze_absa": False},
        )
        assert rev_p2.status_code == 200
        assert len(rev_p2.json()["reviews"]) == 5
        assert client.get("/api/catalog/NONEXISTENT/reviews").status_code == 404

        def reject_creation(**kwargs: object) -> None:
            raise SessionCapacityError("All session slots are busy.")

        with monkeypatch.context() as patch:
            patch.setattr(app.state.advisory_service, "create_session", reject_creation)
            busy = client.post("/api/sessions", json={})
            assert busy.status_code == 503
            assert int(busy.headers["Retry-After"]) > 0

        # Session DELETE endpoint
        sid = client.post("/api/sessions", json={}).json()["session_id"]
        assert client.delete(f"/api/sessions/{sid}").status_code == 204
        assert client.get(f"/api/sessions/{sid}").status_code == 404
        assert client.delete(f"/api/sessions/{sid}").status_code == 404

        # Rate limiter returns 429 on burst overflow
        sid2 = client.post("/api/sessions", json={}).json()["session_id"]
        first_turn = client.post(
            f"/api/sessions/{sid2}/turns",
            json={"message": "16 GB RAM laptop under 1000 USD"},
        )
        assert first_turn.status_code == 200
        second_turn = client.post(
            f"/api/sessions/{sid2}/turns",
            json={"message": "16 GB RAM laptop under 1000 USD"},
        )
        assert second_turn.status_code == 429
        assert "Retry-After" in second_turn.headers
