from __future__ import annotations

import io
import json
import os
import re
import socket
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.request import Request

import pytest
from fastapi.testclient import TestClient

from backend.app.config import OpenAICompatPreset, Settings, load_settings, parse_openai_compat_presets
from backend.app.main import create_app
from backend.app.schemas.models import ActiveModelDTO
from backend.app.services.model_registry import ModelRegistry, scrub_secrets
from scripts.phase3.benchmark import SYSTEM_PROMPT
from scripts.phase3.ollama_client import OllamaClient
from scripts.phase3.openai_compatible_client import OpenAICompatibleClient

PROJECT_ROOT = Path(__file__).resolve().parents[2]
CATALOG_PATH = PROJECT_ROOT / "dataset" / "processed" / "amazon-laptops" / "laptops_catalog.jsonl"
REVIEWS_PATH = PROJECT_ROOT / "dataset" / "processed" / "amazon-laptops" / "laptops_reviews.jsonl.gz"
ABSA_MODEL_DIR = PROJECT_ROOT / "models" / "setfit-absa-laptops"

TEST_SECRET_KEY = "sk-test-secret-do-not-expose-987654321"
_ASIN_RE = re.compile(r"\bB0[A-Z0-9]{8}\b")


def test_custom_legacy_model_does_not_hide_current_provider_preset() -> None:
    presets = parse_openai_compat_presets({
        "OPENAI_COMPAT_PRESETS": json.dumps([
            {"id": "openai-gpt41", "base_url": "https://api.openai.com/v1", "model": "gpt-4.1"},
        ]),
    })
    models_by_preset = {preset.id: preset.models for preset in presets}
    assert models_by_preset["openai-gpt41"] == ("gpt-4.1",)
    assert models_by_preset["openai"] == ("gpt-6-luna",)


@pytest.mark.parametrize(
    ("preset_id", "model", "host", "limit_key", "limit", "effort"),
    [
        ("gemini", "gemini-3.8-flash", "generativelanguage.googleapis.com", "max_tokens", 1024, "low"),
        ("gemini", "gemini-2.5-flash", "generativelanguage.googleapis.com", "max_tokens", 1024, "low"),
        ("openai", "gpt-6-luna", "api.openai.com", "max_completion_tokens", 384, "none"),
        ("anthropic", "claude-sonnet-5-5", "api.anthropic.com", "max_tokens", 384, None),
    ],
)
def test_cloud_presets_send_chat_completions_payload(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, preset_id: str, model: str,
    host: str, limit_key: str, limit: int, effort: str | None,
) -> None:
    env = dict.fromkeys(("GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"), "mock-test-key")
    registry = ModelRegistry(load_settings(tmp_path, env=env), env=env)

    def receive(request: Request, *, timeout: float) -> io.BytesIO:
        assert request.host == host
        assert request.full_url.endswith("/chat/completions")
        assert request.get_header("Authorization") == "Bearer mock-test-key"
        assert request.data is not None
        payload = json.loads(request.data)
        assert payload.pop("messages") == [
            {"role": "system", "content": "Use the catalog."},
            {"role": "user", "content": "Find a laptop."},
        ]
        expected: dict[str, Any] = {"model": model, limit_key: limit}
        if effort:
            expected["reasoning_effort"] = effort
        assert payload == expected
        return io.BytesIO(b'{"choices":[{"message":{"content":"A grounded response"}}]}')

    monkeypatch.setattr("scripts.phase3.openai_compatible_client.urlopen", receive)
    selection, _ = registry.resolve_selection("openai_compatible", model, preset_id)
    generated = registry.create_client(selection).generate("Find a laptop.", system="Use the catalog.")
    assert generated.text == "A grounded response"


class _MockLLMServer:
    """In-process real HTTP server speaking Ollama and OpenAI-compatible wire protocols."""

    def __init__(self) -> None:
        self.ollama_calls: list[dict[str, Any]] = []
        self.openai_calls: list[dict[str, Any]] = []
        self.nokey_openai_calls: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        parent = self

        class _Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def _send_json(self, status: int, payload: dict[str, Any]) -> None:
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self) -> None:  # noqa: N802
                if self.path == "/api/tags":
                    self._send_json(
                        200,
                        {
                            "models": [
                                {"name": "llama3:latest"},
                                {"name": "qwen2.5:7b"},
                            ]
                        },
                    )
                    return
                self._send_json(404, {"error": "not found"})

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw_body = self.rfile.read(length).decode("utf-8")
                body = json.loads(raw_body) if raw_body else {}

                if self.path == "/api/generate":
                    with parent._lock:
                        parent.ollama_calls.append(body)
                    if body.get("model") == "nonexistent-offline-model-tag-999":
                        self._send_json(404, {"error": "model 'nonexistent-offline-model-tag-999' not found"})
                        return
                    prompt = str(body.get("prompt") or "")
                    asins = _ASIN_RE.findall(prompt)
                    cite = f"[{asins[0]}] " if asins else ""
                    self._send_json(
                        200,
                        {
                            "model": body.get("model", "llama3:latest"),
                            "response": f"Ollama grounded advisory {cite}based on verified specifications and reviews.",
                            "prompt_eval_count": 128,
                            "eval_count": 32,
                            "done": True,
                        },
                    )
                    return

                if self.path == "/v1/chat/completions":
                    auth = self.headers.get("Authorization", "")
                    with parent._lock:
                        parent.openai_calls.append({"headers": {"Authorization": auth}, "body": body})
                    if auth != f"Bearer {TEST_SECRET_KEY}":
                        self._send_json(401, {"error": "invalid api key"})
                        return
                    messages = body.get("messages") or []
                    user_prompt = str(messages[-1].get("content") or "") if messages else ""
                    asins = _ASIN_RE.findall(user_prompt)
                    cite = f"[{asins[0]}] " if asins else ""
                    reply = f"OpenAI-compatible grounded advisory {cite}from retrieved catalog evidence."
                    if (
                        body.get("model") == "gpt-test-1"
                        and messages and "Respond in Vietnamese." in messages[0].get("content", "")
                    ):
                        reply = f"Tư vấn dựa trên bằng chứng từ danh mục. {cite}"
                    self._send_json(
                        200,
                        {
                            "id": "chatcmpl-local-test",
                            "object": "chat.completion",
                            "choices": [
                                {
                                    "index": 0,
                                    "message": {
                                        "role": "assistant",
                                        "content": reply,
                                    },
                                }
                            ],
                            "usage": {"prompt_tokens": 115, "completion_tokens": 29},
                        },
                    )
                    return

                if self.path == "/v1/nokey/chat/completions":
                    raw_headers = {k.casefold(): v for k, v in self.headers.items()}
                    with parent._lock:
                        parent.nokey_openai_calls.append({"headers": raw_headers, "body": body})
                    self._send_json(
                        200,
                        {
                            "id": "chatcmpl-local-nokey",
                            "object": "chat.completion",
                            "choices": [
                                {
                                    "index": 0,
                                    "message": {
                                        "role": "assistant",
                                        "content": "Local no-key response",
                                    },
                                }
                            ],
                            "usage": {"prompt_tokens": 8, "completion_tokens": 4},
                        },
                    )
                    return

                if self.path == "/v1/fail/chat/completions":
                    self._send_json(
                        500,
                        {
                            "error": {
                                "message": f"upstream failure exposing {TEST_SECRET_KEY} should be redacted"
                            }
                        },
                    )
                    return

                self._send_json(404, {"error": "not found"})

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.port = self._server.server_address[1]
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5.0)


