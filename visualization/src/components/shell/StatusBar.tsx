import { tStatus, useI18n } from "../../i18n";
import { turnKindLabel } from "../trace/labels";
import { selectActiveTurnId, useConnectionStore } from "../../store/connectionStore";
import { useTurnStore } from "../../store/turnStore";

/**
 * The bottom status bar: connection phase, backend readiness, the active
 * day, the current turn kind/state and the connected endpoint address.
 */
export function StatusBar() {
  const { t } = useI18n();
  const phase = useConnectionStore((s) => s.phase);
  const eventsPhase = useConnectionStore((s) => s.eventsPhase);
  const unreachable = useConnectionStore((s) => s.unreachable);
  const status = useConnectionStore((s) => s.status);
  const info = useConnectionStore((s) => s.info);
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

  const connected = phase === "connected";
  const degraded = unreachable || eventsPhase === "reconnecting";
  const activity = status?.runtime.activity ?? "";
  const activeTurnText =
    activeSnapshot !== null
      ? `${turnKindLabel(activeSnapshot.kind)} · ${tStatus(activeSnapshot.state)}`
      : activity !== "" && activity !== "idle"
        ? `${turnKindLabel(activity)} · ${t("shell.turnActive")}`
        : t("shell.turnActive");

  return (
    <footer className="chrome-bar flex h-7 shrink-0 items-center gap-2.5 overflow-hidden border-t border-line bg-bg-sidebar px-3 text-[11px] text-fg-muted tabular-nums whitespace-nowrap">
      <span className="flex shrink-0 items-center gap-1.5">
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            connected
              ? degraded
                ? "bg-warning ring-2 ring-warning/20"
                : "bg-success ring-2 ring-success/20"
              : "bg-danger ring-2 ring-danger/20"
          }`}
        />
        {connected
          ? unreachable
            ? t("connection.unreachable")
            : eventsPhase === "reconnecting"
              ? t("connection.reconnecting")
              : t("connection.connected")
          : phase === "idle"
            ? t("connection.notConnected")
            : phase === "connecting"
              ? t("connection.connecting")
              : phase === "error"
                ? t("connection.failed")
                : phase}
      </span>
      {connected && status && (
        <>
          <span aria-hidden="true" className="hidden h-2.5 w-px shrink-0 bg-line sm:inline-block" />
          <span className={status.ready ? "hidden text-fg-faint sm:inline" : "hidden text-warning sm:inline"}>
            {status.ready ? tStatus("ready") : tStatus("starting")}
          </span>
          <span aria-hidden="true" className="hidden h-2.5 w-px shrink-0 bg-line sm:inline-block" />
          <span className="hidden font-mono text-[10.5px] text-fg-faint sm:inline">{status.active_day}</span>
          <span aria-hidden="true" className="hidden h-2.5 w-px shrink-0 bg-line sm:inline-block" />
          <span
            className={`hidden sm:inline ${
              status.turn_active ? "font-medium text-accent" : "text-fg-faint"
            }`}
          >
            {status.turn_active ? activeTurnText : t("connection.waitingInput")}
          </span>
        </>
      )}
      <span className="ml-auto hidden font-mono text-fg-faint sm:inline">
        {info ? info.address.httpBaseUrl : "—"}
      </span>
    </footer>
  );
}
