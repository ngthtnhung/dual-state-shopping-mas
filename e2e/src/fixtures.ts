import { expect, type Page, type Response } from "@playwright/test";
import { getE2EConfig } from "./config";

export const PRODUCT_FIXTURES = {
  PRICED_RICH: {
    parentAsin: "B0C2ZMJW53",
    store: "Acer",
    expectedMinPrice: 400,
    expectedMaxPrice: 500,
    expectedMinReviews: 1000,
    variantAsins: ["B07RF1XD36", "B0BS4BP8FB", "B0BSLVF5F5"],
    hasNestedDetails: true,
    nestedKey: "Best Sellers Rank",
  },
  PRICED_ASUS: {
    parentAsin: "B077BNJHVJ",
    store: "ASUS",
    expectedPrice: 999.99,
    expectedMinReviews: 20,
    variantAsins: ["B077BXRBK1", "B072WK2PVP"],
  },
  UNPRICED: {
    parentAsin: "B08PQDHNG3",
    store: "ASUS",
    expectedPrice: null as number | null,
    expectedRating: 4.5,
  },
  CASE_VARIANT_BATTERY: {
    parentAsin: "B010U8KH0Y",
    store: "G-sky",
    expectedPrice: null as number | null,
    duplicateKeys: ["Battery life", "Battery Life"],
  },
  CASE_VARIANT_PORTS: {
    parentAsin: "B015XEXP2C",
    store: "HP",
    expectedPrice: null as number | null,
    duplicateKeys: ["Total Usb Ports", "Total USB Ports"],
  },
  NESTED_DETAILS: {
    parentAsin: "B0BYBG1PPD",
    store: "Gateway",
    expectedPrice: 189.99,
    nestedKey: "Best Sellers Rank",
  },
  MULTI_VARIANT_REVIEWS: {
    parentAsin: "B00OZJQVTG",
    store: "HP",
    expectedPrice: 168.0,
    variantAsins: ["B00NSHLUBU", "B00O65HZIK", "B015CQ8SGE"],
  },
} as const;

export const QUERY_FIXTURES = {
  ASK_CLARIFICATION: {
    display: "good gaming laptop screen",
    ram: "good student laptop ram",
    battery: "laptop with good battery life",
    weight: "good lightweight laptop",
    schoolLightweight: "Find me a good lightweight laptop for school",
    multiVague: "good cheap lightweight laptop with great battery and large screen",
  },
  RECOMMEND_DIRECT: {
    studentExplicit: "student laptop with at least 16 GB RAM and 512 GB SSD under $1000",
    gamingExplicit: "gaming laptop with at least 16 GB RAM and 512 GB SSD under $1200",
    acerModel: "acer aspire 3 14 inch display",
    programmingExplicit: "16GB RAM 512GB SSD laptop for programming",
    strictExplicit: "16GB RAM 512GB SSD 15.6 inch laptop under $1200",
  },
  MULTI_TURN_CLARIFICATION: {
    studentRam: {
      initial: "good student laptop ram",
      clarificationAttribute: "ram",
      followUp: "at least 16 GB RAM and 512 GB SSD under $1000",
    },
    gamingDisplay: {
      initial: "good gaming laptop screen",
      clarificationAttribute: "display",
      followUp: "15.6 inch display under $1000",
    },
    csStudent: {
      initial: "good student laptop ram",
      clarificationAttribute: "ram",
      followUp: "at least 16 GB RAM and 512 GB SSD under $1000",
    },
  },
  ABSTAIN_DISCLOSE: {
    impossibleConstraints: "laptop with at least 512 GB RAM under $10",
    impossible256: "256GB RAM laptop under $50",
    zeroBudget: "laptop under $0",
    emptySearchTerms: "good laptop",
    punctuationOnly: "??? !!! ...",
    unresolvedOverlap: "good gaming laptop screen 15.6 inch display under $1000",
  },
  EVIDENCE_AGENTS: {
    bothAgents: "gaming laptop battery experience",
    bothAgentsAsus: "asus laptop battery experience",
    bothAgentsConstrained: "laptop with at least 16 GB RAM under $1000 battery experience",
    reviewOnly: "asus laptop display experience",
    experientialBattery: "how does the battery last in real reviews for 16GB laptops",
    reliableBatteryReviews: "16GB RAM laptop with reliable battery life in user reviews",
  },
  CONFLICT_PROBES: [
    "Apple MacBook Pro MXK62LL battery experience",
    "HP Stream 11 notebook battery experience reviews",
    "ASUS ZenBook laptop battery experience reviews",
    "G-sky 10 inch notebook battery experience",
    "laptop with at least 512 GB RAM under $10",
  ],
  UNSUPPORTED_ATTRIBUTES: "laptop with great webcam and Linux OS",
  UNICODE_VIETNAMESE: "Laptop học tập 16GB RAM dưới $900",
} as const;

