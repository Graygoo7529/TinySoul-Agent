import { useEffect, useRef, useState } from "react";
import { useI18n, type MessageId } from "../../i18n";
import {
  Activity,
  Brain,
  FolderTree,
  House,
  MessageSquareText,
  Moon,
  Settings,
  Sun,
} from "lucide-react";
import { useAppStore } from "../../store/appStore";
import { selectActiveTurnId, useConnectionStore } from "../../store/connectionStore";
import { useTurnStore } from "../../store/turnStore";
import { useUiPrefs, useUiPrefsStore } from "../../store/uiPrefsStore";
import { presentationStore } from "../../features/chat/presentationStore";
import { setInterfacePref } from "../../features/settings/presentationController";
import {
  TinySoulBot,
  type TinySoulBotMood,
  type TinySoulBotReaction,
} from "../ui/TinySoulBot";
import type { AppTab } from "../../types";

const REACTION_ORDER: readonly TinySoulBotReaction[] = ["happy", "wink", "sparkle"];
const REACTION_DURATION_MS = 850;

function NavRailMascot({
  connected,
  unreachable,
}: {
  connected: boolean;
  unreachable: boolean;
}) {
  const turnActive = useConnectionStore(
    (s) => Boolean(s.status?.turn_active) && s.status?.runtime.activity !== "idle",
  );
  const activeTurnId = useConnectionStore(selectActiveTurnId);
  const waitingForUser = useTurnStore((s) => {
    const snap =
      activeTurnId !== null && s.snapshot?.turn_id !== activeTurnId
        ? (s.runtimeProjections[activeTurnId]?.snapshot ?? s.snapshot)
        : s.snapshot;
    if (!snap || snap.state !== "waiting") return false;
    return (
      snap.question !== null ||
      snap.budget_request !== null ||
      snap.wait_reason === "user" ||
      snap.wait_reason === "budget"
    );
  });
  const activePhase = presentationStore((s) =>
    activeTurnId !== null ? (s.entries[activeTurnId]?.activity.headline.phase ?? null) : null,
  );

  const [reaction, setReaction] = useState<TinySoulBotReaction | null>(null);
  const reactionIndexRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const mood: TinySoulBotMood =
    !connected || unreachable
      ? "offline"
      : !turnActive
        ? "idle"
        : waitingForUser
          ? "waiting"
          : activePhase === "phase3"
            ? "executing"
            : "thinking";

  const handlePoke = () => {
    const next = REACTION_ORDER[reactionIndexRef.current % REACTION_ORDER.length]!;
    reactionIndexRef.current += 1;
    setReaction(next);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setReaction(null);
      timerRef.current = null;
    }, REACTION_DURATION_MS);
  };

  return (
    <button
      type="button"
      onClick={handlePoke}
      aria-label="TinySoul"
      data-testid="nav-rail-mascot"
      className="soul-bot-trigger relative mb-3.5 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
    >
      <TinySoulBot mode="mascot" size={24} mood={mood} reaction={reaction} />
    </button>
  );
}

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
      <NavRailMascot connected={connected} unreachable={unreachable} />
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
