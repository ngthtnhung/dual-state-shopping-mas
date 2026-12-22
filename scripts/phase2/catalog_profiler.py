from __future__ import annotations

import gzip
import heapq
import json
import math
import os
import re
import sqlite3
import tempfile
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Any, Iterator

from scripts.phase2.query_analyzer import QueryAnalyzer, SUPPORTED_ATTRIBUTES
from scripts.phase2.types import (
    CandidateProfile,
    CatalogState,
    HardConstraint,
    QueryState,
)

_CATALOG_SCHEMA_VERSION = "3"
_CONSTRAINT_COLUMNS: dict[str, str] = {
    "price": "price",
    "ram": "ram_gb",
    "storage": "storage_gb",
    "display": "display_in",
    "battery": "battery_hr",
    "weight_portability": "weight_g",
}


_SPEC_PATTERNS: dict[str, tuple[re.Pattern[str], ...]] = {
    "display": (
        re.compile(r"(?P<value>\d+(?:\.\d+)?\s*(?:inches|inch|in\.|\"))", re.I),
        re.compile(r"(?P<value>\d{3,4}\s*[x×]\s*\d{3,4}(?:\s*(?:pixels|px))?)", re.I),
        re.compile(r"(?P<value>(?:oled|ips|lcd|fhd|uhd|4k)\s*(?:display|screen)?)", re.I),
    ),
    "ram": (
        re.compile(r"(?:ram|memory(?: installed size)?)\s*(?:is|:|-)?\s*(?P<value>\d+(?:\.\d+)?\s*(?:gb|tb)(?:\s*(?:ddr[345]|lpddr[345]))?)", re.I),
        re.compile(r"(?P<value>\d+(?:\.\d+)?\s*(?:gb|tb))\s*(?:of\s*)?(?:ram|memory)\b", re.I),
    ),
    "battery": (
        re.compile(r"(?P<value>\d+(?:\.\d+)?\s*(?:hours?|hrs?))\s*(?:of\s*)?(?:battery\s*)?(?:life|runtime)?", re.I),
        re.compile(r"(?P<value>\d+(?:\.\d+)?\s*(?:mah|wh|watt[- ]?hours?))", re.I),
    ),
    "weight_portability": (
        re.compile(r"(?:item\s*)?weight\s*(?:is|:|-)?\s*(?P<value>\d+(?:\.\d+)?\s*(?:pounds?|lbs?|ounces?|oz|kilograms?|kg|grams?|g)\b)", re.I),
        re.compile(r"(?P<value>\d+(?:\.\d+)?\s*(?:pounds?|lbs?|ounces?|oz|kilograms?|kg|grams?|g)\b)", re.I),
    ),
    "storage": (
        re.compile(r"(?:hard (?:drive|disk) size|storage|ssd|hdd|emmc)\s*(?:is|:|-)?\s*(?P<value>\d+(?:\.\d+)?\s*(?:gb|tb))", re.I),
        re.compile(r"(?P<value>\d+(?:\.\d+)?\s*(?:gb|tb))\s*(?:ssd|hdd|emmc|storage)\b", re.I),
    ),
}

_DETAIL_KEYS: dict[str, tuple[str, ...]] = {
    "display": ("screen size", "standing screen display size", "max screen resolution", "screen resolution"),
    "ram": ("ram memory installed size", "computer memory type", "ram", "memory"),
    "battery": ("battery", "battery life", "average battery life (in hours)"),
    "weight_portability": ("item weight", "weight"),
    "storage": ("hard disk size", "hard drive", "storage"),
}


def _iter_records(path: Path) -> Iterator[dict[str, Any]]:
    opener = gzip.open if path.suffix.casefold() == ".gz" else open
    with opener(path, "rt", encoding="utf-8") as source:
        for line_number, line in enumerate(source, start=1):
            if not line.strip():
                continue
            record = json.loads(line)
            if not isinstance(record, dict):
                raise ValueError(f"Expected a JSON object at {path}:{line_number}")
            yield record


def _flatten(value: Any, prefix: str = "") -> Iterator[tuple[str, str]]:
    if isinstance(value, str):
        yield prefix, value
    elif isinstance(value, dict):
        for key, nested in value.items():
            key_text = f"{prefix}.{key}" if prefix else str(key)
            yield from _flatten(nested, key_text)
    elif isinstance(value, list):
        for index, nested in enumerate(value):
            yield from _flatten(nested, f"{prefix}[{index}]")
    elif value is not None and isinstance(value, (int, float)):
        yield prefix, str(value)


def _normalize_value(value: str) -> str:
    value = re.sub(r"\s+", " ", value.casefold()).strip()
    value = value.replace("inches", "inch").replace("lbs", "lb")
    return value


