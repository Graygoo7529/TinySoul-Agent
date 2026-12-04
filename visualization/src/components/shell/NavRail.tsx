import { useI18n, type MessageId } from "../../i18n";
import {
  Activity,
  Bot,
  Brain,
  FolderTree,
  House,
  MessageSquareText,
  Moon,
  Settings,
  Sun,
} from "lucide-react";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { useUiPrefs, useUiPrefsStore } from "../../store/uiPrefsStore";
import { setInterfacePref } from "../../features/settings/presentationController";
import type { AppTab } from "../../types";

const navItems: { tab: AppTab; label: MessageId; icon: typeof MessageSquareText }[] = [
  { tab: "chat", label: "shell.chat", icon: MessageSquareText },
  { tab: "workspace", label: "shell.workspace", icon: FolderTree },
  { tab: "home", label: "shell.home", icon: House },
  { tab: "memory", label: "shell.memory", icon: Brain },
  { tab: "runtime", label: "shell.runtime", icon: Activity },
];

export function NavRail() {
  const { t } = useI18n();
  const activeTab = useAppStore((s) => s.activeTab);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const { theme } = useUiPrefs();
  const prefsReady = useUiPrefsStore((s) => s.phase === "ready");
  const unreachable = useConnectionStore((s) => s.unreachable);
  const connected = useConnectionStore((s) => s.phase === "connected");

  return (
    <nav className="flex w-[52px] shrink-0 flex-col items-center border-r border-line bg-bg-elev py-3">
      <div className="aurora-sheath-calm relative mb-4 flex h-8 w-8 items-center justify-center rounded-lg border bg-bg-elev text-accent dark:bg-white/[0.04]">
        <Bot size={17} strokeWidth={1.6} />
      </div>
      <div className="flex flex-col gap-1.5">
        {navItems.map(({ tab, label, icon: Icon }) => {
          const active = activeTab === tab;
          return (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              disabled={!connected}
              title={t(label)}
              className={`relative flex h-9 w-9 items-center justify-center rounded-lg border transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                active
                  ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.04]"
                  : "border-transparent text-fg-muted hover:border-line/80 hover:bg-hover/70 hover:text-fg"
              }`}
            >
              <Icon size={17} strokeWidth={active ? 1.8 : 1.65} />
            </button>
          );
        })}
      </div>
      <div className="mt-auto flex flex-col gap-1.5">
        <button
          onClick={() => setInterfacePref("theme", theme === "dark" ? "light" : "dark")}
          disabled={!connected || unreachable || !prefsReady}
          title={theme === "dark" ? t("shell.switchToLight") : t("shell.switchToDark")}
          className="aurora-sheath-hover relative flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-fg-muted transition-colors hover:bg-hover/70 hover:text-fg disabled:cursor-not-allowed disabled:opacity-35"
        >
          {theme === "dark" ? (
            <Sun size={16} strokeWidth={1.65} />
          ) : (
            <Moon size={16} strokeWidth={1.65} />
          )}
        </button>
        <button
          onClick={() => setActiveTab("settings")}
          title={t("shell.settings")}
          className={`relative flex h-9 w-9 items-center justify-center rounded-lg border transition-colors ${
            activeTab === "settings"
              ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.04]"
              : "border-transparent text-fg-muted hover:border-line/80 hover:bg-hover/70 hover:text-fg"
          }`}
        >
          <Settings size={16} strokeWidth={activeTab === "settings" ? 1.8 : 1.65} />
        </button>
      </div>
    </nav>
  );
}
