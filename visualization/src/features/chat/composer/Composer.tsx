import { t, useI18n } from "../../../i18n";
/**
 * Direct input to the current User Turn. The target is fixed at submission;
 * missing runtime state never silently changes an append into a new Turn.
 */
import { useState } from "react";
import { Send, Square } from "lucide-react";
import { useConnectionStore } from "../../../store/connectionStore";
import { useTurnStore } from "../../../store/turnStore";
import { resolveComposerIntent } from "../interactions";
import { cancelActiveTurn, sendUserMessage } from "../turnController";
import { useComposerDraft } from "./composerDraft";
import { ContextUsageRing } from "./ContextUsageRing";
import { PresetEntry } from "./PresetEntry";
import { ReasoningEffortEntry } from "./ReasoningEffortEntry";

export function Composer() {
  useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const phase = useConnectionStore((s) => s.phase);
  const status = useConnectionStore((s) => s.status);
  const snapshot = useTurnStore((s) => s.snapshot);
  const submittedTurnId = useTurnStore((s) =>
    s.outgoing.find((echo) => echo.kind === "new-turn" && echo.state === "accepted")?.requestId ?? null);
  const historyView = useTurnStore((s) => s.historyView);
  const text = useComposerDraft((s) => s.draft);
  const setText = useComposerDraft((s) => s.setDraft);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [openPopover, setOpenPopover] = useState<"preset" | "effort" | null>(null);
  const connected = phase === "connected";
  const intent = resolveComposerIntent(status, snapshot, connected, submittedTurnId);
  const readOnly = historyView;
  const canSend = !readOnly && intent.kind !== "unavailable" && text.trim().length > 0 && !sending;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    const submitted = text;
    try {
      const sent = await sendUserMessage(epoch, submitted, intent);
      // Do not erase text typed while the request was in flight.
      if (sent && useComposerDraft.getState().draft === submitted) setText("");
    } finally {
      setSending(false);
    }
  };
  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    try { await cancelActiveTurn(epoch); }
    finally { setStopping(false); }
  };

  const placeholder = readOnly ? t("chat.composer.history")
    : intent.kind === "append" ? t("chat.composer.append")
    : intent.kind === "new-turn" ? t("chat.composer.newTurn")
    : {
        "offline": t("chat.composer.offline"),
        "not-ready": t("chat.composer.starting"),
        "syncing": t("chat.composer.syncing"),
        "finishing": t("chat.composer.finishing"),
      }[intent.reason];
  const hint = readOnly ? t("chat.composer.returnToday")
    : intent.kind === "unavailable" && intent.reason === "finishing" ? t("chat.composer.keepDraft")
    : intent.kind === "unavailable" && intent.reason === "syncing" ? t("chat.composer.syncDraft")
    : intent.kind === "append" ? t("chat.composer.appendHint")
    : t("chat.composer.sendHint");

  return (
    <div className="border-t border-line bg-bg px-4 pt-3 pb-4">
      <div className="mx-auto max-w-3xl">
        <div className={`composer-box rounded-xl border transition-[border-color,box-shadow] ${
          readOnly ? "border-line bg-bg opacity-60"
            : "border-line-strong bg-bg-elev shadow-card focus-within:border-accent focus-within:shadow-(--focus-glow)"
        }`}>
          <div className="flex items-start px-3.5 pt-3 pb-1">
            <span className="composer-prompt mr-2 leading-6 select-none" aria-hidden="true">›</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder={placeholder}
              disabled={readOnly || !connected}
              rows={Math.min(8, Math.max(1, text.split("\n").length))}
              className="composer-input block w-full flex-1 resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-fg-faint disabled:cursor-not-allowed" />
          </div>
          <div className="flex items-center justify-between gap-2 px-2.5 pb-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {!readOnly && (
                <PresetEntry
                  open={openPopover === "preset"}
                  onOpenChange={(next) => setOpenPopover(next ? "preset" : null)}
                />
              )}
              {!readOnly && (
                <ReasoningEffortEntry
                  open={openPopover === "effort"}
                  onOpenChange={(next) => setOpenPopover(next ? "effort" : null)}
                />
              )}
              {(readOnly || !connected) && (
                <span className="truncate px-1 text-[11px] text-fg-faint" title={hint}>
                  {hint}
                </span>
              )}
            </div>
            <div className="flex min-w-0 items-center gap-2">
              {!readOnly && connected && (
                <span className="min-w-0 truncate px-1 text-[11px] text-fg-faint" title={hint}>
                  {hint}
                </span>
              )}
              <div className="flex shrink-0 items-center gap-1.5">
                {!readOnly && <ContextUsageRing suppressed={openPopover !== null} />}
                {intent.kind === "append" && !text.trim() && !readOnly ? (
                  <button onClick={() => void stop()} disabled={stopping}
                    title={stopping ? t("chat.composer.stopping") : t("chat.composer.stop")}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-danger text-white shadow-sm transition-colors hover:bg-danger/90 disabled:opacity-60">
                    <Square size={13} />
                  </button>
                ) : (
                  <button onClick={() => void send()} disabled={!canSend} title={t("chat.composer.send")}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-accent-grad text-white shadow-brand transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40">
                    <Send size={14} className={sending ? "animate-pulse-dot" : ""} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
