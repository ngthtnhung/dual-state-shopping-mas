from __future__ import annotations

import re
from typing import Any

from scripts.phase1.text_utils import clean_html_text
from scripts.phase2.catalog_profiler import _numeric_spec
from scripts.phase2.conflict_evaluator import ConflictEvaluator
from scripts.phase2.decision_synthesizer import DecisionSynthesizer
from scripts.phase2.evidence_agents import SpecDescriptionAgent
from scripts.phase2.orchestrator import AdaptiveOrchestrator
from scripts.phase2.query_analyzer import QueryAnalyzer, SUPPORTED_ATTRIBUTES
from scripts.phase2.types import CatalogState, HardConstraint, RunTrace

from backend.app.core.catalog_service import CatalogService, sanitize_text
from backend.app.core.review_service import ReviewService

_PURE_VAGUE_MODIFIERS = (
    "not too",
    "a lot",
    "reasonable",
    "better",
    "enough",
    "great",
    "good",
    "best",
    "nice",
)

_VAGUE_ATTRIBUTE_ALIASES: dict[str, str] = {
    "affordable": "price",
    "cheap": "price",
    "fast": "performance",
    "powerful": "performance",
    "long": "battery",
    "lightweight": "weight_portability",
    "compact": "weight_portability",
    "small": "weight_portability",
    "light": "weight_portability",
    "sleek": "weight_portability",
}

_BARE_ATTRIBUTE_ALIASES: dict[str, tuple[str, ...]] = {
    "display": ("display", "screen", "monitor", "resolution"),
    "ram": ("ram", "memory"),
    "battery": ("battery life", "battery", "charge", "charging", "hours"),
    "weight_portability": ("portability", "portable", "weight", "weighs", "heavy"),
    "storage": ("hard drive", "hard disk", "storage", "ssd", "hdd", "emmc"),
    "price": ("price", "cost", "budget"),
}

_CLARIFICATION_DEFAULTS: dict[str, list[str]] = {
    "display": ["13.3 inch", "14 inch", "15.6 inch", "17 inch"],
    "ram": ["8 GB RAM", "16 GB RAM", "32 GB RAM"],
    "storage": ["256 GB SSD", "512 GB SSD", "1 TB SSD"],
    "battery": [
        "at least 6 hours battery life",
        "at least 8 hours battery life",
        "at least 10 hours battery life",
    ],
    "weight_portability": ["under 3 pounds", "under 4 pounds", "under 5 pounds"],
    "price": ["under $500", "under $1000", "under $1500"],
}

_OP_PREFIX = (
    r"(?:\b(?:at\s+least|minimum|min|no\s+less\s+than|over|above|"
    r"at\s+most|maximum|max|no\s+more\s+than|under|below|less\s+than|up\s+to)\b\s*)?"
)


def _extract_turn_message(turn: dict[str, Any]) -> str:
    for key in ("user_message", "content", "text", "message"):
        val = turn.get(key)
        if isinstance(val, str):
            return val
    return ""


def _normalize_clarification_reply(message: str, attribute: str | None) -> str:
    text = message.strip()
    if not text or not attribute:
        return text

    attr = attribute.strip().casefold()
    if attr == "ram":
        if re.match(r"^\s*(?:at\s+least\s+|min(?:imum)?\s+)?\d+(?:\.\d+)?\s*(?:gb|tb)\s*$", text, re.I):
            return f"{text} RAM"
        if re.match(r"^\s*(?:at\s+least\s+|min(?:imum)?\s+)?\d+(?:\.\d+)?\s*$", text, re.I):
            return f"{text} GB RAM"
    elif attr == "storage":
        if re.search(r"\b\d+(?:\.\d+)?\s*(?:gb|tb)\b", text, re.I) and not re.search(
            r"\b(?:ssd|hdd|emmc|storage|hard\s*drive|hard\s*disk)\b", text, re.I
        ):
            return f"{text} SSD"
        if re.match(r"^\s*(?:at\s+least\s+|min(?:imum)?\s+)?\d+(?:\.\d+)?\s*$", text, re.I):
            return f"{text} GB SSD"
    elif attr == "battery":
        if re.search(r"\b\d+(?:\.\d+)?\s*(?:hours?|hrs?)\b", text, re.I) and not re.search(
            r"\b(?:life|runtime|battery)\b", text, re.I
        ):
            return f"{text} battery life"
        if re.match(r"^\s*(?:at\s+least\s+|min(?:imum)?\s+)?\d+(?:\.\d+)?\s*$", text, re.I):
            return f"{text} hours battery life"
    elif attr == "price":
        if re.search(r"\d", text) and "$" not in text:
            return re.sub(r"(\d+(?:,\d{3})*(?:\.\d{1,2})?)", r"$\1", text, count=1)
    elif attr == "display":
        if re.match(r"^\s*\d+(?:\.\d+)?\s*$", text):
            return f"{text} inch"
    elif attr == "weight_portability":
        if re.match(
            r"^\s*(?:under\s+|below\s+|less\s+than\s+|up\s+to\s+)?\d+(?:\.\d+)?\s*$",
            text,
            re.I,
        ):
            return f"{text} pounds"
    return text


