import { useLocale } from "../i18n";
import React from "react";
import type {
  HealthResponse,
  ModelDescriptorDTO,
  ModelsResponseDTO,
} from "../api/types";

export interface DraftModelSelection {
  provider: string;
  model: string;
  preset_id: string | null;
  label: string | null;
}

export interface HeaderModelBarProps {
  health: HealthResponse | null;
  healthError: string | null;
  modelsData: ModelsResponseDTO | null;
  modelsLoading: boolean;
  modelsError: string | null;
  draftModel: DraftModelSelection;
  switching: boolean;
  advisoryBusy: boolean;
  switchError: string | null;
  onChangeModel: (selection: DraftModelSelection) => void;
}

export function encodeModelOptionValue(model: Pick<ModelDescriptorDTO, "id" | "preset_id">): string {
  return model.preset_id ? `${model.preset_id}::${model.id}` : model.id;
}

export const HeaderModelBar: React.FC<HeaderModelBarProps> = ({
  health,
  healthError,
  modelsData,
  modelsLoading,
  modelsError,
  draftModel,
  switching,
  advisoryBusy,
  switchError,
  onChangeModel,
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

  const warning = switchError || modelsError || activeProviderObj?.error ||
    (healthError ? t("Backend Offline") :
      health && !health.catalog_ready ? t("Catalog: Loading") :
      health && !health.reviews_ready ? t("Reviews Loading") :
      health && draftModel.provider === "ollama" && !health.ollama_reachable ? t("Ollama Offline") : null);

  const selectModel = (hit?: ModelDescriptorDTO) => {
    if (!hit?.configured) return;
    onChangeModel({ provider: hit.provider, model: hit.id, preset_id: hit.preset_id, label: hit.label });
  };

  const controlsBusy = switching || advisoryBusy || modelsLoading;

  return (
    <header className="header-bar">
      <div className="header-bar-top">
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
              onChange={(e) => selectModel(providers.find(p => p.id === e.target.value)?.models.find(m => m.configured))}
            >
              {providers.length === 0 ? (
                <option value="">{t("Loading providers...")}</option>
              ) : (
                providers.map((prov) => (
                  <option key={prov.id} value={prov.id} disabled={!prov.available || !prov.models.some(m => m.configured)}>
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
              onChange={(e) => selectModel(providerModels.find(m => encodeModelOptionValue(m) === e.target.value))}
            >
              {providerModels.length === 0 ? (
                <option value="">{t("No models available")}</option>
              ) : (
                providerModels.map((m) => {
                  const optVal = encodeModelOptionValue(m);
                  const stateLabel = m.configured
                    ? ""
                    : m.requires_key
                      ? t("Key required")
                      : t("Unavailable");
                  const idSuffix = m.label.includes(m.id) ? "" : ` (${m.id})`;
                  return (
                    <option key={optVal} value={optVal} disabled={!m.configured}>
                      {`${m.label}${idSuffix}${stateLabel ? " - " + stateLabel : ""}`}
                    </option>
                  );
                })
              )}
            </select>
          </div>
        </div>
      </div>
      {warning && <p className="header-inline-error" role="status">{warning}</p>}
    </header>
  );
};
