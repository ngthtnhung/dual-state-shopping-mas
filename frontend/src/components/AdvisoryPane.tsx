import { useLocale } from "../i18n";
import React, { useEffect, useRef, useState } from "react";
import type {
  DecisionAction,
  RecommendationDTO,
  SessionDTO,
  TurnDTO,
} from "../api/types";
import { SafeMarkdown } from "./SafeMarkdown";
import { Button } from "./ui/Button";

export interface AdvisoryPaneProps {
  compact?: boolean;
  session: SessionDTO | null;
  submitting: boolean;
  switchingModel: boolean;
  advisoryError: string | null;
  onSubmitQuery: (message: string, clarificationAttribute?: string | null, newRequest?: boolean) => Promise<boolean>;
  onResetSession: () => void;
  onSelectProduct: (parentAsin: string) => void;
}

interface StarterPrompt {
  id: string;
  label: string;
  prompt: string;
  promptVi: string;
}

export const STARTER_PROMPTS: StarterPrompt[] = [
  {
    id: "recommend",
    label: "Student 16GB Laptop",
    prompt: "Recommend a student laptop with 16GB RAM and 512GB SSD under $900",
    promptVi: "Gợi ý laptop cho sinh viên có 16GB RAM và 512GB SSD dưới 900 USD",
  },
  {
    id: "clarify",
    label: "Vague School Laptop",
    prompt: "Find me a good lightweight laptop for school",
    promptVi: "Tìm giúp tôi một chiếc laptop tốt, nhẹ để đi học",
  },
  {
    id: "evidence",
    label: "MacBook Battery Check",
    prompt: "Apple MacBook Pro MXK62LL battery experience",
    promptVi: "Kiểm tra trải nghiệm pin của Apple MacBook Pro MXK62LL",
  },
  {
    id: "abstain",
    label: "Impossible 256GB RAM",
    prompt: "256GB RAM laptop under $50",
    promptVi: "Tìm laptop có 256GB RAM dưới 50 USD",
  },
];

function formatDecisionLabel(action: DecisionAction): string {
  switch (action) {
    case "ASK_CLARIFICATION":
      return "Clarification Needed (ASK_CLARIFICATION)";
    case "ACTIVATE_EVIDENCE_AGENTS":
      return "Evidence Activated (ACTIVATE_EVIDENCE_AGENTS)";
    case "RECOMMEND":
      return "Recommendation Ready (RECOMMEND)";
    case "ABSTAIN_DISCLOSE":
      return "Abstain and Disclose (ABSTAIN_DISCLOSE)";
    default:
      return String(action);
  }
}

function formatDecisionToneClass(action: DecisionAction): string {
  switch (action) {
    case "ASK_CLARIFICATION":
      return "decision-badge--clarify";
    case "ACTIVATE_EVIDENCE_AGENTS":
      return "decision-badge--evidence";
    case "RECOMMEND":
      return "decision-badge--recommend";
    case "ABSTAIN_DISCLOSE":
      return "decision-badge--abstain";
    default:
      return "";
  }
}

function formatPrice(price: number | null | undefined): string {
  if (typeof price === "number" && Number.isFinite(price)) {
    return `$${price.toFixed(2)}`;
  }
  return "Price unavailable";
}

function formatRating(rating: number | null | undefined): string {
  if (typeof rating === "number" && Number.isFinite(rating)) {
    return `${rating.toFixed(1)} / 5`;
  }
  return "Unrated";
}

export function formatClarificationOption(option: string, language: string): string {
  if (language !== "vi") return option;
  return option
    .replace(/^under (\d+(?:[.,]\d+)?) pounds?$/i, "Dưới $1 lb")
    .replace(/^under \$(\d+(?:[.,]\d+)*)$/i, "Dưới $1 USD")
    .replace(/^at least (\d+(?:[.,]\d+)?) hours? battery life$/i, "Pin từ $1 giờ");
}

const RecommendationCard: React.FC<{
  rec: RecommendationDTO;
  onSelectProduct: (parentAsin: string) => void;
}> = ({ rec, onSelectProduct }) => {
  const { t } = useLocale();

  return (
    <div className="advisory-rec-card" data-testid={`advisory-rec-card-${rec.parent_asin}`}>
      <div className="advisory-rec-head">
        <div className="advisory-rec-title-wrap">
          {rec.primary_image && <img className="advisory-rec-image" src={rec.primary_image}
            alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} />}
          <h4 className="advisory-rec-title" title={rec.title}>{rec.title}</h4>
          <p className="advisory-rec-meta tabular-nums">
            {`${rec.store || t("Unknown Seller")} | ${t("Rating")}: ${t(formatRating(rec.average_rating))}`}
          </p>
        </div>
        <span className="advisory-rec-price tabular-nums">{t(formatPrice(rec.price))}</span>
      </div>

      <div className="advisory-rec-footer">
        <div className="advisory-rec-badges">
          {rec.conflict_disclosure_required && (
            <span className="sentiment-pill sentiment-pill--conflict">
              {t("Conflict disclosure required")}
            </span>
          )}
        </div>
        <div className="advisory-rec-actions">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid={`recommend-inspect-${rec.parent_asin}`}
            onClick={() => onSelectProduct(rec.parent_asin)}
          >
            {t("Inspect Details")}
          </Button>
        </div>
      </div>
    </div>
  );
};