export type DecisionAction =
  | "ASK_CLARIFICATION"
  | "ACTIVATE_EVIDENCE_AGENTS"
  | "RECOMMEND"
  | "ABSTAIN_DISCLOSE";

export interface HealthResponse {
  status: "ok" | "degraded" | string;
  catalog_ready: boolean;
  catalog_count: number;
  reviews_ready: boolean;
  absa_loaded: boolean;
  ollama_reachable: boolean;
}

export interface ModelDescriptor {
  id: string;
  label: string;
  provider: string;
  preset_id?: string | null;
  base_url?: string | null;
  requires_key: boolean;
  configured: boolean;
}

export interface ProviderModelsDTO {
  id: "ollama" | "openai_compatible" | string;
  label: string;
  available: boolean;
  error: string | null;
  models: ModelDescriptor[];
}

export interface ModelsResponse {
  default_provider: string;
  default_model: string;
  providers: ProviderModelsDTO[];
}

export interface ActiveModelDTO {
  provider: string;
  model: string;
  preset_id?: string | null;
  label?: string;
}

export interface CatalogCardDTO {
  parent_asin: string;
  title: string;
  store?: string | null;
  category?: string | null;
  price: number | null;
  average_rating?: number | null;
  rating_number?: number | null;
  specs?: Record<string, unknown>;
  image?: string | null;
}

export type FacetEntry = { name?: string; value?: string; count?: number } | string;

export interface CatalogFacetsDTO {
  stores: FacetEntry[];
  categories: FacetEntry[];
  price_range: { min: number | null; max: number | null };
  spec_options?: Record<string, unknown>;
}

export interface CatalogPageDTO {
  items: CatalogCardDTO[];
  total: number;
  page: number;
  page_size: number;
  facets: CatalogFacetsDTO;
}

export interface ProductDetailDTO {
  parent_asin: string;
  title: string;
  store?: string | null;
  category?: string | null;
  price: number | null;
  average_rating?: number | null;
  rating_number?: number | null;
  specs: Record<string, unknown>;
  details: Record<string, unknown>;
  images: string[];
  features: string[];
  description: string[];
}

export interface ReviewItemDTO {
  asin?: string | null;
  rating?: number | null;
  title?: string | null;
  text: string;
  verified_purchase?: boolean;
  helpful_vote?: number;
  timestamp?: number | string | null;
  absa?: Array<{ aspect: string; sentiment: string; confidence?: number }>;
}

export interface AspectSummaryDTO {
  aspect: string;
  positive: number;
  negative: number;
  neutral: number;
  total: number;
}

export interface ProductDetailResponseDTO {
  product: ProductDetailDTO;
  reviews: ReviewItemDTO[];
  reviews_total: number;
  absa_summary: AspectSummaryDTO[];
}

export interface ClarificationDTO {
  attributes: string[];
  question: string;
  probe_waste_prevented: boolean;
  options: string[];
}

export interface CitationDTO {
  source?: string;
  attribute?: string;
  snippet?: string;
  [key: string]: unknown;
}