def _find_unused_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@contextmanager
def _temp_environ(**updates: str | None) -> Iterator[None]:
    saved = {key: os.environ.get(key) for key in updates}
    try:
        for key, value in updates.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        yield
    finally:
        for key, old_value in saved.items():
            if old_value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = old_value


@pytest.fixture(scope="session")
def llm_server() -> _MockLLMServer:
    srv = _MockLLMServer()
    srv.start()
    yield srv
    srv.stop()


@pytest.fixture(scope="session")
def api_env(llm_server: _MockLLMServer) -> dict[str, str]:
    return {
        "TEST_OA_KEY": TEST_SECRET_KEY,
        "UNSET_TEST_GEMINI_KEY": "",
    }


@pytest.fixture(scope="session")
def api_settings(
    tmp_path_factory: pytest.TempPathFactory,
    llm_server: _MockLLMServer,
) -> Settings:
    index_dir = tmp_path_factory.mktemp("api_review_index")
    base_url = f"http://127.0.0.1:{llm_server.port}"
    presets = (
        OpenAICompatPreset(
            id="local-oa",
            label="Local OpenAI-Compatible Test",
            base_url=f"{base_url}/v1",
            models=("gpt-test-1", "gpt-test-2"),
            api_key_env="TEST_OA_KEY",
            requires_key=True,
        ),
        OpenAICompatPreset(
            id="failing-oa",
            label="Failing OpenAI-Compatible Test",
            base_url=f"{base_url}/v1/fail",
            models=("fail-model",),
            api_key_env="TEST_OA_KEY",
            requires_key=True,
        ),
        OpenAICompatPreset(
            id="unconfigured-gemini",
            label="Google Gemini (Unconfigured)",
            base_url="https://generativelanguage.googleapis.com/v1beta/openai",
            models=("gemini-2.5-flash",),
            api_key_env="UNSET_TEST_GEMINI_KEY",
            requires_key=True,
        ),
    )
    return Settings(
        project_root=PROJECT_ROOT,
        catalog_path=CATALOG_PATH,
        reviews_path=REVIEWS_PATH,
        absa_model_dir=ABSA_MODEL_DIR,
        review_index_path=index_dir / "reviews_index.sqlite",
        ollama_host=base_url,
        default_ollama_model="llama3:latest",
        ollama_timeout_seconds=10.0,
        ollama_bypass_proxy=True,
        openai_presets=presets,
        default_provider="ollama",
        max_candidates=40,
        preload_absa=False,
        cors_origins=("http://localhost:5173", "http://127.0.0.1:5173"),
    )


@pytest.fixture(scope="session")
def client(api_settings: Settings, api_env: dict[str, str]) -> TestClient:
    app = create_app(api_settings, env=api_env)
    with TestClient(app) as test_client:
        yield test_client


def test_health_endpoint(client: TestClient) -> None:
    res = client.get("/api/health")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["catalog_ready"] is True
    assert data["catalog_count"] == 32945
    assert data["reviews_ready"] is True
    assert isinstance(data["absa_loaded"], bool)
    assert data["ollama_reachable"] is True


def test_models_endpoint_lists_providers_and_redacts_secrets(
    client: TestClient, api_settings: Settings, api_env: dict[str, str]
) -> None:
    res = client.get("/api/models")
    assert res.status_code == 200
    raw_text = res.text
    assert TEST_SECRET_KEY not in raw_text
    assert '"api_key"' not in raw_text.casefold()
    assert "Bearer " not in raw_text

    data = res.json()
    assert data["default_provider"] == "ollama"
    assert data["default_model"] == "llama3:latest"
    providers = {p["id"]: p for p in data["providers"]}
    assert set(providers.keys()) == {"ollama", "openai_compatible"}

    ollama_p = providers["ollama"]
    assert ollama_p["available"] is True
    assert [m["id"] for m in ollama_p["models"]] == ["llama3:latest", "qwen2.5:7b"]

    oa_p = providers["openai_compatible"]
    assert oa_p["available"] is True
    by_key = {(m["preset_id"], m["id"]): m for m in oa_p["models"]}
    assert by_key[("local-oa", "gpt-test-1")]["configured"] is True
    assert by_key[("unconfigured-gemini", "gemini-2.5-flash")]["configured"] is False

    registry = ModelRegistry(api_settings, env=api_env)
    ol_client = registry.create_client(
        ActiveModelDTO(provider="ollama", model="llama3:latest")
    )
    oa_client = registry.create_client(
        ActiveModelDTO(provider="openai_compatible", model="gpt-test-1", preset_id="local-oa")
    )
    assert type(ol_client) is OllamaClient
    assert type(oa_client) is OpenAICompatibleClient


