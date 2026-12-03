import assert from "node:assert/strict";
import path from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { getE2EConfig, resolveChromiumExecutablePath, resolveE2ERoot } from "./config";
import { auditPage, VIEWPORT_PROFILES, type AuditViolationCode } from "./dom_auditor";

const CLEAN_HYBRID_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, sans-serif; color: #111827; background: #f8fafc; }
  .header { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding: 12px 16px; background: #fff; border-bottom: 1px solid #e2e8f0; }
  .header-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .btn { display: inline-flex; align-items: center; justify-content: center; height: 38px; padding: 0 14px; border: 1px solid #cbd5e1; border-radius: 6px; background: #0f172a; color: #fff; font-size: 14px; line-height: 1.2; white-space: nowrap; cursor: pointer; }
  .btn-secondary { background: #fff; color: #0f172a; }
  .workspace { display: grid; grid-template-columns: 1.4fr 1fr; gap: 16px; padding: 16px; max-width: 1440px; margin: 0 auto; }
  .pane { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; min-width: 0; }
  .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
  .card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; height: 180px; display: flex; flex-direction: column; justify-content: space-between; background: #fff; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  @media (max-width: 960px) {
    .workspace { grid-template-columns: 1fr; }
    .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 560px) {
    .grid { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
  <header class="header">
    <h1>Laptop Advisory Showcase</h1>
    <div class="header-actions">
      <button type="button" class="btn" data-testid="model-switch-btn">Switch Model</button>
      <span role="button" tabindex="0" class="btn btn-secondary">Reset Session</span>
    </div>
  </header>
  <main class="workspace">
    <section class="pane">
      <h2>Storefront</h2>
      <div class="header-actions">
        <button type="button" class="btn" data-testid="storefront-filter-apply-btn">Apply Filters</button>
        <button type="button" class="btn btn-secondary" data-testid="storefront-filter-reset-btn">Reset Filters</button>
      </div>
      <div class="grid" data-testid="storefront-grid">
        <article class="card" data-testid="product-card-B0C2ZMJW53">
          <div>Acer Aspire 3 14</div>
          <div>$439.99</div>
        </article>
        <article class="card" data-testid="product-card-B077BNJHVJ">
          <div>ASUS ZenBook 14</div>
          <div>$999.99</div>
        </article>
        <article class="card" data-testid="product-card-B08PQDHNG3">
          <div>ASUS VivoBook 15.6</div>
          <div>Price unavailable</div>
        </article>
        <article class="card" data-testid="product-card-B00OZJQVTG">
          <div>HP Stream 11</div>
          <div>$168.00</div>
        </article>
      </div>
    </section>
    <section class="pane">
      <h2>Advisory Console</h2>
      <div class="chips" data-testid="advisory-clarification-box">
        <button type="button" class="btn btn-secondary">16 GB RAM</button>
        <button type="button" class="btn btn-secondary">Under $1000</button>
        <button type="button" class="btn" data-testid="advisory-send-btn">Send Query</button>
      </div>
    </section>
  </main>
</body>
</html>`;

const CLEAN_OPEN_MODAL = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, sans-serif; }
  .bg-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; padding: 16px; }
  .card { border: 1px solid #cbd5e1; height: 180px; padding: 12px; }
  .backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.5); display: flex; align-items: center; justify-content: center; padding: 16px; }
  .modal { background: #fff; border-radius: 8px; width: min(640px, 100%); max-height: 90vh; overflow-y: auto; padding: 20px; }
  .modal-header { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .btn { height: 36px; padding: 0 14px; border: 1px solid #cbd5e1; border-radius: 6px; background: #0f172a; color: #fff; font-size: 14px; line-height: 1.2; white-space: nowrap; }
</style>
</head>
<body>
  <div class="bg-grid" data-testid="storefront-grid">
    <div class="card" data-testid="product-card-B0C2ZMJW53">Acer Aspire 3</div>
    <div class="card" data-testid="product-card-B077BNJHVJ">ASUS ZenBook 14</div>
  </div>
  <div class="backdrop">
    <div class="modal" data-testid="product-detail-modal" role="dialog" aria-modal="true">
      <div class="modal-header">
        <h2>Acer Aspire 3 A314-23P-R3QA</h2>
        <button type="button" class="btn" data-testid="product-detail-close-btn">Close</button>
      </div>
      <p>14.0 inch Full HD IPS Display, 8GB LPDDR5, 512GB NVMe SSD</p>
      <div style="display: flex; gap: 8px;">
        <button type="button" class="btn">Inspect Specs</button>
        <button type="button" class="btn">View Reviews</button>
      </div>
    </div>
  </div>
</body>
</html>`;

const CLEAN_BENIGN_CLASSES_AND_SHADOW = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 16px; font-family: system-ui, sans-serif; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  .btn { height: 38px; padding: 0 14px; border: 1px solid #cbd5e1; border-radius: 6px; background: #0f172a; color: #fff; font-size: 14px; }
</style>
</head>
<body>
  <div class="row">
    <button type="button" class="btn primary-action-button"><span class="lexicon-label">Lexicon</span></button>
    <button type="button" class="btn"><span class="safari-fix">Save</span></button>
  </div>
  <div id="shadow-host"></div>
  <script>
    (() => {
      const host = document.getElementById("shadow-host");
      const sr = host.attachShadow({ mode: "open" });
      sr.innerHTML = \`
        <style>
          .srow { display: flex; gap: 8px; }
          .sbtn { height: 38px; padding: 0 12px; font-size: 14px; }
        </style>
        <div class="srow">
          <span id="sr-lbl-1" hidden>Filter Label</span>
          <button type="button" class="sbtn" aria-labelledby="sr-lbl-1">Filter</button>
          <button type="button" class="sbtn">Reset</button>
        </div>
      \`;
    })();
  </script>
</body>
</html>`;

const CLEAN_WRAPPED_EQUAL_BUTTONS_AND_3CARD_GRID = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 16px; font-family: system-ui, sans-serif; }
  .wrap-row { display: flex; flex-wrap: wrap; gap: 8px; width: 220px; margin-bottom: 16px; }
  .wbtn { width: 100px; height: 40px; border: 1px solid #cbd5e1; background: #fff; }
  .grid { display: grid; grid-template-columns: repeat(2, 240px); gap: 12px; }
  .card { height: 180px; border: 1px solid #cbd5e1; padding: 12px; }
</style>
</head>
<body>
  <div class="wrap-row">
    <button type="button" class="wbtn">Chip 1</button>
    <button type="button" class="wbtn">Chip 2</button>
    <button type="button" class="wbtn">Chip 3</button>
  </div>
  <div class="grid" data-testid="storefront-grid">
    <article class="card" data-testid="product-card-C1">Laptop 1</article>
    <article class="card" data-testid="product-card-C2">Laptop 2</article>
    <article class="card" data-testid="product-card-C3">Laptop 3</article>
  </div>
</body>
</html>`;

interface NegativeCase {
  name: string;
  html: string;
  expectedCodes: AuditViolationCode[];
  viewport?: { width: number; height: number };
  minViolations?: number;
}

const NEGATIVE_CASES: NegativeCase[] = [
  {
    name: "1. Forbidden <svg> inside button",
    html: `<button type="button">Search <svg width="16" height="16"><circle cx="8" cy="8" r="6"></circle></svg></button>`,
    expectedCodes: ["BUTTON_FORBIDDEN_ICON_NODE"],
  },
  {
    name: "2. Forbidden <img> inside button",
    html: `<button type="button"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""> Filter</button>`,
    expectedCodes: ["BUTTON_FORBIDDEN_ICON_NODE"],
  },
  {
    name: "3. Forbidden <i class='icon-close'> inside button",
    html: `<button type="button"><i class="icon-close"></i> Close</button>`,
    expectedCodes: ["BUTTON_FORBIDDEN_ICON_NODE"],
  },
  {
    name: "4. Forbidden emoji/symbol glyphs in button",
    html: `<div style="display:flex;gap:8px;"><span role="button">🔍 Search</span><button type="button">★ Save\uFE0F</button></div>`,
    expectedCodes: ["BUTTON_FORBIDDEN_EMOJI_OR_SYMBOL"],
  },
  {
    name: "5. Forbidden icon font + PUA glyph + pseudo-element PUA",
    html: `<style>.pseudo-pua::before { content: "\\e002"; }</style>
           <div style="display:flex;gap:8px;">
             <button type="button" style="font-family: FontAwesome, sans-serif">Apply</button>
             <button type="button" class="pua-btn">\uE001 Apply</button>
             <button type="button" class="pseudo-pua">Filter</button>
           </div>`,
    expectedCodes: ["BUTTON_FORBIDDEN_ICON_FONT", "BUTTON_FORBIDDEN_PUA_GLYPH"],
  },
  {
    name: "6. Empty visible text button with aria-label only",
    html: `<button type="button" aria-label="Submit" style="width:40px;height:36px;"></button>`,
    expectedCodes: ["BUTTON_EMPTY_TEXT"],
  },
  {
    name: "7. Horizontal overflow at 1440x900",
    html: `<div style="width: 1700px; height: 40px;">Wide Content</div><button type="button">Apply</button>`,
    expectedCodes: ["HORIZONTAL_OVERFLOW"],
  },
  {
    name: "8. Text clipping inside narrow nowrap button",
    html: `<button type="button" style="width: 48px; overflow: hidden; white-space: nowrap; padding: 4px;">Very Long Button Label</button>`,
    expectedCodes: ["TEXT_CLIPPING"],
  },
  {
    name: "9. Control overlap between sibling buttons",
    html: `<div style="display:flex;"><button type="button" style="height:36px;width:90px;">First</button><button type="button" style="height:36px;width:90px;margin-left:-24px;">Second</button></div>`,
    expectedCodes: ["CONTROL_OVERLAP"],
  },
  {
    name: "10. Sibling button height mismatch",
    html: `<div style="display:flex;align-items:flex-start;gap:8px;"><button type="button" style="height:36px;">Short</button><button type="button" style="height:54px;">Tall</button></div>`,
    expectedCodes: ["SIBLING_BUTTON_HEIGHT_MISMATCH"],
  },
  {
    name: "11. Product card grid height mismatch",
    html: `<div data-testid="storefront-grid" style="display:grid;grid-template-columns:repeat(2, 240px);gap:12px;">
             <div data-testid="product-card-A1" style="height:180px;border:1px solid #ccc;">Card 1</div>
             <div data-testid="product-card-A2" style="height:220px;border:1px solid #ccc;">Card 2</div>
           </div>`,
    expectedCodes: ["CARD_GRID_ALIGNMENT_OR_HEIGHT_MISMATCH"],
  },
  {
    name: "12. Pseudo-element ::before background-image url(...)",
    html: `<style>.bg-pseudo::before { content: ""; display: inline-block; width: 16px; height: 16px; background-image: url("data:image/gif;base64,R0lGODlhAQABAAAAACw="); }</style>
           <button type="button" class="bg-pseudo">Search</button>`,
    expectedCodes: ["BUTTON_FORBIDDEN_BG_IMAGE"],
  },
  {
    name: "13. Button CSS mask-image url(...)",
    html: `<style>.masked-btn { -webkit-mask-image: url("data:image/gif;base64,R0lGODlhAQABAAAAACw="); mask-image: url("data:image/gif;base64,R0lGODlhAQABAAAAACw="); }</style>
           <button type="button" class="masked-btn">Search</button>`,
    expectedCodes: ["BUTTON_FORBIDDEN_BG_IMAGE"],
  },
  {
    name: "14. Shadow DOM sibling button height mismatch",
    html: `<div id="shadow-bad"></div>
           <script>
             (() => {
               const sr = document.getElementById("shadow-bad").attachShadow({ mode: "open" });
               sr.innerHTML = '<div style="display:flex;gap:8px;"><button style="height:36px;">One</button><button style="height:56px;">Two</button></div>';
             })();
           </script>`,
    expectedCodes: ["SIBLING_BUTTON_HEIGHT_MISMATCH"],
  },
  {
    name: "15. Button class bi-search without icon-font CSS",
    html: `<button type="button" class="bi-search" style="height:36px;">Search</button>`,
    expectedCodes: ["BUTTON_FORBIDDEN_ICON_NODE"],
  },
  {
    name: "16. Visually empty button with .sr-only clipped span",
    html: `<style>.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }</style>
           <button type="button" aria-label="Close" style="width:36px;height:36px;"><span class="sr-only">Close</span></button>`,
    expectedCodes: ["BUTTON_EMPTY_TEXT"],
  },
  {
    name: "17. Wrapped single-button second row height mismatch",
    html: `<div style="display:flex;flex-wrap:wrap;gap:8px;width:220px;">
             <button type="button" style="width:100px;height:40px;">First</button>
             <button type="button" style="width:100px;height:40px;">Second</button>
             <button type="button" style="width:100px;height:48px;">Third</button>
           </div>`,
    expectedCodes: ["SIBLING_BUTTON_HEIGHT_MISMATCH"],
  },
  {
    name: "18. Product card grid cross-row height mismatch (Row 1 180px vs Row 2 220px)",
    html: `<div data-testid="storefront-grid" style="display:grid;grid-template-columns:repeat(2, 240px);gap:12px;">
             <div data-testid="product-card-R1C1" style="height:180px;border:1px solid #ccc;">R1C1</div>
             <div data-testid="product-card-R1C2" style="height:180px;border:1px solid #ccc;">R1C2</div>
             <div data-testid="product-card-R2C1" style="height:220px;border:1px solid #ccc;">R2C1</div>
             <div data-testid="product-card-R2C2" style="height:220px;border:1px solid #ccc;">R2C2</div>
           </div>`,
    expectedCodes: ["CARD_GRID_ALIGNMENT_OR_HEIGHT_MISMATCH"],
  },
  {
    name: "19. Product card grid single-card last row left/width mismatch",
    html: `<div data-testid="storefront-grid" style="display:grid;grid-template-columns:repeat(2, 220px);gap:12px;">
             <div data-testid="product-card-S1" style="height:180px;border:1px solid #ccc;">S1</div>
             <div data-testid="product-card-S2" style="height:180px;border:1px solid #ccc;">S2</div>
             <div data-testid="product-card-S3" style="height:180px;width:180px;margin-left:20px;border:1px solid #ccc;">S3</div>
           </div>`,
    expectedCodes: ["CARD_GRID_ALIGNMENT_OR_HEIGHT_MISMATCH"],
  },
  {
    name: "20. Product card grid same-row vertical misalignment (> 8px top offset)",
    html: `<div data-testid="storefront-grid" style="display:grid;grid-template-columns:repeat(2, 220px);gap:12px;align-items:start;">
             <div data-testid="product-card-V1" style="height:180px;border:1px solid #ccc;">V1</div>
             <div data-testid="product-card-V2" style="height:180px;margin-top:16px;border:1px solid #ccc;">V2</div>
           </div>`,
    expectedCodes: ["CARD_GRID_ALIGNMENT_OR_HEIGHT_MISMATCH"],
  },
  {
    name: "21. Modal internal overflow-x: auto wide content at 390x844",
    viewport: VIEWPORT_PROFILES.mobile,
    html: `<div style="position:fixed;inset:0;overflow:hidden;padding:12px;">
             <div data-testid="product-detail-modal" role="dialog" aria-modal="true" style="width:100%;max-width:100%;overflow-x:auto;background:#fff;">
               <button type="button" data-testid="product-detail-close-btn" style="height:36px;">Close</button>
               <div style="width:600px;height:40px;">Wide Spec Table</div>
             </div>
           </div>`,
    expectedCodes: ["HORIZONTAL_OVERFLOW"],
  },
  {
    name: "22. Modal internal overflow-x: hidden wrapper hiding wide content at 390x844",
    viewport: VIEWPORT_PROFILES.mobile,
    html: `<div style="position:fixed;inset:0;overflow:hidden;padding:12px;">
             <div data-testid="product-detail-modal" role="dialog" aria-modal="true" style="width:100%;max-width:100%;overflow:hidden;background:#fff;">
               <button type="button" data-testid="product-detail-close-btn" style="height:36px;">Close</button>
               <div style="overflow-x:hidden;width:100%;">
                 <div style="width:600px;height:40px;">Wide Clipped Table</div>
               </div>
             </div>
           </div>`,
    expectedCodes: ["HORIZONTAL_OVERFLOW"],
  },
  {
    name: "23. Inner <span> ellipsis clipping inside flex button",
    html: `<button type="button" style="width:80px;height:36px;display:flex;align-items:center;">
             <span style="display:block;width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;">Very Long Button Label Text</span>
           </button>`,
    expectedCodes: ["TEXT_CLIPPING"],
  },
  {
    name: "24. Fixed-height multi-line button vertical clipping (overflow: hidden)",
    html: `<button type="button" style="width:120px;height:40px;line-height:20px;overflow:hidden;padding:0;">Line one Line two Line three Line four</button>`,
    expectedCodes: ["TEXT_CLIPPING"],
  },
  {
    name: "25. Open ShadowRoot inside [role='button'] and child <span> containing <svg>",
    html: `<div style="display:flex;gap:8px;">
             <div id="sr-role-btn" role="button" tabindex="0" style="height:36px;padding:0 12px;"></div>
             <button type="button" style="height:36px;padding:0 12px;"><span id="sr-child-icon"></span> Search</button>
           </div>
           <script>
             (() => {
               const rb = document.getElementById("sr-role-btn").attachShadow({ mode: "open" });
               rb.innerHTML = '<span>Action</span><svg width="14" height="14"><circle cx="7" cy="7" r="5"></circle></svg>';
               const ci = document.getElementById("sr-child-icon").attachShadow({ mode: "open" });
               ci.innerHTML = '<svg width="14" height="14"><rect width="12" height="12"></rect></svg>';
             })();
           </script>`,
    expectedCodes: ["BUTTON_FORBIDDEN_ICON_NODE"],
    minViolations: 2,
  },
];

function testConfigUnit(): void {
  const prevBase = process.env.E2E_BASE_URL;
  const prevApi = process.env.E2E_API_URL;
  try {
    delete process.env.E2E_BASE_URL;
    delete process.env.E2E_API_URL;
    const def = getE2EConfig();
    assert.equal(def.baseUrl, "http://127.0.0.1:5173");
    assert.equal(def.apiUrl, "http://127.0.0.1:8000");
    assert.equal(def.screenshotsDir, path.join(resolveE2ERoot(), "screenshots"));

    process.env.E2E_BASE_URL = "http://localhost:5173///";
    process.env.E2E_API_URL = "http://localhost:8000/";
    const custom = getE2EConfig();
    assert.equal(custom.baseUrl, "http://localhost:5173");
    assert.equal(custom.apiUrl, "http://localhost:8000");
  } finally {
    if (prevBase === undefined) delete process.env.E2E_BASE_URL;
    else process.env.E2E_BASE_URL = prevBase;
    if (prevApi === undefined) delete process.env.E2E_API_URL;
    else process.env.E2E_API_URL = prevApi;
  }
}

async function runSelfTests(): Promise<void> {
  const results: Array<{ name: string; ok: boolean; detail?: string }> = [];
  const record = (name: string, ok: boolean, detail?: string) => {
    results.push({ name, ok, detail });
    const tag = ok ? "[PASS]" : "[FAIL]";
    console.log(`${tag} ${name}${detail ? ` — ${detail}` : ""}`);
  };

  // 1. Config unit checks
  try {
    testConfigUnit();
    record("config.ts unit checks", true);
  } catch (err) {
    record("config.ts unit checks", false, (err as Error).message);
  }

  const executablePath = resolveChromiumExecutablePath();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath,
    });
    const context = await browser.newContext({ viewport: VIEWPORT_PROFILES.desktop });
    const page: Page = await context.newPage();

    // 2. Positive clean fixtures across all 3 viewports
    for (const vp of Object.values(VIEWPORT_PROFILES)) {
      const checkName = `CLEAN_HYBRID_PAGE at ${vp.name} (${vp.width}x${vp.height})`;
      try {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.setContent(CLEAN_HYBRID_PAGE, { waitUntil: "domcontentloaded" });
        const audit = await auditPage(page);
        assert.equal(audit.passed, true, `Expected 0 violations, got ${JSON.stringify(audit.violations)}`);
        assert.equal(audit.violations.length, 0);
        assert.ok(audit.checkedButtons >= 6, `Expected >=6 buttons, got ${audit.checkedButtons}`);
        assert.equal(audit.checkedCards, 4);
        record(checkName, true, `buttons=${audit.checkedButtons}, cards=${audit.checkedCards}`);
      } catch (err) {
        record(checkName, false, (err as Error).message);
      }
    }

    for (const vp of Object.values(VIEWPORT_PROFILES)) {
      const checkName = `CLEAN_OPEN_MODAL at ${vp.name} (${vp.width}x${vp.height})`;
      try {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.setContent(CLEAN_OPEN_MODAL, { waitUntil: "domcontentloaded" });
        const audit = await auditPage(page);
        assert.equal(audit.passed, true, `Expected 0 violations, got ${JSON.stringify(audit.violations)}`);
        record(checkName, true, `buttons=${audit.checkedButtons}`);
      } catch (err) {
        record(checkName, false, (err as Error).message);
      }
    }

    // 2b. Additional positive edge-case checks (benign classes, Shadow DOM, wrapped rows & 3-card grid)
    await page.setViewportSize(VIEWPORT_PROFILES.desktop);
    for (const [checkName, html] of [
      ["CLEAN_BENIGN_CLASSES_AND_SHADOW at desktop (1440x900)", CLEAN_BENIGN_CLASSES_AND_SHADOW],
      [
        "CLEAN_WRAPPED_EQUAL_BUTTONS_AND_3CARD_GRID at desktop (1440x900)",
        CLEAN_WRAPPED_EQUAL_BUTTONS_AND_3CARD_GRID,
      ],
    ] as const) {
      try {
        await page.setContent(html, { waitUntil: "domcontentloaded" });
        const audit = await auditPage(page);
        assert.equal(audit.passed, true, `Expected 0 violations, got ${JSON.stringify(audit.violations)}`);
        record(checkName, true, `buttons=${audit.checkedButtons}, cards=${audit.checkedCards}`);
      } catch (err) {
        record(checkName, false, (err as Error).message);
      }
    }

    // 3. Negative violation detections
    for (const testCase of NEGATIVE_CASES) {
      try {
        await page.setViewportSize(testCase.viewport ?? VIEWPORT_PROFILES.desktop);
        await page.setContent(`<!DOCTYPE html><html><body style="margin:16px;">${testCase.html}</body></html>`, {
          waitUntil: "domcontentloaded",
        });
        const audit = await auditPage(page);
        assert.equal(audit.passed, false, `Expected failure for ${testCase.name}`);
        if (testCase.minViolations !== undefined) {
          assert.ok(
            audit.violations.length >= testCase.minViolations,
            `Expected >=${testCase.minViolations} violations, got ${audit.violations.length}: ${JSON.stringify(audit.violations)}`
          );
        }
        const detectedCodes = new Set(audit.violations.map((v) => v.code));
        for (const expectedCode of testCase.expectedCodes) {
          assert.ok(
            detectedCodes.has(expectedCode),
            `Expected code ${expectedCode}, got [${Array.from(detectedCodes).join(", ")}]`
          );
        }
        record(testCase.name, true, `detected=[${Array.from(detectedCodes).join(", ")}]`);
      } catch (err) {
        record(testCase.name, false, (err as Error).message);
      }
    }
  } finally {
    if (browser) {
      await browser.close();
    }
  }

  const failures = results.filter((r) => !r.ok);
  console.log(`\nSelf-test summary: ${results.length - failures.length}/${results.length} passed.`);
  if (failures.length > 0) {
    process.exitCode = 1;
  }
}

runSelfTests().catch((err) => {
  console.error("Unhandled self_test error:", err);
  process.exit(1);
});
