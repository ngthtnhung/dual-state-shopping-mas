import { test, expect } from "@playwright/test";
import { assertCleanDomAndGeometry, VIEWPORT_PROFILES } from "../src/dom_auditor";
import {
  ApiClient,
  assertValidAssistantResponse,
  attachBrowserMonitors,
  closeProductDetailModal,
  gotoApp,
  openStorefrontCard,
  QUERY_FIXTURES,
  requireAlternateModel,
  selectHeaderModel,
  sendAdvisoryAndWait,
  waitForCatalogResponse,
} from "../src/fixtures";

test.describe("Tier 3 — Cross-Feature Pairwise Integration Tests (10 Tests)", () => {
  test("T3-01 (F2 x F1): Search + RAM filter persists across pagination and reset restores page 1", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);

    await page.getByTestId("storefront-search-input").fill("ASUS");
    const ramInput = page
      .locator(
        '[data-testid="storefront-ram-select"], [data-testid="storefront-min-ram-input"], [data-testid="storefront-ram-input"]'
      )
      .or(page.getByLabel(/ram/i))
      .first();
    await expect(ramInput, "Storefront RAM filter control must be visible").toBeVisible();
    const tag = await ramInput.evaluate((e) => e.tagName.toLowerCase());
    if (tag === "select") {
      const opt16 = await ramInput.locator("option").evaluateAll((opts) => {
        const hit = opts.find((o) => (o as HTMLOptionElement).value === "16" || /\b16\b/.test(o.textContent ?? ""));
        return hit ? (hit as HTMLOptionElement).value : null;
      });
      expect(opt16, "Expected 16GB option in RAM filter select").not.toBeNull();
      await ramInput.selectOption(opt16!);
    } else {
      await ramInput.fill("16");
    }

    const filterPromise = waitForCatalogResponse(
      page,
      (u) =>
        (u.searchParams.get("q") ?? "").toLowerCase().includes("asus") &&
        u.searchParams.get("min_ram_gb") === "16"
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    const filterRes = await filterPromise;
    expect(filterRes.status()).toBe(200);
    const filterPayload = (await filterRes.json()) as { total: number; page_size: number };
    expect(filterPayload.total).toBeGreaterThan(filterPayload.page_size);

    const nextBtn = page
      .locator('[data-testid="storefront-next-page-btn"]')
      .or(page.getByRole("button", { name: /next/i }))
      .first();
    await expect(nextBtn).toBeVisible();
    await expect(nextBtn).toBeEnabled();

    const page2Promise = waitForCatalogResponse(
      page,
      (u) =>
        u.searchParams.get("page") === "2" &&
        (u.searchParams.get("q") ?? "").toLowerCase().includes("asus") &&
        u.searchParams.get("min_ram_gb") === "16"
    );
    await nextBtn.click();
    const page2Res = await page2Promise;
    expect(page2Res.status()).toBe(200);

    const resetPromise = waitForCatalogResponse(page, (u) => !(u.searchParams.get("q") ?? ""));
    await page.getByTestId("storefront-filter-reset-btn").click();
    const resetRes = await resetPromise;
    expect(resetRes.status()).toBe(200);
    await expect(page.getByTestId("storefront-search-input")).toHaveValue("");
    monitor.assertZeroErrors("T3-01");
  });

  test("T3-02 (F2 x F3): Filtered priced range matches ProductDetailModal price and ABSA reviews", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const api = new ApiClient();
    const priced = await api.getCatalog({
      min_price: 500,
      max_price: 1200,
      include_unpriced: false,
      page: 1,
      page_size: 12,
    });
    expect(priced.items.length).toBeGreaterThan(0);

    let target = priced.items[0];
    let searchQuery = target.title.split(/\s+/).slice(0, 5).join(" ");
    for (const candidate of priced.items) {
      const candidateQuery = candidate.title.split(/\s+/).slice(0, 5).join(" ");
      const probe = await api.getCatalog({ q: candidateQuery, page: 1, page_size: 24 });
      if (probe.items.some((it) => it.parent_asin === candidate.parent_asin)) {
        target = candidate;
        searchQuery = candidateQuery;
        break;
      }
    }
    expect(target.price).not.toBeNull();
    expect(target.price as number).toBeGreaterThanOrEqual(500);
    expect(target.price as number).toBeLessThanOrEqual(1200);

    await gotoApp(page);
    await page.getByTestId("storefront-search-input").fill(searchQuery);
    const firstWord = searchQuery.split(/\s+/)[0].toLowerCase();
    const searchResPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes(firstWord)
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    const searchRes = await searchResPromise;
    expect(searchRes.status()).toBe(200);

    await openStorefrontCard(page, target.parent_asin);
    const detail = await api.getProduct(target.parent_asin);
    expect(detail.product.price as number).toBeGreaterThanOrEqual(500);
    expect(detail.product.price as number).toBeLessThanOrEqual(1200);

    const modalText = await page.getByTestId("product-detail-modal").innerText();
    const p = detail.product.price as number;
    const priceTwoDec = p.toFixed(2);
    const priceWithCommas = p.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const priceWhole = Math.floor(p).toString();
    expect(
      modalText.includes(priceTwoDec) ||
        modalText.includes(priceWithCommas) ||
        modalText.includes(`$${priceWhole}`),
      `Expected rendered modal DOM to display price ~$${priceTwoDec}; got: ${modalText.slice(0, 300)}`
    ).toBe(true);

    if (detail.reviews_total > 0) {
      expect(/review/i.test(modalText)).toBe(true);
    }
    if (detail.absa_summary.length > 0) {
      expect(/\b(positive|negative|neutral|conflict)\b/i.test(modalText)).toBe(true);
    }

    await closeProductDetailModal(page);
    monitor.assertZeroErrors("T3-02");
  });

  test("T3-03 (F4 x F5): Pre-session HeaderModelBar selection applies to new Advisory session and turn", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const api = new ApiClient();
    const models = await api.getModels();
    const target = await requireAlternateModel(models, {
      provider: models.default_provider,
      model: models.default_model,
    });

    await gotoApp(page, "showcase");
    await selectHeaderModel(page, target);

    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.acerModel);
    expect(turn.active_model.provider).toBe(target.provider);
    expect(turn.active_model.model).toBe(target.model);
    assertValidAssistantResponse(turn.assistant_response);
    monitor.assertZeroErrors("T3-03");
  });

  test("T3-04 (F5 x F4 x F6): Clarification turn -> mid-session model switch -> follow-up preserves constraints", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const api = new ApiClient();
    const models = await api.getModels();

    await gotoApp(page, "showcase");
    const turn1 = await sendAdvisoryAndWait(
      page,
      QUERY_FIXTURES.MULTI_TURN_CLARIFICATION.studentRam.initial
    );
    expect(turn1.decision.action).toBe("ASK_CLARIFICATION");

    const target = await requireAlternateModel(models, turn1.active_model);
    await selectHeaderModel(page, target);

    const patchPromise = page.waitForResponse(
      (res) => res.url().includes("/model") && res.request().method() === "PATCH"
    );
    await page.getByTestId("model-switch-btn").click();
    expect((await patchPromise).status()).toBe(200);

    const turn2 = await sendAdvisoryAndWait(
      page,
      QUERY_FIXTURES.MULTI_TURN_CLARIFICATION.studentRam.followUp
    );
    expect(turn2.active_model.provider).toBe(target.provider);
    expect(turn2.active_model.model).toBe(target.model);
    expect(turn2.enriched_query.toLowerCase()).toContain("16");
    expect(turn2.enriched_query).toContain("1000");
    monitor.assertZeroErrors("T3-04");
  });

  test("T3-05 (F6 x F7): Experiential battery query activates evidence agents and renders trace/evidence/limitations", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.EVIDENCE_AGENTS.reliableBatteryReviews);
    const actionsStr = turn.trace.actions_taken.join(" ");
    expect(
      actionsStr.includes("ACTIVATE_EVIDENCE_AGENTS") ||
        actionsStr.includes("ACTIVATE_REVIEW_ABSA_AGENT")
    ).toBe(true);
    expect(turn.decision.limitations.length).toBeGreaterThanOrEqual(1);

    await expect(page.getByTestId("advisory-trace-panel")).toBeVisible();
    await expect(page.getByTestId("advisory-evidence-panel")).toBeVisible();
    monitor.assertZeroErrors("T3-05");
  });

  test("T3-06 (F7 x F3): Recommended laptop cross-link opens matching ProductDetailModal", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.gamingExplicit);
    expect(turn.decision.action).toBe("RECOMMEND");
    expect(turn.decision.recommendations.length).toBeGreaterThan(0);

    const rec = turn.decision.recommendations[0];
    const inspectBtn = page
      .locator(`[data-testid="recommend-inspect-${rec.parent_asin}"]`)
      .or(
        page
          .getByTestId("advisory-turns-list")
          .getByRole("button", { name: /inspect|detail|view/i })
          .first()
      )
      .first();
    await expect(inspectBtn).toBeVisible();
    await inspectBtn.click();

    await expect(page.getByTestId("product-detail-modal")).toBeVisible();
    const modalText = await page.getByTestId("product-detail-modal").innerText();
    expect(modalText.toLowerCase()).toContain(rec.title.slice(0, 16).toLowerCase());
    await closeProductDetailModal(page);
    monitor.assertZeroErrors("T3-06");
  });

  test("T3-07 (F1 x F5 x F8): Storefront page 2 + 2-turn advisory session passes desktop DOM/geometry audit", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page);

    const nextBtn = page
      .locator('[data-testid="storefront-next-page-btn"]')
      .or(page.getByRole("button", { name: /next/i }))
      .first();
    const page2Promise = waitForCatalogResponse(page, (u) => u.searchParams.get("page") === "2");
    await nextBtn.click();
    await page2Promise;

    await sendAdvisoryAndWait(page, QUERY_FIXTURES.ASK_CLARIFICATION.display);
    await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.strictExplicit);

    await assertCleanDomAndGeometry(page, "T3-07 Storefront p2 + 2-turn Advisory");
    monitor.assertZeroErrors("T3-07");
  });

  test("T3-08 (F2 x F6 x F8): Empty Storefront + ABSTAIN_DISCLOSE at 768x1024 passes DOM/geometry audit", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.tablet);
    await gotoApp(page);

    await page.getByTestId("storefront-search-input").fill("zzzzqqqqxxxx9999");
    const emptyPromise = waitForCatalogResponse(
      page,
      (u) => u.searchParams.get("q") === "zzzzqqqqxxxx9999"
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    await emptyPromise;

    const absTurn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.ABSTAIN_DISCLOSE.impossible256);
    expect(absTurn.decision.action).toBe("ABSTAIN_DISCLOSE");

    await assertCleanDomAndGeometry(page, "T3-08 empty storefront + abstain at 768x1024");
    monitor.assertZeroErrors("T3-08");
  });

  test("T3-09 (F3 x F7 x F4): Modal inspect -> close -> model switch -> advisory keeps clean isolation", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const api = new ApiClient();
    const models = await api.getModels();

    await gotoApp(page);
    await openStorefrontCard(page);
    await closeProductDetailModal(page);

    const target = await requireAlternateModel(models, {
      provider: models.default_provider,
      model: models.default_model,
    });
    await selectHeaderModel(page, target);

    const switchBtn = page.getByTestId("model-switch-btn");
    await expect(switchBtn).toBeVisible();
    await expect(switchBtn).toBeEnabled();

    const maybeSessionResPromise = page
      .waitForResponse(
        (res) => {
          const method = res.request().method();
          if (method !== "PATCH" && method !== "POST") {
            return false;
          }
          try {
            const p = new URL(res.url()).pathname;
            return /^\/api\/sessions(?:\/[^/]+\/model)?$/.test(p);
          } catch {
            return false;
          }
        },
        { timeout: 3_000 }
      )
      .catch(() => null);

    await switchBtn.click();

    const statusBadge = page.getByTestId("model-status-badge");
    await expect(statusBadge).toBeVisible();

    const maybeSessionRes = await maybeSessionResPromise;
    if (maybeSessionRes) {
      expect(maybeSessionRes.status()).toBeLessThan(400);
      await expect
        .poll(async () => (await statusBadge.innerText()).trim().length)
        .toBeGreaterThan(0);
    } else {
      await expect
        .poll(async () => {
          const badgeText = (await statusBadge.innerText()).trim();
          return (
            badgeText.includes(target.model) ||
            (target.label ? badgeText.includes(target.label) : false)
          );
        })
        .toBe(true);
    }

    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit);
    expect(turn.active_model.provider).toBe(target.provider);
    expect(turn.active_model.model).toBe(target.model);
    expect(turn.decision.recommendations.length).toBeGreaterThan(0);
    await expect(page.getByTestId("product-detail-modal")).toBeHidden();
    monitor.assertZeroErrors("T3-09");
  });

  test("T3-10 (F4 x F7 x F8): Model status badge + TraceInspector at 390x844 passes DOM/geometry audit", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.mobile);
    await gotoApp(page, "showcase");

    await expect(page.getByTestId("model-status-badge")).toBeVisible();
    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.EVIDENCE_AGENTS.reviewOnly);
    assertValidAssistantResponse(turn.assistant_response);
    await expect(page.getByTestId("advisory-trace-panel")).toBeVisible();

    await assertCleanDomAndGeometry(page, "T3-10 mobile 390x844 trace + status badge");
    monitor.assertZeroErrors("T3-10");
  });
});