def test_catalog_browse_filters_facets_and_special_chars(client: TestClient) -> None:
    res = client.get("/api/catalog", params={"page": 1, "page_size": 24})
    assert res.status_code == 200
    page1 = res.json()
    assert page1["total"] == 32945
    assert page1["page"] == 1
    assert page1["page_size"] == 24
    assert len(page1["items"]) == 24

    first_card = page1["items"][0]
    assert "category" in first_card
    assert "image" in first_card
    assert "primary_image" in first_card

    facets = page1["facets"]
    assert facets["total_products"] == 32945
    assert facets["price_range"]["min"] is not None
    assert facets["price_range"]["max"] is not None
    assert len(facets["spec_options"]["ram_gb"]) > 0
    assert len(facets["spec_options"]["storage_gb"]) > 0
    assert len(facets["spec_options"]["display_in"]) > 0

    filtered = client.get(
        "/api/catalog",
        params={
            "include_unpriced": False,
            "min_price": 400,
            "max_price": 900,
            "min_ram_gb": 16,
            "min_storage_gb": 512,
            "min_display_in": 14,
            "min_rating": 4.0,
            "sort_by": "price_asc",
            "page": 1,
            "page_size": 12,
        },
    )
    assert filtered.status_code == 200
    f_data = filtered.json()
    assert f_data["total"] > 0
    prices = [item["price"] for item in f_data["items"]]
    assert all(p is not None and 400 <= p <= 900 for p in prices)
    assert prices == sorted(prices)

    # FTS5 / regex metacharacters must never 500
    tricky = client.get(
        "/api/catalog",
        params={"q": '15.6" (Intel) [i7] * OR AND -- ;'},
    )
    assert tricky.status_code == 200


def test_catalog_pagination_and_validation_boundaries(client: TestClient) -> None:
    for bad_query in (
        "/api/catalog?page=0",
        "/api/catalog?page=-1",
        "/api/catalog?page_size=0",
        "/api/catalog?page_size=500",
        "/api/catalog?min_price=-100",
        "/api/catalog?min_rating=5.5",
        "/api/catalog?sort_by=invalid_sort",
        "/api/catalog?min_price=inf",
        "/api/catalog?max_price=inf",
        "/api/catalog?min_rating=inf",
        "/api/catalog?min_display_in=inf",
        "/api/catalog?max_price=nan",
        "/api/catalog?min_price=-inf",
    ):
        resp = client.get(bad_query)
        assert resp.status_code == 422, f"Expected 422 for {bad_query}, got {resp.status_code}"

    empty_page = client.get("/api/catalog", params={"page": 999999, "page_size": 24})
    assert empty_page.status_code == 200
    assert empty_page.json()["items"] == []
    assert empty_page.json()["total"] == 32945

    inverted = client.get(
        "/api/catalog",
        params={"min_price": 1500, "max_price": 500, "include_unpriced": False},
    )
    assert inverted.status_code == 200
    assert inverted.json()["items"] == []
    assert inverted.json()["total"] == 0


def test_catalog_detail_rich_unpriced_case_variant_and_absa_reviews(
    client: TestClient,
) -> None:
    res = client.get("/api/catalog/B0C2ZMJW53")
    assert res.status_code == 200
    data = res.json()
    product = data["product"]
    assert product["parent_asin"] == "B0C2ZMJW53"
    assert product["store"] == "Acer"
    assert 400 <= product["price"] <= 500
    assert isinstance(product["images"], list) and len(product["images"]) > 0
    assert all(isinstance(url, str) for url in product["images"])
    for feat in product["features"]:
        assert not re.search(r"&amp;|&lt;|&gt;", feat)

    assert data["reviews_total"] >= 1000
    assert len(data["reviews"]) > 0
    assert len(data["absa_summary"]) > 0
    first_summary = data["absa_summary"][0]
    assert "aspect" in first_summary
    assert "total" in first_summary
    assert any(len(r["absa"]) > 0 for r in data["reviews"])
    sample_tag = next(r["absa"][0] for r in data["reviews"] if r["absa"])
    assert "aspect" in sample_tag and "sentiment" in sample_tag

    unpriced = client.get("/api/catalog/B08PQDHNG3")
    assert unpriced.status_code == 200
    assert unpriced.json()["product"]["price"] is None

    case_var = client.get("/api/catalog/B015XEXP2C")
    assert case_var.status_code == 200
    assert len(case_var.json()["product"]["details"]) > 0

    nested = client.get("/api/catalog/B0BYBG1PPD")
    assert nested.status_code == 200
    assert "Best Sellers Rank" in nested.json()["product"]["details"]


def test_catalog_detail_unknown_404(client: TestClient) -> None:
    res = client.get("/api/catalog/INVALID_ASIN_000")
    assert res.status_code == 404


def test_session_lifecycle_and_404_422_boundaries(client: TestClient) -> None:
    created = client.post("/api/sessions", json={})
    assert created.status_code == 201
    sess = created.json()
    sid = sess["session_id"]
    assert sid
    assert sess["active_model"]["provider"] == "ollama"
    assert sess["active_model"]["model"] == "llama3:latest"
    assert sess["turns"] == []
    assert sess["created_at"]

    loaded = client.get(f"/api/sessions/{sid}")
    assert loaded.status_code == 200
    assert loaded.json()["session_id"] == sid

    assert client.get("/api/sessions/nonexistent-id").status_code == 404
    assert (
        client.patch(
            "/api/sessions/nonexistent-id/model",
            json={"provider": "ollama", "model": "llama3:latest"},
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/sessions/nonexistent-id/turns",
            json={"message": "16GB RAM laptop"},
        ).status_code
        == 404
    )

    assert (
        client.patch(
            f"/api/sessions/{sid}/model",
            json={"provider": "unknown_provider", "model": "x"},
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"/api/sessions/{sid}/model",
            json={"provider": "ollama", "model": "   "},
        ).status_code
        == 422
    )
    assert (
        client.patch(
            f"/api/sessions/{sid}/model",
            json={
                "provider": "openai_compatible",
                "model": "gpt-test-1",
                "preset_id": "nonexistent-preset",
            },
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/sessions/{sid}/turns",
            json={"message": "   \t  "},
        ).status_code
        == 422
    )


