import { Pagination } from "./ui/Pagination";
import { apiClient } from "../api/client";
import { Mark } from "./Artwork";
import { useLocale } from "../i18n";
import React, { useState } from "react";
import type { CitationDTO, EvidenceDTO, TurnDTO } from "../api/types";
import { Button } from "./ui/Button";
import { AgentFlow } from "./AgentFlow";
import { formatClarificationOption } from "./AdvisoryPane";

export interface TraceInspectorProps {
  turns: TurnDTO[];
  onSelectProduct: (parentAsin: string) => void;
}

interface NormalizedEvidenceItem {
  key: string;
  parentAsin: string | null;
  asin: string | null;
  label: string;
  kind: string;
  source: string;
  sentiment: string | null;
  aspectSpan: string | null;
  rating: number | null;
  text: string;
  value: string;
}

const PRODUCTS_PER_PAGE = 4;

function formatSafe(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function normalizeEvidenceList(turn: TurnDTO): NormalizedEvidenceItem[] {
  const combined: Array<EvidenceDTO | CitationDTO> = [
    ...turn.trace.conflicts.flatMap((conflict) => conflict.evidence.map(item => ({
      ...item, parent_asin: item.parent_asin ?? conflict.parent_asin,
    } as EvidenceDTO))),
    ...(turn.trace.evidence ?? []),
    ...turn.decision.recommendations.flatMap((rec) =>
      (rec.citations ?? []).map((citation) => ({
        ...citation,
        parent_asin: citation.parent_asin ?? rec.parent_asin,
      })),
    ),
  ];

  const seen = new Set<string>();
  const normalized: NormalizedEvidenceItem[] = [];

  combined.forEach((raw, idx) => {
    const parentAsin =
      typeof raw.parent_asin === "string" && raw.parent_asin.trim()
        ? raw.parent_asin.trim()
        : null;
    const asin =
      typeof raw.asin === "string" && raw.asin.trim() ? raw.asin.trim() : null;
    const attr =
      typeof raw.attribute === "string" && raw.attribute.trim()
        ? raw.attribute.trim()
        : typeof raw.aspect_category === "string" && raw.aspect_category.trim()
          ? raw.aspect_category.trim()
          : "general";
    const kind =
      typeof raw.kind === "string" && raw.kind.trim() ? raw.kind.trim() : "evidence";
    const source =
      typeof raw.source === "string" && raw.source.trim()
        ? raw.source.trim()
        : "catalog";
    const sentiment =
      typeof raw.sentiment === "string" && raw.sentiment.trim()
        ? raw.sentiment.trim().toLowerCase()
        : null;
    const aspectSpan =
      typeof raw.aspect_span === "string" && raw.aspect_span.trim()
        ? raw.aspect_span.trim()
        : null;
    const rating =
      typeof raw.rating === "number" && Number.isFinite(raw.rating)
        ? raw.rating
        : null;
    const text = (
      formatSafe(raw.sentence_text) ||
      formatSafe(raw.quote) ||
      formatSafe(raw.snippet) ||
      formatSafe(raw.summary) ||
      formatSafe(raw.value) ||
      "No detail text provided."
    ).trim();

    const dedupKey = `${parentAsin ?? ""}|${asin ?? ""}|${attr}|${kind}|${sentiment ?? ""}|${text}`;
    if (seen.has(dedupKey)) {
      return;
    }
    seen.add(dedupKey);

    normalized.push({
      key: `${idx}-${dedupKey.slice(0, 48)}`,
      parentAsin,
      asin,
      label: attr,
      kind,
      source,
      sentiment,
      aspectSpan,
      rating,
      text,
      value: formatSafe(raw.value).trim(),
    });
  });

  return normalized;
}

function sentimentToneClass(sentiment: string | null): string {
  if (!sentiment) {
    return "";
  }
  if (sentiment === "positive") {
    return "sentiment-pill--positive";
  }
  if (sentiment === "negative") {
    return "sentiment-pill--negative";
  }
  if (sentiment === "conflict") {
    return "sentiment-pill--conflict";
  }
  return "";
}

export const TraceInspector: React.FC<TraceInspectorProps> = ({
  turns,
  onSelectProduct,
}) => {
  const { t } = useLocale();
  const history = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const list = history.current;
    if (!list) return;
    const panel = list.closest<HTMLElement>(".trace-pane");
    if (panel) panel.scrollTop = 0;
    const last = list.lastElementChild;
    if (panel && last && turns.length > 2 && panel.scrollHeight > panel.clientHeight) {
      panel.scrollTop = last.getBoundingClientRect().top - panel.getBoundingClientRect().top - 12;
    } else list.scrollTop = list.scrollHeight;
  }, [turns.length]);

  if (turns.length === 0) {
    return (
      <section id="decision-trace" className="pane trace-pane trace-pane--empty" aria-label={t("Agent Trace and Evidence Inspector")}>
        <div className="pane-header">
          <h2 className="pane-title">{t("Agent Trace and Evidence Inspector")}</h2>
          <span className="pane-meta">{t("Awaiting Turn 1")}</span>
        </div>
        <p className="trace-empty-copy">
          {t("Submit an advisory query to inspect the execution timeline, query uncertainty, catalog completeness, conflicts, and cited evidence.")}
        </p>
      </section>
    );
  }

  const latest = turns[turns.length - 1];
  return (
    <section id="decision-trace" className="pane trace-pane" aria-label={t("Agent Trace and Evidence Inspector")}>
      <div className="pane-header">
        <h2 className="pane-title">{t("Agent Trace and Evidence Inspector")}</h2>
      </div>
      <div className="turn-history" ref={history}>
        {turns.slice(0, -1).map((turn, i) => (
          <TurnTrace key={turn.turn_index} activeTurn={turn} position={i + 1}
            onSelectProduct={onSelectProduct} previous />
        ))}
      </div>
      <TurnTrace key={latest.turn_index} activeTurn={latest} position={turns.length}
        prior={turns[turns.length - 2]} onSelectProduct={onSelectProduct} />
    </section>
  );
};

