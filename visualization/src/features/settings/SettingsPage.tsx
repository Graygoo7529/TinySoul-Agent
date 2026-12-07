import { useI18n } from "../../i18n";
import "./layout.css";
import { useEffect, type ComponentType } from "react";
import { Loader2, RefreshCw, Settings2, Unplug } from "lucide-react";

import { Button, IconButton } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { StageBackdropFx } from "../../components/ui/StageBackdropFx";
import { disconnect } from "../../app/connection";
import { clearStoredBrowserTarget } from "../../app/discovery";
import { useConnectionStore } from "../../store/connectionStore";
import { loadConfig } from "./applyController";
import {
  activationBlocker,
  selectDraftCount,
  useConfigDraftStore,
} from "./draft/store";
import { isPresentationPage, SETTINGS_PAGES, type SettingsPageId } from "./pages";
import { SettingsBottomBar } from "./SettingsBottomBar";
import { SettingsNav } from "./SettingsNav";
import {
  ApplyFailureBanner,
  CleanupDiagnosticsBanner,
  SettingsOverviewPage,
} from "./SettingsOverviewPage";
import { SettingsPlaceholderPage } from "./SettingsPlaceholderPage";
import { PlansPage } from "./presets/PlansPage";
import { ActionsPage } from "./behavior/ActionsPage";
import { PhaseBindingsPage } from "./behavior/PhaseBindingsPage";
import { ReflectionPage } from "./behavior/ReflectionPage";
import { SearchPoliciesPage } from "./behavior/SearchPoliciesPage";
import { AcpPage } from "./editors/AcpPage";
import { AppearancePage } from "./editors/AppearancePage";
import { ExecutionPage } from "./editors/ExecutionPage";
import { HomePage } from "./editors/HomePage";
import { InterfacePage } from "./editors/InterfacePage";
import { McpPage } from "./editors/McpPage";
import { MemoryPage } from "./editors/MemoryPage";
import { NetworkPage } from "./editors/NetworkPage";
import { SessionPage } from "./editors/SessionPage";
import { ShortcutsPage } from "./editors/ShortcutsPage";
import { SystemPage } from "./editors/SystemPage";
import { WebPage } from "./editors/WebPage";
import { WorkspacePage } from "./editors/WorkspacePage";
import { ContextPage } from "./editors/ContextPage";
import { CredentialsPage } from "./models/CredentialsPage";
import { DedicatedModelsPage } from "./models/DedicatedModelsPage";
import { DedicatedProvidersPage } from "./models/DedicatedProvidersPage";
import { ImageGenerationPage } from "./models/ImageGenerationPage";
import { LlmModelsPage } from "./models/llm/LlmModelsPage";
import { LlmProvidersPage } from "./models/LlmProvidersPage";
import { LlmTaskChainsPage } from "./models/LlmTaskChainsPage";
import { useSettingsUiStore } from "./uiStore";
import { settingsDescription, settingsTitle } from "./labels";

/** Implemented settings pages beyond the overview (registry: pages.ts). */
const PAGE_COMPONENTS: Partial<Record<SettingsPageId, ComponentType>> = {
  overview: SettingsOverviewPage,
  plans: PlansPage,
  "llm-providers": LlmProvidersPage,
  "llm-models": LlmModelsPage,
  "llm-tasks": LlmTaskChainsPage,
  "dedicated-providers": DedicatedProvidersPage,
  "dedicated-models": DedicatedModelsPage,
  credentials: CredentialsPage,
  "image-generation": ImageGenerationPage,
  "phase-bindings": PhaseBindingsPage,
  actions: ActionsPage,
  "search-policies": SearchPoliciesPage,
  reflection: ReflectionPage,
  execution: ExecutionPage,
  web: WebPage,
  acp: AcpPage,
  mcp: McpPage,
  workspace: WorkspacePage,
  context: ContextPage,
  session: SessionPage,
  home: HomePage,
  memory: MemoryPage,
  system: SystemPage,
  network: NetworkPage,
};

/**
 * The settings shell (P10): left group navigation, the active page, and the
 * shared draft bottom bar. Agent settings load their formal snapshots on
 * connect; local drafts survive leaving the tab (see AppShell's draft chip)
 * and guard the window close via beforeunload.
 */
