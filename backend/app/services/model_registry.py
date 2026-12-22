from __future__ import annotations

import os
import re
import threading
import time
from collections.abc import Mapping
from pathlib import Path
from urllib.parse import urlparse

import httpx

from backend.app.config import OpenAICompatPreset, Settings, _is_local_url, _read_dotenv
from backend.app.schemas.models import (
    ActiveModelDTO,
    ModelDescriptorDTO,
    ModelsResponseDTO,
    ProviderModelsDTO,
)
from scripts.phase3.ollama_client import OllamaClient
from scripts.phase3.openai_compatible_client import OpenAICompatibleClient

_ADVISORY_OUTPUT_TOKEN_LIMIT = 384

_SECRET_PATTERNS = (
    re.compile(r"sk-[A-Za-z0-9_-]{8,}"),
    re.compile(r"AIza[0-9A-Za-z_-]{10,}"),
    re.compile(r"Bearer\s+[A-Za-z0-9._+/=-]{8,}", re.IGNORECASE),
    re.compile(r"x-api-key\s*[:=]\s*['\"]?[^\s'\",;}{]+", re.IGNORECASE),
    re.compile(r"api[_-]?key\s*[=:]\s*['\"]?[^\s'\",;}{]+", re.IGNORECASE),
)
_QUERY_KEY_PATTERN = re.compile(r"([?&]key=)[^&\s'\"#]+", re.IGNORECASE)


def scrub_secrets(text: str, extra_secrets: tuple[str, ...] = ()) -> str:
    """Redact API keys, headers, query params, and Bearer tokens from diagnostic strings."""
    cleaned = text
    for secret in extra_secrets:
        if secret and len(secret) >= 6:
            cleaned = cleaned.replace(secret, "[REDACTED]")
    for pattern in _SECRET_PATTERNS:
        cleaned = pattern.sub("[REDACTED]", cleaned)
    cleaned = _QUERY_KEY_PATTERN.sub(r"\1[REDACTED]", cleaned)
    return cleaned


