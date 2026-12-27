import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import {
  ArrowUp,
  ArrowUpRight,
  Captions,
  Check,
  CircleDot,
  FolderKanban,
  ImagePlus,
  ListTree,
  MessageSquarePlus,
  Send,
  Sparkles,
} from "lucide-react";

import type { WorkspaceResourceRecord } from "../../api/v2/types";
import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { useTurnStore } from "../../store/turnStore";
import { useUiPrefs } from "../../store/uiPrefsStore";
import { composerAttachmentOptions } from "../chat/composer/attachmentPrep";
import {
  extractClipboardImages,
  useComposerDraft,
} from "../chat/composer/composerDraft";
import { resolveComposerIntent } from "../chat/interactions";
import { sendUserMessage } from "../chat/turnController";
import { backToLiveTurn } from "../history/entries";
import { measureDocumentStats } from "./outlineModel";
import { useWorkspacePage } from "./store";
import { isProjectMarkdownPath } from "./tree";

type DockStep = "rest" | "toolbar" | "composer";

/**
 * Fixed bottom-right multi-step Workspace reading & quick-send companion dock.
 *
 * - Step 1 (`rest`): defaults to the smoked black-crystal Star-Ring Orb (`orb`,
 *   `36×36px` tucked low at `right-2.5 bottom-2` with an SVG aurora progress
 *   arc), switchable from the expanded toolbar to a seamless corner-adsorbed
 *   Quiet Crystal Tab (`capsule`, flush at `right-0 bottom-0`, `22px` tall,
 *   showing word/line count + scroll `%` with zero decorative light filament).
 * - Step 2 (`toolbar`): continuously morphs via shared `layoutId` into a
 *   frosted icon capsule (`[word/line count | ✦ Quick Chat | Outline | Top | Style]`).
 *   Clicking Style switches morphology and immediately morphs down into the
 *   target resting shape.
 * - Step 3 (`composer`): unfolds an `.aurora-sheath` floating quick-input card
 *   with an `.aurora-sheath .btn-aurora-send` send keycap, supporting zero-toast
 *   idle send and 1-click draft handoff to the main Chat `Composer`.
 */