def _strip_constraint(text: str, constraint: HardConstraint) -> str:
    pattern = re.compile(_OP_PREFIX + re.escape(constraint.source_text), re.I)
    return pattern.sub(" ", text)


def _strip_term(text: str, term: str) -> str:
    pattern = re.compile(rf"(?<!\w){re.escape(term)}(?!\w)", re.I)
    return pattern.sub(" ", text)


def build_enriched_query(turns: list[dict[str, Any]]) -> str:
    """Combine multi-turn user inputs into an enriched query without losing or conflicting constraints."""
    if not turns:
        raise ValueError("turns must not be empty")

    analyzer = QueryAnalyzer()
    first_msg = _extract_turn_message(turns[0]).strip()
    if not first_msg:
        raise ValueError("First turn message must not be empty")
    if len(turns) == 1:
        return first_msg

    accumulated = first_msg
    for idx in range(1, len(turns)):
        prev_turn = turns[idx - 1]
        cur_turn = turns[idx]
        raw_cur = _extract_turn_message(cur_turn).strip()
        if not raw_cur:
            raise ValueError(f"Turn {idx} message must not be empty")

        clarif_attr = cur_turn.get("clarification_attribute")
        if not clarif_attr:
            prev_attrs = prev_turn.get("clarification_attributes")
            if isinstance(prev_attrs, (list, tuple)) and len(prev_attrs) == 1:
                clarif_attr = str(prev_attrs[0])

        latest_norm = _normalize_clarification_reply(raw_cur, clarif_attr)
        latest_state = analyzer.analyze(latest_norm)
        latest_constrained_attrs = {c.attribute for c in latest_state.hard_constraints}
        latest_targets = set(latest_state.target_attributes)

        prev_state = analyzer.analyze(accumulated)
        cleaned = accumulated

        for constraint in prev_state.hard_constraints:
            if constraint.attribute in latest_constrained_attrs:
                cleaned = _strip_constraint(cleaned, constraint)

        for modifier in _PURE_VAGUE_MODIFIERS:
            cleaned = _strip_term(cleaned, modifier)

        prev_clarif_attrs = set(prev_turn.get("clarification_attributes") or [])
        resolved_attrs = set(latest_constrained_attrs)
        if clarif_attr:
            clarif_attr_norm = str(clarif_attr).strip().casefold()
            if clarif_attr_norm in latest_constrained_attrs or clarif_attr_norm in latest_targets:
                resolved_attrs.add(clarif_attr_norm)
        for attr in prev_clarif_attrs:
            if attr in latest_targets:
                resolved_attrs.add(attr)

        stripped_attrs: set[str] = set()
        for term, attr in _VAGUE_ATTRIBUTE_ALIASES.items():
            if attr in resolved_attrs:
                if re.search(rf"(?<!\w){re.escape(term)}(?!\w)", cleaned, re.I):
                    cleaned = _strip_term(cleaned, term)
                    stripped_attrs.add(attr)

        for attr in resolved_attrs:
            for alias in _BARE_ATTRIBUTE_ALIASES.get(attr, ()):
                if re.search(rf"(?<!\w){re.escape(alias)}(?!\w)", cleaned, re.I):
                    cleaned = _strip_term(cleaned, alias)
                    stripped_attrs.add(attr)

        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        joined = f"{cleaned} {latest_norm}".strip() if cleaned else latest_norm

        if not QueryAnalyzer.search_terms(joined):
            if "price" in stripped_attrs or "price" in latest_constrained_attrs:
                joined = f"price {joined}".strip()
            elif "display" in stripped_attrs or "display" in latest_constrained_attrs:
                joined = f"{joined} display".strip()
            else:
                for attr, fallback_term in (
                    ("ram", "ram"),
                    ("storage", "storage"),
                    ("battery", "battery"),
                    ("weight_portability", "weight"),
                ):
                    if attr in stripped_attrs or attr in latest_constrained_attrs:
                        joined = f"{joined} {fallback_term}".strip()
                        break

        accumulated = re.sub(r"\s+", " ", joined).strip()

    return accumulated


