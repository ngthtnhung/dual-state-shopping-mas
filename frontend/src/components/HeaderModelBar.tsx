import { useLocale } from "../i18n";
import React from "react";
import type {
  ActiveModelDTO,
  HealthResponse,
  ModelDescriptorDTO,
  ModelsResponseDTO,
  SessionDTO,
} from "../api/types";
import { Button } from "./ui/Button";

export interface DraftModelSelection {
  provider: string;
  model: string;
  preset_id: string | null;
  label: string | null;
}

export interface HeaderModelBarProps {
  compact?: boolean;
  health: HealthResponse | null;
  healthError: string | null;
  modelsData: ModelsResponseDTO | null;
  modelsLoading: boolean;
  modelsError: string | null;
  draftModel: DraftModelSelection;
  session: SessionDTO | null;
  switching: boolean;
  advisoryBusy: boolean;
  switchError: string | null;
  onChangeProvider: (providerId: string) => void;
  onChangeModel: (selection: DraftModelSelection) => void;
  onSwitchModel: () => void;
}

export function encodeModelOptionValue(model: Pick<ModelDescriptorDTO, "id" | "preset_id">): string {
  return model.preset_id ? `${model.preset_id}::${model.id}` : model.id;
}

function buildHealthSummary(
  health: HealthResponse | null,
  healthError: string | null,
  t: (label: string) => string,
): {
  text: string;
  tone: "ok" | "degraded";
} {
  if (healthError) {
    return { text: t("Backend Offline"), tone: "degraded" };
  }
  if (!health) {
    return { text: t("Checking Backend..."), tone: "degraded" };
  }
  const catalogLabel = health.catalog_ready
    ? `${t("Catalog")}: ${health.catalog_count.toLocaleString()}`
    : t("Catalog: Loading");
  const reviewsLabel = t(health.reviews_ready ? "Reviews Ready" : "Reviews Loading");
  const ollamaLabel = t(health.ollama_reachable ? "Ollama Online" : "Ollama Offline");
  const tone = health.status === "ok" && health.catalog_ready && health.reviews_ready ? "ok" : "degraded";
  return {
    text: `${catalogLabel} | ${reviewsLabel} | ${ollamaLabel}`,
    tone,
  };
}

function isSameModel(
  a: Pick<ActiveModelDTO, "provider" | "model" | "preset_id">,
  b: Pick<DraftModelSelection, "provider" | "model" | "preset_id">,
): boolean {
  return (
    a.provider === b.provider &&
    a.model === b.model &&
    (a.preset_id ?? null) === (b.preset_id ?? null)
  );
}