export function SettingsPage() {
  const phase = useConnectionStore((s) => s.phase);
  const clients = useConnectionStore((s) => s.clients);
  const connected = phase === "connected" && clients !== null;

  // Load on (re-)connect; reset everything when the connection is dropped so
  // a different project never inherits this one's drafts.
  useEffect(() => {
    if (clients !== null) {
      void loadConfig(clients);
    } else {
      useConfigDraftStore.getState().reset();
    }
  }, [clients]);

  // Warn before closing the window with unapplied changes.
  const draftCount = useConfigDraftStore(selectDraftCount);
  useEffect(() => {
    if (draftCount === 0) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [draftCount]);

  const page = useSettingsUiStore((s) => s.page);
  const presentationPage = isPresentationPage(page);

  return (
    <div className="settings-scope h-full min-h-0"><div className="settings-shell">
      <SettingsNav />
      <div className="contents">
        <SettingsHeader connected={connected} />
        <div className="settings-content studio-stage relative min-h-0 min-w-0 overflow-hidden">
          <StageBackdropFx />
          <div className="relative z-[1] h-full overflow-y-auto">
            {!connected && !presentationPage ? (
              <ConnectNotice />
            ) : (
              <div key={page} className="settings-page-in min-h-full">
                <PageContent pageId={page} />
              </div>
            )}
          </div>
        </div>
        {connected && !presentationPage && <SettingsBottomBar />}
      </div>
    </div></div>
  );
}

function PageContent({ pageId }: { pageId: keyof typeof SETTINGS_PAGES }) {
  const { t } = useI18n();
  const loadPhase = useConfigDraftStore((s) => s.loadPhase);
  const loadError = useConfigDraftStore((s) => s.loadError);
  const applyFailure = useConfigDraftStore((s) => s.applyFailure);

  const banners = (
    <div className="mx-auto flex max-w-3xl flex-col gap-3 px-5 pt-4">
      {applyFailure !== null && <ApplyFailureBanner failure={applyFailure} />}
      <CleanupDiagnosticsBanner />
    </div>
  );

  // Project presentation pages share their own loading and save flow, independent of Agent activation.
  if (pageId === "interface") {
    return <InterfacePage />;
  }
  if (pageId === "appearance") {
    return <AppearancePage />;
  }
  if (pageId === "shortcuts") {
    return <ShortcutsPage />;
  }
  const PageComponent = PAGE_COMPONENTS[pageId];
  if (PageComponent === undefined) {
    return (
      <>
        {banners}
        <SettingsPlaceholderPage page={pageId} />
      </>
    );
  }
  if (loadPhase === "error") {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState
          title={t("settings.error.configLoad")}
          description={loadError ?? t("common.unknown")}
        />
      </div>
    );
  }
  return (
    <>
      {banners}
      {loadPhase === "ready" ? (
        <PageComponent />
      ) : (
        <div className="flex h-full items-center justify-center p-6 text-fg-faint">
          <Loader2 size={18} className="animate-spin-slow" />
        </div>
      )}
    </>
  );
}

function SettingsHeader({ connected }: { connected: boolean }) {
  const { t } = useI18n();
  const page = useSettingsUiStore((s) => s.page);
  const def = SETTINGS_PAGES[page];
  const clients = useConnectionStore((s) => s.clients);
  const loadPhase = useConfigDraftStore((s) => s.loadPhase);
  const blocker = useConfigDraftStore((state) => activationBlocker(state));

  return (
    <header className="settings-header chrome-header header-glint flex min-h-14 min-w-0 items-center gap-3 border-b border-line bg-bg-sidebar px-5 py-2">
      <div className="settings-header-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-hover text-fg-muted">
        <Settings2 size={17} />
      </div>
      <div className="min-w-0">
        <h1 className="truncate text-[15px] font-semibold text-fg">
          {settingsTitle(def)}
        </h1>
        <div className="text-[10px] leading-4 text-fg-faint">
          {settingsDescription(def)}
        </div>
      </div>
      {connected && !isPresentationPage(page) && (
        <div className="ml-auto flex items-center gap-2">
          {blocker !== null && (
            <span
              className="hidden max-w-[280px] truncate text-[10px] text-warning sm:block"
              title={blocker}
            >
              {blocker}
            </span>
          )}
          <IconButton
            label={t("settings.refreshConfig")}
            disabled={loadPhase === "loading"}
            onClick={() => clients !== null && void loadConfig(clients)}
          >
            {loadPhase === "loading" ? (
              <Loader2 size={15} className="animate-spin-slow" />
            ) : (
              <RefreshCw size={15} />
            )}
          </IconButton>
        </div>
      )}
    </header>
  );
}

/** Shown in place of Agent settings while there is no backend connection. */
function ConnectNotice() {
  const { t } = useI18n();
  const info = useConnectionStore((s) => s.info);
  return (
    <div className="flex h-full items-start justify-center overflow-y-auto p-6">
      <div className="w-full max-w-md rounded-xl border border-line bg-bg-elev p-6 shadow-card">
          <h2 className="text-base font-semibold">{t("settings.connectNotice.title")}</h2>
        <p className="mt-1 text-[13px] leading-5 text-fg-muted">
          {t("settings.connectNotice.description")}
        </p>
        {info !== null && (
          <div className="mt-4 border-t border-line pt-4">
            <div className="text-xs font-medium text-fg-muted">
              {t("settings.connectNotice.lastConnection")}
            </div>
            <div className="mt-1 font-mono text-[12px] break-all text-fg">
              {info.address.httpBaseUrl}
            </div>
            <div className="mt-0.5 font-mono text-[11px] break-all text-fg-faint">
              {info.projectIdentity}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                disconnect();
                clearStoredBrowserTarget();
              }}
            >
              <Unplug size={13} className="mr-1" /> {t("settings.connectNotice.disconnect")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