export interface RecommendationDTO {
  parent_asin: string;
  title: string;
  price?: number | null;
  average_rating?: number | null;
  specs: Record<string, unknown>;
  citations: CitationDTO[];
  score?: number;
}

export interface DecisionDTO {
  action: DecisionAction;
  rationale: string[];
  limitations: string[];
  clarification: ClarificationDTO | null;
  recommendations: RecommendationDTO[];
}

export interface EvidenceDTO {
  parent_asin?: string;
  attribute?: string;
  source?: string;
  summary?: string;
  [key: string]: unknown;
}

export interface ConflictDTO {
  kind: string;
  attribute: string;
  summary: string;
  confidence: number;
  parent_asin?: string;
}

export interface CatalogStateDTO {
  preliminary_candidate_count: number;
  candidate_count: number;
  completeness: Record<string, number>;
  entropy: Record<string, number>;
}

export interface TraceDTO {
  actions_taken: string[];
  spec_agent_calls: number;
  review_agent_calls: number;
  review_source_records_scanned: number;
  query_state: Record<string, unknown>;
  catalog_state: CatalogStateDTO;
  evidence: EvidenceDTO[];
  conflicts: ConflictDTO[];
}

export interface AssistantResponseDTO {
  text: string;
  generated_by_llm: boolean;
  provider: string;
  model: string;
  prompt_tokens: number;
  output_tokens: number;
  elapsed_seconds: number;
  fallback_reason: string | null;
}

export interface TurnDTO {
  turn_index: number;
  user_message: string;
  enriched_query: string;
  active_model: ActiveModelDTO;
  decision: DecisionDTO;
  trace: TraceDTO;
  assistant_response: AssistantResponseDTO;
}

export interface SessionDTO {
  session_id: string;
  active_model: ActiveModelDTO;
  turns: TurnDTO[];
  created_at: string;
}

export interface ModelSwitchResponseDTO {
  session_id: string;
  active_model: ActiveModelDTO;
  switched: boolean;
}

export interface CatalogQueryParams {
  q?: string;
  store?: string;
  category?: string;
  min_price?: number;
  max_price?: number;
  include_unpriced?: boolean;
  min_rating?: number;
  min_ram_gb?: number;
  min_storage_gb?: number;
  min_display_in?: number;
  sort_by?: string;
  page?: number;
  page_size?: number;
}

export interface RawHttpResponse<T = unknown> {
  status: number;
  ok: boolean;
  text: string;
  json: T | null;
}

export class ApiClient {
  readonly baseUrl: string;

  constructor(apiUrl?: string) {
    this.baseUrl = (apiUrl ?? getE2EConfig().apiUrl).replace(/\/+$/, "");
  }

