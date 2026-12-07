import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n, type MessageId } from "../../i18n";
import {
  Activity,
  Brain,
  FolderTree,
  House,
  LogOut,
  MessageSquareText,
  Moon,
  Plug,
  Power,
  Settings,
  Sun,
} from "lucide-react";
import { logout, restartBackend } from "../../app/connection";
import { isStudioSidebarTab, useAppStore } from "../../store/appStore";
import { selectActiveTurnId, useConnectionStore } from "../../store/connectionStore";
import { useTurnStore } from "../../store/turnStore";
import { useUiPrefs, useUiPrefsStore } from "../../store/uiPrefsStore";
import { presentationStore } from "../../features/chat/presentationStore";
import { setInterfacePref } from "../../features/settings/presentationController";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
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

function NavHostMenu() {
  const { t } = useI18n();
  const phase = useConnectionStore((s) => s.phase);
  const eventsPhase = useConnectionStore((s) => s.eventsPhase);
  const unreachable = useConnectionStore((s) => s.unreachable);
  const address = useConnectionStore((s) => s.info?.address.httpBaseUrl ?? "");
  const hasInfo = useConnectionStore((s) => s.info !== null);
  const connected = phase === "connected";

  const [open, setOpen] = useState(false);
  const [confirmingRestart, setConfirmingRestart] = useState(false);
  const [coords, setCoords] = useState<{ left: number; bottom: number }>({
    left: 60,
    bottom: 84,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const syncPosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    setCoords({
      left: Math.round(rect.right + 10),
      bottom: Math.max(12, Math.round(window.innerHeight - rect.bottom)),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    syncPosition();
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("resize", syncPosition);
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("resize", syncPosition);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, syncPosition]);

  const degraded =
    phase === "connecting" ||
    (connected && (unreachable || eventsPhase !== "live"));

  const statusText = !connected
    ? phase === "connecting"
      ? t("connection.connecting")
      : t("connection.disconnected")
    : unreachable
      ? t("connection.unreachable")
      : eventsPhase === "reconnecting"
        ? t("connection.reconnecting")
        : t("connection.connected");

  const statusDotClass =
    connected && !unreachable && eventsPhase === "live"
      ? "bg-success"
      : degraded
        ? "bg-warning animate-pulse-dot"
        : "bg-fg-faint";

  const popover = open ? (
    <div
      ref={menuRef}
      role="menu"
      aria-label={t("shell.hostAndConnection")}
      style={{ position: "fixed", left: coords.left, bottom: coords.bottom }}
      className="glass-elev shadow-pop animate-glass-in z-(--z-drawer) w-56 rounded-xl border border-line p-1.5"
    >
      <div className="mb-1 border-b border-line/75 px-2.5 py-2">
        <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-fg">
          <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotClass}`} />
          <span>{statusText}</span>
        </div>
        {address !== "" && (
          <div className="mt-0.5 truncate font-mono text-[11px] text-fg-faint">
            {address}
          </div>
        )}
      </div>

      <button
        type="button"
        role="menuitem"
        disabled={!connected}
        onClick={() => {
          setOpen(false);
          setConfirmingRestart(true);
        }}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-fg transition-colors hover:bg-hover focus-ring disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Power size={14} className="shrink-0 text-fg-muted" />
        <span>{t("shell.restartBackend")}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={!connected && !hasInfo}
        onClick={() => {
          setOpen(false);
          logout();
        }}
        className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-fg transition-colors hover:bg-danger-soft hover:text-danger focus-ring disabled:cursor-not-allowed disabled:opacity-40"
      >
        <LogOut
          size={14}
          className="shrink-0 text-fg-muted transition-colors group-hover:text-danger"
        />
        <span>{t("shell.logout")}</span>
      </button>
    </div>
  ) : null;

  const portalRoot =
    typeof document !== "undefined" ? document.getElementById("root") : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        title={t("shell.hostAndConnection")}
        aria-label={t("shell.hostAndConnection")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          syncPosition();
          setOpen((prev) => !prev);
        }}
        className={`relative flex h-9 w-9 items-center justify-center rounded-lg border transition-colors focus-ring ${
          open
            ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.04]"
            : "aurora-sheath-hover border-transparent text-fg-muted hover:bg-hover/70 hover:text-fg"
        }`}
      >
        <Plug size={16} strokeWidth={open ? 1.8 : 1.65} />
        {degraded && (
          <span
            aria-hidden
            className="animate-pulse-dot absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-warning"
          />
        )}
      </button>
      {popover !== null
        ? portalRoot !== null
          ? createPortal(popover, portalRoot)
          : popover
        : null}
      {confirmingRestart && (
        <RestartConfirmModal onClose={() => setConfirmingRestart(false)} />
      )}
    </>
  );
}

function RestartConfirmModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const restartPending = useConnectionStore((s) => s.restartPending);
  return (
    <Modal title={t("shell.restartTitle")} onClose={onClose} width="max-w-md">
      <p className="text-[13px] leading-5 text-fg-muted">
        {t("shell.restartDescription")}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="danger"
          loading={restartPending}
          onClick={() => {
            void restartBackend().finally(onClose);
          }}
        >
          {t("shell.restartBackend")}
        </Button>
      </div>
    </Modal>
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
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const activateOrToggleTab = useAppStore((s) => s.activateOrToggleTab);
  const { theme } = useUiPrefs();
  const prefsReady = useUiPrefsStore((s) => s.phase === "ready");
  const unreachable = useConnectionStore((s) => s.unreachable);
  const connected = useConnectionStore((s) => s.phase === "connected");

  return (
    <nav className="chrome-rail flex w-[52px] shrink-0 flex-col items-center border-r border-line bg-bg-sidebar py-3">
      <NavRailMascot connected={connected} unreachable={unreachable} />
      <div className="flex flex-col gap-1.5">
        {navItems.map(({ tab, label, icon: Icon }) => {
          const active = activeTab === tab;
          const studioTab = isStudioSidebarTab(tab) ? tab : null;
          const collapsed = studioTab !== null && sidebarCollapsed[studioTab];
          return (
            <button
              key={tab}
              onClick={() => activateOrToggleTab(tab)}
              disabled={!connected}
              title={t(label)}
              aria-expanded={active && studioTab !== null ? !collapsed : undefined}
              className={`relative flex h-9 w-9 items-center justify-center rounded-lg border transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                active
                  ? collapsed
                    ? "aurora-sheath-calm bg-bg-elev/65 text-accent/85 dark:bg-white/[0.032]"
                    : "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.055]"
                  : "border-transparent text-fg-muted hover:border-line/80 hover:bg-hover/70 hover:text-fg"
              }`}
            >
              <Icon size={17} strokeWidth={active ? 1.8 : 1.65} />
            </button>
          );
        })}
      </div>
      <div className="mt-auto flex flex-col items-center gap-1.5">
        <span aria-hidden className="my-0.5 h-px w-5 bg-line" />
        <NavHostMenu />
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
              ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.055]"
              : "border-transparent text-fg-muted hover:border-line/80 hover:bg-hover/70 hover:text-fg"
          }`}
        >
          <Settings size={16} strokeWidth={activeTab === "settings" ? 1.8 : 1.65} />
        </button>
      </div>
    </nav>
  );
}
