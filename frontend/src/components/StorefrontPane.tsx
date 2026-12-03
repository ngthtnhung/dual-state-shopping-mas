import React, { useEffect, useMemo, useState } from "react";
import { ApiError, apiClient } from "../api/client";
import type {
  CatalogCardDTO,
  CatalogFacetsDTO,
  CatalogQueryParams,
  CatalogSortBy,
} from "../api/types";
import { Button } from "./ui/Button";

export interface StorefrontPaneProps {
  onSelectProduct: (parentAsin: string) => void;
}

interface FilterFormState {
  q: string;
  store: string;
  category: string;
  minPrice: string;
  maxPrice: string;
  includeUnpriced: boolean;
  minRating: string;
  minRamGb: string;
  minStorageGb: string;
  minDisplayIn: string;
  sortBy: CatalogSortBy;
}

const DEFAULT_FILTERS: FilterFormState = {
  q: "",
  store: "",
  category: "",
  minPrice: "",
  maxPrice: "",
  includeUnpriced: true,
  minRating: "",
  minRamGb: "",
  minStorageGb: "",
  minDisplayIn: "",
  sortBy: "rating",
};

const DEFAULT_RAM_OPTIONS = [4, 8, 12, 16, 32, 64];
const DEFAULT_STORAGE_OPTIONS = [128, 256, 512, 1024, 2048];
const DEFAULT_DISPLAY_OPTIONS = [11.6, 13.3, 14, 15.6, 16, 17.3];
const PAGE_SIZE = 18;

function mergeNumericOptions(facetValues: number[] | undefined, defaults: number[]): number[] {
  const merged = new Set<number>(defaults);
  if (Array.isArray(facetValues)) {
    for (const val of facetValues) {
      if (typeof val === "number" && Number.isFinite(val) && val > 0) {
        merged.add(val);
      }
    }
  }
  return Array.from(merged).sort((a, b) => a - b);
}

function parseOptionalNonNegativeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  return num;
}

function formatCardPrice(price: number | null | undefined): string {
  if (typeof price === "number" && Number.isFinite(price)) {
    return `$${price.toFixed(2)}`;
  }
  return "Price unavailable";
}

function formatCardRating(avg: number, count: number): string {
  if (!Number.isFinite(count) || count <= 0) {
    return "No ratings";
  }
  const safeAvg = Number.isFinite(avg) ? avg.toFixed(1) : "0.0";
  return `${safeAvg} (${count.toLocaleString()})`;
}

function formatCardSpecs(item: CatalogCardDTO): string {
  const parts: string[] = [];
  if (typeof item.ram_gb === "number" && Number.isFinite(item.ram_gb)) {
    parts.push(`${item.ram_gb} GB RAM`);
  }
  if (typeof item.storage_gb === "number" && Number.isFinite(item.storage_gb)) {
    parts.push(`${item.storage_gb} GB Storage`);
  }
  if (typeof item.display_in === "number" && Number.isFinite(item.display_in)) {
    parts.push(`${item.display_in} in`);
  }
  if (parts.length > 0) {
    return parts.join(" | ");
  }
  const specEntries = Object.entries(item.specs ?? {})
    .filter(([, v]) => typeof v === "string" && v.trim().length > 0)
    .slice(0, 2);
  if (specEntries.length > 0) {
    return specEntries.map(([k, v]) => `${k}: ${v}`).join(" | ");
  }
  return item.category || "Laptop computer";
}

function toCatalogQueryParams(filters: FilterFormState, page: number): CatalogQueryParams {
  return {
    q: filters.q.trim() || null,
    store: filters.store || null,
    category: filters.category || null,
    min_price: parseOptionalNonNegativeNumber(filters.minPrice),
    max_price: parseOptionalNonNegativeNumber(filters.maxPrice),
    include_unpriced: filters.includeUnpriced,
    min_rating: parseOptionalNonNegativeNumber(filters.minRating),
    min_ram_gb: parseOptionalNonNegativeNumber(filters.minRamGb),
    min_storage_gb: parseOptionalNonNegativeNumber(filters.minStorageGb),
    min_display_in: parseOptionalNonNegativeNumber(filters.minDisplayIn),
    sort_by: filters.sortBy,
    page,
    page_size: PAGE_SIZE,
  };
}

