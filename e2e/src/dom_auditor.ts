import type { Page } from "@playwright/test";

export type ViewportProfile = {
  name: "desktop" | "tablet" | "mobile";
  width: number;
  height: number;
};

export const VIEWPORT_PROFILES: Record<ViewportProfile["name"], ViewportProfile> = {
  desktop: { name: "desktop", width: 1440, height: 900 },
  tablet: { name: "tablet", width: 768, height: 1024 },
  mobile: { name: "mobile", width: 390, height: 844 },
};

export type AuditViolationCode =
  | "BUTTON_FORBIDDEN_ICON_NODE"
  | "BUTTON_FORBIDDEN_ICON_FONT"
  | "BUTTON_FORBIDDEN_PUA_GLYPH"
  | "BUTTON_FORBIDDEN_EMOJI_OR_SYMBOL"
  | "BUTTON_FORBIDDEN_BG_IMAGE"
  | "BUTTON_EMPTY_TEXT"
  | "HORIZONTAL_OVERFLOW"
  | "TEXT_CLIPPING"
  | "CONTROL_OVERLAP"
  | "SIBLING_BUTTON_HEIGHT_MISMATCH"
  | "SIBLING_BUTTON_ALIGNMENT_MISMATCH"
  | "CARD_GRID_ALIGNMENT_OR_HEIGHT_MISMATCH";

export interface AuditViolation {
  code: AuditViolationCode;
  selector: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface AuditResult {
  passed: boolean;
  viewport: { width: number; height: number };
  checkedButtons: number;
  checkedCards: number;
  violations: AuditViolation[];
}

export interface GeometryAuditOptions {
  pxTolerance?: number;
  clipTolerance?: number;
  overlapTolerance?: number;
}

async function auditTextOnlyButtonsDetailed(
  page: Page
): Promise<{ checkedButtons: number; violations: AuditViolation[] }> {
  return page.evaluate(() => {
    const violations: Array<{
      code:
        | "BUTTON_FORBIDDEN_ICON_NODE"
        | "BUTTON_FORBIDDEN_ICON_FONT"
        | "BUTTON_FORBIDDEN_PUA_GLYPH"
        | "BUTTON_FORBIDDEN_EMOJI_OR_SYMBOL"
        | "BUTTON_FORBIDDEN_BG_IMAGE"
        | "BUTTON_EMPTY_TEXT";
      selector: string;
      message: string;
      details?: Record<string, unknown>;
    }> = [];

    const iconFontRegex =
      /\b(fontawesome|font\s*awesome|bootstrap-icons|material\s*icons|material\s*symbols|icomoon|ionicons|remixicon|feather|lucide|glyphicons|octicons|tabler-icons|codicon)\b/i;
    const puaRegex = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
    const emojiSymbolRegex =
      /[\p{Emoji_Presentation}\u2600-\u27BF\u{1F300}-\u{1FAFF}\uFE0E\uFE0F\u200D\u2300-\u23FF\u25A0-\u25FF\u2190-\u21FF]/u;
    const iconClassTokenRegex =
      /^(?:icon|icon-.+|.+-icon|fa|fa-.+|bi|bi-.+|ri-.+|lucide|lucide-.+|heroicon-.+|material-icons|material-symbols(?:-outlined|-rounded|-sharp)?)$/i;

    function buildSelector(el: Element): string {
      const testId = el.getAttribute("data-testid");
      if (testId) {
        return `[data-testid="${testId}"]`;
      }
      const id = el.getAttribute("id");
      if (id) {
        return `#${id}`;
      }
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute("role");
      const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 32);
      const rolePart = role ? `[role="${role}"]` : "";
      return text ? `${tag}${rolePart}("${text}")` : `${tag}${rolePart}`;
    }

    function isVisible(el: Element): boolean {
      if (el.getClientRects().length === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return false;
      }
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity || "1") === 0
      ) {
        return false;
      }
      if (el.closest('[aria-hidden="true"]') !== null) {
        return false;
      }
      return true;
    }

