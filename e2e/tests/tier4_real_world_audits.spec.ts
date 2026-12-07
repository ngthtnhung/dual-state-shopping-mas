import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { getE2EConfig } from "../src/config";
import { assertCleanDomAndGeometry, VIEWPORT_PROFILES } from "../src/dom_auditor";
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
  requireAlternateModel,
  selectHeaderModel,
  sendAdvisoryAndWait,
  waitForCatalogResponse,
} from "../src/fixtures";

test.describe("Tier 4 — Real-World Journeys, Strict DOM/Geometry Audits & Visual Screenshots", () => {
  test.beforeAll(() => {
    fs.mkdirSync(getE2EConfig().screenshotsDir, { recursive: true });
  });

  test("T4-J1: University CS Student Budget Laptop Hunt (Storefront -> Modal -> Multi-Turn Clarification -> Recommend)", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page);
    await assertCleanDomAndGeometry(page, "T4-J1 initial desktop load");

    // 1. Storefront filter: search Lenovo & apply max_price=900 if control present
    await page.getByTestId("storefront-search-input").fill("Lenovo");
    const maxPriceInput = page
      .locator('[data-testid="storefront-max-price-input"]')
      .or(page.getByLabel(/max price/i))
      .first();
    if ((await maxPriceInput.count()) > 0) {
      await maxPriceInput.fill("900");
    }
    const filterPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes("lenovo")
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    expect((await filterPromise).status()).toBe(200);

    // 2. Open product detail modal & inspect ABSA reviews
    await openStorefrontCard(page);
    await expect(page.getByTestId("product-detail-modal").getByRole("heading", { name: /customer reviews/i })).toBeVisible();
    await assertCleanDomAndGeometry(page, "T4-J1 modal open");
    await closeProductDetailModal(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: path.join(getE2EConfig().screenshotsDir, "00_showcase_desktop.png"),
    });

    // 3. Multi-turn vague query -> ASK_CLARIFICATION -> answer -> RECOMMEND
    const turn1 = await sendAdvisoryAndWait(page, QUERY_FIXTURES.MULTI_TURN_CLARIFICATION.csStudent.initial);
    expect(turn1.decision.action).toBe("ASK_CLARIFICATION");
    await expect(page.getByTestId("advisory-clarification-box")).toBeVisible();
    await assertCleanDomAndGeometry(page, "T4-J1 clarification state");

    const turn2 = await sendAdvisoryAndWait(page, QUERY_FIXTURES.MULTI_TURN_CLARIFICATION.csStudent.followUp);
    assertValidAssistantResponse(turn2.assistant_response);
    expect(turn2.decision.action).toBe("RECOMMEND");
    expect(turn2.decision.recommendations.length).toBeGreaterThan(0);

    // 4. Cross-link from Advisory Console recommendation into ProductDetailModal
    const firstRec = turn2.decision.recommendations[0];
    const inspectBtn = page
      .locator(`[data-testid="recommend-inspect-${firstRec.parent_asin}"]`)
      .or(
        page
          .getByTestId("advisory-turns-list")
          .getByRole("button", { name: /inspect|detail|view/i })
          .first()
      )
      .first();
    await expect(inspectBtn).toBeVisible();
    await inspectBtn.click();

    const recModal = page.getByTestId("product-detail-modal");
    await expect(recModal.getByRole("heading", { name: "Key Specifications" })).toBeVisible();
    const recModalText = await recModal.innerText();
    expect(
      recModalText.toLowerCase().includes(firstRec.title.slice(0, 16).toLowerCase()) ||
        recModalText.includes(firstRec.parent_asin)
    ).toBe(true);
    await assertCleanDomAndGeometry(page, "T4-J1 recommended product modal");
    await closeProductDetailModal(page);

    await assertCleanDomAndGeometry(page, "T4-J1 final recommendation state");
    const evidence = page.getByTestId("advisory-evidence-panel");
    const firstPage = await evidence.locator(".evidence-card").allTextContents();
    expect(firstPage.length).toBeLessThanOrEqual(8);
    await evidence.getByRole("button", { name: "Next Evidence" }).click();
    expect(await evidence.locator(".evidence-card").allTextContents()).not.toEqual(firstPage);
    await evidence.getByRole("button", { name: "Previous Evidence" }).click();
    expect(await evidence.locator(".evidence-card").allTextContents()).toEqual(firstPage);
    await page.screenshot({
      path: path.join(getE2EConfig().screenshotsDir, "01_cs_student_journey_desktop.png"),
      fullPage: true,
    });
    monitor.assertZeroErrors("T4-J1");
  });

  test("T4-J2: Model Switching During Live Comparison (Pre/Mid-Session Switch + Multi-Turn Refinement)", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const api = new ApiClient();
    const models = await api.getModels();
    expect(models.providers.length).toBeGreaterThan(0);

    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page, "showcase");

    const turn1 = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.programmingExplicit);
    assertValidAssistantResponse(turn1.assistant_response);
    await expect(page.getByTestId("advisory-trace-panel")).toBeVisible();

    const target = await requireAlternateModel(models, turn1.active_model);
    await selectHeaderModel(page, target);

    const patchPromise = page.waitForResponse(
      (res) => res.url().includes("/model") && res.request().method() === "PATCH"
    );
    await page.getByTestId("model-switch-btn").click();
    expect((await patchPromise).status()).toBe(200);

    const turn2 = await sendAdvisoryAndWait(page, "prefer 14 inch screen under $1000");
    expect(turn2.active_model.provider).toBe(target.provider);
    expect(turn2.active_model.model).toBe(target.model);
    assertValidAssistantResponse(turn2.assistant_response);

    const turnsText = await page.getByTestId("advisory-turns-list").innerText();
    expect(turnsText).toContain(QUERY_FIXTURES.RECOMMEND_DIRECT.programmingExplicit);
    expect(turnsText).toContain("prefer 14 inch screen under $1000");

    await assertCleanDomAndGeometry(page, "T4-J2 after mid-session model switch");
    await page.screenshot({
      path: path.join(getE2EConfig().screenshotsDir, "02_mid_session_model_switch.png"),
      fullPage: true,
    });
    monitor.assertZeroErrors("T4-J2");
  });

  test("T4-J3: Conflict & Abstain Disclosure Investigation (Trace, Conflicts, Evidence & Limitations)", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page, "showcase");

    // Run experiential turn first to inspect evidence, then reset so chosenQuery runs in a clean fresh session
    await sendAdvisoryAndWait(page, QUERY_FIXTURES.EVIDENCE_AGENTS.bothAgentsConstrained);
    await expect(page.getByTestId("advisory-evidence-panel")).toBeVisible();
    await page.getByTestId("advisory-reset-btn").click();
    await expect
      .poll(async () => {
        const turnsList = page.getByTestId("advisory-turns-list");
        if ((await turnsList.count()) === 0) {
          return true;
        }
        if (!(await turnsList.isVisible())) {
          return true;
        }
        const txt = (await turnsList.innerText()).trim();
        const childCount = await turnsList.evaluate((el) => el.children.length);
        return (
          (txt.length === 0 || childCount === 0) &&
          !txt.includes(QUERY_FIXTURES.EVIDENCE_AGENTS.bothAgentsConstrained)
        );
      })
      .toBe(true);

    const finalTurn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.CONFLICT_PROBES[0]);
    assertValidAssistantResponse(finalTurn.assistant_response);
    expect(finalTurn.decision.action).toBe("ABSTAIN_DISCLOSE");
    const conflict = finalTurn.trace.conflicts.find((item) => item.parent_asin === "B08H7Z96MJ");
    expect(conflict?.kind).toBe("EXPERIENTIAL_DRIFT");
    expect(conflict?.attribute).toBe("battery");

    const decisionBadge = page.getByTestId("advisory-decision-badge");
    const conflictsPanel = page.getByTestId("advisory-conflicts-panel");
    const evidencePanel = page.getByTestId("advisory-evidence-panel");
    const tracePanel = page.getByTestId("advisory-trace-panel");

    await expect(decisionBadge).toBeVisible();
    await expect(conflictsPanel).toBeVisible();
    await expect(evidencePanel).toBeVisible();
    await expect(tracePanel).toBeVisible();

    await expect(conflictsPanel).toContainText(conflict!.summary);
    await expect(decisionBadge).toContainText(/abstain/i);
    await expect(page.getByRole("heading", { name: /candidates examined/i })).toBeVisible();
    await expect(evidencePanel).toContainText("amazon_reviews_2023");
    expect(finalTurn.decision.limitations.length).toBeGreaterThan(0);
    const turnsAndPanels = `${await page.getByTestId("advisory-turns-list").innerText()}\n${await tracePanel.innerText()}`;
    expect(turnsAndPanels).toContain(finalTurn.decision.limitations[0]);

    await assertCleanDomAndGeometry(page, "T4-J3 conflict & abstain inspector");
    await page.screenshot({
      path: path.join(getE2EConfig().screenshotsDir, "03_conflict_abstain_inspector.png"),
      fullPage: true,
    });
    monitor.assertZeroErrors("T4-J3");
  });

  test("T4-J4: Unpriced Catalog Exploration & Strict Constraint Narrowing + Modal Details Audit", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page);
    await enableIncludeUnpricedIfPresent(page);

    // Search for the unpriced ASUS VivoBook 15.6" product (12GB RAM) and apply RAM filter
    await page.getByTestId("storefront-search-input").fill("ASUS VivoBook 15.6 FHD Ryzen 5 3500U 12GB");
    const ramInput = page
      .locator(
        '[data-testid="storefront-ram-select"], [data-testid="storefront-min-ram-input"], [data-testid="storefront-ram-input"]'
      )
      .or(page.getByLabel(/ram/i))
      .first();
    await expect(ramInput, "Storefront RAM filter control must be visible").toBeVisible();
    const tag = await ramInput.evaluate((e) => e.tagName.toLowerCase());
    if (tag === "select") {
      const opt8 = await ramInput.locator("option").evaluateAll((opts) => {
        const hit = opts.find((o) => (o as HTMLOptionElement).value === "8" || /\b8\b/.test(o.textContent ?? ""));
        return hit ? (hit as HTMLOptionElement).value : null;
      });
      expect(opt8, "Expected 8GB option in RAM filter select").not.toBeNull();
      await ramInput.selectOption(opt8!);
    } else {
      await ramInput.fill("8");
    }

    const resPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes("ryzen 5 3500u")
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    expect((await resPromise).status()).toBe(200);

    await assertCleanDomAndGeometry(page, "T4-J4 filtered storefront grid");

    await openStorefrontCard(page, PRODUCT_FIXTURES.UNPRICED.parentAsin);

    const modalText = await page.getByTestId("product-detail-modal").innerText();
    expect(modalText).not.toContain("$null");
    expect(modalText).not.toContain("NaN");
    expect(modalText).not.toContain("[object Object]");
    expect(/(unavailable|unpriced|n\/a|not listed)/i.test(modalText)).toBe(true);

    await assertCleanDomAndGeometry(page, "T4-J4 open product detail modal");
    await page.screenshot({
      path: path.join(getE2EConfig().screenshotsDir, "04_storefront_detail_modal.png"),
    });
    await closeProductDetailModal(page);
    monitor.assertZeroErrors("T4-J4");
  });

  test("T4-J5: Responsive Compact Viewport Showcase Journey (768x1024 Tablet & 390x844 Mobile)", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);

    // Tablet 768x1024
    await page.setViewportSize(VIEWPORT_PROFILES.tablet);
    await gotoApp(page);
    await page.getByTestId("storefront-search-input").fill("Acer");
    const tabletFilterPromise = waitForCatalogResponse(page, (u) =>
      (u.searchParams.get("q") ?? "").toLowerCase().includes("acer")
    );
    await page.getByTestId("storefront-filter-apply-btn").click();
    await tabletFilterPromise;

    await openStorefrontCard(page);
    await assertCleanDomAndGeometry(page, "T4-J5 tablet modal");
    await closeProductDetailModal(page);

    const tabletTurn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.acerModel);
    assertValidAssistantResponse(tabletTurn.assistant_response);
    await assertCleanDomAndGeometry(page, "T4-J5 tablet 768x1024 full view");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: path.join(getE2EConfig().screenshotsDir, "05_compact_tablet_768x1024.png"),
    });

    // Mobile 390x844
    await page.setViewportSize(VIEWPORT_PROFILES.mobile);
    await assertCleanDomAndGeometry(page, "T4-J5 mobile 390x844 full view");
    await page.screenshot({
      path: path.join(getE2EConfig().screenshotsDir, "05b_compact_mobile_390x844.png"),
    });
    await page.locator("#advisory").scrollIntoViewIfNeeded();
    await expect(page.locator("#advisory")).toBeInViewport();
    await page.screenshot({
      path: path.join(getE2EConfig().screenshotsDir, "06_mobile_advisory.png"),
    });

    monitor.assertZeroErrors("T4-J5");
  });
});
