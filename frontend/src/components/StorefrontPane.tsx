import { Pagination } from "./ui/Pagination";
import { useLocale } from "../i18n";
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
const PAGE_SIZE = 16;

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

function formatCardRating(
  avg: number,
  count: number,
  t: (label: string) => string,
  formatNum: (value: number) => string,
): string {
  if (!Number.isFinite(count) || count <= 0) {
    return t("No ratings");
  }
  const safeAvg = Number.isFinite(avg) ? avg.toFixed(1) : "0.0";
  return `${safeAvg} (${formatNum(count)})`;
}

export function formatCardSpecs(
  item: Pick<CatalogCardDTO, "ram_gb" | "storage_gb" | "display_in" | "specs" | "category">,
  t: (label: string) => string = (label) => label,
  language: string = "en",
): string {
  const parts: string[] = [];
  if (typeof item.ram_gb === "number" && Number.isFinite(item.ram_gb)) {
    parts.push(`${item.ram_gb} GB RAM`);
  }
  if (typeof item.storage_gb === "number" && Number.isFinite(item.storage_gb)) {
    parts.push(`${item.storage_gb} GB ${t("Storage")}`);
  }
  if (typeof item.display_in === "number" && Number.isFinite(item.display_in)) {
    parts.push(language === "vi" ? `${item.display_in} inch` : `${item.display_in} in`);
  }
  if (parts.length > 0) {
    return parts.join(" | ");
  }
  const specEntries = Object.entries(item.specs ?? {})
    .filter(([, v]) => typeof v === "string" && v.trim().length > 0)
    .slice(0, 2);
  if (specEntries.length > 0) {
    return specEntries.map(([k, v]) => `${t(k)}: ${v}`).join(" | ");
  }
  return item.category || t("Laptop computer");
}

