from __future__ import annotations

import gzip
import json
import os
import sqlite3
import tempfile
import threading
from collections import OrderedDict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from scripts.phase1.review_absa_agent import ReviewABSAAgent
from scripts.phase1.text_utils import clean_html_text
from scripts.phase2.evidence_agents import ReviewEvidenceAgent
from scripts.phase2.types import CandidateProfile

_SCHEMA_VERSION = "2"


@dataclass(frozen=True)
class ReviewItem:
    review_id: int
    asin: str | None
    parent_asin: str
    rating: float | None
    title: str | None
    text: str
    timestamp: int | None
    helpful_vote: int
    verified_purchase: bool
    absa_tags: list[dict[str, Any]]


@dataclass(frozen=True)
class AspectSummary:
    aspect_category: str
    positive: int
    negative: int
    neutral: int
    conflict: int
    total: int


@dataclass(frozen=True)
class ReviewPage:
    parent_asin: str
    items: list[ReviewItem]
    total: int
    page: int
    page_size: int
    absa_summary: list[AspectSummary]
    absa_analyzed: bool


class ReviewService(ReviewEvidenceAgent):
    """Phase 2 review evidence agent with indexed Phase 1 reviews and cached ABSA."""

    def __init__(
        self,
        reviews_path: str | Path,
        model_dir: str | Path = "models/setfit-absa-laptops",
        *,
        index_path: str | Path | None = None,
        max_reviews_per_product: int = 8,
        max_candidates_for_reviews: int = 10,
        absa_batch_size: int = 128,
        cache_max_entries: int = 50_000,
        absa_max_concurrency: int = 1,
    ) -> None:
        if max_reviews_per_product < 1 or max_candidates_for_reviews < 1:
            raise ValueError("max_reviews_per_product and max_candidates_for_reviews must be >= 1")
        if absa_batch_size < 1:
            raise ValueError("absa_batch_size must be >= 1")
        if cache_max_entries < 1:
            raise ValueError("cache_max_entries must be >= 1")
        if absa_max_concurrency < 1:
            raise ValueError("absa_max_concurrency must be >= 1")

        super().__init__(
            reviews_path,
            model_dir=model_dir,
            max_reviews_per_product=max_reviews_per_product,
            inference_batch_size=absa_batch_size,
        )
        self.index_path = (
            Path(index_path)
            if index_path is not None
            else (Path(tempfile.gettempdir()) / "ecommerce_showcase_cache" / "reviews_index.sqlite")
        )
        self.max_candidates_for_reviews = max_candidates_for_reviews
        self.absa_batch_size = absa_batch_size
        self.cache_max_entries = cache_max_entries
        self.absa_max_concurrency = absa_max_concurrency

        self._db_lock = threading.Lock()
        self._absa_lock = threading.Lock()
        self._absa_semaphore = threading.Semaphore(absa_max_concurrency)
        self._conn: sqlite3.Connection | None = None
        self._absa_agent: ReviewABSAAgent | None = None
        self._absa_cache: OrderedDict[int, list[dict[str, Any]]] = OrderedDict()

        self.absa_cache_hits: int = 0
        self.absa_cache_misses: int = 0

    @property
    def ready(self) -> bool:
        return self._conn is not None

    @property
    def absa_loaded(self) -> bool:
        return self._absa_agent is not None

    def startup(self, preload_absa: bool = False) -> None:
        with self._db_lock:
            self._ensure_index()
        if preload_absa:
            with self._absa_lock:
                self._get_absa_agent()

    def shutdown(self) -> None:
        with self._db_lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    def _get_absa_agent(self) -> ReviewABSAAgent:
        if self._absa_agent is None:
            self._absa_agent = ReviewABSAAgent(
                model_dir=self.model_dir,
                batch_size=self.absa_batch_size,
            )
        return self._absa_agent

    def _ensure_index(self) -> sqlite3.Connection:
        if self._conn is not None:
            return self._conn
        if not self.review_path.is_file():
            raise FileNotFoundError(f"Reviews dataset not found: {self.review_path}")

        st = self.review_path.stat()
        expected_meta = {
            "schema_version": _SCHEMA_VERSION,
            "source_size": str(st.st_size),
            "source_mtime_ns": str(st.st_mtime_ns),
        }

        if self.index_path.is_file() and self._is_index_valid(self.index_path, expected_meta):
            conn = sqlite3.connect(self.index_path, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            self._conn = conn
            return conn

        self.index_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self.index_path.with_name(
            f"{self.index_path.name}.tmp.{os.getpid()}.{threading.get_ident()}"
        )
        if tmp_path.exists():
            tmp_path.unlink()

        build_conn: sqlite3.Connection | None = None
        try:
            build_conn = sqlite3.connect(tmp_path)
            build_conn.execute("PRAGMA journal_mode = OFF")
            build_conn.execute("PRAGMA synchronous = OFF")
            build_conn.execute("PRAGMA temp_store = MEMORY")
            build_conn.execute(
                "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
            )
            build_conn.execute(
                "CREATE TABLE reviews ("
                "id INTEGER PRIMARY KEY, "
                "parent_asin TEXT NOT NULL, "
                "asin TEXT, "
                "rating REAL, "
                "title TEXT, "
                "text TEXT NOT NULL, "
                "timestamp INTEGER, "
                "helpful_vote INTEGER NOT NULL DEFAULT 0, "
                "verified_purchase INTEGER NOT NULL DEFAULT 0, "
                "user_id TEXT"
                ")"
            )

            opener = gzip.open if self.review_path.suffix.casefold() == ".gz" else open
            batch: list[tuple[Any, ...]] = []
            inserted_count = 0
            with opener(self.review_path, "rt", encoding="utf-8") as source:
                for line in source:
                    if not line.strip():
                        continue
                    rec = json.loads(line)
                    parent_asin = rec.get("parent_asin")
                    if not isinstance(parent_asin, str) or not parent_asin:
                        continue
                    text = rec.get("text")
                    if not isinstance(text, str):
                        text = "" if text is None else str(text)
                    rating = rec.get("rating")
                    rating_val = float(rating) if isinstance(rating, (int, float)) else None
                    ts = rec.get("timestamp")
                    ts_val = int(ts) if isinstance(ts, (int, float)) else None
                    hv = rec.get("helpful_vote")
                    hv_val = int(hv) if isinstance(hv, (int, float)) else 0
                    vp = 1 if rec.get("verified_purchase") else 0
                    asin = rec.get("asin")
                    title = rec.get("title")
                    user_id = rec.get("user_id")
                    batch.append(
                        (
                            parent_asin,
                            str(asin) if asin is not None else None,
                            rating_val,
                            str(title) if title is not None else None,
                            text,
                            ts_val,
                            hv_val,
                            vp,
                            str(user_id) if user_id is not None else None,
                        )
                    )
                    inserted_count += 1
                    if len(batch) >= 5000:
                        build_conn.executemany(
                            "INSERT INTO reviews "
                            "(parent_asin, asin, rating, title, text, timestamp, helpful_vote, verified_purchase, user_id) "
                            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                            batch,
                        )
                        batch.clear()
                if batch:
                    build_conn.executemany(
                        "INSERT INTO reviews "
                        "(parent_asin, asin, rating, title, text, timestamp, helpful_vote, verified_purchase, user_id) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        batch,
                    )

            build_conn.execute(
                "CREATE INDEX idx_reviews_parent_helpful_ts "
                "ON reviews(parent_asin, helpful_vote DESC, timestamp DESC)"
            )
            meta_items = [*expected_meta.items(), ("row_count", str(inserted_count))]
            build_conn.executemany(
                "INSERT INTO meta (key, value) VALUES (?, ?)",
                meta_items,
            )
            build_conn.commit()
            build_conn.close()
            build_conn = None
            os.replace(tmp_path, self.index_path)
        except Exception:
            if build_conn is not None:
                build_conn.close()
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            raise

        conn = sqlite3.connect(self.index_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        self._conn = conn
        return conn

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
            if "meta" not in tables or "reviews" not in tables:
                return False
            has_index = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_reviews_parent_helpful_ts'"
            ).fetchone()
            if has_index is None:
                return False
            meta_rows = dict(conn.execute("SELECT key, value FROM meta").fetchall())
            if any(meta_rows.get(k) != v for k, v in expected_meta.items()):
                return False
            expected_count = int(meta_rows.get("row_count", "-1"))
            if expected_count < 0:
                return False
            qc_rows = conn.execute("PRAGMA quick_check(1)").fetchall()
            if qc_rows != [("ok",)]:
                return False
            count_row = conn.execute("SELECT COUNT(*) FROM reviews").fetchone()
            actual_count = int(count_row[0]) if count_row is not None else -1
            return actual_count == expected_count and actual_count > 0
        except (sqlite3.Error, ValueError):
            return False
        finally:
            if conn is not None:
                conn.close()

    def _analyze_and_cache(
        self, db_rows: Sequence[Mapping[str, Any]]
    ) -> dict[int, list[dict[str, Any]]]:
        results: dict[int, list[dict[str, Any]]] = {}
        missing_rows: list[Mapping[str, Any]] = []

        with self._absa_lock:
            for row in db_rows:
                review_id = int(row["id"])
                cached = self._absa_cache.get(review_id)
                if cached is not None:
                    self._absa_cache.move_to_end(review_id)
                    results[review_id] = [dict(tag) for tag in cached]
                    self.absa_cache_hits += 1
                elif not clean_html_text(str(row["text"] or "")).strip():
                    results[review_id] = []
                else:
                    missing_rows.append(row)

        if missing_rows:
            payloads = [
                {
                    "asin": row["asin"],
                    "parent_asin": row["parent_asin"],
                    "rating": row["rating"],
                    "title": clean_html_text(row["title"]) if isinstance(row["title"], str) else row["title"],
                    "text": clean_html_text(str(row["text"] or "")),
                    "timestamp": row["timestamp"],
                }
                for row in missing_rows
            ]
            with self._absa_semaphore:
                with self._absa_lock:
                    agent = self._get_absa_agent()
                analyzed_batches = list(
                    agent.analyze_reviews(payloads, batch_size=self.absa_batch_size)
                )
                updated_tokens = int(
                    getattr(agent, "input_token_count", self.model_input_tokens)
                )

            with self._absa_lock:
                self.model_input_tokens = max(self.model_input_tokens, updated_tokens)
                for row, tags in zip(missing_rows, analyzed_batches):
                    review_id = int(row["id"])
                    enriched_tags = [
                        {
                            **tag,
                            "sentence_text": clean_html_text(str(tag["sentence_text"]))
                            if isinstance(tag.get("sentence_text"), str)
                            else tag.get("sentence_text"),
                            "review_title": clean_html_text(str(tag["review_title"]))
                            if isinstance(tag.get("review_title"), str)
                            else tag.get("review_title"),
                            "kind": "review_sentiment",
                            "source": "amazon_reviews_2023",
                        }
                        for tag in tags
                    ]
                    self._absa_cache[review_id] = enriched_tags
                    self._absa_cache.move_to_end(review_id)
                    self.absa_cache_misses += 1
                    results[review_id] = [dict(tag) for tag in enriched_tags]

                while len(self._absa_cache) > self.cache_max_entries:
                    self._absa_cache.popitem(last=False)

        return results

    def get_product_reviews(
        self,
        parent_asin: str,
        page: int = 1,
        page_size: int = 10,
        analyze_absa: bool = True,
    ) -> ReviewPage:
        if page < 1:
            raise ValueError("page must be >= 1")
        if page_size < 1 or page_size > 100:
            raise ValueError("page_size must be between 1 and 100")

        offset = (page - 1) * page_size
        with self._db_lock:
            conn = self._ensure_index()
            total_row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM reviews WHERE parent_asin = ?",
                (parent_asin,),
            ).fetchone()
            total = int(total_row["cnt"]) if total_row is not None else 0
            db_rows = conn.execute(
                "SELECT id, parent_asin, asin, rating, title, text, timestamp, helpful_vote, verified_purchase "
                "FROM reviews WHERE parent_asin = ? "
                "ORDER BY helpful_vote DESC, timestamp DESC "
                "LIMIT ? OFFSET ?",
                (parent_asin, page_size, offset),
            ).fetchall()

        row_dicts = [dict(row) for row in db_rows]
        tags_by_id: dict[int, list[dict[str, Any]]] = {}
        absa_analyzed = False
        if analyze_absa and row_dicts:
            tags_by_id = self._analyze_and_cache(row_dicts)
            absa_analyzed = True

        summary_counts: dict[str, dict[str, int]] = {}
        items: list[ReviewItem] = []
        for row in row_dicts:
            rid = int(row["id"])
            tags = tags_by_id.get(rid, [])
            for tag in tags:
                aspect = str(tag.get("aspect_category") or "")
                sentiment = str(tag.get("sentiment") or "").casefold()
                if not aspect:
                    continue
                bucket = summary_counts.setdefault(
                    aspect, {"positive": 0, "negative": 0, "neutral": 0, "conflict": 0, "total": 0}
                )
                if sentiment in {"positive", "negative", "neutral", "conflict"}:
                    bucket[sentiment] += 1
                bucket["total"] += 1

            items.append(
                ReviewItem(
                    review_id=rid,
                    asin=row["asin"],
                    parent_asin=row["parent_asin"],
                    rating=row["rating"],
                    title=clean_html_text(row["title"]) if isinstance(row["title"], str) else row["title"],
                    text=clean_html_text(str(row["text"] or "")),
                    timestamp=row["timestamp"],
                    helpful_vote=int(row["helpful_vote"]),
                    verified_purchase=bool(row["verified_purchase"]),
                    absa_tags=tags,
                )
            )

        absa_summary = [
            AspectSummary(
                aspect_category=aspect,
                positive=counts["positive"],
                negative=counts["negative"],
                neutral=counts["neutral"],
                conflict=counts["conflict"],
                total=counts["total"],
            )
            for aspect, counts in sorted(summary_counts.items())
        ]

        return ReviewPage(
            parent_asin=parent_asin,
            items=items,
            total=total,
            page=page,
            page_size=page_size,
            absa_summary=absa_summary,
            absa_analyzed=absa_analyzed,
        )

    def collect(
        self,
        candidates: list[CandidateProfile],
        attributes: set[str],
    ) -> tuple[list[dict[str, Any]], int]:
        if not attributes & self.supported_aspects:
            return [], 0
        return super().collect(candidates, attributes)

    def _load_candidate_reviews(
        self, candidates: list[CandidateProfile]
    ) -> tuple[list[dict[str, Any]], int]:
        target_parents = list(
            dict.fromkeys(
                candidate.parent_asin
                for candidate in candidates[: self.max_candidates_for_reviews]
                if candidate.parent_asin
            )
        )
        if not target_parents:
            return [], 0

        placeholders = ", ".join("?" for _ in target_parents)
        sql = (
            "WITH ranked AS ("
            "    SELECT id, parent_asin, asin, rating, title, text, timestamp, helpful_vote, "
            "           ROW_NUMBER() OVER ("
            "               PARTITION BY parent_asin, COALESCE(asin, '') "
            "               ORDER BY helpful_vote DESC, timestamp DESC"
            "           ) AS variant_rn "
            "    FROM reviews "
            f"    WHERE parent_asin IN ({placeholders})"
            "), "
            "per_parent AS ("
            "    SELECT *, "
            "           ROW_NUMBER() OVER ("
            "               PARTITION BY parent_asin "
            "               ORDER BY variant_rn ASC, helpful_vote DESC, timestamp DESC"
            "           ) AS parent_rn "
            "    FROM ranked"
            ") "
            "SELECT id, parent_asin, asin, rating, title, text, timestamp "
            "FROM per_parent "
            "WHERE parent_rn <= ?"
        )
        with self._db_lock:
            conn = self._ensure_index()
            db_rows = conn.execute(
                sql, [*target_parents, self.max_reviews_per_product]
            ).fetchall()

        return [dict(row) for row in db_rows], len(db_rows)

    def _analyze_candidate_reviews(
        self, reviews: Sequence[Mapping[str, Any]]
    ) -> Sequence[list[dict[str, Any]]]:
        tags_by_id = self._analyze_and_cache(reviews)
        return [tags_by_id.get(int(row["id"]), []) for row in reviews]
