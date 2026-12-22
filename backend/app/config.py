from __future__ import annotations

import json
import logging
import math
import os
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlparse, urlunparse

logger = logging.getLogger(__name__)

_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
_WILDCARD_HOSTS = {"0.0.0.0", "*"}


def normalize_ollama_host(raw_host: str | None) -> str:
    """Normalize OLLAMA_HOST values (e.g. '0.0.0.0:11434') for local OllamaClient."""
    if not raw_host or not raw_host.strip():
        return "http://localhost:11434"
    candidate = raw_host.strip()
    if "://" not in candidate:
        candidate = f"http://{candidate}"
    parsed = urlparse(candidate)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError(f"Ollama host must be a valid HTTP(S) URL, got {raw_host!r}")
    hostname = parsed.hostname.casefold()
    if hostname in _WILDCARD_HOSTS:
        hostname = "localhost"
    if hostname not in _LOCAL_HOSTS:
        raise ValueError(
            f"Ollama host must resolve to this machine ({sorted(_LOCAL_HOSTS)}), got {raw_host!r}"
        )
    host_part = f"[{hostname}]" if ":" in hostname else hostname
    try:
        port = parsed.port
    except ValueError as error:
        raise ValueError(f"Invalid port in Ollama host {raw_host!r}") from error
    netloc = f"{host_part}:{port}" if port is not None else host_part
    normalized = urlunparse((parsed.scheme, netloc, parsed.path.rstrip("/"), "", "", ""))
    return normalized.rstrip("/")


@dataclass(frozen=True)
class OpenAICompatPreset:
    """Configuration preset for an OpenAI-compatible inference endpoint."""

    id: str
    label: str
    base_url: str
    models: tuple[str, ...]
    api_key_env: str = "OPENAI_API_KEY"
    requires_key: bool = True
    _inline_api_key: str | None = field(default=None, repr=False, compare=False)

    def resolve_api_key(self, env: Mapping[str, str] | None = None) -> str | None:
        source = os.environ if env is None else env
        if self.api_key_env:
            env_val = source.get(self.api_key_env, "").strip()
            if env_val:
                return env_val
        if self._inline_api_key and self._inline_api_key.strip():
            return self._inline_api_key.strip()
        return None

    def is_configured(self, env: Mapping[str, str] | None = None) -> bool:
        if not self.requires_key:
            return True
        return bool(self.resolve_api_key(env=env))

    def to_public_dict(self, env: Mapping[str, str] | None = None) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "base_url": self.base_url,
            "models": list(self.models),
            "requires_key": self.requires_key,
            "configured": self.is_configured(env=env),
        }


def _parse_model_list(raw_models: Any, fallback_model: Any = None) -> tuple[str, ...]:
    items: list[str] = []
    if isinstance(raw_models, str):
        items.extend(part.strip() for part in raw_models.split(",") if part.strip())
    elif isinstance(raw_models, (list, tuple)):
        for item in raw_models:
            text = str(item).strip()
            if text:
                items.append(text)
    if not items and isinstance(fallback_model, str) and fallback_model.strip():
        items.append(fallback_model.strip())
    return tuple(dict.fromkeys(items))


def _is_local_url(url: str) -> bool:
    parsed = urlparse(url)
    return bool(parsed.hostname and parsed.hostname.casefold() in _LOCAL_HOSTS)