function constraintLabel(operator: string, value: number, unit: string | null, language: string) {
  const symbols: Record<string, string> = { lte: "≤", gte: "≥", lt: "<", gt: ">", eq: "=" };
  const formatted = new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(value);
  return [symbols[operator] ?? operator, formatted, unit === "G" ? "g" : unit].filter(Boolean).join(" ");
}

function TurnTrace({ activeTurn, position, prior, onSelectProduct, previous = false }: {
  prior?: TurnDTO;
  activeTurn: TurnDTO;
  position: number;
  onSelectProduct: TraceInspectorProps["onSelectProduct"];
  previous?: boolean;
}) {
  const { t, number, language } = useLocale();
  const vi = language === "vi";
  const { trace, decision } = activeTurn;
  const uncertaintyEntries = Object.entries(trace.query_state.uncertainty ?? {});
  const completenessEntries = Object.entries(trace.catalog_state.completeness ?? {});
  const entropyEntries = Object.entries(trace.catalog_state.entropy ?? {});
  const conflicts = trace.conflicts ?? [];

  const outcome = {
    ASK_CLARIFICATION: "Clarification",
    RECOMMEND: "Recommendation",
    ABSTAIN_DISCLOSE: "Insufficient evidence",
    ACTIVATE_EVIDENCE_AGENTS: "Evidence search",
  }[decision.action];

  const details = (
    <div className="turn-details">
      <div className="trace-section">
        {previous && <AgentFlow turn={activeTurn} />}
        <TraceMetrics turn={activeTurn} />
        <div className="trace-dual-state-grid">
          <div className="trace-state-box">
            <h4 className="trace-state-heading">{vi ? "Nhu cầu của bạn" : "Your needs"} · S<sub>Q</sub></h4>
            <small>{vi ? "Những gì hệ thống hiểu từ câu hỏi và các điều kiện bạn đã nêu." : "What the system understood from your question and preferences."}</small>
            <p className="trace-state-text">
              <strong>{t("Evaluated Text:")} </strong>
              <span>{trace.query_state.text}</span>
            </p>
            <p className="trace-state-text">
              <strong>{t("Hard Constraints:")} </strong>
              <span>
                {trace.query_state.hard_constraints.length > 0
                  ? trace.query_state.hard_constraints
                      .map(
                        (c) =>
                          `${t(c.attribute)} ${constraintLabel(c.operator, c.value, c.unit, language)}`,
                      )
                      .join(", ")
                  : t("None")}
              </span>
            </p>
            <p className="trace-state-text">
              <strong>{t("Target Attributes:")} </strong>
              <span>
                {trace.query_state.target_attributes.length > 0
                  ? trace.query_state.target_attributes.map(t).join(", ")
                  : t("None")}
              </span>
            </p>
            <p className="trace-state-text">
              <strong>{t("Vague Terms:")} </strong>
              <span>
                {trace.query_state.vague_terms.length > 0
                  ? trace.query_state.vague_terms.join(", ")
                  : t("None")}
              </span>
            </p>
            <div className="trace-kv-block">
              <span className="trace-kv-heading">{t("Uncertainty (U_Q):")}</span>
              <small>{vi ? "Điểm càng cao, nhu cầu càng chưa rõ." : "Higher scores mean less specific preferences."}</small>
              {uncertaintyEntries.length > 0 ? (
                <div className="trace-kv-chips tabular-nums">
                  {uncertaintyEntries.map(([attr, val]) => (
                    <span key={attr} className="trace-kv-chip">
                      {`${t(attr)}: ${Number(val).toFixed(2)}`}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="trace-empty-inline">{t("None")}</span>
              )}
            </div>
          </div>

          <div className="trace-state-box">
            <h4 className="trace-state-heading">{vi ? "Dữ liệu sản phẩm" : "Product data"} · S<sub>E</sub></h4>
            <small>{vi ? "Dữ liệu của các máy sau lọc có đủ để so sánh theo nhu cầu của bạn không?" : "Do the remaining laptops have enough data to compare your preferences?"}</small>
            <div className="trace-kv-block">
              <span className="trace-kv-heading">{t("Completeness (Comp_meta):")}</span>
              <small>{vi ? "Tỷ lệ máy có thông tin cho từng tiêu chí." : "Share of candidates with a known value for each attribute."}</small>
              {completenessEntries.length > 0 ? (
                <div className="trace-kv-chips tabular-nums">
                  {completenessEntries.map(([attr, val]) => (
                    <span key={attr} className="trace-kv-chip">
                      {`${t(attr)}: ${(Number(val) * 100).toFixed(0)}%`}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="trace-empty-inline">{t("No target attribute coverage")}</span>
              )}
            </div>

            <div className="trace-kv-block">
              <span className="trace-kv-heading">{t("Normalized Entropy:")}</span>
              <small>{vi ? "Điểm càng cao, giá trị giữa các máy càng đa dạng." : "Higher scores indicate more variety across candidates."}</small>
              {entropyEntries.length > 0 ? (
                <div className="trace-kv-chips tabular-nums">
                  {entropyEntries.map(([attr, val]) => (
                    <span key={attr} className="trace-kv-chip">
                      {`${t(attr)}: ${Number(val).toFixed(2)}`}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="trace-empty-inline">{t("No entropy values computed")}</span>
              )}
            </div>
          </div>
        </div>

        {(decision.rationale.length > 0 || decision.limitations.length > 0) && (
          <div className="trace-state-box">
            <h4 className="trace-state-heading">{vi ? "Vì sao có kết quả này?" : "Why this result?"}</h4>
            <p className="trace-state-text">{decision.action === "RECOMMEND"
              ? (vi ? `Từ ${trace.catalog_state.candidate_count} máy sau lọc, hệ thống đề xuất ${decision.recommendations.length} máy. Bạn có thể kiểm tra từng thông số bên dưới.`
                : `The system recommended ${decision.recommendations.length} of ${trace.catalog_state.candidate_count} candidates. Check the supporting details below.`)
              : decision.clarification?.question ?? (vi ? "Dữ liệu hiện có chưa đủ để đề xuất máy." : "The available information is insufficient to recommend a laptop.")}</p>
            {decision.rationale.length > 0 && (
              <ul className="advisory-bullet-list">
                {decision.rationale.map((item, idx) => (
                  <li key={`r-${idx}`}>{item}</li>
                ))}
              </ul>
            )}
            {decision.limitations.length > 0 && <strong>{vi ? "Điều cần lưu ý" : "Limitations"}</strong>}
            {decision.limitations.length > 0 && (
              <ul className="advisory-bullet-list">
                {decision.limitations.map((item, idx) => (
                  <li key={`l-${idx}`}>{item}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="trace-section" data-testid={previous ? undefined : "advisory-conflicts-panel"}>
        <div className="trace-section-header">
          <h3 className="trace-section-title">{vi ? "Thông tin có mâu thuẫn không?" : "Do the sources disagree?"}</h3>
          <span className="trace-count-pill tabular-nums">
            {`${conflicts.length} ${t("conflict(s)")}`}
          </span>
        </div>

        <small>{vi ? "Ví dụ, thông số ghi pin dùng được 10 giờ nhưng người mua cho biết chỉ dùng được 4 giờ." : "For example, the listing says 10 hours of battery life but a buyer reports only 4."}</small>
        {conflicts.length === 0 ? (
          <p className="trace-empty-copy">
            {trace.review_agent_calls === 0
              ? (vi ? "Lượt này chưa tra cứu đánh giá người mua để đối chiếu." : "This turn did not check buyer reviews.")
              : (vi ? "Chưa thấy mâu thuẫn trong dữ liệu đã kiểm tra." : "No disagreement found in the data checked.")}
          </p>
        ) : (
          <div className="trace-cards-list">
            {conflicts.map((conflict, idx) => (
              <div key={`${conflict.kind}-${conflict.attribute}-${idx}`} className="conflict-card">
                <div className="conflict-card-head">
                  <span className="sentiment-pill sentiment-pill--conflict">
                    {`${t(conflict.attribute)}`}
                  </span>
                  <span className="trace-meta-small tabular-nums">
                    {`${t("Confidence")}: ${(conflict.confidence * 100).toFixed(0)}%`}
                  </span>
                </div>
                <p className="conflict-summary">{conflict.summary}</p>
                {conflict.parent_asin && (
                  <div className="conflict-card-footer">
                    <span className="trace-meta-small">{decision.recommendations.find(r => r.parent_asin === conflict.parent_asin)?.title}</span>
                    <div className="conflict-card-actions">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => onSelectProduct(conflict.parent_asin!)}
                      >
                        {t("Inspect Product")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <details className="trace-generation">
        <summary>{vi ? "Thời gian và số token tạo câu trả lời" : "Response time and token usage"}</summary>
        <p>{activeTurn.assistant_response.elapsed_seconds.toFixed(2)} s · {number(activeTurn.assistant_response.prompt_tokens)} {vi ? "token đầu vào" : "input tokens"} · {number(activeTurn.assistant_response.output_tokens)} {vi ? "token đầu ra" : "output tokens"}</p>
      </details>
      <EvidenceGroups turn={activeTurn} previous={previous} onSelectProduct={onSelectProduct} />
    </div>
  );

  return (
    <article className="turn-trace" data-testid={previous ? "previous-trace" : "advisory-trace-panel"}>
      <div className="turn-heading">
        <h3>{t("Turn")} {position}</h3>
        <strong>{vi ? t(decision.action) : outcome}</strong>
        <span>{number(trace.catalog_state.preliminary_candidate_count)} {vi ? "máy khớp" : "matches"} → {number(trace.catalog_state.candidate_count)} {vi ? "máy để so sánh" : "shortlisted"}</span>
      </div>
      <p className="turn-query">{formatClarificationOption(activeTurn.user_message, language)}</p>
      {prior && trace.catalog_state.preliminary_candidate_count > prior.trace.catalog_state.preliminary_candidate_count &&
        <p className="turn-search-note">{vi
          ? "Mỗi lượt tìm lại toàn bộ danh mục. Chỉ cần khớp một từ khóa và thỏa các điều kiện bắt buộc, nên khi từ khóa thay đổi, số máy tìm được có thể tăng."
          : "Each turn searches the full catalog. Matching one keyword and all required constraints is enough, so a change in keywords can increase the count."}</p>}
      {previous ? <>
        <AgentFlow turn={activeTurn} compact />
        {decision.clarification && <p className="turn-question">{decision.clarification.question}</p>}
        <details className="past-details">
          <summary>{vi ? "Chi tiết và bằng chứng" : "Details and evidence"}</summary>
          {details}
        </details>
      </> : <>
        <AgentFlow turn={activeTurn} />
        {details}
      </>}
    </article>
  );
}

function TraceMetrics({ turn }: { turn: TurnDTO }) {
  const { language, number } = useLocale();
  const vi = language === "vi";
  const { trace, decision } = turn;
  const clarifying = decision.action === "ASK_CLARIFICATION";
  const coverage = Object.values(trace.catalog_state.completeness);
  const complete = coverage.length > 0 && coverage.every(value => value === 1);
  const metrics: [string, number, string][] = [
    [vi ? "Máy khớp tìm kiếm" : "Search matches", trace.catalog_state.preliminary_candidate_count,
      vi ? "Khớp từ khóa và điều kiện bắt buộc." : "Match keywords and required constraints."],
    [vi ? "Máy để so sánh" : "Shortlist", trace.catalog_state.candidate_count,
      trace.catalog_state.preliminary_candidate_count > trace.catalog_state.candidate_count
        ? (vi ? "Đã đạt giới hạn mỗi lượt. Giữ các máy xếp hạng cao nhất." : "Per-turn limit reached. Top-ranked laptops retained.")
        : (vi ? "Giữ lại toàn bộ máy khớp." : "All matching laptops retained.")],
    [vi ? "Máy đề xuất" : "Recommended", decision.action === "RECOMMEND" ? decision.recommendations.length : 0,
      vi ? "Máy được gợi ý ở lượt này." : "Suggestions in this turn."],
    [vi ? "Tra thông số" : "Spec checks", trace.spec_agent_calls,
      trace.spec_agent_calls ? (vi ? "Số lần gọi tác tử tìm thông số." : "Calls to the specification agent.")
        : clarifying ? (vi ? "Chờ bạn làm rõ nhu cầu." : "Waiting for clarification.")
        : complete ? (vi ? "Đã có đủ thông số cần so sánh." : "Required specifications already available.")
        : (vi ? "Không tra thêm thông số." : "No additional lookup.")],
    [vi ? "Tra đánh giá" : "Review checks", trace.review_agent_calls,
      trace.review_agent_calls ? (vi ? "Số lần gọi tác tử đọc nhận xét." : "Calls to the review agent.")
        : clarifying ? (vi ? "Chờ bạn làm rõ nhu cầu." : "Waiting for clarification.")
        : (vi ? "Lượt này không gọi tác tử đánh giá." : "Review agent not used this turn.")],
    [vi ? "Đánh giá đã quét" : "Reviews scanned", trace.review_source_records_scanned,
      trace.review_agent_calls ? (vi ? "Số nhận xét đã đọc để tìm thông tin." : "Buyer comments examined.")
        : (vi ? "Không có lượt tra cứu nên không quét nhận xét." : "No review lookup, so no comments scanned.")],
  ];
  return <div className="trace-metrics-grid tabular-nums">
    {metrics.map(([label, value, description]) => <div className="trace-metric-card" key={label}>
      <span className="trace-metric-label">{label}</span>
      <strong className="trace-metric-value">{number(value)}</strong>
      <small>{description}</small>
    </div>)}
  </div>;
}

function EvidenceGroups({ turn, previous, onSelectProduct }: {
  turn: TurnDTO;
  previous: boolean;
  onSelectProduct: TraceInspectorProps["onSelectProduct"];
}) {
  const { language, number } = useLocale();
  const vi = language === "vi";
  const [page, setPage] = useState(0);
  const { groups, count } = React.useMemo(() => {
    const items = normalizeEvidenceList(turn);
    const byProduct = new Map<string | null, NormalizedEvidenceItem[]>();
    for (const item of items) {
      const group = byProduct.get(item.parentAsin);
      if (group) group.push(item);
      else byProduct.set(item.parentAsin, [item]);
    }
    const rank = (id: string | null) => {
      const i = turn.decision.recommendations.findIndex(rec => rec.parent_asin === id);
      return i < 0 ? Infinity : i;
    };
    return { groups: Array.from(byProduct).sort(([a], [b]) => rank(a) - rank(b)), count: items.length };
  }, [turn]);
  const start = page * PRODUCTS_PER_PAGE;
  const total = groups.filter(([id]) => id).length;
  return <section className="trace-section" data-testid={previous ? undefined : "advisory-evidence-panel"}>
    <h3 className="trace-section-title">{vi ? "Thông tin dùng để đối chiếu" : "Supporting information"}</h3>
    {count === 0 ? <p className="trace-empty-copy">{vi ? "Lượt này chưa có trích dẫn." : "No citations in this turn."}</p> : <>
      <p className="source-count">{vi
        ? `Chọn một trong ${number(total)} máy để xem thông số và nhận xét.`
        : `Select one of ${number(total)} laptops to see specifications and reviews.`}</p>
      <div className="evidence-pages" data-paged={groups.length > PRODUCTS_PER_PAGE}>
        {groups.slice(start, start + PRODUCTS_PER_PAGE).map(([id, items]) =>
          <ProductEvidence key={id ?? "unknown"} id={id} items={items}
            recommendation={turn.decision.recommendations.find(rec => rec.parent_asin === id)}
            onSelectProduct={onSelectProduct} />)}
      </div>
      <Pagination label={vi ? "Thông tin đối chiếu" : "Supporting information"}
        page={page + 1} totalPages={Math.ceil(groups.length / PRODUCTS_PER_PAGE)}
        onChange={next => setPage(next - 1)} />
    </>}
  </section>;
}

// Prefer the catalog field over snippets cut from titles or descriptions.
const specFields: Record<string, string[]> = {
  weight_portability: ["item weight", "weight"],
  ram: ["ram", "ram memory installed size", "memory"],
  storage: ["hard drive", "hard disk size", "storage"],
  display: ["standing screen display size", "screen size"],
  resolution: ["screen resolution", "max screen resolution"],
  battery: ["average battery life (in hours)", "battery life", "battery", "batteries"],
  price: ["price"],
};

function summarizeSources(items: NormalizedEvidenceItem[]) {
  const facts = new Map<string, { text: string; rank: number }>();
  const reviews = new Map<string, NormalizedEvidenceItem>();
  for (const item of items) {
    if (item.sentiment || item.kind.includes("review") || item.source.includes("review")) {
      const key = [item.asin, item.rating, item.sentiment, item.text.toLowerCase().replace(/\s+/g, " ")].join("|");
      if (!reviews.has(key)) reviews.set(key, item);
      continue;
    }
    const field = item.source.toLowerCase().replace(/^metadata\.(details\.)?/, "");
    const attr = Object.keys(specFields).find(name => specFields[name].includes(field));
    let label = attr ?? item.label;
    let text = item.value || item.text;
    if (!attr) {
      if (!/^(title|features|description)([.\[]|$)/.test(field) || !item.value) continue;
      if (label === "display" && /\d\s*[x×]\s*\d/i.test(text)) label = "resolution";
      if (label === "display" && !/\d\s*(?:inch|in\.|")/i.test(text)) continue;
      if (label === "ram" && !/\b(?:ram|memory)\b/i.test(item.text)) continue;
    }
    if (label === "weight_portability") {
      // A truncated "16G" from "16GB" must never become a laptop weight.
      const weight = item.text.match(/\d+(?:\.\d+)?\s*(?:pounds?|lbs?|oz|ounces?|kg|kilograms?|grams?|g)\b/i);
      if (!weight) continue;
      text = weight[0];
    }
    if (label === "price" && /^\d+(\.\d+)?$/.test(text)) text += " USD";
    const rank = attr ? specFields[attr].indexOf(field) : 100;
    if ((facts.get(label)?.rank ?? Infinity) > rank) facts.set(label, { text, rank });
  }
  return { facts: Array.from(facts), reviews: Array.from(reviews.values()) };
}

function ProductEvidence({ id, items, recommendation, onSelectProduct }: {
  id: string | null;
  items: NormalizedEvidenceItem[];
  recommendation?: TurnDTO["decision"]["recommendations"][number];
  onSelectProduct: TraceInspectorProps["onSelectProduct"];
}) {
  const { language, t } = useLocale();
  const vi = language === "vi";
  const [catalog, setCatalog] = useState<{ title: string; primary_image: string | null }>();
  const [broken, setBroken] = useState(false);
  const root = React.useRef<HTMLDetailsElement>(null);
  React.useEffect(() => {
    if (!id || recommendation || !root.current) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      apiClient.getProductDetail(id, { analyze_absa: false, review_page_size: 1 }, { signal: controller.signal })
        .then(result => setCatalog(result.product)).catch(() => setCatalog(undefined));
    }, { rootMargin: "200px" });
    observer.observe(root.current);
    return () => { observer.disconnect(); controller.abort(); };
  }, [id, recommendation]);

  const product = recommendation ?? catalog;
  const { facts, reviews } = summarizeSources(items);
  const specName = (key: string) => {
    if (key === "resolution") return vi ? "Độ phân giải" : "Resolution";
    if (key === "weight_portability" && !vi) return "Weight";
    return t(key);
  };
  return <details ref={root} className="evidence-card" data-product={id}>
    <summary>
      {product?.primary_image && !broken
        ? <img alt="" src={product.primary_image} loading="lazy" onError={() => setBroken(true)} />
        : <Mark name="laptop" />}
      <span><strong>{product?.title || (id ? (vi ? "Laptop trong danh mục" : "Catalog laptop") : (vi ? "Nguồn chưa gắn với máy" : "Unlinked sources"))}</strong>
        <small>{facts.map(([label]) => specName(label)).join(" · ")}
          {reviews.length > 0 && ` · ${reviews.length} ${vi ? "trích đoạn đánh giá" : "review excerpts"}`}
        </small>
      </span>
    </summary>
    <div className="source-list">
      {facts.map(([label, fact]) => <div className="fact-row" key={label}>
        <strong>{specName(label)}</strong><p>{fact.text}</p>
      </div>)}
      {reviews.map(item => <div key={item.key}>
        <strong>{t("Buyer Review")} · {specName(item.label)}</strong>
        {item.sentiment && <span className={`sentiment-pill ${sentimentToneClass(item.sentiment)}`}>{t(item.sentiment)}</span>}
        <p>{item.text}</p>
        {item.rating !== null && <small>{item.rating}/5</small>}
      </div>)}
      {!facts.length && !reviews.length && <p>{vi ? "Chưa tách được thông số rõ ràng từ mô tả." : "No clear specifications could be extracted."}</p>}
      <details>
        <summary>{vi ? "Thông tin này lấy từ đâu?" : "Where does this information come from?"}</summary>
        <div className="origin-note">
          {facts.length > 0 && <p>{vi
            ? "Mỗi tiêu chí hiển thị một giá trị, ưu tiên bảng thông số của sản phẩm trước mô tả và tiêu đề."
            : "Each attribute shows one value, prioritizing catalog specifications over descriptions and titles."}</p>}
          {reviews.length > 0 && <p>{vi ? "Nhận xét được trích từ đánh giá của người mua trên Amazon." : "Review excerpts come from Amazon buyers."}</p>}
          {id && <p>{vi ? "Amazon dùng mã ASIN này để nhóm các phiên bản của cùng sản phẩm" : "Amazon groups versions of this product under parent ASIN"} · <code>{id}</code></p>}
        </div>
      </details>
      {id && <Button type="button" size="sm" variant="secondary" onClick={() => onSelectProduct(id)}>{t("Inspect Product")}</Button>}
    </div>
  </details>;
}