  async requestRaw<T = unknown>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: unknown
  ): Promise<RawHttpResponse<T>> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: T | null = null;
    try {
      json = text ? (JSON.parse(text) as T) : null;
    } catch {
      json = null;
    }
    return {
      status: res.status,
      ok: res.ok,
      text,
      json,
    };
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    expectedStatus: number | number[],
    body?: unknown
  ): Promise<T> {
    const res = await this.requestRaw<T>(method, path, body);
    const allowed = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
    if (!allowed.includes(res.status) || res.json === null) {
      throw new Error(
        `API ${method} ${path} expected status ${allowed.join("|")}, got ${res.status}: ${res.text.slice(0, 400)}`
      );
    }
    return res.json;
  }

  async getHealth(): Promise<HealthResponse> {
    return this.requestJson<HealthResponse>("GET", "/api/health", 200);
  }

  async getModels(): Promise<ModelsResponse> {
    return this.requestJson<ModelsResponse>("GET", "/api/models", 200);
  }

  buildCatalogPath(params?: CatalogQueryParams): string {
    const qs = new URLSearchParams();
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null) {
          qs.set(k, String(v));
        }
      }
    }
    const query = qs.toString();
    return query ? `/api/catalog?${query}` : "/api/catalog";
  }

  async getCatalog(params?: CatalogQueryParams): Promise<CatalogPageDTO> {
    return this.requestJson<CatalogPageDTO>("GET", this.buildCatalogPath(params), 200);
  }

  async getProduct(parentAsin: string): Promise<ProductDetailResponseDTO> {
    return this.requestJson<ProductDetailResponseDTO>(
      "GET",
      `/api/catalog/${encodeURIComponent(parentAsin)}`,
      200
    );
  }

  async createSession(body?: {
    provider?: string;
    model?: string;
    preset_id?: string;
  }): Promise<SessionDTO> {
    return this.requestJson<SessionDTO>("POST", "/api/sessions", [200, 201], body ?? {});
  }

  async getSession(sessionId: string): Promise<SessionDTO> {
    return this.requestJson<SessionDTO>(
      "GET",
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      200
    );
  }

  async switchSessionModel(
    sessionId: string,
    body: { provider: string; model: string; preset_id?: string }
  ): Promise<ModelSwitchResponseDTO> {
    return this.requestJson<ModelSwitchResponseDTO>(
      "PATCH",
      `/api/sessions/${encodeURIComponent(sessionId)}/model`,
      200,
      body
    );
  }

  async postTurn(
    sessionId: string,
    body: {
      message: string;
      clarification_attribute?: string;
      provider?: string;
      model?: string;
      preset_id?: string;
    }
  ): Promise<TurnDTO> {
    return this.requestJson<TurnDTO>(
      "POST",
      `/api/sessions/${encodeURIComponent(sessionId)}/turns`,
      200,
      body
    );
  }
}

export function extractFacetName(entry: FacetEntry): string {
  if (typeof entry === "string") {
    return entry;
  }
  return entry?.name ?? entry?.value ?? "";
}

export interface BrowserMonitor {
  consoleErrors: string[];
  pageErrors: string[];
  serverErrors5xx: Array<{ url: string; status: number }>;
  reset: () => void;
  assertZeroErrors: (label?: string) => void;
}

export function attachBrowserMonitors(page: Page): BrowserMonitor {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const serverErrors5xx: Array<{ url: string; status: number }> = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });

  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  page.on("response", (res: Response) => {
    if (res.status() >= 500) {
      serverErrors5xx.push({ url: res.url(), status: res.status() });
    }
  });

  return {
    consoleErrors,
    pageErrors,
    serverErrors5xx,
    reset() {
      consoleErrors.length = 0;
      pageErrors.length = 0;
      serverErrors5xx.length = 0;
    },
    assertZeroErrors(label = "browser session") {
      expect(
        consoleErrors,
        `Expected zero console.error messages during ${label}, got: ${consoleErrors.join(" | ")}`
      ).toHaveLength(0);
      expect(
        pageErrors,
        `Expected zero uncaught pageerrors during ${label}, got: ${pageErrors.join(" | ")}`
      ).toHaveLength(0);
      expect(
        serverErrors5xx,
        `Expected zero HTTP >=500 responses during ${label}, got: ${JSON.stringify(serverErrors5xx)}`
      ).toHaveLength(0);
    },
  };
}

export function waitForCatalogResponse(
  page: Page,
  predicate?: (url: URL) => boolean,
  timeoutMs = 15_000
): Promise<Response> {
  return page.waitForResponse(
    (res) => {
      if (res.request().method() !== "GET") {
        return false;
      }
      let parsed: URL;
      try {
        parsed = new URL(res.url());
      } catch {
        return false;
      }
      if (!parsed.pathname.endsWith("/api/catalog")) {
        return false;
      }
      return predicate ? predicate(parsed) : true;
    },
    { timeout: timeoutMs }
  );
}

export async function openShowcase(page: Page): Promise<void> {
  if (new URL(page.url()).pathname !== "/showcase") {
    await page.getByRole("link", { name: "Showcase", exact: true }).click();
  }
  await expect(page.getByTestId("advisory-input")).toBeVisible();
}