def _valid_http_url(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.scheme in {"http", "https"} and bool(parsed.hostname)


def parse_openai_compat_presets(
    env: Mapping[str, str] | None = None,
) -> tuple[OpenAICompatPreset, ...]:
    """Parse OpenAI-compatible presets safely from environment variables."""
    source = os.environ if env is None else env
    presets: list[OpenAICompatPreset] = []
    seen_ids: set[str] = set()
    seen_urls: set[str] = set()

    raw_presets = source.get("OPENAI_COMPAT_PRESETS", "").strip()
    if raw_presets:
        try:
            decoded = json.loads(raw_presets)
        except json.JSONDecodeError as error:
            logger.warning("Ignoring malformed OPENAI_COMPAT_PRESETS JSON: %s", error)
            decoded = None

        entries: list[dict[str, Any]] = []
        if isinstance(decoded, list):
            for entry in decoded:
                if isinstance(entry, dict):
                    entries.append(entry)
                else:
                    logger.warning("Skipping non-object preset entry in OPENAI_COMPAT_PRESETS")
        elif isinstance(decoded, dict):
            for preset_id, entry in decoded.items():
                if isinstance(entry, dict):
                    merged = {"id": preset_id, **entry}
                    entries.append(merged)
                else:
                    logger.warning("Skipping non-object preset %r in OPENAI_COMPAT_PRESETS", preset_id)
        elif decoded is not None:
            logger.warning("OPENAI_COMPAT_PRESETS must be a JSON list or object")

        for entry in entries:
            preset_id = str(entry.get("id") or "").strip()
            base_url = str(entry.get("base_url") or "").strip().rstrip("/")
            models = _parse_model_list(entry.get("models"), entry.get("model"))
            if not preset_id or not base_url or not _valid_http_url(base_url) or not models:
                logger.warning("Skipping invalid OPENAI_COMPAT_PRESETS entry: %r", preset_id or base_url)
                continue
            if preset_id in seen_ids:
                logger.warning("Skipping duplicate preset id %r", preset_id)
                continue
            label = str(entry.get("label") or preset_id).strip()
            api_key_env = str(entry.get("api_key_env") or "OPENAI_API_KEY").strip()
            default_requires_key = not _is_local_url(base_url)
            requires_key = _parse_optional_bool(
                entry.get("requires_key"), default_requires_key
            )
            inline_key = entry.get("api_key")
            inline_key_str = str(inline_key).strip() if isinstance(inline_key, str) and inline_key.strip() else None
            presets.append(
                OpenAICompatPreset(
                    id=preset_id,
                    label=label,
                    base_url=base_url,
                    models=models,
                    api_key_env=api_key_env,
                    requires_key=requires_key,
                    _inline_api_key=inline_key_str,
                )
            )
            seen_ids.add(preset_id)
            seen_urls.add(base_url.casefold())

    openai_base_url = source.get("OPENAI_BASE_URL", "").strip().rstrip("/")
    if openai_base_url and _valid_http_url(openai_base_url):
        if openai_base_url.casefold() not in seen_urls and "openai-env" not in seen_ids:
            env_models = _parse_model_list(
                source.get("OPENAI_MODELS", ""),
                source.get("OPENAI_MODEL", "").strip() or "gpt-4o-mini",
            )
            presets.append(
                OpenAICompatPreset(
                    id="openai-env",
                    label="OpenAI-Compatible (ENV)",
                    base_url=openai_base_url,
                    models=env_models,
                    api_key_env="OPENAI_API_KEY",
                    requires_key=not _is_local_url(openai_base_url),
                )
            )
            seen_ids.add("openai-env")
            seen_urls.add(openai_base_url.casefold())

    defaults = (
        OpenAICompatPreset(
            id="gemini",
            label="Google Gemini",
            base_url="https://generativelanguage.googleapis.com/v1beta/openai",
            models=("gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-hydrogen"),
            api_key_env="GEMINI_API_KEY",
        ),
        OpenAICompatPreset(
            id="openai",
            label="OpenAI",
            base_url="https://api.openai.com/v1",
            models=("gpt-6-luna",),
        ),
        OpenAICompatPreset(
            id="anthropic",
            label="Anthropic",
            base_url="https://api.anthropic.com/v1",
            models=("claude-sonnet-5-5",),
            api_key_env="ANTHROPIC_API_KEY",
        ),
    )
    presets.extend(preset for preset in defaults if preset.id not in seen_ids)

    return tuple(presets)


def _read_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export "):].strip()
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
            value = value[1:-1]
        if key:
            values[key] = value
    return values


def _parse_bool(raw: str | None, default: bool) -> bool:
    if raw is None or not raw.strip():
        return default
    lowered = raw.strip().casefold()
    if lowered in {"1", "true", "yes", "on"}:
        return True
    if lowered in {"0", "false", "no", "off"}:
        return False
    return default


def _parse_optional_bool(raw: Any, default: bool) -> bool:
    if raw is None:
        return default
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (int, float)):
        return bool(raw)
    if isinstance(raw, str):
        return _parse_bool(raw, default)
    return default


def _parse_positive_float(raw: str | None, default: float, *, name: str) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError as error:
        raise ValueError(f"{name} must be a positive finite number, got {raw!r}") from error
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f"{name} must be a positive finite number, got {raw!r}")
    return value


def _parse_non_negative_float(raw: str | None, default: float, *, name: str) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError as error:
        raise ValueError(f"{name} must be a non-negative finite number, got {raw!r}") from error
    if not math.isfinite(value) or value < 0:
        raise ValueError(f"{name} must be a non-negative finite number, got {raw!r}")
    return value


def _parse_positive_int(raw: str | None, default: int, *, name: str) -> int:
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
    except ValueError as error:
        raise ValueError(f"{name} must be a positive integer, got {raw!r}") from error
    if value <= 0:
        raise ValueError(f"{name} must be a positive integer, got {raw!r}")
    return value


@dataclass(frozen=True)
class Settings:
    project_root: Path
    catalog_path: Path
    reviews_path: Path
    absa_model_dir: Path
    review_index_path: Path
    ollama_host: str
    default_ollama_model: str
    ollama_timeout_seconds: float = 180.0
    ollama_bypass_proxy: bool = True
    openai_presets: tuple[OpenAICompatPreset, ...] = ()
    default_provider: str = "ollama"
    max_candidates: int = 40
    preload_absa: bool = False
    cors_origins: tuple[str, ...] = ("http://localhost:5173", "http://127.0.0.1:5173")
    catalog_index_path: Path | None = None
    session_ttl_seconds: float = 3600.0
    max_sessions: int = 200
    turn_rate_limit_per_minute: float = 60.0
    turn_rate_limit_burst: int = 30
    absa_max_concurrency: int = 1


