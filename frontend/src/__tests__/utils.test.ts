import { describe, expect, it } from "vitest";
import { buildQueryString, resolveApiBaseUrl } from "../api/client";
import { isShowcasePath } from "../App";
import { formatClarificationOption, STARTER_PROMPTS } from "../components/AdvisoryPane";
import { parseInlineTokens, parseMarkdownBlocks } from "../components/SafeMarkdown";
import { formatCardSpecs } from "../components/StorefrontPane";
import { vi } from "../locales/vi";

describe("SafeMarkdown parser", () => {
  it("parses headings, lists, bold, italic, inline code, and ASIN citations safely", () => {
    const sample = [
      "### Top Laptop Matches",
      "",
      "- **[B0C2ZMJW53]** Acer Aspire 3 with `16GB RAM` and *sharp* screen",
      "- Another option",
      "",
      "1. First step",
      "2. Second step",
      "",
      "Plain paragraph with <script>alert(1)</script> kept as text.",
    ].join("\n");

    const blocks = parseMarkdownBlocks(sample);
    expect(blocks.map((b) => b.type)).toEqual(["heading", "ul", "ol", "paragraph"]);
    expect(blocks[0]).toEqual({ type: "heading", level: 3, content: "Top Laptop Matches" });
    expect(blocks[1]).toEqual({
      type: "ul",
      items: [
        "**[B0C2ZMJW53]** Acer Aspire 3 with `16GB RAM` and *sharp* screen",
        "Another option",
      ],
    });

    const inline = parseInlineTokens("**[B0C2ZMJW53]** with `16GB RAM` and *sharp* screen [B08H7Z96MJ]");
    expect(inline).toEqual([
      { type: "bold", value: "[B0C2ZMJW53]" },
      { type: "text", value: " with " },
      { type: "code", value: "16GB RAM" },
      { type: "text", value: " and " },
      { type: "italic", value: "sharp" },
      { type: "text", value: " screen " },
      { type: "citation", value: "[B08H7Z96MJ]" },
    ]);

    const rawScriptTokens = parseInlineTokens("<script>alert(1)</script>");
    expect(rawScriptTokens).toEqual([{ type: "text", value: "<script>alert(1)</script>" }]);
  });
});

describe("i18n and Vietnamese starter prompts", () => {
  it("provides Vietnamese prompts for all starter prompts", () => {
    expect(STARTER_PROMPTS.length).toBeGreaterThanOrEqual(4);
    for (const sample of STARTER_PROMPTS) {
      expect(sample.promptVi.trim().length).toBeGreaterThan(0);
      expect(sample.promptVi).not.toBe(sample.prompt);
      expect(vi[sample.label]).toBeTruthy();
    }
  });

  it("includes Vietnamese translations for modal, storefront, and trace labels", () => {
    for (const key of [
      "Brand",
      "reviews",
      "Photo",
      "of",
      "Storage",
      "Parent ASIN",
      "Variant ASIN",
      "Aspect",
      "Previous Reviews",
      "Next Reviews",
      "weight_portability",
    ]) {
      expect(vi[key]).toBeTruthy();
    }
  });
});

describe("formatClarificationOption", () => {
  it("formats integer, decimal, and comma-separated numeric options in Vietnamese", () => {
    expect(formatClarificationOption("under 4 pounds", "vi")).toBe("Dưới 4 lb");
    expect(formatClarificationOption("under 3.5 pounds", "vi")).toBe("Dưới 3.5 lb");
    expect(formatClarificationOption("under $1000", "vi")).toBe("Dưới 1000 USD");
    expect(formatClarificationOption("under $1,000", "vi")).toBe("Dưới 1,000 USD");
    expect(formatClarificationOption("at least 8.5 hours battery life", "vi")).toBe("Pin từ 8.5 giờ");
    expect(formatClarificationOption("under 3.5 pounds", "en")).toBe("under 3.5 pounds");
  });
});

describe("formatCardSpecs", () => {
  it("translates each spec segment cleanly in Vietnamese and English", () => {
    const tVi = (label: string) => (Object.hasOwn(vi, label) ? vi[label] : label);
    const card = {
      ram_gb: 16,
      storage_gb: 512,
      display_in: 15.6,
      specs: {},
      category: "Laptops",
    };
    expect(formatCardSpecs(card, (k) => k, "en")).toBe("16 GB RAM | 512 GB Storage | 15.6 in");
    expect(formatCardSpecs(card, tVi, "vi")).toBe("16 GB RAM | 512 GB Lưu trữ | 15.6 inch");

    const fallbackCard = {
      ram_gb: null,
      storage_gb: null,
      display_in: null,
      specs: { battery: "10 hours" },
      category: null,
    };
    expect(formatCardSpecs(fallbackCard, tVi, "vi")).toBe("thời lượng pin: 10 hours");
  });
});

describe("routing and api client helpers", () => {
  it("normalizes trailing slashes on /showcase", () => {
    expect(isShowcasePath("/showcase")).toBe(true);
    expect(isShowcasePath("/showcase/")).toBe(true);
    expect(isShowcasePath("/showcase///")).toBe(true);
    expect(isShowcasePath("/")).toBe(false);
  });

  it("normalizes API base URL and builds clean query strings", () => {
    expect(resolveApiBaseUrl("http://127.0.0.1:8000/api/")).toBe("http://127.0.0.1:8000");
    expect(resolveApiBaseUrl("")).toBe("");
    expect(
      buildQueryString({ q: "Lenovo", max_price: 900, min_price: null, empty: "  ", include: false }),
    ).toBe("?q=Lenovo&max_price=900&include=false");
  });
});
