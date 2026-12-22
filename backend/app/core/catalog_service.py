from __future__ import annotations

import json
import re
import sqlite3
import threading
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from scripts.phase1.text_utils import clean_html_text
from scripts.phase2.catalog_profiler import CatalogProfiler
from scripts.phase2.query_analyzer import QueryAnalyzer
from scripts.phase2.types import CatalogState, QueryState

_MOJIBAKE_MARKERS = ("Ã", "â€", "Â")
_CP1252_RUN_RE = re.compile(
    r"[\x80-\xff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc"
    r"\u2013-\u201a\u201c-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]{2,}"
)
_TRUNCATED_INCH_RE = re.compile(r"(\d+(?:\.\d+)?)â€\s?(?=\s|$)")
_TRUNCATED_QUOTE_RE = re.compile(r"â€\s?(?=\s|[,.)]|$)")
_STRAY_CAP_A_DIGIT_RE = re.compile(r"(?<=\d)Â(?=\s)")
_STRAY_CAP_A_RE = re.compile(r"\s*Â\s*")


def sanitize_text(value: str) -> str:
    """Repair intact UTF-8 mojibake and truncated Amazon encoding artifacts."""
    if not value or value.isascii():
        return value
    if not any(marker in value for marker in _MOJIBAKE_MARKERS):
        return value

    def _repair_chunk(match: re.Match[str]) -> str:
        chunk = match.group(0)
        for encoding in ("cp1252", "latin-1"):
            try:
                raw = chunk.encode(encoding)
                decoded = raw.decode("utf-8")
                return decoded
            except (UnicodeEncodeError, UnicodeDecodeError):
                continue
        return chunk

    repaired = _CP1252_RUN_RE.sub(_repair_chunk, value)
    if any(marker in repaired for marker in _MOJIBAKE_MARKERS):
        repaired = _TRUNCATED_INCH_RE.sub(r'\1"', repaired)
        repaired = _TRUNCATED_QUOTE_RE.sub('"', repaired)
        repaired = _STRAY_CAP_A_DIGIT_RE.sub("", repaired)
        repaired = _STRAY_CAP_A_RE.sub(" ", repaired)
    return repaired


def clean_catalog_text(value: str) -> str:
    """Repair mojibake and strip raw HTML tags/entities from catalog strings."""
    return clean_html_text(sanitize_text(value))