def _diversity_key(attribute: str, value: str) -> str:
    if attribute == "price":
        match = re.search(r"\d+(?:\.\d+)?", value)
        return f"{float(match.group(0)):g} usd" if match else _normalize_value(value)
    if attribute in {"ram", "storage"}:
        match = re.search(r"(\d+(?:\.\d+)?)\s*(tb|gb)", value, re.I)
        if match:
            number = float(match.group(1))
            if match.group(2).casefold() == "tb":
                number *= 1024
            return f"{number:g} gb"
    if attribute == "display":
        match = re.search(r"(\d+(?:\.\d+)?)\s*(?:inches|inch|in\.|\")", value, re.I)
        if match:
            return f"{float(match.group(1)):g} inch"
        match = re.search(r"\d{3,4}\s*[x×]\s*\d{3,4}", value, re.I)
        if match:
            return re.sub(r"\s+", "", match.group(0).casefold().replace("×", "x"))
    if attribute in {"battery", "weight_portability"}:
        match = re.search(
            r"(\d+(?:\.\d+)?)\s*(hours?|hrs?|mah|wh|pounds?|lbs?|ounces?|oz|kilograms?|kg|grams?|g)\b",
            value,
            re.I,
        )
        if match:
            unit = match.group(2).casefold()
            unit = {"hours": "hour", "hrs": "hour", "lb": "pound", "lbs": "pound",
                    "pounds": "pound", "ounces": "ounce", "oz": "ounce",
                    "kilograms": "kg", "grams": "g"}.get(unit, unit)
            return f"{float(match.group(1)):g} {unit}"
    return _normalize_value(value.split(";")[0])


def _extract_specs(product: dict[str, Any]) -> tuple[dict[str, str], list[dict[str, Any]]]:
    fields = list(_flatten(product.get("details"), "details"))
    fields.extend(_flatten(product.get("features"), "features"))
    fields.extend(_flatten(product.get("description"), "description"))
    fields.extend(_flatten(product.get("title"), "title"))
    specs: dict[str, list[str]] = {}
    evidence: list[dict[str, Any]] = []
    details = product.get("details")
    if isinstance(details, dict):
        for attribute, keys in _DETAIL_KEYS.items():
            for key, value in details.items():
                if str(key).casefold() in keys:
                    value_text = str(value)
                    if value_text.strip():
                        specs.setdefault(attribute, []).append(value_text)
                        evidence.append(
                            {
                                "kind": "specification",
                                "attribute": attribute,
                                "source": f"metadata.details.{key}",
                                "quote": value_text,
                            }
                        )

    for field_name, text in fields:
        for attribute, patterns in _SPEC_PATTERNS.items():
            if attribute == "display" and "dimensions" in field_name.lower():
                continue
            for pattern in patterns:
                for match in pattern.finditer(text):
                    value = match.group("value")
                    if value:
                        specs.setdefault(attribute, []).append(value)
                        evidence.append(
                            {
                                "kind": "specification",
                                "attribute": attribute,
                                "source": f"metadata.{field_name}",
                                "quote": text[max(0, match.start() - 70):match.end() + 70],
                                "value": value,
                            }
                        )

    result = {
        attribute: "; ".join(dict.fromkeys(value.strip() for value in values if value.strip()))
        for attribute, values in specs.items()
    }
    price = product.get("price")
    if isinstance(price, (int, float)):
        result["price"] = f"{price:g} USD"
        evidence.append(
            {
                "kind": "specification",
                "attribute": "price",
                "source": "metadata.price",
                "quote": str(price),
                "value": str(price),
            }
        )
    return result, evidence


def _numeric_spec(candidate: CandidateProfile, attribute: str) -> float | None:
    if attribute == "price":
        value = candidate.product.get("price")
        return float(value) if isinstance(value, (int, float)) else None
    text = candidate.specs.get(attribute, "")
    if attribute in {"ram", "storage"}:
        match = re.search(r"(\d+(?:\.\d+)?)\s*(tb|gb)\b", text, re.I)
        if not match:
            return None
        number = float(match.group(1))
        return number * 1024 if match.group(2).casefold() == "tb" else number
    if attribute == "display":
        match = re.search(r"(\d+(?:\.\d+)?)\s*(?:inches|inch|in\.|\")", text, re.I)
        return float(match.group(1)) if match else None
    if attribute == "battery":
        match = re.search(r"(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b", text, re.I)
        return float(match.group(1)) if match else None
    if attribute == "weight_portability":
        match = re.search(
            r"(\d+(?:\.\d+)?)\s*(pounds?|lbs?|ounces?|oz|kilograms?|kg|grams?|g)\b",
            text,
            re.I,
        )
        if not match:
            return None
        number = float(match.group(1))
        factors = {
            "pound": 453.59237, "pounds": 453.59237, "lb": 453.59237,
            "lbs": 453.59237, "ounce": 28.349523125, "ounces": 28.349523125,
            "oz": 28.349523125, "kilogram": 1000.0, "kilograms": 1000.0,
            "kg": 1000.0, "gram": 1.0, "grams": 1.0, "g": 1.0,
        }
        return number * factors[match.group(2).casefold()]
    return None


