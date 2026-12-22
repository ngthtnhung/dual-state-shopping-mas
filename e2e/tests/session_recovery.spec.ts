import { expect, test } from "@playwright/test";

const key = "ecommerce-advisory-session-id";

test.beforeEach(async ({ page }) => {
  await page.addInitScript((name) => sessionStorage.setItem(name, "saved"), key);
  await page.route("**/api/health", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/models", (route) => route.fulfill({ json: {
    default_provider: "ollama", default_model: "demo", providers: [],
  } }));
});

test("retry preserves the conversation after a temporary failure", async ({ page }) => {
  let online = false;
  await page.route("**/api/sessions/saved", (route) => online
    ? route.fulfill({ json: {
        session_id: "saved", turns: [], created_at: "2026-01-01",
        active_model: { provider: "ollama", model: "demo", preset_id: null, label: "Demo" },
      } })
    : route.fulfill({ status: 503, json: { detail: "Busy" } }));
  await page.goto("/showcase");
  await expect(page.getByRole("alert")).toBeVisible();
  expect(await page.evaluate((name) => sessionStorage.getItem(name), key)).toBe("saved");
  online = true;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByTestId("advisory-send-btn")).toBeEnabled();
  expect(await page.evaluate((name) => sessionStorage.getItem(name), key)).toBe("saved");
});

test("an expired session releases the composer without replaying a request", async ({ page }) => {
  await page.route("**/api/sessions/saved", (route) => route.fulfill({ status: 404, json: {} }));
  await page.goto("/showcase");
  await expect(page.getByTestId("advisory-send-btn")).toBeEnabled();
  expect(await page.evaluate((name) => sessionStorage.getItem(name), key)).toBeNull();
});

test("a shopper can start over while recovery is unavailable", async ({ page }) => {
  await page.route("**/api/sessions/saved", (route) => route.abort());
  await page.goto("/showcase");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.getByTestId("advisory-send-btn")).toBeEnabled();
  expect(await page.evaluate((name) => sessionStorage.getItem(name), key)).toBeNull();
});

test("a missing session keeps the draft and never resends a turn automatically", async ({ page }) => {
  let turns = 0;
  await page.route("**/api/sessions/saved", (route) => route.fulfill({ json: {
    session_id: "saved", turns: [], created_at: "2026-01-01",
    active_model: { provider: "ollama", model: "demo", preset_id: null, label: "Demo" },
  } }));
  await page.route("**/api/sessions/saved/turns", (route) => {
    turns++;
    return route.fulfill({ status: 404, json: { detail: "Expired" } });
  });
  await page.goto("/showcase");
  const input = page.locator("#advisory textarea");
  await input.fill("Laptop under $750");
  await page.getByTestId("advisory-send-btn").click();
  await expect(page.getByText(/Your session expired/)).toBeVisible();
  await expect(input).toHaveValue("Laptop under $750");
  expect(turns).toBe(1);
  expect(await page.evaluate((name) => sessionStorage.getItem(name), key)).toBeNull();
});

test("a non-JSON response keeps the saved session available for retry", async ({ page }) => {
  await page.route("**/api/sessions/saved", (route) => route.fulfill({
    status: 200, contentType: "text/html", body: "<html>Starting up</html>",
  }));
  await page.goto("/showcase");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  expect(await page.evaluate((name) => sessionStorage.getItem(name), key)).toBe("saved");
});

test("a stalled session lookup stops blocking the shopper", async ({ page }) => {
  await page.clock.install();
  await page.route("**/api/sessions/saved", () => {});
  await page.goto("/showcase");
  await expect(page.getByText("Restoring your chat…")).toBeVisible();
  await page.clock.fastForward(16_000);
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});
