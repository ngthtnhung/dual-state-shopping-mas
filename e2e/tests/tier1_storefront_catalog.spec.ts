import { test, expect } from "@playwright/test";
import {
  ApiClient,
  attachBrowserMonitors,
  closeProductDetailModal,
  extractFacetName,
  gotoApp,
  openStorefrontCard,
  PRODUCT_FIXTURES,
  waitForCatalogResponse,
} from "../src/fixtures";

test.describe("Tier 1 — Storefront Catalog, Search/Filters & Product Detail (F1–F3)", () => {
  test("T1-F1-01: GET /api/health reports catalog and review indices ready", async () => {
    const api = new ApiClient();
    const health = await api.getHealth();
    expect(["ok", "degraded"]).toContain(health.status);
    expect(health.catalog_ready).toBe(true);
    expect(health.catalog_count).toBeGreaterThan(30_000);
    expect(health.reviews_ready).toBe(true);
    expect(typeof health.absa_loaded).toBe("boolean");
    expect(typeof health.ollama_reachable).toBe("boolean");
  });

  test("T1-F1-02: GET /api/catalog returns paginated items and facets", async () => {
    const api = new ApiClient();
    const page1 = await api.getCatalog({ page: 1, page_size: 24 });
    expect(page1.items).toHaveLength(24);
    expect(page1.total).toBeGreaterThan(30_000);
    expect(page1.page).toBe(1);
    expect(page1.page_size).toBe(24);
    expect(Array.isArray(page1.facets.stores)).toBe(true);
    expect(page1.facets.stores.length).toBeGreaterThan(0);
    expect(Array.isArray(page1.facets.categories)).toBe(true);
    expect(page1.facets.price_range).toBeDefined();
  });

  test("T1-F1-03: Storefront grid renders product cards at 1440x900 with zero errors", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);
    const cards = page.locator('[data-testid^="product-card-"]');
    await expect(cards.first()).toBeVisible();
    const count = await cards.count();
    expect(count).toBeGreaterThanOrEqual(1);
    monitor.assertZeroErrors("T1-F1-03");
  });

  test("T1-F1-04: Storefront pagination advances to page 2 with non-overlapping products", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);

    const page1Cards = page.locator('[data-testid^="product-card-"]');
    await expect(page1Cards.first()).toBeVisible();
    const page1Asins = await page1Cards.evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-testid") ?? "")
    );
    expect(page1Asins.length).toBeGreaterThan(0);

    const nextBtn = page
      .locator('[data-testid="storefront-next-page-btn"]')
      .or(page.getByRole("button", { name: /next/i }))
      .first();
    await expect(nextBtn).toBeVisible();
    await expect(nextBtn).toBeEnabled();

    const page2Promise = waitForCatalogResponse(page, (u) => u.searchParams.get("page") === "2");
    await nextBtn.click();
    const page2Res = await page2Promise;
    expect(page2Res.status()).toBe(200);

    await expect
      .poll(async () => {
        const asins = await page
          .locator('[data-testid^="product-card-"]')
          .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid") ?? ""));
        return asins.some((id) => !page1Asins.includes(id));
      })
      .toBe(true);

    monitor.assertZeroErrors("T1-F1-04");
  });

  test("T1-F1-05: Catalog sort_by orders by rating descending vs price ascending/descending", async () => {
    const api = new ApiClient();
    const byRating = await api.getCatalog({
      sort_by: "rating",
      include_unpriced: false,
      page: 1,
      page_size: 20,
    });
    expect(byRating.items.length).toBeGreaterThan(1);
    for (let i = 1; i < byRating.items.length; i += 1) {
      const prev = byRating.items[i - 1].average_rating;
      const curr = byRating.items[i].average_rating;
      if (prev != null && curr != null) {
        expect(prev).toBeGreaterThanOrEqual(curr);
      }
    }

    const byPriceAsc = await api.getCatalog({
      sort_by: "price_asc",
      include_unpriced: false,
      page: 1,
      page_size: 20,
    });
    expect(byPriceAsc.items.length).toBeGreaterThan(1);
    for (let i = 1; i < byPriceAsc.items.length; i += 1) {
      const prev = byPriceAsc.items[i - 1].price;
      const curr = byPriceAsc.items[i].price;
      if (prev != null && curr != null) {
        expect(prev).toBeLessThanOrEqual(curr);
      }
    }

    const byPriceDesc = await api.getCatalog({
      sort_by: "price_desc",
      include_unpriced: false,
      page: 1,
      page_size: 20,
    });
    expect(byPriceDesc.items.length).toBeGreaterThan(1);
    for (let i = 1; i < byPriceDesc.items.length; i += 1) {
      const prev = byPriceDesc.items[i - 1].price;
      const curr = byPriceDesc.items[i].price;
      if (prev != null && curr != null) {
        expect(prev).toBeGreaterThanOrEqual(curr);
      }
    }
  });

  test("T1-F1-06: Rendered product cards display title, store/rating, and formatted price or unpriced label", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);
    const firstCard = page.locator('[data-testid^="product-card-"]').first();
    await expect(firstCard).toBeVisible();
    const text = (await firstCard.innerText()).trim();
    expect(text.length).toBeGreaterThan(10);
    expect(text).not.toContain("$null");
    expect(text).not.toContain("NaN");
    expect(/(\$[0-9]|unpriced|unavailable|n\/a)/i.test(text)).toBe(true);
    monitor.assertZeroErrors("T1-F1-06");
  });

  test("T1-F2-01: Storefront search input filters catalog via API and updates grid", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);

    const searchInput = page.getByTestId("storefront-search-input");
    const applyBtn = page.getByTestId("storefront-filter-apply-btn");
    await searchInput.fill("Lenovo ThinkPad");

    const catalogResPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes("thinkpad")
    );
    await applyBtn.click();
    const res = await catalogResPromise;
    expect(res.status()).toBe(200);
    const payload = (await res.json()) as { items: Array<{ title: string }>; total: number };
    expect(payload.total).toBeGreaterThan(0);
    expect(payload.total).toBeLessThan(30_000);
    expect(payload.items.length).toBeGreaterThan(0);

    monitor.assertZeroErrors("T1-F2-01");
  });

  test("T1-F2-02: Store and category facet filters return matching products", async () => {
    const api = new ApiClient();
    const initial = await api.getCatalog({ page: 1, page_size: 10 });
    const storeName = extractFacetName(initial.facets.stores[0]);
    expect(storeName.length).toBeGreaterThan(0);

    const byStore = await api.getCatalog({ store: storeName, page: 1, page_size: 20 });
    expect(byStore.total).toBeGreaterThan(0);
    for (const item of byStore.items) {
      expect((item.store ?? "").toLowerCase()).toBe(storeName.toLowerCase());
    }

    if (initial.facets.categories.length > 0) {
      const catName = extractFacetName(initial.facets.categories[0]);
      const byCat = await api.getCatalog({ category: catName, page: 1, page_size: 20 });
      expect(byCat.total).toBeGreaterThan(0);
    }
  });

  test("T1-F2-03: Price bounds and include_unpriced=false enforce strict price range", async () => {
    const api = new ApiClient();
    const filtered = await api.getCatalog({
      min_price: 400,
      max_price: 900,
      include_unpriced: false,
      page: 1,
      page_size: 24,
    });
    expect(filtered.total).toBeGreaterThan(0);
    expect(filtered.items.length).toBeGreaterThan(0);
    for (const item of filtered.items) {
      expect(item.price).not.toBeNull();
      expect(item.price as number).toBeGreaterThanOrEqual(400);
      expect(item.price as number).toBeLessThanOrEqual(900);
    }
  });

  test("T1-F2-04: Spec filters min_ram_gb, min_storage_gb, and min_display_in narrow catalog", async () => {
    const api = new ApiClient();
    const filtered = await api.getCatalog({
      min_ram_gb: 16,
      min_storage_gb: 512,
      min_display_in: 14,
      page: 1,
      page_size: 20,
    });
    expect(filtered.total).toBeGreaterThan(0);
    expect(filtered.items.length).toBeGreaterThan(0);
  });

  test("T1-F2-05: min_rating=4.0 returns only products meeting rating threshold", async () => {
    const api = new ApiClient();
    const filtered = await api.getCatalog({
      min_rating: 4.0,
      page: 1,
      page_size: 24,
    });
    expect(filtered.total).toBeGreaterThan(0);
    for (const item of filtered.items) {
      if (item.average_rating != null) {
        expect(item.average_rating).toBeGreaterThanOrEqual(4.0);
      }
    }
  });

  test("T1-F2-06: Reset filters button restores search input and full catalog total", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);

    const searchInput = page.getByTestId("storefront-search-input");
    const applyBtn = page.getByTestId("storefront-filter-apply-btn");
    const resetBtn = page.getByTestId("storefront-filter-reset-btn");

    await searchInput.fill("Acer Aspire");
    const filteredResPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes("acer")
    );
    await applyBtn.click();
    const filteredRes = await filteredResPromise;
    const filteredJson = (await filteredRes.json()) as { total: number };
    expect(filteredJson.total).toBeLessThan(30_000);

    const resetResPromise = waitForCatalogResponse(page, (u) => !(u.searchParams.get("q") ?? ""));
    await resetBtn.click();
    const resetRes = await resetResPromise;
    const resetJson = (await resetRes.json()) as { total: number };

    await expect(searchInput).toHaveValue("");
    expect(resetJson.total).toBeGreaterThan(30_000);
    monitor.assertZeroErrors("T1-F2-06");
  });

  test("T1-F3-01: GET /api/catalog/{parent_asin} returns product, reviews, reviews_total, absa_summary", async () => {
    const api = new ApiClient();
    const detail = await api.getProduct(PRODUCT_FIXTURES.PRICED_RICH.parentAsin);
    expect(detail.product.parent_asin).toBe(PRODUCT_FIXTURES.PRICED_RICH.parentAsin);
    expect(detail.product.store).toBe(PRODUCT_FIXTURES.PRICED_RICH.store);
    expect(detail.product.price).toBeGreaterThanOrEqual(PRODUCT_FIXTURES.PRICED_RICH.expectedMinPrice);
    expect(detail.product.price).toBeLessThanOrEqual(PRODUCT_FIXTURES.PRICED_RICH.expectedMaxPrice);
    expect(Array.isArray(detail.reviews)).toBe(true);
    expect(detail.reviews.length).toBeGreaterThan(0);
    expect(detail.reviews_total).toBeGreaterThanOrEqual(PRODUCT_FIXTURES.PRICED_RICH.expectedMinReviews);
    expect(Array.isArray(detail.absa_summary)).toBe(true);
  });

  test("T1-F3-02: Clicking product card opens ProductDetailModal with title, specs, and details", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);
    const asin = await openStorefrontCard(page);
    const modal = page.getByTestId("product-detail-modal");
    const modalText = await modal.innerText();
    expect(modalText.trim().length).toBeGreaterThan(20);
    expect(asin.length).toBeGreaterThan(0);
    monitor.assertZeroErrors("T1-F3-02");
  });

  test("T1-F3-03: Case-variant details keys and nested details render cleanly via API and UI", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const api = new ApiClient();

    const batteryDetail = await api.getProduct(PRODUCT_FIXTURES.CASE_VARIANT_BATTERY.parentAsin);
    expect(Object.keys(batteryDetail.product.details).length).toBeGreaterThan(0);

    const nestedDetail = await api.getProduct(PRODUCT_FIXTURES.NESTED_DETAILS.parentAsin);
    expect(nestedDetail.product.details).toBeDefined();

    await gotoApp(page);
    const searchInput = page.getByTestId("storefront-search-input");
    await searchInput.fill("Gateway Ultra Slim Budget Notebook Pentium");
    const searchPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes("gateway")
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    const searchRes = await searchPromise;
    expect(searchRes.status()).toBe(200);

    await openStorefrontCard(page, PRODUCT_FIXTURES.NESTED_DETAILS.parentAsin);
    const modalText = await page.getByTestId("product-detail-modal").innerText();
    expect(modalText).not.toContain("[object Object]");
    expect(modalText.toLowerCase()).toContain("gateway");
    monitor.assertZeroErrors("T1-F3-03");
  });

  test("T1-F3-04: ProductDetailModal displays buyer reviews and ABSA aspect-sentiment summary", async ({
    page,
  }, testInfo) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);
    await page.getByTestId("storefront-search-input").fill("A314-23P-R3QA");
    const resPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes("a314-23p-r3qa")
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    const catalogRes = await resPromise;
    expect(catalogRes.status()).toBe(200);

    let releaseAnalysis = () => {};
    const analysisGate = new Promise<void>((resolve) => { releaseAnalysis = resolve; });
    await page.route(
      (url) =>
        (url.pathname.endsWith(`/api/catalog/${PRODUCT_FIXTURES.PRICED_RICH.parentAsin}/reviews`) ||
          url.pathname.endsWith(`/api/catalog/${PRODUCT_FIXTURES.PRICED_RICH.parentAsin}`)) &&
        url.searchParams.get("analyze_absa") === "true",
      async (route) => {
        await analysisGate;
        await route.continue();
      },
      { times: 1 },
    );

    const modal = page.getByTestId("product-detail-modal");
    try {
      await openStorefrontCard(page, PRODUCT_FIXTURES.PRICED_RICH.parentAsin);
      await expect(modal.getByRole("heading", { name: /customer reviews/i })).toBeVisible();
      const status = modal.getByRole("status");
      await expect(status).toContainText("Analyzing review aspects");
      await status.scrollIntoViewIfNeeded();
      await testInfo.attach("review-aspects-loading", { body: await page.screenshot(), contentType: "image/png" });
    } finally {
      releaseAnalysis();
    }
    const aspectCount = modal.getByText(/^Positive:\s*\d+$/).first();
    await expect(aspectCount).toBeVisible({ timeout: 45_000 });
    monitor.assertZeroErrors("T1-F3-04");
  });

  test("T1-F3-05: ProductDetailModal closes cleanly via product-detail-close-btn", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);
    await openStorefrontCard(page);
    await closeProductDetailModal(page);
    await expect(page.getByTestId("storefront-grid")).toBeVisible();
    monitor.assertZeroErrors("T1-F3-05");
  });

  test("T1-F3-06: Product features and description render cleanly without unescaped HTML", async () => {
    const api = new ApiClient();
    const detail = await api.getProduct(PRODUCT_FIXTURES.PRICED_RICH.parentAsin);
    expect(Array.isArray(detail.product.features)).toBe(true);
    expect(detail.product.features.length).toBeGreaterThan(0);
    expect(Array.isArray(detail.product.description)).toBe(true);
    for (const feat of detail.product.features) {
      expect(feat).not.toMatch(/&amp;|&lt;|&gt;/);
    }
  });
});