def test_advisory_ask_clarification_and_multiturn_recommend(
    client: TestClient, llm_server: _MockLLMServer
) -> None:
    sess = client.post("/api/sessions", json={}).json()
    sid = sess["session_id"]

    # Turn 1: vague display query -> ASK_CLARIFICATION
    t1_res = client.post(
        f"/api/sessions/{sid}/turns",
        json={"message": "good gaming laptop screen"},
    )
    assert t1_res.status_code == 200
    t1 = t1_res.json()
    assert t1["turn_index"] == 1
    assert t1["decision"]["action"] == "ASK_CLARIFICATION"
    clarif = t1["decision"]["clarification"]
    assert clarif is not None
    assert "display" in clarif["attributes"]
    assert len(clarif["question"].strip()) > 0
    assert len(clarif["options"]) >= 2
    assert t1["assistant_response"]["generated_by_llm"] is True
    assert llm_server.ollama_calls[-1]["system"] == SYSTEM_PROMPT

    # Turn 2: follow-up on separate ram session verifying multi-turn clarification -> RECOMMEND
    sess2 = client.post("/api/sessions", json={}).json()
    sid2 = sess2["session_id"]
    m1 = client.post(
        f"/api/sessions/{sid2}/turns",
        json={"message": "good student laptop ram"},
    ).json()
    assert m1["decision"]["action"] == "ASK_CLARIFICATION"

    m2_res = client.post(
        f"/api/sessions/{sid2}/turns",
        json={
            "message": "at least 16 GB RAM and 512 GB SSD under $1000",
            "clarification_attribute": "ram",
        },
    )
    assert m2_res.status_code == 200
    m2 = m2_res.json()
    assert m2["turn_index"] == 2
    assert "16" in m2["enriched_query"]
    assert "1000" in m2["enriched_query"]
    assert m2["decision"]["action"] == "RECOMMEND"
    assert len(m2["decision"]["recommendations"]) >= 1
    rec = m2["decision"]["recommendations"][0]
    assert rec["score"] == rec["retrieval_score"]
    assert len(rec["citations"]) >= 1

    persisted = client.get(f"/api/sessions/{sid2}").json()
    assert len(persisted["turns"]) == 2
    assert persisted["turns"][1]["turn_index"] > persisted["turns"][0]["turn_index"]


def test_vietnamese_request_and_typed_new_search_have_independent_clarification(client: TestClient) -> None:
    session_id = client.post("/api/sessions", json={
        "provider": "openai_compatible",
        "preset_id": "unconfigured-gemini",
        "model": "gemini-2.5-flash",
    }).json()["session_id"]
    endpoint = f"/api/sessions/{session_id}/turns"

    first = client.post(endpoint, json={
        "message": "Tìm giúp tôi một chiếc laptop tốt, nhẹ để đi học",
        "response_language": "vi",
    }).json()
    assert first["decision"]["action"] == "ASK_CLARIFICATION"
    assert first["decision"]["clarification"]["attributes"] == ["weight_portability"]
    assert first["decision"]["clarification"]["question"] == "Bạn ưu tiên thế nào về trọng lượng?"
    assert first["assistant_response"]["generated_by_llm"] is False
    assert "trọng lượng" in first["assistant_response"]["text"]

    reply = client.post(endpoint, json={"message": "dưới 5 pound"}).json()
    assert reply["decision"]["action"] == "RECOMMEND"
    assert "under 5 pounds" in reply["enriched_query"]
    assert "Dựa trên" in reply["assistant_response"]["text"]

    typed = client.post(endpoint, json={
        "message": "Find me a good lightweight laptop",
        "response_language": "vi",
    }).json()
    assert typed["decision"]["action"] == "ASK_CLARIFICATION"
    assert typed["enriched_query"] == "Find me a good lightweight laptop"
    assert typed["turn_index"] == 3


def test_vietnamese_locale_is_forwarded_to_generation(client: TestClient, llm_server: _MockLLMServer) -> None:
    session_id = client.post("/api/sessions", json={
        "provider": "openai_compatible", "model": "gpt-test-1", "preset_id": "local-oa",
    }).json()["session_id"]
    response = client.post(f"/api/sessions/{session_id}/turns", json={
        "message": "Find me a good lightweight laptop for school",
        "response_language": "vi",
    })
    assert response.status_code == 200
    assert response.json()["assistant_response"]["generated_by_llm"] is True
    assert "Vietnamese" in llm_server.openai_calls[-1]["body"]["messages"][0]["content"]


def test_english_model_output_uses_vietnamese_fallback(client: TestClient) -> None:
    session_id = client.post("/api/sessions", json={
        "provider": "openai_compatible", "model": "gpt-test-2", "preset_id": "local-oa",
    }).json()["session_id"]
    response = client.post(f"/api/sessions/{session_id}/turns", json={
        "message": "Find me a good lightweight laptop for school",
        "response_language": "vi",
    })
    assert response.status_code == 200
    assistant = response.json()["assistant_response"]
    assert assistant["generated_by_llm"] is False
    assert assistant["text"].startswith("Bạn ưu tiên thế nào về trọng lượng?")
    assert assistant["prompt_tokens"] == 115


def test_advisory_direct_recommend_and_score_citations(client: TestClient) -> None:
    sid = client.post("/api/sessions", json={}).json()["session_id"]
    res = client.post(
        f"/api/sessions/{sid}/turns",
        json={"message": "16GB RAM 512GB SSD 15.6 inch laptop under $1200"},
    )
    assert res.status_code == 200
    turn = res.json()
    assert turn["decision"]["action"] == "RECOMMEND"
    recs = turn["decision"]["recommendations"]
    assert len(recs) >= 1
    for rec in recs:
        assert rec["parent_asin"]
        assert rec["title"]
        assert rec["score"] == rec["retrieval_score"]
        assert len(rec["citations"]) >= 1