def _satisfies(candidate: CandidateProfile, constraint: HardConstraint) -> bool:
    value = _numeric_spec(candidate, constraint.attribute)
    if value is None:
        return False
    if constraint.operator == "gte":
        return value >= constraint.value
    if constraint.operator == "lte":
        return value <= constraint.value
    return math.isclose(value, constraint.value, rel_tol=0.03, abs_tol=0.1)


def _product_text(product: dict[str, Any]) -> str:
    return " ".join(value for _, value in _flatten(product)).casefold()


def _token_text(search_text: str) -> str:
    tokens = dict.fromkeys(re.findall(r"[a-z0-9]+", search_text))
    return f" {' '.join(tokens)} " if tokens else " "


class CatalogProfiler:
    """Retrieve products and profile metadata coverage and value diversity."""

    def __init__(
        self,
        catalog_path: str | Path,
        *,
        max_candidates: int = 40,
        index_path: str | Path | None = None,
    ) -> None:
        self.catalog_path = Path(catalog_path)
        if max_candidates < 1:
            raise ValueError("max_candidates must be greater than zero")
        self.max_candidates = max_candidates
        self.index_path = Path(index_path) if index_path is not None else None
        self._index_directory: tempfile.TemporaryDirectory[str] | None = None
        self._active_db_path: Path | None = None
        self._index: sqlite3.Connection | None = None
        self.index_build_seconds = 0.0

    @property
    def active_db_path(self) -> Path | None:
        return self._active_db_path

    def open_readonly_connection(self) -> sqlite3.Connection | None:
        """Open a thread-safe read-only connection when backed by an on-disk SQLite file."""
        if self._active_db_path is None or not self._active_db_path.is_file():
            return None
        uri = f"{self._active_db_path.resolve().as_uri()}?mode=ro"
        return sqlite3.connect(uri, uri=True, check_same_thread=False)

    def close(self) -> None:
        if self._index is not None:
            try:
                self._index.close()
            except sqlite3.Error:
                pass
            self._index = None
        self._active_db_path = None
        if self._index_directory is not None:
            try:
                self._index_directory.cleanup()
            except OSError:
                pass
            self._index_directory = None

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            pass

    @staticmethod
    def _is_index_valid(path: Path, expected_meta: dict[str, str]) -> bool:
        conn: sqlite3.Connection | None = None
        try:
            conn = sqlite3.connect(path)
            tables = {
                row[0]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            if not {"meta", "products", "products_fts"}.issubset(tables):
                return False
            meta_rows = dict(conn.execute("SELECT key, value FROM meta").fetchall())
            if any(meta_rows.get(k) != v for k, v in expected_meta.items()):
                return False
            expected_count = int(meta_rows.get("row_count", "-1"))
            if expected_count <= 0:
                return False
            qc_rows = conn.execute("PRAGMA quick_check(1)").fetchall()
            if qc_rows != [("ok",)]:
                return False
            count_row = conn.execute("SELECT COUNT(*) FROM products").fetchone()
            actual_count = int(count_row[0]) if count_row is not None else -1
            return actual_count == expected_count
        except (sqlite3.Error, ValueError):
            return False
        finally:
            if conn is not None:
                conn.close()

    def _build_index_into(
        self, database: sqlite3.Connection, expected_meta: dict[str, str]
    ) -> int:
        database.execute("PRAGMA journal_mode = OFF")
        database.execute("PRAGMA synchronous = OFF")
        database.execute("PRAGMA temp_store = MEMORY")
        database.execute(
            "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
        )
        database.execute(
            "CREATE TABLE products ("
            "id INTEGER PRIMARY KEY, parent_asin TEXT, product_json TEXT NOT NULL, "
            "specs_json TEXT NOT NULL, search_text TEXT NOT NULL, token_text TEXT NOT NULL, "
            "rating REAL, price REAL, "
            "ram_gb REAL, storage_gb REAL, display_in REAL, battery_hr REAL, weight_g REAL)"
        )
        database.execute(
            "CREATE VIRTUAL TABLE products_fts USING fts5(search_text, tokenize='unicode61')"
        )
        rows: list[tuple[Any, ...]] = []
        inserted_count = 0
        for product in _iter_records(self.catalog_path):
            specs, _ = _extract_specs(product)
            search_text = _product_text(product)
            token_text = _token_text(search_text)
            price_val = (
                float(product["price"])
                if isinstance(product.get("price"), (int, float))
                else None
            )
            cand = CandidateProfile(product, specs, [], 0.0)
            rows.append(
                (
                    product.get("parent_asin"),
                    json.dumps(product, ensure_ascii=True),
                    json.dumps(specs, ensure_ascii=True),
                    search_text,
                    token_text,
                    product.get("average_rating"),
                    price_val,
                    _numeric_spec(cand, "ram"),
                    _numeric_spec(cand, "storage"),
                    _numeric_spec(cand, "display"),
                    _numeric_spec(cand, "battery"),
                    _numeric_spec(cand, "weight_portability"),
                )
            )
            inserted_count += 1
            if len(rows) >= 256:
                self._insert_index_rows(database, rows)
                rows.clear()
        if rows:
            self._insert_index_rows(database, rows)
        meta_items = [*expected_meta.items(), ("row_count", str(inserted_count))]
        database.executemany(
            "INSERT INTO meta (key, value) VALUES (?, ?)",
            meta_items,
        )
        database.commit()
        return inserted_count

    def _ensure_index(self) -> sqlite3.Connection:
        if self._index is not None:
            return self._index
        started = time.perf_counter()
        st = self.catalog_path.stat()
        expected_meta = {
            "schema_version": _CATALOG_SCHEMA_VERSION,
            "source_size": str(st.st_size),
            "source_mtime_ns": str(st.st_mtime_ns),
        }

        if self.index_path is not None:
            if self.index_path.is_file() and self._is_index_valid(self.index_path, expected_meta):
                database = sqlite3.connect(self.index_path, check_same_thread=False)
                self._active_db_path = self.index_path
                self._index = database
                self.index_build_seconds = time.perf_counter() - started
                return database

            self.index_path.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = self.index_path.with_name(
                f"{self.index_path.name}.tmp.{os.getpid()}.{threading.get_ident()}"
            )
            if tmp_path.exists():
                tmp_path.unlink()
            build_conn: sqlite3.Connection | None = None
            try:
                build_conn = sqlite3.connect(tmp_path)
                self._build_index_into(build_conn, expected_meta)
                build_conn.close()
                build_conn = None
                os.replace(tmp_path, self.index_path)
            except Exception:
                if build_conn is not None:
                    build_conn.close()
                if tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)
                raise

            database = sqlite3.connect(self.index_path, check_same_thread=False)
            self._active_db_path = self.index_path
            self._index = database
            self.index_build_seconds = time.perf_counter() - started
            return database

        if st.st_size >= 16 * 1024 * 1024:
            self._index_directory = tempfile.TemporaryDirectory(prefix="phase2-catalog-")
            temp_index_path = Path(self._index_directory.name) / "catalog.sqlite"
            database = sqlite3.connect(temp_index_path, check_same_thread=False)
            self._active_db_path = temp_index_path
        else:
            database = sqlite3.connect(":memory:", check_same_thread=False)
            self._active_db_path = None

        try:
            self._build_index_into(database, expected_meta)
        except Exception:
            database.close()
            self._active_db_path = None
            if self._index_directory is not None:
                self._index_directory.cleanup()
                self._index_directory = None
            raise
        self._index = database
        self.index_build_seconds = time.perf_counter() - started
        return database

    def prepare(self) -> None:
        """Build the reusable search index before timing repeated query runs."""
        self._ensure_index()

    @staticmethod
    def _insert_index_rows(
        database: sqlite3.Connection, rows: list[tuple[Any, ...]]
    ) -> None:
        database.executemany(
            "INSERT INTO products "
            "(parent_asin, product_json, specs_json, search_text, token_text, rating, price, "
            "ram_gb, storage_gb, display_in, battery_hr, weight_g) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            rows,
        )
        last_id = database.execute("SELECT last_insert_rowid()").fetchone()[0]
        first_id = last_id - len(rows) + 1
        database.executemany(
            "INSERT INTO products_fts(rowid, search_text) VALUES (?, ?)",
            [
                (first_id + offset, row[3])
                for offset, row in enumerate(rows)
            ],
        )

    def retrieve(
        self,
        query: QueryState,
        *,
        conn: sqlite3.Connection | None = None,
    ) -> CatalogState:
        terms = QueryAnalyzer.search_terms(query.text)
        if not terms:
            raise RuntimeError(
                "Catalog retrieval requires at least one recognized query term"
            )
        database = conn if conn is not None else self._ensure_index()

        where_clauses = ["products_fts MATCH ?"]
        where_params: list[Any] = [
            " OR ".join(f'"{term.replace(chr(34), chr(34) * 2)}"' for term in terms)
        ]
        eq_checks: list[tuple[int, float]] = []
        col_index_map = {
            "price": 0,
            "ram_gb": 1,
            "storage_gb": 2,
            "display_in": 3,
            "battery_hr": 4,
            "weight_g": 5,
        }
        unsatisfiable = False
        for item in query.hard_constraints:
            col = _CONSTRAINT_COLUMNS.get(item.attribute)
            if col is None:
                unsatisfiable = True
                break
            if item.operator == "gte":
                where_clauses.append(f"p.{col} IS NOT NULL AND p.{col} >= ?")
                where_params.append(item.value)
            elif item.operator == "lte":
                where_clauses.append(f"p.{col} IS NOT NULL AND p.{col} <= ?")
                where_params.append(item.value)
            else:
                margin = max(abs(item.value) * 0.04, 0.2)
                where_clauses.append(f"p.{col} IS NOT NULL AND p.{col} >= ? AND p.{col} <= ?")
                where_params.append(item.value - margin)
                where_params.append(item.value + margin)
                eq_checks.append((col_index_map[col], item.value))

        best: list[tuple[float, str, int]] = []
        matched_count = 0

        if not unsatisfiable:
            match_count_sql = " + ".join(
                "CASE WHEN instr(p.token_text, ?) > 0 THEN 1 ELSE 0 END"
                for _ in terms
            )
            token_params = [f" {term} " for term in terms]
            where_sql = " AND ".join(where_clauses)
            cursor = database.execute(
                "SELECT p.id, p.parent_asin, p.rating, "
                "p.price, p.ram_gb, p.storage_gb, p.display_in, p.battery_hr, p.weight_g, "
                f"({match_count_sql}) AS matched_terms "
                "FROM products_fts AS f "
                "JOIN products AS p ON p.id = f.rowid "
                f"WHERE {where_sql}",
                [*token_params, *where_params],
            )
            for row in cursor:
                matched_terms = row[9]
                if not matched_terms:
                    continue
                if eq_checks:
                    num_vals = row[3:9]
                    if not all(
                        num_vals[idx] is not None
                        and math.isclose(float(num_vals[idx]), target, rel_tol=0.03, abs_tol=0.1)
                        for idx, target in eq_checks
                    ):
                        continue
                row_id = row[0]
                parent_asin = row[1]
                rating = row[2]
                matched_count += 1
                lexical = matched_terms / len(terms) if terms else 0.0
                rating_score = float(rating) / 5 if isinstance(rating, (int, float)) else 0.0
                retrieval_score = lexical * 0.85 + rating_score * 0.15
                heap_item = (retrieval_score, str(parent_asin or ""), int(row_id))
                if len(best) < self.max_candidates:
                    heapq.heappush(best, heap_item)
                elif heap_item > best[0]:
                    heapq.heapreplace(best, heap_item)

        candidates: list[CandidateProfile] = []
        for retrieval_score, _, row_id in sorted(best, reverse=True):
            row = database.execute(
                "SELECT product_json FROM products WHERE id = ?", (row_id,)
            ).fetchone()
            if row is None:
                raise RuntimeError(f"Catalog index lost product row {row_id}")
            product = json.loads(row[0])
            specs, evidence = _extract_specs(product)
            candidates.append(CandidateProfile(product, specs, evidence, retrieval_score))
        attributes = set(query.target_attributes) & SUPPORTED_ATTRIBUTES
        attributes.update(item.attribute for item in query.hard_constraints)
        completeness: dict[str, float] = {}
        entropy: dict[str, float] = {}
        for attribute in attributes:
            present = [candidate.specs.get(attribute, "") for candidate in candidates]
            count = sum(bool(value) for value in present)
            completeness[attribute] = count / len(candidates) if candidates else 0.0
            values = [value for value in present if value]
            frequencies = Counter(
                _diversity_key(attribute, value) for value in values
            )
            if len(frequencies) <= 1:
                entropy[attribute] = 0.0
            else:
                total = sum(frequencies.values())
                raw_entropy = -sum(
                    (frequency / total) * math.log(frequency / total)
                    for frequency in frequencies.values()
                )
                entropy[attribute] = raw_entropy / math.log(len(frequencies))
        return CatalogState(candidates, matched_count, completeness, entropy)
