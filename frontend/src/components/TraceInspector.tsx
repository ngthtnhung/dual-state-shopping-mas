import { useLocale } from "../i18n";
import React, { useState } from "react";
import type { CitationDTO, EvidenceDTO, TurnDTO } from "../api/types";
import { Button } from "./ui/Button";

export interface TraceInspectorProps {
  turns: TurnDTO[];
  selectedTurnIndex: number;
  onSelectTurn: (turnIndex: number) => void;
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
}

const EVIDENCE_PAGE_SIZE = 8;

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
    ...turn.trace.conflicts.flatMap((conflict) => conflict.evidence),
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
  selectedTurnIndex,
  onSelectTurn,
  onSelectProduct,
}) => {
  const { t } = useLocale();
  const [evidenceCursor, setEvidenceCursor] = useState<{ turn: TurnDTO; page: number } | null>(null);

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

  const foundIdx = turns.findIndex((t) => t.turn_index === selectedTurnIndex);
  const activeIdx = foundIdx >= 0 ? foundIdx : turns.length - 1;
  const activeTurn = turns[activeIdx];
  const activeTurnNumber =
    activeTurn.turn_index >= 1 ? activeTurn.turn_index : activeIdx + 1;
  const { trace, decision } = activeTurn;
  const uncertaintyEntries = Object.entries(trace.query_state.uncertainty ?? {});
  const completenessEntries = Object.entries(trace.catalog_state.completeness ?? {});
  const entropyEntries = Object.entries(trace.catalog_state.entropy ?? {});
  const evidenceItems = normalizeEvidenceList(activeTurn);
  const evidencePage = evidenceCursor?.turn === activeTurn ? evidenceCursor.page : 0;
  const evidenceStart = evidencePage * EVIDENCE_PAGE_SIZE;
  const evidenceEnd = Math.min(evidenceStart + EVIDENCE_PAGE_SIZE, evidenceItems.length);
  const conflicts = trace.conflicts ?? [];

  return (
    <section id="decision-trace" className="pane trace-pane" aria-label={t("Agent Trace and Evidence Inspector")}>
      <div className="pane-header">
        <div className="advisory-header-title-group">
          <h2 className="pane-title">{t("Agent Trace and Evidence Inspector")}</h2>
          <span className="pane-meta tabular-nums">
            {`${t("Inspecting Turn")} ${activeTurnNumber} | ${decision.action}`}
          </span>
        </div>
      </div>

      {turns.length > 1 && (
        <div className="trace-turn-tabs" role="group" aria-label={t("Select turn trace")}>
          {turns.map((turn, idx) => {
            const turnNumber = turn.turn_index >= 1 ? turn.turn_index : idx + 1;
            return (
              <Button
                key={turn.turn_index}
                type="button"
                size="sm"
                fullWidth
                variant={turn.turn_index === activeTurn.turn_index ? "primary" : "secondary"}
                onClick={() => {
                  setEvidenceCursor(null);
                  onSelectTurn(turn.turn_index);
                }}
              >
                {`${t("Turn")} ${turnNumber}`}
              </Button>
            );
          })}
        </div>
      )}

      <div className="trace-section" data-testid="advisory-trace-panel">
        <div className="trace-section-header">
          <h3 className="trace-section-title">{t("Execution Timeline and Dual State")}</h3>
          <span className="trace-count-pill tabular-nums">
            {`${trace.actions_taken.length} ${t("step(s)")}`}
          </span>
        </div>

        <ol className="trace-timeline">
          {trace.actions_taken.map((step, idx) => (
            <li key={`${idx}-${step}`} className="trace-timeline-item">
              <span className="trace-step-num tabular-nums">{`${idx + 1}.`}</span>
              <span className="trace-step-name">{step}</span>
            </li>
          ))}
        </ol>

        <div className="trace-metrics-grid tabular-nums">
          <div className="trace-metric-card">
            <span className="trace-metric-label">{t("Spec Agent Calls")}</span>
            <span className="trace-metric-value">{trace.spec_agent_calls}</span>
          </div>
          <div className="trace-metric-card">
            <span className="trace-metric-label">{t("Review Agent Calls")}</span>
            <span className="trace-metric-value">{trace.review_agent_calls}</span>
          </div>
          <div className="trace-metric-card">
            <span className="trace-metric-label">{t("Reviews Scanned")}</span>
            <span className="trace-metric-value">{trace.review_source_records_scanned}</span>
          </div>
          <div className="trace-metric-card">
            <span className="trace-metric-label">{t("Preliminary Candidates")}</span>
            <span className="trace-metric-value">
              {trace.catalog_state.preliminary_candidate_count}
            </span>
          </div>
          <div className="trace-metric-card">
            <span className="trace-metric-label">{t("Filtered Candidates")}</span>
            <span className="trace-metric-value">{trace.catalog_state.candidate_count}</span>
          </div>
        </div>

        <div className="trace-dual-state-grid">
          <div className="trace-state-box">
            <h4 className="trace-state-heading">{t("Query State (S_Q)")}</h4>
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
                          `${c.attribute} ${c.operator} ${c.value}${c.unit ? ` ${c.unit}` : ""}`,
                      )
                      .join(", ")
                  : t("None")}
              </span>
            </p>
            <p className="trace-state-text">
              <strong>{t("Target Attributes:")} </strong>
              <span>
                {trace.query_state.target_attributes.length > 0
                  ? trace.query_state.target_attributes.join(", ")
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
              {uncertaintyEntries.length > 0 ? (
                <div className="trace-kv-chips tabular-nums">
                  {uncertaintyEntries.map(([attr, val]) => (
                    <span key={attr} className="trace-kv-chip">
                      {`${attr}: ${Number(val).toFixed(2)}`}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="trace-empty-inline">{t("None")}</span>
              )}
            </div>
          </div>

          <div className="trace-state-box">
            <h4 className="trace-state-heading">{t("Catalog and Evidence State (S_E)")}</h4>
            <div className="trace-kv-block">
              <span className="trace-kv-heading">{t("Completeness (Comp_meta):")}</span>
              {completenessEntries.length > 0 ? (
                <div className="trace-kv-chips tabular-nums">
                  {completenessEntries.map(([attr, val]) => (
                    <span key={attr} className="trace-kv-chip">
                      {`${attr}: ${(Number(val) * 100).toFixed(0)}%`}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="trace-empty-inline">{t("No target attribute coverage")}</span>
              )}
            </div>

            <div className="trace-kv-block">
              <span className="trace-kv-heading">{t("Normalized Entropy:")}</span>
              {entropyEntries.length > 0 ? (
                <div className="trace-kv-chips tabular-nums">
                  {entropyEntries.map(([attr, val]) => (
                    <span key={attr} className="trace-kv-chip">
                      {`${attr}: ${Number(val).toFixed(2)}`}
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
            <h4 className="trace-state-heading">{t("Decision Rationale and Limitations")}</h4>
            {decision.rationale.length > 0 && (
              <ul className="advisory-bullet-list">
                {decision.rationale.map((item, idx) => (
                  <li key={`r-${idx}`}>{item}</li>
                ))}
              </ul>
            )}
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

      <div className="trace-section" data-testid="advisory-conflicts-panel">
        <div className="trace-section-header">
          <h3 className="trace-section-title">{t("Conflict Evaluator Signals")}</h3>
          <span className="trace-count-pill tabular-nums">
            {`${conflicts.length} ${t("conflict(s)")}`}
          </span>
        </div>

        {conflicts.length === 0 ? (
          <p className="trace-empty-copy">
            {t("No conflicts detected between catalog specifications and buyer review evidence.")}
          </p>
        ) : (
          <div className="trace-cards-list">
            {conflicts.map((conflict, idx) => (
              <div key={`${conflict.kind}-${conflict.attribute}-${idx}`} className="conflict-card">
                <div className="conflict-card-head">
                  <span className="sentiment-pill sentiment-pill--conflict">
                    {`${conflict.kind} | ${conflict.attribute}`}
                  </span>
                  <span className="trace-meta-small tabular-nums">
                    {`${t("Confidence")}: ${(conflict.confidence * 100).toFixed(0)}%`}
                  </span>
                </div>
                <p className="conflict-summary">{conflict.summary}</p>
                {conflict.parent_asin && (
                  <div className="conflict-card-footer">
                    <span className="trace-meta-small">{`${t("Product")}: ${conflict.parent_asin}`}</span>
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

      <div className="trace-section" data-testid="advisory-evidence-panel">
        <div className="trace-section-header">
          <h3 className="trace-section-title">{t("Grounded Evidence and Citations")}</h3>
          <span className="trace-count-pill tabular-nums">
            {`${evidenceItems.length} ${t("record(s)")}`}
          </span>
        </div>

        {evidenceItems.length === 0 ? (
          <p className="trace-empty-copy">
            {t("No specification quotes or ABSA review evidence records were emitted for this turn.")}
          </p>
        ) : (
          <div className="trace-cards-list">
            {evidenceItems.slice(evidenceStart, evidenceEnd).map((item) => (
              <div key={item.key} className="evidence-card">
                <div className="evidence-card-head">
                  <span className="evidence-attr-label">
                    {`${item.label} (${item.kind})`}
                  </span>
                  <div className="evidence-pills">
                    {item.sentiment && (
                      <span className={`sentiment-pill ${sentimentToneClass(item.sentiment)}`}>
                        {t(item.sentiment)}
                      </span>
                    )}
                    <span className="trace-meta-small">{item.source}</span>
                  </div>
                </div>

                <p className="evidence-text">{item.text}</p>

                <div className="evidence-card-footer">
                  <span className="trace-meta-small tabular-nums">
                    {[
                      item.parentAsin ? `Parent ASIN: ${item.parentAsin}` : null,
                      item.asin ? `Variant ASIN: ${item.asin}` : null,
                      item.aspectSpan ? `Aspect: ${item.aspectSpan}` : null,
                      item.rating !== null ? `Rating: ${item.rating}` : null,
                    ]
                      .filter(Boolean)
                      .join(" | ") || t("Catalog evidence record")}
                  </span>
                  {item.parentAsin && (
                    <div className="evidence-card-actions">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => onSelectProduct(item.parentAsin!)}
                      >
                        {t("Inspect Product")}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {evidenceItems.length > EVIDENCE_PAGE_SIZE && (
          <div className="evidence-pagination" role="group" aria-label={t("Evidence pages")}>
            <span className="pane-meta" aria-live="polite">
              {`${t("Evidence")} ${evidenceStart + 1}–${evidenceEnd} / ${evidenceItems.length}`}
            </span>
            <Button type="button" size="sm" variant="secondary" disabled={evidencePage === 0}
              onClick={() => setEvidenceCursor({ turn: activeTurn, page: evidencePage - 1 })}>
              {t("Previous Evidence")}
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={evidenceEnd === evidenceItems.length}
              onClick={() => setEvidenceCursor({ turn: activeTurn, page: evidencePage + 1 })}>
              {t("Next Evidence")}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
};
