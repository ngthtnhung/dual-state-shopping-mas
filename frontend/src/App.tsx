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
import { LanguageContext, useLocale, type Language } from "./i18n";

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

const Workspace: React.FC<{ setLanguage: (language: Language) => void }> = ({ setLanguage }) => {
  const { t, language } = useLocale();
  const [showcase, setShowcase] = useState(() => window.location.pathname === "/showcase");
  const [storeVisited, setStoreVisited] = useState(!showcase);
  const [chatOpen, setChatOpen] = useState(false);
  const chatLauncher = React.useRef<HTMLButtonElement>(null);
  const chatClose = React.useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const syncRoute = () => setShowcase(window.location.pathname === "/showcase");
    window.addEventListener("popstate", syncRoute);
    return () => window.removeEventListener("popstate", syncRoute);
  }, []);

  useEffect(() => {
    if (chatOpen && !showcase) chatClose.current?.focus();
  }, [chatOpen, showcase]);

  useEffect(() => {
    if (!showcase) setStoreVisited(true);
  }, [showcase]);

  const navigate = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const path = event.currentTarget.pathname;
    if (window.location.pathname !== path) window.history.pushState(null, "", path);
    setShowcase(path === "/showcase");
    window.scrollTo(0, 0);
  };

  const closeChat = () => {
    setChatOpen(false);
    requestAnimationFrame(() => chatLauncher.current?.focus());
  };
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
    async (message: string, clarificationAttribute: string | null = null, newRequest = false): Promise<boolean> => {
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
          response_language: language,
          new_request: newRequest,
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
    [draftModel, session, language],
  );

  const handleResetSession = useCallback(() => {
    setSession(null);
    setAdvisoryError(null);
    setSwitchError(null);
    setSelectedTurnIndex(0);
  }, []);

  return (
    <div className={showcase ? "app-shell" : "app-shell app-shell--store"}>
      <header className="site-header">
        <div className="site-header-inner">
          <a className="site-brand" href="/" onClick={navigate}>Laptop Advisory</a>
          <nav className="site-nav" aria-label={t("Main navigation")}>
            <a href="/" onClick={navigate} aria-current={!showcase ? "page" : undefined}>{t("Store")}</a>
            <a href="/showcase" onClick={navigate} aria-current={showcase ? "page" : undefined}>{t("Showcase")}</a>
          </nav>
          <select aria-label={t("Language")} className="form-control language-select"
            value={language} onChange={(event) => setLanguage(event.target.value as Language)}>
            <option value="en" lang="en">English</option>
            <option value="vi" lang="vi">Tiếng Việt</option>
          </select>
        </div>
      </header>

      <main className={showcase ? "site-content site-content--showcase" : "site-content"}>
        {showcase && <div className="showcase-intro">
          <h1>{t("Laptop Advisory Showcase")}</h1>
          <p>{t("Browse laptops and inspect the evidence behind each recommendation.")}</p>
        </div>}
        <div className="store-page" hidden={showcase}>
          <div className="store-intro">
            <h1>{t("Find the right laptop for you")}</h1>
            <p>{t("Browse laptops by budget and specs, or ask our shopping assistant for help.")}</p>
          </div>
          {storeVisited && <StorefrontPane onSelectProduct={setSelectedAsin} />}
        </div>

        <div className={showcase ? "showcase-layout" : "shopping-chat"} id="shopping-chat"
          hidden={!showcase && !chatOpen}
          onKeyDown={(event) => {
            if (!showcase && !selectedAsin && event.key === "Escape") {
              event.stopPropagation();
              closeChat();
            }
          }}>
          {!showcase && (
            <div className="chat-toolbar">
              <a href="/showcase" onClick={navigate}>{t("See how the assistant works")}</a>
              <button ref={chatClose} type="button" className="ui-btn ui-btn--sm ui-btn--secondary"
                onClick={closeChat}>{t("Close")}</button>
            </div>
          )}
          <details className="model-disclosure" open={showcase} key={String(showcase)}>
            <summary>{t("AI settings")}</summary>
            <HeaderModelBar
              compact={!showcase}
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
          </details>
          <AdvisoryPane
            compact={!showcase}
            session={session}
            draftModel={draftModel}
            submitting={submittingAdvisory}
            switchingModel={switching}
            advisoryError={advisoryError}
            onSubmitQuery={handleSubmitAdvisoryQuery}
            onResetSession={handleResetSession}
            onSelectProduct={setSelectedAsin}
          />

          {showcase && <TraceInspector
            turns={session?.turns ?? []}
            selectedTurnIndex={selectedTurnIndex}
            onSelectTurn={setSelectedTurnIndex}
            onSelectProduct={setSelectedAsin}
          />}
        </div>
      </main>

      {!showcase && (
        <div className="chat-dock">
          <button
            ref={chatLauncher}
            type="button"
            className="ui-btn ui-btn--md ui-btn--primary chat-launcher"
            aria-expanded={chatOpen}
            aria-controls="shopping-chat"
            onClick={() => chatOpen ? closeChat() : setChatOpen(true)}
          >
            {chatOpen ? t("Hide chat") : t("Laptop advice")}
          </button>
        </div>
      )}

      <ProductDetailModal
        parentAsin={selectedAsin}
        onClose={() => setSelectedAsin(null)}
      />
    </div>
  );
};

export const App: React.FC = () => {
  const [language, setLanguage] = useState<Language>(() =>
    localStorage.getItem("ecommerce-language") === "vi" ? "vi" : "en",
  );
  useEffect(() => {
    document.documentElement.lang = language;
    document.title = language === "vi" ? "Laptop Advisory | Tư vấn laptop" : "Laptop Advisory";
    localStorage.setItem("ecommerce-language", language);
  }, [language]);

  return (
    <LanguageContext.Provider value={language}>
      <Workspace setLanguage={setLanguage} />
    </LanguageContext.Provider>
  );
};

export default App;
