from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.app.schemas.models import ActiveModelDTO

DecisionAction = Literal[
    "ASK_CLARIFICATION",
    "ACTIVATE_EVIDENCE_AGENTS",
    "RECOMMEND",
    "ABSTAIN_DISCLOSE",
]


class SessionCreateRequest(BaseModel):
    provider: str | None = None
    model: str | None = None
    preset_id: str | None = None

    @field_validator("provider", "model", "preset_id")
    @classmethod
    def _normalize_optional(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class TurnCreateRequest(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    clarification_attribute: str | None = None
    response_language: Literal["en", "vi"] | None = None
    new_request: bool = False
    provider: str | None = None
    model: str | None = None
    preset_id: str | None = None

    @field_validator("message")
    @classmethod
    def _non_blank_message(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("message must not be blank")
        return cleaned

    @field_validator("clarification_attribute", "provider", "model", "preset_id")
    @classmethod
    def _strip_opt(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class ClarificationDTO(BaseModel):
    attributes: list[str] = Field(default_factory=list)
    question: str
    probe_waste_prevented: bool
    options: list[str] = Field(default_factory=list)


class CitationDTO(BaseModel):
    model_config = ConfigDict(extra="allow")
    kind: str | None = None
    source: str | None = None
    attribute: str | None = None
    aspect_category: str | None = None
    quote: str | None = None
    snippet: str | None = None
    sentence_text: str | None = None
    value: Any = None
    sentiment: str | None = None
    parent_asin: str | None = None


class RecommendationDTO(BaseModel):
    parent_asin: str
    title: str
    store: str | None = None
    primary_image: str | None = None
    price: float | None = None
    average_rating: float | None = None
    specs: dict[str, str] = Field(default_factory=dict)
    retrieval_score: float | None = None
    score: float | None = None
    citations: list[CitationDTO] = Field(default_factory=list)
    conflict_disclosure_required: bool = False


class DecisionDTO(BaseModel):
    action: DecisionAction
    rationale: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    clarification: ClarificationDTO | None = None
    recommendations: list[RecommendationDTO] = Field(default_factory=list)


class HardConstraintDTO(BaseModel):
    attribute: str
    operator: str
    value: float
    unit: str | None = None
    source_text: str


class QueryStateDTO(BaseModel):
    text: str
    hard_constraints: list[HardConstraintDTO] = Field(default_factory=list)
    target_attributes: list[str] = Field(default_factory=list)
    uncertainty: dict[str, float] = Field(default_factory=dict)
    vague_terms: list[str] = Field(default_factory=list)


class CatalogStateDTO(BaseModel):
    preliminary_candidate_count: int = Field(ge=0)
    candidate_count: int = Field(ge=0)
    completeness: dict[str, float] = Field(default_factory=dict)
    entropy: dict[str, float] = Field(default_factory=dict)


class EvidenceDTO(BaseModel):
    model_config = ConfigDict(extra="allow")
    parent_asin: str | None = None
    attribute: str | None = None
    aspect_category: str | None = None
    source: str | None = None
    quote: str | None = None
    snippet: str | None = None
    sentence_text: str | None = None
    summary: str | None = None
    value: Any = None
    sentiment: str | None = None
    kind: str | None = None


class ConflictDTO(BaseModel):
    kind: str
    parent_asin: str | None = None
    attribute: str
    summary: str
    confidence: float = Field(ge=0.0, le=1.0)
    evidence: list[dict[str, Any]] = Field(default_factory=list)


class TraceDTO(BaseModel):
    actions_taken: list[str] = Field(default_factory=list)
    spec_agent_calls: int = Field(default=0, ge=0)
    review_agent_calls: int = Field(default=0, ge=0)
    review_source_records_scanned: int = Field(default=0, ge=0)
    query_state: QueryStateDTO
    catalog_state: CatalogStateDTO
    evidence: list[EvidenceDTO] = Field(default_factory=list)
    conflicts: list[ConflictDTO] = Field(default_factory=list)


class AssistantResponseDTO(BaseModel):
    text: str
    generated_by_llm: bool
    provider: str
    model: str
    prompt_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)
    elapsed_seconds: float = Field(default=0.0, ge=0.0)
    fallback_reason: str | None = None


class TurnDTO(BaseModel):
    turn_index: int = Field(ge=0)
    user_message: str
    enriched_query: str
    response_language: Literal["en", "vi"] = "en"
    active_model: ActiveModelDTO
    decision: DecisionDTO
    trace: TraceDTO
    assistant_response: AssistantResponseDTO


class SessionDTO(BaseModel):
    session_id: str
    active_model: ActiveModelDTO
    turns: list[TurnDTO] = Field(default_factory=list)
    created_at: str
