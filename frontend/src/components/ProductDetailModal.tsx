import { useLocale } from "../i18n";
import React, { useEffect, useMemo, useState } from "react";
import { ApiError, apiClient } from "../api/client";
import type { ProductDetailResponseDTO, ReviewItemDTO } from "../api/types";
import { Button } from "./ui/Button";

export interface ProductDetailModalProps {
  parentAsin: string | null;
  onClose: () => void;
}

function safeDisplayText(value: unknown): string {
  if (value === null || value === undefined) {
    return "N/A";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "N/A";
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (Array.isArray(value)) {
    return value.map((item) => safeDisplayText(item)).join(", ");
  }
  if (typeof value === "object") {
    try {
      return Object.entries(value as Record<string, unknown>)
        .map(([k, v]) => `${k}: ${safeDisplayText(v)}`)
        .join("; ");
    } catch {
      return "Structured specification";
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

function formatAspectLabel(aspect: string): string {
  return aspect.replace(/_/g, " ");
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
  const { t } = useLocale();
  const [detail, setDetail] = useState<ProductDetailResponseDTO | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [absaStatus, setAbsaStatus] = useState<"loading" | "unavailable" | null>(null);
  const [photoIndex, setPhotoIndex] = useState<number>(0);
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!parentAsin) {
      setDetail(null);
      setError(null);
      setLoading(false);
      setAbsaStatus(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setDetail(null);
    setAbsaStatus(null);
    setPhotoIndex(0);
    setBrokenUrls({});

    const options = { signal: controller.signal };
    const reviewPage = { review_page: 1, review_page_size: 10 };
    apiClient.getProductDetail(parentAsin, { ...reviewPage, analyze_absa: false }, options)
      .then((res) => {
        if (controller.signal.aborted) return;
        setDetail(res);
        setLoading(false);
        if (!res.reviews.length) return;

        setAbsaStatus("loading");
        apiClient.getProductDetail(parentAsin, { ...reviewPage, analyze_absa: true }, options)
          .then((analyzed) => {
            if (controller.signal.aborted) return;
            setDetail(analyzed);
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
              : "Failed to load product details.";
        setError(message);
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [parentAsin]);

  useEffect(() => {
    if (!parentAsin) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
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

  const specEntries = Object.entries(product?.specs ?? {}).filter(
    ([, val]) => val !== null && val !== undefined && String(val).trim() !== "",
  );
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
              {product?.store && <span>{`Brand: ${product.store}`}</span>}
              {product && (
                <span>
                  {product.rating_number > 0
                    ? `Rating: ${product.average_rating.toFixed(1)} (${product.rating_number.toLocaleString()} reviews)`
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
              <div className="modal-gallery">
                <div className="modal-gallery-stage">
                  {activePhotoUrl && !activePhotoBroken ? (
                    <img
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
                  <div className="modal-gallery-controls">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={photoIndex <= 0}
                      onClick={() => setPhotoIndex((idx) => Math.max(0, idx - 1))}
                    >
                      {t("Prev Photo")}
                    </Button>
                    <span className="modal-gallery-count">
                      {`Photo ${photoIndex + 1} of ${galleryImages.length}`}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={photoIndex >= galleryImages.length - 1}
                      onClick={() =>
                        setPhotoIndex((idx) => Math.min(galleryImages.length - 1, idx + 1))
                      }
                    >
                      {t("Next Photo")}
                    </Button>
                  </div>
                )}
              </div>

              <div className="modal-section">
                <h3 className="modal-section-title">{t("Key Specifications")}</h3>
                {specEntries.length > 0 ? (
                  <dl className="detail-kv-list">
                    {specEntries.map(([key, value]) => (
                      <div key={key} className="detail-kv-item">
                        <dt>{key}</dt>
                        <dd>{safeDisplayText(value)}</dd>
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
                    <li key={`${idx}-${feature.slice(0, 20)}`}>{safeDisplayText(feature)}</li>
                  ))}
                </ul>
              </section>
            )}

            {product.description.length > 0 && (
              <section className="modal-section">
                <h3 className="modal-section-title">{t("Product Description")}</h3>
                <ul className="modal-list">
                  {product.description.map((paragraph, idx) => (
                    <li key={`${idx}-${paragraph.slice(0, 20)}`}>{safeDisplayText(paragraph)}</li>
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
                      <dd>{safeDisplayText(value)}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            <section className="modal-section">
              <h3 className="modal-section-title">
                {`${t("Customer Reviews & Aspect Sentiment")} (${detail?.reviews_total.toLocaleString() ?? 0})`}
              </h3>

              {absaStatus && (
                <p className="pane-meta" role="status">
                  {absaStatus === "loading" ? t("Analyzing review aspects...") : t("Review aspect analysis unavailable.")}
                </p>
              )}

              {(detail?.absa_summary ?? []).length > 0 && (
                <div className="absa-summary-grid">
                  {detail!.absa_summary.map((summary) => (
                    <div key={summary.aspect} className="absa-summary-card">
                      <div className="absa-aspect-name">{formatAspectLabel(summary.aspect)}</div>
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
              )}

              {(detail?.reviews ?? []).length === 0 ? (
                <div className="empty-state">
                  <p className="empty-state-title">{t("No customer reviews available for this product.")}</p>
                </div>
              ) : (
                <div className="reviews-list">
                  {detail!.reviews.map((review: ReviewItemDTO) => {
                    const reviewDate = formatReviewDate(review.timestamp);
                    return (
                      <article key={review.review_id} className="review-card">
                        <div className="review-card-head">
                          <span className="review-card-title">
                            {review.title ? safeDisplayText(review.title) : t("Buyer Review")}
                          </span>
                          <span className="review-card-meta">
                            {[
                              review.rating !== null && Number.isFinite(review.rating)
                                ? `${review.rating.toFixed(1)} / 5`
                                : null,
                              review.verified_purchase ? t("Verified Purchase") : null,
                              review.helpful_vote > 0
                                ? `${review.helpful_vote} ${t("helpful")}`
                                : null,
                              reviewDate,
                            ]
                              .filter(Boolean)
                              .join(" | ")}
                          </span>
                        </div>
                        <p className="review-card-body">{safeDisplayText(review.text)}</p>
                        {review.absa.length > 0 && (
                          <div className="review-absa-tags">
                            {review.absa.map((tag, idx) => (
                              <span
                                key={`${review.review_id}-${tag.aspect}-${idx}`}
                                className={`sentiment-pill ${formatSentimentTone(tag.sentiment)}`}
                              >
                                {`${formatAspectLabel(tag.aspect)}: ${t(formatSentimentLabel(tag.sentiment))}`}
                              </span>
                            ))}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
};