export function WorkspaceCompanionDock({
  hidden = false,
  selectedRecord = null,
  activeDay = null,
  isActive = true,
}: {
  hidden?: boolean;
  selectedRecord?: WorkspaceResourceRecord | null;
  activeDay?: string | null;
  isActive?: boolean;
}): ReactElement | null {
  const { t } = useI18n();
  const { reducedMotion } = useUiPrefs();

  const dockStyle = useAppStore((s) => s.workspaceDockStyle);
  const setDockStyle = useAppStore((s) => s.setWorkspaceDockStyle);
  const setSidebarCollapsed = useAppStore((s) => s.setSidebarCollapsed);
  const setActiveTab = useAppStore((s) => s.setActiveTab);

  const activeFragment = useWorkspacePage((s) => s.fragment);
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

  useEffect(() => {
    if (hidden && step !== "rest") {
      setStep("rest");
    }
  }, [hidden, step]);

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

  const capsuleSummary =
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

  const isViewingActiveProject =
    isActive &&
    selectedRecord !== null &&
    (isProjectMarkdownPath(selectedRecord.relative_path) ||
      selectedRecord.project != null);

  const isViewingActiveImage =
    isActive &&
    selectedRecord !== null &&
    selectedRecord.media_type.startsWith("image/") &&
    activeDay !== null;

  const handleCiteCurrentProject = (): void => {
    if (!isViewingActiveProject || selectedRecord === null) return;
    const refWithRoot =
      activeFragment !== null && activeFragment.startsWith("root/")
        ? `${selectedRecord.ref}#${activeFragment}`
        : selectedRecord.ref;
    if (!quickDraft.includes(refWithRoot)) {
      const next =
        quickDraft.trim() === ""
          ? `${refWithRoot} `
          : `${quickDraft.replace(/\s+$/, "")} ${refWithRoot} `;
      setQuickDraft(next);
    }
    textareaRef.current?.focus();
  };

  const handleAttachCurrentImage = (): void => {
    if (!isViewingActiveImage || selectedRecord === null || activeDay === null) {
      return;
    }
    const slash = selectedRecord.relative_path.lastIndexOf("/");
    const name =
      slash >= 0
        ? selectedRecord.relative_path.slice(slash + 1)
        : selectedRecord.relative_path;
    const added = useComposerDraft.getState().addWorkspaceImage(
      {
        ref: selectedRecord.ref,
        day: activeDay,
        name,
        size: selectedRecord.size,
        mediaType: selectedRecord.media_type,
      },
      composerAttachmentOptions(),
    );
    if (added) {
      handleTransferToMainChat();
    }
  };

  const handleOpenOutline = (): void => {
    setSidebarCollapsed("workspace", false);
    setPanel("outline");
  };

  const handleSwitchStyleAndCollapse = (): void => {
    setDockStyle(dockStyle === "orb" ? "capsule" : "orb");
    setStep("rest");
  };

  const ringRadius = 14.75;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset =
    ringCircumference -
    (Math.min(100, Math.max(0, progress)) / 100) * ringCircumference;

  const cornerAdsorbed = step === "rest" && dockStyle === "capsule";
  const shellTransition = reducedMotion
    ? { duration: 0 }
    : {
        layout: { type: "spring" as const, stiffness: 460, damping: 34, mass: 0.72 },
        opacity: { duration: 0.14 },
      };

  return (
    <LayoutGroup id="ws-companion-dock">
      <div
        ref={dockRef}
        data-testid="workspace-companion-dock"
        data-dock-style={dockStyle}
        data-dock-step={step}
        className={`pointer-events-none absolute z-15 flex max-w-[calc(100%-1.25rem)] flex-col items-end gap-2 ${
          cornerAdsorbed ? "right-0 bottom-0" : "right-2.5 bottom-2"
        }`}
      >
        <AnimatePresence>
          {step === "composer" && (
            <motion.div
              key="ws-quick-composer"
              data-testid="ws-dock-composer"
              initial={
                reducedMotion ? false : { opacity: 0, y: 8, scale: 0.96 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                reducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 8, scale: 0.96 }
              }
              transition={{
                duration: reducedMotion ? 0 : 0.19,
                ease: [0.22, 1, 0.36, 1],
              }}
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
                  onPaste={(event) => {
                    const images = extractClipboardImages(event.clipboardData);
                    if (images.length === 0) return;
                    event.preventDefault();
                    const pastedText =
                      event.clipboardData?.getData("text/plain") ?? "";
                    const combined =
                      pastedText.trim() !== ""
                        ? quickDraft.trim() !== ""
                          ? `${quickDraft}\n${pastedText}`
                          : pastedText
                        : quickDraft;
                    const addedCount = useComposerDraft
                      .getState()
                      .addLocalFiles(images, composerAttachmentOptions());
                    if (addedCount === 0) return;
                    if (combined.trim() !== "") {
                      useComposerDraft.getState().appendDraft(combined);
                      setQuickDraft("");
                    }
                    if (useTurnStore.getState().historyView) {
                      backToLiveTurn(epoch);
                    }
                    setStep("rest");
                    setActiveTab("chat");
                    useComposerDraft.getState().requestFocus();
                  }}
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

              {/* Hint / context pills & aurora-sheath send keycap */}
              <div className="flex items-center justify-between gap-2 px-3 pt-0.5 pb-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {isViewingActiveProject && (
                    <button
                      type="button"
                      data-testid="ws-dock-cite-project"
                      onClick={handleCiteCurrentProject}
                      className="inline-flex items-center gap-1 rounded-full border border-line-strong/75 bg-bg-sunken/80 px-2 py-0.5 text-[10.5px] font-medium text-fg-muted transition-colors hover:border-accent/45 hover:text-accent"
                    >
                      <FolderKanban size={10.5} className="text-domain-workspace" />
                      <span>{t("workspace.dock.citeProject")}</span>
                    </button>
                  )}
                  {isViewingActiveImage && (
                    <button
                      type="button"
                      data-testid="ws-dock-attach-image"
                      onClick={handleAttachCurrentImage}
                      className="inline-flex items-center gap-1 rounded-full border border-line-strong/75 bg-bg-sunken/80 px-2 py-0.5 text-[10.5px] font-medium text-fg-muted transition-colors hover:border-accent/45 hover:text-accent"
                    >
                      <ImagePlus size={10.5} className="text-accent" />
                      <span>{t("workspace.dock.attachImage")}</span>
                    </button>
                  )}
                  {!isViewingActiveProject && !isViewingActiveImage && (
                    <span className="truncate text-[10.5px] text-fg-faint">
                      {isIdleReady
                        ? t("workspace.dock.hintIdle")
                        : t("workspace.dock.hintBusy")}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="ws-dock-send"
                  disabled={!canDirectSend && !sentFlash}
                  onClick={() => void handleQuickSend()}
                  title={t("workspace.dock.send")}
                  aria-label={t("workspace.dock.send")}
                  className={`btn-aurora-send inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-[background,box-shadow,border-color,color] ${
                    canDirectSend || sentFlash ? "aurora-sheath" : ""
                  }`}
                >
                  {sentFlash ? (
                    <Check size={13.5} strokeWidth={2.2} />
                  ) : (
                    <Send
                      size={12.5}
                      strokeWidth={1.85}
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
            layout={!reducedMotion}
            layoutId={reducedMotion ? undefined : "ws-companion-shell"}
            transition={shellTransition}
            role="toolbar"
            data-testid="ws-dock-toolbar"
            aria-label={t("workspace.dock.expand")}
            style={{ borderRadius: 9999, transformOrigin: "bottom right" }}
            className="glass-elev aurora-sheath-calm shadow-pop pointer-events-auto relative inline-flex h-9 items-center gap-1 border px-2"
          >
            {countText !== null && (
              <>
                <span className="px-1.5 text-[11px] text-fg-muted tabular-nums select-none">
                  {countText}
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
              onClick={handleSwitchStyleAndCollapse}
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
          <motion.button
            key="ws-dock-capsule"
            layout={!reducedMotion}
            layoutId={reducedMotion ? undefined : "ws-companion-shell"}
            transition={shellTransition}
            type="button"
            data-testid="ws-dock-trigger-capsule"
            aria-label={t("workspace.dock.expand")}
            title={
              capsuleSummary !== null
                ? `${t("workspace.dock.expand")} · ${capsuleSummary}`
                : t("workspace.dock.expand")
            }
            onClick={() => setStep("toolbar")}
            style={{ borderTopLeftRadius: 8, transformOrigin: "bottom right" }}
            className="pointer-events-auto relative inline-flex h-5.5 items-center gap-1.5 border-t border-l border-r-0 border-b-0 border-line/55 bg-bg-sidebar/80 px-2.5 text-[10.5px] text-fg-faint tabular-nums backdrop-blur-md transition-colors hover:border-line-strong/85 hover:bg-bg-elev/90 hover:text-fg-muted"
          >
            {capsuleSummary !== null ? (
              <span>{capsuleSummary}</span>
            ) : (
              <Sparkles size={10.5} strokeWidth={1.7} />
            )}
            {hasQuickDraft && (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-accent"
              />
            )}
          </motion.button>
        ) : (
          <motion.button
            key="ws-dock-orb"
            layout={!reducedMotion}
            layoutId={reducedMotion ? undefined : "ws-companion-shell"}
            transition={shellTransition}
            type="button"
            data-testid="ws-dock-trigger-orb"
            aria-label={t("workspace.dock.expand")}
            title={
              capsuleSummary !== null
                ? `${t("workspace.dock.expand")} · ${capsuleSummary}`
                : t("workspace.dock.expand")
            }
            onClick={() => setStep("toolbar")}
            style={{ borderRadius: 9999, transformOrigin: "bottom right" }}
            className="glass-elev shadow-card pointer-events-auto group relative inline-flex h-9 w-9 items-center justify-center border border-line-strong/80 text-fg-muted transition-colors hover:border-accent/50 hover:text-fg"
          >
            <svg
              viewBox="0 0 36 36"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
            >
              <defs>
                <linearGradient
                  id="ws-orb-aurora"
                  x1="0%"
                  y1="0%"
                  x2="100%"
                  y2="100%"
                >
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
          </motion.button>
        )}
      </div>
    </LayoutGroup>
  );
}
