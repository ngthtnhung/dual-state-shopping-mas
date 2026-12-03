import React, { useCallback, useEffect, useState } from "react";
import { ApiError, apiClient } from "./api/client";
import type { HealthResponse, ModelsResponseDTO, SessionDTO } from "./api/types";
import { AdvisoryPane } from "./components/AdvisoryPane";
import {
  HeaderModelBar,
  type DraftModelSelection,
} from "./components/HeaderModelBar";
import { ProductDetailModal } from "./components/ProductDetailModal";
import { StorefrontPane } from "./components/StorefrontPane";
import { TraceInspector } from "./components/TraceInspector";

function resolveInitialDraftModel(modelsData: ModelsResponseDTO): DraftModelSelection {
  const defaultProvider =
    modelsData.providers.find((p) => p.id === modelsData.default_provider) ??
    modelsData.providers[0] ??
    null;

  if (defaultProvider) {
    const exactMatch =
      defaultProvider.models.find(
        (m) => m.id === modelsData.default_model && m.preset_id === modelsData.default_preset_id,
      ) ??
      defaultProvider.models.find((m) => m.configured) ??
      defaultProvider.models[0] ??
      null;

    if (exactMatch) {
      return {
        provider: exactMatch.provider,
        model: exactMatch.id,
        preset_id: exactMatch.preset_id ?? null,
        label: exactMatch.label,
      };
    }

    return {
      provider: defaultProvider.id,
      model: modelsData.default_model,
      preset_id: modelsData.default_preset_id,
      label: modelsData.default_model,
    };
  }

  return {
    provider: modelsData.default_provider,
    model: modelsData.default_model,
    preset_id: modelsData.default_preset_id,
    label: modelsData.default_model,
  };
}

