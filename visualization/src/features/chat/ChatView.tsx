import { t, useI18n, LocalizedText, message } from "../../i18n";
/**
 * The v2 chat view (plan §5.1/§7).
 *
 * Renders a continuous chronological conversation stream for both Today (live
 * + Session-committed turns) and Archived Days (read-only continuous day
 * stream with priority window + lazy viewport hydration), paired with the
 * right-edge bounded `ChatOutlineRail` (`会话大纲`).
 */

import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  History,
  ImagePlus,
  Inbox,
  ListTree,
  Loader2,
  MessageSquareText,
  Network,
  RotateCw,
  X,
} from "lucide-react";
import type {
  Interaction,
  PendingItem,
  SessionTurnSummary,
  TurnResult,
  TurnSnapshot,
} from "../../api/v2/types";
import {
  selectActiveDay,
  selectActiveTurnId,
  useConnectionStore,
} from "../../store/connectionStore";
import {
  useTurnStore,
  type OutgoingEcho,
  selectPendingQuestion,
} from "../../store/turnStore";
import {
  dismissEcho,
  ensureArchivedTurnHydrated,
  retryEcho,
  retryTakeover,
  sendEchoAsNewTurn,
  syncFromStatus,
} from "./turnController";
import {
  openDayListBrowser,
  openSessionMap,
} from "../history/entries";
import { openTurnProcess } from "../trace/entries";
import { EmptyState } from "../../components/ui/EmptyState";
import { Button } from "../../components/ui/Button";
import { StageBackdropFx } from "../../components/ui/StageBackdropFx";
import { conversationOrigin } from "../../components/markdown/origin";
import { Composer } from "./composer/Composer";
import {
  composerAttachmentOptions,
} from "./composer/attachmentPrep";
import { useComposerDraft } from "./composer/composerDraft";
import { AgentRow, BudgetCard, InteractionRow, TurnFooter, UserBubble } from "./trail/ConversationRows";
import { LiveStatus } from "./live/LiveStatus";
import { useTurnPresentation } from "./useTurnPresentation";
import { ChatFollowContext, useConversationScroll } from "./useConversationScroll";
import { useActivityDetails } from "./live/useActivityDetails";
import type { TurnPresentation, WorkingState } from "./presentation";
import { ReflectionTurn } from "./ReflectionTurn";
import { WaitingResponseDock } from "./question/WaitingResponseDock";
import { ChatOutlineRail } from "./outline/ChatOutlineRail";
import { buildOutlineTurnItem, type OutlineTurnItem } from "./outline/outlineModel";

type ChatViewMode = "live" | "history";

