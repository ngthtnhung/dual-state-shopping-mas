import React, { useEffect, useState } from "react";
import { useAdvisorySession } from "./useAdvisorySession";
import { AdvisoryPane } from "./components/AdvisoryPane";
import { Mark, StoreHero } from "./components/Artwork";
import { HeaderModelBar } from "./components/HeaderModelBar";
import { ProductDetailModal } from "./components/ProductDetailModal";
import { StorefrontPane } from "./components/StorefrontPane";
import { TraceInspector } from "./components/TraceInspector";
import { LanguageContext, useLocale, type Language } from "./i18n";

export function isShowcasePath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === "/showcase";
}

const Workspace: React.FC<{ setLanguage: (language: Language) => void }> = ({ setLanguage }) => {
  const { t, language } = useLocale();
  const [showcase, setShowcase] = useState(() => isShowcasePath(window.location.pathname));
  const [storeVisited, setStoreVisited] = useState(!showcase);
  const [chatOpen, setChatOpen] = useState(false);
  const chatLauncher = React.useRef<HTMLButtonElement>(null);
  const chatClose = React.useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const syncRoute = () => setShowcase(isShowcasePath(window.location.pathname));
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
    setShowcase(isShowcasePath(path));
    window.scrollTo(0, 0);
  };

  const closeChat = () => {
    setChatOpen(false);
    requestAnimationFrame(() => chatLauncher.current?.focus());
  };

  const [selectedAsin, setSelectedAsin] = useState<string | null>(null);

  const {
    health, healthError, modelsData, modelsLoading, modelsError, draftModel,
    session, restoring, restoreFailed, switching, switchError, submittingAdvisory,
    advisoryError, handleChangeModel, handleSubmitAdvisoryQuery, handleResetSession,
    retryRestore,
  } = useAdvisorySession();

  return (
    <div className={showcase ? "app-shell" : "app-shell app-shell--store"}>
      <header className="site-header">
        <div className="site-header-inner">
          <a className="site-brand" href="/" onClick={navigate}><Mark name="laptop"/>Laptop Advisory</a>
          <nav className="site-nav" aria-label={t("Main navigation")}>
            <a href="/" onClick={navigate} aria-current={!showcase ? "page" : undefined}>{t("Store")}</a>
            <a href="/showcase" onClick={navigate} aria-current={showcase ? "page" : undefined}>{t("Showcase")}</a>
          </nav>
          <select aria-label={t("Language")} className="form-control language-select"
            value={language} onChange={(event) => setLanguage(event.target.value as Language)}>
            <option value="en" lang="en">English</option>
            <option value="vi" lang="vi">Tiáº¿ng Viá»‡t</option>
          </select>
        </div>
      </header>

      <main className={showcase ? "site-content site-content--showcase" : "site-content"}>
        <div className="store-page" hidden={showcase}>
          <StoreHero />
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
          {!showcase && <details className="model-disclosure">
            <summary>{t("AI settings")}</summary>
            <HeaderModelBar
              health={health}
              healthError={healthError}
              modelsData={modelsData}
              modelsLoading={modelsLoading}
              modelsError={modelsError}
              draftModel={draftModel}
              switching={switching || restoring}
              advisoryBusy={submittingAdvisory}
              switchError={switchError}
              onChangeModel={handleChangeModel}
            />
          </details>}
          {restoreFailed ? (
            <section className="pane" role="alert">
              <p>{t("Could not load your chat. Your saved session is still available to retry.")}</p>
              <button type="button" className="ui-btn ui-btn--primary" onClick={retryRestore}>
                {t("Retry")}
              </button>{" "}
              <button type="button" className="ui-btn ui-btn--secondary" onClick={handleResetSession}>
                {t("New chat")}
              </button>
            </section>
          ) : restoring ? (
            <section className="pane" role="status">{t("Restoring your chatâ€¦")}</section>
          ) : (
            <AdvisoryPane
              compact={!showcase}
              session={session}
              submitting={submittingAdvisory}
              switchingModel={switching}
              advisoryError={advisoryError}
              onSubmitQuery={handleSubmitAdvisoryQuery}
              onResetSession={handleResetSession}
              onSelectProduct={setSelectedAsin}
            />
          )}

          {showcase && <TraceInspector
            turns={session?.turns ?? []}
            onSelectProduct={setSelectedAsin}
          />}
        </div>
      </main>

      {!showcase && !chatOpen && (
        <div className="chat-dock">
          <Mark name="ai" />
          <button
            ref={chatLauncher}
            type="button"
            className="ui-btn ui-btn--md ui-btn--primary chat-launcher"
            aria-label={t("Laptop advice")}
            title={t("Laptop advice")}
            aria-expanded={chatOpen}
            aria-controls="shopping-chat"
            onClick={() => setChatOpen(true)}
          >
            {t("Laptop advice")}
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
  const [language, setLanguage] = useState<Language>(() => {
    try {
      return localStorage.getItem("ecommerce-language") === "vi" ? "vi" : "en";
    } catch {
      return "en";
    }
  });
  useEffect(() => {
    document.documentElement.lang = language;
    document.title = language === "vi" ? "Laptop Advisory | TÆ° váº¥n laptop" : "Laptop Advisory";
    try {
      localStorage.setItem("ecommerce-language", language);
    } catch {
      // Language selection remains available when persistence is blocked.
    }
  }, [language]);

  return (
    <LanguageContext.Provider value={language}>
      <Workspace setLanguage={setLanguage} />
    </LanguageContext.Provider>
  );
};

export default App;
