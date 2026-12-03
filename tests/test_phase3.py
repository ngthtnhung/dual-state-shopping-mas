from __future__ import annotations

import argparse
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.phase2.query_analyzer import QueryAnalyzer
from scripts.phase2.types import CandidateProfile, CatalogState
from scripts.phase3.benchmark import (
    ABLATIONS,
    ALL_SYSTEMS,
    BASELINES,
    IndexedReviewAgent,
    BaselineRun,
    _build_generation_client,
    _ensure_absa_dependencies,
    _expected_behavior,
    _prepare_cases,
    _plan_retrieval_tools,
    _resolve_systems,
    _route_baseline,
)
from scripts.phase3.ollama_client import Generation, OllamaClient
from scripts.phase3.openai_compatible_client import OpenAICompatibleClient
from scripts.phase3.simulated_users import ReviewGroundedUserSimulator


class Phase3Tests(unittest.TestCase):
    def test_only_local_ollama_hosts_are_allowed(self) -> None:
        with self.assertRaisesRegex(ValueError, "this machine"):
            OllamaClient(host="https://ollama.example")

    def test_missing_setfit_dependency_gives_active_interpreter_install_command(self) -> None:
        def find_spec(module: str) -> object | None:
            return None if module == "setfit" else object()

        with patch("scripts.phase3.benchmark.importlib.util.find_spec", side_effect=find_spec):
            with self.assertRaisesRegex(RuntimeError, "pip install -r requirements.txt"):
                _ensure_absa_dependencies()

    def test_catalog_index_is_closed_when_case_preparation_fails(self) -> None:
        class FakeProfiler:
            closed = False

            def __init__(self, *args: object, **kwargs: object) -> None:
                pass

            def prepare(self) -> None:
                return None

            def close(self) -> None:
                self.closed = True

        fake_profiler = FakeProfiler()
        with (
            patch("scripts.phase3.benchmark._read_queries", return_value=[]),
            patch("scripts.phase3.benchmark._select_sample", return_value=[]),
            patch("scripts.phase3.benchmark.CatalogProfiler", return_value=fake_profiler),
            patch(
                "scripts.phase3.benchmark._split_calibration_evaluation",
                side_effect=ValueError("test failure"),
            ),
        ):
            with self.assertRaisesRegex(ValueError, "test failure"):
                _prepare_cases(
                    queries_path=Path("queries.jsonl"),
                    catalog_path=Path("catalog.jsonl"),
                    sample_size=4,
                    seed=42,
                    top_k=10,
                )
        self.assertTrue(fake_profiler.closed)

    def test_local_ollama_generation_returns_text_tokens_and_latency(self) -> None:
        response_body = json.dumps(
            {
                "response": "A grounded answer.",
                "prompt_eval_count": 12,
                "eval_count": 5,
            }
        ).encode()

        class FakeResponse:
            def __enter__(self) -> FakeResponse:
                return self

            def __exit__(self, *args: object) -> None:
                return None

            def read(self) -> bytes:
                return response_body

        client = OllamaClient()
        with patch("scripts.phase3.ollama_client.urlopen", return_value=FakeResponse()):
            result = client.generate("prompt", system="system")
        self.assertEqual(result.text, "A grounded answer.")
        self.assertEqual(result.prompt_tokens, 12)
        self.assertEqual(result.output_tokens, 5)
        self.assertGreaterEqual(result.elapsed_seconds, 0)

    def test_react_tool_plan_requires_catalog_search(self) -> None:
        class FakeClient:
            def generate(self, prompt: str, *, system: str, format_json: bool) -> Generation:
                self.assert_format = format_json
                return Generation(
                    '{"tools":["catalog_search","review_search"],"reason":"Check battery experience."}',
                    10,
                    8,
                    0.1,
                )

        fake = FakeClient()
        plan, generation = _plan_retrieval_tools(fake, "laptop with good battery")
        self.assertTrue(fake.assert_format)
        self.assertEqual(plan["tools"], ["catalog_search", "review_search"])
        self.assertEqual(generation.output_tokens, 8)

        class InvalidClient:
            def generate(self, prompt: str, *, system: str, format_json: bool) -> Generation:
                return Generation('{"tools":["review_search"],"reason":"Reviews"}', 1, 1, 0.1)

        with self.assertRaisesRegex(RuntimeError, "must select catalog_search"):
            _plan_retrieval_tools(InvalidClient(), "any request")

    def test_review_grounded_persona_has_cooperative_and_noncooperative_paths(self) -> None:
        evidence = [
            {
                "aspect_category": "battery",
                "sentiment": "positive",
                "sentence_text": "The battery lasted through my workday.",
                "parent_asin": "P1",
                "asin": "V1",
                "source": "amazon_reviews_2023",
            }
        ]
        simulator = ReviewGroundedUserSimulator(evidence, seed=3)
        cooperative = simulator.create(
            "q-coop", ["battery"], [{"word": "good", "start index": 0}]
        )
        cooperative = type(cooperative)(
            cooperative.profile_id,
            cooperative.ambiguity_profile,
            "cooperative",
            cooperative.preferences,
        )
        reply = simulator.respond(cooperative, ["battery"])
        self.assertTrue(reply["responded"])
        self.assertIn("positive", reply["answer"])
        self.assertEqual(reply["supporting_reviews"][0]["parent_asin"], "P1")

        noncooperative = type(cooperative)(
            cooperative.profile_id,
            cooperative.ambiguity_profile,
            "non_cooperative",
            cooperative.preferences,
        )
        declined = simulator.respond(noncooperative, ["battery"])
        self.assertFalse(declined["responded"])

    def test_benchmark_defines_five_baselines_and_ours_uses_dual_state(self) -> None:
        self.assertEqual(len(BASELINES), 5)
        self.assertIsNone(_expected_behavior(None, BaselineRun("B1", None, 0, 0, 0)))
        query = QueryAnalyzer().analyze("good battery laptop")
        candidate = CandidateProfile(
            product={
                "parent_asin": "P1",
                "title": "Laptop",
                "details": {"Battery Life": "8 hours"},
            },
            specs={"battery": "8 hours"},
            spec_evidence=[
                {
                    "kind": "specification",
                    "attribute": "battery",
                    "source": "metadata.details.Battery Life",
                    "quote": "8 hours",
                    "parent_asin": "P1",
                }
            ],
            retrieval_score=1.0,
        )
        catalog = CatalogState(
            [candidate],
            1,
            {"battery": 1.0},
            {"battery": 0.8},
        )
        review_agent = IndexedReviewAgent([], 0)
        run = _route_baseline(
            "Ours_dual_conditioned_mas", query, catalog, review_agent
        )
        self.assertIsNotNone(run.decision)
        self.assertEqual(run.decision.action, "ASK_CLARIFICATION")

    def test_matched_ablation_variants_toggle_single_components(self) -> None:
        self.assertEqual(len(ABLATIONS), 3)
        # 1. Ours_wo_catalog_gate asks clarification even when catalog coverage/entropy is 0 (S4)
        vague_query = QueryAnalyzer().analyze("good battery laptop")
        candidate_missing = CandidateProfile(
            product={"parent_asin": "P1", "title": "Laptop", "details": {}},
            specs={},
            spec_evidence=[],
            retrieval_score=1.0,
        )
        low_coverage_catalog = CatalogState(
            [candidate_missing], 1, {"battery": 0.0}, {"battery": 0.0}
        )
        empty_reviews = IndexedReviewAgent([], 0)
        ours_s4 = _route_baseline(
            "Ours_dual_conditioned_mas", vague_query, low_coverage_catalog, empty_reviews
        )
        wo_gate_s4 = _route_baseline(
            "Ours_wo_catalog_gate", vague_query, low_coverage_catalog, empty_reviews
        )
        self.assertEqual(ours_s4.decision.action, "ABSTAIN_DISCLOSE")
        self.assertEqual(wo_gate_s4.decision.action, "ASK_CLARIFICATION")

        # 2. Ours_wo_early_exit activates spec + review agents even when S1 metadata is complete
        clear_query = QueryAnalyzer().analyze("laptop with 16 GB RAM under $1000")
        candidate_full = CandidateProfile(
            product={
                "parent_asin": "P2",
                "title": "Laptop 16GB",
                "details": {"RAM": "16 GB", "Battery Life": "10 hours"},
                "price": 899.0,
            },
            specs={"ram": 16.0, "price": 899.0, "battery": 10.0},
            spec_evidence=[
                {
                    "kind": "specification",
                    "attribute": "ram",
                    "source": "metadata.details.RAM",
                    "quote": "16 GB",
                    "parent_asin": "P2",
                },
                {
                    "kind": "specification",
                    "attribute": "price",
                    "source": "metadata.price",
                    "quote": "$899.00",
                    "parent_asin": "P2",
                },
            ],
            retrieval_score=1.0,
        )
        full_catalog = CatalogState(
            [candidate_full], 1, {"ram": 1.0, "price": 1.0}, {"ram": 0.0, "price": 0.0}
        )
        ours_s1 = _route_baseline(
            "Ours_dual_conditioned_mas", clear_query, full_catalog, empty_reviews
        )
        wo_early_s1 = _route_baseline(
            "Ours_wo_early_exit", clear_query, full_catalog, empty_reviews
        )
        self.assertEqual((ours_s1.spec_calls, ours_s1.review_calls), (0, 0))
        self.assertEqual((wo_early_s1.spec_calls, wo_early_s1.review_calls), (1, 1))

        # 3. Ours_wo_review_conflict skips review agent and conflict evaluation
        exp_query = QueryAnalyzer().analyze("laptop with reliable battery")
        neg_reviews = IndexedReviewAgent(
            [
                {
                    "kind": "review_absa",
                    "aspect_category": "battery",
                    "sentiment": "negative",
                    "sentence_text": "Battery dies in two hours.",
                    "parent_asin": "P2",
                    "asin": "V1",
                    "source": "amazon_reviews_2023",
                },
                {
                    "kind": "review_absa",
                    "aspect_category": "battery",
                    "sentiment": "negative",
                    "sentence_text": "Terrible battery endurance.",
                    "parent_asin": "P2",
                    "asin": "V2",
                    "source": "amazon_reviews_2023",
                },
                {
                    "kind": "review_absa",
                    "aspect_category": "battery",
                    "sentiment": "negative",
                    "sentence_text": "Battery drains much faster than advertised.",
                    "parent_asin": "P2",
                    "asin": "V3",
                    "source": "amazon_reviews_2023",
                },
            ],
            3,
        )
        battery_catalog = CatalogState(
            [candidate_full], 1, {"battery": 1.0}, {"battery": 0.0}
        )
        ours_conflict = _route_baseline(
            "Ours_dual_conditioned_mas", exp_query, battery_catalog, neg_reviews
        )
        wo_rev_conflict = _route_baseline(
            "Ours_wo_review_conflict", exp_query, battery_catalog, neg_reviews
        )
        self.assertEqual(ours_conflict.review_calls, 1)
        self.assertTrue(ours_conflict.decision.conflicts)
        self.assertEqual(wo_rev_conflict.review_calls, 0)
        self.assertEqual(wo_rev_conflict.decision.conflicts, [])

    def test_resolve_systems_supports_ablations_and_custom_subset(self) -> None:
        self.assertEqual(
            _resolve_systems(argparse.Namespace(include_ablations=False, systems=None)),
            list(BASELINES),
        )
        self.assertEqual(
            _resolve_systems(argparse.Namespace(include_ablations=True, systems=None)),
            list(ALL_SYSTEMS),
        )
        self.assertEqual(
            _resolve_systems(
                argparse.Namespace(
                    include_ablations=False,
                    systems="Ours_dual_conditioned_mas,Ours_wo_catalog_gate",
                )
            ),
            ["Ours_dual_conditioned_mas", "Ours_wo_catalog_gate"],
        )
        with self.assertRaisesRegex(ValueError, "Unknown system"):
            _resolve_systems(
                argparse.Namespace(include_ablations=False, systems="Invalid_System")
            )

    def test_openai_compatible_client_validates_key_and_parses_chat_completion(self) -> None:
        with patch.dict("os.environ", {}, clear=True):
            with self.assertRaisesRegex(ValueError, "API key is required"):
                OpenAICompatibleClient(
                    model="gpt-4o-mini", base_url="https://api.openai.com/v1"
                )
            # Local loopback endpoints (e.g. LM Studio / vLLM) do not require an API key
            local_client = OpenAICompatibleClient(
                model="local-model", base_url="http://localhost:8000/v1"
            )
            self.assertEqual(
                local_client.endpoint, "http://localhost:8000/v1/chat/completions"
            )

        captured_request: dict[str, object] = {}
        response_body = json.dumps(
            {
                "choices": [{"message": {"content": '{"tools":["catalog_search"],"reason":"ok"}'}}],
                "usage": {"prompt_tokens": 25, "completion_tokens": 11},
            }
        ).encode("utf-8")

        class FakeResponse:
            def __enter__(self) -> FakeResponse:
                return self

            def __exit__(self, *args: object) -> None:
                return None

            def read(self) -> bytes:
                return response_body

        def fake_urlopen(req: object, timeout: float) -> FakeResponse:
            captured_request["url"] = getattr(req, "full_url")
            captured_request["headers"] = dict(getattr(req, "headers"))
            captured_request["body"] = json.loads(getattr(req, "data").decode("utf-8"))
            return FakeResponse()

        client = OpenAICompatibleClient(
            model="gpt-4o-mini",
            base_url="https://openrouter.ai/api/v1",
            api_key="test-key-123",
        )
        with patch(
            "scripts.phase3.openai_compatible_client.urlopen", side_effect=fake_urlopen
        ):
            result = client.generate("hello", system="sys", format_json=True)

        self.assertEqual(
            captured_request["url"], "https://openrouter.ai/api/v1/chat/completions"
        )
        self.assertEqual(
            captured_request["body"]["response_format"], {"type": "json_object"}
        )
        self.assertEqual(result.text, '{"tools":["catalog_search"],"reason":"ok"}')
        self.assertEqual(result.prompt_tokens, 25)
        self.assertEqual(result.output_tokens, 11)

    def test_build_generation_client_supports_ollama_and_openai_compatible(self) -> None:
        ollama_client, ollama_meta = _build_generation_client(
            argparse.Namespace(
                provider="ollama",
                model="llama3:latest",
                ollama_host="http://localhost:11434",
                timeout=60.0,
            )
        )
        self.assertIsInstance(ollama_client, OllamaClient)
        self.assertEqual(ollama_meta["provider"], "ollama")

        oai_client, oai_meta = _build_generation_client(
            argparse.Namespace(
                provider="openai_compatible",
                model="gpt-4o-mini",
                api_base_url="https://api.openai.com/v1",
                api_key="sk-test",
                timeout=60.0,
                seed=42,
            )
        )
        self.assertIsInstance(oai_client, OpenAICompatibleClient)
        self.assertEqual(oai_meta["provider"], "openai_compatible")
        self.assertEqual(oai_meta["api_base_url"], "https://api.openai.com/v1")
        self.assertNotIn("api_key", oai_meta)


if __name__ == "__main__":
    unittest.main()
