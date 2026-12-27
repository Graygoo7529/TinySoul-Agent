import { t, useI18n } from "../../../i18n";
/**
 * Direct text + multimodal image input to the current User Turn.
 *
 * Supports 4 attachment channels (bottom-left `ImagePlus` picker, clipboard
 * paste, drag-drop onto `.chat-stage-shell` / `.composer-box`, and Workspace
 * image handoff), a 48×48px micro-crystal thumbnail tray with `#1..#8` visual
 * position badges, and pure-image submission (including during an active turn
 * where pending attachments switch the action button from Stop to Send).
 */
import { useEffect, useRef, useState } from "react";
import { ImagePlus, Send, Square } from "lucide-react";
import { useConnectionStore } from "../../../store/connectionStore";
import { useTurnStore } from "../../../store/turnStore";
import { resolveComposerIntent } from "../interactions";
import { DraftAttachmentTray } from "../trail/AttachmentGallery";
import { cancelActiveTurn, sendUserMessage } from "../turnController";
import {
  composerAttachmentOptions,
} from "./attachmentPrep";
import {
  extractClipboardImages,
  MAX_COMPOSER_ATTACHMENTS,
  useComposerDraft,
} from "./composerDraft";
import { ContextUsageRing } from "./ContextUsageRing";
import { PresetEntry } from "./PresetEntry";
import { ReasoningEffortEntry } from "./ReasoningEffortEntry";

