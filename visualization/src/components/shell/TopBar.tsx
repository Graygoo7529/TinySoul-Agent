import { useI18n } from "../../i18n";
import { useState, type ReactNode } from "react";
import { History, Layers, LogOut, Power, RefreshCw, Wrench } from "lucide-react";
import { logout, restartBackend } from "../../app/connection";
import { useConnectionStore } from "../../store/connectionStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { toggleContextDrawer } from "../../features/context/entries";
import { toggleHistoryBrowser } from "../../features/history/entries";
import { Button, IconButton } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { ReflectionDialog } from "../../features/resources/ReflectionDialog";

/**
 * The top bar: product title, "turn active" badge, unified cognitive workspace
 * entries ordered left-to-right (`语境` → `历史` → `整理`), separated from
 * host lifecycle controls (`重启后端` / `退出登录`), plus reconnect status.
 */
export function TopBar() {
  const { t } = useI18n();
  const status = useConnectionStore((s) => s.status);
  const address = useConnectionStore((s) => s.info?.address.httpBaseUrl ?? "");
  const epoch = useConnectionStore((s) => s.epoch);
  const connected = useConnectionStore((s) => s.phase === "connected");
  const rootKey = useInspectorStore((s) => s.entries[0]?.key ?? "");
  const [confirmingRestart, setConfirmingRestart] = useState(false);
  const [organizing, setOrganizing] = useState(false);

  const contextActive = rootKey.startsWith("context:");
  const historyActive = rootKey.startsWith("history:") || rootKey.startsWith("session-map:");

  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line bg-bg-elev px-2 sm:gap-1.5 sm:px-4">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold">TinySoul</div>
      </div>
      {connected && status?.turn_active && (
        <span className="aurora-sheath relative hidden items-center gap-1.5 rounded-full border bg-bg-elev px-2.5 py-0.5 text-[11px] font-medium text-accent sm:inline-flex dark:bg-white/[0.04]">
          <span className="animate-pulse-dot">●</span> {t("shell.turnActive")}
        </span>
      )}
      {connected && (
        <span className="hidden max-w-[220px] truncate font-mono text-[11px] text-fg-faint lg:inline">
          {address}
        </span>
      )}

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

      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line" />

      <IconButton
        label={t("shell.restartBackend")}
        onClick={() => setConfirmingRestart(true)}
        disabled={!connected}
      >
        <Power size={15} />
      </IconButton>
      <IconButton label={t("shell.logout")} onClick={logout}>
        <LogOut size={15} />
      </IconButton>
      <ReconnectIndicator />
      {organizing && <ReflectionDialog onClose={() => setOrganizing(false)} />}
      {confirmingRestart && (
        <RestartConfirm onClose={() => setConfirmingRestart(false)} />
      )}
    </header>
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
      className={`relative inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 ${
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

function ReconnectIndicator() {
  const { t } = useI18n();
  const phase = useConnectionStore((s) => s.phase);
  const eventsPhase = useConnectionStore((s) => s.eventsPhase);
  if (phase === "connected" && eventsPhase === "live") return null;
  const label =
    phase === "connecting"
      ? t("connection.connecting")
      : phase === "connected"
        ? eventsPhase === "reconnecting"
          ? t("connection.reconnecting")
          : t("connection.connecting")
        : t("connection.disconnected");
  return (
    <span title={label} aria-label={label} className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] text-fg-faint">
      <RefreshCw size={12} className="animate-spin-slow" />
      <span className="hidden sm:inline">{label}</span>
    </span>
  );
}