def test_advisory_activate_evidence_agents_and_conflict_disclosure(
    client: TestClient, llm_server: _MockLLMServer
) -> None:
    sid = client.post("/api/sessions", json={}).json()["session_id"]
    res = client.post(
        f"/api/sessions/{sid}/turns",
        json={"message": "laptop with at least 16 GB RAM under $1000 battery experience"},
    )
    assert res.status_code == 200
    turn = res.json()
    actions_str = " ".join(turn["trace"]["actions_taken"])
    assert (
        "ACTIVATE_EVIDENCE_AGENTS" in actions_str
        or "ACTIVATE_REVIEW_ABSA_AGENT" in actions_str
        or turn["decision"]["action"] == "ACTIVATE_EVIDENCE_AGENTS"
    )
    assert turn["trace"]["spec_agent_calls"] + turn["trace"]["review_agent_calls"] >= 1
    assert len(turn["trace"]["evidence"]) >= 1
    ev = turn["trace"]["evidence"][0]
    assert ev.get("parent_asin")
    assert ev.get("sentence_text") or ev.get("quote") or ev.get("value") is not None

    # Conflict probe: real dataset experiential drift on B08H7Z96MJ (ABSTAIN_DISCLOSE)
    sid_c = client.post("/api/sessions", json={}).json()["session_id"]
    c_res = client.post(
        f"/api/sessions/{sid_c}/turns",
        json={"message": "Apple MacBook Pro MXK62LL battery experience"},
    )
    assert c_res.status_code == 200
    c_turn = c_res.json()
    assert c_turn["decision"]["action"] == "ABSTAIN_DISCLOSE"
    assert "DISCLOSE_CONFLICT" in c_turn["trace"]["actions_taken"]
    assert c_turn["trace"]["review_agent_calls"] >= 1
    assert len(c_turn["trace"]["conflicts"]) >= 1

    mac_conflict = next(
        (c for c in c_turn["trace"]["conflicts"] if c["parent_asin"] == "B08H7Z96MJ"),
        None,
    )
    assert mac_conflict is not None
    assert mac_conflict["kind"] == "EXPERIENTIAL_DRIFT"
    assert mac_conflict["attribute"] == "battery"
    assert 0.5 < mac_conflict["confidence"] <= 1.0
    assert mac_conflict["summary"].strip() and "10 hours" in mac_conflict["summary"]
    assert len(mac_conflict["evidence"]) >= 3

    assert any(
        r["parent_asin"] == "B08H7Z96MJ" and r["conflict_disclosure_required"] is True
        for r in c_turn["decision"]["recommendations"]
    )

    nlg_prompt = str(llm_server.ollama_calls[-1]["prompt"])
    assert "Detected conflicts:" in nlg_prompt
    assert "EXPERIENTIAL_DRIFT" in nlg_prompt
    assert "B08H7Z96MJ" in nlg_prompt

    # Fallback mode on same conflict query still discloses conflicts cleanly
    sid_fb = client.post("/api/sessions", json={}).json()["session_id"]
    fb_res = client.post(
        f"/api/sessions/{sid_fb}/turns",
        json={
            "message": "Apple MacBook Pro MXK62LL battery experience",
            "provider": "openai_compatible",
            "model": "fail-model",
            "preset_id": "failing-oa",
        },
    )
    assert fb_res.status_code == 200
    fb_turn = fb_res.json()
    assert fb_turn["decision"]["action"] == "ABSTAIN_DISCLOSE"
    assert fb_turn["assistant_response"]["generated_by_llm"] is False
    assert "Conflict notices:" in fb_turn["assistant_response"]["text"]
    assert "B08H7Z96MJ" in fb_turn["assistant_response"]["text"]


def test_advisory_abstain_disclose_and_corner_queries(client: TestClient) -> None:
    sid = client.post("/api/sessions", json={}).json()["session_id"]

    # Impossible constraints -> ABSTAIN_DISCLOSE
    t_imp = client.post(
        f"/api/sessions/{sid}/turns",
        json={"message": "laptop with at least 512 GB RAM under $10"},
    )
    assert t_imp.status_code == 200
    d_imp = t_imp.json()["decision"]
    assert d_imp["action"] == "ABSTAIN_DISCLOSE"
    assert d_imp["recommendations"] == []
    assert len(d_imp["limitations"]) >= 1

    # $0 budget boundary -> ABSTAIN_DISCLOSE
    sid_zero = client.post("/api/sessions", json={}).json()["session_id"]
    t_zero = client.post(
        f"/api/sessions/{sid_zero}/turns",
        json={"message": "laptop under $0"},
    )
    assert t_zero.status_code == 200
    assert t_zero.json()["decision"]["action"] == "ABSTAIN_DISCLOSE"
    assert t_zero.json()["decision"]["recommendations"] == []

    # Punctuation-only query (empty search_terms) -> structured ABSTAIN_DISCLOSE without 500
    sid_p = client.post("/api/sessions", json={}).json()["session_id"]
    t_punct = client.post(
        f"/api/sessions/{sid_p}/turns",
        json={"message": "??? !!! ..."},
    )
    assert t_punct.status_code == 200
    assert t_punct.json()["decision"]["action"] in {"ABSTAIN_DISCLOSE", "ASK_CLARIFICATION"}
    assert t_punct.json()["assistant_response"]["text"].strip()

    # Vietnamese Unicode query
    sid_vi = client.post("/api/sessions", json={}).json()["session_id"]
    t_vi = client.post(
        f"/api/sessions/{sid_vi}/turns",
        json={"message": "Laptop học tập 16GB RAM dưới $900"},
    )
    assert t_vi.status_code == 200
    assert t_vi.json()["user_message"] == "Laptop học tập 16GB RAM dưới $900"
    assert t_vi.json()["assistant_response"]["text"].strip()

    # Long query (>1500 chars)
    sid_long = client.post("/api/sessions", json={}).json()["session_id"]
    long_msg = "16GB RAM 512GB SSD 15.6 inch laptop under $1200 " + ("performance " * 140)
    assert len(long_msg) > 1500
    t_long = client.post(f"/api/sessions/{sid_long}/turns", json={"message": long_msg})
    assert t_long.status_code == 200
    assert t_long.json()["assistant_response"]["text"].strip()