def _format_detail_value(key: str, value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return clean_catalog_text(value.strip())
    if isinstance(value, dict):
        parts: list[str] = []
        is_rank = "rank" in key.casefold()
        for subk, subv in value.items():
            subk_clean = clean_catalog_text(re.sub(r"\s+", " ", str(subk)).strip())
            if isinstance(subv, int) and is_rank:
                parts.append(f"{subk_clean}: #{subv}")
            else:
                subv_clean = clean_catalog_text(str(subv).strip())
                parts.append(f"{subk_clean}: {subv_clean}")
        return "; ".join(part for part in parts if part)
    if isinstance(value, list):
        items = [
            clean_catalog_text(str(item).strip())
            for item in value
            if item is not None and str(item).strip()
        ]
        return "; ".join(items)
    return str(value)


def _key_quality_score(key: str) -> tuple[int, int, str]:
    words = [w for w in key.split() if w]
    title_words = sum(1 for w in words if w[0].isupper())
    upper_chars = sum(1 for c in key if c.isupper())
    return (title_words, upper_chars, key)


def sanitize_details(details: Any) -> dict[str, str]:
    """Normalize detail keys (folding case-variant duplicates) and format nested values."""
    if not isinstance(details, dict):
        return {}
    buckets: dict[str, tuple[str, list[str]]] = {}
    for raw_key, raw_val in details.items():
        clean_key = clean_catalog_text(re.sub(r"\s+", " ", str(raw_key)).strip())
        if not clean_key:
            continue
        folded = clean_key.casefold()
        formatted = _format_detail_value(clean_key, raw_val)
        if folded not in buckets:
            buckets[folded] = (clean_key, [formatted] if formatted else [])
        else:
            prev_key, vals = buckets[folded]
            best_key = (
                clean_key
                if _key_quality_score(clean_key) > _key_quality_score(prev_key)
                else prev_key
            )
            if formatted and formatted not in vals:
                vals.append(formatted)
            buckets[folded] = (best_key, vals)

    return {
        best_key: "; ".join(vals) if vals else ""
        for best_key, vals in buckets.values()
    }


def _pick_primary_image(images: Any) -> str | None:
    if not isinstance(images, list) or not images:
        return None
    main_img = next(
        (img for img in images if isinstance(img, dict) and img.get("variant") == "MAIN"),
        None,
    )
    chosen = main_img if main_img is not None else (images[0] if isinstance(images[0], dict) else None)
    if chosen is None:
        return None
    for key in ("hi_res", "large", "thumb"):
        url = chosen.get(key)
        if isinstance(url, str) and url.strip():
            return url.strip()
    return None


def _clean_str_list(values: Any) -> list[str]:
    if isinstance(values, str):
        text = clean_catalog_text(values.strip())
        return [text] if text else []
    if not isinstance(values, list):
        return []
    cleaned: list[str] = []
    for item in values:
        if item is None:
            continue
        text = clean_catalog_text(str(item).strip())
        if text:
            cleaned.append(text)
    return cleaned


@dataclass(frozen=True)
class CatalogCard:
    parent_asin: str
    title: str
    store: str | None
    categories: list[str]
    price: float | None
    average_rating: float
    rating_number: int
    primary_image: str | None
    specs: dict[str, str]
    ram_gb: float | None
    storage_gb: float | None
    display_in: float | None
    battery_hr: float | None
    weight_g: float | None


@dataclass(frozen=True)
class CatalogFacets:
    total_products: int
    priced_count: int
    unpriced_count: int
    stores: list[dict[str, Any]]
    categories: list[dict[str, Any]]
    price_min: float | None
    price_max: float | None
    ram_options_gb: list[int]
    storage_options_gb: list[int]
    display_options_in: list[float]


@dataclass(frozen=True)
class CatalogPage:
    items: list[CatalogCard]
    total: int
    page: int
    page_size: int
    facets: CatalogFacets


@dataclass(frozen=True)
class ProductDetail:
    parent_asin: str
    title: str
    store: str | None
    main_category: str | None
    categories: list[str]
    price: float | None
    average_rating: float
    rating_number: int
    primary_image: str | None
    images: list[dict[str, Any]]
    features: list[str]
    description: list[str]
    details: dict[str, str]
    specs: dict[str, str]


@dataclass(frozen=True)
class _CatalogEntry:
    rowid: int
    card: CatalogCard
    store_key: str
    category_keys: frozenset[str]
    search_blob: str


class CatalogService:
    """Thread-safe storefront catalog service and CatalogProfiler wrapper."""

    def __init__(
        self,
        catalog_path: str | Path,
        *,
        max_candidates: int = 40,
        index_path: str | Path | None = None,
    ) -> None:
        self.catalog_path = Path(catalog_path)
        self.max_candidates = max_candidates
        self.index_path = Path(index_path) if index_path is not None else None
        self._profiler = CatalogProfiler(
            self.catalog_path,
            max_candidates=max_candidates,
            index_path=self.index_path,
        )
        self._sqlite_lock = threading.RLock()
        self._lifecycle_lock = threading.RLock()
        self._ro_lock = threading.Lock()
        self._ro_connections: list[sqlite3.Connection] = []
        self._thread_local = threading.local()
        self._generation: int = 0
        self._entries: list[_CatalogEntry] = []
        self._entries_by_sort: dict[str, list[_CatalogEntry]] = {}
        self._entry_by_asin: dict[str, _CatalogEntry] = {}
        self._facets: CatalogFacets = CatalogFacets(
            total_products=0,
            priced_count=0,
            unpriced_count=0,
            stores=[],
            categories=[],
            price_min=None,
            price_max=None,
            ram_options_gb=[],
            storage_options_gb=[],
            display_options_in=[],
        )
        self._ready = False

    @property
    def profiler(self) -> CatalogProfiler:
        return self._profiler

    @property
    def ready(self) -> bool:
        return self._ready

    @property
    def product_count(self) -> int:
        return len(self._entries)

    def startup(self) -> None:
        with self._lifecycle_lock:
            if self._ready:
                return
            with self._sqlite_lock:
                try:
                    self._profiler.prepare()
                    db = self._profiler._ensure_index()
                    self._populate_from_db(db)
                    self._generation += 1
                    self._ready = True
                except Exception:
                    self._profiler.close()
                    raise

    def _populate_from_db(self, db: Any) -> None:
        cursor = db.execute(
            "SELECT id, parent_asin, product_json, specs_json, rating, price, "
            "ram_gb, storage_gb, display_in, battery_hr, weight_g FROM products"
        )

        raw_rows: list[tuple[Any, ...]] = []
        store_variants: dict[str, Counter[str]] = {}
        category_counts: Counter[str] = Counter()
        ram_counts: Counter[int] = Counter()
        storage_counts: Counter[int] = Counter()
        display_counts: Counter[float] = Counter()
        priced_count = 0
        unpriced_count = 0
        price_min: float | None = None
        price_max: float | None = None

        for (
            row_id,
            parent_asin_col,
            product_json,
            specs_json,
            rating_col,
            price_col,
            ram_col,
            storage_col,
            display_col,
            battery_col,
            weight_col,
        ) in cursor:
            product = json.loads(product_json)
            specs = json.loads(specs_json)
            parent_asin = str(parent_asin_col or product.get("parent_asin") or "")
            raw_store = product.get("store")
            if isinstance(raw_store, str) and raw_store.strip():
                clean_store = clean_catalog_text(raw_store.strip())
                store_variants.setdefault(clean_store.casefold(), Counter())[clean_store] += 1
            raw_rows.append(
                (
                    int(row_id),
                    parent_asin,
                    product,
                    specs,
                    float(rating_col) if isinstance(rating_col, (int, float)) else 0.0,
                    float(price_col) if isinstance(price_col, (int, float)) else None,
                    float(ram_col) if isinstance(ram_col, (int, float)) else None,
                    float(storage_col) if isinstance(storage_col, (int, float)) else None,
                    float(display_col) if isinstance(display_col, (int, float)) else None,
                    float(battery_col) if isinstance(battery_col, (int, float)) else None,
                    float(weight_col) if isinstance(weight_col, (int, float)) else None,
                )
            )

        canonical_store_map: dict[str, str] = {}
        store_totals: list[tuple[str, int]] = []
        for key, variants in store_variants.items():
            canonical = max(
                variants.items(),
                key=lambda item: (any(ch.isupper() for ch in item[0]), item[1], _key_quality_score(item[0])),
            )[0]
            canonical_store_map[key] = canonical
            store_totals.append((canonical, sum(variants.values())))
        store_totals.sort(key=lambda item: (-item[1], item[0].casefold()))

        entries: list[_CatalogEntry] = []
        entry_by_asin: dict[str, _CatalogEntry] = {}

        for (
            row_id,
            parent_asin,
            product,
            specs,
            rating_val,
            price_val,
            ram_gb,
            storage_gb,
            display_in,
            battery_hr,
            weight_g,
        ) in raw_rows:
            raw_store = product.get("store")
            store_key = ""
            store_label: str | None = None
            if isinstance(raw_store, str) and raw_store.strip():
                clean_store = clean_catalog_text(raw_store.strip())
                store_key = clean_store.casefold()
                store_label = canonical_store_map.get(store_key, clean_store)

            categories = _clean_str_list(product.get("categories"))
            for cat in categories:
                category_counts[cat] += 1

            if price_val is not None:
                priced_count += 1
                price_min = price_val if price_min is None else min(price_min, price_val)
                price_max = price_val if price_max is None else max(price_max, price_val)
            else:
                unpriced_count += 1

            if ram_gb is not None and 1 <= ram_gb <= 512 and ram_gb.is_integer():
                ram_counts[int(ram_gb)] += 1
            if storage_gb is not None and storage_gb >= 16 and storage_gb.is_integer():
                storage_counts[int(storage_gb)] += 1
            if display_in is not None and 8.0 <= display_in <= 24.0:
                display_counts[round(display_in, 1)] += 1

            title = clean_catalog_text(str(product.get("title") or "").strip())
            rating_number_raw = product.get("rating_number")
            rating_number = int(rating_number_raw) if isinstance(rating_number_raw, (int, float)) else 0
            primary_image = _pick_primary_image(product.get("images"))

            card = CatalogCard(
                parent_asin=parent_asin,
                title=title,
                store=store_label,
                categories=categories,
                price=price_val,
                average_rating=rating_val,
                rating_number=rating_number,
                primary_image=primary_image,
                specs=specs,
                ram_gb=ram_gb,
                storage_gb=storage_gb,
                display_in=display_in,
                battery_hr=battery_hr,
                weight_g=weight_g,
            )

            features_text = " ".join(_clean_str_list(product.get("features"))[:5])
            specs_text = " ".join(f"{k} {v}" for k, v in specs.items())
            blob = " ".join(
                part for part in (
                    parent_asin,
                    title,
                    store_label or "",
                    " ".join(categories),
                    specs_text,
                    features_text,
                ) if part
            ).casefold()

            entry = _CatalogEntry(
                rowid=row_id,
                card=card,
                store_key=store_key,
                category_keys=frozenset(cat.casefold() for cat in categories),
                search_blob=blob,
            )
            entries.append(entry)
            if parent_asin and parent_asin not in entry_by_asin:
                entry_by_asin[parent_asin] = entry

        self._entries = entries
        self._entries_by_sort = {
            "rating": sorted(
                entries,
                key=lambda e: (-e.card.average_rating, -e.card.rating_number, e.card.parent_asin),
            ),
            "reviews": sorted(
                entries,
                key=lambda e: (-e.card.rating_number, -e.card.average_rating, e.card.parent_asin),
            ),
            "price_asc": sorted(
                entries,
                key=lambda e: (
                    e.card.price is None,
                    e.card.price if e.card.price is not None else 0.0,
                    -e.card.average_rating,
                    e.card.parent_asin,
                ),
            ),
            "price_desc": sorted(
                entries,
                key=lambda e: (
                    e.card.price is None,
                    -(e.card.price if e.card.price is not None else 0.0),
                    -e.card.average_rating,
                    e.card.parent_asin,
                ),
            ),
        }
        self._entry_by_asin = entry_by_asin

        top_stores = [
            {"value": name, "count": count}
            for name, count in store_totals[:30]
        ]
        top_categories = [
            {"value": name, "count": count}
            for name, count in category_counts.most_common(30)
        ]
        common_ram = sorted(k for k, cnt in ram_counts.items() if cnt >= 20)
        common_storage = sorted(k for k, cnt in storage_counts.items() if cnt >= 20)
        common_display = sorted(k for k, cnt in display_counts.items() if cnt >= 20)

        self._facets = CatalogFacets(
            total_products=len(entries),
            priced_count=priced_count,
            unpriced_count=unpriced_count,
            stores=top_stores,
            categories=top_categories,
            price_min=price_min,
            price_max=price_max,
            ram_options_gb=common_ram,
            storage_options_gb=common_storage,
            display_options_in=common_display,
        )

    def _close_ro_connections(self) -> None:
        with self._ro_lock:
            conns = self._ro_connections
            self._ro_connections = []
        for conn in conns:
            try:
                conn.close()
            except sqlite3.Error:
                pass

    def _get_thread_ro_conn(self) -> sqlite3.Connection | None:
        gen = self._generation
        if getattr(self._thread_local, "generation", None) == gen:
            cached = getattr(self._thread_local, "conn", None)
            if cached is not None:
                return cached
        conn = self._profiler.open_readonly_connection()
        if conn is None:
            return None
        with self._ro_lock:
            if self._generation != gen:
                conn.close()
                return None
            self._ro_connections.append(conn)
        self._thread_local.generation = gen
        self._thread_local.conn = conn
        return conn

    def shutdown(self) -> None:
        with self._lifecycle_lock:
            self._ready = False
            self._generation += 1
            self._close_ro_connections()
            with self._sqlite_lock:
                self._profiler.close()
            self._entries = []
            self._entries_by_sort = {}
            self._entry_by_asin = {}

    def _ensure_ready(self) -> None:
        if self._ready:
            return
        with self._lifecycle_lock:
            if not self._ready:
                self.startup()

    def get_facets(self) -> CatalogFacets:
        self._ensure_ready()
        return self._facets

    def get_card(self, parent_asin: str) -> CatalogCard | None:
        self._ensure_ready()
        entry = self._entry_by_asin.get(parent_asin)
        return entry.card if entry is not None else None

    def list_products(
        self,
        q: str | None = None,
        store: str | None = None,
        category: str | None = None,
        min_price: float | None = None,
        max_price: float | None = None,
        include_unpriced: bool = True,
        min_rating: float | None = None,
        min_ram_gb: int | None = None,
        min_storage_gb: int | None = None,
        min_display_in: float | None = None,
        sort_by: str = "rating",
        page: int = 1,
        page_size: int = 24,
    ) -> CatalogPage:
        self._ensure_ready()
        if page < 1:
            raise ValueError("page must be >= 1")
        if page_size < 1 or page_size > 100:
            raise ValueError("page_size must be between 1 and 100")

        tokens = [tok for tok in re.findall(r"[a-z0-9]+", q.casefold()) if tok] if q and q.strip() else []
        store_filter = store.strip().casefold() if store and store.strip() else None
        cat_filter = category.strip().casefold() if category and category.strip() else None

        ordered = self._entries_by_sort.get(sort_by) or self._entries_by_sort.get("rating", self._entries)
        has_filters = any(
            (
                bool(tokens),
                store_filter is not None,
                cat_filter is not None,
                min_price is not None,
                max_price is not None,
                not include_unpriced,
                min_rating is not None,
                min_ram_gb is not None,
                min_storage_gb is not None,
                min_display_in is not None,
            )
        )

        start = (page - 1) * page_size
        end = start + page_size

        if not has_filters:
            return CatalogPage(
                items=[entry.card for entry in ordered[start:end]],
                total=len(ordered),
                page=page,
                page_size=page_size,
                facets=self._facets,
            )

        matched: list[CatalogCard] = []
        for entry in ordered:
            card = entry.card
            if store_filter and entry.store_key != store_filter:
                continue
            if cat_filter and cat_filter not in entry.category_keys:
                continue
            if card.price is None:
                if not include_unpriced:
                    continue
            else:
                if min_price is not None and card.price < min_price:
                    continue
                if max_price is not None and card.price > max_price:
                    continue
            if min_rating is not None and card.average_rating < min_rating:
                continue
            if min_ram_gb is not None and (card.ram_gb is None or card.ram_gb < min_ram_gb):
                continue
            if min_storage_gb is not None and (card.storage_gb is None or card.storage_gb < min_storage_gb):
                continue
            if min_display_in is not None and (card.display_in is None or card.display_in < min_display_in):
                continue
            if tokens and not all(tok in entry.search_blob for tok in tokens):
                continue
            matched.append(card)

        return CatalogPage(
            items=matched[start:end],
            total=len(matched),
            page=page,
            page_size=page_size,
            facets=self._facets,
        )

    def get_product(self, parent_asin: str) -> ProductDetail | None:
        self._ensure_ready()
        entry = self._entry_by_asin.get(parent_asin)
        if entry is None:
            return None
        return self._fetch_product_row(entry.rowid, entry.card)

    def _fetch_product_row(self, rowid: int, card: CatalogCard) -> ProductDetail | None:
        ro_conn = self._get_thread_ro_conn()
        if ro_conn is not None:
            row = ro_conn.execute(
                "SELECT product_json, specs_json FROM products WHERE id = ?",
                (rowid,),
            ).fetchone()
        else:
            with self._sqlite_lock:
                db = self._profiler._ensure_index()
                row = db.execute(
                    "SELECT product_json, specs_json FROM products WHERE id = ?",
                    (rowid,),
                ).fetchone()
        if row is None:
            return None
        product = json.loads(row[0])
        specs = json.loads(row[1])

        images = [
            img for img in (product.get("images") or []) if isinstance(img, dict)
        ]
        raw_main_cat = product.get("main_category")
        main_category = (
            clean_catalog_text(raw_main_cat.strip())
            if isinstance(raw_main_cat, str) and raw_main_cat.strip()
            else None
        )

        return ProductDetail(
            parent_asin=card.parent_asin,
            title=card.title,
            store=card.store,
            main_category=main_category,
            categories=card.categories,
            price=card.price,
            average_rating=card.average_rating,
            rating_number=card.rating_number,
            primary_image=card.primary_image,
            images=images,
            features=_clean_str_list(product.get("features")),
            description=_clean_str_list(product.get("description")),
            details=sanitize_details(product.get("details")),
            specs=specs,
        )

    def retrieve_for_query(self, query_state: QueryState) -> CatalogState:
        self._ensure_ready()
        if not QueryAnalyzer.search_terms(query_state.text):
            return CatalogState(
                candidates=[],
                preliminary_candidate_count=0,
                completeness={},
                entropy={},
            )
        ro_conn = self._get_thread_ro_conn()
        if ro_conn is not None:
            return self._profiler.retrieve(query_state, conn=ro_conn)
        with self._sqlite_lock:
            return self._profiler.retrieve(query_state)