export function Composer() {
  useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const phase = useConnectionStore((s) => s.phase);
  const status = useConnectionStore((s) => s.status);
  const snapshot = useTurnStore((s) => s.snapshot);
  const submittedTurnId = useTurnStore(
    (s) =>
      s.outgoing.find(
        (echo) => echo.kind === "new-turn" && echo.state === "accepted",
      )?.requestId ?? null,
  );
  const historyView = useTurnStore((s) => s.historyView);
  const text = useComposerDraft((s) => s.draft);
  const setText = useComposerDraft((s) => s.setDraft);
  const attachments = useComposerDraft((s) => s.attachments);
  const addLocalFiles = useComposerDraft((s) => s.addLocalFiles);
  const removeAttachment = useComposerDraft((s) => s.removeAttachment);
  const reorderAttachments = useComposerDraft((s) => s.reorderAttachments);
  const focusSeq = useComposerDraft((s) => s.focusSeq);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [openPopover, setOpenPopover] = useState<"preset" | "effort" | null>(
    null,
  );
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

  const intent = resolveComposerIntent(
    status,
    snapshot,
    connected,
    submittedTurnId,
  );
  const readOnly = historyView;
  const hasPayload = text.trim().length > 0 || attachments.length > 0;
  const canSend =
    !readOnly && intent.kind !== "unavailable" && hasPayload && !sending;

  const handleAddFiles = (files: readonly File[]) => {
    if (files.length === 0 || readOnly || sending) return;
    addLocalFiles(files, composerAttachmentOptions());
  };

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    const submittedText = text;
    const submittedAttachments = attachments;
    try {
      const sent = await sendUserMessage(
        epoch,
        submittedText,
        intent,
        submittedAttachments,
      );
      if (sent && useComposerDraft.getState().draft === submittedText) {
        setText("");
      }
    } finally {
      setSending(false);
    }
  };

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await cancelActiveTurn(epoch);
    } finally {
      setStopping(false);
    }
  };

  const placeholder = readOnly
    ? t("chat.composer.history")
    : intent.kind === "append"
      ? t("chat.composer.append")
      : intent.kind === "new-turn"
        ? t("chat.composer.newTurn")
        : {
            offline: t("chat.composer.offline"),
            "not-ready": t("chat.composer.starting"),
            syncing: t("chat.composer.syncing"),
            finishing: t("chat.composer.finishing"),
          }[intent.reason];

  const hint = readOnly
    ? t("chat.composer.returnToday")
    : intent.kind === "unavailable" && intent.reason === "finishing"
      ? t("chat.composer.keepDraft")
      : intent.kind === "unavailable" && intent.reason === "syncing"
        ? t("chat.composer.syncDraft")
        : intent.kind === "append"
          ? t("chat.composer.appendHint")
          : t("chat.composer.sendHint");

  return (
    <div className="relative z-[2] px-4 pt-1.5 pb-4">
      <input
        ref={fileInputRef}
        data-testid="composer-image-input"
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        aria-hidden="true"
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          handleAddFiles(files);
        }}
      />
      <div className="mx-auto max-w-3xl">
        <div
          className={`composer-box rounded-xl border transition-[border-color,box-shadow] ${
            readOnly
              ? "composer-readonly border-line bg-bg/85 opacity-60"
              : "border-line-strong/85 bg-bg-elev/90 shadow-card"
          }`}
        >
          {attachments.length > 0 && (
            <div className="border-b border-line/65 px-3.5 pt-2.5 pb-2">
              <DraftAttachmentTray
                items={attachments}
                uploading={sending}
                onRemove={(id) => removeAttachment(id)}
                onReorder={reorderAttachments}
              />
            </div>
          )}

          <div className="flex items-start px-3.5 pt-3 pb-1">
            <span
              className="composer-prompt mr-2 leading-6 select-none"
              aria-hidden="true"
            >
              ›
            </span>
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={(e) => {
                if (readOnly) return;
                const pastedImages = extractClipboardImages(e.clipboardData);
                if (pastedImages.length > 0) {
                  const plain = e.clipboardData?.getData("text/plain") ?? "";
                  if (plain === "") {
                    e.preventDefault();
                  }
                  handleAddFiles(pastedImages);
                }
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder={placeholder}
              disabled={readOnly || !connected}
              rows={Math.min(8, Math.max(1, text.split("\n").length))}
              className="composer-input block w-full flex-1 resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-fg-faint disabled:cursor-not-allowed"
            />
          </div>

          <div className="flex items-center justify-between gap-2 px-2.5 pb-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {!readOnly && (
                <button
                  type="button"
                  data-testid="composer-attach-btn"
                  disabled={
                    !connected ||
                    sending ||
                    attachments.length >= MAX_COMPOSER_ATTACHMENTS
                  }
                  onClick={() => fileInputRef.current?.click()}
                  aria-label={t("chat.composer.attachImage")}
                  title={t("chat.composer.attachImage")}
                  className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-1.5 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    attachments.length > 0
                      ? "border-accent/35 bg-accent/[0.08] text-accent hover:bg-accent/[0.14]"
                      : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
                  }`}
                >
                  <ImagePlus size={14} strokeWidth={1.7} />
                  {attachments.length > 0 && (
                    <span className="font-mono text-[10.5px] tabular-nums">
                      {attachments.length}/{MAX_COMPOSER_ATTACHMENTS}
                    </span>
                  )}
                </button>
              )}
              <span
                className="block truncate px-0.5 text-[11px] text-fg-faint"
                title={hint}
              >
                {hint}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {!readOnly && (
                <PresetEntry
                  open={openPopover === "preset"}
                  onOpenChange={(next) =>
                    setOpenPopover(next ? "preset" : null)
                  }
                />
              )}
              {!readOnly && (
                <ReasoningEffortEntry
                  open={openPopover === "effort"}
                  onOpenChange={(next) =>
                    setOpenPopover(next ? "effort" : null)
                  }
                />
              )}
              {!readOnly && connected && (
                <span
                  aria-hidden="true"
                  className="mx-0.5 h-3.5 w-px shrink-0 bg-line"
                />
              )}
              {!readOnly && (
                <ContextUsageRing suppressed={openPopover !== null} />
              )}
              {intent.kind === "append" &&
              !text.trim() &&
              attachments.length === 0 &&
              !readOnly ? (
                <button
                  type="button"
                  onClick={() => void stop()}
                  disabled={stopping}
                  title={
                    stopping
                      ? t("chat.composer.stopping")
                      : t("chat.composer.stop")
                  }
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-danger/45 bg-danger-soft text-danger transition-colors hover:border-danger/70 hover:bg-danger/20 disabled:opacity-55"
                >
                  <Square size={12.5} fill="currentColor" strokeWidth={1.6} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void send()}
                  disabled={!canSend}
                  title={t("chat.composer.send")}
                  className={`btn-aurora-send inline-flex h-8 w-8 items-center justify-center rounded-lg transition-[background,box-shadow,border-color,color] ${
                    canSend ? "aurora-sheath" : ""
                  }`}
                >
                  <Send
                    size={13.5}
                    strokeWidth={1.85}
                    className={sending ? "animate-pulse-dot" : ""}
                  />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
