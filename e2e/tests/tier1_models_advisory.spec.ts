import { test, expect } from "@playwright/test";
import { assertCleanDomAndGeometry, VIEWPORT_PROFILES } from "../src/dom_auditor";
import {
  ApiClient,
  assertValidAssistantResponse,
  attachBrowserMonitors,
  closeProductDetailModal,
  getAdvisoryTurnChildCount,
  gotoApp,
  openStorefrontCard,
  QUERY_FIXTURES,
  requireAlternateModel,
  selectHeaderModel,
  sendAdvisoryAndWait,
  waitForAdvisoryResponse,
  type TurnDTO,
} from "../src/fixtures";

test.describe("Tier 1 — AI Models, Multi-Turn Advisory, Trace/Evidence & DOM/Geometry (F4–F8)", () => {
  test("T1-F4-01: GET /api/models lists providers and models without exposing API keys", async () => {
    const api = new ApiClient();
    const raw = await api.requestRaw("GET", "/api/models");
    expect(raw.status).toBe(200);
    expect(raw.text).not.toMatch(/sk-[A-Za-z0-9]{10,}|"api_key"\s*:\s*"[^"]+"/i);

    const models = await api.getModels();
    expect(typeof models.default_provider).toBe("string");
    expect(models.default_provider.length).toBeGreaterThan(0);
    expect(typeof models.default_model).toBe("string");
    expect(models.default_model.length).toBeGreaterThan(0);
    expect(Array.isArray(models.providers)).toBe(true);
    const providerIds = models.providers.map((p) => p.id);
    expect(providerIds.some((id) => id === "ollama" || id === "openai_compatible")).toBe(true);
  });

  test("T1-F4-02: HeaderModelBar renders provider select, model select without redundant controls", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page);
    await page.locator(".chat-launcher").click();
    await page.locator(".model-disclosure summary").click();
    await expect(page.getByTestId("model-provider-select")).toBeVisible();
    await expect(page.getByTestId("model-id-select")).toBeVisible();
    await expect(page.getByTestId("model-switch-btn")).toHaveCount(0);
    await expect(page.getByTestId("model-status-badge")).toHaveCount(0);
    monitor.assertZeroErrors("T1-F4-02");
  });

  test("T1-F4-03: Pre-session model selection in UI propagates to advisory turn active_model", async ({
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

    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit);
    expect(turn.active_model.provider).toBe(target.provider);
    expect(turn.active_model.model).toBe(target.model);
    monitor.assertZeroErrors("T1-F4-03");
  });

  test("T1-F4-04: PATCH /api/sessions/{id}/model persists active_model across GET session", async () => {
    const api = new ApiClient();
    const models = await api.getModels();
    const session = await api.createSession();
    const target = await requireAlternateModel(models, session.active_model);

    const patched = await api.switchSessionModel(session.session_id, {
      provider: target.provider,
      model: target.model,
      preset_id: target.preset_id ?? undefined,
    });
    expect(patched.switched).toBe(true);
    expect(patched.active_model.provider).toBe(target.provider);
    expect(patched.active_model.model).toBe(target.model);

    const fetched = await api.getSession(session.session_id);
    expect(fetched.active_model.provider).toBe(target.provider);
    expect(fetched.active_model.model).toBe(target.model);
  });

  test("T1-F4-05: Live UI mid-session model switch updates Turn 2 while retaining Turn 1", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const api = new ApiClient();
    const models = await api.getModels();

    await gotoApp(page, "showcase");
    const turn1 = await sendAdvisoryAndWait(page, QUERY_FIXTURES.ASK_CLARIFICATION.ram);
    expect(turn1.turn_index).toBeGreaterThanOrEqual(0);

    const target = await requireAlternateModel(models, turn1.active_model);
    let releaseSwitch = () => {};
    const switchGate = new Promise<void>((resolve) => { releaseSwitch = resolve; });
    await page.route("**/api/sessions/*/model", async (route) => {
      await switchGate;
      await route.continue();
    }, { times: 1 });

    const switchResPromise = page.waitForResponse(
      (res) => res.url().includes("/model") && res.request().method() === "PATCH"
    );
    try {
      await selectHeaderModel(page, target);
      await expect(page.getByTestId("advisory-send-btn")).toBeDisabled();
      await expect(page.getByTestId("advisory-reset-btn")).toBeDisabled();
      await expect(page.locator(".model-disclosure")).toHaveCount(0);
    } finally {
      releaseSwitch();
    }
    const switchRes = await switchResPromise;
    expect(switchRes.status()).toBe(200);

    await expect(page.getByTestId("model-status-badge")).toHaveCount(0);
    const turn2 = await sendAdvisoryAndWait(page, QUERY_FIXTURES.MULTI_TURN_CLARIFICATION.studentRam.followUp);
    expect(turn2.active_model.provider).toBe(target.provider);
    expect(turn2.active_model.model).toBe(target.model);
    expect(turn2.active_model.preset_id ?? null).toBe(target.preset_id ?? null);

    const turnsText = await page.getByTestId("advisory-turns-list").innerText();
    expect(turnsText).toContain(QUERY_FIXTURES.ASK_CLARIFICATION.ram);
    expect(turnsText).toContain(QUERY_FIXTURES.MULTI_TURN_CLARIFICATION.studentRam.followUp);
    monitor.assertZeroErrors("T1-F4-05");
  });

  test("T1-F5-01: POST /api/sessions creates session with active_model, empty turns, and ISO timestamp", async () => {
    const api = new ApiClient();
    const session = await api.createSession({});
    expect(session.session_id.length).toBeGreaterThan(0);
    expect(session.active_model.provider.length).toBeGreaterThan(0);
    expect(session.active_model.model.length).toBeGreaterThan(0);
    expect(session.turns).toEqual([]);
    expect(Number.isNaN(Date.parse(session.created_at))).toBe(false);
  });

  test("T1-F5-02: GET /api/sessions/{id} returns persisted turn history", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit,
    });
    expect(turn.user_message).toBe(QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit);

    const loaded = await api.getSession(session.session_id);
    expect(loaded.turns).toHaveLength(1);
    expect(loaded.turns[0].user_message).toBe(QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit);
    expect(loaded.turns[0].turn_index).toBe(turn.turn_index);
  });

  test("T1-F5-03: UI advisory submission renders user message and assistant turn in advisory-turns-list", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.acerModel);
    assertValidAssistantResponse(turn.assistant_response);

    const turnsText = await page.getByTestId("advisory-turns-list").innerText();
    expect(turnsText).toContain(QUERY_FIXTURES.RECOMMEND_DIRECT.acerModel);
    expect(turnsText.length).toBeGreaterThan(QUERY_FIXTURES.RECOMMEND_DIRECT.acerModel.length);
    monitor.assertZeroErrors("T1-F5-03");
  });

  test("T1-F5-04: Multi-turn advisory preserves constraints across enriched_query", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    await api.postTurn(session.session_id, { message: "good laptop for college" });
    const turn2 = await api.postTurn(session.session_id, { message: "16GB RAM under $800" });

    expect(turn2.enriched_query.toLowerCase()).toContain("college");
    expect(turn2.enriched_query.toLowerCase()).toContain("16");
    expect(turn2.enriched_query).toContain("800");

    const loaded = await api.getSession(session.session_id);
    expect(loaded.turns).toHaveLength(2);
    expect(loaded.turns[1].turn_index).toBeGreaterThan(loaded.turns[0].turn_index);
  });

  test("T1-F5-05: advisory-reset-btn clears active conversation state cleanly", async ({ page }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit);
    expect(await page.getByTestId("advisory-turns-list").innerText()).toContain(
      QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit
    );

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
          !txt.includes(QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit)
        );
      })
      .toBe(true);
    monitor.assertZeroErrors("T1-F5-05");
  });

  test("T1-F6-01: Vague query triggers ASK_CLARIFICATION with clarification box in UI", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.ASK_CLARIFICATION.schoolLightweight);
    expect(turn.decision.action).toBe("ASK_CLARIFICATION");
    expect(turn.decision.clarification).not.toBeNull();
    expect(turn.decision.clarification!.attributes.length).toBeGreaterThan(0);
    expect(turn.decision.clarification!.question.trim().length).toBeGreaterThan(0);
    expect(typeof turn.decision.clarification!.probe_waste_prevented).toBe("boolean");

    await expect(page.getByTestId("advisory-decision-badge")).toContainText(/clarif/i);
    await expect(page.getByTestId("advisory-clarification-box")).toBeVisible();
    monitor.assertZeroErrors("T1-F6-01");
  });

  test("T1-F6-02: Clarification quick-reply chip submits follow-up turn and advances decision", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const turn1 = await sendAdvisoryAndWait(page, QUERY_FIXTURES.ASK_CLARIFICATION.ram);
    expect(turn1.decision.action).toBe("ASK_CLARIFICATION");
    expect(turn1.decision.clarification).not.toBeNull();
    expect(turn1.decision.clarification!.options.length).toBeGreaterThan(0);

    const clarBox = page.getByTestId("advisory-clarification-box");
    await expect(clarBox).toBeVisible();
    const chipButtons = clarBox.locator("button");
    await expect.poll(async () => chipButtons.count()).toBeGreaterThan(0);

    const prevChildrenCount = await getAdvisoryTurnChildCount(page);
    const turn2Promise = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        /\/api\/sessions\/[^/]+\/turns$/.test(new URL(res.url()).pathname)
    );
    await chipButtons.first().click();
    const turn2Res = await turn2Promise;
    expect(turn2Res.status()).toBe(200);
    const turn2 = (await turn2Res.json()) as TurnDTO;
    await waitForAdvisoryResponse(page, 45_000, { prevChildrenCount });
    expect(turn2.turn_index).toBeGreaterThan(turn1.turn_index);
    expect(["RECOMMEND", "ASK_CLARIFICATION", "ABSTAIN_DISCLOSE", "ACTIVATE_EVIDENCE_AGENTS"]).toContain(
      turn2.decision.action
    );
    monitor.assertZeroErrors("T1-F6-02");
  });

  test("T1-F6-03: Well-constrained query triggers RECOMMEND with cited recommendations", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.RECOMMEND_DIRECT.strictExplicit,
    });
    expect(turn.decision.action).toBe("RECOMMEND");
    expect(turn.decision.recommendations.length).toBeGreaterThanOrEqual(1);
    for (const rec of turn.decision.recommendations) {
      expect(rec.parent_asin.length).toBeGreaterThan(0);
      expect(rec.title.length).toBeGreaterThan(0);
      expect(rec.specs).toBeDefined();
      expect(rec.citations.length).toBeGreaterThan(0);
    }
  });

  test("T1-F6-04: Experiential query activates evidence agents in trace", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.EVIDENCE_AGENTS.bothAgentsConstrained,
    });
    const actionsTaken = turn.trace.actions_taken.join(" ");
    const activated =
      actionsTaken.includes("ACTIVATE_EVIDENCE_AGENTS") ||
      actionsTaken.includes("ACTIVATE_REVIEW_ABSA_AGENT") ||
      turn.decision.action === "ACTIVATE_EVIDENCE_AGENTS";
    expect(activated).toBe(true);
    expect(turn.trace.spec_agent_calls + turn.trace.review_agent_calls).toBeGreaterThanOrEqual(1);
  });

  test("T1-F6-05: Impossible constraints trigger ABSTAIN_DISCLOSE with rationale and limitations", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.ABSTAIN_DISCLOSE.impossible256,
    });
    expect(turn.decision.action).toBe("ABSTAIN_DISCLOSE");
    expect(turn.decision.rationale.length).toBeGreaterThanOrEqual(1);
    expect(turn.decision.limitations.length).toBeGreaterThanOrEqual(1);
    expect(turn.decision.recommendations).toEqual([]);
  });

  test("T1-F6-06: Grounded NLG assistant_response satisfies contract fields and fallback rules", async () => {
    const api = new ApiClient();
    const session = await api.createSession();
    const turn = await api.postTurn(session.session_id, {
      message: QUERY_FIXTURES.RECOMMEND_DIRECT.acerModel,
    });
    assertValidAssistantResponse(turn.assistant_response);
    expect(turn.assistant_response.prompt_tokens).toBeGreaterThanOrEqual(0);
    expect(turn.assistant_response.output_tokens).toBeGreaterThanOrEqual(0);
  });

  test("T1-F7-01: TraceInspector displays actions_taken timeline and agent call telemetry", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.EVIDENCE_AGENTS.bothAgentsConstrained);
    const tracePanel = page.getByTestId("advisory-trace-panel");
    await expect(tracePanel).toBeVisible();
    const traceText = await tracePanel.innerText();
    expect(traceText).toContain(turn.trace.actions_taken[0]);
    expect(/[0-9]+/.test(traceText)).toBe(true);
    monitor.assertZeroErrors("T1-F7-01");
  });

  test("T1-F7-02: Trace exposes query_state uncertainty and catalog_state completeness/entropy", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.studentExplicit);
    expect(turn.trace.catalog_state.preliminary_candidate_count).toBeGreaterThanOrEqual(
      turn.trace.catalog_state.candidate_count
    );
    expect(Object.keys(turn.trace.catalog_state.completeness).length).toBeGreaterThan(0);
    expect(Object.keys(turn.trace.catalog_state.entropy).length).toBeGreaterThan(0);
    expect(turn.trace.query_state).toBeDefined();

    const traceText = await page.getByTestId("advisory-trace-panel").innerText();
    expect(traceText.length).toBeGreaterThan(15);
    monitor.assertZeroErrors("T1-F7-02");
  });

  test("T1-F7-03: Evidence panel renders citations tied to candidate parent_asin", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.EVIDENCE_AGENTS.bothAgentsConstrained);
    const evidencePanel = page.getByTestId("advisory-evidence-panel");
    await expect(evidencePanel).toBeVisible();
    await evidencePanel.locator(".evidence-card > summary").first().click();
    await evidencePanel.locator(".source-list summary").first().click();
    const panelText = await evidencePanel.innerText();
    const panelLower = panelText.toLowerCase();

    const citations = turn.decision.recommendations.flatMap((r) => r.citations);
    expect(turn.trace.evidence.length + citations.length).toBeGreaterThan(0);

    const candidateAsins = [
      ...turn.trace.evidence.map((ev) => String(ev.parent_asin ?? "")),
      ...turn.decision.recommendations.map((r) => r.parent_asin),
    ].filter((v) => v.length > 0);
    const hasAsinMatch = candidateAsins.some((asin) => panelText.includes(asin));

    const evidenceItems = [...turn.trace.evidence, ...citations];
    const hasAttrAndSnippet = evidenceItems.some((item) => {
      const attr = String(item.attribute ?? item.aspect_category ?? "").trim().toLowerCase();
      const snippet = String(
        item.sentence_text ?? item.snippet ?? item.summary ?? item.value ?? ""
      )
        .trim()
        .toLowerCase();
      return attr.length > 0 && panelLower.includes(attr) && snippet.length > 0 && panelLower.includes(snippet.slice(0, 16));
    });

    expect(
      hasAsinMatch || hasAttrAndSnippet,
      `Expected advisory-evidence-panel to render candidate parent_asin or attribute+snippet; got: ${panelText.slice(0, 300)}`
    ).toBe(true);
    monitor.assertZeroErrors("T1-F7-03");
  });

  test("T1-F7-04: Conflicts panel renders conflict details or clean empty state", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    const api = new ApiClient();

    let chosenQuery: string = QUERY_FIXTURES.CONFLICT_PROBES[0];
    for (const probe of QUERY_FIXTURES.CONFLICT_PROBES) {
      const probeSession = await api.createSession();
      const res = await api.postTurn(probeSession.session_id, { message: probe });
      if (res.trace.conflicts.length > 0) {
        chosenQuery = probe;
        break;
      }
    }

    await gotoApp(page, "showcase");
    const turn = await sendAdvisoryAndWait(page, chosenQuery);
    const conflictsPanel = page.getByTestId("advisory-conflicts-panel");
    await expect(conflictsPanel).toBeVisible();
    const panelText = (await conflictsPanel.innerText()).trim();
    if (turn.trace.conflicts.length > 0) {
      expect(panelText.toLowerCase()).toContain(turn.trace.conflicts[0].attribute.toLowerCase());
      expect(panelText.toLowerCase()).toContain(
        turn.trace.conflicts[0].summary.slice(0, 20).toLowerCase()
      );
    } else {
      expect(panelText.length).toBeGreaterThan(0);
      expect(/(no conflict|none|0 conflict|clean|clear)/i.test(panelText)).toBe(true);
    }
    monitor.assertZeroErrors("T1-F7-04");
  });

  test("T1-F7-05: Decision rationale and limitations render clearly for RECOMMEND and ABSTAIN_DISCLOSE", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const recTurn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.strictExplicit);
    expect(recTurn.decision.rationale.length).toBeGreaterThan(0);
    const turnsText1 = await page.getByTestId("advisory-turns-list").innerText();
    const traceText1 = await page.getByTestId("advisory-trace-panel").innerText();
    expect(`${turnsText1}\n${traceText1}`).toContain(recTurn.decision.rationale[0]);

    const absTurn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.ABSTAIN_DISCLOSE.impossible256);
    expect(absTurn.decision.action).toBe("ABSTAIN_DISCLOSE");
    expect(absTurn.decision.limitations.length).toBeGreaterThan(0);
    const turnsText2 = await page.getByTestId("advisory-turns-list").innerText();
    const traceText2 = await page.getByTestId("advisory-trace-panel").innerText();
    expect(`${turnsText2}\n${traceText2}`).toContain(absTurn.decision.limitations[0]);
    monitor.assertZeroErrors("T1-F7-05");
  });

  test("T1-F7-06: Clicking recommended product inspect link opens matching ProductDetailModal", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await gotoApp(page, "showcase");
    const turn = await sendAdvisoryAndWait(page, QUERY_FIXTURES.RECOMMEND_DIRECT.strictExplicit);
    expect(turn.decision.recommendations.length).toBeGreaterThan(0);
    const firstRec = turn.decision.recommendations[0];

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

    const modal = page.getByTestId("product-detail-modal");
    await expect(modal).toBeVisible();
    await expect(modal).toContainText(firstRec.title.slice(0, 18), { ignoreCase: true });
    await closeProductDetailModal(page);
    monitor.assertZeroErrors("T1-F7-06");
  });

  test("T1-F8-01: Zero-icon button audit passes on initial desktop Storefront + Advisory load", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page);
    await assertCleanDomAndGeometry(page, "T1-F8-01 initial desktop load");
    monitor.assertZeroErrors("T1-F8-01");
  });

  test("T1-F8-02: Zero-icon button audit passes across modal, clarification chips, and trace panels", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page);

    await openStorefrontCard(page);
    await assertCleanDomAndGeometry(page, "T1-F8-02 open ProductDetailModal");
    await closeProductDetailModal(page);

    await sendAdvisoryAndWait(page, QUERY_FIXTURES.ASK_CLARIFICATION.display);
    await assertCleanDomAndGeometry(page, "T1-F8-02 clarification & trace open");
    monitor.assertZeroErrors("T1-F8-02");
  });

  test("T1-F8-03: Desktop 1440x900 geometry audit verifies overflow, clipping, overlap, and card grid", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    await gotoApp(page);
    await assertCleanDomAndGeometry(page, "T1-F8-03 desktop 1440x900");
    monitor.assertZeroErrors("T1-F8-03");
  });

  test("T1-F8-04: Tablet 768x1024 compact geometry audit passes without overflow or misalignment", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.tablet);
    await gotoApp(page);
    await assertCleanDomAndGeometry(page, "T1-F8-04 tablet 768x1024");
    monitor.assertZeroErrors("T1-F8-04");
  });

  test("T1-F8-05: Mobile 390x844 compact geometry audit passes without horizontal overflow", async ({
    page,
  }) => {
    const monitor = attachBrowserMonitors(page);
    await page.setViewportSize(VIEWPORT_PROFILES.mobile);
    await gotoApp(page);
    await assertCleanDomAndGeometry(page, "T1-F8-05 mobile 390x844");
    monitor.assertZeroErrors("T1-F8-05");
  });
});
