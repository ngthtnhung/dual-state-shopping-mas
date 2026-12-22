from __future__ import annotations

import html
import re

_BR_TAG_RE = re.compile(r"<\s*br\s*/?\s*>", re.IGNORECASE)
_BLOCK_CLOSE_TAG_RE = re.compile(
    r"</(?:p|div|li|tr|h[1-6]|ul|ol)\s*>",
    re.IGNORECASE,
)
_HTML_TAG_RE = re.compile(r"</?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\s*/?>")
_LINE_WS_RE = re.compile(r"[ \t]*\n[ \t]*")
_MULTI_NEWLINE_RE = re.compile(r"\n{3,}")


def clean_html_text(text: str) -> str:
    """Normalize raw HTML tags (especially <br />) and entities into clean plain text."""
    if not text:
        return text
    if "<" not in text and "&" not in text and "\r" not in text:
        return text

    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    if "<" in cleaned:
        cleaned = _BR_TAG_RE.sub("\n", cleaned)
        cleaned = _BLOCK_CLOSE_TAG_RE.sub("\n", cleaned)
        cleaned = _HTML_TAG_RE.sub("", cleaned)
    if "&" in cleaned:
        cleaned = html.unescape(cleaned)
    if "\n" in cleaned:
        cleaned = _LINE_WS_RE.sub("\n", cleaned)
        cleaned = _MULTI_NEWLINE_RE.sub("\n\n", cleaned)
        cleaned = cleaned.strip("\n")
    return cleaned
