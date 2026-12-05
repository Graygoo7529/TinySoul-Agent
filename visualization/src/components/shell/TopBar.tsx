import { useI18n } from "../../i18n";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Copy,
  History,
  Layers,
  LogOut,
  Maximize2,
  Minimize2,
  Minus,
  PanelTopClose,
  Pin,
  Power,
  RefreshCw,
  Square,
  Wrench,
  X,
} from "lucide-react";
import { logout, restartBackend } from "../../app/connection";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { toggleContextDrawer } from "../../features/context/entries";
import { toggleHistoryBrowser } from "../../features/history/entries";
import { Button, IconButton } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { ReflectionDialog } from "../../features/resources/ReflectionDialog";

const HOVER_DISMISS_DELAY_MS = 260;

/**
 * The top bar: product title & drag region, "turn active" badge, cognitive
 * workspace entries (`语境` → `历史` → `整理`), host lifecycle controls,
 * auto-hide toggle, and native/fullscreen window controls.
 *
 * When `autoHideTopBar` is enabled, the bar collapses to 0px height and glides
 * down as a frosted-glass floating bar whenever the pointer approaches the top
 * edge of the window.
 */
export function TopBar() {
  const { t } = useI18n();
  const status = useConnectionStore((s) => s.status);
  const address = useConnectionStore((s) => s.info?.address.httpBaseUrl ?? "");
  const epoch = useConnectionStore((s) => s.epoch);
  const connected = useConnectionStore((s) => s.phase === "connected");
  const rootKey = useInspectorStore((s) => s.entries[0]?.key ?? "");
  const autoHide = useAppStore((s) => s.autoHideTopBar);
  const setAutoHide = useAppStore((s) => s.setAutoHideTopBar);

  const [confirmingRestart, setConfirmingRestart] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const hideTimerRef = useRef<number | null>(null);

  const desktop = isTauri();
  const contextActive = rootKey.startsWith("context:");
  const historyActive =
    rootKey.startsWith("history:") || rootKey.startsWith("session-map:");

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const openHover = useCallback(() => {
    clearHideTimer();
    setHovered(true);
  }, [clearHideTimer]);

  const scheduleCloseHover = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      setHovered(false);
      hideTimerRef.current = null;
    }, HOVER_DISMISS_DELAY_MS);
  }, [clearHideTimer]);

  useEffect(() => () => clearHideTimer(), [clearHideTimer]);

  // Synchronize window maximized / fullscreen state in Tauri & Browser.
  useEffect(() => {
    if (desktop) {
      const win = getCurrentWindow();
      const sync = () => {
        void win.isMaximized().then(setMaximized).catch(() => undefined);
        void win.isFullscreen().then(setFullscreen).catch(() => undefined);
      };
      sync();
      let unlisten: (() => void) | null = null;
      void win
        .onResized(() => sync())
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => undefined);
      return () => {
        unlisten?.();
      };
    }
    const onFullscreenChange = () => {
      setFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, [desktop]);

  const toggleFullscreen = useCallback(() => {
    if (desktop) {
      const win = getCurrentWindow();
      void win
        .isFullscreen()
        .then((current) => win.setFullscreen(!current))
        .then(() => win.isFullscreen().then(setFullscreen))
        .catch(() => undefined);
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
    } else {
      void document.documentElement.requestFullscreen?.().catch(() => undefined);
    }
  }, [desktop]);

  // F11 keyboard shortcut for fullscreen in frameless Tauri & browser.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "F11") {
        event.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleFullscreen]);

  const handleToggleMaximize = useCallback(() => {
    if (!desktop) return;
    const win = getCurrentWindow();
    void win
      .toggleMaximize()
      .then(() => win.isMaximized().then(setMaximized))
      .catch(() => undefined);
  }, [desktop]);

  const handleMinimize = useCallback(() => {
    if (!desktop) return;
    void getCurrentWindow().minimize().catch(() => undefined);
  }, [desktop]);

  const handleCloseWindow = useCallback(() => {
    if (!desktop) return;
    void getCurrentWindow().close().catch(() => undefined);
  }, [desktop]);

  const revealed =
    !autoHide || hovered || focusWithin || organizing || confirmingRestart;

  const headerContent = (
    <>
      <div
        data-tauri-drag-region
        onDoubleClick={desktop ? handleToggleMaximize : undefined}
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 select-none"
      >
        <div
          data-tauri-drag-region
          className="truncate text-[13px] font-semibold tracking-tight text-fg"
        >
          TinySoul
        </div>
        {connected && status?.turn_active && (
          <span
            data-tauri-drag-region
            className="aurora-sheath relative hidden items-center gap-1.5 rounded-full border bg-bg-elev px-2.5 py-0.5 text-[11px] font-medium text-accent sm:inline-flex dark:bg-white/[0.04]"
          >
            <span className="animate-pulse-dot">●</span> {t("shell.turnActive")}
          </span>
        )}
        {connected && (
          <span
            data-tauri-drag-region
            className="hidden max-w-[220px] truncate font-mono text-[11px] text-fg-faint lg:inline"
          >
            {address}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1" role="toolbar" aria-label="TinySoul">
        <TopBarActionButton
          label={t("shell.context")}
          icon={<Layers size={14} strokeWidth={1.65} />}
          active={contextActive}
          disabled={!connected}
          onClick={() => toggleContextDrawer(epoch)}
        />
        <TopBarActionButton
          label={t("shell.history")}
          icon={<History size={14} strokeWidth={1.65} />}
          active={historyActive}
          disabled={!connected}
          onClick={() => toggleHistoryBrowser(epoch)}
        />
        <TopBarActionButton
          label={t("shell.organize")}
          icon={<Wrench size={14} strokeWidth={1.65} />}
          active={organizing}
          disabled={!connected}
          onClick={() => setOrganizing(true)}
        />
      </div>

      <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />

      <IconButton
        label={t("shell.restartBackend")}
        onClick={() => setConfirmingRestart(true)}
        disabled={!connected}
      >
        <Power size={14} />
      </IconButton>
      <IconButton label={t("shell.logout")} onClick={logout}>
        <LogOut size={14} />
      </IconButton>
      <ReconnectIndicator />

      <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />

      <div className="flex items-center gap-0.5">
        <IconButton
          label={autoHide ? t("shell.pinTopBar") : t("shell.autoHideTopBar")}
          onClick={() => {
            const next = !autoHide;
            setAutoHide(next);
            if (next) setHovered(false);
          }}
        >
          {autoHide ? (
            <Pin size={13.5} className="text-accent" />
          ) : (
            <PanelTopClose size={14} />
          )}
        </IconButton>
        <IconButton
          label={fullscreen ? t("shell.exitFullscreen") : t("shell.fullscreen")}
          onClick={toggleFullscreen}
        >
          {fullscreen ? <Minimize2 size={13.5} /> : <Maximize2 size={13.5} />}
        </IconButton>

        {desktop && (
          <>
            <WindowControlButton
              label={t("shell.minimize")}
              onClick={handleMinimize}
            >
              <Minus size={14} />
            </WindowControlButton>
            <WindowControlButton
              label={maximized ? t("shell.restore") : t("shell.maximize")}
              onClick={handleToggleMaximize}
            >
              {maximized ? <Copy size={12} /> : <Square size={12} />}
            </WindowControlButton>
            <WindowControlButton
              label={t("shell.closeWindow")}
              danger
              onClick={handleCloseWindow}
            >
              <X size={14} />
            </WindowControlButton>
          </>
        )}
      </div>
    </>
  );

  const modals = (
    <>
      {organizing && <ReflectionDialog onClose={() => setOrganizing(false)} />}
      {confirmingRestart && (
        <RestartConfirm onClose={() => setConfirmingRestart(false)} />
      )}
    </>
  );

  if (!autoHide) {
    return (
      <>
        <header className="flex h-10 shrink-0 items-center gap-1 border-b border-line bg-bg-elev/90 px-2 backdrop-blur-md sm:gap-1.5 sm:px-3.5">
          {headerContent}
        </header>
        {modals}
      </>
    );
  }

  return (
    <>
      <div className="relative z-(--z-overlay) h-0 shrink-0">
        <div
          data-testid="topbar-hover-zone"
          onMouseEnter={openHover}
          className="absolute inset-x-0 top-0 z-10 h-2.5"
        />
        {!revealed && <FloatingReconnectPill onReveal={openHover} />}
        <header
          onMouseEnter={openHover}
          onMouseLeave={scheduleCloseHover}
          onFocusCapture={() => setFocusWithin(true)}
          onBlurCapture={(event) => {
            const next = event.relatedTarget as Node | null;
            if (!next || !event.currentTarget.contains(next)) {
              setFocusWithin(false);
            }
          }}
          className={`glass-elev shadow-pop absolute inset-x-2.5 top-1.5 z-20 flex h-10 items-center gap-1 rounded-xl border border-line/90 px-2.5 transition-[transform,opacity] duration-200 sm:gap-1.5 sm:px-3.5 ${
            revealed
              ? "pointer-events-auto translate-y-0 opacity-100"
              : "pointer-events-none -translate-y-3 opacity-0"
          }`}
        >
          {headerContent}
        </header>
      </div>
      {modals}
    </>
  );
}

function WindowControlButton({
  label,
  danger = false,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-md text-fg-muted transition-colors focus-ring ${
        danger
          ? "hover:bg-danger hover:text-white"
          : "hover:bg-hover hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}

function TopBarActionButton({
  label,
  icon,
  active,
  disabled,
  onClick,
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`relative inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 ${
        active
          ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.04]"
          : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
      }`}
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

function RestartConfirm({ onClose }: { onClose: () => void }) {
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

function useReconnectLabel(): string | null {
  const { t } = useI18n();
  const phase = useConnectionStore((s) => s.phase);
  const eventsPhase = useConnectionStore((s) => s.eventsPhase);
  if (phase === "connected" && eventsPhase === "live") return null;
  return phase === "connecting"
    ? t("connection.connecting")
    : phase === "connected"
      ? eventsPhase === "reconnecting"
        ? t("connection.reconnecting")
        : t("connection.connecting")
      : t("connection.disconnected");
}

function ReconnectIndicator() {
  const label = useReconnectLabel();
  if (label === null) return null;
  return (
    <span
      title={label}
      aria-label={label}
      className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] text-fg-faint"
    >
      <RefreshCw size={12} className="animate-spin-slow" />
      <span className="hidden sm:inline">{label}</span>
    </span>
  );
}

function FloatingReconnectPill({ onReveal }: { onReveal: () => void }) {
  const label = useReconnectLabel();
  if (label === null) return null;
  return (
    <button
      type="button"
      onMouseEnter={onReveal}
      onClick={onReveal}
      className="glass-elev shadow-card absolute top-2 right-3 z-15 inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-[11px] text-fg-muted"
    >
      <RefreshCw size={11} className="animate-spin-slow text-warning" />
      <span>{label}</span>
    </button>
  );
}