function countActiveFilters(filters: FilterFormState): number {
  let count = 0;
  if (filters.q.trim()) count += 1;
  if (filters.store) count += 1;
  if (filters.category) count += 1;
  if (filters.minPrice.trim()) count += 1;
  if (filters.maxPrice.trim()) count += 1;
  if (!filters.includeUnpriced) count += 1;
  if (filters.minRating) count += 1;
  if (filters.minRamGb) count += 1;
  if (filters.minStorageGb) count += 1;
  if (filters.minDisplayIn) count += 1;
  return count;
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
  const { t, number, language } = useLocale();
  const [filtersOpen, setFiltersOpen] = useState(false);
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
              : t("Failed to load laptop catalog.");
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
  const activeFilterCount = countActiveFilters(applied);

  const handleApplySubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setApplied({ ...draft });
    setFiltersOpen(false);
    setPage(1);
    setFetchVersion((v) => v + 1);
  };

  const handleResetFilters = () => {
    setDraft(DEFAULT_FILTERS);
    setApplied(DEFAULT_FILTERS);
    setPage(1);
    setFetchVersion((v) => v + 1);
  };

  const handlePageChange = (next: number) => {
    document.getElementById("storefront")?.scrollIntoView();
    setPage(next);
  };

  const handleImageError = (asin: string) => {
    setBrokenImages((prev) => (prev[asin] ? prev : { ...prev, [asin]: true }));
  };

  return (
    <section id="storefront" className="pane" aria-label={t("Laptop Storefront Catalog")}>
      <div className="pane-header">
        <h2 className="pane-title">{t("Laptop Storefront")}</h2>
        <span className="pane-meta">
          {facets
            ? language === "vi"
              ? `${number(facets.total_products)} laptop (${number(facets.priced_count)} có giá)`
              : `${number(facets.total_products)} indexed laptops (${number(facets.priced_count)} priced)`
            : t("Loading catalog summary...")}
        </span>
      </div>

      <form className="storefront-filters" onSubmit={handleApplySubmit}>
        <div className="filter-search-row">
          <div className="filter-search-input-wrap">
            <input
              type="search"
              data-testid="storefront-search-input"
              aria-label={t("Search laptops")}
              className="form-control"
              placeholder={t("Search laptops, brand, specs, or ASIN...")}
              value={draft.q}
              onChange={(e) => setDraft((prev) => ({ ...prev, q: e.target.value }))}
            />
          </div>
          <div className="filter-actions-group">
            <Button type="button" size="md" variant="secondary" aria-expanded={filtersOpen}
              aria-controls="catalog-advanced-filters" data-testid="storefront-filter-toggle"
              onClick={() => setFiltersOpen((open) => !open)}>
              {activeFilterCount > 0 ? `${t("Filters")} (${activeFilterCount})` : t("Filters")}
            </Button>
            {!filtersOpen && <Button
              type="submit"
              variant="primary"
              size="md"
              data-testid="storefront-filter-apply-btn"
            >
              {t("Search")}
            </Button>}
          </div>
        </div>

        <div id="catalog-advanced-filters" hidden={!filtersOpen}>
        <div className="filter-grid">
          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-store-select">
              {t("Brand / Store")}
            </label>
            <select
              id="storefront-store-select"
              data-testid="storefront-store-select"
              className="form-control"
              value={draft.store}
              onChange={(e) => setDraft((prev) => ({ ...prev, store: e.target.value }))}
            >
              <option value="">{t("All Stores")}</option>
              {(facets?.stores ?? []).map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {`${entry.value} (${number(entry.count)})`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-category-select">
              {t("Category")}
            </label>
            <select
              id="storefront-category-select"
              data-testid="storefront-category-select"
              className="form-control"
              value={draft.category}
              onChange={(e) => setDraft((prev) => ({ ...prev, category: e.target.value }))}
            >
              <option value="">{t("All Categories")}</option>
              {(facets?.categories ?? []).map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {`${entry.value} (${number(entry.count)})`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-min-price-input">
              {t("Min Price ($)")}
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
              {t("Max Price ($)")}
            </label>
            <input
              id="storefront-max-price-input"
              data-testid="storefront-max-price-input"
              type="number"
              min={0}
              step="any"
              className="form-control"
              placeholder={t("Any")}
              value={draft.maxPrice}
              onChange={(e) => setDraft((prev) => ({ ...prev, maxPrice: e.target.value }))}
            />
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-min-rating-select">
              {t("Min Rating")}
            </label>
            <select
              id="storefront-min-rating-select"
              data-testid="storefront-min-rating-select"
              className="form-control"
              value={draft.minRating}
              onChange={(e) => setDraft((prev) => ({ ...prev, minRating: e.target.value }))}
            >
              <option value="">{t("Any Rating")}</option>
              <option value="4.5">{t("4.5+ stars")}</option>
              <option value="4">{t("4.0+ stars")}</option>
              <option value="3.5">{t("3.5+ stars")}</option>
              <option value="3">{t("3.0+ stars")}</option>
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-ram-select">
              {t("Min RAM (GB)")}
            </label>
            <select
              id="storefront-ram-select"
              data-testid="storefront-ram-select"
              className="form-control"
              value={draft.minRamGb}
              onChange={(e) => setDraft((prev) => ({ ...prev, minRamGb: e.target.value }))}
            >
              <option value="">{t("Any RAM")}</option>
              {ramOptions.map((ram) => (
                <option key={ram} value={String(ram)}>
                  {`${ram} GB+`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-storage-select">
              {t("Min Storage (GB)")}
            </label>
            <select
              id="storefront-storage-select"
              data-testid="storefront-storage-select"
              className="form-control"
              value={draft.minStorageGb}
              onChange={(e) => setDraft((prev) => ({ ...prev, minStorageGb: e.target.value }))}
            >
              <option value="">{t("Any Storage")}</option>
              {storageOptions.map((storage) => (
                <option key={storage} value={String(storage)}>
                  {storage >= 1024 ? `${(storage / 1024).toFixed(storage % 1024 === 0 ? 0 : 1)} TB+ (${storage} GB)` : `${storage} GB+`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-display-select">
              {t("Min Display (in)")}
            </label>
            <select
              id="storefront-display-select"
              data-testid="storefront-display-select"
              className="form-control"
              value={draft.minDisplayIn}
              onChange={(e) => setDraft((prev) => ({ ...prev, minDisplayIn: e.target.value }))}
            >
              <option value="">{t("Any Size")}</option>
              {displayOptions.map((disp) => (
                <option key={disp} value={String(disp)}>
                  {`${disp} in+`}
                </option>
              ))}
            </select>
          </div>

          <div className="filter-field">
            <label className="filter-label" htmlFor="storefront-sort-select">
              {t("Sort By")}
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
              <option value="rating">{t("Top Rated")}</option>
              <option value="reviews">{t("Most Reviewed")}</option>
              <option value="price_asc">{t("Price: Low to High")}</option>
              <option value="price_desc">{t("Price: High to Low")}</option>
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
            <span>{t("Include unpriced products")}</span>
          </label>
          <div className="filter-actions-group">
            {filtersOpen && <Button type="button" variant="secondary" size="md"
              data-testid="storefront-filter-reset-btn" onClick={handleResetFilters}>
              {t("Reset Filters")}
            </Button>}
            {filtersOpen && <Button type="submit" variant="primary" size="md" data-testid="storefront-filter-apply-btn">
              {t("Apply Filters")}
            </Button>}
          </div>
        </div>
        </div>
      </form>

      <div className="storefront-status-bar">
        <span>
          {loading
            ? t("Loading matching laptops...")
            : language === "vi"
              ? `${number(rangeStart)}–${number(rangeEnd)} trên ${number(total)} laptop`
              : `Showing ${number(rangeStart)}-${number(rangeEnd)} of ${number(total)} laptops`}
        </span>
        {!filtersOpen && (activeFilterCount > 0 || applied.sortBy !== DEFAULT_FILTERS.sortBy) &&
          <Button type="button" variant="ghost" size="sm" data-testid="storefront-filter-reset-btn" onClick={handleResetFilters}>
            {t("Reset Filters")}
          </Button>}
      </div>

      {error && (
        <div className="alert-banner" role="alert">
          {error}
        </div>
      )}

      <div
        data-testid="storefront-grid"
        aria-busy={loading}
        className={[
          items.length > 0 ? "storefront-grid" : "",
          loading && items.length > 0 ? "storefront-grid--loading" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {!loading && !error && items.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state-title">{t("No laptops match your current filters.")}</p>
            <p className="empty-state-desc">
              {t("Try broadening your search terms, raising Max Price, or including unpriced products.")}
            </p>
          </div>
        ) : (
          items.map((item, index) => {
            const imgSrc = item.primary_image || item.image;
            const showFallback = !imgSrc || Boolean(brokenImages[item.parent_asin]);
            const priceLabel = t(formatCardPrice(item.price));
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
                      <span className="product-thumb-fallback">{t("No image available")}</span>
                    ) : (
                      <img
                        src={imgSrc!}
                        alt={item.title}
                        loading={index < 4 ? "eager" : "lazy"}
                        onError={() => handleImageError(item.parent_asin)}
                      />
                    )}
                  </div>

                  <div className="product-card-meta">
                    <span className="product-card-store">{item.store || t("Unknown Brand")}</span>
                    <span className="product-card-rating">
                      {formatCardRating(item.average_rating, item.rating_number, t, number)}
                    </span>
                  </div>

                  <div className="product-card-title" title={item.title}>
                    {item.title}
                  </div>

                  <div className="product-card-specs">{formatCardSpecs(item, t, language)}</div>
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
                    variant="primary"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectProduct(item.parent_asin);
                    }}
                  >
                    {t("View Details")}
                  </Button>
                </div>
              </article>
            );
          })
        )}
      </div>

      <Pagination label={t("Laptop Storefront Catalog")} page={page} totalPages={totalPages}
        loading={loading} onChange={handlePageChange}
        testIds={["storefront-prev-page-btn", "storefront-next-page-btn"]} />
    </section>
  );
};
