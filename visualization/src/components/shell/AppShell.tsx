import { useI18n } from "../../i18n";
import { RefreshCw } from "lucide-react";
import { selectActiveTurnId, useConnectionStore } from "../../store/connectionStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { useAppStore } from "../../store/appStore";
import { useTurnStore } from "../../store/turnStore";
import { InspectorHost } from "../inspector";
import { Toasts } from "../ui/Toasts";
import { NavRail } from "./NavRail";
import { TopBar } from "./TopBar";
import { StatusBar } from "./StatusBar";
import { ConnectScreen } from "./ConnectScreen";
import { ChatView } from "../../features/chat/ChatView";
import { SettingsPage } from "../../features/settings/SettingsPage";
import { SettingsDraftChip } from "../../features/settings/SettingsDraftChip";
import { WorkspacePage } from "../../features/workspace/WorkspacePage";
import { HomePage } from "../../features/home/HomePage";
import { MemoryPage } from "../../features/memory/MemoryPage";
import { RuntimePage } from "../../features/runtime/RuntimePage";

/**
 * The application shell: NavRail on the left; the main column (TopBar, the
 * active tab's view, StatusBar); the shared Inspector drawer and toasts
 * render on top. Without a connection the main column shows the connect
 * screen on every tab except settings.
 */
export function AppShell() {
  const { t } = useI18n();
  const phase = useConnectionStore((s) => s.phase);
  const unreachable = useConnectionStore((s) => s.unreachable);
  const activeTurnId = useConnectionStore(selectActiveTurnId);
  const activeSnapshot = useTurnStore((s) => {
    if (activeTurnId === null) return null;
    if (
      s.snapshot !== null &&
      (s.snapshot.turn_id === activeTurnId || s.snapshot.request_id === activeTurnId)
    ) {
      return s.snapshot;
    }
    return s.runtimeProjections[activeTurnId]?.snapshot ?? null;
  });
  const activeTab = useAppStore((s) => s.activeTab);
  const historyView = useTurnStore((s) => s.historyView);
  const inspectorEntries = useInspectorStore((s) => s.entries);
  const inspectorPop = useInspectorStore((s) => s.pop);
  const inspectorClose = useInspectorStore((s) => s.close);

  const connected = phase === "connected";
  const pausedTurn =
    activeSnapshot !== null &&
    (activeSnapshot.state === "awaiting_input" ||
      activeSnapshot.state === "suspended_budget" ||
      activeSnapshot.state === "finished");
  const crestActive =
    connected &&
    !unreachable &&
    activeTurnId !== null &&
    !pausedTurn &&
    !(activeTab === "chat" && historyView);

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-bg text-fg">
      <NavRail />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TopBar />

        <main className="relative flex min-h-0 flex-1 flex-col">
          <div
            aria-hidden="true"
            data-app-crest
            data-chat-crest
            data-active={crestActive ? "true" : "false"}
            className="chat-stage-crest"
          />
          {connected && unreachable && (
            <div className="flex items-center gap-2 border-b border-warning/30 bg-warning-soft px-4 py-1.5 text-[12px] text-warning">
              <RefreshCw size={12} className="animate-spin-slow" />
              {t("shell.backendUnreachable")}
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            {connected && (
              <div className={activeTab === "chat" ? "contents" : "hidden"}>
                <ChatView />
              </div>
            )}
            {!connected && activeTab !== "settings" ? (
              <ConnectScreen />
            ) : activeTab === "workspace" ? (
              <WorkspacePage />
            ) : activeTab === "home" ? (
              <HomePage />
            ) : activeTab === "memory" ? (
              <MemoryPage />
            ) : activeTab === "runtime" ? (
              <RuntimePage />
            ) : activeTab === "settings" ? (
              <SettingsPage />
            ) : null}
            {activeTab !== "settings" && (
              <SettingsDraftChip
                onOpen={() => useAppStore.getState().setActiveTab("settings")}
              />
            )}
          </div>
        </main>

        <StatusBar />
      </div>

      <InspectorHost
        entries={inspectorEntries}
        onPop={inspectorPop}
        onClose={inspectorClose}
      />
      <Toasts />
    </div>
  );
}
