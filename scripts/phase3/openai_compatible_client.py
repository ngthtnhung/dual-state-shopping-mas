from __future__ import annotations

import http.client
import json
import os
import re
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import ProxyHandler, Request, build_opener, urlopen

from scripts.phase3.ollama_client import Generation

_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
_RETRYABLE_STATUS_CODES = {408, 429, 500, 502, 503, 504}
_RETRY_DELAY_RE = re.compile(
    r"(?:retry in\s+|\"retryDelay\"\s*:\s*\")(\d+(?:\.\d+)?)s",
    re.IGNORECASE,
)


class OpenAICompatibleClient:
    """OpenAI-compatible /chat/completions client using only the Python standard library."""

    def __init__(
        self,
        model: str,
        base_url: str = "https://api.openai.com/v1",
        api_key: str | None = None,
        timeout_seconds: float = 180.0,
        *,
        temperature: float | None = 0.0,
        seed: int | None = 42,
        max_retries: int = 3,
        bypass_proxy: bool = False,
        allow_empty_key: bool = False,
        max_output_tokens: int | None = None,
        use_max_completion_tokens: bool = False,
        reasoning_effort: str | None = None,
        min_request_interval_seconds: float = 0.0,
        max_retry_delay: float = 90.0,
    ) -> None:
        parsed = urlparse(base_url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise ValueError("base_url must be a valid HTTP(S) URL")
        if not model.strip():
            raise ValueError("model must not be empty")
        if timeout_seconds <= 0:
            raise ValueError("timeout_seconds must be positive")
        if max_retries < 0:
            raise ValueError("max_retries must be non-negative")
        if max_output_tokens is not None and max_output_tokens < 1:
            raise ValueError("max_output_tokens must be positive")
        if min_request_interval_seconds < 0:
            raise ValueError("min_request_interval_seconds must be non-negative")
        if max_retry_delay < 0:
            raise ValueError("max_retry_delay must be non-negative")

        resolved_key = (api_key or "").strip()
        if not resolved_key and not allow_empty_key:
            resolved_key = os.environ.get("OPENAI_API_KEY", "").strip()
        if not resolved_key and not allow_empty_key and parsed.hostname not in _LOCAL_HOSTS:
            raise ValueError(
                "An API key is required for non-local OpenAI-compatible endpoints. "
                "Pass --api-key or set the OPENAI_API_KEY environment variable."
            )

        clean_base = base_url.rstrip("/")
        if clean_base.endswith("/chat/completions"):
            self.endpoint = clean_base
        else:
            self.endpoint = clean_base + "/chat/completions"

        self.model = model.strip()
        self.base_url = clean_base
        self._api_key = resolved_key
        self.timeout_seconds = timeout_seconds
        self.temperature = temperature
        self.seed = seed
        self.max_retries = max_retries
        self._bypass_proxy = bypass_proxy
        self._direct_opener = build_opener(ProxyHandler({})) if bypass_proxy else None
        self.max_output_tokens = max_output_tokens
        self.use_max_completion_tokens = use_max_completion_tokens
        self.reasoning_effort = reasoning_effort
        self.min_request_interval_seconds = min_request_interval_seconds
        self.max_retry_delay = max_retry_delay
        self._last_request_monotonic: float | None = None

    @staticmethod
    def _extract_text(body: dict[str, Any]) -> str:
        choices = body.get("choices")
        if not isinstance(choices, list) or not choices:
            return ""
        first = choices[0]
        if not isinstance(first, dict):
            return ""
        message = first.get("message")
        if not isinstance(message, dict):
            return ""
        content = message.get("content")
        if isinstance(content, str):
            return content.strip()
        if isinstance(content, list):
            parts = [
                str(part.get("text", ""))
                for part in content
                if isinstance(part, dict) and part.get("type") in {"text", "output_text"}
            ]
            return "".join(parts).strip()
        return ""

    def generate(
        self, prompt: str, *, system: str, format_json: bool = False
    ) -> Generation:
        payload_dict: dict[str, Any] = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": prompt},
            ],
        }
        if self.temperature is not None:
            payload_dict["temperature"] = self.temperature
        if self.seed is not None:
            payload_dict["seed"] = self.seed
        if self.max_output_tokens is not None:
            limit_key = "max_completion_tokens" if self.use_max_completion_tokens else "max_tokens"
            payload_dict[limit_key] = self.max_output_tokens
        if self.reasoning_effort is not None:
            payload_dict["reasoning_effort"] = self.reasoning_effort
        if format_json:
            payload_dict["response_format"] = {"type": "json_object"}

        payload = json.dumps(payload_dict).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"

        request = Request(
            self.endpoint,
            data=payload,
            headers=headers,
            method="POST",
        )

        if self.min_request_interval_seconds > 0 and self._last_request_monotonic is not None:
            wait = self.min_request_interval_seconds - (
                time.monotonic() - self._last_request_monotonic
            )
            if wait > 0:
                time.sleep(wait)

        started = time.perf_counter()
        last_error: Exception | None = None
        body: dict[str, Any] | None = None
        open_request = self._direct_opener.open if self._direct_opener else urlopen
        for attempt in range(self.max_retries + 1):
            self._last_request_monotonic = time.monotonic()
            try:
                with open_request(request, timeout=self.timeout_seconds) as response:
                    body = json.loads(response.read().decode("utf-8"))
                break
            except HTTPError as error:
                detail = ""
                try:
                    detail = error.read().decode("utf-8", errors="replace")[:600]
                except Exception:
                    detail = str(error)
                last_error = RuntimeError(
                    f"HTTP {error.code} from {self.endpoint}: {detail}"
                )
                if error.code in _RETRYABLE_STATUS_CODES and attempt < self.max_retries:
                    retry_after = None
                    if error.headers:
                        raw_retry = error.headers.get("Retry-After")
                        if raw_retry:
                            try:
                                retry_after = min(max(float(raw_retry), 0.5), self.max_retry_delay)
                            except ValueError:
                                retry_after = None
                    if retry_after is None:
                        match = _RETRY_DELAY_RE.search(detail)
                        if match:
                            try:
                                retry_after = min(max(float(match.group(1)) + 2.0, 2.0), self.max_retry_delay)
                            except ValueError:
                                retry_after = None
                    delay = retry_after if retry_after is not None else min(2**attempt, self.max_retry_delay)
                    if delay > 0:
                        time.sleep(delay)
                    continue
                raise RuntimeError(
                    f"OpenAI-compatible generation failed for model {self.model!r}: {last_error}"
                ) from error
            except (URLError, TimeoutError, json.JSONDecodeError, OSError, http.client.HTTPException) as error:
                last_error = error
                if attempt < self.max_retries:
                    delay = min(2**attempt, self.max_retry_delay)
                    if delay > 0:
                        time.sleep(delay)
                    continue
                raise RuntimeError(
                    f"OpenAI-compatible generation failed for model {self.model!r}: {error}"
                ) from error

        if body is None:
            raise RuntimeError(
                f"OpenAI-compatible generation failed for model {self.model!r}: {last_error}"
            )

        elapsed = time.perf_counter() - started
        text = self._extract_text(body)
        if not text:
            raise RuntimeError(
                f"OpenAI-compatible endpoint returned no generated text for model {self.model!r}"
            )
        usage = body.get("usage") if isinstance(body.get("usage"), dict) else {}
        return Generation(
            text=text,
            prompt_tokens=int(usage.get("prompt_tokens", 0) or 0),
            output_tokens=int(usage.get("completion_tokens", 0) or 0),
            elapsed_seconds=elapsed,
        )
