import { t, useI18n, tStatus } from "../../i18n";
/**
 * One day's turns: the committed Session summaries (`/v2/session/turns?day=`),
 * paged by continuation. On the active day the runtime's active/queued turns
 * are listed separately above the committed record. Selecting a turn on Today
 * smooth-scrolls to that turn in the live ChatView; selecting an archived day
 * turn opens the full archived day's continuous stream scrolled to that turn.
 */

import { CalendarDays, Clock, MessageSquareText, Network } from "lucide-react";

import type { DayEntry, SessionTurnSummary, SessionTurnsPage } from "../../api/v2/types";
import { nextContinuation } from "../../api/v2/pagination";
import { useConnectionStore } from "../../store/connectionStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import {
  backToLiveTurn,
  openArchivedDayConversation,
  openDayListBrowser,
  openHistoryConversation,
  openSessionMap,
} from "./entries";
import { historyClients, SequenceStatus } from "./panelShared";
import { usePagedSequence } from "./usePagedSequence";

export function DayTurnsPanel({ epoch, day }: { epoch: number; day: DayEntry }) {
  useI18n();
  const status = useConnectionStore((s) => s.status);
  const stackEntries = useInspectorStore((s) => s.entries);
  const seq = usePagedSequence<SessionTurnSummary, SessionTurnsPage>(
    (token, signal) =>
      historyClients(epoch).session.turns(
        { day: day.day, continuation: token ?? undefined, limit: 30 },
        { signal },
      ),
    (page) => nextContinuation(page),
    [day.day],
  );

  const activeTurnId =
    day.active && status !== null && status.runtime.activity === "user_turn"
      ? status.runtime.active_turn_id
      : null;
  const queuedTurnIds = day.active ? (status?.runtime.queued_request_ids ?? []) : [];

  const goAllDays = () => {
    if (stackEntries.length > 1 && stackEntries[stackEntries.length - 2]?.key === "history:days") {
      useInspectorStore.getState().pop();
      return;
    }
    openDayListBrowser(epoch);
  };

  const nothingCommitted =
    !seq.loading && seq.items.length === 0 && seq.next === null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
          {day.active ? t("history.thisDay") : t("workspace.archivedReadOnly")}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="xs" onClick={goAllDays}>
            <CalendarDays size={12} />
            {t("history.allDays")}
          </Button>
          {!day.active && !nothingCommitted && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => openArchivedDayConversation(epoch, day.day)}
            >
              <MessageSquareText size={12} />
              {t("history.openFullDay")}
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            onClick={() => openSessionMap(epoch, day.day)}
          >
            <Network size={12} />
            {t("history.sessionMap")}
          </Button>
        </div>
      </div>

      {nothingCommitted && activeTurnId === null && queuedTurnIds.length === 0 ? (
        <EmptyState
          icon={<MessageSquareText size={26} />}
          title={t("history.noConversationsOn", { day: day.day })}
          description={
            day.active
              ? t("history.finishedTurnsHint")
              : t("history.archiveNoTurns")
          }
        />
      ) : (
        <>
          {activeTurnId !== null && (
            <div className="space-y-1.5">
              <SectionLabel text={t("chat.inProgress")} />
              <button
                type="button"
                onClick={() => backToLiveTurn(epoch)}
                className="block w-full rounded-lg border border-accent/40 bg-accent-soft/40 px-3 py-2 text-left transition-colors hover:border-accent"
              >
                <span className="flex items-center gap-2 text-[13px] font-medium">
                  <span className="animate-pulse-dot text-accent">●</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
                    {activeTurnId}
                  </span>
                  <Badge tone="accent">{t("common.live")}</Badge>
                </span>
                <span className="mt-0.5 block text-[12px] text-fg-muted">
                  {t("history.returnLive")}
                </span>
              </button>
            </div>
          )}

          {queuedTurnIds.length > 0 && (
            <div className="space-y-1.5">
              <SectionLabel text={t("common.queued")} />
              {queuedTurnIds.map((turnId) => (
                <div
                  key={turnId}
                  className="flex items-center gap-2 rounded-lg border border-line bg-bg-elev px-3 py-2 text-[12px] text-fg-muted"
                >
                  <Clock size={12} className="shrink-0 text-fg-faint" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                    {turnId}
                  </span>
                  <span className="shrink-0 text-fg-faint">
                    {t("history.queuedHint")}
                  </span>
                </div>
              ))}
            </div>
          )}

          {!nothingCommitted && (
            <div className="space-y-1.5">
              <SectionLabel text={t("trace.completed")} />
              {seq.items.map((turn) => (
                <CommittedTurnRow
                  key={turn.turn_id}
                  epoch={epoch}
                  day={day.day}
                  turn={turn}
                />
              ))}
            </div>
          )}
          <SequenceStatus seq={seq} empty={null} />
        </>
      )}
    </div>
  );
}

function SectionLabel({ text }: { text: string }) {
  return (
    <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
      {text}
    </div>
  );
}

function CommittedTurnRow({
  epoch,
  day,
  turn,
}: {
  epoch: number;
  day: string;
  turn: SessionTurnSummary;
}) {
  const { t } = useI18n();
  const shortSeq = turn.turn_id.includes("/")
    ? `#${turn.turn_id.slice(turn.turn_id.lastIndexOf("/") + 1)}`
    : null;
  return (
    <button
      type="button"
      onClick={() => openHistoryConversation(epoch, turn.turn_id, day)}
      className="glow-hover block w-full rounded-lg border border-line bg-bg-elev px-3 py-2.5 text-left transition-colors hover:border-line-strong hover:bg-hover"
    >
      <span className="flex items-center gap-2">
        {shortSeq && (
          <span className="shrink-0 font-mono text-[11px] text-fg-faint tabular-nums">
            {shortSeq}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {turn.initial_input_excerpt || t("history.noInput")}
        </span>
        <Badge tone={turn.status === "answered" ? "green" : "gray"}>
          {tStatus(turn.status)}
        </Badge>
      </span>
      {turn.output_excerpt !== "" && (
        <span className="mt-1 line-clamp-2 block text-[12px] leading-5 text-fg-faint">
          {turn.output_excerpt}
        </span>
      )}
      {turn.question_count > 0 && (
        <span className="mt-1 block text-[11px] text-fg-faint">
          {turn.question_count} {t("history.question")}{turn.question_count > 1 ? "s" : ""}
        </span>
      )}
    </button>
  );
}
