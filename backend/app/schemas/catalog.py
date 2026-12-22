from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str  # "ok" | "degraded"
    catalog_ready: bool
    catalog_count: int = Field(ge=0)
    reviews_ready: bool
    absa_loaded: bool
    ollama_reachable: bool


class FacetEntryDTO(BaseModel):
    value: str
    count: int = Field(ge=0)


class PriceRangeDTO(BaseModel):
    min: float | None = None
    max: float | None = None


class SpecOptionsDTO(BaseModel):
    ram_gb: list[int] = Field(default_factory=list)
    storage_gb: list[int] = Field(default_factory=list)
    display_in: list[float] = Field(default_factory=list)


class CatalogFacetsDTO(BaseModel):
    total_products: int = Field(ge=0)
    priced_count: int = Field(ge=0)
    unpriced_count: int = Field(ge=0)
    stores: list[FacetEntryDTO] = Field(default_factory=list)
    categories: list[FacetEntryDTO] = Field(default_factory=list)
    price_range: PriceRangeDTO
    spec_options: SpecOptionsDTO


class CatalogCardDTO(BaseModel):
    parent_asin: str
    title: str
    store: str | None = None
    category: str | None = None
    categories: list[str] = Field(default_factory=list)
    price: float | None = None
    average_rating: float = 0.0
    rating_number: int = 0
    image: str | None = None
    primary_image: str | None = None
    specs: dict[str, str] = Field(default_factory=dict)
    ram_gb: float | None = None
    storage_gb: float | None = None
    display_in: float | None = None
    battery_hr: float | None = None
    weight_g: float | None = None


class CatalogPageDTO(BaseModel):
    items: list[CatalogCardDTO]
    total: int = Field(ge=0)
    page: int = Field(ge=1)
    page_size: int = Field(ge=1, le=100)
    facets: CatalogFacetsDTO


class ProductDetailDTO(BaseModel):
    parent_asin: str
    title: str
    store: str | None = None
    category: str | None = None
    main_category: str | None = None
    categories: list[str] = Field(default_factory=list)
    price: float | None = None
    average_rating: float = 0.0
    rating_number: int = 0
    primary_image: str | None = None
    images: list[str] = Field(default_factory=list)
    features: list[str] = Field(default_factory=list)
    description: list[str] = Field(default_factory=list)
    details: dict[str, str] = Field(default_factory=dict)
    specs: dict[str, str] = Field(default_factory=dict)


class ReviewAbsaTagDTO(BaseModel):
    aspect: str
    sentiment: str
    aspect_span: str | None = None
    sentence_text: str | None = None
    kind: str | None = None
    source: str | None = None


class ReviewItemDTO(BaseModel):
    review_id: int
    asin: str | None = None
    parent_asin: str
    rating: float | None = None
    title: str | None = None
    text: str
    timestamp: int | None = None
    helpful_vote: int = 0
    verified_purchase: bool = False
    absa: list[ReviewAbsaTagDTO] = Field(default_factory=list)


class AspectSummaryDTO(BaseModel):
    aspect: str
    positive: int = Field(default=0, ge=0)
    negative: int = Field(default=0, ge=0)
    neutral: int = Field(default=0, ge=0)
    conflict: int = Field(default=0, ge=0)
    total: int = Field(default=0, ge=0)


class ProductDetailResponseDTO(BaseModel):
    product: ProductDetailDTO
    reviews: list[ReviewItemDTO] = Field(default_factory=list)
    reviews_total: int = Field(default=0, ge=0)
    absa_summary: list[AspectSummaryDTO] = Field(default_factory=list)


class ProductReviewsResponseDTO(BaseModel):
    parent_asin: str
    reviews: list[ReviewItemDTO] = Field(default_factory=list)
    reviews_total: int = Field(default=0, ge=0)
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=10, ge=1, le=100)
    absa_summary: list[AspectSummaryDTO] = Field(default_factory=list)
    absa_analyzed: bool = False