export async function gotoApp(page: Page, view: "store" | "showcase" = "store"): Promise<void> {
  if (view === "showcase") {
    await page.goto(new URL("/showcase", getE2EConfig().baseUrl).href, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("advisory-input")).toBeVisible();
    return;
  }
  const initialCatalogPromise = waitForCatalogResponse(page).catch(() => null);
  await page.goto(getE2EConfig().baseUrl, { waitUntil: "domcontentloaded" });
  await initialCatalogPromise;
  await expect(page.getByTestId("storefront-grid")).toBeVisible();
  await page.getByTestId("storefront-filter-toggle").click();
}

export async function enableIncludeUnpricedIfPresent(page: Page): Promise<void> {
  const unpricedToggle = page
    .locator(
      '[data-testid="storefront-include-unpriced-checkbox"], [data-testid="storefront-include-unpriced"]'
    )
    .or(page.getByLabel(/unpriced/i))
    .first();
  if ((await unpricedToggle.count()) > 0) {
    const tag = await unpricedToggle.evaluate((el) => el.tagName.toLowerCase());
    if (tag === "input") {
      const checked = await unpricedToggle.isChecked().catch(() => true);
      if (!checked) {
        await unpricedToggle.check();
      }
    }
  }
}

export async function openStorefrontCard(page: Page, parentAsin?: string): Promise<string> {
  const card = parentAsin
    ? page.getByTestId(`product-card-${parentAsin}`)
    : page.locator('[data-testid^="product-card-"]').first();
  await expect(card).toBeVisible();
  const testId = (await card.getAttribute("data-testid")) ?? "";
  const resolvedAsin = parentAsin ?? testId.replace(/^product-card-/, "");
  await card.click();
  const modal = page.getByTestId("product-detail-modal");
  await expect(modal.getByRole("heading", { name: "Key Specifications" })).toBeVisible();
  return resolvedAsin;
}

export async function closeProductDetailModal(page: Page): Promise<void> {
  const closeBtn = page.getByTestId("product-detail-close-btn");
  await expect(closeBtn).toBeVisible();
  await closeBtn.click();
  await expect(page.getByTestId("product-detail-modal")).toBeHidden();
}

export async function getAdvisoryTurnChildCount(page: Page): Promise<number> {
  const turnsList = page.getByTestId("advisory-turns-list");
  if ((await turnsList.count()) === 0) {
    return 0;
  }
  return turnsList.evaluate((el) => el.children.length).catch(() => 0);
}

export async function sendAdvisoryMessage(page: Page, message: string): Promise<void> {
  await openShowcase(page);
  const input = page.getByTestId("advisory-input");
  const sendBtn = page.getByTestId("advisory-send-btn");
  await expect(input).toBeVisible();
  await input.fill(message);
  await expect(sendBtn).toBeEnabled();
  await sendBtn.click();
}

export async function waitForAdvisoryResponse(
  page: Page,
  timeoutMs = 45_000,
  options?: { prevChildrenCount?: number; expectedText?: string }
): Promise<void> {
  const sendBtn = page.getByTestId("advisory-send-btn");
  const turnsList = page.getByTestId("advisory-turns-list");
  await expect(page.getByTestId("advisory-decision-badge")).toBeVisible({ timeout: timeoutMs });
  await expect(turnsList).toBeVisible({ timeout: timeoutMs });
  if (options?.prevChildrenCount !== undefined) {
    await expect
      .poll(async () => getAdvisoryTurnChildCount(page), { timeout: timeoutMs })
      .toBeGreaterThan(options.prevChildrenCount);
  }
  if (options?.expectedText) {
    await expect(turnsList).toContainText(options.expectedText, { timeout: timeoutMs });
  }
  await expect(sendBtn).toBeEnabled({ timeout: timeoutMs });
}

