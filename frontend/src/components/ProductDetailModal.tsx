import { Pagination } from "./ui/Pagination";
import { useLocale } from "../i18n";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiClient } from "../api/client";
import type { ProductDetailResponseDTO, ReviewItemDTO } from "../api/types";
import { Button } from "./ui/Button";

export interface ProductDetailModalProps {
  parentAsin: string | null;
  onClose: () => void;
}

const REVIEWS_PAGE_SIZE = 10;

function safeDisplayText(value: unknown, t: (label: string) => string): string {
  if (value === null || value === undefined) {
    return t("N/A");
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : t("N/A");
  }
  if (typeof value === "boolean") {
    return value ? t("Yes") : t("No");
  }
  if (Array.isArray(value)) {
    return value.map((item) => safeDisplayText(item, t)).join(", ");
  }
  if (typeof value === "object") {
    try {
      return Object.entries(value as Record<string, unknown>)
        .map(([k, v]) => `${k}: ${safeDisplayText(v, t)}`)
        .join("; ");
    } catch {
      return t("Structured specification");
    }
  }
  return String(value);
}

function formatPrice(price: number | null | undefined): string {
  if (typeof price === "number" && Number.isFinite(price)) {
    return `$${price.toFixed(2)}`;
  }
  return "Price unavailable";
}

function formatSentimentTone(sentiment: string): string {
  const norm = sentiment.trim().toLowerCase();
  if (norm === "positive") {
    return "sentiment-pill--positive";
  }
  if (norm === "negative") {
    return "sentiment-pill--negative";
  }
  if (norm === "conflict") {
    return "sentiment-pill--conflict";
  }
  return "";
}

function formatSentimentLabel(sentiment: string): string {
  const norm = sentiment.trim().toLowerCase();
  if (!norm) {
    return "Neutral";
  }
  return norm.charAt(0).toUpperCase() + norm.slice(1);
}

function formatAspectLabel(aspect: string, t: (label: string) => string): string {
  const translated = t(aspect);
  return translated !== aspect ? translated : aspect.replace(/_/g, " ");
}

function formatReviewDate(timestamp: number | null): string | null {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp <= 0) {
    return null;
  }
  const ms = timestamp > 1_000_000_000_000 ? timestamp : timestamp * 1000;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