def load_settings(
    project_root: Path | None = None,
    *,
    env_file: Path | None = None,
    env: Mapping[str, str] | None = None,
) -> Settings:
    root = Path(project_root) if project_root is not None else Path(__file__).resolve().parents[2]
    dotenv_path = env_file if env_file is not None else (root / ".env")
    dotenv_values = _read_dotenv(dotenv_path)
    base_env = dict(os.environ if env is None else env)
    merged_env: dict[str, str] = {**dotenv_values, **base_env}

    default_cache_dir = Path(tempfile.gettempdir()) / "ecommerce_showcase_cache"
    review_index_raw = merged_env.get("REVIEW_INDEX_PATH", "").strip()
    review_index_path = (
        Path(review_index_raw)
        if review_index_raw
        else (default_cache_dir / "reviews_index.sqlite")
    )
    catalog_index_raw = merged_env.get("CATALOG_INDEX_PATH", "").strip()
    catalog_index_path = (
        Path(catalog_index_raw)
        if catalog_index_raw
        else (default_cache_dir / "catalog_index.sqlite")
    )

    catalog_raw = merged_env.get("CATALOG_PATH", "").strip()
    catalog_path = (
        Path(catalog_raw)
        if catalog_raw
        else (root / "dataset" / "processed" / "amazon-laptops" / "laptops_catalog.jsonl")
    )

    reviews_raw = merged_env.get("REVIEWS_PATH", "").strip()
    reviews_path = (
        Path(reviews_raw)
        if reviews_raw
        else (root / "dataset" / "processed" / "amazon-laptops" / "laptops_reviews.jsonl.gz")
    )

    absa_raw = merged_env.get("ABSA_MODEL_DIR", "").strip()
    absa_model_dir = (
        Path(absa_raw)
        if absa_raw
        else (root / "models" / "setfit-absa-laptops")
    )

    cors_raw = merged_env.get("CORS_ORIGINS", "").strip()
    cors_origins = (
        tuple(origin.strip() for origin in cors_raw.split(",") if origin.strip())
        if cors_raw
        else ("http://localhost:5173", "http://127.0.0.1:5173")
    )

    timeout_seconds = _parse_positive_float(
        merged_env.get("OLLAMA_TIMEOUT_SECONDS"),
        180.0,
        name="OLLAMA_TIMEOUT_SECONDS",
    )
    max_candidates = _parse_positive_int(
        merged_env.get("MAS_MAX_CANDIDATES"),
        40,
        name="MAS_MAX_CANDIDATES",
    )
    session_ttl_seconds = _parse_positive_float(
        merged_env.get("SESSION_TTL_SECONDS"),
        3600.0,
        name="SESSION_TTL_SECONDS",
    )
    max_sessions = _parse_positive_int(
        merged_env.get("MAX_SESSIONS"),
        200,
        name="MAX_SESSIONS",
    )
    turn_rate_limit_per_minute = _parse_non_negative_float(
        merged_env.get("TURN_RATE_LIMIT_PER_MINUTE"),
        60.0,
        name="TURN_RATE_LIMIT_PER_MINUTE",
    )
    turn_rate_limit_burst = _parse_positive_int(
        merged_env.get("TURN_RATE_LIMIT_BURST"),
        30,
        name="TURN_RATE_LIMIT_BURST",
    )
    absa_max_concurrency = _parse_positive_int(
        merged_env.get("ABSA_MAX_CONCURRENCY"),
        1,
        name="ABSA_MAX_CONCURRENCY",
    )

    return Settings(
        project_root=root,
        catalog_path=catalog_path,
        reviews_path=reviews_path,
        absa_model_dir=absa_model_dir,
        review_index_path=review_index_path,
        ollama_host=normalize_ollama_host(merged_env.get("OLLAMA_HOST")),
        default_ollama_model=merged_env.get("OLLAMA_MODEL", "").strip() or "llama3:latest",
        ollama_timeout_seconds=timeout_seconds,
        ollama_bypass_proxy=_parse_bool(merged_env.get("OLLAMA_BYPASS_PROXY"), True),
        openai_presets=parse_openai_compat_presets(merged_env),
        default_provider=merged_env.get("LLM_PROVIDER", "").strip() or "ollama",
        max_candidates=max_candidates,
        preload_absa=_parse_bool(merged_env.get("PRELOAD_ABSA"), False),
        cors_origins=cors_origins,
        catalog_index_path=catalog_index_path,
        session_ttl_seconds=session_ttl_seconds,
        max_sessions=max_sessions,
        turn_rate_limit_per_minute=turn_rate_limit_per_minute,
        turn_rate_limit_burst=turn_rate_limit_burst,
        absa_max_concurrency=absa_max_concurrency,
    )