export async function sendAdvisoryAndWait(
  page: Page,
  message: string,
  timeoutMs = 45_000
): Promise<TurnDTO> {
  const prevChildrenCount = await getAdvisoryTurnChildCount(page);
  const turnResPromise = page.waitForResponse(
    (res) => {
      if (res.request().method() !== "POST") {
        return false;
      }
      try {
        return /\/api\/sessions\/[^/]+\/turns$/.test(new URL(res.url()).pathname);
      } catch {
        return false;
      }
    },
    { timeout: timeoutMs }
  );
  await sendAdvisoryMessage(page, message);
  const res = await turnResPromise;
  expect(res.status(), `POST /turns should not fail (status ${res.status()})`).toBe(200);
  const turn = (await res.json()) as TurnDTO;
  await waitForAdvisoryResponse(page, timeoutMs, {
    prevChildrenCount,
    expectedText: turn.user_message.slice(0, 40),
  });
  return turn;
}

export function assertValidAssistantResponse(resp: AssistantResponseDTO): void {
  expect(typeof resp.text).toBe("string");
  expect(resp.text.trim().length).toBeGreaterThan(0);
  expect(typeof resp.provider).toBe("string");
  expect(resp.provider.length).toBeGreaterThan(0);
  expect(typeof resp.model).toBe("string");
  expect(resp.model.length).toBeGreaterThan(0);
  expect(resp.elapsed_seconds).toBeGreaterThanOrEqual(0);
  expect(typeof resp.generated_by_llm).toBe("boolean");
  if (!resp.generated_by_llm) {
    expect(typeof resp.fallback_reason).toBe("string");
    expect((resp.fallback_reason ?? "").trim().length).toBeGreaterThan(0);
  }
}

export async function findAlternateModel(
  modelsResp: ModelsResponse,
  current: { provider: string; model: string; preset_id?: string | null }
): Promise<{ provider: string; model: string; preset_id?: string | null; label?: string } | null> {
  const providers = [
    ...modelsResp.providers.filter((p) => p.id !== current.provider),
    ...modelsResp.providers.filter((p) => p.id === current.provider),
  ];
  for (const prov of providers) {
    if (!prov.available) {
      continue;
    }
    for (const m of prov.models) {
      if (!m.configured) {
        continue;
      }
      if (m.provider !== current.provider || m.id !== current.model ||
          (m.preset_id ?? null) !== (current.preset_id ?? null)) {
        return {
          provider: m.provider,
          model: m.id,
          preset_id: m.preset_id ?? null,
          label: m.label,
        };
      }
    }
  }
  return null;
}

export async function requireAlternateModel(
  modelsResp: ModelsResponse,
  current: { provider: string; model: string; preset_id?: string | null }
): Promise<{ provider: string; model: string; preset_id?: string | null; label?: string }> {
  const alternate = await findAlternateModel(modelsResp, current);
  expect(
    alternate,
    `Expected at least 2 distinct configured models in GET /api/models (current=${current.provider}:${current.model})`
  ).not.toBeNull();
  return alternate!;
}

export async function selectHeaderModel(
  page: Page,
  target: { provider: string; model: string; preset_id?: string | null }
): Promise<void> {
  if (new URL(page.url()).pathname === "/showcase") await page.locator(".site-nav a").first().click();
  if (await page.locator(".chat-launcher").isVisible()) await page.locator(".chat-launcher").click();
  if (!(await page.locator(".model-disclosure[open]").count())) await page.locator(".model-disclosure summary").click();
  const providerSelect = page.getByTestId("model-provider-select");
  const modelSelect = page.getByTestId("model-id-select");
  await expect(providerSelect).toBeVisible();
  await expect(modelSelect).toBeVisible();

  await providerSelect.selectOption(target.provider);

  const value = target.preset_id ? `${target.preset_id}::${target.model}` : target.model;
  await modelSelect.selectOption(value);
  await page.locator(".chat-toolbar a").click();
}