class ModelRegistry:
    """Discovers Ollama models & OpenAI-compatible presets and builds Phase 3 clients."""

    def __init__(
        self,
        settings: Settings,
        env: Mapping[str, str] | None = None,
        *,
        env_file: Path | None = None,
        probe_ttl_seconds: float = 5.0,
        probe_timeout_seconds: float = 2.0,
    ) -> None:
        self.settings = settings
        if env is None:
            dotenv_path = env_file if env_file is not None else (settings.project_root / ".env")
            self._env = {**_read_dotenv(dotenv_path), **os.environ}
        else:
            self._env = dict(env)
        self._probe_ttl_seconds = probe_ttl_seconds
        self._probe_timeout_seconds = probe_timeout_seconds
        self._probe_lock = threading.Lock()
        self._last_probe_at: float = -1.0
        self._cached_probe: tuple[bool, list[str], str | None] | None = None

    def _collect_known_secrets(self) -> tuple[str, ...]:
        secrets: list[str] = []
        for preset in self.settings.openai_presets:
            resolved = preset.resolve_api_key(env=self._env)
            if resolved:
                secrets.append(resolved)
        for env_key in ("OPENAI_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY"):
            val = self._env.get(env_key, "").strip()
            if val:
                secrets.append(val)
        return tuple(dict.fromkeys(secrets))

    def scrub_diagnostic(self, text: str) -> str:
        return scrub_secrets(text, extra_secrets=self._collect_known_secrets())

    def probe_ollama(self, force_refresh: bool = False) -> tuple[bool, list[str], str | None]:
        with self._probe_lock:
            now = time.monotonic()
            if (
                not force_refresh
                and self._cached_probe is not None
                and self._last_probe_at >= 0.0
                and (now - self._last_probe_at) < self._probe_ttl_seconds
            ):
                reachable, cached_models, cached_err = self._cached_probe
                return reachable, list(cached_models), cached_err

            url = f"{self.settings.ollama_host.rstrip('/')}/api/tags"
            try:
                with httpx.Client(
                    timeout=self._probe_timeout_seconds,
                    trust_env=not self.settings.ollama_bypass_proxy,
                ) as client:
                    response = client.get(url)
                if response.status_code != 200:
                    result: tuple[bool, list[str], str | None] = (
                        False,
                        [],
                        f"Ollama returned HTTP {response.status_code} from {url}",
                    )
                else:
                    payload = response.json()
                    raw_models = payload.get("models") if isinstance(payload, dict) else None
                    names: list[str] = []
                    if isinstance(raw_models, list):
                        for item in raw_models:
                            if not isinstance(item, dict):
                                continue
                            name = item.get("name") or item.get("model")
                            if isinstance(name, str) and name.strip():
                                names.append(name.strip())
                    deduped = list(dict.fromkeys(names))
                    result = (True, deduped, None)
            except Exception as exc:
                result = (
                    False,
                    [],
                    self.scrub_diagnostic(
                        f"Ollama unreachable at {self.settings.ollama_host}: {exc}"
                    ),
                )

            self._cached_probe = result
            self._last_probe_at = time.monotonic()
            return result[0], list(result[1]), result[2]

    def is_ollama_reachable(self, force_refresh: bool = False) -> bool:
        reachable, _, _ = self.probe_ollama(force_refresh=force_refresh)
        return reachable

    def _build_openai_models(self) -> list[ModelDescriptorDTO]:
        descriptors: list[ModelDescriptorDTO] = []
        for preset in self.settings.openai_presets:
            configured = preset.is_configured(env=self._env)
            for model_id in preset.models:
                descriptors.append(
                    ModelDescriptorDTO(
                        id=model_id,
                        label=f"{model_id} — {preset.label}",
                        provider="openai_compatible",
                        preset_id=preset.id,
                        base_url=preset.base_url,
                        requires_key=preset.requires_key,
                        configured=configured,
                    )
                )
        return descriptors

    def list_models(self, force_refresh: bool = False) -> ModelsResponseDTO:
        ollama_ok, ollama_names, ollama_err = self.probe_ollama(force_refresh=force_refresh)
        ollama_models = [
            ModelDescriptorDTO(
                id=name,
                label=f"{name} (Ollama)",
                provider="ollama",
                preset_id=None,
                base_url=self.settings.ollama_host,
                requires_key=False,
                configured=True,
            )
            for name in ollama_names
        ]
        ollama_provider = ProviderModelsDTO(
            id="ollama",
            label="Ollama (Local)",
            available=ollama_ok,
            error=ollama_err,
            models=ollama_models,
        )

        oa_models = self._build_openai_models()
        oa_available = any(m.configured for m in oa_models)
        oa_provider = ProviderModelsDTO(
            id="openai_compatible",
            label="OpenAI-Compatible",
            available=oa_available,
            error=None if oa_available else "No OpenAI-compatible API key configured.",
            models=oa_models,
        )

        default_active = self._choose_default(ollama_ok, ollama_names, oa_models)
        return ModelsResponseDTO(
            default_provider=default_active.provider,
            default_model=default_active.model,
            default_preset_id=default_active.preset_id,
            providers=[ollama_provider, oa_provider],
        )

    def _choose_default(
        self,
        ollama_ok: bool,
        ollama_names: list[str],
        oa_models: list[ModelDescriptorDTO],
    ) -> ActiveModelDTO:
        preferred = self.settings.default_provider.strip().casefold()
        configured_oa = [m for m in oa_models if m.configured]

        if preferred == "openai_compatible":
            if configured_oa:
                first = configured_oa[0]
                return ActiveModelDTO(
                    provider="openai_compatible",
                    model=first.id,
                    preset_id=first.preset_id,
                    label=first.label,
                )
            if ollama_ok and ollama_names:
                chosen = (
                    self.settings.default_ollama_model
                    if self.settings.default_ollama_model in ollama_names
                    else ollama_names[0]
                )
                return ActiveModelDTO(
                    provider="ollama",
                    model=chosen,
                    preset_id=None,
                    label=f"{chosen} (Ollama)",
                )
            if oa_models:
                first = oa_models[0]
                return ActiveModelDTO(
                    provider="openai_compatible",
                    model=first.id,
                    preset_id=first.preset_id,
                    label=first.label,
                )

        if ollama_ok and ollama_names:
            chosen = (
                self.settings.default_ollama_model
                if self.settings.default_ollama_model in ollama_names
                else ollama_names[0]
            )
            return ActiveModelDTO(
                provider="ollama",
                model=chosen,
                preset_id=None,
                label=f"{chosen} (Ollama)",
            )
        if configured_oa:
            first = configured_oa[0]
            return ActiveModelDTO(
                provider="openai_compatible",
                model=first.id,
                preset_id=first.preset_id,
                label=first.label,
            )
        return ActiveModelDTO(
            provider="ollama",
            model=self.settings.default_ollama_model,
            preset_id=None,
            label=f"{self.settings.default_ollama_model} (Ollama)",
        )

    def get_default_active_model(self, force_refresh: bool = False) -> ActiveModelDTO:
        ollama_ok, ollama_names, _ = self.probe_ollama(force_refresh=force_refresh)
        oa_models = self._build_openai_models()
        return self._choose_default(ollama_ok, ollama_names, oa_models)

    def get_default_model_for_provider(self, provider: str) -> ActiveModelDTO:
        prov = provider.strip().casefold()
        if prov == "ollama":
            ollama_ok, ollama_names, _ = self.probe_ollama()
            if ollama_ok and ollama_names:
                chosen = (
                    self.settings.default_ollama_model
                    if self.settings.default_ollama_model in ollama_names
                    else ollama_names[0]
                )
            else:
                chosen = self.settings.default_ollama_model
            return ActiveModelDTO(
                provider="ollama",
                model=chosen,
                preset_id=None,
                label=f"{chosen} (Ollama)",
            )
        if prov == "openai_compatible":
            oa_models = self._build_openai_models()
            configured = [m for m in oa_models if m.configured]
            chosen = configured[0] if configured else (oa_models[0] if oa_models else None)
            if chosen is None:
                raise ValueError("No OpenAI-compatible presets are configured")
            return ActiveModelDTO(
                provider="openai_compatible",
                model=chosen.id,
                preset_id=chosen.preset_id,
                label=chosen.label,
            )
        raise ValueError(f"Unknown model provider: {provider!r}")

    def resolve_selection(
        self,
        provider: str,
        model: str,
        preset_id: str | None = None,
    ) -> tuple[ActiveModelDTO, OpenAICompatPreset | None]:
        prov_clean = provider.strip().casefold()
        model_clean = model.strip()
        preset_clean = preset_id.strip() if preset_id and preset_id.strip() else None

        if prov_clean not in {"ollama", "openai_compatible"}:
            raise ValueError(f"Unsupported model provider: {provider!r}")
        if not model_clean:
            raise ValueError("Model identifier must not be empty")

        if prov_clean == "ollama":
            if preset_clean is not None:
                raise ValueError("preset_id is only supported for provider 'openai_compatible'")
            return (
                ActiveModelDTO(
                    provider="ollama",
                    model=model_clean,
                    preset_id=None,
                    label=f"{model_clean} (Ollama)",
                ),
                None,
            )

        presets = self.settings.openai_presets
        if not presets:
            raise ValueError("No OpenAI-compatible presets are available")

        chosen_preset: OpenAICompatPreset | None = None
        if preset_clean is not None:
            for preset in presets:
                if preset.id == preset_clean:
                    chosen_preset = preset
                    break
            if chosen_preset is None:
                raise ValueError(f"Unknown OpenAI-compatible preset_id: {preset_clean!r}")
        else:
            matching_configured = [
                p for p in presets if model_clean in p.models and p.is_configured(env=self._env)
            ]
            matching_any = [p for p in presets if model_clean in p.models]
            configured_any = [p for p in presets if p.is_configured(env=self._env)]
            if matching_configured:
                chosen_preset = matching_configured[0]
            elif matching_any:
                chosen_preset = matching_any[0]
            elif configured_any:
                chosen_preset = configured_any[0]
            else:
                chosen_preset = presets[0]

        return (
            ActiveModelDTO(
                provider="openai_compatible",
                model=model_clean,
                preset_id=chosen_preset.id,
                label=f"{model_clean} — {chosen_preset.label}",
            ),
            chosen_preset,
        )

    def create_client(
        self, active_model: ActiveModelDTO
    ) -> OllamaClient | OpenAICompatibleClient:
        resolved, preset = self.resolve_selection(
            active_model.provider,
            active_model.model,
            active_model.preset_id,
        )
        if resolved.provider == "ollama":
            return OllamaClient(
                model=resolved.model,
                host=self.settings.ollama_host,
                timeout_seconds=self.settings.ollama_timeout_seconds,
                bypass_proxy=self.settings.ollama_bypass_proxy,
                max_output_tokens=_ADVISORY_OUTPUT_TOKEN_LIMIT,
            )

        assert preset is not None
        if preset.requires_key and not preset.is_configured(env=self._env):
            raise RuntimeError(
                f"Preset {preset.id!r} requires API key ({preset.api_key_env}) which is not configured."
            )
        resolved_key = preset.resolve_api_key(env=self._env)
        bypass_proxy = self.settings.ollama_bypass_proxy and _is_local_url(preset.base_url)
        host = urlparse(preset.base_url).hostname
        gemini = host == "generativelanguage.googleapis.com" and resolved.model.startswith(
            ("gemini-3", "gemini-4", "gemini-2.5")
        )
        openai_reasoning = host == "api.openai.com" and resolved.model.startswith(("gpt-5", "gpt-6"))
        claude = host == "api.anthropic.com"
        omit_sampling = gemini or openai_reasoning or claude
        reasoning_effort = "low" if gemini else None
        if openai_reasoning and resolved.model == "gpt-6-luna":
            reasoning_effort = "none"
        return OpenAICompatibleClient(
            model=resolved.model,
            base_url=preset.base_url,
            api_key=resolved_key or "",
            timeout_seconds=self.settings.ollama_timeout_seconds,
            max_retries=1,
            max_retry_delay=5.0,
            bypass_proxy=bypass_proxy,
            allow_empty_key=not preset.requires_key,
            temperature=None if omit_sampling else 0.0,
            seed=None if omit_sampling else 42,
            max_output_tokens=1024 if gemini else _ADVISORY_OUTPUT_TOKEN_LIMIT,
            use_max_completion_tokens=openai_reasoning,
            reasoning_effort=reasoning_effort,
        )
