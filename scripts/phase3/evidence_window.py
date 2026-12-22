"""Select a compact, product-specific evidence window without modifying the trace."""
from collections.abc import Iterable
from typing import Any

_FIELDS = {
    "display": ("standing screen display size", "screen size", "max screen resolution", "screen resolution"),
    "ram": ("ram memory installed size", "ram", "computer memory type"),
    "storage": ("hard disk size", "hard drive", "storage"),
    "battery": ("average battery life (in hours)", "battery life"),
    "weight_portability": ("item weight", "weight"),
    "performance": ("processor", "cpu model", "cpu speed"),
    "operating_system": ("operating system",),
}


def select_citations(rows: list[dict[str, Any]], targets: Iterable[str], limit: int = 3) -> list[dict[str, Any]]:
    """Allocate one slot per requested attribute first, then retain source order."""
    if limit <= 0:
        return []
    chosen = []
    seen = set()
    valid = [r for r in rows if str(r.get("quote") or r.get("sentence_text") or "").strip()]
    for attr in dict.fromkeys(targets):
        fields = _FIELDS.get(attr, ())
        candidates = []
        for row in valid:
            source = str(row.get("source", "")).lower()
            field = source.removeprefix("metadata.details.")
            if source.startswith("metadata.details.") and fields:
                if field not in fields:
                    continue
                priority = fields.index(field)
            elif (row.get("attribute") or row.get("aspect_category")) == attr:
                priority = len(fields)
            else:
                continue
            candidates.append((priority, row))
        if candidates:
            chosen.append(min(candidates, key=lambda pair: pair[0])[1])
    result = []
    for row in chosen + valid:
        key = (row.get("source"), row.get("quote") or row.get("sentence_text"))
        if key not in seen:
            seen.add(key)
            result.append(row)
            if len(result) == limit:
                break
    return result