def test_model_switching_pre_session_mid_session_and_per_turn(
    client: TestClient, llm_server: _MockLLMServer
) -> None:
    # Pre-session selection of OpenAI-compatible preset
    created = client.post(
        "/api/sessions",
        json={
            "provider": "openai_compatible",
            "model": "gpt-test-1",
            "preset_id": "local-oa",
        },
    )
    assert created.status_code == 201
    sess = created.json()
    sid = sess["session_id"]
    assert sess["active_model"]["provider"] == "openai_compatible"
    assert sess["active_model"]["model"] == "gpt-test-1"
    assert sess["active_model"]["preset_id"] == "local-oa"

    oa_before = len(llm_server.openai_calls)
    t1 = client.post(
        f"/api/sessions/{sid}/turns",
        json={"message": "16GB RAM 512GB SSD 15.6 inch laptop under $1200"},
    )
    assert t1.status_code == 200
    t1_json = t1.json()
    assert t1_json["active_model"]["provider"] == "openai_compatible"
    assert t1_json["active_model"]["model"] == "gpt-test-1"
    assert t1_json["assistant_response"]["generated_by_llm"] is True
    assert len(llm_server.openai_calls) == oa_before + 1
    assert llm_server.openai_calls[-1]["headers"]["Authorization"] == f"Bearer {TEST_SECRET_KEY}"
    assert llm_server.openai_calls[-1]["body"]["messages"][0]["content"] == SYSTEM_PROMPT
    assert llm_server.openai_calls[-1]["body"]["max_tokens"] == 384

    # Mid-session switch to Ollama model
    patched = client.patch(
        f"/api/sessions/{sid}/model",
        json={"provider": "ollama", "model": "qwen2.5:7b"},
    )
    assert patched.status_code == 200
    assert patched.json()["switched"] is True
    assert patched.json()["active_model"]["provider"] == "ollama"
    assert patched.json()["active_model"]["model"] == "qwen2.5:7b"

    ol_before = len(llm_server.ollama_calls)
    t2 = client.post(
        f"/api/sessions/{sid}/turns",
        json={"message": "prefer under $1000"},
    )
    assert t2.status_code == 200
    t2_json = t2.json()
    assert t2_json["active_model"]["provider"] == "ollama"
    assert t2_json["active_model"]["model"] == "qwen2.5:7b"
    assert t2_json["assistant_response"]["generated_by_llm"] is True
    assert len(llm_server.ollama_calls) == ol_before + 1
    assert llm_server.ollama_calls[-1]["model"] == "qwen2.5:7b"
    assert llm_server.ollama_calls[-1]["options"]["num_predict"] == 384

    # Per-turn inline model override back to OpenAI-compatible gpt-test-2
    t3 = client.post(
        f"/api/sessions/{sid}/turns",
        json={
            "message": "16GB RAM 512GB SSD 15.6 inch laptop under $1200",
            "provider": "openai_compatible",
            "model": "gpt-test-2",
            "preset_id": "local-oa",
        },
    )
    assert t3.status_code == 200
    t3_json = t3.json()
    assert t3_json["active_model"]["model"] == "gpt-test-2"
    assert t3_json["assistant_response"]["generated_by_llm"] is True

    persisted = client.get(f"/api/sessions/{sid}").json()
    assert len(persisted["turns"]) == 3
    assert persisted["turns"][0]["active_model"]["provider"] == "openai_compatible"
    assert persisted["turns"][1]["active_model"]["provider"] == "ollama"
    assert persisted["turns"][2]["active_model"]["model"] == "gpt-test-2"


def test_unconfigured_and_failing_llm_graceful_fallback_no_secret_leak(
    client: TestClient,
) -> None:
    sid = client.post("/api/sessions", json={}).json()["session_id"]

    # Switch to unconfigured preset -> 200, then turn falls back cleanly
    sw1 = client.patch(
        f"/api/sessions/{sid}/model",
        json={
            "provider": "openai_compatible",
            "model": "gemini-2.5-flash",
            "preset_id": "unconfigured-gemini",
        },
    )
    assert sw1.status_code == 200
    t1 = client.post(
        f"/api/sessions/{sid}/turns",
        json={"message": "16GB RAM 512GB SSD 15.6 inch laptop under $1200"},
    )
    assert t1.status_code == 200
    resp1 = t1.json()["assistant_response"]
    assert resp1["generated_by_llm"] is False
    assert resp1["fallback_reason"]
    assert resp1["text"].strip()

    # Switch to upstream HTTP 500 preset -> deterministic fallback + secret scrubbed
    sw2 = client.patch(
        f"/api/sessions/{sid}/model",
        json={
            "provider": "openai_compatible",
            "model": "fail-model",
            "preset_id": "failing-oa",
        },
    )
    assert sw2.status_code == 200
    t2 = client.post(
        f"/api/sessions/{sid}/turns",
        json={"message": "good gaming laptop screen"},
    )
    assert t2.status_code == 200
    resp2 = t2.json()["assistant_response"]
    assert resp2["generated_by_llm"] is False
    assert resp2["fallback_reason"]
    assert TEST_SECRET_KEY not in resp2["fallback_reason"]
    assert TEST_SECRET_KEY not in resp2["text"]
    assert resp2["text"].strip()

    # Switch to missing Ollama tag -> 200, then turn falls back cleanly
    sw3 = client.patch(
        f"/api/sessions/{sid}/model",
        json={"provider": "ollama", "model": "nonexistent-offline-model-tag-999"},
    )
    assert sw3.status_code == 200
    t3 = client.post(
        f"/api/sessions/{sid}/turns",
        json={"message": "acer aspire 3 14 inch display"},
    )
    assert t3.status_code == 200
    resp3 = t3.json()["assistant_response"]
    assert resp3["generated_by_llm"] is False
    assert resp3["fallback_reason"]
    assert resp3["text"].strip()


