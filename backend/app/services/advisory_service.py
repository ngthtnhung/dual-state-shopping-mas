from __future__ import annotations

import threading
import time
import uuid
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from backend.app.core.advisory_language import (
    ResponseLanguage,
    attribute_vi,
    contains_vietnamese,
    decision_text_vi,
    is_new_laptop_request,
    normalize_advisory_query,
)
from backend.app.core.mas_engine import MasEngine, build_enriched_query
from backend.app.schemas.advisory import (
    AssistantResponseDTO,
    CatalogStateDTO,
    CitationDTO,
    ClarificationDTO,
    ConflictDTO,
    DecisionDTO,
    EvidenceDTO,
    HardConstraintDTO,
    QueryStateDTO,
    RecommendationDTO,
    SessionDTO,
    TraceDTO,
    TurnDTO,
)
from backend.app.schemas.models import ActiveModelDTO, ModelSwitchResponseDTO
from backend.app.services.model_registry import ModelRegistry
from scripts.phase2.types import RunTrace
from scripts.phase3.benchmark import SYSTEM_PROMPT, _format_decision, _source_quote
from scripts.phase3.evidence_window import select_citations


class SessionNotFoundError(LookupError):
    """Raised when an advisory session_id does not exist."""


class SessionCapacityError(RuntimeError):
    """No idle session can be evicted to make room for another shopper."""


class SessionBusyError(RuntimeError):
    """Raised when another turn is already in flight on the same session."""


@dataclass
class _SessionRecord:
    session_id: str
    created_at: str
    active_model: ActiveModelDTO
    turns: list[TurnDTO] = field(default_factory=list)
    turn_inputs: list[dict[str, Any]] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)
    last_accessed_at: float = field(default_factory=time.monotonic)
    in_flight: bool = False


