import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowUp,
  ArrowUpRight,
  Captions,
  Check,
  CircleDot,
  ListTree,
  MessageSquarePlus,
  Send,
  Sparkles,
} from "lucide-react";

import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { useTurnStore } from "../../store/turnStore";
import { useUiPrefs } from "../../store/uiPrefsStore";
import { useComposerDraft } from "../chat/composer/composerDraft";
import { resolveComposerIntent } from "../chat/interactions";
import { sendUserMessage } from "../chat/turnController";
import { backToLiveTurn } from "../history/entries";
import { measureDocumentStats } from "./outlineModel";
import { useWorkspacePage } from "./store";

type DockStep = "rest" | "toolbar" | "composer";

/**
 * Fixed bottom-right multi-step Workspace reading & quick-send companion dock.
 *
 * - Step 1 (`rest`): defaults to the smoked black-crystal Star-Ring Orb (`orb`,
 *   `36×36px` with an SVG aurora reading-progress arc), switchable from the
 *   expanded toolbar to a quieter, low-profile bottom-hugging Status Capsule
 *   (`capsule`, `24px` live word/line telemetry + 1px bottom aurora progress
 *   filament). No edge-hide tab and no redundant `×` button.
 * - Step 2 (`toolbar`): unfurls leftward from the fixed bottom-right anchor
 *   into an extensible frosted icon capsule (`[metrics | ✦ Quick Chat | Outline | Top | Style]`).
 * - Step 3 (`composer`): unfolds an `.aurora-sheath` floating quick-input card
 *   above the toolbar. Always allows drafting; allows direct send when idle
 *   (`intent.kind === "new-turn"`) and silently glides closed on send without
 *   leaving Workspace or popping a toast; offers 1-click transfer-and-jump to
 *   append text into the main Chat `Composer`.
 */