def test_cors_headers_for_frontend_origin(client: TestClient) -> None:
    res = client.options(
        "/api/health",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert res.status_code == 200
    assert res.headers.get("access-control-allow-origin") == "http://localhost:5173"


def test_unreachable_ollama_registry_and_fallback(tmp_path: Path) -> None:
    dead_port = _find_unused_port()
    dead_settings = Settings(
        project_root=PROJECT_ROOT,
        catalog_path=CATALOG_PATH,
        reviews_path=REVIEWS_PATH,
        absa_model_dir=ABSA_MODEL_DIR,
        review_index_path=tmp_path / "reviews_index.sqlite",
        ollama_host=f"http://127.0.0.1:{dead_port}",
        default_ollama_model="llama3:latest",
        ollama_timeout_seconds=1.5,
        ollama_bypass_proxy=True,
        openai_presets=(),
        default_provider="ollama",
    )
    registry = ModelRegistry(dead_settings, env={}, probe_timeout_seconds=0.5)
    reachable, models, err = registry.probe_ollama(force_refresh=True)
    assert reachable is False
    assert models == []
    assert err and "unreachable" in err.casefold()

    listing = registry.list_models(force_refresh=True)
    ollama_prov = next(p for p in listing.providers if p.id == "ollama")
    assert ollama_prov.available is False
    assert ollama_prov.models == []


def test_dotenv_loading_precedence_and_env_isolation(
    tmp_path: Path, api_settings: Settings
) -> None:
    dotenv_key = "AIzaDotenvOnlyGeminiKey123456"
    tmp_env = tmp_path / ".env"
    tmp_env.write_text(
        "\n".join(
            [
                f"GEMINI_API_KEY={dotenv_key}",
                f"REVIEW_INDEX_PATH={api_settings.review_index_path}",
            ]
        ),
        encoding="utf-8",
    )
    with _temp_environ(GEMINI_API_KEY=None, OPENAI_API_KEY=None, ANTHROPIC_API_KEY=None):
        # env=None loads .env via ModelRegistry and create_app
        loaded_settings = load_settings(PROJECT_ROOT, env_file=tmp_env, env=None)
        registry_from_dotenv = ModelRegistry(loaded_settings, env=None, env_file=tmp_env)
        oa_models = {
            (m.preset_id, m.id): m
            for p in registry_from_dotenv.list_models(force_refresh=False).providers
            if p.id == "openai_compatible"
            for m in p.models
        }
        assert {
            model_id for (preset_id, model_id), model in oa_models.items()
            if preset_id == "gemini" and model.configured
        } == {"gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-hydrogen"}
        assert not oa_models[("openai", "gpt-6-luna")].configured
        assert not oa_models[("anthropic", "claude-sonnet-5-5")].configured

        app = create_app(env=None, env_file=tmp_env)
        with TestClient(app) as tc:
            models_resp = tc.get("/api/models")
            assert models_resp.status_code == 200
            assert dotenv_key not in models_resp.text
            gemini_entries = [
                m
                for p in models_resp.json()["providers"]
                if p["id"] == "openai_compatible"
                for m in p["models"]
                if m["preset_id"] == "gemini"
            ]
            assert gemini_entries and all(m["configured"] is True for m in gemini_entries)

        # os.environ takes precedence over .env
        os_override_key = "AIzaOsEnvOverrideKey9876543"
        with _temp_environ(GEMINI_API_KEY=os_override_key):
            registry_override = ModelRegistry(loaded_settings, env=None, env_file=tmp_env)
            gemini_preset = next(p for p in loaded_settings.openai_presets if p.id == "gemini")
            assert gemini_preset.resolve_api_key(env=registry_override._env) == os_override_key

        # Explicit env={} isolates ModelRegistry from both os.environ and .env
        isolated_registry = ModelRegistry(loaded_settings, env={}, env_file=tmp_env)
        assert gemini_preset.is_configured(env=isolated_registry._env) is False


def test_remote_preset_without_key_creates_client_and_omits_auth(
    tmp_path: Path, llm_server: _MockLLMServer
) -> None:
    remote_preset = OpenAICompatPreset(
        id="remote-nokey",
        label="Remote No-Key",
        base_url="https://example.invalid/v1",
        models=("m1",),
        api_key_env="",
        requires_key=False,
    )
    remote_http_preset = OpenAICompatPreset(
        id="remote-nokey-http",
        label="Remote No-Key HTTP",
        base_url="http://remote-nokey.invalid/v1",
        models=("m1",),
        api_key_env="",
        requires_key=False,
    )
    local_nokey_preset = OpenAICompatPreset(
        id="local-nokey",
        label="Local No-Key",
        base_url=f"http://127.0.0.1:{llm_server.port}/v1/nokey",
        models=("m1",),
        api_key_env="",
        requires_key=False,
    )
    settings = Settings(
        project_root=PROJECT_ROOT,
        catalog_path=CATALOG_PATH,
        reviews_path=REVIEWS_PATH,
        absa_model_dir=ABSA_MODEL_DIR,
        review_index_path=tmp_path / "reviews_index.sqlite",
        ollama_host=f"http://127.0.0.1:{llm_server.port}",
        default_ollama_model="llama3:latest",
        ollama_timeout_seconds=5.0,
        ollama_bypass_proxy=True,
        openai_presets=(remote_preset, remote_http_preset, local_nokey_preset),
        default_provider="openai_compatible",
    )

    with _temp_environ(OPENAI_API_KEY=None):
        registry = ModelRegistry(settings, env={})
        client = registry.create_client(
            ActiveModelDTO(
                provider="openai_compatible",
                model="m1",
                preset_id="remote-nokey",
            )
        )
        assert isinstance(client, OpenAICompatibleClient)
        assert client._api_key == ""
        assert client._bypass_proxy is False
        assert client.endpoint == "https://example.invalid/v1/chat/completions"

        # Real urllib HTTP via local ThreadingHTTPServer proxy (exercises OpenAICompatibleClient.generate)
        captured_requests: list[dict[str, Any]] = []
        capture_lock = threading.Lock()

        class _ProxyCaptureHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw_body = self.rfile.read(length).decode("utf-8")
                body = json.loads(raw_body) if raw_body else {}
                headers_lower = {k.casefold(): v for k, v in self.headers.items()}
                with capture_lock:
                    captured_requests.append(
                        {"path": self.path, "headers": headers_lower, "body": body}
                    )
                resp_bytes = json.dumps(
                    {
                        "choices": [{"message": {"content": "Remote no-key response"}}],
                        "usage": {"prompt_tokens": 10, "completion_tokens": 5},
                    }
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(resp_bytes)))
                self.end_headers()
                self.wfile.write(resp_bytes)

        proxy_server = ThreadingHTTPServer(("127.0.0.1", 0), _ProxyCaptureHandler)
        proxy_port = proxy_server.server_address[1]
        proxy_thread = threading.Thread(target=proxy_server.serve_forever, daemon=True)
        proxy_thread.start()
        try:
            with _temp_environ(HTTP_PROXY=f"http://127.0.0.1:{proxy_port}", NO_PROXY=""):
                remote_http_client = registry.create_client(
                    ActiveModelDTO(
                        provider="openai_compatible",
                        model="m1",
                        preset_id="remote-nokey-http",
                    )
                )
                assert isinstance(remote_http_client, OpenAICompatibleClient)
                assert remote_http_client._api_key == ""
                assert remote_http_client._bypass_proxy is False
                assert remote_http_client.endpoint == "http://remote-nokey.invalid/v1/chat/completions"

                gen = remote_http_client.generate("hello", system="sys")
                assert gen.text == "Remote no-key response"
                assert len(captured_requests) == 1
                assert captured_requests[0]["path"] == "http://remote-nokey.invalid/v1/chat/completions"
                assert "authorization" not in captured_requests[0]["headers"]
        finally:
            proxy_server.shutdown()
            proxy_server.server_close()
            proxy_thread.join(timeout=5.0)

        # Also verify direct local no-key path against llm_server
        nokey_before = len(llm_server.nokey_openai_calls)
        local_client = registry.create_client(
            ActiveModelDTO(
                provider="openai_compatible",
                model="m1",
                preset_id="local-nokey",
            )
        )
        assert isinstance(local_client, OpenAICompatibleClient)
        assert local_client._api_key == ""
        assert local_client._bypass_proxy is True
        gen_local = local_client.generate("hello local", system="sys")
        assert gen_local.text == "Local no-key response"
        assert len(llm_server.nokey_openai_calls) == nokey_before + 1
        assert "authorization" not in llm_server.nokey_openai_calls[-1]["headers"]


