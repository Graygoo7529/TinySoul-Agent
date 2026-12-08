import { t, useI18n } from "../../../i18n";
/**
 * Direct input to the current User Turn. The target is fixed at submission;
 * missing runtime state never silently changes an append into a new Turn.
 */
import { useEffect, useRef, useState } from "react";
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
  const focusSeq = useComposerDraft((s) => s.focusSeq);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [openPopover, setOpenPopover] = useState<"preset" | "effort" | null>(null);
  const connected = phase === "connected";

  useEffect(() => {
    if (focusSeq === 0) return;
    const frame = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el !== null && !el.disabled) {
        el.focus();
        const end = el.value.length;
        try {
          el.setSelectionRange(end, end);
        } catch {
          // Non-standard input environments ignore selection ranges.
        }
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusSeq]);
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
    <div className="relative z-[2] px-4 pt-1.5 pb-4">
      <div className="mx-auto max-w-3xl">
        <div className={`composer-box rounded-xl border transition-[border-color,box-shadow] ${
          readOnly ? "composer-readonly border-line bg-bg/85 opacity-60"
            : "border-line-strong/85 bg-bg-elev/90 shadow-card"
        }`}>
          <div className="flex items-start px-3.5 pt-3 pb-1">
            <span className="composer-prompt mr-2 leading-6 select-none" aria-hidden="true">›</span>
            <textarea ref={textareaRef} value={text} onChange={(e) => setText(e.target.value)}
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
            <div className="min-w-0 px-1 text-[11px] text-fg-faint">
              <span className="block truncate" title={hint}>{hint}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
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
              {!readOnly && connected && (
                <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />
              )}
              {!readOnly && <ContextUsageRing suppressed={openPopover !== null} />}
              {intent.kind === "append" && !text.trim() && !readOnly ? (
                <button onClick={() => void stop()} disabled={stopping}
                  title={stopping ? t("chat.composer.stopping") : t("chat.composer.stop")}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-danger/45 bg-danger-soft text-danger transition-colors hover:border-danger/70 hover:bg-danger/20 disabled:opacity-55">
                  <Square size={12.5} fill="currentColor" strokeWidth={1.6} />
                </button>
              ) : (
                <button onClick={() => void send()} disabled={!canSend} title={t("chat.composer.send")}
                  className={`btn-aurora-send inline-flex h-8 w-8 items-center justify-center rounded-lg transition-[background,box-shadow,border-color,color] ${
                    canSend ? "aurora-sheath" : ""
                  }`}>
                  <Send size={13.5} strokeWidth={1.85} className={sending ? "animate-pulse-dot" : ""} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