export const App: React.FC = () => {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [modelsData, setModelsData] = useState<ModelsResponseDTO | null>(null);
  const [modelsLoading, setModelsLoading] = useState<boolean>(true);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const [draftModel, setDraftModel] = useState<DraftModelSelection>({
    provider: "ollama",
    model: "",
    preset_id: null,
    label: null,
  });

  const [session, setSession] = useState<SessionDTO | null>(null);
  const [switching, setSwitching] = useState<boolean>(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [submittingAdvisory, setSubmittingAdvisory] = useState<boolean>(false);
  const [advisoryError, setAdvisoryError] = useState<string | null>(null);
  const [selectedTurnIndex, setSelectedTurnIndex] = useState<number>(0);
  const [selectedAsin, setSelectedAsin] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    apiClient
      .getHealth({ signal: controller.signal })
      .then((res) => {
        setHealth(res);
        setHealthError(null);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        setHealthError(err instanceof Error ? err.message : "Health check failed");
      });

    setModelsLoading(true);
    apiClient
      .getModels({ signal: controller.signal })
      .then((res) => {
        setModelsData(res);
        setDraftModel(resolveInitialDraftModel(res));
        setModelsError(null);
        setModelsLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        setModelsError(err instanceof Error ? err.message : "Failed to load AI models");
        setModelsLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, []);

  const handleChangeProvider = useCallback(
    (providerId: string) => {
      setSwitchError(null);
      const providerObj = modelsData?.providers.find((p) => p.id === providerId) ?? null;
      const nextModel =
        providerObj?.models.find((m) => m.configured) ??
        providerObj?.models[0] ??
        null;

      if (nextModel) {
        setDraftModel({
          provider: nextModel.provider,
          model: nextModel.id,
          preset_id: nextModel.preset_id ?? null,
          label: nextModel.label,
        });
      } else {
        setDraftModel({
          provider: providerId,
          model: "",
          preset_id: null,
          label: null,
        });
      }
    },
    [modelsData],
  );

  const handleChangeModel = useCallback((selection: DraftModelSelection) => {
    setSwitchError(null);
    setDraftModel(selection);
  }, []);

  const handleSwitchModel = useCallback(async () => {
    if (!draftModel.provider || !draftModel.model) {
      return;
    }
    setSwitching(true);
    setSwitchError(null);

    try {
      if (session === null) {
        const created = await apiClient.createSession({
          provider: draftModel.provider,
          model: draftModel.model,
          preset_id: draftModel.preset_id,
        });
        setSession(created);
        setDraftModel({
          provider: created.active_model.provider,
          model: created.active_model.model,
          preset_id: created.active_model.preset_id ?? null,
          label: created.active_model.label ?? created.active_model.model,
        });
      } else {
        const switched = await apiClient.switchSessionModel(session.session_id, {
          provider: draftModel.provider,
          model: draftModel.model,
          preset_id: draftModel.preset_id,
        });
        setSession((prev) =>
          prev
            ? {
                ...prev,
                active_model: switched.active_model,
              }
            : prev,
        );
        setDraftModel({
          provider: switched.active_model.provider,
          model: switched.active_model.model,
          preset_id: switched.active_model.preset_id ?? null,
          label: switched.active_model.label ?? switched.active_model.model,
        });
      }
    } catch (err: unknown) {
      const msg =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Unable to switch AI model.";
      setSwitchError(msg);
    } finally {
      setSwitching(false);
    }
  }, [draftModel, session]);

  const handleSubmitAdvisoryQuery = useCallback(
    async (message: string, clarificationAttribute: string | null = null): Promise<boolean> => {
      setSubmittingAdvisory(true);
      setAdvisoryError(null);

      try {
        let targetSession = session;
        if (!targetSession) {
          targetSession = await apiClient.createSession({
            provider: draftModel.provider || null,
            model: draftModel.model || null,
            preset_id: draftModel.preset_id,
          });
        }

        const turn = await apiClient.postTurn(targetSession.session_id, {
          message,
          clarification_attribute: clarificationAttribute,
        });

        setSession((prev) => {
          const base = prev ?? targetSession!;
          return {
            ...base,
            active_model: turn.active_model,
            turns: [...base.turns, turn],
          };
        });
        setSelectedTurnIndex(turn.turn_index);
        return true;
      } catch (err: unknown) {
        const msg =
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Advisory request failed.";
        setAdvisoryError(msg);
        return false;
      } finally {
        setSubmittingAdvisory(false);
      }
    },
    [draftModel, session],
  );

  const handleResetSession = useCallback(() => {
    setSession(null);
    setAdvisoryError(null);
    setSwitchError(null);
    setSelectedTurnIndex(0);
  }, []);

  return (
    <div className="app-shell">
      <HeaderModelBar
        health={health}
        healthError={healthError}
        modelsData={modelsData}
        modelsLoading={modelsLoading}
        modelsError={modelsError}
        draftModel={draftModel}
        session={session}
        switching={switching}
        advisoryBusy={submittingAdvisory}
        switchError={switchError}
        onChangeProvider={handleChangeProvider}
        onChangeModel={handleChangeModel}
        onSwitchModel={handleSwitchModel}
      />

      <main className="workspace">
        <StorefrontPane onSelectProduct={setSelectedAsin} />

        <div className="advisory-column">
          <AdvisoryPane
            session={session}
            draftModel={draftModel}
            submitting={submittingAdvisory}
            switchingModel={switching}
            advisoryError={advisoryError}
            onSubmitQuery={handleSubmitAdvisoryQuery}
            onResetSession={handleResetSession}
            onSelectProduct={setSelectedAsin}
          />

          <TraceInspector
            turns={session?.turns ?? []}
            selectedTurnIndex={selectedTurnIndex}
            onSelectTurn={setSelectedTurnIndex}
            onSelectProduct={setSelectedAsin}
          />
        </div>
      </main>

      <ProductDetailModal
        parentAsin={selectedAsin}
        onClose={() => setSelectedAsin(null)}
      />
    </div>
  );
};

export default App;