    function isVisuallyHiddenNode(el: Element): boolean {
      if (el.classList.contains("sr-only") || el.classList.contains("visually-hidden")) {
        return true;
      }
      if (el.getAttribute("aria-hidden") === "true") {
        return true;
      }
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity || "1") === 0
      ) {
        return true;
      }
      const rect = el.getBoundingClientRect();
      if (
        rect.width <= 1.5 &&
        rect.height <= 1.5 &&
        (style.overflow === "hidden" ||
          style.overflowX === "hidden" ||
          style.overflowY === "hidden" ||
          style.position === "absolute" ||
          style.position === "fixed")
      ) {
        return true;
      }
      if (
        style.clip &&
        /rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)/i.test(style.clip)
      ) {
        return true;
      }
      if (style.clipPath && /inset\(\s*(?:50%|100%)/i.test(style.clipPath)) {
        return true;
      }
      return false;
    }

    function extractVisibleButtonText(rootEl: Element): string {
      function walk(node: Node, isRoot: boolean): string {
        if (node.nodeType === Node.TEXT_NODE) {
          return node.nodeValue || "";
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
          return "";
        }
        const el = node as Element;
        const tag = el.tagName.toLowerCase();
        if (tag === "style" || tag === "script" || tag === "noscript") {
          return "";
        }
        if (!isRoot && isVisuallyHiddenNode(el)) {
          return "";
        }
        let acc = "";
        for (const child of Array.from(el.childNodes)) {
          acc += walk(child, false);
        }
        if (acc.trim().length === 0 && (el as HTMLElement).shadowRoot) {
          for (const child of Array.from((el as HTMLElement).shadowRoot!.childNodes)) {
            acc += walk(child, false);
          }
        }
        return acc;
      }
      return walk(rootEl, true).replace(/\s+/g, " ").trim();
    }

    function findCssImageUrl(style: CSSStyleDeclaration): { property: string; value: string } | null {
      const checks: Array<[string, string]> = [
        ["backgroundImage", style.backgroundImage],
        ["maskImage", style.maskImage || style.getPropertyValue("mask-image")],
        [
          "webkitMaskImage",
          (style as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage ||
            style.getPropertyValue("-webkit-mask-image"),
        ],
      ];
      for (const [property, val] of checks) {
        if (val && val !== "none" && /url\s*\(/i.test(val)) {
          return { property, value: val };
        }
      }
      return null;
    }

    function collectButtons(root: Document | ShadowRoot | Element): Element[] {
      const found: Element[] = [];
      const candidates = root.querySelectorAll('button, [role="button"]');
      for (const el of Array.from(candidates)) {
        found.push(el);
      }
      const allElements = root.querySelectorAll("*");
      for (const el of Array.from(allElements)) {
        if ((el as HTMLElement).shadowRoot) {
          found.push(...collectButtons((el as HTMLElement).shadowRoot!));
        }
      }
      return found;
    }

    function unquoteCssContent(raw: string): string {
      if (!raw || raw === "none" || raw === "normal") {
        return "";
      }
      const trimmed = raw.trim();
      if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ) {
        return trimmed.slice(1, -1);
      }
      return trimmed;
    }

    function formatOffendingCodepoints(text: string, regex: RegExp): string[] {
      const codes: string[] = [];
      for (const ch of text) {
        if (regex.test(ch)) {
          const cp = ch.codePointAt(0);
          if (cp !== undefined) {
            codes.push(`U+${cp.toString(16).toUpperCase().padStart(4, "0")}`);
          }
        }
      }
      return Array.from(new Set(codes));
    }

    function collectDeepDescendants(rootEl: Element): Element[] {
      const result: Element[] = [];
      const seenEls = new Set<Element>();
      function walkTree(container: Document | ShadowRoot | Element): void {
        if (container instanceof Element && (container as HTMLElement).shadowRoot) {
          walkTree((container as HTMLElement).shadowRoot!);
        }
        const children = container.querySelectorAll("*");
        for (const child of Array.from(children)) {
          if (!seenEls.has(child)) {
            seenEls.add(child);
            result.push(child);
          }
          if ((child as HTMLElement).shadowRoot) {
            walkTree((child as HTMLElement).shadowRoot!);
          }
        }
      }
      walkTree(rootEl);
      return result;
    }

    const rawButtons = collectButtons(document);
    const seen = new Set<Element>();
    const visibleButtons: Element[] = [];
    for (const btn of rawButtons) {
      if (!seen.has(btn) && isVisible(btn)) {
        seen.add(btn);
        visibleButtons.push(btn);
      }
    }

    for (const btn of visibleButtons) {
      const selector = buildSelector(btn);
      const descendants = collectDeepDescendants(btn);

      // 1. Forbidden icon elements inside button (including open ShadowRoots on btn or descendants)
      const forbiddenTagNames = new Set(["svg", "img", "i", "picture", "canvas", "video"]);
      const forbiddenTags = descendants.filter((el) =>
        forbiddenTagNames.has(el.tagName.toLowerCase())
      );
      if (forbiddenTags.length > 0) {
        violations.push({
          code: "BUTTON_FORBIDDEN_ICON_NODE",
          selector,
          message: `Button contains forbidden media/icon tag <${forbiddenTags[0].tagName.toLowerCase()}>`,
          details: { tag: forbiddenTags[0].tagName.toLowerCase(), count: forbiddenTags.length },
        });
      }

      const offendingDescendant = descendants.find((desc) =>
        Array.from(desc.classList).some((cls) => iconClassTokenRegex.test(cls))
      );
      if (offendingDescendant) {
        violations.push({
          code: "BUTTON_FORBIDDEN_ICON_NODE",
          selector,
          message: "Button contains descendant element with icon class token",
          details: { className: offendingDescendant.getAttribute("class") },
        });
      }

      const ownClasses = Array.from(btn.classList);
      if (ownClasses.some((cls) => iconClassTokenRegex.test(cls))) {
        violations.push({
          code: "BUTTON_FORBIDDEN_ICON_NODE",
          selector,
          message: "Button carries forbidden icon class token",
          details: { classList: ownClasses },
        });
      }

      const rawVisibleText = extractVisibleButtonText(btn);

      // 2. Background/mask image url(...) & 3. Icon font & pseudo-element checks
      const nodesToCheck = [btn, ...descendants];
      let reportedBgImage = false;
      let reportedIconFont = false;
      let pseudoCombinedText = "";

      for (const node of nodesToCheck) {
        const nodeStyle = window.getComputedStyle(node);
        const cssImg = findCssImageUrl(nodeStyle);
        if (!reportedBgImage && cssImg) {
          reportedBgImage = true;
          violations.push({
            code: "BUTTON_FORBIDDEN_BG_IMAGE",
            selector,
            message: `Button or descendant uses CSS ${cssImg.property} url(...)`,
            details: { property: cssImg.property, value: cssImg.value },
          });
        }

        if (!reportedIconFont && iconFontRegex.test(nodeStyle.fontFamily)) {
          reportedIconFont = true;
          violations.push({
            code: "BUTTON_FORBIDDEN_ICON_FONT",
            selector,
            message: `Button uses forbidden icon font family: ${nodeStyle.fontFamily}`,
            details: { fontFamily: nodeStyle.fontFamily },
          });
        }

        for (const pseudo of ["::before", "::after"] as const) {
          const pseudoStyle = window.getComputedStyle(node, pseudo);
          const rawContent = pseudoStyle.content;
          if (rawContent && rawContent !== "none" && rawContent !== "normal") {
            if (!reportedBgImage && /url\s*\(/i.test(rawContent)) {
              reportedBgImage = true;
              violations.push({
                code: "BUTTON_FORBIDDEN_BG_IMAGE",
                selector,
                message: `Button ${pseudo} content uses url(...)`,
                details: { pseudo, content: rawContent },
              });
            }
            const pseudoImg = findCssImageUrl(pseudoStyle);
            if (!reportedBgImage && pseudoImg) {
              reportedBgImage = true;
              violations.push({
                code: "BUTTON_FORBIDDEN_BG_IMAGE",
                selector,
                message: `Button ${pseudo} uses CSS ${pseudoImg.property} url(...)`,
                details: { pseudo, property: pseudoImg.property, value: pseudoImg.value },
              });
            }
            const unquoted = unquoteCssContent(rawContent);
            if (unquoted.length > 0) {
              pseudoCombinedText += unquoted;
              if (!reportedIconFont && iconFontRegex.test(pseudoStyle.fontFamily)) {
                reportedIconFont = true;
                violations.push({
                  code: "BUTTON_FORBIDDEN_ICON_FONT",
                  selector,
                  message: `Button ${pseudo} uses forbidden icon font family: ${pseudoStyle.fontFamily}`,
                  details: { pseudo, fontFamily: pseudoStyle.fontFamily },
                });
              }
            }
          }
        }
      }

      // 4. PUA & Emoji/Symbol glyph checks across text + pseudo-elements
      const fullButtonText = `${rawVisibleText}${pseudoCombinedText}`;
      if (puaRegex.test(fullButtonText)) {
        violations.push({
          code: "BUTTON_FORBIDDEN_PUA_GLYPH",
          selector,
          message: "Button contains Private Use Area (icon font) glyph",
          details: { codepoints: formatOffendingCodepoints(fullButtonText, puaRegex) },
        });
      }

      if (emojiSymbolRegex.test(fullButtonText)) {
        violations.push({
          code: "BUTTON_FORBIDDEN_EMOJI_OR_SYMBOL",
          selector,
          message: "Button contains emoji or symbol glyph",
          details: { codepoints: formatOffendingCodepoints(fullButtonText, emojiSymbolRegex) },
        });
      }

      // 5. Non-empty accessible text label check
      const ariaLabel = (btn.getAttribute("aria-label") || "").trim();
      const labelledByIds = (btn.getAttribute("aria-labelledby") || "").trim().split(/\s+/).filter(Boolean);
      const rootNode = btn.getRootNode();
      const labelledByText = labelledByIds
        .map((id) => {
          const fromRoot =
            rootNode instanceof ShadowRoot || rootNode instanceof Document
              ? rootNode.getElementById(id)
              : null;
          const target = fromRoot ?? document.getElementById(id);
          return (target?.textContent || "").trim();
        })
        .join(" ")
        .trim();
      const accessibleLabel = ariaLabel || labelledByText || rawVisibleText;

      if (rawVisibleText.length === 0 || accessibleLabel.length === 0) {
        violations.push({
          code: "BUTTON_EMPTY_TEXT",
          selector,
          message: "Button must have non-empty visible text label and accessible name",
          details: { visibleText: rawVisibleText, ariaLabel },
        });
      }
    }

    return {
      checkedButtons: visibleButtons.length,
      violations,
    };
  });
}

