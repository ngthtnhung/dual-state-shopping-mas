import { test, expect } from "@playwright/test";
import { assertCleanDomAndGeometry, auditTextOnlyButtons, VIEWPORT_PROFILES } from "../src/dom_auditor";
import {
  ApiClient,
  assertValidAssistantResponse,
  attachBrowserMonitors,
  closeProductDetailModal,
  enableIncludeUnpricedIfPresent,
  gotoApp,
  openStorefrontCard,
  PRODUCT_FIXTURES,
  QUERY_FIXTURES,
  sendAdvisoryAndWait,
  waitForCatalogResponse,
} from "../src/fixtures";

test.describe("Tier 2 — Boundary Value Analysis & Corner/Error Cases (44 Tests)", () => {
  // === F1 Boundaries (5) ===
  test("T2-F1-01: GET /api/catalog rejects page=0 and page=-1 with 400/422 (never 500)", async () => {
    const api = new ApiClient();
    const res0 = await api.requestRaw("GET", "/api/catalog?page=0");
    expect([400, 422]).toContain(res0.status);
    const resNeg = await api.requestRaw("GET", "/api/catalog?page=-1");
    expect([400, 422]).toContain(resNeg.status);
  });

  test("T2-F1-02: GET /api/catalog handles page_size=0 and oversized page_size=500 without 500", async () => {
    const api = new ApiClient();
    const resZero = await api.requestRaw("GET", "/api/catalog?page_size=0");
    expect([400, 422]).toContain(resZero.status);

    const resLarge = await api.requestRaw<{ items?: unknown[]; page_size?: number }>(
      "GET",
      "/api/catalog?page_size=500"
    );
    expect([200, 400, 422]).toContain(resLarge.status);
    if (resLarge.status === 200 && resLarge.json) {
      expect((resLarge.json.items ?? []).length).toBeLessThanOrEqual(200);
    }
  });

  test("T2-F1-03: GET /api/catalog beyond last page (page=999999) returns empty items without crash", async () => {
    const api = new ApiClient();
    const res = await api.getCatalog({ page: 999999, page_size: 24 });
    expect(res.items).toEqual([]);
    expect(res.total).toBeGreaterThan(30_000);
    expect(res.page).toBe(999999);
  });

  test("T2-F1-04: GET /api/catalog with minimum page_size=1 returns exactly 1 item", async () => {
    const api = new ApiClient();
    const res = await api.getCatalog({ page: 1, page_size: 1 });
    expect(res.items).toHaveLength(1);
    expect(res.page_size).toBe(1);
  });

  test("T2-F1-05: GET /api/catalog with invalid sort_by handles cleanly without 500", async () => {
    const api = new ApiClient();
    const res = await api.requestRaw("GET", "/api/catalog?sort_by=nonexistent_field");
    expect([200, 400, 422]).toContain(res.status);
  });

  // === F2 Boundaries (6) ===
  test("T2-F2-01: Inverted price range min_price=1500 > max_price=500 returns empty or 400/422 cleanly", async () => {
    const api = new ApiClient();
    const res = await api.requestRaw<{ items?: unknown[]; total?: number }>(
      "GET",
      "/api/catalog?min_price=1500&max_price=500&include_unpriced=false"
    );
    expect([200, 400, 422]).toContain(res.status);
    if (res.status === 200 && res.json) {
      expect(res.json.items ?? []).toEqual([]);
      expect(res.json.total ?? 0).toBe(0);
    }
  });

  test("T2-F2-02: Negative min_price=-100 returns 400/422 or clamped non-500 response", async () => {
    const api = new ApiClient();
    const res = await api.requestRaw("GET", "/api/catalog?min_price=-100");
    expect([200, 400, 422]).toContain(res.status);
  });

  test("T2-F2-03: Rating boundaries min_rating=5.0 vs out-of-range min_rating=5.5 never return 500", async () => {
    const api = new ApiClient();
    const atMax = await api.getCatalog({ min_rating: 5.0, page: 1, page_size: 10 });
    for (const item of atMax.items) {
      if (item.average_rating != null) {
        expect(item.average_rating).toBeGreaterThanOrEqual(5.0);
      }
    }
    const overMax = await api.requestRaw<{ items?: unknown[] }>("GET", "/api/catalog?min_rating=5.5");
    expect([200, 400, 422]).toContain(overMax.status);
    if (overMax.status === 200 && overMax.json) {
      expect(overMax.json.items ?? []).toEqual([]);
    }
  });

  test("T2-F2-04: Nonsense Storefront search shows empty state and reset button recovers grid", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);
    await page.getByTestId("storefront-search-input").fill("zzzzqqqqxxxx9999");

    const emptyResPromise = waitForCatalogResponse(
      page,
      (u) => u.searchParams.get("q") === "zzzzqqqqxxxx9999"
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    const emptyRes = await emptyResPromise;
    expect(emptyRes.status()).toBe(200);
    const emptyJson = (await emptyRes.json()) as { items: unknown[]; total: number };
    expect(emptyJson.items).toEqual([]);
    expect(emptyJson.total).toBe(0);

    await expect(page.locator('[data-testid^="product-card-"]')).toHaveCount(0);
    const resetResPromise = waitForCatalogResponse(page, (u) => !(u.searchParams.get("q") ?? ""));
    await page.getByTestId("storefront-filter-reset-btn").click();
    await resetResPromise;
    await expect(page.locator('[data-testid^="product-card-"]').first()).toBeVisible();
    monitor.assertZeroErrors("T2-F2-04");
  });

  test("T2-F2-05: Special regex and SQL FTS5 metacharacters in q are safely escaped without 500", async () => {
    const api = new ApiClient();
    const tricky = encodeURIComponent('15.6" (Intel) [i7] * OR AND -- ;');
    const res = await api.requestRaw("GET", `/api/catalog?q=${tricky}`);
    expect([200, 400, 422]).toContain(res.status);
    expect(res.status).not.toBe(500);
  });

  test("T2-F2-06: include_unpriced=false strictly excludes null prices while true allows them", async () => {
    const api = new ApiClient();
    const onlyPriced = await api.getCatalog({
      include_unpriced: false,
      page: 1,
      page_size: 40,
    });
    expect(onlyPriced.items.length).toBeGreaterThan(0);
    for (const item of onlyPriced.items) {
      expect(item.price).not.toBeNull();
    }

    const withUnpricedZeroMax = await api.getCatalog({
      min_price: 0,
      max_price: 0,
      include_unpriced: true,
      page: 1,
      page_size: 20,
    });
    const withoutUnpricedZeroMax = await api.getCatalog({
      min_price: 0,
      max_price: 0,
      include_unpriced: false,
      page: 1,
      page_size: 20,
    });
    expect(withUnpricedZeroMax.total).toBeGreaterThanOrEqual(withoutUnpricedZeroMax.total);
  });

  // === F3 Boundaries (5) ===
  test("T2-F3-01: Unknown GET /api/catalog/INVALID_ASIN_000 returns HTTP 404", async () => {
    const api = new ApiClient();
    const res = await api.requestRaw("GET", "/api/catalog/INVALID_ASIN_000");
    expect(res.status).toBe(404);
  });

  test("T2-F3-02: Unpriced product in ProductDetailModal shows clean label without $null or NaN", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const api = new ApiClient();
    const unpricedDetail = await api.getProduct(PRODUCT_FIXTURES.UNPRICED.parentAsin);
    expect(unpricedDetail.product.price).toBeNull();

    await gotoApp(page);
    await enableIncludeUnpricedIfPresent(page);
    await page.getByTestId("storefront-search-input").fill("ASUS VivoBook 15.6 FHD Ryzen 5 3500U 12GB");
    const resPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes("ryzen 5 3500u")
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    const res = await resPromise;
    expect(res.status()).toBe(200);

    await openStorefrontCard(page, PRODUCT_FIXTURES.UNPRICED.parentAsin);
    const modalText = await page.getByTestId("product-detail-modal").innerText();
    expect(modalText).not.toContain("$null");
    expect(modalText).not.toContain("NaN");
    expect(/(unavailable|unpriced|n\/a|not listed)/i.test(modalText)).toBe(true);
    await closeProductDetailModal(page);
    monitor.assertZeroErrors("T2-F3-02");
  });

  test("T2-F3-03: Product with 0 reviews or sparse reviews renders clean state without errors", async () => {
    const api = new ApiClient();
    const page1 = await api.getCatalog({ page: 1, page_size: 40 });
    let testedZero = false;
    for (const item of page1.items.slice(0, 15)) {
      if ((item.rating_number ?? 0) === 0) {
        const detail = await api.getProduct(item.parent_asin);
        expect(Array.isArray(detail.reviews)).toBe(true);
        expect(Array.isArray(detail.absa_summary)).toBe(true);
        testedZero = true;
        break;
      }
    }
    if (!testedZero) {
      const detail = await api.getProduct(PRODUCT_FIXTURES.CASE_VARIANT_BATTERY.parentAsin);
      expect(Array.isArray(detail.reviews)).toBe(true);
      expect(Array.isArray(detail.absa_summary)).toBe(true);
    }
  });

  test("T2-F3-04: Reopening a second card replaces previous modal product data cleanly", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);
    const cards = page.locator('[data-testid^="product-card-"]');
    const count = await cards.count();
    expect(count).toBeGreaterThanOrEqual(2);

    const firstAsin = ((await cards.nth(0).getAttribute("data-testid")) ?? "").replace(
      "product-card-",
      ""
    );
    const secondAsin = ((await cards.nth(1).getAttribute("data-testid")) ?? "").replace(
      "product-card-",
      ""
    );

    await openStorefrontCard(page, firstAsin);
    const firstModalText = await page.getByTestId("product-detail-modal").innerText();
    await page.keyboard.press("Escape");
    if (await page.getByTestId("product-detail-modal").isVisible()) {
      await closeProductDetailModal(page);
    }

    await openStorefrontCard(page, secondAsin);
    const secondModalText = await page.getByTestId("product-detail-modal").innerText();
    expect(secondModalText).not.toBe(firstModalText);
    await closeProductDetailModal(page);
    monitor.assertZeroErrors("T2-F3-04");
  });

  test("T2-F3-05: Long title product modal renders cleanly without clipping or horizontal overflow", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);
    await page.getByTestId("storefront-search-input").fill("ASUS VivoBook");
    const resPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes("vivobook")
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    await resPromise;
    await openStorefrontCard(page);
    await assertCleanDomAndGeometry(page, "T2-F3-05 long title modal");
    await closeProductDetailModal(page);
    monitor.assertZeroErrors("T2-F3-05");
  });

  // === F4 Boundaries (6) ===
  test("T2-F4-01: PATCH /api/sessions/nonexistent/model returns HTTP 404", async () => {
    const api = new ApiClient();
    const res = await api.requestRaw("PATCH", "/api/sessions/nonexistent-session-id/model", {
      provider: "ollama",
      model: "llama3",
    });
    expect(res.status).toBe(404);
  });

  test("T2-F4-02: PATCH /api/sessions/{id}/model rejects unknown provider with 400/422", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const res = await api.requestRaw("PATCH", `/api/sessions/${session.session_id}/model`, {
      provider: "unknown_provider",
      model: "some-model",
    });
    expect([400, 422]).toContain(res.status);
  });

  test("T2-F4-03: PATCH /api/sessions/{id}/model rejects empty model string with 400/422", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const res = await api.requestRaw("PATCH", `/api/sessions/${session.session_id}/model`, {
      provider: session.active_model.provider,
      model: "",
    });
    expect([400, 422]).toContain(res.status);
  });

  test("T2-F4-04: GET /api/models raw payload redacts all api_key/Bearer/sk- secrets", async () => {
    const api = new ApiClient();
    const raw = await api.requestRaw("GET", "/api/models");
    expect(raw.status).toBe(200);
    expect(raw.text).not.toMatch(/"api_key"\s*:\s*"[^"]+"/i);
    expect(raw.text).not.toMatch(/api_key\s*=\s*\S+/i);
    expect(raw.text).not.toMatch(/\bsk-[A-Za-z0-9_-]{12,}/);
    expect(raw.text).not.toMatch(/Bearer\s+[A-Za-z0-9._-]{12,}/i);
    expect(raw.text).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
  });

  test("T2-F4-05: Switching to unconfigured/unreachable model handles cleanly or falls back without 500", async () => {
    const api = new ApiClient();
    const models = await api.getModels();
    const session = await api.createSession();

    const unconfigured = models.providers
      .flatMap((p) => p.models)
      .find((m) => !m.configured);

    if (unconfigured) {
      const switchRes = await api.requestRaw("PATCH", `/api/sessions/${session.session_id}/model`, {
        provider: unconfigured.provider,
        model: unconfigured.id,
        preset_id: unconfigured.preset_id ?? undefined,
      });
      expect([200, 400, 422]).toContain(switchRes.status);
      if (switchRes.status === 200) {
        const turnRes = await api.postTurn(session.session_id, {
          message: QUERY_FIXTURES.RECOMMEND_DIRECT.acerModel,
        });
        expect(turnRes.assistant_response.generated_by_llm).toBe(false);
        expect((turnRes.assistant_response.fallback_reason ?? "").length).toBeGreaterThan(0);
        expect(turnRes.assistant_response.text.length).toBeGreaterThan(0);
      }
    } else {
      const switchRes = await api.requestRaw("PATCH", `/api/sessions/${session.session_id}/model`, {
        provider: "ollama",
        model: "nonexistent-offline-model-tag-999",
      });
      expect([200, 400, 422]).toContain(switchRes.status);
      if (switchRes.status === 200) {
        const turnRes = await api.postTurn(session.session_id, {
          message: QUERY_FIXTURES.RECOMMEND_DIRECT.acerModel,
        });
        assertValidAssistantResponse(turnRes.assistant_response);
      }
    }
  });

  test("T2-F4-06: Rapid sequential model switches A -> B -> A converge deterministically to A", async () => {
    const api = new ApiClient();
    const models = await api.getModels();
    const configured = models.providers
      .filter((p) => p.available)
      .flatMap((p) => p.models.filter((m) => m.configured));
    expect(
      configured.length,
      "Expected at least 2 distinct configured models in GET /api/models for A->B->A switch"
    ).toBeGreaterThanOrEqual(2);
    const session = await api.createSession();

    const modelA = configured[0];
    const modelB = configured[1];

    await api.switchSessionModel(session.session_id, {
      provider: modelA.provider,
      model: modelA.id,
      preset_id: modelA.preset_id ?? undefined,
    });
    await api.switchSessionModel(session.session_id, {
      provider: modelB.provider,
      model: modelB.id,
      preset_id: modelB.preset_id ?? undefined,
    });
    const finalRes = await api.switchSessionModel(session.session_id, {
      provider: modelA.provider,
      model: modelA.id,
      preset_id: modelA.preset_id ?? undefined,
    });

    expect(finalRes.active_model.provider).toBe(modelA.provider);
    expect(finalRes.active_model.model).toBe(modelA.id);
    const loaded = await api.getSession(session.session_id);
    expect(loaded.active_model.model).toBe(modelA.id);
  });

  // === F5 Boundaries (6) ===
  test("T2-F5-01: GET /api/sessions/nonexistent-id returns HTTP 404", async () => {
    const api = new ApiClient();
    const res = await api.requestRaw("GET", "/api/sessions/nonexistent-id");
    expect(res.status).toBe(404);
  });

  test("T2-F5-02: POST /api/sessions/nonexistent-id/turns returns HTTP 404", async () => {
    const api = new ApiClient();
    const res = await api.requestRaw("POST", "/api/sessions/nonexistent-id/turns", {
      message: "16GB RAM laptop",
    });
    expect(res.status).toBe(404);
  });

  test("T2-F5-03: Blank whitespace POST /turns returns 400/422 without 500", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const res = await api.requestRaw("POST", `/api/sessions/${session.session_id}/turns`, {
      message: "   ",
    });
    expect([400, 422]).toContain(res.status);
  });

  test("T2-F5-04: Punctuation-only query (empty search_terms) returns structured ABSTAIN_DISCLOSE without 500", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.ABSTAIN_DISCLOSE.punctuationOnly,
    });
    expect(["ABSTAIN_DISCLOSE", "ASK_CLARIFICATION"]).toContain(turn.decision.action);
    assertValidAssistantResponse(turn.assistant_response);
  });

  test("T2-F5-05: Very long user query (>1500 chars) succeeds or rejects cleanly without horizontal overflow", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const longMsg = `${QUERY_FIXTURES.RECOMMEND_DIRECT.strictExplicit} ${"performance ".repeat(140)}`;
    const api = new ApiClient();
    const session = await api.createSession();
    const raw = await api.requestRaw("POST", `/api/sessions/${session.session_id}/turns`, {
      message: longMsg,
    });
    expect([200, 400, 422]).toContain(raw.status);

    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page, "showcase");
    if (raw.status === 200) {
      await sendAdvisoryAndWait(page, longMsg);
      await assertCleanDomAndGeometry(page, "T2-F5-05 long query wrap");
    }
    monitor.assertZeroErrors("T2-F5-05");
  });

  test("T2-F5-06: Unicode Vietnamese & currency symbols in query process cleanly without encoding errors", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.UNICODE_VIETNAMESE,
    });
    expect(turn.user_message).toBe(QUERY_FIXTURES.UNICODE_VIETNAMESE);
    assertValidAssistantResponse(turn.assistant_response);
  });

  // === F6 Boundaries (6) ===
  test("T2-F6-01: Boundary $0 budget returns ABSTAIN_DISCLOSE with zero recommendations", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.ABSTAIN_DISCLOSE.zeroBudget,
    });
    expect(turn.decision.action).toBe("ABSTAIN_DISCLOSE");
    expect(turn.decision.recommendations).toEqual([]);
    expect(turn.decision.limitations.length).toBeGreaterThanOrEqual(1);
  });

  test("T2-F6-02: Multiple vague attributes yield bounded valid clarification attributes", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.ASK_CLARIFICATION.multiVague,
    });
    expect(turn.decision.action).toBe("ASK_CLARIFICATION");
    expect(turn.decision.clarification).not.toBeNull();
    const attrs = turn.decision.clarification!.attributes;
    expect(attrs.length).toBeGreaterThanOrEqual(1);
    expect(attrs.length).toBeLessThanOrEqual(6);
    expect(typeof turn.decision.clarification!.probe_waste_prevented).toBe("boolean");
  });

  test("T2-F6-03: Exact hard constraints bypass ASK_CLARIFICATION directly", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.RECOMMEND_DIRECT.strictExplicit,
    });
    expect(turn.decision.action).not.toBe("ASK_CLARIFICATION");
    expect(["RECOMMEND", "ABSTAIN_DISCLOSE"]).toContain(turn.decision.action);
  });

  test("T2-F6-04: Unsupported attributes (webcam, Linux OS) disclose limitations", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.UNSUPPORTED_ATTRIBUTES,
    });
    expect(turn.decision.limitations.length).toBeGreaterThanOrEqual(1);
    assertValidAssistantResponse(turn.assistant_response);
  });

  test("T2-F6-05: Experiential battery query triggers ACTIVATE_REVIEW_ABSA_AGENT and limitation disclosure", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.EVIDENCE_AGENTS.experientialBattery,
    });
    expect(turn.trace.actions_taken).toContain("ACTIVATE_REVIEW_ABSA_AGENT");
    expect(turn.trace.review_agent_calls).toBeGreaterThanOrEqual(1);
    expect(turn.decision.limitations.length).toBeGreaterThanOrEqual(1);
  });

  test("T2-F6-06: Explicit clarification_attribute in POST /turns incorporates into enriched_query", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.MULTI_TURN_CLARIFICATION.studentRam.initial,
    });
    const turn2 = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.MULTI_TURN_CLARIFICATION.studentRam.followUp,
      clarification_attribute: QUERY_FIXTURES.MULTI_TURN_CLARIFICATION.studentRam.clarificationAttribute,
    });
    expect(turn2.enriched_query.toLowerCase()).toContain("16");
    expect(turn2.enriched_query).toContain("1000");
  });

  // === F7 Boundaries (5) ===
  test("T2-F7-01: Trace call counts and candidate counts satisfy non-negative ordering invariants", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.EVIDENCE_AGENTS.bothAgentsConstrained,
    });
    expect(turn.trace.spec_agent_calls).toBeGreaterThanOrEqual(0);
    expect(turn.trace.review_agent_calls).toBeGreaterThanOrEqual(0);
    expect(turn.trace.review_source_records_scanned).toBeGreaterThanOrEqual(0);
    expect(turn.trace.catalog_state.preliminary_candidate_count).toBeGreaterThanOrEqual(
      turn.trace.catalog_state.candidate_count
    );
  });

  test("T2-F7-02: CatalogState completeness stays within [0, 1] and entropy >= 0", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.RECOMMEND_DIRECT.gamingExplicit,
    });
    for (const val of Object.values(turn.trace.catalog_state.completeness)) {
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(1);
    }
    for (const val of Object.values(turn.trace.catalog_state.entropy)) {
      expect(val).toBeGreaterThanOrEqual(0);
    }
  });

  test("T2-F7-03: Every RECOMMEND entry carries >= 1 citation", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit,
    });
    expect(turn.decision.action).toBe("RECOMMEND");
    for (const rec of turn.decision.recommendations) {
      expect(rec.citations.length).toBeGreaterThanOrEqual(1);
    }
  });

  test("T2-F7-04: Zero-candidate ABSTAIN_DISCLOSE enforces empty recommendations and non-empty limitations", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.ABSTAIN_DISCLOSE.impossibleConstraints,
    });
    expect(turn.decision.action).toBe("ABSTAIN_DISCLOSE");
    expect(turn.trace.catalog_state.candidate_count).toBe(0);
    expect(turn.decision.recommendations).toEqual([]);
    expect(turn.decision.limitations.length).toBeGreaterThanOrEqual(1);
  });

  test("T2-F7-05: Every reported ConflictDTO has valid confidence in [0, 1] and non-empty metadata", async () => {
    const api = new ApiClient();
    for (const probe of QUERY_FIXTURES.CONFLICT_PROBES.slice(0, 2)) {
      const session = await api.createSession();
      const turn = await api.postTurn(session.session_id, { message: probe });
      for (const conflict of turn.trace.conflicts) {
        expect(conflict.confidence).toBeGreaterThanOrEqual(0);
        expect(conflict.confidence).toBeLessThanOrEqual(1);
        expect(conflict.kind.trim().length).toBeGreaterThan(0);
        expect(conflict.attribute.trim().length).toBeGreaterThan(0);
        expect(conflict.summary.trim().length).toBeGreaterThan(0);
      }
    }
  });

  // === F8 Boundaries (5) ===
  test("T2-F8-01: Long unbroken token in advisory message wraps cleanly at 390x844 without overflow", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.mobile);
    await gotoApp(page, "showcase");
    const unbroken = `laptop_${"x".repeat(90)}_16gb`;
    await sendAdvisoryAndWait(page, unbroken);
    await assertCleanDomAndGeometry(page, "T2-F8-01 unbroken token 390x844");
    monitor.assertZeroErrors("T2-F8-01");
  });

  test("T2-F8-02: Narrow 768x1024 header model bar maintains aligned, uniform controls", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.tablet);
    await gotoApp(page, "showcase");
    await assertCleanDomAndGeometry(page, "T2-F8-02 tablet header bar");
    monitor.assertZeroErrors("T2-F8-02");
  });

  test("T2-F8-03: ProductDetailModal fits within 390x844 viewport with reachable close button", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.mobile);
    await gotoApp(page);
    await openStorefrontCard(page);

    const closeBtn = page.getByTestId("product-detail-close-btn");
    await expect(closeBtn).toBeVisible();
    const box = await closeBtn.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(390 + 1);
    await assertCleanDomAndGeometry(page, "T2-F8-03 mobile modal");
    await closeProductDetailModal(page);
    monitor.assertZeroErrors("T2-F8-03");
  });

  test("T2-F8-04: Clarification quick-reply buttons share uniform height and zero icons", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page, "showcase");
    await sendAdvisoryAndWait(page, QUERY_FIXTURES.ASK_CLARIFICATION.ram);

    const clarBox = page.getByTestId("advisory-clarification-box");
    await expect(clarBox).toBeVisible();
    const buttonViolations = await auditTextOnlyButtons(page);
    expect(buttonViolations).toEqual([]);
    await assertCleanDomAndGeometry(page, "T2-F8-04 clarification chips uniformity");
    monitor.assertZeroErrors("T2-F8-04");
  });

  test("T2-F8-05: Storefront filter apply & reset buttons match dimensions and alignment", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page);

    const applyBox = await page.getByTestId("storefront-advanced-apply-btn").boundingBox();
    const resetBox = await page.getByTestId("storefront-filter-reset-btn").boundingBox();
    expect(applyBox).not.toBeNull();
    expect(resetBox).not.toBeNull();
    expect(Math.abs(applyBox!.height - resetBox!.height)).toBeLessThanOrEqual(2);
    expect(Math.abs(applyBox!.width - resetBox!.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(applyBox!.y - resetBox!.y)).toBeLessThanOrEqual(2);
    await assertCleanDomAndGeometry(page, "T2-F8-05 filter action buttons");
    monitor.assertZeroErrors("T2-F8-05");
  });
});
