from __future__ import annotations

import html
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool

from backend.app.schemas.catalog import (
    AspectSummaryDTO,
    CatalogCardDTO,
    CatalogFacetsDTO,
    CatalogPageDTO,
    FacetEntryDTO,
    PriceRangeDTO,
    ProductDetailDTO,
    ProductDetailResponseDTO,
    ProductReviewsResponseDTO,
    ReviewAbsaTagDTO,
    ReviewItemDTO,
    SpecOptionsDTO,
)
from scripts.phase1.text_utils import clean_html_text

router = APIRouter(prefix="/api", tags=["catalog"])


def _extract_image_urls(raw_images: list[dict[str, Any]]) -> list[str]:
    urls: list[str] = []
    for img in raw_images:
        if not isinstance(img, dict):
            continue
        for key in ("hi_res", "large", "thumb"):
            val = img.get(key)
            if isinstance(val, str) and val.strip():
                urls.append(val.strip())
                break
    return list(dict.fromkeys(urls))


@router.get("/catalog", response_model=CatalogPageDTO)
async def list_catalog(
    request: Request,
    q: str | None = None,
    store: str | None = None,
    category: str | None = None,
    min_price: float | None = Query(None, ge=0.0, allow_inf_nan=False),
    max_price: float | None = Query(None, ge=0.0, allow_inf_nan=False),
    include_unpriced: bool = True,
    min_rating: float | None = Query(None, ge=0.0, le=5.0, allow_inf_nan=False),
    min_ram_gb: int | None = Query(None, ge=0),
    min_storage_gb: int | None = Query(None, ge=0),
    min_display_in: float | None = Query(None, ge=0.0, allow_inf_nan=False),
    sort_by: Literal["rating", "reviews", "price_asc", "price_desc"] = "rating",
    page: int = Query(1, ge=1),
    page_size: int = Query(24, ge=1, le=100),
) -> CatalogPageDTO:
    catalog_service = request.app.state.catalog_service
    try:
        page_data = await run_in_threadpool(
            catalog_service.list_products,
            q=q,
            store=store,
            category=category,
            min_price=min_price,
            max_price=max_price,
            include_unpriced=include_unpriced,
            min_rating=min_rating,
            min_ram_gb=min_ram_gb,
            min_storage_gb=min_storage_gb,
            min_display_in=min_display_in,
            sort_by=sort_by,
            page=page,
            page_size=page_size,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    items = [
        CatalogCardDTO(
            parent_asin=card.parent_asin,
            title=html.unescape(card.title),
            store=card.store,
            category=card.categories[-1] if card.categories else None,
            categories=[html.unescape(c) for c in card.categories],
            price=card.price,
            average_rating=card.average_rating,
            rating_number=card.rating_number,
            image=card.primary_image,
            primary_image=card.primary_image,
            specs=dict(card.specs),
            ram_gb=card.ram_gb,
            storage_gb=card.storage_gb,
            display_in=card.display_in,
            battery_hr=card.battery_hr,
            weight_g=card.weight_g,
        )
        for card in page_data.items
    ]

    facets_src = page_data.facets
    facets_dto = CatalogFacetsDTO(
        total_products=facets_src.total_products,
        priced_count=facets_src.priced_count,
        unpriced_count=facets_src.unpriced_count,
        stores=[FacetEntryDTO(value=entry["value"], count=entry["count"]) for entry in facets_src.stores],
        categories=[
            FacetEntryDTO(value=html.unescape(entry["value"]), count=entry["count"])
            for entry in facets_src.categories
        ],
        price_range=PriceRangeDTO(min=facets_src.price_min, max=facets_src.price_max),
        spec_options=SpecOptionsDTO(
            ram_gb=list(facets_src.ram_options_gb),
            storage_gb=list(facets_src.storage_options_gb),
            display_in=list(facets_src.display_options_in),
        ),
    )

    return CatalogPageDTO(
        items=items,
        total=page_data.total,
        page=page_data.page,
        page_size=page_data.page_size,
        facets=facets_dto,
    )


def _build_reviews_payload(
    review_data: Any,
) -> tuple[list[ReviewItemDTO], list[AspectSummaryDTO]]:
    reviews_dto = [
        ReviewItemDTO(
            review_id=item.review_id,
            asin=item.asin,
            parent_asin=item.parent_asin,
            rating=item.rating,
            title=clean_html_text(item.title) if item.title else item.title,
            text=clean_html_text(item.text),
            timestamp=item.timestamp,
            helpful_vote=item.helpful_vote,
            verified_purchase=item.verified_purchase,
            absa=[
                ReviewAbsaTagDTO(
                    aspect=str(tag.get("aspect_category") or tag.get("aspect") or ""),
                    sentiment=str(tag.get("sentiment") or ""),
                    aspect_span=tag.get("aspect_span"),
                    sentence_text=clean_html_text(tag["sentence_text"])
                    if isinstance(tag.get("sentence_text"), str)
                    else tag.get("sentence_text"),
                    kind=tag.get("kind"),
                    source=tag.get("source"),
                )
                for tag in item.absa_tags
            ],
        )
        for item in review_data.items
    ]
    summary_dto = [
        AspectSummaryDTO(
            aspect=s.aspect_category,
            positive=s.positive,
            negative=s.negative,
            neutral=s.neutral,
            conflict=s.conflict,
            total=s.total,
        )
        for s in review_data.absa_summary
    ]
    return reviews_dto, summary_dto


@router.get("/catalog/{parent_asin}/reviews", response_model=ProductReviewsResponseDTO)
async def get_catalog_product_reviews(
    request: Request,
    parent_asin: str,
    review_page: int = Query(1, ge=1),
    review_page_size: int = Query(10, ge=1, le=100),
    analyze_absa: bool = True,
) -> ProductReviewsResponseDTO:
    catalog_service = request.app.state.catalog_service
    review_service = request.app.state.review_service

    card = await run_in_threadpool(catalog_service.get_card, parent_asin)
    if card is None:
        raise HTTPException(status_code=404, detail=f"Product {parent_asin!r} not found")

    try:
        review_data = await run_in_threadpool(
            review_service.get_product_reviews,
            parent_asin,
            review_page,
            review_page_size,
            analyze_absa,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    reviews_dto, summary_dto = _build_reviews_payload(review_data)
    return ProductReviewsResponseDTO(
        parent_asin=parent_asin,
        reviews=reviews_dto,
        reviews_total=review_data.total,
        page=review_data.page,
        page_size=review_data.page_size,
        absa_summary=summary_dto,
        absa_analyzed=review_data.absa_analyzed,
    )


@router.get("/catalog/{parent_asin}", response_model=ProductDetailResponseDTO)
async def get_catalog_product(
    request: Request,
    parent_asin: str,
    review_page: int = Query(1, ge=1),
    review_page_size: int = Query(10, ge=1, le=100),
    analyze_absa: bool = True,
) -> ProductDetailResponseDTO:
    catalog_service = request.app.state.catalog_service
    review_service = request.app.state.review_service

    detail = await run_in_threadpool(catalog_service.get_product, parent_asin)
    if detail is None:
        raise HTTPException(status_code=404, detail=f"Product {parent_asin!r} not found")

    try:
        review_data = await run_in_threadpool(
            review_service.get_product_reviews,
            parent_asin,
            review_page,
            review_page_size,
            analyze_absa,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    clean_categories = [clean_html_text(c) for c in detail.categories]
    clean_main_category = clean_html_text(detail.main_category) if detail.main_category else None
    product_dto = ProductDetailDTO(
        parent_asin=detail.parent_asin,
        title=clean_html_text(detail.title),
        store=detail.store,
        category=clean_main_category or (clean_categories[-1] if clean_categories else None),
        main_category=clean_main_category,
        categories=clean_categories,
        price=detail.price,
        average_rating=detail.average_rating,
        rating_number=detail.rating_number,
        primary_image=detail.primary_image,
        images=_extract_image_urls(detail.images),
        features=[clean_html_text(feat) for feat in detail.features],
        description=[clean_html_text(desc) for desc in detail.description],
        details={
            clean_html_text(k): clean_html_text(v)
            for k, v in detail.details.items()
        },
        specs=dict(detail.specs),
    )

    reviews_dto, summary_dto = _build_reviews_payload(review_data)

    return ProductDetailResponseDTO(
        product=product_dto,
        reviews=reviews_dto,
        reviews_total=review_data.total,
        absa_summary=summary_dto,
    )