export function WorkspaceCompanionDock({
  hidden = false,
}: {
  hidden?: boolean;
}): ReactElement | null {
  const { t } = useI18n();
  const { reducedMotion } = useUiPrefs();

  const dockStyle = useAppStore((s) => s.workspaceDockStyle);
  const setDockStyle = useAppStore((s) => s.setWorkspaceDockStyle);
  const setSidebarCollapsed = useAppStore((s) => s.setSidebarCollapsed);
  const setActiveTab = useAppStore((s) => s.setActiveTab);

  const activeDoc = useWorkspacePage((s) => s.activeDocument);
  const scrollable = useWorkspacePage((s) => s.scrollState.scrollable);
  const progress = useWorkspacePage((s) => s.scrollState.progress);
  const controllers = useWorkspacePage((s) => s.activeControllers);
  const quickDraft = useWorkspacePage((s) => s.quickDraft);
  const setQuickDraft = useWorkspacePage((s) => s.setQuickDraft);
  const setPanel = useWorkspacePage((s) => s.setPanel);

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

  const [step, setStep] = useState<DockStep>("rest");
  const [sending, setSending] = useState(false);
  const [sentFlash, setSentFlash] = useState(false);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const collapseTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (collapseTimerRef.current !== null) {
        window.clearTimeout(collapseTimerRef.current);
      }
    },
    [],
  );

  // Close when hidden (e.g. SearchPanel opens on the right).
  useEffect(() => {
    if (hidden && step !== "rest") {
      setStep("rest");
    }
  }, [hidden, step]);

  // Auto-focus floating textarea when Step 3 opens.
  useEffect(() => {
    if (step !== "composer") return;
    const frame = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el !== null) {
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
  }, [step]);

  // Click outside & Escape collapse back cleanly without an `×` button.
  useEffect(() => {
    if (step === "rest") return;
    const onPointerDown = (event: PointerEvent) => {
      const root = dockRef.current;
      if (root !== null && !root.contains(event.target as Node)) {
        setStep("rest");
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setStep((cur) => (cur === "composer" ? "toolbar" : "rest"));
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [step]);

  const stats = useMemo(() => {
    if (activeDoc === null || activeDoc.loading) return null;
    return measureDocumentStats({
      text: activeDoc.text,
      isMarkdown: activeDoc.isMarkdown,
      suffix: activeDoc.suffix,
      mediaType: activeDoc.mediaType,
    });
  }, [activeDoc]);

  if (hidden) return null;

  const connected = phase === "connected";
  const intent = resolveComposerIntent(
    status,
    snapshot,
    connected,
    submittedTurnId,
  );
  const isIdleReady = connected && intent.kind === "new-turn";
  const isOfflineOrNotReady =
    !connected ||
    (intent.kind === "unavailable" &&
      (intent.reason === "offline" || intent.reason === "not-ready"));

  const hasQuickDraft = quickDraft.trim().length > 0;
  const canDirectSend = isIdleReady && hasQuickDraft && !sending && !sentFlash;
  const canScrollTop = scrollable && progress > 2;

  const countText =
    stats !== null
      ? stats.isProse
        ? t("workspace.dock.wordsCount", {
            count: stats.words.toLocaleString(),
          })
        : t("workspace.dock.linesCount", {
            count: stats.lines.toLocaleString(),
          })
      : null;

  const metricSummary =
    countText !== null
      ? scrollable && progress > 0
        ? `${countText} · ${progress}%`
        : countText
      : scrollable && progress > 0
        ? `${progress}%`
        : null;

  const handleQuickSend = async (): Promise<void> => {
    if (!canDirectSend) return;
    setSending(true);
    const submitted = quickDraft;
    try {
      if (useTurnStore.getState().historyView) {
        backToLiveTurn(epoch);
      }
      const ok = await sendUserMessage(epoch, submitted, { kind: "new-turn" });
      if (ok) {
        if (useWorkspacePage.getState().quickDraft === submitted) {
          setQuickDraft("");
        }
        setSentFlash(true);
        if (collapseTimerRef.current !== null) {
          window.clearTimeout(collapseTimerRef.current);
        }
        collapseTimerRef.current = window.setTimeout(
          () => {
            setSentFlash(false);
            setStep("rest");
            collapseTimerRef.current = null;
          },
          reducedMotion ? 0 : 150,
        );
      }
    } finally {
      setSending(false);
    }
  };

  const handleTransferToMainChat = (): void => {
    if (hasQuickDraft) {
      useComposerDraft.getState().appendDraft(quickDraft);
      setQuickDraft("");
    }
    if (useTurnStore.getState().historyView) {
      backToLiveTurn(epoch);
    }
    setStep("rest");
    setActiveTab("chat");
    useComposerDraft.getState().requestFocus();
  };

  const handleOpenOutline = (): void => {
    setSidebarCollapsed("workspace", false);
    setPanel("outline");
  };

  const ringRadius = 14.75;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset =
    ringCircumference - (Math.min(100, Math.max(0, progress)) / 100) * ringCircumference;

  return (
    <div
      ref={dockRef}
      data-testid="workspace-companion-dock"
      data-dock-style={dockStyle}
      data-dock-step={step}
      className={`pointer-events-none absolute right-4 z-15 flex max-w-[calc(100%-2rem)] flex-col items-end gap-2 ${
        step === "rest" && dockStyle === "capsule" ? "bottom-2" : "bottom-3.5"
      }`}
    >
      <AnimatePresence>
        {step === "composer" && (
          <motion.div
            key="ws-quick-composer"
            data-testid="ws-dock-composer"
            initial={
              reducedMotion
                ? false
                : { opacity: 0, y: 8, scale: 0.96 }
            }
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={
              reducedMotion
                ? { opacity: 0 }
                : { opacity: 0, y: 8, scale: 0.96 }
            }
            transition={{ duration: reducedMotion ? 0 : 0.19, ease: [0.22, 1, 0.36, 1] }}
            style={{ transformOrigin: "bottom right" }}
            className="glass-elev aurora-sheath shadow-pop pointer-events-auto relative w-[min(368px,calc(100vw-2.5rem))] rounded-xl border"
          >
            {/* Whisper status & hand-off header */}
            <div className="flex items-center justify-between gap-2 border-b border-line/60 px-3 py-1.5">
              <span className="flex min-w-0 items-center gap-1.5 text-[11px]">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    isOfflineOrNotReady
                      ? "bg-fg-faint/60"
                      : isIdleReady
                        ? "bg-success ring-2 ring-success/20"
                        : "border border-warning bg-warning/25"
                  }`}
                />
                <span
                  className={`truncate ${
                    isIdleReady ? "text-fg-muted" : "text-fg-faint"
                  }`}
                >
                  {isOfflineOrNotReady
                    ? t("workspace.dock.statusOffline")
                    : isIdleReady
                      ? t("workspace.dock.statusIdle")
                      : t("workspace.dock.statusBusy")}
                </span>
              </span>

              <button
                type="button"
                data-testid="ws-dock-transfer-chat"
                disabled={!connected}
                onClick={handleTransferToMainChat}
                title={t("workspace.dock.transferToChatHint")}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-accent transition-colors hover:bg-active/70 hover:text-accent-strong disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span>{t("workspace.dock.transferToChat")}</span>
                <ArrowUpRight size={12} strokeWidth={1.8} />
              </button>
            </div>

            {/* Quick draft editor */}
            <div className="px-3 pt-2 pb-1">
              <textarea
                ref={textareaRef}
                data-testid="ws-dock-textarea"
                value={quickDraft}
                onChange={(event) => setQuickDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    if (canDirectSend) {
                      void handleQuickSend();
                    }
                  }
                }}
                rows={Math.min(6, Math.max(2, quickDraft.split("\n").length))}
                placeholder={
                  isIdleReady
                    ? t("workspace.dock.placeholderIdle")
                    : t("workspace.dock.placeholderBusy")
                }
                className="block w-full resize-none bg-transparent text-[13px] leading-5.5 text-fg outline-none placeholder:text-fg-faint"
              />
            </div>

            {/* Hint & direct send footer */}
            <div className="flex items-center justify-between gap-2 px-3 pt-0.5 pb-2">
              <span className="truncate text-[10.5px] text-fg-faint">
                {isIdleReady
                  ? t("workspace.dock.hintIdle")
                  : t("workspace.dock.hintBusy")}
              </span>
              <button
                type="button"
                data-testid="ws-dock-send"
                disabled={!canDirectSend && !sentFlash}
                onClick={() => void handleQuickSend()}
                title={t("workspace.dock.send")}
                aria-label={t("workspace.dock.send")}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent-grad text-white shadow-brand transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-38"
              >
                {sentFlash ? (
                  <Check size={13.5} strokeWidth={2.2} />
                ) : (
                  <Send
                    size={13}
                    className={sending ? "animate-pulse-dot" : ""}
                  />
                )}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {step !== "rest" ? (
        <motion.div
          key="ws-dock-toolbar"
          role="toolbar"
          data-testid="ws-dock-toolbar"
          aria-label={t("workspace.dock.expand")}
          initial={reducedMotion ? false : { opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: reducedMotion ? 0 : 0.17, ease: [0.22, 1, 0.36, 1] }}
          style={{ transformOrigin: "bottom right" }}
          className="glass-elev aurora-sheath-calm shadow-pop pointer-events-auto relative inline-flex h-9 items-center gap-1 rounded-full border px-2"
        >
          {metricSummary !== null && (
            <>
              <span className="px-1.5 text-[11px] text-fg-muted tabular-nums select-none">
                {metricSummary}
              </span>
              <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-line" />
            </>
          )}

          <button
            type="button"
            data-testid="ws-dock-quick-chat"
            aria-label={t("workspace.dock.quickChat")}
            aria-expanded={step === "composer"}
            title={t("workspace.dock.quickChat")}
            onClick={() =>
              setStep((cur) => (cur === "composer" ? "toolbar" : "composer"))
            }
            className={`relative inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
              step === "composer" || hasQuickDraft
                ? "bg-active text-accent"
                : "text-fg-muted hover:bg-hover hover:text-fg"
            }`}
          >
            <MessageSquarePlus size={14} strokeWidth={1.75} />
            {hasQuickDraft && step !== "composer" && (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-accent"
              />
            )}
          </button>

          <button
            type="button"
            data-testid="ws-dock-open-outline"
            aria-label={t("workspace.dock.openOutline")}
            title={t("workspace.dock.openOutline")}
            onClick={handleOpenOutline}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-hover hover:text-fg"
          >
            <ListTree size={14} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            data-testid="ws-dock-scroll-top"
            aria-label={t("workspace.dock.backToTop")}
            title={t("workspace.dock.backToTop")}
            disabled={!canScrollTop}
            onClick={() => controllers?.scrollToTop()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-32"
          >
            <ArrowUp size={14} strokeWidth={1.75} />
          </button>

          <button
            type="button"
            data-testid="ws-dock-toggle-style"
            aria-label={
              dockStyle === "orb"
                ? t("workspace.dock.switchToCapsule")
                : t("workspace.dock.switchToOrb")
            }
            title={
              dockStyle === "orb"
                ? t("workspace.dock.switchToCapsule")
                : t("workspace.dock.switchToOrb")
            }
            onClick={() =>
              setDockStyle(dockStyle === "orb" ? "capsule" : "orb")
            }
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-hover hover:text-fg"
          >
            {dockStyle === "orb" ? (
              <Captions size={14} strokeWidth={1.7} />
            ) : (
              <CircleDot size={14} strokeWidth={1.7} />
            )}
          </button>
        </motion.div>
      ) : dockStyle === "capsule" ? (
        <button
          type="button"
          data-testid="ws-dock-trigger-capsule"
          aria-label={t("workspace.dock.expand")}
          title={
            metricSummary !== null
              ? `${t("workspace.dock.expand")} · ${metricSummary}`
              : t("workspace.dock.expand")
          }
          onClick={() => setStep("toolbar")}
          className="pointer-events-auto relative inline-flex h-6 items-center gap-1.5 overflow-hidden rounded-full border border-line/45 bg-bg-sidebar/72 px-2.5 text-[11px] text-fg-faint tabular-nums backdrop-blur-md transition-colors hover:border-line-strong/80 hover:bg-bg-elev/85 hover:text-fg-muted"
        >
          {metricSummary !== null ? (
            <span>{metricSummary}</span>
          ) : (
            <Sparkles size={11} strokeWidth={1.7} />
          )}
          {hasQuickDraft && (
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-accent"
            />
          )}
          {scrollable && progress > 0 && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-1.5 bottom-0 h-[1.5px] overflow-hidden rounded-full bg-transparent"
            >
              <span
                style={{
                  width: `${progress}%`,
                  background: "linear-gradient(90deg, var(--accent), var(--info))",
                }}
                className="block h-full transition-[width] duration-150"
              />
            </span>
          )}
        </button>
      ) : (
        <button
          type="button"
          data-testid="ws-dock-trigger-orb"
          aria-label={t("workspace.dock.expand")}
          title={
            metricSummary !== null
              ? `${t("workspace.dock.expand")} · ${metricSummary}`
              : t("workspace.dock.expand")
          }
          onClick={() => setStep("toolbar")}
          className="glass-elev shadow-card pointer-events-auto group relative inline-flex h-9 w-9 items-center justify-center rounded-full border border-line-strong/80 text-fg-muted transition-colors hover:border-accent/50 hover:text-fg"
        >
          <svg
            viewBox="0 0 36 36"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
          >
            <defs>
              <linearGradient id="ws-orb-aurora" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="var(--accent)" />
                <stop offset="100%" stopColor="var(--info)" />
              </linearGradient>
            </defs>
            <circle
              cx="18"
              cy="18"
              r={ringRadius}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.14"
              strokeWidth="1.75"
            />
            {scrollable && progress > 0 && (
              <circle
                cx="18"
                cy="18"
                r={ringRadius}
                fill="none"
                stroke="url(#ws-orb-aurora)"
                strokeWidth="1.75"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringOffset}
                strokeLinecap="round"
              />
            )}
          </svg>
          <Sparkles
            size={13.5}
            strokeWidth={1.7}
            className="transition-colors group-hover:text-accent"
          />
          {hasQuickDraft && (
            <span
              aria-hidden="true"
              className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-accent ring-2 ring-bg-elev"
            />
          )}
        </button>
      )}
    </div>
  );
}