export const ProductDetailModal: React.FC<ProductDetailModalProps> = ({
  parentAsin,
  onClose,
}) => {
  const { t, number } = useLocale();
  const [detail, setDetail] = useState<ProductDetailResponseDTO | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [absaStatus, setAbsaStatus] = useState<"loading" | "unavailable" | null>(null);
  const [reviewPage, setReviewPage] = useState<number>(1);
  const [reviewsLoading, setReviewsLoading] = useState<boolean>(false);
  const swipeStart = useRef<number | null>(null);
  const [photoIndex, setPhotoIndex] = useState<number>(0);
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const reviewsAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!parentAsin) {
      setDetail(null);
      setError(null);
      setLoading(false);
      setAbsaStatus(null);
      setReviewPage(1);
      setReviewsLoading(false);
      return;
    }

    const controller = new AbortController();
    reviewsAbortRef.current?.abort();
    reviewsAbortRef.current = null;
    setLoading(true);
    setError(null);
    setDetail(null);
    setAbsaStatus(null);
    setReviewPage(1);
    setReviewsLoading(false);
    setPhotoIndex(0);
    setBrokenUrls({});

    const options = { signal: controller.signal };
    const pageParams = { review_page: 1, review_page_size: REVIEWS_PAGE_SIZE };
    apiClient
      .getProductDetail(parentAsin, { ...pageParams, analyze_absa: false }, options)
      .then((res) => {
        if (controller.signal.aborted) return;
        setDetail(res);
        setLoading(false);
        if (!res.reviews.length) return;

        setAbsaStatus("loading");
        apiClient
          .getProductReviews(parentAsin, { ...pageParams, analyze_absa: true }, options)
          .then((analyzed) => {
            if (controller.signal.aborted) return;
            setDetail((prev) =>
              prev
                ? {
                    ...prev,
                    reviews: analyzed.reviews,
                    reviews_total: analyzed.reviews_total,
                    absa_summary: analyzed.absa_summary,
                  }
                : prev,
            );
            setAbsaStatus(null);
          })
          .catch(() => {
            if (!controller.signal.aborted) setAbsaStatus("unavailable");
          });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        const message =
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : t("Failed to load product details.");
        setError(message);
        setLoading(false);
      });

    return () => {
      controller.abort();
      reviewsAbortRef.current?.abort();
    };
  }, [parentAsin]);

  const handleReviewPageChange = (nextPage: number) => {
    if (!parentAsin || nextPage < 1 || reviewsLoading) {
      return;
    }
    reviewsAbortRef.current?.abort();
    const controller = new AbortController();
    reviewsAbortRef.current = controller;
    setReviewsLoading(true);
    setAbsaStatus("loading");
    apiClient
      .getProductReviews(
        parentAsin,
        { review_page: nextPage, review_page_size: REVIEWS_PAGE_SIZE, analyze_absa: true },
        { signal: controller.signal },
      )
      .then((pageRes) => {
        if (controller.signal.aborted) return;
        setReviewPage(pageRes.page);
        setDetail((prev) =>
          prev
            ? {
                ...prev,
                reviews: pageRes.reviews,
                reviews_total: pageRes.reviews_total,
                absa_summary: pageRes.absa_summary,
              }
            : prev,
        );
        setAbsaStatus(null);
        setReviewsLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setAbsaStatus("unavailable");
        setReviewsLoading(false);
      });
  };

  useEffect(() => {
    if (!parentAsin) {
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const prevBodyOverflow = document.body.style.overflow;
    const siteContent = document.querySelector<HTMLElement>(".site-content");
    const prevSiteOverflow = siteContent?.style.overflow ?? "";
    document.body.style.overflow = "hidden";
    if (siteContent) {
      siteContent.style.overflow = "hidden";
    }

    const focusTimer = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const closeBtn = dialog.querySelector<HTMLElement>('[data-testid="product-detail-close-btn"]');
      (closeBtn ?? dialog).focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key === "Tab" && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) {
          event.preventDefault();
          dialogRef.current.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      cancelAnimationFrame(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevBodyOverflow;
      if (siteContent) {
        siteContent.style.overflow = prevSiteOverflow;
      }
      const prevEl = previousFocusRef.current;
      if (prevEl && document.contains(prevEl)) {
        requestAnimationFrame(() => prevEl.focus());
      }
    };
  }, [parentAsin, onClose]);

  const galleryImages = useMemo(() => {
    if (!detail?.product) {
      return [];
    }
    const seen = new Set<string>();
    const list: string[] = [];
    const candidates = [detail.product.primary_image, ...(detail.product.images ?? [])];
    for (const url of candidates) {
      if (typeof url === "string" && url.trim().length > 0 && !seen.has(url)) {
        seen.add(url);
        list.push(url);
      }
    }
    return list;
  }, [detail]);

  if (!parentAsin) {
    return null;
  }

  const product = detail?.product ?? null;
  const activePhotoUrl =
    galleryImages.length > 0
      ? galleryImages[Math.min(photoIndex, galleryImages.length - 1)]
      : null;
  const activePhotoBroken = activePhotoUrl ? Boolean(brokenUrls[activePhotoUrl]) : true;

  const dotStart = Math.max(0, Math.min(photoIndex - 1, galleryImages.length - 3));
  const movePhoto = (direction: number) =>
    setPhotoIndex(index => Math.max(0, Math.min(galleryImages.length - 1, index + direction)));

  const fields: Record<string, string[]> = {
    display: ["Standing screen display size", "Screen Size"],
    ram: ["RAM", "Ram Memory Installed Size"],
    storage: ["Hard Drive", "Hard Disk Size"],
    weight_portability: ["Item Weight", "Weight"],
    battery: ["Average Battery Life (in hours)", "Battery Life"],
  };
  const specEntries = Object.entries(product?.specs ?? {}).map(([key, value]) => {
    const listed = fields[key]?.map(field => product?.details[field]).find(Boolean);
    const extracted = value.split(";").map(part => part.trim()).find(part =>
      key === "weight_portability" ? /\d\s*(?:lbs?|pounds?|kg|kilograms?|grams?|oz|ounces?)\b/i.test(part) : !!part);
    return [key, listed || extracted || ""] as const;
  }).filter(([, value]) => value);
  const detailEntries = Object.entries(product?.details ?? {}).filter(
    ([, val]) => val !== null && val !== undefined && String(val).trim() !== "",
  );

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        data-testid="product-detail-modal"
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-product-title"
      >
        <div className="modal-header">
          <div className="modal-header-main">
            <h2 id="modal-product-title" className="modal-title">
              {product ? product.title : `${t("Product Details")} (${parentAsin})`}
            </h2>
            <div className="modal-meta-row">
              <span className="modal-price">
                {product ? t(formatPrice(product.price)) : t("Loading price...")}
              </span>
              {product?.store && <span>{`${t("Brand")}: ${product.store}`}</span>}
              {product && (
                <span>
                  {product.rating_number > 0
                    ? `${t("Rating")}: ${product.average_rating.toFixed(1)} (${number(product.rating_number)} ${t("reviews")})`
                    : t("No catalog ratings yet")}
                </span>
              )}
              <span>{`ASIN: ${parentAsin}`}</span>
            </div>
          </div>

          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="product-detail-close-btn"
            onClick={onClose}
          >
            {t("Close")}
          </Button>
        </div>

        {loading && (
          <div className="empty-state">
            <p className="empty-state-title">{t("Loading product details and reviews...")}</p>
            <p className="empty-state-desc">{`${t("Product")}: ${parentAsin}`}</p>
          </div>
        )}

        {!loading && error && (
          <div className="alert-banner" role="alert">
            {error}
          </div>
        )}

        {!loading && !error && product && (
          <>
            <div className="modal-hero-grid">
              <div className="modal-gallery"
                onKeyDown={event => {
                  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    event.preventDefault();
                    movePhoto(event.key === "ArrowLeft" ? -1 : 1);
                  }
                }}
                onTouchStart={event => { swipeStart.current = event.touches[0].clientX; }}
                onTouchEnd={event => {
                  if (swipeStart.current === null) return;
                  const delta = event.changedTouches[0].clientX - swipeStart.current;
                  swipeStart.current = null;
                  if (Math.abs(delta) > 42) movePhoto(delta < 0 ? 1 : -1);
                }}>
                <div className="modal-gallery-stage">
                  {activePhotoUrl && !activePhotoBroken ? (
                    <img
                      key={activePhotoUrl}
                      src={activePhotoUrl}
                      alt={product.title}
                      onError={() =>
                        setBrokenUrls((prev) => ({ ...prev, [activePhotoUrl]: true }))
                      }
                    />
                  ) : (
                    <span className="product-thumb-fallback">{t("No image available")}</span>
                  )}
                </div>

                {galleryImages.length > 1 && (
                  <div className="modal-gallery-controls" role="group" aria-label={t("Photo")}>
                    {galleryImages.slice(dotStart, dotStart + 3).map((_, slot) => {
                      const index = dotStart + slot;
                      const label = `${t("Photo")} ${number(index + 1)} ${t("of")} ${number(galleryImages.length)}`;
                      return <button key={slot} type="button" aria-label={label} title={label}
                        aria-current={index === photoIndex ? "true" : undefined}
                        onClick={() => setPhotoIndex(index)}>•</button>;
                    })}
                  </div>
                )}
              </div>

              <div className="modal-section">
                <h3 className="modal-section-title">{t("Key Specifications")}</h3>
                {specEntries.length > 0 ? (
                  <dl className="detail-kv-list">
                    {specEntries.map(([key, value]) => (
                      <div key={key} className="detail-kv-item">
                        <dt>{t(key)}</dt>
                        <dd>{safeDisplayText(value, t)}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="empty-state-desc">
                    {t("No structured summary specifications recorded for this item.")}
                  </p>
                )}
              </div>
            </div>

            {product.features.length > 0 && (
              <section className="modal-section">
                <h3 className="modal-section-title">{t("Highlights & Features")}</h3>
                <ul className="modal-list">
                  {product.features.map((feature, idx) => (
                    <li key={`${idx}-${feature.slice(0, 20)}`}>{safeDisplayText(feature, t)}</li>
                  ))}
                </ul>
              </section>
            )}

            {product.description.length > 0 && (
              <section className="modal-section">
                <h3 className="modal-section-title">{t("Product Description")}</h3>
                <ul className="modal-list">
                  {product.description.map((paragraph, idx) => (
                    <li key={`${idx}-${paragraph.slice(0, 20)}`}>{safeDisplayText(paragraph, t)}</li>
                  ))}
                </ul>
              </section>
            )}

            {detailEntries.length > 0 && (
              <section className="modal-section">
                <h3 className="modal-section-title">{t("Technical Details")}</h3>
                <dl className="detail-kv-list">
                  {detailEntries.map(([key, value]) => (
                    <div key={key} className="detail-kv-item">
                      <dt>{key}</dt>
                      <dd>{safeDisplayText(value, t)}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            <section className="modal-section">
              <h3 className="modal-section-title">
                {`${t("Customer Reviews & Aspect Sentiment")} (${number(detail?.reviews_total ?? 0)})`}
              </h3>

              {absaStatus && (
                <p className="pane-meta" role="status">
                  {absaStatus === "loading" ? t("Analyzing review aspects...") : t("Review aspect analysis unavailable.")}
                </p>
              )}

              {(detail?.absa_summary ?? []).length > 0 && (
                <>
                  <p className="reviews-scope-note">
                    {t("Aspect sentiment summary reflects the reviews shown on the current page.")}
                  </p>
                  <div className="absa-summary-grid">
                    {detail!.absa_summary.map((summary) => (
                      <div key={summary.aspect} className="absa-summary-card">
                        <div className="absa-aspect-name">{formatAspectLabel(summary.aspect, t)}</div>
                        <div className="absa-counts-row">
                          <span className="sentiment-pill sentiment-pill--positive">
                            {`${t("Positive")}: ${summary.positive}`}
                          </span>
                          <span className="sentiment-pill sentiment-pill--negative">
                            {`${t("Negative")}: ${summary.negative}`}
                          </span>
                          <span className="sentiment-pill">
                            {`${t("Neutral")}: ${summary.neutral}`}
                          </span>
                          <span className="sentiment-pill sentiment-pill--conflict">
                            {`${t("Conflict")}: ${summary.conflict}`}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {(detail?.reviews ?? []).length === 0 ? (
                <div className="empty-state">
                  <p className="empty-state-title">{t("No customer reviews available for this product.")}</p>
                </div>
              ) : (
                <>
                  <div className="reviews-list" aria-busy={reviewsLoading}>
                    {detail!.reviews.map((review: ReviewItemDTO) => {
                      const reviewDate = formatReviewDate(review.timestamp);
                      return (
                        <article key={review.review_id} className="review-card">
                          <div className="review-card-head">
                            <span className="review-card-title">
                              {review.title ? safeDisplayText(review.title, t) : t("Buyer Review")}
                            </span>
                            <span className="review-card-meta">
                              {[
                                review.rating !== null && Number.isFinite(review.rating)
                                  ? `${review.rating.toFixed(1)} / 5`
                                  : null,
                                review.verified_purchase ? t("Verified Purchase") : null,
                                review.helpful_vote > 0
                                  ? `${number(review.helpful_vote)} ${t("helpful")}`
                                  : null,
                                reviewDate,
                              ]
                                .filter(Boolean)
                                .join(" | ")}
                            </span>
                          </div>
                          <p className="review-card-body">{safeDisplayText(review.text, t)}</p>
                          {review.absa.length > 0 && (
                            <div className="review-absa-tags">
                              {Array.from(new Map(review.absa.map(tag => [
                                `${formatAspectLabel(tag.aspect, t)}: ${t(formatSentimentLabel(tag.sentiment))}`, tag,
                              ]))).map(([label, tag]) => (
                                <span
                                  key={label}
                                  className={`sentiment-pill ${formatSentimentTone(tag.sentiment)}`}
                                >
                                  {label}
                                </span>
                              ))}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>

                  <Pagination label={t("Review pages")} page={reviewPage}
                    totalPages={Math.ceil((detail?.reviews_total ?? 0) / REVIEWS_PAGE_SIZE)}
                    loading={reviewsLoading} onChange={handleReviewPageChange}
                    testIds={["modal-reviews-prev-btn", "modal-reviews-next-btn"]} />
                </>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
};