def test_per_turn_cross_preset_and_preset_only_overrides(
    client: TestClient,
) -> None:
    # Start on local-oa (gpt-test-1), then override with model-only across presets
    sess_oa = client.post(
        "/api/sessions",
        json={
            "provider": "openai_compatible",
            "model": "gpt-test-1",
            "preset_id": "local-oa",
        },
    ).json()
    sid_oa = sess_oa["session_id"]

    t_cross_with_prov = client.post(
        f"/api/sessions/{sid_oa}/turns",
        json={
            "message": "good gaming laptop screen",
            "provider": "openai_compatible",
            "model": "fail-model",
        },
    )
    assert t_cross_with_prov.status_code == 200
    assert t_cross_with_prov.json()["active_model"]["preset_id"] == "failing-oa"
    assert t_cross_with_prov.json()["active_model"]["model"] == "fail-model"
    assert t_cross_with_prov.json()["assistant_response"]["generated_by_llm"] is False

    # Reset back to local-oa, then override with model-only (no provider, no preset_id)
    client.patch(
        f"/api/sessions/{sid_oa}/model",
        json={"provider": "openai_compatible", "model": "gpt-test-1", "preset_id": "local-oa"},
    )
    t_cross_model_only = client.post(
        f"/api/sessions/{sid_oa}/turns",
        json={"message": "good gaming laptop screen", "model": "fail-model"},
    )
    assert t_cross_model_only.status_code == 200
    assert t_cross_model_only.json()["active_model"]["preset_id"] == "failing-oa"
    assert t_cross_model_only.json()["active_model"]["model"] == "fail-model"
    assert t_cross_model_only.json()["assistant_response"]["generated_by_llm"] is False

    # preset_id-only override from local-oa -> picks failing-oa's fail-model
    client.patch(
        f"/api/sessions/{sid_oa}/model",
        json={"provider": "openai_compatible", "model": "gpt-test-1", "preset_id": "local-oa"},
    )
    t_preset_from_oa = client.post(
        f"/api/sessions/{sid_oa}/turns",
        json={"message": "good gaming laptop screen", "preset_id": "failing-oa"},
    )
    assert t_preset_from_oa.status_code == 200
    assert t_preset_from_oa.json()["active_model"]["provider"] == "openai_compatible"
    assert t_preset_from_oa.json()["active_model"]["preset_id"] == "failing-oa"
    assert t_preset_from_oa.json()["active_model"]["model"] == "fail-model"

    # preset_id-only override from ollama -> picks failing-oa's fail-model and local-oa's gpt-test-1
    sid_ol = client.post("/api/sessions", json={}).json()["session_id"]
    t_preset_from_ol = client.post(
        f"/api/sessions/{sid_ol}/turns",
        json={"message": "good gaming laptop screen", "preset_id": "failing-oa"},
    )
    assert t_preset_from_ol.status_code == 200
    assert t_preset_from_ol.json()["active_model"]["provider"] == "openai_compatible"
    assert t_preset_from_ol.json()["active_model"]["preset_id"] == "failing-oa"
    assert t_preset_from_ol.json()["active_model"]["model"] == "fail-model"

    sid_ol2 = client.post("/api/sessions", json={}).json()["session_id"]
    t_preset_local_from_ol = client.post(
        f"/api/sessions/{sid_ol2}/turns",
        json={
            "message": "16GB RAM 512GB SSD 15.6 inch laptop under $1200",
            "preset_id": "local-oa",
        },
    )
    assert t_preset_local_from_ol.status_code == 200
    assert t_preset_local_from_ol.json()["active_model"]["provider"] == "openai_compatible"
    assert t_preset_local_from_ol.json()["active_model"]["preset_id"] == "local-oa"
    assert t_preset_local_from_ol.json()["active_model"]["model"] == "gpt-test-1"
    assert t_preset_local_from_ol.json()["assistant_response"]["generated_by_llm"] is True

    # Invalid combination: provider="ollama" with preset_id -> 422
    t_invalid = client.post(
        f"/api/sessions/{sid_ol2}/turns",
        json={
            "message": "good gaming laptop screen",
            "provider": "ollama",
            "preset_id": "local-oa",
        },
    )
    assert t_invalid.status_code == 422


def test_scrub_secrets_redacts_base64_bearer_tokens() -> None:
    assert scrub_secrets("Error auth Bearer abcDEF+123/456==") == "Error auth [REDACTED]"