export const AdvisoryPane: React.FC<AdvisoryPaneProps> = ({
  compact = false,
  session,
  submitting,
  switchingModel,
  advisoryError,
  onSubmitQuery,
  onResetSession,
  onSelectProduct,
}) => {
  const { t, language } = useLocale();
  const [draftText, setDraftText] = useState<string>("");
  const [validationError, setValidationError] = useState(false);
  const transcript = useRef<HTMLDivElement>(null);

  const turns: TurnDTO[] = session?.turns ?? [];
  const busy = submitting || switchingModel;
  useEffect(() => {
    const list = transcript.current;
    if (list) list.scrollTop = list.lastElementChild instanceof HTMLElement
      ? list.lastElementChild.offsetTop : list.scrollHeight;
  }, [compact, turns.length]);

  const submitMessage = async (
    rawMessage: string,
    clarificationAttribute: string | null = null,
    clearInputOnSuccess = false,
    newRequest = false,
  ) => {
    const trimmed = rawMessage.trim();
    if (!trimmed) {
      setValidationError(true);
      return;
    }
    setValidationError(false);
    const ok = await onSubmitQuery(trimmed, clarificationAttribute, newRequest);
    if (ok && clearInputOnSuccess) {
      setDraftText("");
    }
  };

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    void submitMessage(draftText, null, true);
  };

  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (!busy) {
        void submitMessage(draftText, null, true);
      }
    }
  };

  const handleResetClick = () => {
    setDraftText("");
    setValidationError(false);
    onResetSession();
  };

  const displayError = validationError ? t("Please enter a laptop query before sending.") : advisoryError;

  return (
    <section id="advisory" className="pane advisory-pane" aria-label={t("Multi-Agent Advisory Console")}>
      <div className="pane-header">
        <div className="advisory-header-title-group">
          <h2 className="pane-title">{compact ? t("Shopping assistant") : t("Multi-Agent Advisory Console")}</h2>
        </div>
        <div className="advisory-header-actions">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="advisory-reset-btn"
            disabled={busy}
            onClick={handleResetClick}
          >
            {t("Reset Session")}
          </Button>
        </div>
      </div>

      {turns.length === 0 && (
        <div className="advisory-starter-card">
          <h3 className="advisory-starter-title">{compact ? t("How can I help?") : t("Quick Showcase Prompts")}</h3>
          <p className="advisory-starter-copy">
            {compact ? t("Tell us what you need or try one of these sample questions.") : t("Try a sample question to explore how the advisor responds.")}
          </p>
          <div className="advisory-starter-grid">
            {(compact ? STARTER_PROMPTS.filter((sample) => sample.id === "clarify" || sample.id === "recommend") : STARTER_PROMPTS).map((sample) => (
              <Button
                key={sample.id}
                type="button"
                variant="ghost"
                size="sm"
                fullWidth
                disabled={busy}
                onClick={() =>
                  void submitMessage(
                    language === "vi" ? sample.promptVi : sample.prompt,
                    null,
                    false,
                    true,
                  )
                }
              >
                {t(sample.label)}
              </Button>
            ))}
          </div>
        </div>
      )}

      {turns.length > 0 && (
        <div ref={transcript} className="advisory-turns-list" data-testid="advisory-turns-list"
          role="log" aria-label={t("Conversation")}>
          {turns.map((turn, idx) => {
            const isLatest = idx === turns.length - 1;
            const displayTurnNumber = turn.turn_index >= 1 ? turn.turn_index : idx + 1;
            const clarification = turn.decision.clarification;
            const nlg = turn.assistant_response;
            const isClarification = turn.decision.action === "ASK_CLARIFICATION" && clarification !== null;

            return (
              <article key={turn.turn_index} className="advisory-turn-card">
                <div className="advisory-turn-header">
                  <span className="advisory-turn-index tabular-nums">
                    {`${t("Turn")} ${displayTurnNumber}`}
                  </span>
                  <span
                    data-testid={isLatest ? "advisory-decision-badge" : undefined}
                    className={`decision-badge ${formatDecisionToneClass(turn.decision.action)}`}
                  >
                    {language === "vi"
                      ? `${t(turn.decision.action)}${compact ? "" : ` (${turn.decision.action})`}`
                      : compact ? formatDecisionLabel(turn.decision.action).split(" (")[0]
                        : formatDecisionLabel(turn.decision.action)}
                  </span>
                </div>

                <div className="advisory-user-bubble">
                  <div className="advisory-bubble-label">{t("User Query")}</div>
                  <p className="advisory-msg-text">{formatClarificationOption(turn.user_message, language)}</p>
                </div>

                <div className="assistant-reply">
                  <div className="advisory-bubble-label">{t("Assistant Advisory")}</div>

                {!nlg.generated_by_llm && (
                  <details className="fallback-info">
                    <summary>{language === "vi" ? "Hệ thống dùng mẫu trả lời dự phòng" : "Using a template response"}</summary>
                    <p>{language === "vi"
                      ? "Hệ thống đã phân tích nhu cầu và dữ liệu sản phẩm. Chỉ phần diễn đạt được thay bằng mẫu có sẵn."
                      : "The system analyzed your request and the catalog. Only the wording switched to a template."}</p>
                    {nlg.fallback_reason && <small>{nlg.fallback_reason}</small>}
                  </details>
                )}
                {!isClarification && turn.decision.recommendations.length === 0 && (
                  <div className="advisory-assistant-bubble">
                    <SafeMarkdown className="advisory-assistant-text" text={nlg.text} />
                  </div>
                )}

                {isClarification && (
                    <div
                      className="clarification-box"
                      data-testid="advisory-clarification-box"
                    >
                      <div className="clarification-box-head">
                        <h4 className="clarification-title">{t("Clarification Required")}</h4>
                        {!compact && <span className="clarification-meta">
                          {`${t("Attributes")}: ${clarification.attributes.map(t).join(", ") || t("general")} | ${t("Probe-waste guard")}: ${
                            t(clarification.probe_waste_prevented ? "Protected" : "Standard")
                          }`}
                        </span>}
                      </div>
                      <p className="clarification-question">
                        {!turn.response_language && language === "vi" && clarification.attributes.length > 0
                          ? `${t("What is your preference for")} ${clarification.attributes.map(t).join(", ")}?`
                          : clarification.question}
                      </p>
                      {isLatest && clarification.options.length > 0 && (
                        <div className="clarification-chips">
                          {clarification.options.map((option) => (
                            <Button
                              key={option}
                              type="button"
                              variant="secondary"
                              size="sm"
                              fullWidth
                              disabled={busy}
                              onClick={() =>
                                void submitMessage(
                                  option,
                                  clarification.attributes[0] ?? null,
                                  false,
                                )
                              }
                            >
                              {formatClarificationOption(option, turn.response_language ?? language)}
                            </Button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                {turn.decision.action === "ACTIVATE_EVIDENCE_AGENTS" && (
                  <div className="advisory-action-note advisory-action-note--evidence">
                    {t("Evidence escalation active: specialized specification and buyer review ABSA agents inspected candidate details.")}
                  </div>
                )}

                {turn.decision.action === "ABSTAIN_DISCLOSE" && (
                  <div className="advisory-action-note advisory-action-note--abstain">
                    {t("Recommendation withheld. Review the decision rationale and evidence below.")}
                  </div>
                )}

                {turn.decision.recommendations.length > 0 && (
                  <div className="advisory-recs-section">
                    <h4 className="advisory-sub-heading">
                      {turn.decision.action === "RECOMMEND" ? t("Grounded Recommendations") : t("Candidates Examined")}
                      {` (${turn.decision.recommendations.length})`}
                    </h4>
                    <div className="advisory-recs-list">
                      {turn.decision.recommendations.map((rec) => (
                        <RecommendationCard
                          key={rec.parent_asin}
                          rec={rec}
                          onSelectProduct={onSelectProduct}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {compact && turn.trace.conflicts.length > 0 && (
                  <details className="chat-conflicts">
                    <summary>{t("Conflict Evaluator Signals")}</summary>
                    <ul className="advisory-bullet-list">
                      {turn.trace.conflicts.map((conflict, index) => <li key={index}>{conflict.summary}</li>)}
                    </ul>
                  </details>
                )}

                </div>
              </article>
            );
          })}
        </div>
      )}

      {displayError && (
        <div className="alert-banner" role="alert">
          {displayError}
        </div>
      )}

      <form className="advisory-composer" onSubmit={handleFormSubmit}>
        <label className="filter-label" htmlFor="advisory-input">
          {t("Advisory Query")}
        </label>
        <textarea
          id="advisory-input"
          data-testid="advisory-input"
          className="form-textarea"
          disabled={busy}
          value={draftText}
          onChange={(e) => {
            setDraftText(e.target.value);
            if (validationError) {
              setValidationError(false);
            }
          }}
          onKeyDown={handleTextareaKeyDown}
          placeholder={t("Describe what you need from a laptop.")}
        />
        <div className="advisory-composer-actions">
          <span className="pane-meta">
            {submitting
              ? t("Running Dual-Conditioned Adaptive Orchestrator...")
              : t("Press Ctrl+Enter or click Send Query")}
          </span>
          <Button
            type="submit"
            variant="primary"
            size="md"
            data-testid="advisory-send-btn"
            disabled={busy}
          >
            {submitting ? t("Analyzing...") : switchingModel ? t("Switching model...") : t("Send Query")}
          </Button>
        </div>
      </form>
    </section>
  );
};