export async function auditTextOnlyButtons(page: Page): Promise<AuditViolation[]> {
  const { violations } = await auditTextOnlyButtonsDetailed(page);
  return violations;
}

export async function auditGeometry(
  page: Page,
  options?: GeometryAuditOptions
): Promise<{ checkedCards: number; violations: AuditViolation[] }> {
  const pxTolerance = options?.pxTolerance ?? 2;
  const clipTolerance = options?.clipTolerance ?? 1;
  const overlapTolerance = options?.overlapTolerance ?? 1;

  return page.evaluate(
    ({ pxTol, clipTol, overlapTol }) => {
      const violations: Array<{
        code:
          | "HORIZONTAL_OVERFLOW"
          | "TEXT_CLIPPING"
          | "CONTROL_OVERLAP"
          | "SIBLING_BUTTON_HEIGHT_MISMATCH"
          | "SIBLING_BUTTON_ALIGNMENT_MISMATCH"
          | "CARD_GRID_ALIGNMENT_OR_HEIGHT_MISMATCH";
        selector: string;
        message: string;
        details?: Record<string, unknown>;
      }> = [];

      function buildSelector(el: Element): string {
        const testId = el.getAttribute("data-testid");
        if (testId) {
          return `[data-testid="${testId}"]`;
        }
        const id = el.getAttribute("id");
        if (id) {
          return `#${id}`;
        }
        const tag = el.tagName.toLowerCase();
        const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 28);
        return text ? `${tag}("${text}")` : tag;
      }

      function isVisible(el: Element): boolean {
        if (el.getClientRects().length === 0) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return false;
        }
        const style = window.getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          parseFloat(style.opacity || "1") === 0
        ) {
          return false;
        }
        if (el.closest('[aria-hidden="true"]') !== null) {
          return false;
        }
        return true;
      }

      function isVisuallyHiddenNode(el: Element): boolean {
        if (el.classList.contains("sr-only") || el.classList.contains("visually-hidden")) {
          return true;
        }
        if (el.getAttribute("aria-hidden") === "true") {
          return true;
        }
        const style = window.getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          parseFloat(style.opacity || "1") === 0
        ) {
          return true;
        }
        const rect = el.getBoundingClientRect();
        if (
          rect.width <= 1.5 &&
          rect.height <= 1.5 &&
          (style.overflow === "hidden" ||
            style.overflowX === "hidden" ||
            style.overflowY === "hidden" ||
            style.position === "absolute" ||
            style.position === "fixed")
        ) {
          return true;
        }
        if (
          style.clip &&
          /rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)/i.test(style.clip)
        ) {
          return true;
        }
        if (style.clipPath && /inset\(\s*(?:50%|100%)/i.test(style.clipPath)) {
          return true;
        }
        return false;
      }

      function queryAllDeep(root: Document | ShadowRoot | Element, selector: string): Element[] {
        const results: Element[] = [];
        const seen = new Set<Element>();
        function visit(node: Document | ShadowRoot | Element): void {
          const matches = node.querySelectorAll(selector);
          for (const m of Array.from(matches)) {
            if (!seen.has(m)) {
              seen.add(m);
              results.push(m);
            }
          }
          if (node instanceof Element && (node as HTMLElement).shadowRoot) {
            visit((node as HTMLElement).shadowRoot!);
          }
          const all = node.querySelectorAll("*");
          for (const el of Array.from(all)) {
            const sr = (el as HTMLElement).shadowRoot;
            if (sr) {
              visit(sr);
            }
          }
        }
        visit(root);
        return results;
      }

      // 1. Active Layer Scoping
      const modalCandidates = queryAllDeep(
        document,
        '[data-testid="product-detail-modal"], [role="dialog"][aria-modal="true"]'
      ).filter(isVisible);
      const activeModal = modalCandidates.length > 0 ? modalCandidates[modalCandidates.length - 1] : null;
      const activeRoot: Element = activeModal ?? document.body;

      // 2. Horizontal Overflow
      const clientWidth = document.documentElement.clientWidth;
      const docScrollWidth = document.documentElement.scrollWidth;
      const bodyScrollWidth = document.body ? document.body.scrollWidth : 0;

      if (docScrollWidth > clientWidth || bodyScrollWidth > clientWidth) {
        violations.push({
          code: "HORIZONTAL_OVERFLOW",
          selector: "document.documentElement",
          message: `Horizontal overflow detected: docScrollWidth=${docScrollWidth}, bodyScrollWidth=${bodyScrollWidth}, clientWidth=${clientWidth}`,
          details: { docScrollWidth, bodyScrollWidth, clientWidth },
        });
      }

      if (activeModal) {
        const modalRect = activeModal.getBoundingClientRect();
        if (modalRect.left < -clipTol || modalRect.right > window.innerWidth + clipTol) {
          violations.push({
            code: "HORIZONTAL_OVERFLOW",
            selector: buildSelector(activeModal),
            message: "Open modal overflows viewport horizontally",
            details: {
              modalLeft: modalRect.left,
              modalRight: modalRect.right,
              innerWidth: window.innerWidth,
            },
          });
        }

        if (
          activeModal.clientWidth > 0 &&
          activeModal.scrollWidth > activeModal.clientWidth + clipTol
        ) {
          violations.push({
            code: "HORIZONTAL_OVERFLOW",
            selector: buildSelector(activeModal),
            message: `Open modal has internal horizontal overflow (scrollWidth=${activeModal.scrollWidth} > clientWidth=${activeModal.clientWidth})`,
            details: {
              scrollWidth: activeModal.scrollWidth,
              clientWidth: activeModal.clientWidth,
            },
          });
        } else {
          const modalInnerEls = queryAllDeep(activeModal, "*").filter(
            (el) => isVisible(el) && !isVisuallyHiddenNode(el)
          );
          for (const innerEl of modalInnerEls) {
            if (innerEl.clientWidth === 0) {
              continue;
            }
            const innerStyle = window.getComputedStyle(innerEl);
            const isOverflowContainerOrTable =
              innerEl.tagName === "TABLE" ||
              innerStyle.overflowX === "auto" ||
              innerStyle.overflowX === "scroll" ||
              innerStyle.overflowX === "hidden" ||
              innerStyle.overflowX === "clip";
            if (isOverflowContainerOrTable && innerEl.scrollWidth > innerEl.clientWidth + clipTol) {
              violations.push({
                code: "HORIZONTAL_OVERFLOW",
                selector: buildSelector(innerEl),
                message: `Modal internal container overflows horizontally (scrollWidth=${innerEl.scrollWidth} > clientWidth=${innerEl.clientWidth})`,
                details: {
                  scrollWidth: innerEl.scrollWidth,
                  clientWidth: innerEl.clientWidth,
                  overflowX: innerStyle.overflowX,
                  tagName: innerEl.tagName.toLowerCase(),
                },
              });
              break;
            }
          }
        }
      }

      // 3. Text Clipping
      const clipTargets = queryAllDeep(
        activeRoot,
        'button, [role="button"], h1, h2, h3, h4, [data-testid*="badge"], .badge'
      ).filter((el) => isVisible(el) && !isVisuallyHiddenNode(el));

      for (const el of clipTargets) {
        if (el.clientWidth === 0) {
          continue;
        }
        const style = window.getComputedStyle(el);
        const selector = buildSelector(el);
        if (el.scrollWidth > el.clientWidth + clipTol) {
          violations.push({
            code: "TEXT_CLIPPING",
            selector,
            message: `Element text clipped horizontally (scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth})`,
            details: {
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              text: (el.textContent || "").trim().slice(0, 60),
            },
          });
        } else {
          const clipDescendants = queryAllDeep(el, "*").filter(
            (child) => child !== el && isVisible(child) && !isVisuallyHiddenNode(child)
          );
          for (const child of clipDescendants) {
            if (child.clientWidth === 0) {
              continue;
            }
            if (child.scrollWidth > child.clientWidth + clipTol) {
              violations.push({
                code: "TEXT_CLIPPING",
                selector,
                message: `Descendant text clipped horizontally (scrollWidth=${child.scrollWidth} > clientWidth=${child.clientWidth})`,
                details: {
                  childTag: child.tagName.toLowerCase(),
                  scrollWidth: child.scrollWidth,
                  clientWidth: child.clientWidth,
                  text: (child.textContent || "").trim().slice(0, 60),
                },
              });
              break;
            }
          }
        }

        const isButton = el.tagName === "BUTTON" || el.getAttribute("role") === "button";
        if (isButton) {
          const fontSize = parseFloat(style.fontSize || "14") || 14;
          const parsedLineHeight = parseFloat(style.lineHeight);
          const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : fontSize * 1.2;
          const clipsVerticalOverflow =
            style.overflowY === "hidden" || style.overflowY === "clip";
          if (
            clipsVerticalOverflow ||
            style.whiteSpace === "nowrap" ||
            el.clientHeight < 1.8 * lineHeight
          ) {
            if (el.scrollHeight > el.clientHeight + 2) {
              violations.push({
                code: "TEXT_CLIPPING",
                selector,
                message: `Button text clipped vertically (scrollHeight=${el.scrollHeight} > clientHeight=${el.clientHeight})`,
                details: {
                  scrollHeight: el.scrollHeight,
                  clientHeight: el.clientHeight,
                  overflowY: style.overflowY,
                  text: (el.textContent || "").trim().slice(0, 60),
                },
              });
            }
          }
        }
      }

      // 4. Unintended Overlap Between Sibling Interactive Controls or Cards
      const interactiveEls = queryAllDeep(
        activeRoot,
        'button, [role="button"], a[href], input, select, textarea, [data-testid^="product-card-"]'
      ).filter(isVisible);

      const rects = interactiveEls.map((el) => {
        const rect = el.getBoundingClientRect();
        const visibleRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        // A scrollport can hide a card's bounding box underneath another layout region.
        for (let ancestor = el.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
          const style = window.getComputedStyle(ancestor);
          const bounds = ancestor.getBoundingClientRect();
          if (style.overflowY === "auto" || style.overflowY === "scroll") {
            const top = bounds.top + ancestor.clientTop;
            visibleRect.top = Math.max(visibleRect.top, top);
            visibleRect.bottom = Math.min(visibleRect.bottom, top + ancestor.clientHeight);
          }
          if (style.overflowX === "auto" || style.overflowX === "scroll") {
            const left = bounds.left + ancestor.clientLeft;
            visibleRect.left = Math.max(visibleRect.left, left);
            visibleRect.right = Math.min(visibleRect.right, left + ancestor.clientWidth);
          }
        }
        return {
          el, rect, visibleRect,
          selector: buildSelector(el),
          isCard: (el.getAttribute("data-testid") || "").startsWith("product-card-"),
        };
      });

      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          const a = rects[i];
          const b = rects[j];

          if (a.el.contains(b.el) || b.el.contains(a.el)) {
            // Check containment if a control is inside a card
            const cardItem = a.isCard ? a : b.isCard ? b : null;
            const childItem = cardItem === a ? b : cardItem === b ? a : null;
            if (cardItem && childItem) {
              const cr = cardItem.rect;
              const ch = childItem.rect;
              if (
                ch.left < cr.left - 1 ||
                ch.right > cr.right + 1 ||
                ch.top < cr.top - 1 ||
                ch.bottom > cr.bottom + 1
              ) {
                violations.push({
                  code: "CONTROL_OVERLAP",
                  selector: `${childItem.selector} inside ${cardItem.selector}`,
                  message: "Control overflows parent product card bounds",
                  details: { cardRect: cr, controlRect: ch },
                });
              }
            }
            continue;
          }

          const iw = Math.min(a.visibleRect.right, b.visibleRect.right) - Math.max(a.visibleRect.left, b.visibleRect.left);
          const ih = Math.min(a.visibleRect.bottom, b.visibleRect.bottom) - Math.max(a.visibleRect.top, b.visibleRect.top);
          if (iw > overlapTol && ih > overlapTol) {
            violations.push({
              code: "CONTROL_OVERLAP",
              selector: `${a.selector} <-> ${b.selector}`,
              message: `Controls overlap by ${iw.toFixed(1)}x${ih.toFixed(1)}px`,
              details: {
                overlapWidth: iw,
                overlapHeight: ih,
                rectA: a.rect,
                rectB: b.rect,
              },
            });
          }
        }
      }

      // 5. Uniform Height & Aligned Row/Column Bounding Rects — Sibling Button Groups
      const visibleButtons = queryAllDeep(activeRoot, 'button, [role="button"]').filter(isVisible);
      const buttonsByParent = new Map<Node, Element[]>();
      for (const btn of visibleButtons) {
        const parent: Node | null =
          btn.parentElement ?? (btn.parentNode instanceof ShadowRoot ? btn.parentNode : null);
        if (!parent) {
          continue;
        }
        const list = buttonsByParent.get(parent) ?? [];
        list.push(btn);
        buttonsByParent.set(parent, list);
      }

      for (const [parent, group] of buttonsByParent.entries()) {
        if (group.length < 2) {
          continue;
        }
        const items = group
          .map((el) => ({
            el,
            selector: buildSelector(el),
            rect: el.getBoundingClientRect(),
          }))
          .sort((x, y) => x.rect.top - y.rect.top || x.rect.left - y.rect.left);

        const rows: Array<typeof items> = [];
        for (const item of items) {
          const matchingRow = rows.find((row) => {
            const anchor = row[0].rect;
            const topClose = Math.abs(item.rect.top - anchor.top) <= 6;
            const vOverlap = Math.min(item.rect.bottom, anchor.bottom) - Math.max(item.rect.top, anchor.top);
            const minH = Math.min(item.rect.height, anchor.height);
            return topClose || (minH > 0 && vOverlap > minH * 0.5);
          });
          if (matchingRow) {
            matchingRow.push(item);
          } else {
            rows.push([item]);
          }
        }

        const parentSelector =
          parent instanceof Element
            ? buildSelector(parent)
            : parent instanceof ShadowRoot
              ? `${buildSelector(parent.host)}::shadow-root`
              : "group";

        // Cross-row uniform height across ALL sibling buttons in the parent group
        const allHeights = items.map((r) => r.rect.height);
        const groupHeightDiff = Math.max(...allHeights) - Math.min(...allHeights);
        if (groupHeightDiff > pxTol) {
          violations.push({
            code: "SIBLING_BUTTON_HEIGHT_MISMATCH",
            selector: parentSelector,
            message: `Sibling buttons in group have inconsistent heights (diff=${groupHeightDiff.toFixed(1)}px > ${pxTol}px)`,
            details: {
              heights: items.map((r) => ({ selector: r.selector, height: r.rect.height })),
            },
          });
        }

        for (const row of rows) {
          if (row.length < 2) {
            continue;
          }
          const tops = row.map((r) => r.rect.top);
          const bottoms = row.map((r) => r.rect.bottom);
          const topDiff = Math.max(...tops) - Math.min(...tops);
          const bottomDiff = Math.max(...bottoms) - Math.min(...bottoms);

          if (topDiff > pxTol || bottomDiff > pxTol) {
            violations.push({
              code: "SIBLING_BUTTON_ALIGNMENT_MISMATCH",
              selector: parentSelector,
              message: `Sibling buttons in same row misaligned vertically (topDiff=${topDiff.toFixed(1)}px, bottomDiff=${bottomDiff.toFixed(1)}px)`,
              details: {
                buttons: row.map((r) => ({
                  selector: r.selector,
                  top: r.rect.top,
                  bottom: r.rect.bottom,
                })),
              },
            });
          }
        }

        if (rows.length >= 2) {
          const columnStacks: Array<typeof items> = [];
          for (const item of items) {
            const stack = columnStacks.find((s) => Math.abs(item.rect.left - s[0].rect.left) <= 6);
            if (stack) {
              stack.push(item);
            } else {
              columnStacks.push([item]);
            }
          }
          for (const stack of columnStacks) {
            if (stack.length < 2) {
              continue;
            }
            const lefts = stack.map((s) => s.rect.left);
            const leftDiff = Math.max(...lefts) - Math.min(...lefts);
            if (leftDiff > pxTol) {
              violations.push({
                code: "SIBLING_BUTTON_ALIGNMENT_MISMATCH",
                selector: parentSelector,
                message: `Stacked sibling buttons misaligned on left edge (leftDiff=${leftDiff.toFixed(1)}px)`,
                details: {
                  buttons: stack.map((s) => ({ selector: s.selector, left: s.rect.left })),
                },
              });
            }
          }
        }
      }

      // 6. Uniform Height & Aligned Row/Column Bounding Rects — Product Card Grids
      const gridContainer = queryAllDeep(document, '[data-testid="storefront-grid"]')[0] ?? null;
      const cardEls =
        !activeModal && gridContainer
          ? queryAllDeep(gridContainer, '[data-testid^="product-card-"]').filter(isVisible)
          : [];

      if (cardEls.length >= 2) {
        const cardItems = cardEls
          .map((el) => ({
            el,
            selector: buildSelector(el),
            rect: el.getBoundingClientRect(),
          }))
          .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);

        const cardRows: Array<typeof cardItems> = [];
        for (const card of cardItems) {
          const row = cardRows.find((r) => {
            const anchor = r[0].rect;
            const topClose = Math.abs(card.rect.top - anchor.top) <= 8;
            const vOverlap = Math.min(card.rect.bottom, anchor.bottom) - Math.max(card.rect.top, anchor.top);
            const minH = Math.min(card.rect.height, anchor.height);
            return topClose || (minH > 0 && vOverlap > minH * 0.5);
          });
          if (row) {
            row.push(card);
          } else {
            cardRows.push([card]);
          }
        }

        // Cross-row uniform card height across ALL cards in storefront-grid
        const allCardHeights = cardItems.map((c) => c.rect.height);
        const allCardHeightDiff = Math.max(...allCardHeights) - Math.min(...allCardHeights);
        if (allCardHeightDiff > pxTol) {
          violations.push({
            code: "CARD_GRID_ALIGNMENT_OR_HEIGHT_MISMATCH",
            selector: '[data-testid="storefront-grid"]',
            message: `Product cards across grid have inconsistent heights (heightDiff=${allCardHeightDiff.toFixed(1)}px > ${pxTol}px)`,
            details: {
              cards: cardItems.map((c) => ({
                selector: c.selector,
                top: c.rect.top,
                height: c.rect.height,
              })),
            },
          });
        }

        for (const row of cardRows) {
          row.sort((a, b) => a.rect.left - b.rect.left);
          if (row.length >= 2) {
            const tops = row.map((c) => c.rect.top);
            const topDiff = Math.max(...tops) - Math.min(...tops);

            if (topDiff > pxTol) {
              violations.push({
                code: "CARD_GRID_ALIGNMENT_OR_HEIGHT_MISMATCH",
                selector: '[data-testid="storefront-grid"]',
                message: `Product cards in same row misaligned vertically (topDiff=${topDiff.toFixed(1)}px > ${pxTol}px)`,
                details: {
                  cards: row.map((c) => ({
                    selector: c.selector,
                    top: c.rect.top,
                    height: c.rect.height,
                  })),
                },
              });
            }
          }
        }

        if (cardRows.length >= 2 && cardRows[0].length >= 1) {
          const firstRow = cardRows[0];
          for (let r = 1; r < cardRows.length; r += 1) {
            const row = cardRows[r];
            const compareCount = Math.min(firstRow.length, row.length);
            for (let c = 0; c < compareCount; c += 1) {
              const leftDiff = Math.abs(row[c].rect.left - firstRow[c].rect.left);
              const widthDiff = Math.abs(row[c].rect.width - firstRow[c].rect.width);
              if (leftDiff > pxTol || widthDiff > pxTol) {
                violations.push({
                  code: "CARD_GRID_ALIGNMENT_OR_HEIGHT_MISMATCH",
                  selector: '[data-testid="storefront-grid"]',
                  message: `Product card column ${c} misaligned across rows (leftDiff=${leftDiff.toFixed(1)}px, widthDiff=${widthDiff.toFixed(1)}px)`,
                  details: {
                    columnIndex: c,
                    rowIndex: r,
                    expected: { left: firstRow[c].rect.left, width: firstRow[c].rect.width },
                    actual: { left: row[c].rect.left, width: row[c].rect.width },
                  },
                });
              }
            }
          }
        }
      }

      return {
        checkedCards: cardEls.length,
        violations,
      };
    },
    { pxTol: pxTolerance, clipTol: clipTolerance, overlapTol: overlapTolerance }
  );
}

export async function auditPage(page: Page, options?: GeometryAuditOptions): Promise<AuditResult> {
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  const buttonAudit = await auditTextOnlyButtonsDetailed(page);
  const geometryAudit = await auditGeometry(page, options);
  const violations = [...buttonAudit.violations, ...geometryAudit.violations];

  return {
    passed: violations.length === 0,
    viewport,
    checkedButtons: buttonAudit.checkedButtons,
    checkedCards: geometryAudit.checkedCards,
    violations,
  };
}

export async function assertCleanDomAndGeometry(
  page: Page,
  label = "page",
  options?: GeometryAuditOptions
): Promise<void> {
  const result = await auditPage(page, options);
  if (!result.passed) {
    const formatted = result.violations
      .map((v, idx) => `  ${idx + 1}. [${v.code}] ${v.selector}: ${v.message}`)
      .join("\n");
    throw new Error(
      `DOM/Geometry audit failed for "${label}" at ${result.viewport.width}x${result.viewport.height} (${result.violations.length} violation(s)):\n${formatted}`
    );
  }
}
