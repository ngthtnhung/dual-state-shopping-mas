import { useCallback, useEffect, useRef, useState } from "react";
import { recoverSession, rememberSession, savedSessionId } from "./api/sessionRecovery";
import { ApiError, apiClient } from "./api/client";
import type { ActiveModelDTO, HealthResponse, ModelsResponseDTO, SessionDTO } from "./api/types";
import type { DraftModelSelection } from "./components/HeaderModelBar";
import { useLocale } from "./i18n";

// Only bound the read used to resume a session. A model turn can take much longer.
const RESTORE_TIMEOUT_MS = 15_000;

function hasModelChanged(
  active: Pick<ActiveModelDTO, "provider" | "model" | "preset_id">,
  draft: Pick<DraftModelSelection, "provider" | "model" | "preset_id">,
): boolean {
  return (
    active.provider !== draft.provider ||
    active.model !== draft.model ||
    (active.preset_id ?? null) !== (draft.preset_id ?? null)
  );
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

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

export function useAdvisorySession() {
  const { language, t } = useLocale();
  const advisoryAbortRef = useRef<AbortController | null>(null);
  const switchAbortRef = useRef<AbortController | null>(null);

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
  const [restoreId, setRestoreId] = useState(savedSessionId);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const restoring = restoreId !== null;
  const [switching, setSwitching] = useState<boolean>(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [submittingAdvisory, setSubmittingAdvisory] = useState<boolean>(false);
  const [advisoryError, setAdvisoryError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    apiClient
      .getHealth({ signal: controller.signal })
      .then((res) => {
        setHealth(res);
        setHealthError(null);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) {
          return;
        }
        setHealthError(err instanceof Error ? err.message : t("Health check failed"));
      });

    setModelsLoading(true);
    apiClient
      .getModels({ signal: controller.signal })
      .then((res) => {
        setModelsData(res);
        setDraftModel((prev) => (prev.model ? prev : resolveInitialDraftModel(res)));
        setModelsError(null);
        setModelsLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) {
          return;
        }
        setModelsError(err instanceof Error ? err.message : t("Failed to load AI models"));
        setModelsLoading(false);
      });

    return () => {
      controller.abort();
      advisoryAbortRef.current?.abort();
      switchAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!restoreId || restoreFailed) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = window.setTimeout(() => {
      controller.abort();
      setRestoreFailed(true);
    }, RESTORE_TIMEOUT_MS);
    void recoverSession(() => apiClient.getSession(restoreId, { signal }), signal).then((result) => {
      window.clearTimeout(timeout);
      if (signal.aborted || result.status === "cancelled") return;
      if (result.status === "unavailable") {
        setRestoreFailed(true);
        return;
      }
      if (result.status === "restored") {
        setSession(result.session);
        setDraftModel(result.session.active_model);
      } else {
        rememberSession(null);
      }
      setRestoreId(null);
    });
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [restoreId, restoreFailed]);

  useEffect(() => {
    if (session?.session_id) rememberSession(session.session_id);
  }, [session?.session_id]);

  const expireSession = useCallback(() => {
    rememberSession(null);
    setSession(null);
    setAdvisoryError(t("Your session expired. Send your question again to start a new chat."));
  }, [t]);

  const handleChangeModel = useCallback(async (selection: DraftModelSelection) => {
    if (restoring || switchAbortRef.current || advisoryAbortRef.current) return;
    if (session && !hasModelChanged(session.active_model, selection)) return;
    const controller = new AbortController();
    switchAbortRef.current = controller;
    setSwitching(true);
    setSwitchError(null);
    setDraftModel(selection);
    const { provider, model, preset_id } = selection;
    const request = { provider, model, preset_id };
    const options = { signal: controller.signal };
    try {
      let result: SessionDTO;
      if (session) {
        const { active_model } = await apiClient.switchSessionModel(session.session_id, request, options);
        result = { ...session, active_model };
      } else {
        result = await apiClient.createSession(request, options);
      }
      if (controller.signal.aborted) return;
      setSession(result);
      setDraftModel(result.active_model);
    } catch (err) {
      if (controller.signal.aborted) return;
      setDraftModel(draftModel);
      if (session && err instanceof ApiError && err.status === 404) {
        expireSession();
        return;
      }
      setSwitchError(err instanceof Error ? err.message : t("Unable to switch AI model."));
    } finally {
      if (switchAbortRef.current === controller) {
        switchAbortRef.current = null;
        setSwitching(false);
      }
    }
  }, [draftModel, session, t, restoring, expireSession]);

  const handleSubmitAdvisoryQuery = useCallback(
    async (message: string, clarificationAttribute: string | null = null, newRequest = false): Promise<boolean> => {
      if (restoring || switchAbortRef.current || advisoryAbortRef.current) return false;
      const controller = new AbortController();
      advisoryAbortRef.current = controller;
      setSubmittingAdvisory(true);
      setAdvisoryError(null);

      let targetSession = session;
      try {
        if (!targetSession) {
          targetSession = await apiClient.createSession(
            {
              provider: draftModel.provider || null,
              model: draftModel.model || null,
              preset_id: draftModel.preset_id,
            },
            { signal: controller.signal },
          );
          if (controller.signal.aborted) return false;
          // Keep the new session if the first turn fails and the shopper retries.
          setSession(targetSession);
        }

        const pendingDraftOverride =
          Boolean(draftModel.provider && draftModel.model) &&
          hasModelChanged(targetSession.active_model, draftModel);

        const turn = await apiClient.postTurn(
          targetSession.session_id,
          {
            message,
            clarification_attribute: clarificationAttribute,
            response_language: language,
            new_request: newRequest,
            ...(pendingDraftOverride
              ? {
                  provider: draftModel.provider,
                  model: draftModel.model,
                  preset_id: draftModel.preset_id,
                }
              : {}),
          },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return false;

        setSession({
          ...targetSession,
          active_model: turn.active_model,
          turns: [...targetSession.turns, turn],
        });
        setDraftModel(turn.active_model);
        return true;
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortError(err)) return false;
        if (err instanceof ApiError && err.status === 404 && targetSession) {
          expireSession();
        } else {
          setAdvisoryError(err instanceof Error ? err.message : t("Advisory request failed."));
        }
        return false;
      } finally {
        if (advisoryAbortRef.current === controller) {
          advisoryAbortRef.current = null;
          setSubmittingAdvisory(false);
        }
      }
    },
    [draftModel, session, language, t, restoring, expireSession],
  );

  const handleResetSession = useCallback(() => {
    advisoryAbortRef.current?.abort();
    advisoryAbortRef.current = null;
    switchAbortRef.current?.abort();
    switchAbortRef.current = null;
    setSubmittingAdvisory(false);
    setSwitching(false);
    const activeSessionId = session?.session_id;
    setRestoreId(null);
    setRestoreFailed(false);
    rememberSession(null);
    setSession(null);
    setAdvisoryError(null);
    setSwitchError(null);
    if (activeSessionId) {
      void apiClient.deleteSession(activeSessionId).catch(() => {});
    }
  }, [session?.session_id]);

  const retryRestore = () => setRestoreFailed(false);

  return {
    health, healthError, modelsData, modelsLoading, modelsError, draftModel,
    session, restoring, restoreFailed, switching, switchError, submittingAdvisory,
    advisoryError, handleChangeModel, handleSubmitAdvisoryQuery, handleResetSession,
    retryRestore,
  };
}