def _clean_evidence_row(row: dict[str, Any]) -> dict[str, Any]:
    cleaned = dict(row)
    for key in ("sentence_text", "quote", "snippet", "review_title", "summary"):
        val = cleaned.get(key)
        if isinstance(val, str):
            cleaned[key] = clean_html_text(sanitize_text(val))
    return cleaned


class MasEngine:
    """In-process wrapper over AdaptiveOrchestrator and Phase 1-2 agents."""

    def __init__(
        self,
        catalog_service: CatalogService,
        review_service: ReviewService | None = None,
        *,
        query_analyzer: QueryAnalyzer | None = None,
        spec_agent: SpecDescriptionAgent | None = None,
        conflict_evaluator: ConflictEvaluator | None = None,
        decision_synthesizer: DecisionSynthesizer | None = None,
        ambiguity_threshold: float = 0.5,
        minimum_clarification_coverage: float = 0.5,
        minimum_catalog_entropy: float = 0.3,
    ) -> None:
        self.catalog_service = catalog_service
        self.review_service = review_service
        self.query_analyzer = query_analyzer or QueryAnalyzer()
        self.spec_agent = spec_agent or SpecDescriptionAgent()
        self.conflict_evaluator = conflict_evaluator or ConflictEvaluator()
        self.decision_synthesizer = decision_synthesizer or DecisionSynthesizer()
        self.ambiguity_threshold = ambiguity_threshold
        self.minimum_clarification_coverage = minimum_clarification_coverage
        self.minimum_catalog_entropy = minimum_catalog_entropy

    def run_turn(
        self,
        enriched_query: str,
        *,
        enable_review_agent: bool = True,
    ) -> RunTrace:
        query_state = self.query_analyzer.analyze(enriched_query)
        for constraint in query_state.hard_constraints:
            if constraint.attribute in query_state.uncertainty:
                query_state.uncertainty[constraint.attribute] = 0.0
        orchestrator = AdaptiveOrchestrator(
            self.catalog_service.profiler,
            query_analyzer=self.query_analyzer,
            spec_agent=self.spec_agent,
            review_agent=self.review_service if enable_review_agent else None,
            conflict_evaluator=self.conflict_evaluator,
            decision_synthesizer=self.decision_synthesizer,
            ambiguity_threshold=self.ambiguity_threshold,
            minimum_clarification_coverage=self.minimum_clarification_coverage,
            minimum_catalog_entropy=self.minimum_catalog_entropy,
        )

        terms = QueryAnalyzer.search_terms(query_state.text)
        if not terms:
            empty_catalog = CatalogState(
                candidates=[],
                preliminary_candidate_count=0,
                completeness={
                    attr: 0.0
                    for attr in SUPPORTED_ATTRIBUTES
                    if attr in query_state.target_attributes
                },
                entropy={
                    attr: 0.0
                    for attr in SUPPORTED_ATTRIBUTES
                    if attr in query_state.target_attributes
                },
            )
            trace = orchestrator.run_states(query_state, empty_catalog)
            guidance = (
                "No recognizable laptop keywords or specification terms were detected; "
                "include a brand, feature, or spec such as RAM, storage, screen size, "
                "battery life, or budget."
            )
            if guidance not in trace.decision.limitations:
                trace.decision.limitations.append(guidance)
            return trace

        catalog_state = self.catalog_service.retrieve_for_query(query_state)
        return orchestrator.run_states(query_state, catalog_state)

    def build_clarification_options(
        self,
        attributes: list[str],
        catalog_state: CatalogState,
    ) -> list[str]:
        if not attributes:
            return []
        primary = attributes[0]
        options: list[str] = []

        if primary == "display":
            vals = sorted(
                {
                    round(v, 1)
                    for c in catalog_state.candidates
                    if (v := _numeric_spec(c, "display")) is not None and 8.0 <= v <= 24.0
                }
            )
            options = [f"{v:g} inch" for v in vals[:4]]
        elif primary == "ram":
            vals = sorted(
                {
                    int(v)
                    for c in catalog_state.candidates
                    if (v := _numeric_spec(c, "ram")) is not None and v.is_integer() and 2 <= v <= 256
                }
            )
            options = [f"{v} GB RAM" for v in vals[:4]]
        elif primary == "storage":
            vals = sorted(
                {
                    int(v)
                    for c in catalog_state.candidates
                    if (v := _numeric_spec(c, "storage")) is not None and v.is_integer() and v >= 32
                }
            )
            for v in vals[:4]:
                if v >= 1024 and v % 1024 == 0:
                    options.append(f"{v // 1024} TB SSD")
                else:
                    options.append(f"{v} GB SSD")
        elif primary == "battery":
            vals = sorted(
                {
                    int(round(v))
                    for c in catalog_state.candidates
                    if (v := _numeric_spec(c, "battery")) is not None and 2 <= v <= 30
                }
            )
            options = [f"at least {v} hours battery life" for v in vals[:4]]
        elif primary == "weight_portability":
            vals_lb = sorted(
                {
                    max(2, int(round(v / 453.59237)))
                    for c in catalog_state.candidates
                    if (v := _numeric_spec(c, "weight_portability")) is not None and 400 <= v <= 6000
                }
            )
            options = [f"under {v} pounds" for v in vals_lb[:4]]
        elif primary == "price":
            prices = sorted(
                v
                for c in catalog_state.candidates
                if (v := _numeric_spec(c, "price")) is not None and v > 0
            )
            if len(prices) >= 3:
                buckets: list[int] = []
                for frac in (0.33, 0.66, 0.9):
                    raw_p = prices[min(len(prices) - 1, int(len(prices) * frac))]
                    rounded = max(200, int(((raw_p + 99) // 100) * 100))
                    if rounded not in buckets:
                        buckets.append(rounded)
                options = [f"under ${b}" for b in buckets[:4]]

        if len(options) < 2:
            defaults = _CLARIFICATION_DEFAULTS.get(primary, [])
            for d in defaults:
                if d not in options:
                    options.append(d)
                if len(options) >= 4:
                    break
        return options[:4]

    def serialize_trace(self, trace: RunTrace) -> dict[str, Any]:
        clarification_out: dict[str, Any] | None = None
        if trace.decision.clarification is not None:
            clarif_attrs = list(trace.decision.clarification.get("attributes") or [])
            clarification_out = {
                "attributes": clarif_attrs,
                "question": str(trace.decision.clarification.get("question") or ""),
                "probe_waste_prevented": bool(
                    trace.decision.clarification.get("probe_waste_prevented", False)
                ),
                "options": self.build_clarification_options(clarif_attrs, trace.catalog_state),
            }

        recommendations_out: list[dict[str, Any]] = []
        for rec in trace.decision.recommendations:
            parent_asin = str(rec.get("parent_asin") or "")
            card = self.catalog_service.get_card(parent_asin) if parent_asin and self.catalog_service.ready else None
            recommendations_out.append(
                {
                    "parent_asin": parent_asin,
                    "title": clean_html_text(sanitize_text(str(rec.get("title") or ""))),
                    "store": card.store if card is not None else None,
                    "primary_image": card.primary_image if card is not None else None,
                    "price": rec.get("price"),
                    "average_rating": rec.get("average_rating"),
                    "specs": dict(rec.get("specs") or {}),
                    "retrieval_score": rec.get("retrieval_score"),
                    "citations": [_clean_evidence_row(c) for c in (rec.get("citations") or [])],
                    "conflict_disclosure_required": bool(
                        rec.get("conflict_disclosure_required", False)
                    ),
                }
            )

        conflicts_out = [
            {
                "kind": conflict.kind,
                "parent_asin": conflict.parent_asin,
                "attribute": conflict.attribute,
                "summary": clean_html_text(sanitize_text(conflict.summary)),
                "confidence": conflict.confidence,
                "evidence": [_clean_evidence_row(ev) for ev in conflict.evidence],
            }
            for conflict in trace.conflicts
        ]

        return {
            "decision": {
                "action": trace.decision.action,
                "rationale": list(trace.decision.rationale),
                "limitations": list(trace.decision.limitations),
                "clarification": clarification_out,
                "recommendations": recommendations_out,
            },
            "trace": {
                "actions_taken": list(trace.actions_taken),
                "spec_agent_calls": trace.spec_agent_calls,
                "review_agent_calls": trace.review_agent_calls,
                "review_source_records_scanned": trace.review_source_records_scanned,
                "query_state": {
                    "text": trace.query_state.text,
                    "hard_constraints": [
                        {
                            "attribute": c.attribute,
                            "operator": c.operator,
                            "value": c.value,
                            "unit": c.unit,
                            "source_text": c.source_text,
                        }
                        for c in trace.query_state.hard_constraints
                    ],
                    "target_attributes": list(trace.query_state.target_attributes),
                    "uncertainty": dict(trace.query_state.uncertainty),
                    "vague_terms": list(trace.query_state.vague_terms),
                },
                "catalog_state": {
                    "preliminary_candidate_count": trace.catalog_state.preliminary_candidate_count,
                    "candidate_count": len(trace.catalog_state.candidates),
                    "completeness": dict(trace.catalog_state.completeness),
                    "entropy": dict(trace.catalog_state.entropy),
                },
                "evidence": [_clean_evidence_row(ev) for ev in trace.evidence],
                "conflicts": conflicts_out,
            },
        }