export const StorefrontPane: React.FC<StorefrontPaneProps> = ({ onSelectProduct }) => {
  const [draft, setDraft] = useState<FilterFormState>(DEFAULT_FILTERS);
  const [applied, setApplied] = useState<FilterFormState>(DEFAULT_FILTERS);
  const [page, setPage] = useState<number>(1);
  const [fetchVersion, setFetchVersion] = useState<number>(0);

  const [items, setItems] = useState<CatalogCardDTO[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [facets, setFacets] = useState<CatalogFacetsDTO | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const queryParams = toCatalogQueryParams(applied, page);
    apiClient
      .getCatalog(queryParams, { signal: controller.signal })
      .then((res) => {
        setItems(res.items);
        setTotal(res.total);
        setFacets(res.facets);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        const message =
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Failed to load laptop catalog.";
        setError(message);
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [applied, page, fetchVersion]);

  const ramOptions = useMemo(
    () => mergeNumericOptions(facets?.spec_options?.ram_gb, DEFAULT_RAM_OPTIONS),
    [facets],
  );
  const storageOptions = useMemo(
    () => mergeNumericOptions(facets?.spec_options?.storage_gb, DEFAULT_STORAGE_OPTIONS),
    [facets],
  );
  const displayOptions = useMemo(
    () => mergeNumericOptions(facets?.spec_options?.display_in, DEFAULT_DISPLAY_OPTIONS),
    [facets],
  );

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rangeStart = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeEnd = total === 0 ? 0 : Math.min(total, page * PAGE_SIZE);

  const handleApplySubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setApplied({ ...draft });
    setPage(1);
    setFetchVersion((v) => v + 1);
  };

  const handleResetFilters = () => {
    setDraft(DEFAULT_FILTERS);
    setApplied(DEFAULT_FILTERS);
    setPage(1);
    setFetchVersion((v) => v + 1);
  };

  const handlePrevPage = () => {
    setPage((prev) => Math.max(1, prev - 1));
  };

  const handleNextPage = () => {
    setPage((prev) => Math.min(totalPages, prev + 1));
  };

  const handleImageError = (asin: string) => {
    setBrokenImages((prev) => (prev[asin] ? prev : { ...prev, [asin]: true }));
  };

  return (
    <section id="storefront" className="pane" aria-label="Laptop Storefront Catalog">
      <div className="pane-header">
        <h2 className="pane-title">Laptop Storefront</h2>
        <span className="pane-meta">
          {facets
            ? `${facets.total_products.toLocaleString()} indexed laptops (${facets.priced_count.toLocaleString()} priced)`
            : "Loading catalog summary..."}
        </span>
      </div>

      <form className="storefront-filters" onSubmit={handleApplySubmit}>
        <div className="filter-search-row">
          <div className="filter-search-input-wrap">
            <input
              type="search"
              data-testid="storefront-search-input"
              aria-label="Search laptops"
              className="form-control"
              placeholder="Search laptops, brand, specs, or ASIN..."
              value={draft.q}
              onChange={(e) => setDraft((prev) => ({ ...prev, q: e.target.value }))}
            />
          </div>
          <div className="filter-actions-group">
            <Button
              type="submit"
              variant="primary"
              size="md"
              data-testid="storefront-filter-apply-btn"
            >
              Apply Filters
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="md"
              data-testid="storefront-filter-reset-btn"
              onClick={handleResetFilters}
            >
              Reset Filters
            </Button>
          </div>
        </div>

        <div className="filter-grid">
          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-store-select">
              Brand / Store
            </label>
            <select
              id="storefront-store-select"
              data-testid="storefront-store-select"
              className="form-control"
              value={draft.store}
              onChange={(e) => setDraft((prev) => ({ ...prev, store: e.target.value }))}
            >
              <option value="">All Stores</option>
              {(facets?.stores ?? []).map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {`${entry.value} (${entry.count.toLocaleString()})`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-category-select">
              Category
            </label>
            <select
              id="storefront-category-select"
              data-testid="storefront-category-select"
              className="form-control"
              value={draft.category}
              onChange={(e) => setDraft((prev) => ({ ...prev, category: e.target.value }))}
            >
              <option value="">All Categories</option>
              {(facets?.categories ?? []).map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {`${entry.value} (${entry.count.toLocaleString()})`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-min-price-input">
              Min Price ($)
            </label>
            <input
              id="storefront-min-price-input"
              data-testid="storefront-min-price-input"
              type="number"
              min={0}
              step="any"
              className="form-control"
              placeholder="0"
              value={draft.minPrice}
              onChange={(e) => setDraft((prev) => ({ ...prev, minPrice: e.target.value }))}
            />
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-max-price-input">
              Max Price ($)
            </label>
            <input
              id="storefront-max-price-input"
              data-testid="storefront-max-price-input"
              type="number"
              min={0}
              step="any"
              className="form-control"
              placeholder="Any"
              value={draft.maxPrice}
              onChange={(e) => setDraft((prev) => ({ ...prev, maxPrice: e.target.value }))}
            />
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-min-rating-select">
              Min Rating
            </label>
            <select
              id="storefront-min-rating-select"
              data-testid="storefront-min-rating-select"
              className="form-control"
              value={draft.minRating}
              onChange={(e) => setDraft((prev) => ({ ...prev, minRating: e.target.value }))}
            >
              <option value="">Any Rating</option>
              <option value="4.5">4.5+ stars</option>
              <option value="4">4.0+ stars</option>
              <option value="3.5">3.5+ stars</option>
              <option value="3">3.0+ stars</option>
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-ram-select">
              Min RAM (GB)
            </label>
            <select
              id="storefront-ram-select"
              data-testid="storefront-ram-select"
              className="form-control"
              value={draft.minRamGb}
              onChange={(e) => setDraft((prev) => ({ ...prev, minRamGb: e.target.value }))}
            >
              <option value="">Any RAM</option>
              {ramOptions.map((ram) => (
                <option key={ram} value={String(ram)}>
                  {`${ram} GB+`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-storage-select">
              Min Storage (GB)
            </label>
            <select
              id="storefront-storage-select"
              data-testid="storefront-storage-select"
              className="form-control"
              value={draft.minStorageGb}
              onChange={(e) => setDraft((prev) => ({ ...prev, minStorageGb: e.target.value }))}
            >
              <option value="">Any Storage</option>
              {storageOptions.map((storage) => (
                <option key={storage} value={String(storage)}>
                  {storage >= 1024 ? `${(storage / 1024).toFixed(storage % 1024 === 0 ? 0 : 1)} TB+ (${storage} GB)` : `${storage} GB+`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-display-select">
              Min Display (in)
            </label>
            <select
              id="storefront-display-select"
              data-testid="storefront-display-select"
              className="form-control"
              value={draft.minDisplayIn}
              onChange={(e) => setDraft((prev) => ({ ...prev, minDisplayIn: e.target.value }))}
            >
              <option value="">Any Size</option>
              {displayOptions.map((disp) => (
                <option key={disp} value={String(disp)}>
                  {`${disp} in+`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-sort-select">
              Sort By
            </label>
            <select
              id="storefront-sort-select"
              data-testid="storefront-sort-select"
              className="form-control"
              value={draft.sortBy}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, sortBy: e.target.value as CatalogSortBy }))
              }
            >
              <option value="rating">Top Rated</option>
              <option value="reviews">Most Reviewed</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
            </select>
          </div>
        </div>

        <div className="filter-footer-row">
          <label className="checkbox-label" htmlFor="storefront-include-unpriced-checkbox">
            <input
              id="storefront-include-unpriced-checkbox"
              data-testid="storefront-include-unpriced-checkbox"
              type="checkbox"
              checked={draft.includeUnpriced}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, includeUnpriced: e.target.checked }))
              }
            />
            <span>Include unpriced products</span>
          </label>
        </div>
      </form>

      <div className="storefront-status-bar">
        <span>
          {loading
            ? "Loading matching laptops..."
            : `Showing ${rangeStart.toLocaleString()}-${rangeEnd.toLocaleString()} of ${total.toLocaleString()} laptops`}
        </span>
        <span>{`Page ${page.toLocaleString()} of ${totalPages.toLocaleString()}`}</span>
      </div>

      {error && (
        <div className="alert-banner" role="alert">
          {error}
        </div>
      )}

      <div data-testid="storefront-grid" className={items.length > 0 ? "storefront-grid" : ""}>
        {!loading && !error && items.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state-title">No laptops match your current filters.</p>
            <p className="empty-state-desc">
              Try broadening your search terms, raising Max Price, or including unpriced products.
            </p>
          </div>
        ) : (
          items.map((item) => {
            const imgSrc = item.primary_image || item.image;
            const showFallback = !imgSrc || Boolean(brokenImages[item.parent_asin]);
            const priceLabel = formatCardPrice(item.price);
            const isUnpriced = item.price === null || !Number.isFinite(item.price);

            return (
              <article
                key={item.parent_asin}
                data-testid={`product-card-${item.parent_asin}`}
                className="product-card"
                onClick={() => onSelectProduct(item.parent_asin)}
              >
                <div className="product-card-top">
                  <div className="product-thumb">
                    {showFallback ? (
                      <span className="product-thumb-fallback">No image available</span>
                    ) : (
                      <img
                        src={imgSrc!}
                        alt={item.title}
                        loading="lazy"
                        onError={() => handleImageError(item.parent_asin)}
                      />
                    )}
                  </div>

                  <div className="product-card-meta">
                    <span className="product-card-store">{item.store || "Unknown Brand"}</span>
                    <span className="product-card-rating">
                      {formatCardRating(item.average_rating, item.rating_number)}
                    </span>
                  </div>

                  <div className="product-card-title" title={item.title}>
                    {item.title}
                  </div>

                  <div className="product-card-specs">{formatCardSpecs(item)}</div>
                </div>

                <div className="product-card-footer">
                  <span
                    className={`product-card-price${
                      isUnpriced ? " product-card-price--unavailable" : ""
                    }`}
                  >
                    {priceLabel}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectProduct(item.parent_asin);
                    }}
                  >
                    View Details
                  </Button>
                </div>
              </article>
            );
          })
        )}
      </div>

      <div className="pagination-bar">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="storefront-prev-page-btn"
          disabled={loading || page <= 1}
          onClick={handlePrevPage}
        >
          Previous
        </Button>

        <span className="pagination-info">
          {`Page ${page.toLocaleString()} of ${totalPages.toLocaleString()}`}
        </span>

        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="storefront-next-page-btn"
          disabled={loading || page >= totalPages || total === 0}
          onClick={handleNextPage}
        >
          Next
        </Button>
      </div>
    </section>
  );
};
