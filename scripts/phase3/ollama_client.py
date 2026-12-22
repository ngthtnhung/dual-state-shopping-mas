from __future__ import annotations

import http.client
import json
import time
from dataclasses import dataclass
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import ProxyHandler, Request, build_opener, urlopen

_RETRYABLE_STATUS_CODES = {408, 429, 500, 502, 503, 504}


@dataclass(frozen=True)
class Generation:
    text: str
    prompt_tokens: int
    output_tokens: int
    elapsed_seconds: float


class OllamaClient:
    """Local-only Ollama text generation client using the standard library."""

    def __init__(
        self,
        model: str = "llama3:latest",
        host: str = "http://localhost:11434",
        timeout_seconds: float = 180.0,
        *,
        bypass_proxy: bool = False,
        max_output_tokens: int | None = None,
        max_retries: int = 1,
        retry_delay_seconds: float = 1.0,
    ) -> None:
        parsed = urlparse(host)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise ValueError("Ollama host must be an HTTP(S) URL")
        if parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
            raise ValueError("Ollama host must resolve to this machine")
        if not model.strip():
            raise ValueError("Ollama model must not be empty")
        if timeout_seconds <= 0:
            raise ValueError("timeout_seconds must be positive")
        if max_output_tokens is not None and max_output_tokens < 1:
            raise ValueError("max_output_tokens must be positive")
        if max_retries < 0:
            raise ValueError("max_retries must be non-negative")
        if retry_delay_seconds < 0:
            raise ValueError("retry_delay_seconds must be non-negative")
        self.model = model
        self.endpoint = host.rstrip("/") + "/api/generate"
        self.timeout_seconds = timeout_seconds
        self._direct_opener = build_opener(ProxyHandler({})) if bypass_proxy else None
        self.max_output_tokens = max_output_tokens
        self.max_retries = max_retries
        self.retry_delay_seconds = retry_delay_seconds

    def generate(
        self, prompt: str, *, system: str, format_json: bool = False
    ) -> Generation:
        options = {"temperature": 0, "seed": 42}
        if self.max_output_tokens is not None:
            options["num_predict"] = self.max_output_tokens
        body = {
            "model": self.model,
            "system": system,
            "prompt": prompt,
            "stream": False,
            "options": options,
        }
        if format_json:
            body["format"] = "json"
        payload = json.dumps(body).encode("utf-8")
        request = Request(
            self.endpoint,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        started = time.perf_counter()
        open_request = self._direct_opener.open if self._direct_opener else urlopen
        response_body: dict[str, object] | None = None
        for attempt in range(self.max_retries + 1):
            try:
                with open_request(request, timeout=self.timeout_seconds) as response:
                    response_body = json.loads(response.read().decode("utf-8"))
                break
            except HTTPError as error:
                if error.code in _RETRYABLE_STATUS_CODES and attempt < self.max_retries:
                    if self.retry_delay_seconds > 0:
                        time.sleep(self.retry_delay_seconds)
                    continue
                raise RuntimeError(
                    f"Ollama generation failed for model {self.model!r}: {error}"
                ) from error
            except (URLError, TimeoutError, json.JSONDecodeError, OSError, http.client.HTTPException) as error:
                if attempt < self.max_retries:
                    if self.retry_delay_seconds > 0:
                        time.sleep(self.retry_delay_seconds)
                    continue
                raise RuntimeError(
                    f"Ollama generation failed for model {self.model!r}: {error}"
                ) from error
        assert response_body is not None
        elapsed = time.perf_counter() - started
        text = response_body.get("response")
        if not isinstance(text, str) or not text.strip():
            raise RuntimeError(
                f"Ollama returned no generated text for model {self.model!r}"
            )
        return Generation(
            text=text.strip(),
            prompt_tokens=int(response_body.get("prompt_eval_count", 0) or 0),
            output_tokens=int(response_body.get("eval_count", 0) or 0),
            elapsed_seconds=elapsed,
        )
