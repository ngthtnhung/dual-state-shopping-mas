import { expect, test } from "@playwright/test";
import { assertCleanDomAndGeometry, auditTextOnlyButtons } from "../src/dom_auditor";
import { attachBrowserMonitors, waitForCatalogResponse } from "../src/fixtures";

test("Vietnamese storefront opens a compact filter and shares a live chat with Showcase", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByRole("combobox", { name: "Language" }).selectOption("vi");
  await expect(page.locator("html")).toHaveAttribute("lang", "vi");
  await expect(page.getByRole("heading", { name: "Tìm laptop phù hợp với bạn" })).toBeVisible();
  await expect(page.getByTestId("storefront-store-select")).toBeHidden();
  await page.getByRole("button", { name: "Bộ lọc", exact: true }).click();
  await expect(page.getByTestId("storefront-store-select")).toBeVisible();
  await page.getByRole("button", { name: "Bộ lọc", exact: true }).click();
  await page.getByRole("button", { name: "Tư vấn laptop", exact: true }).click();
  const question = "Tìm giúp tôi một chiếc laptop tốt, nhẹ để đi học";
  await page.getByTestId("advisory-input").fill(question);
  await page.getByTestId("advisory-send-btn").click();
  await expect(page.getByTestId("advisory-turns-list")).toContainText(question, {
    timeout: 45_000,
  });
  const clarification = page.getByTestId("advisory-clarification-box");
  await expect(clarification).toContainText("Bạn ưu tiên thế nào về trọng lượng?");
  await expect(clarification.getByRole("button", { name: /^Dưới \d+ lb$/ }).first()).toBeVisible();
  expect(await auditTextOnlyButtons(page)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("mobile-assistant.png") });
  await page.getByRole("link", { name: "Xem quá trình tư vấn" }).click();
  await expect(page).toHaveURL(/\/showcase$/);
  await expect(page.getByTestId("advisory-trace-panel")).toBeVisible();
  await expect(page.getByTestId("advisory-turns-list")).toContainText(question);
  await page.getByTestId("advisory-clarification-box").getByRole("button", { name: "Dưới 5 lb", exact: true }).click();
  await expect(page.getByTestId("advisory-decision-badge")).toContainText("RECOMMEND", { timeout: 45_000 });
  const typedRequest = "Find me a good lightweight laptop";
  await page.getByTestId("advisory-input").fill(typedRequest);
  await page.getByTestId("advisory-send-btn").click();
  await expect(page.getByTestId("advisory-decision-badge")).toContainText("ASK_CLARIFICATION", { timeout: 45_000 });
  const requests = page.getByTestId("advisory-turns-list").locator("article");
  await expect(requests).toHaveCount(3);
  await expect(requests.last()).toContainText(typedRequest);
  await expect(requests.last().locator(".advisory-enriched-query")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "vi");
});

test("desktop storefront filters real catalog, opens a product and lists current cloud models", async ({ page }, testInfo) => {
  const monitor = attachBrowserMonitors(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByTestId("storefront-search-input").fill("Lenovo");
  await page.getByTestId("storefront-filter-toggle").click();
  await page.getByTestId("storefront-max-price-input").fill("900");
  const results = waitForCatalogResponse(page, (url) =>
    url.searchParams.get("q") === "Lenovo" && url.searchParams.get("max_price") === "900",
  );
  await page.getByTestId("storefront-advanced-apply-btn").click();
  await results;
  await page.getByTestId("storefront-filter-toggle").click();
  const products = page.locator('[data-testid^="product-card-"]');
  await expect(products.first()).toBeVisible();
  await assertCleanDomAndGeometry(page, "desktop storefront");
  await page.screenshot({ path: testInfo.outputPath("desktop-storefront.png") });
  await products.first().getByRole("button", { name: "View Details" }).click();
  await expect(page.getByRole("heading", { name: "Key Specifications" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Customer Reviews/ })).toBeVisible();
  await page.getByTestId("product-detail-close-btn").click();
  await page.getByRole("link", { name: "Showcase", exact: true }).click();
  await page.getByTestId("model-provider-select").selectOption("openai_compatible");
  const options = page.getByTestId("model-id-select");
  await expect(options).toContainText("gemini-3.8-flash");
  await expect(options).toContainText("gemini-3.5-flash-lite");
  await expect(options).toContainText("gemini-4-hydrogen");
  await expect(options).toContainText("gpt-6-luna");
  await expect(options).toContainText("claude-sonnet-5-5");
  await options.selectOption("gemini::gemini-3.8-flash");
  await page.getByTestId("model-switch-btn").click();
  await expect(page.getByTestId("model-status-badge")).toContainText("Active: gemini-3.8-flash");
  await assertCleanDomAndGeometry(page, "desktop showcase");
  await page.screenshot({ path: testInfo.outputPath("desktop-showcase.png") });
  monitor.assertZeroErrors("desktop catalog and model settings");
});