class AdvisoryService:
    """Thread-safe multi-turn advisory session manager with Phase 3 NLG & fallback."""

    def __init__(
        self,
        mas_engine: MasEngine,
        model_registry: ModelRegistry,
        *,
        max_sessions: int = 200,
        session_ttl_seconds: float = 3600.0,
    ) -> None:
        if max_sessions < 1:
            raise ValueError("max_sessions must be >= 1")
        if session_ttl_seconds <= 0:
            raise ValueError("session_ttl_seconds must be > 0")
        self.mas_engine = mas_engine
        self.model_registry = model_registry
        self.max_sessions = max_sessions
        self.session_ttl_seconds = session_ttl_seconds
        self._sessions: OrderedDict[str, _SessionRecord] = OrderedDict()
        self._store_lock = threading.RLock()

    def _purge_expired_locked(self, now: float) -> None:
        expired_ids = [
            sid
            for sid, rec in self._sessions.items()
            if not rec.in_flight and (now - rec.last_accessed_at) > self.session_ttl_seconds
        ]
        for sid in expired_ids:
            self._sessions.pop(sid, None)

    def _evict_overflow_locked(self) -> None:
        while len(self._sessions) >= self.max_sessions:
            victim = next(
                (sid for sid, rec in self._sessions.items() if not rec.in_flight),
                None,
            )
            if victim is None:
                raise SessionCapacityError("All advisory sessions are busy. Please retry shortly.")
            self._sessions.pop(victim, None)

    def _get_record(self, session_id: str) -> _SessionRecord:
        now = time.monotonic()
        with self._store_lock:
            self._purge_expired_locked(now)
            record = self._sessions.get(session_id)
            if record is not None:
                record.last_accessed_at = now
                self._sessions.move_to_end(session_id)
        if record is None:
            raise SessionNotFoundError(f"Advisory session {session_id!r} not found")
        return record

    @contextmanager
    def _reserve_turn(self, session_id: str) -> Iterator[_SessionRecord]:
        # Reserve atomically with lookup so LRU eviction cannot remove a starting turn.
        with self._store_lock:
            record = self._get_record(session_id)
            if record.in_flight:
                raise SessionBusyError("This session already has a turn in progress.")
            record.in_flight = True
        try:
            yield record
        finally:
            with self._store_lock:
                record.in_flight = False
                if self._sessions.get(session_id) is record:
                    record.last_accessed_at = time.monotonic()
                    self._sessions.move_to_end(session_id)

    def delete_session(self, session_id: str) -> None:
        with self._store_lock:
            removed = self._sessions.pop(session_id, None)
        if removed is None:
            raise SessionNotFoundError(f"Advisory session {session_id!r} not found")

    def create_session(
        self,
        *,
        provider: str | None = None,
        model: str | None = None,
        preset_id: str | None = None,
    ) -> SessionDTO:
        if provider is None and model is None and preset_id is None:
            active_model = self.model_registry.get_default_active_model()
        else:
            if provider is None:
                if preset_id is not None:
                    resolved_provider = "openai_compatible"
                else:
                    resolved_provider = self.model_registry.get_default_active_model().provider
            else:
                resolved_provider = provider

            resolved_preset = preset_id
            if model is None:
                if preset_id is not None:
                    matching = [
                        p for p in self.model_registry.settings.openai_presets if p.id == preset_id
                    ]
                    if not matching:
                        raise ValueError(f"Unknown OpenAI-compatible preset_id: {preset_id!r}")
                    resolved_model = matching[0].models[0]
                else:
                    default_for_provider = self.model_registry.get_default_model_for_provider(
                        resolved_provider
                    )
                    resolved_model = default_for_provider.model
                    resolved_preset = default_for_provider.preset_id
            else:
                resolved_model = model

            active_model, _ = self.model_registry.resolve_selection(
                resolved_provider,
                resolved_model,
                resolved_preset,
            )

        session_id = uuid.uuid4().hex
        created_at = datetime.now(timezone.utc).isoformat()
        now = time.monotonic()
        record = _SessionRecord(
            session_id=session_id,
            created_at=created_at,
            active_model=active_model,
            last_accessed_at=now,
        )
        with self._store_lock:
            self._purge_expired_locked(now)
            self._evict_overflow_locked()
            self._sessions[session_id] = record

        return SessionDTO(
            session_id=session_id,
            active_model=active_model,
            turns=[],
            created_at=created_at,
        )

    def get_session(self, session_id: str) -> SessionDTO:
        record = self._get_record(session_id)
        with record.lock:
            return SessionDTO(
                session_id=record.session_id,
                active_model=record.active_model.model_copy(),
                turns=list(record.turns),
                created_at=record.created_at,
            )

    def switch_model(
        self,
        session_id: str,
        *,
        provider: str,
        model: str,
        preset_id: str | None = None,
    ) -> ModelSwitchResponseDTO:
        record = self._get_record(session_id)
        active_model, _ = self.model_registry.resolve_selection(provider, model, preset_id)
        with record.lock:
            record.active_model = active_model
        return ModelSwitchResponseDTO(
            session_id=record.session_id,
            active_model=active_model,
            switched=True,
        )

    def _resolve_override_model(
        self,
        current: ActiveModelDTO,
        *,
        provider: str | None,
        model: str | None,
        preset_id: str | None,
    ) -> ActiveModelDTO:
        if provider is None and model is None and preset_id is None:
            return current.model_copy()

        target_provider = (
            provider
            if provider is not None
            else ("openai_compatible" if preset_id is not None else current.provider)
        )
        target_provider_norm = target_provider.strip().casefold()
        target_preset: str | None = preset_id

        if model is not None:
            target_model = model
            if (
                target_preset is None
                and target_provider_norm == "openai_compatible"
                and current.provider == "openai_compatible"
                and current.preset_id is not None
            ):
                active_preset = next(
                    (
                        p
                        for p in self.model_registry.settings.openai_presets
                        if p.id == current.preset_id
                    ),
                    None,
                )
                if active_preset is not None and target_model in active_preset.models:
                    target_preset = current.preset_id
        elif preset_id is not None:
            if target_provider_norm != "openai_compatible":
                target_model = current.model
            else:
                matching = [
                    p for p in self.model_registry.settings.openai_presets if p.id == preset_id
                ]
                if not matching:
                    raise ValueError(f"Unknown OpenAI-compatible preset_id: {preset_id!r}")
                if (
                    current.provider == "openai_compatible"
                    and current.preset_id == preset_id
                    and current.model in matching[0].models
                ):
                    target_model = current.model
                else:
                    target_model = matching[0].models[0]
        elif target_provider_norm == current.provider:
            target_model = current.model
            target_preset = current.preset_id if target_provider_norm == "openai_compatible" else None
        else:
            default_for_provider = self.model_registry.get_default_model_for_provider(target_provider)
            target_model = default_for_provider.model
            target_preset = default_for_provider.preset_id

        chosen_model, _ = self.model_registry.resolve_selection(
            target_provider, target_model, target_preset
        )
        return chosen_model

    def run_turn(
        self,
        session_id: str,
        *,
        message: str,
        clarification_attribute: str | None = None,
        response_language: ResponseLanguage | None = None,
        new_request: bool = False,
        provider: str | None = None,
        model: str | None = None,
        preset_id: str | None = None,
    ) -> TurnDTO:
        clean_msg = message.strip()
        if not clean_msg:
            raise ValueError("message must not be blank")

        with self._reserve_turn(session_id) as record:
            with record.lock:
                chosen_model = self._resolve_override_model(
                    record.active_model,
                    provider=provider,
                    model=model,
                    preset_id=preset_id,
                )
                if provider is not None or model is not None or preset_id is not None:
                    record.active_model = chosen_model

                query, is_vietnamese = normalize_advisory_query(clean_msg)
                previous = record.turns[-1] if record.turns else None
                awaiting_clarification = previous is not None and previous.decision.action == "ASK_CLARIFICATION"
                starts_new = new_request or (
                    previous is not None and not awaiting_clarification
                    and clarification_attribute is None and is_new_laptop_request(query)
                )
                history = [] if starts_new else [dict(item) for item in record.turn_inputs]
                locale: ResponseLanguage = response_language or (
                    previous.response_language if previous is not None and history else "en"
                )
                if is_vietnamese or (
                    clarification_attribute and awaiting_clarification and history
                    and previous is not None and previous.response_language == "vi"
                ):
                    locale = "vi"
                turn_input: dict[str, Any] = {
                    "user_message": query,
                    "clarification_attribute": None if starts_new else clarification_attribute,
                }
                candidate_inputs = [*history, turn_input]
                prior_turns = list(record.turns[-len(history):]) if history else []

            enriched_query = build_enriched_query(candidate_inputs)
            trace = self.mas_engine.run_turn(enriched_query, enable_review_agent=True)
            serialized = self.mas_engine.serialize_trace(trace)
            decision_dto, trace_dto = self._to_dtos(serialized, locale)

            assistant_response = self._generate_grounded_nlg(
                user_message=clean_msg,
                enriched_query=enriched_query,
                trace=trace,
                decision_dto=decision_dto,
                trace_dto=trace_dto,
                active_model=chosen_model,
                prior_turns=prior_turns,
                response_language=locale,
            )

            if trace.decision.clarification is not None:
                clarif_attrs = list(trace.decision.clarification.get("attributes") or [])
                if clarif_attrs:
                    turn_input["clarification_attributes"] = clarif_attrs

            with record.lock:
                turn_index = len(record.turns) + 1
                turn_dto = TurnDTO(
                    turn_index=turn_index,
                    user_message=clean_msg,
                    enriched_query=enriched_query,
                    response_language=locale,
                    active_model=chosen_model,
                    decision=decision_dto,
                    trace=trace_dto,
                    assistant_response=assistant_response,
                )
                record.turn_inputs = candidate_inputs
                record.turns.append(turn_dto)
                return turn_dto

    @staticmethod
    def _to_dtos(serialized: dict[str, Any], locale: ResponseLanguage) -> tuple[DecisionDTO, TraceDTO]:
        dec_raw = serialized["decision"]
        trace_raw = serialized["trace"]

        clarif_raw = dec_raw.get("clarification")
        clarification_dto = (
            ClarificationDTO(
                attributes=list(clarif_raw.get("attributes") or []),
                question=str(clarif_raw.get("question") or ""),
                probe_waste_prevented=bool(clarif_raw.get("probe_waste_prevented", False)),
                options=list(clarif_raw.get("options") or []),
            )
            if clarif_raw is not None
            else None
        )
        if locale == "vi" and clarification_dto is not None:
            preferences = ", ".join(map(attribute_vi, clarification_dto.attributes))
            clarification_dto.question = f"Bạn ưu tiên thế nào về {preferences}?" if preferences else (
                "Bạn có thể nói rõ hơn về tiêu chí chọn laptop không?"
            )

        rec_dtos: list[RecommendationDTO] = []
        for rec in dec_raw.get("recommendations", []):
            citations = [CitationDTO.model_validate(c) for c in rec.get("citations", [])]
            retrieval_score = rec.get("retrieval_score")
            rec_dtos.append(
                RecommendationDTO(
                    parent_asin=str(rec.get("parent_asin") or ""),
                    title=str(rec.get("title") or ""),
                    store=rec.get("store"),
                    primary_image=rec.get("primary_image"),
                    price=rec.get("price"),
                    average_rating=rec.get("average_rating"),
                    specs=dict(rec.get("specs") or {}),
                    retrieval_score=retrieval_score,
                    score=retrieval_score,
                    citations=citations,
                    conflict_disclosure_required=bool(
                        rec.get("conflict_disclosure_required", False)
                    ),
                )
            )

        decision_dto = DecisionDTO(
            action=dec_raw["action"],
            rationale=list(dec_raw.get("rationale") or []),
            limitations=list(dec_raw.get("limitations") or []),
            clarification=clarification_dto,
            recommendations=rec_dtos,
        )
        if locale == "vi":
            decision_dto.rationale = list(map(decision_text_vi, decision_dto.rationale))
            decision_dto.limitations = list(map(decision_text_vi, decision_dto.limitations))

        qs_raw = trace_raw["query_state"]
        query_state_dto = QueryStateDTO(
            text=str(qs_raw.get("text") or ""),
            hard_constraints=[
                HardConstraintDTO(**hc) for hc in qs_raw.get("hard_constraints", [])
            ],
            target_attributes=list(qs_raw.get("target_attributes") or []),
            uncertainty=dict(qs_raw.get("uncertainty") or {}),
            vague_terms=list(qs_raw.get("vague_terms") or []),
        )

        cs_raw = trace_raw["catalog_state"]
        catalog_state_dto = CatalogStateDTO(
            preliminary_candidate_count=int(cs_raw.get("preliminary_candidate_count", 0)),
            candidate_count=int(cs_raw.get("candidate_count", 0)),
            completeness=dict(cs_raw.get("completeness") or {}),
            entropy=dict(cs_raw.get("entropy") or {}),
        )

        evidence_dtos = [EvidenceDTO.model_validate(ev) for ev in trace_raw.get("evidence", [])]
        conflict_dtos = [ConflictDTO(**cf) for cf in trace_raw.get("conflicts", [])]

        trace_dto = TraceDTO(
            actions_taken=list(trace_raw.get("actions_taken") or []),
            spec_agent_calls=int(trace_raw.get("spec_agent_calls", 0)),
            review_agent_calls=int(trace_raw.get("review_agent_calls", 0)),
            review_source_records_scanned=int(trace_raw.get("review_source_records_scanned", 0)),
            query_state=query_state_dto,
            catalog_state=catalog_state_dto,
            evidence=evidence_dtos,
            conflicts=conflict_dtos,
        )
        return decision_dto, trace_dto

    def _build_nlg_prompt(
        self,
        *,
        user_message: str,
        enriched_query: str,
        trace: RunTrace,
        prior_turns: list[TurnDTO],
    ) -> str:
        evidence_lines: list[str] = []
        targets = trace.query_state.target_attributes
        for candidate in trace.catalog_state.candidates[:5]:
            for row in select_citations(candidate.spec_evidence, targets):
                evidence_lines.append(_source_quote({**row, "parent_asin": candidate.parent_asin}))
        for rec in trace.decision.recommendations[:5]:
            for row in select_citations(rec.get("citations", []), targets):
                evidence_lines.append(_source_quote({**row, "parent_asin": rec["parent_asin"]}))
        for row in trace.evidence[:15]:
            evidence_lines.append(_source_quote(row))

        deduped_evidence = "\n".join(dict.fromkeys(evidence_lines))[:8000]
        conflict_lines = "\n".join(
            f"- [{c.kind}] {c.attribute} (parent_asin={c.parent_asin or 'unknown'}, confidence={c.confidence:.2f}): {c.summary}"
            for c in trace.conflicts[:8]
        )

        parts = [f"User request:\n{user_message}"]
        if len(prior_turns) > 0:
            history_summary = "\n".join(
                f"Turn {t.turn_index}: user={t.user_message!r} -> action={t.decision.action}"
                for t in prior_turns[-4:]
            )
            parts.append(f"Prior conversation context:\n{history_summary}")
            parts.append(f"Enriched multi-turn query:\n{enriched_query}")

        parts.append(f"System decision and route:\n{_format_decision(trace.decision)}")
        parts.append(f"Retrieved evidence:\n{deduped_evidence or '(none)'}")
        if conflict_lines:
            parts.append(f"Detected conflicts:\n{conflict_lines}")

        action = trace.decision.action
        if action == "ASK_CLARIFICATION":
            parts.append(
                "Ask one concise clarification question based on the decision without recommending yet."
            )
        elif action == "ABSTAIN_DISCLOSE":
            parts.append(
                "Explain clearly why a safe recommendation cannot be made, citing any limitations or conflicts without guessing."
            )
        else:
            parts.append(
                "Provide a grounded response citing source identifiers in square brackets and distinguishing manufacturer metadata from buyer-review opinions."
            )

        return "\n\n".join(parts)

    def _generate_grounded_nlg(
        self,
        *,
        user_message: str,
        enriched_query: str,
        trace: RunTrace,
        decision_dto: DecisionDTO,
        trace_dto: TraceDTO,
        active_model: ActiveModelDTO,
        prior_turns: list[TurnDTO],
        response_language: ResponseLanguage,
    ) -> AssistantResponseDTO:
        prompt = self._build_nlg_prompt(
            user_message=user_message,
            enriched_query=enriched_query,
            trace=trace,
            prior_turns=prior_turns,
        )
        started = time.perf_counter()
        generation = None
        try:
            client = self.model_registry.create_client(active_model)
            system = SYSTEM_PROMPT
            if response_language == "vi":
                system += " Respond in Vietnamese. Preserve product names, evidence identifiers, and verbatim quotes."
            generation = client.generate(prompt, system=system)
            if response_language == "vi" and not contains_vietnamese(generation.text):
                raise ValueError("Mô hình chưa trả lời bằng tiếng Việt.")
            return AssistantResponseDTO(
                text=generation.text,
                generated_by_llm=True,
                provider=active_model.provider,
                model=active_model.model,
                prompt_tokens=max(0, generation.prompt_tokens),
                output_tokens=max(0, generation.output_tokens),
                elapsed_seconds=max(0.0, generation.elapsed_seconds),
                fallback_reason=None,
            )
        except Exception as exc:
            elapsed = max(0.0, time.perf_counter() - started)
            reason = self.model_registry.scrub_diagnostic(str(exc)) or type(exc).__name__
            result = self._build_fallback_response(
                decision_dto=decision_dto,
                trace_dto=trace_dto,
                active_model=active_model,
                elapsed_seconds=elapsed,
                fallback_reason=reason,
                response_language=response_language,
            )
            if generation is not None:
                result.prompt_tokens = max(0, generation.prompt_tokens)
                result.output_tokens = max(0, generation.output_tokens)
            return result

    @staticmethod
    def _build_fallback_response(
        *,
        decision_dto: DecisionDTO,
        trace_dto: TraceDTO,
        active_model: ActiveModelDTO,
        elapsed_seconds: float,
        fallback_reason: str,
        response_language: ResponseLanguage,
    ) -> AssistantResponseDTO:
        lines: list[str] = []
        action = decision_dto.action

        if response_language == "vi":
            if decision_dto.clarification is not None:
                lines.append(decision_dto.clarification.question)
                if decision_dto.clarification.options:
                    opts = ", ".join(decision_dto.clarification.options)
                    lines.append(f"Gợi ý lựa chọn: {opts}.")
            elif action == "RECOMMEND" and decision_dto.recommendations:
                lines.append("Dựa trên thông số và bằng chứng có sẵn, đây là các laptop phù hợp:")
                for idx, rec in enumerate(decision_dto.recommendations[:5], start=1):
                    price = f"${rec.price:,.2f}" if rec.price is not None else "chưa có giá"
                    rating_str = (
                        f"đánh giá {rec.average_rating:.1f}/5"
                        if rec.average_rating is not None
                        else "chưa có đánh giá"
                    )
                    spec_bits = [
                        f"{attribute_vi(k)}: {v}"
                        for k, v in list(rec.specs.items())[:4]
                        if v
                    ]
                    spec_summary = f" ({'; '.join(spec_bits)})" if spec_bits else ""
                    lines.append(
                        f"{idx}. [{rec.parent_asin}] {rec.title} — {price}, {rating_str}{spec_summary}"
                    )
            elif action == "ACTIVATE_EVIDENCE_AGENTS":
                lines.append("Hệ thống đã kiểm tra thông số và đánh giá của người mua:")
                for ev in trace_dto.evidence[:5]:
                    parent = ev.parent_asin or "danh mục"
                    snippet = ev.sentence_text or ev.quote or ev.snippet or ev.summary or str(ev.value or "")
                    attr = attribute_vi(ev.attribute or ev.aspect_category or "thuộc tính")
                    lines.append(f"- [{parent}] {attr} ({ev.source or 'bằng chứng'}): {snippet[:220]}")
                if not trace_dto.evidence:
                    lines.append("Chưa trích xuất được trích dẫn bằng chứng phù hợp từ nhóm sản phẩm hiện tại.")
            else:
                lines.append("Chưa đủ căn cứ để đề xuất laptop theo các tiêu chí hiện tại.")
            if trace_dto.conflicts:
                lines.append("Thông báo xung đột:")
                for cf in trace_dto.conflicts[:3]:
                    tag = f"[{cf.parent_asin}] " if cf.parent_asin else ""
                    lines.append(f"- {tag}{attribute_vi(cf.attribute)}: {cf.summary}")
            lines.extend(decision_dto.rationale[:3])
            lines.extend(decision_dto.limitations[:3])
        elif action == "ASK_CLARIFICATION" and decision_dto.clarification is not None:
            lines.append(decision_dto.clarification.question)
            if decision_dto.clarification.options:
                opts = ", ".join(decision_dto.clarification.options)
                lines.append(f"Suggested options: {opts}.")
        elif action == "RECOMMEND" and decision_dto.recommendations:
            lines.append("Based on verified catalog specifications and retrieved evidence, top matches:")
            for idx, rec in enumerate(decision_dto.recommendations[:5], start=1):
                price_str = f"${rec.price:,.2f}" if rec.price is not None else "price unavailable"
                rating_str = (
                    f"{rec.average_rating:.1f}/5"
                    if rec.average_rating is not None
                    else "unrated"
                )
                spec_bits = [
                    f"{k}: {v}"
                    for k, v in list(rec.specs.items())[:4]
                    if v
                ]
                spec_summary = f" ({'; '.join(spec_bits)})" if spec_bits else ""
                lines.append(
                    f"{idx}. [{rec.parent_asin}] {rec.title} — {price_str}, rating {rating_str}{spec_summary}"
                )
        elif action == "ACTIVATE_EVIDENCE_AGENTS":
            lines.append("Evidence agents inspected specifications and buyer reviews:")
            for ev in trace_dto.evidence[:5]:
                parent = ev.parent_asin or "catalog"
                snippet = ev.sentence_text or ev.quote or ev.snippet or ev.summary or str(ev.value or "")
                attr = ev.attribute or ev.aspect_category or "attribute"
                lines.append(f"- [{parent}] {attr} ({ev.source or 'evidence'}): {snippet[:220]}")
            if not trace_dto.evidence:
                lines.append("No matching evidence snippets were extracted from the current candidate pool.")
        else:
            lines.append("I cannot make a confident recommendation with the current constraints and evidence.")

        if response_language == "en" and trace_dto.conflicts:
            lines.append("Conflict notices:")
            for cf in trace_dto.conflicts[:3]:
                tag = f"[{cf.parent_asin}] " if cf.parent_asin else ""
                lines.append(f"- {tag}{cf.attribute}: {cf.summary}")

        if response_language == "en" and decision_dto.rationale:
            lines.append("Decision rationale: " + " ".join(decision_dto.rationale[:3]))
        if response_language == "en" and decision_dto.limitations:
            lines.append("Limitations: " + " ".join(decision_dto.limitations[:3]))

        text = "\n".join(line for line in lines if line.strip()).strip()
        if not text:
            text = f"Advisory decision: {action}."

        return AssistantResponseDTO(
            text=text,
            generated_by_llm=False,
            provider=active_model.provider,
            model=active_model.model,
            prompt_tokens=0,
            output_tokens=0,
            elapsed_seconds=elapsed_seconds,
            fallback_reason=fallback_reason,
        )
