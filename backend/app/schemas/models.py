from __future__ import annotations

from pydantic import BaseModel, Field, field_validator


class ModelDescriptorDTO(BaseModel):
    id: str
    label: str
    provider: str  # "ollama" | "openai_compatible"
    preset_id: str | None = None
    base_url: str | None = None
    requires_key: bool
    configured: bool


class ProviderModelsDTO(BaseModel):
    id: str  # "ollama" | "openai_compatible"
    label: str
    available: bool
    error: str | None = None
    models: list[ModelDescriptorDTO] = Field(default_factory=list)


class ModelsResponseDTO(BaseModel):
    default_provider: str
    default_model: str
    default_preset_id: str | None = None
    providers: list[ProviderModelsDTO] = Field(default_factory=list)


class ActiveModelDTO(BaseModel):
    provider: str
    model: str
    preset_id: str | None = None
    label: str | None = None


class ModelSelectRequest(BaseModel):
    provider: str
    model: str
    preset_id: str | None = None

    @field_validator("provider", "model")
    @classmethod
    def _non_empty(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("must not be empty")
        return cleaned

    @field_validator("preset_id")
    @classmethod
    def _strip_preset(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class ModelSwitchResponseDTO(BaseModel):
    session_id: str
    active_model: ActiveModelDTO
    switched: bool = True