export function ChatView() {
  useI18n();
  const pendingQuestion = useTurnStore(selectPendingQuestion);
  const historyView = useTurnStore((s) => s.historyView);
  const connected = useConnectionStore((s) => s.phase === "connected");
  const [draggingImages, setDraggingImages] = useState(false);

  const hasDraggedFiles = (event: DragEvent<HTMLDivElement>) => {
    const types = Array.from(event.dataTransfer?.types ?? []);
    return types.includes("Files") || (event.dataTransfer?.files?.length ?? 0) > 0;
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    if (
      event.target instanceof Element &&
      event.target.closest("[data-question-dropzone]")
    ) {
      if (draggingImages) setDraggingImages(false);
      return;
    }
    if (historyView || !connected || pendingQuestion !== null) {
      // Prevent browser SPA navigation on accidental file drops while read-only or waiting.
      event.preventDefault();
      if (draggingImages) setDraggingImages(false);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!draggingImages) setDraggingImages(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next !== null && event.currentTarget.contains(next)) return;
    setDraggingImages(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) return;
    if (
      event.target instanceof Element &&
      event.target.closest("[data-question-dropzone]")
    ) {
      setDraggingImages(false);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setDraggingImages(false);
    if (historyView || !connected || pendingQuestion !== null) return;
    const files = [...event.dataTransfer.files];
    if (files.length > 0) {
      useComposerDraft.getState().addLocalFiles(files, composerAttachmentOptions());
      useComposerDraft.getState().requestFocus();
    }
  };

  return (
    <div
      className="chat-stage-shell relative flex h-full min-h-0 flex-col bg-bg"
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <StageBackdropFx />
      <div className="relative z-[1] min-h-0 flex-1">
        <ConversationView />
      </div>
      {!pendingQuestion && <Composer />}
      <WaitingResponseDock />

      {draggingImages && (
        <div
          data-testid="chat-image-drop-overlay"
          className="pointer-events-none absolute inset-3 z-30 flex items-end justify-center rounded-2xl border-2 border-dashed border-accent/65 bg-accent-soft/15 pb-20"
        >
          <div className="glass-elev aurora-sheath shadow-pop flex items-center gap-2 rounded-full border px-4 py-1.5 text-[12.5px] font-medium text-accent">
            <ImagePlus size={14} />
            <span>{t("chat.composer.dropImagesHint")}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Lightweight lazy-hydration placeholder for unhydrated distant turns in an archived day stream. */
function ArchivedTurnSkeleton({
  epoch,
  day,
  summary,
  viewKey,
  flashNonce = null,
}: {
  epoch: number;
  day: string;
  summary: SessionTurnSummary;
  viewKey: string;
  flashNonce?: number | null;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      void ensureArchivedTurnHydrated(epoch, day, summary.turn_id);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void ensureArchivedTurnHydrated(epoch, day, summary.turn_id);
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [epoch, day, summary.turn_id]);

  return (
    <section
      ref={ref}
      data-turn-root={viewKey}
      data-turn-id={summary.turn_id}
      className="relative space-y-4 rounded-2xl transition-colors"
    >
      {flashNonce !== null && (
        <span
          key={flashNonce}
          aria-hidden="true"
          data-testid="turn-anchor-flash"
          className="pointer-events-none absolute -inset-1.5 rounded-2xl animate-anchor-flash"
        />
      )}
      {summary.initial_input_excerpt && <UserBubble text={summary.initial_input_excerpt} />}
      <AgentRow>
        <div className="answer-card text-[13px] leading-6 text-fg-muted">
          {summary.output_excerpt || t("chat.loading")}
        </div>
        <TurnFooter
          epoch={epoch}
          turnId={summary.turn_id}
          day={day}
          status={summary.status}
          items={[]}
        />
      </AgentRow>
    </section>
  );
}

/** One mounted Turn from its first input through immutable Session takeover. */
function ConversationTurn({
  epoch,
  turnId,
  viewKey,
  echo,
  preview,
  day,
  activeDay,
  items,
  current,
  latest,
  history,
  loading,
  unavailable,
  status,
  result,
  snapshot,
  flashNonce = null,
}: {
  epoch: number;
  turnId: string;
  day: string | null;
  activeDay: string | null;
  items: Interaction[];
  viewKey: string;
  echo?: OutgoingEcho;
  preview: {
    text: string;
    truncated: boolean;
    attachmentCount?: number;
    day?: string;
  } | null;
  current: boolean;
  latest: boolean;
  history: boolean;
  loading: boolean;
  unavailable: boolean;
  status: string | null;
  result: TurnResult | null;
  snapshot: TurnSnapshot | null;
  flashNonce?: number | null;
}) {
  const { t } = useI18n();
  const enabled = !history && current && latest && snapshot?.turn_id != null;
  const presentation = useTurnPresentation(turnId, snapshot, items, enabled);
  const working = useActivityDetails(turnId, enabled && snapshot?.state !== "finished", enabled);
  const view: ChatViewMode = history || !current ? "history" : "live";
  const origin = conversationOrigin({ view, day, turnId, activeDay });
  const baseline = useRef<Set<string> | null>(
    loading ? null : new Set(items.map((item) => interactionKey(item, items))),
  );
  if (baseline.current === null && !loading) {
    baseline.current = new Set(items.map((item) => interactionKey(item, items)));
  }
  const isFresh = (item: Interaction) =>
    !history && baseline.current !== null && !baseline.current.has(interactionKey(item, items));
  const captured = useRef<{ presentation: TurnPresentation; working: WorkingState } | null>(null);
  if (presentation?.activity) captured.current = { presentation, working };
  const detail = captured.current;
  const initial = items.find((item) => item.role === "user.input");
  const hasControls = useTurnStore(
    (s) =>
      current &&
      (s.pendingItems.length > 0 ||
        s.outgoing.some(
          (entry) => entry.kind !== "new-turn" && entry.requestId === snapshot?.request_id,
        ) ||
        s.snapshot?.question != null ||
        s.snapshot?.budget_request != null),
  );
  const inputText = initial?.text ?? echo?.text ?? preview?.text;
  const hasInitialAttachments =
    (initial?.attachments?.length ?? 0) > 0 ||
    (initial?.attachment_locators?.length ?? 0) > 0 ||
    (echo?.attachments?.length ?? 0) > 0 ||
    (preview?.attachmentCount ?? 0) > 0;
  const showInitialBubble = inputText !== undefined || hasInitialAttachments;
  const activity = !history && latest ? detail?.presentation.activity : null;
  const hasAgentContent =
    (showInitialBubble && activity != null) ||
    hasControls ||
    items.some((item) => item.role !== "user.input") ||
    result !== null;
  return (
    <section
      data-turn-root={viewKey}
      data-turn-id={turnId}
      className="relative space-y-4 rounded-2xl animate-fade-in"
    >
      {flashNonce !== null && (
        <span
          key={flashNonce}
          aria-hidden="true"
          data-testid="turn-anchor-flash"
          className="pointer-events-none absolute -inset-1.5 rounded-2xl animate-anchor-flash"
        />
      )}
      {unavailable && <div className="text-[12px] text-warning">{t("chat.unavailable")}</div>}
      {loading && !showInitialBubble && !hasAgentContent && (
        <div className="text-[12px] text-fg-faint">{t("chat.loading")}</div>
      )}
      {showInitialBubble && (
        <UserBubble
          text={(inputText ?? "") + (!initial && !echo && preview?.truncated ? "…" : "")}
          attachments={initial?.attachments}
          attachmentLocators={initial?.attachment_locators}
          attachmentStatus={initial?.attachment_status}
          fallbackDay={day ?? activeDay}
          echoAttachments={!initial ? echo?.attachments : undefined}
          queuedAttachmentCount={
            !initial && !echo ? preview?.attachmentCount : undefined
          }
          queuedAttachmentDay={!initial && !echo ? preview?.day : undefined}
          failed={!initial && echo?.state === "failed"}
          pending={!initial && echo && echo.state !== "failed" ? echo.state : undefined}
          delivery={!initial && echo?.state === "failed" ? <EchoDelivery echo={echo} /> : undefined}
        />
      )}
      {hasAgentContent && (
        <AgentRow active={current && !status}>
          {activity && detail && (
            <LiveStatus
              epoch={epoch}
              turnId={turnId}
              day={day}
              activity={{ ...activity, working: detail.working }}
              mode={current && !status ? "live" : "settled"}
              status={detail.presentation.status}
            />
          )}
          {items
            .filter((item) => item.role !== "user.input" && item.role !== "agent.action")
            .map((item) => (
              <InteractionRow
                key={interactionKey(item, items)}
                item={item}
                fresh={isFresh(item)}
                view={view}
                origin={origin}
                turnId={turnId}
                nested
              />
            ))}
          {current && <CurrentTurnControls />}
          {result && <ResultSummary result={result} />}
          <TurnFooter
            epoch={epoch}
            turnId={turnId}
            day={day}
            status={status}
            items={items}
            settledHeaderShown={Boolean(activity && detail && (!current || Boolean(status)))}
            elapsedMs={status !== null ? detail?.presentation.activity?.timing.elapsedMs : undefined}
          />
        </AgentRow>
      )}
    </section>
  );
}

function CurrentTurnControls() {
  const pending = useTurnStore((s) => s.pendingItems);
  const outgoing = useTurnStore((s) => s.outgoing);
  const snapshot = useTurnStore((s) => s.snapshot);
  return (
    <>
      {pending
        .filter(
          (item) => item.kind !== "reply" && !item.record_id.startsWith("reply_"),
        )
        .map((item) => (
          <PendingRow key={item.record_id} item={item} />
        ))}
      {outgoing
        .filter(
          (echo) =>
            echo.kind !== "new-turn" &&
            echo.requestId === snapshot?.request_id &&
            (echo.kind !== "reply" || echo.state === "failed"),
        )
        .map((echo) => (
          <EchoRow key={echo.echoId} echo={echo} />
        ))}
      <BudgetCard snapshot={snapshot} />
    </>
  );
}

// One persistent scroll container for the active day and continuous history reads.
function ConversationView() {
  const { t } = useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const items = useTurnStore((s) => s.items);
  const loading = useTurnStore((s) => s.loading);
  const historyView = useTurnStore((s) => s.historyView);
  const archivedDay = useTurnStore((s) => s.archivedDay);
  const scrollAnchor = useTurnStore((s) => s.scrollAnchor);
  const turnId = useTurnStore((s) => s.turnId ?? s.requestId);
  const day = useTurnStore((s) => s.day);
  const activeDay = useConnectionStore(selectActiveDay);
  const pendingQuestion = useTurnStore(selectPendingQuestion);
  const sessionTurns = useTurnStore((s) => s.sessionTurns) ?? [];
  const sessionProjections = useTurnStore((s) => s.sessionProjections);
  const chronologicalTurns = [...sessionTurns].reverse();
  const chronologicalArchived = archivedDay ? [...archivedDay.summaries].reverse() : [];
  const snapshot = useTurnStore((s) => s.snapshot);
  const queuedRequest = useTurnStore((s) => s.queuedRequest);
  const preview =
    queuedRequest &&
    (typeof queuedRequest.text === "string" ||
      typeof queuedRequest.attachment_count === "number")
      ? {
          text:
            typeof queuedRequest.text === "string" ? queuedRequest.text : "",
          truncated: queuedRequest.truncated === true,
          attachmentCount:
            typeof queuedRequest.attachment_count === "number"
              ? queuedRequest.attachment_count
              : undefined,
          day:
            typeof queuedRequest.day === "string"
              ? queuedRequest.day
              : undefined,
        }
      : null;
  const result = useTurnStore((s) => s.result);
  const runtimeTurns = useTurnStore((s) => s.runtimeTurns);
  const runtimeProjections = useTurnStore((s) => s.runtimeProjections);
  const focusRequestId = useTurnStore((s) => s.focusTurnId);
  const focusTurnId =
    runtimeTurns.find((entry) => entry.request_id === focusRequestId)?.turn_id ?? focusRequestId;
  const rootId = useConnectionStore(selectActiveTurnId);
  const sessionLoading = useTurnStore((s) => s.sessionTurnsLoading);
  const outgoing = useTurnStore((s) => s.outgoing);

  const identities = useRef({ epoch, keys: new Map<string, string>() });
  if (identities.current.epoch !== epoch) identities.current = { epoch, keys: new Map() };
  const initialEchoes = historyView ? [] : outgoing.filter((echo) => echo.kind === "new-turn");
  const echoTurnId = (echo: OutgoingEcho) =>
    echo.requestId === snapshot?.request_id
      ? (snapshot.turn_id ?? echo.requestId)
      : (runtimeTurns.find((entry) => entry.request_id === echo.requestId)?.turn_id ??
          echo.requestId);
  for (const echo of initialEchoes) {
    const id = echoTurnId(echo);
    if (id) identities.current.keys.set(id, echo.echoId);
  }
  const viewKey = (id: string) => identities.current.keys.get(id) ?? id;
  const running = !historyView && rootId !== null;

  const ids: string[] = [];
  if (historyView && archivedDay !== null) {
    for (const summary of chronologicalArchived) {
      ids.push(summary.turn_id);
    }
  } else if (!historyView) {
    for (const summary of chronologicalTurns) {
      ids.push(summary.turn_id);
    }
  }

  const reflections = historyView
    ? []
    : runtimeTurns.filter(
        (entry) => entry.kind !== "user" && (!entry.active_day || entry.active_day === activeDay),
      );
  for (const entry of reflections
    .filter((entry) => entry.state === "finished")
    .sort((a, b) => (a.finished_at ?? a.accepted_at).localeCompare(b.finished_at ?? b.accepted_at))) {
    const next =
      entry.state === "finished"
        ? ids.findIndex((id) => {
            const time = sessionTurns.find((summary) => summary.turn_id === id)?.recorded_at;
            return time && entry.finished_at && Date.parse(time) > Date.parse(entry.finished_at);
          })
        : -1;
    if (next < 0) ids.push(entry.turn_id ?? entry.request_id);
    else ids.splice(next, 0, entry.turn_id ?? entry.request_id);
  }
  if (!historyView && turnId !== null && snapshot?.state === "finished" && !ids.includes(turnId)) {
    ids.push(turnId);
  }
  if (
    !historyView &&
    rootId &&
    (rootId === turnId || reflections.some((entry) => (entry.turn_id ?? entry.request_id) === rootId)) &&
    !ids.includes(rootId)
  ) {
    ids.push(rootId);
  }
  const pendingRoots = runtimeTurns
    .filter(
      (entry) =>
        entry.state !== "finished" &&
        (reflections.includes(entry) || (entry.turn_id ?? entry.request_id) === turnId),
    )
    .sort((a, b) => a.accepted_at.localeCompare(b.accepted_at));
  for (const entry of pendingRoots) {
    if (!ids.includes(entry.turn_id ?? entry.request_id)) ids.push(entry.turn_id ?? entry.request_id);
  }
  if (archivedDay === null && turnId !== null && !ids.includes(turnId)) {
    ids.push(turnId);
  }
  for (const echo of initialEchoes) {
    const id = echoTurnId(echo) ?? echo.echoId;
    if (!ids.includes(id)) ids.push(id);
  }

  const latestId = rootId && ids.includes(rootId) ? rootId : (ids[ids.length - 1] ?? null);
  const focusEnded =
    runtimeTurns.find((entry) => (entry.turn_id ?? entry.request_id) === focusTurnId)?.state ===
    "finished";
  const followId =
    focusTurnId && ids.includes(focusTurnId) && !(rootId && rootId !== focusTurnId && focusEnded)
      ? focusTurnId
      : latestId;
  const localEntry = initialEchoes.some((echo) => (echoTurnId(echo) ?? echo.echoId) === latestId);
  const recovering =
    !localEntry &&
    (archivedDay !== null
      ? archivedDay.loading || archivedDay.hydratingPriority
      : loading || (!historyView && sessionLoading));

  const idsKey = ids.join("|");
  const scroll = useConversationScroll(
    followId ? viewKey(followId) : null,
    running,
    recovering,
    idsKey,
  );
  const { scrollRef, contentRef, pinned, jumpToLatest } = scroll;

  const [flashState, setFlashState] = useState<{ turnId: string; nonce: number } | null>(null);

  useEffect(() => {
    if (scrollAnchor === null) return;
    if (scroll.scrollToTurn(scrollAnchor.turnId)) {
      useTurnStore.getState().clearScrollAnchor();
      setFlashState({ turnId: scrollAnchor.turnId, nonce: scrollAnchor.nonce });
    }
  }, [scrollAnchor, idsKey, recovering, scroll]);

  useEffect(() => {
    if (flashState === null) return;
    const timer = setTimeout(() => {
      setFlashState((current) =>
        current?.nonce === flashState.nonce ? null : current,
      );
    }, 1650);
    return () => clearTimeout(timer);
  }, [flashState]);

  // Build user-turn outline items in chronological order.
  const reflectionIdSet = new Set(
    reflections.map((entry) => entry.turn_id ?? entry.request_id),
  );
  const outlineItems: OutlineTurnItem[] = [];
  for (const id of ids) {
    if (reflectionIdSet.has(id)) continue;
    const ordinal = outlineItems.length + 1;
    if (historyView && archivedDay !== null) {
      const summary = archivedDay.summaries.find((entry) => entry.turn_id === id);
      const cached = archivedDay.projections[id];
      outlineItems.push(
        buildOutlineTurnItem({
          turnId: id,
          ordinal,
          summary,
          items: cached?.items ?? [],
          status: cached?.result?.status ?? summary?.status ?? null,
          result: cached?.result ?? null,
          isLive: false,
          hasPendingQuestion: false,
        }),
      );
    } else {
      const isCurrent = id === turnId;
      const summary = sessionTurns.find((entry) => entry.turn_id === id);
      const cached = sessionProjections[id];
      const echo = initialEchoes.find((entry) => (echoTurnId(entry) ?? entry.echoId) === id);
      const turnItems = isCurrent ? items : (cached?.items ?? []);
      const turnResult = isCurrent ? result : (cached?.result ?? null);
      const turnStatus = turnResult?.status ?? summary?.status ?? null;
      const isLiveTurn =
        !historyView &&
        ((isCurrent && snapshot !== null && snapshot.state !== "finished") ||
          (echo !== undefined && echo.state !== "failed" && turnStatus === null));
      outlineItems.push(
        buildOutlineTurnItem({
          turnId: id,
          ordinal,
          summary,
          items: turnItems,
          fallbackInput: echo?.text ?? (isCurrent ? preview?.text : undefined),
          fallbackAttachmentCount:
            echo?.attachments?.length ??
            (isCurrent ? (preview?.attachmentCount ?? 0) : 0),
          status: turnStatus,
          result: turnResult,
          isLive: isLiveTurn,
          hasPendingQuestion: Boolean(isCurrent && snapshot?.question != null),
        }),
      );
    }
  }

  const displayDay = historyView ? day : activeDay;
  const showWideFloatingJump = running || pendingQuestion !== null || outlineItems.length < 2;

  return (
    <div className="@container/chat relative flex h-full min-h-0 flex-col">
      {historyView && <HistoryBanner turnCount={archivedDay?.summaries.length ?? null} />}
      <TakeoverNotice />
      <ReadErrorNotice />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={scroll.onScroll}
          onWheel={scroll.onWheel}
          onTouchStart={scroll.onTouchStart}
          className={`chat-grid relative z-[1] min-h-0 flex-1 overflow-y-auto ${
            (snapshot?.question ?? pendingQuestion) !== null
              ? "scroll-pb-[min(76vh,40rem)]"
              : "chat-scroll-fade"
          }`}
        >
          <div ref={contentRef} className="mx-auto max-w-3xl space-y-8 px-4 py-6">
            {!historyView && chronologicalTurns.length > 0 && (
              <div className="flex items-center text-[11px] text-fg-faint">
                <span className="flex-1">{activeDay}</span>
                <Button size="xs" variant="ghost" onClick={() => openDayListBrowser(epoch)}>
                  <History size={12} /> {t("chat.earlierDays")}
                </Button>
              </div>
            )}
            {latestId === null && (
              <EmptyState
                icon={
                  recovering ? (
                    <Loader2 size={26} className="animate-spin-slow" />
                  ) : (
                    <MessageSquareText size={28} />
                  )
                }
                title={
                  archivedDay?.loading
                    ? t("history.loadingDayStream")
                    : sessionLoading
                      ? t("chat.loadingToday")
                      : t("chat.startConversation")
                }
                description={recovering ? undefined : t("chat.startHint")}
                action={
                  !historyView ? (
                    <Button variant="outline" size="sm" onClick={() => openDayListBrowser(epoch)}>
                      <History size={13} /> {t("chat.browseEarlier")}
                    </Button>
                  ) : undefined
                }
              />
            )}
            <ChatFollowContext.Provider value={scroll.holdFollow}>
              {ids.map((id) => {
                const flashNonce = flashState?.turnId === id ? flashState.nonce : null;
                if (historyView && archivedDay !== null) {
                  const summary = archivedDay.summaries.find((entry) => entry.turn_id === id);
                  const cached = archivedDay.projections[id];
                  const hydrated =
                    cached !== undefined && (!cached.loading || cached.items.length > 0);
                  if (!hydrated && summary !== undefined) {
                    return (
                      <ArchivedTurnSkeleton
                        key={viewKey(id)}
                        epoch={epoch}
                        day={archivedDay.day}
                        summary={summary}
                        viewKey={viewKey(id)}
                        flashNonce={flashNonce}
                      />
                    );
                  }
                  return (
                    <ConversationTurn
                      key={viewKey(id)}
                      viewKey={viewKey(id)}
                      echo={undefined}
                      preview={null}
                      epoch={epoch}
                      turnId={id}
                      current={false}
                      latest={id === latestId}
                      history
                      day={archivedDay.day}
                      activeDay={activeDay}
                      items={cached?.items ?? []}
                      loading={cached === undefined || cached.loading}
                      unavailable={cached?.unavailable ?? false}
                      status={cached?.result?.status ?? summary?.status ?? null}
                      result={cached?.result ?? null}
                      snapshot={null}
                      flashNonce={flashNonce}
                    />
                  );
                }

                const reflection = reflections.find(
                  (entry) => (entry.turn_id ?? entry.request_id) === id,
                );
                if (reflection) {
                  return (
                    <ReflectionTurn
                      key={id}
                      epoch={epoch}
                      summary={reflection}
                      projection={runtimeProjections[id]}
                      latest={id === latestId || id === focusTurnId}
                    />
                  );
                }
                const current = id === turnId;
                const summary = sessionTurns.find(
                  (entry) => (entry.turn_id ?? entry.request_id) === id,
                );
                const cached = sessionProjections[id];
                const echo = initialEchoes.find(
                  (entry) => (echoTurnId(entry) ?? entry.echoId) === id,
                );
                return (
                  <ConversationTurn
                    key={viewKey(id)}
                    viewKey={viewKey(id)}
                    echo={echo}
                    preview={current ? preview : null}
                    epoch={epoch}
                    turnId={id}
                    current={current}
                    latest={id === latestId}
                    history={historyView}
                    day={current ? day : (summary?.day ?? null)}
                    activeDay={activeDay}
                    items={current ? items : (cached?.items ?? [])}
                    loading={current ? loading : !echo && (cached === undefined || cached.loading)}
                    unavailable={cached?.unavailable ?? false}
                    status={(current ? result?.status : cached?.result?.status) ?? summary?.status ?? null}
                    result={current ? result : (cached?.result ?? null)}
                    snapshot={current ? snapshot : null}
                    flashNonce={flashNonce}
                  />
                );
              })}
            </ChatFollowContext.Provider>
            {latestId !== null && <div data-chat-spacer style={{ height: "85vh" }} />}
          </div>
        </div>

        <ChatOutlineRail
          epoch={epoch}
          day={displayDay}
          activeDayView={!historyView}
          items={outlineItems}
          activeTurnId={scroll.activeTurnId}
          pinned={pinned}
          urgentBottom={running || pendingQuestion !== null}
          onSelectTurn={(targetId) => {
            useTurnStore.getState().requestScrollToTurn(targetId);
          }}
          onJumpLatest={jumpToLatest}
        />

        {!pinned && (
          <button
            type="button"
            onClick={jumpToLatest}
            className={`absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-bg-elev px-3 py-1.5 text-[12px] font-medium text-fg-muted shadow-pop transition-colors hover:text-fg ${
              showWideFloatingJump ? "" : "@[900px]/chat:hidden"
            }`}
          >
            <ArrowDown size={12} />
            {pendingQuestion !== null ? t("chat.questionPending") : t("chat.newContent")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Session replaces storage refs, not the identity of already displayed interactions. */
function interactionKey(item: Interaction, items: Interaction[]): string {
  return `${item.role}:${items.slice(0, items.indexOf(item)).filter((entry) => entry.role === item.role).length}`;
}

function HistoryBanner({ turnCount }: { turnCount: number | null }) {
  useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const day = useTurnStore((s) => s.day);
  const archivedDay = useTurnStore((s) => s.archivedDay);
  const turnId = useTurnStore((s) => s.turnId ?? s.requestId);
  const activeDay = useConnectionStore(selectActiveDay);
  const activeTurnId = useConnectionStore(selectActiveTurnId);
  const archived = day !== null && activeDay !== null && day !== activeDay;
  const liveElsewhere = activeTurnId !== null && activeTurnId !== turnId;
  return (
    <div className="flex items-center gap-2 border-b border-line bg-bg-elev px-4 py-1.5 text-[12px] text-fg-muted">
      <History size={12} className="shrink-0 text-fg-faint" />
      <span className="min-w-0 flex-1">
        {t("chat.readOnlyHistory")}
        {day ? ` · ${day}` : ""}
        {turnCount !== null && turnCount > 0 ? ` · ${t("history.turnCount", { count: turnCount })}` : ""}
        {archived ? t("chat.archiveHint") : ""} {t("chat.historyHint")}
      </span>
      {day !== null && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => openSessionMap(epoch, day)}
        >
          <Network size={11} />
          {t("history.sessionMap")}
        </Button>
      )}
      {archivedDay === null && turnId !== null && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => openTurnProcess(epoch, turnId, day)}
        >
          <ListTree size={11} />
          {t("trace.process")}
        </Button>
      )}
      <BackToToday label={liveElsewhere ? t("chat.returnRunning") : undefined} />
    </div>
  );
}

function BackToToday({ label }: { label?: string }) {
  const { t } = useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  return (
    <Button
      variant="ghost"
      size="xs"
      onClick={() => {
        useTurnStore.getState().clearTurn();
        void syncFromStatus(epoch);
      }}
    >
      {label ?? t("chat.returnToday")}
    </Button>
  );
}

function TakeoverNotice() {
  useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const takeoverPending = useTurnStore((s) => s.takeoverPending);
  const historyUnavailable = useTurnStore((s) => s.historyUnavailable);
  if (!takeoverPending && !historyUnavailable) return null;
  return (
    <div className="flex items-center gap-2 border-b border-warning/30 bg-warning-soft px-4 py-1.5 text-[12px] text-warning">
      <AlertTriangle size={12} className="shrink-0" />
      <span className="min-w-0 flex-1">{t("chat.historyPending")}</span>
      <Button variant="ghost" size="xs" onClick={() => retryTakeover(epoch)}>
        <RotateCw size={11} />
        {t("common.retry")}
      </Button>
    </div>
  );
}

function ReadErrorNotice() {
  const { t } = useI18n();
  const readError = useTurnStore((s) => s.readError);
  const runtimeError = useTurnStore((s) => s.runtimeReadError);
  if (readError === null && runtimeError === null) return null;
  return (
    <div className="flex items-center gap-2 border-b border-danger/30 bg-danger-soft px-4 py-1.5 text-[12px] text-danger">
      <AlertTriangle size={12} className="shrink-0" />
      <span className="min-w-0 flex-1">
        {t("chat.refreshFailed", { detail: readError ?? runtimeError ?? "" })}
      </span>
    </div>
  );
}

function PendingRow({ item }: { item: PendingItem }) {
  const { t } = useI18n();
  const activeDay = useConnectionStore(selectActiveDay);
  const payloadText =
    typeof item.payload.text === "string" ? item.payload.text : null;
  const payloadAttachments = Array.isArray(item.payload.attachments)
    ? item.payload.attachments.filter((v): v is string => typeof v === "string")
    : [];
  const hasImages = payloadAttachments.length > 0;
  const shownText =
    payloadText !== null ? payloadText : hasImages ? "" : item.kind;

  return (
    <div className="opacity-75">
      <UserBubble
        text={shownText}
        attachments={hasImages ? payloadAttachments : undefined}
        fallbackDay={activeDay}
        delivery={
          <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] text-fg-faint">
            <Inbox size={10} />
            {t("chat.acceptedPending")}
          </div>
        }
      />
    </div>
  );
}

export function EchoRow({ echo }: { echo: OutgoingEcho }) {
  return (
    <UserBubble
      text={echo.text}
      echoAttachments={echo.attachments}
      fallbackDay={echo.attachmentDay}
      failed={echo.state === "failed"}
      delivery={<EchoDelivery echo={echo} />}
    />
  );
}

function EchoDelivery({ echo }: { echo: OutgoingEcho }) {
  useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const failed = echo.state === "failed";
  return (
    <div className="mt-0.5 flex items-center justify-end gap-2 text-[10px] text-fg-faint">
      {failed ? (
        <>
          <span className="text-danger">
            <LocalizedText value={echo.error ?? message("chat.sendFailed")} />
          </span>
          {echo.turnClosed && (
            <button
              className="font-medium text-accent hover:underline"
              title={t("chat.targetTurnClosedSendSameTextNew")}
              onClick={() => void sendEchoAsNewTurn(epoch, echo.echoId)}
            >
              {t("chat.sendNewConversation")}
            </button>
          )}
          {echo.kind !== "reply" && (
            <button
              className="font-medium text-accent hover:underline"
              onClick={() => void retryEcho(epoch, echo.echoId)}
            >
              {t("common.retry")}
            </button>
          )}
          <button
            className="inline-flex items-center gap-0.5 hover:text-fg"
            onClick={() => dismissEcho(echo.echoId)}
          >
            <X size={10} />
            {t("chat.dismiss")}
          </button>
        </>
      ) : echo.state === "sending" ? (
        <span className="inline-flex items-center gap-1">
          <Loader2 size={10} className="animate-spin-slow" />
          {t("chat.sending")}
        </span>
      ) : (
        <span className="inline-flex items-center gap-1">
          <Check size={10} />
          {t("chat.acceptedDisplay")}
        </span>
      )}
    </div>
  );
}

function ResultSummary({ result }: { result: TurnResult }) {
  const failure = result.failure;
  const failureText =
    failure !== null && typeof failure === "object" && "message" in failure
      ? String((failure as { message?: unknown }).message ?? "")
      : "";
  if (!failureText) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger">
      <AlertTriangle size={15} className="mt-0.5 shrink-0" />
      <span className="break-words">{failureText}</span>
    </div>
  );
}