export const HeaderModelBar: React.FC<HeaderModelBarProps> = ({
  compact = false,
  health,
  healthError,
  modelsData,
  modelsLoading,
  modelsError,
  draftModel,
  session,
  switching,
  advisoryBusy,
  switchError,
  onChangeProvider,
  onChangeModel,
  onSwitchModel,
}) => {
  const { t } = useLocale();
  const providers = modelsData?.providers ?? [];
  const activeProviderObj =
    providers.find((p) => p.id === draftModel.provider) ?? providers[0] ?? null;
  const providerModels = activeProviderObj?.models ?? [];

  const selectedDescriptor =
    providerModels.find(
      (m) =>
        m.id === draftModel.model &&
        (m.preset_id ?? null) === (draftModel.preset_id ?? null),
    ) ??
    providerModels.find((m) => m.id === draftModel.model) ??
    null;

  const selectedOptionValue = selectedDescriptor
    ? encodeModelOptionValue(selectedDescriptor)
    : draftModel.model
      ? draftModel.preset_id
        ? `${draftModel.preset_id}::${draftModel.model}`
        : draftModel.model
      : "";

  const healthBadge = buildHealthSummary(health, healthError, t);

  const displayedModel = session ? session.active_model : draftModel;
  const displayedName = displayedModel.label || displayedModel.model || t("No model selected");
  const hasPendingDraftChange = session ? !isSameModel(session.active_model, draftModel) : false;

  const selectedReady = selectedDescriptor ? selectedDescriptor.configured : Boolean(draftModel.model);
  const statusWarning =
    (activeProviderObj && !activeProviderObj.available) ||
    (selectedDescriptor && !selectedDescriptor.configured);

  let statusText = session
    ? `${t("Active")}: ${displayedName} (${displayedModel.provider}) | ${t("Session")} ${session.session_id.slice(0, 8)}`
    : `${t("Selected")}: ${displayedName} (${displayedModel.provider || t("unassigned")}) | ${t("Pre-session")}`;

  if (hasPendingDraftChange) {
    statusText += ` | ${t("Staged")}: ${draftModel.model}`;
  } else if (selectedDescriptor && !selectedDescriptor.configured) {
    statusText += ` | ${t(selectedDescriptor.requires_key ? "Key required" : "Unavailable")}`;
  } else if (selectedReady) {
    statusText += ` | ${t("Ready")}`;
  }

  const handleModelSelectChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const rawValue = event.target.value;
    const hit = providerModels.find((m) => encodeModelOptionValue(m) === rawValue);
    if (!hit) {
      return;
    }
    onChangeModel({
      provider: hit.provider,
      model: hit.id,
      preset_id: hit.preset_id ?? null,
      label: hit.label,
    });
  };

  const controlsBusy = switching || advisoryBusy || modelsLoading;
  const canSwitch = Boolean(draftModel.provider && draftModel.model) && !controlsBusy;

  return (
    <header className="header-bar">
      <div className="header-bar-top">
        {!compact && <div className="header-brand">
          <div className="header-subtitle-row">
            <span
              className={`health-pill ${
                healthBadge.tone === "ok" ? "health-pill--ok" : "health-pill--degraded"
              }`}
              data-testid="backend-health-pill"
            >
              {healthBadge.text}
            </span>
          </div>
        </div>}

        <div className="header-controls">
          <div className="header-field">
            <label className="header-field-label" htmlFor="model-provider-select">
              {t("AI Provider")}
            </label>
            <select
              id="model-provider-select"
              data-testid="model-provider-select"
              className="form-control"
              value={activeProviderObj?.id ?? draftModel.provider}
              disabled={controlsBusy || providers.length === 0}
              onChange={(e) => onChangeProvider(e.target.value)}
            >
              {providers.length === 0 ? (
                <option value="">{t("Loading providers...")}</option>
              ) : (
                providers.map((prov) => (
                  <option key={prov.id} value={prov.id}>
                    {prov.label}
                    {prov.available ? "" : ` (${t("Unavailable")})`}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="header-field">
            <label className="header-field-label" htmlFor="model-id-select">
              {t("AI Model")}
            </label>
            <select
              id="model-id-select"
              data-testid="model-id-select"
              className="form-control"
              value={selectedOptionValue}
              disabled={controlsBusy || providerModels.length === 0}
              onChange={handleModelSelectChange}
            >
              {providerModels.length === 0 ? (
                <option value="">{t("No models available")}</option>
              ) : (
                providerModels.map((m) => {
                  const optVal = encodeModelOptionValue(m);
                  const stateLabel = m.configured
                    ? t("Ready")
                    : m.requires_key
                      ? t("Key required")
                      : t("Unavailable");
                  const idSuffix = m.label.includes(m.id) ? "" : ` (${m.id})`;
                  return (
                    <option key={optVal} value={optVal}>
                      {`${m.label}${idSuffix} - ${stateLabel}`}
                    </option>
                  );
                })
              )}
            </select>
          </div>

          <div className="header-switch-wrap">
            <Button
              type="button"
              variant="primary"
              size="md"
              data-testid="model-switch-btn"
              disabled={!canSwitch}
              onClick={onSwitchModel}
            >
              {switching ? t("Switching...") : t("Switch Model")}
            </Button>
          </div>
        </div>
      </div>

      <div className="header-status-row">
        <span
          data-testid="model-status-badge"
          className={`status-badge${statusWarning ? " status-badge--warn" : ""}`}
        >
          {statusText}
        </span>
        {(switchError || modelsError || activeProviderObj?.error) && (
          <p className="header-inline-error" role="status">
            {switchError || modelsError || activeProviderObj?.error}
          </p>
        )}
      </div>
    </header>
  );
};
