/**
 * History navigation entries.
 *
 * Opening History from the TopBar lands directly on Today's conversations
 * (`[DayList, TodayTurns]`) so the most common workflow is immediate while
 * archived days remain one `Back` / `All days` click away.
 *
 * Selecting a turn on Today smooth-scrolls to that turn inside the continuous
 * live ChatView; selecting a turn (or full day) on an archived day opens the
 * entire archived day's chronological read-only stream.
 */

import type { InspectorEntry } from "../../components/inspector";
import { useAppStore } from "../../store/appStore";
import { selectActiveDay, useConnectionStore } from "../../store/connectionStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { useTurnStore } from "../../store/turnStore";
import type { DayEntry } from "../../api/v2/types";
import { openArchivedDay, syncFromStatus } from "../chat/turnController";
import { shortRef } from "./disclosure";
import { DayListPanel } from "./DayListPanel";
import { DayTurnsPanel } from "./DayTurnsPanel";
import { SessionMapPanel } from "./SessionMapPanel";
import { SessionRefPanel } from "./SessionRefPanel";
import { LocalizedText, message } from "../../i18n";

function dayListEntry(epoch: number): InspectorEntry {
  return {
    key: "history:days",
    title: <LocalizedText value={message("history.title")} />,
    subtitle: <LocalizedText value={message("history.pickDay")} />,
    render: () => <DayListPanel epoch={epoch} />,
  };
}

function dayTurnsEntry(epoch: number, day: DayEntry): InspectorEntry {
  return {
    key: `history:day:${day.day}`,
    title: day.active ? <LocalizedText value={message("history.todayTitle")} /> : day.day,
    subtitle: day.active ? (
      day.day
    ) : (
      <LocalizedText value={message("history.archivedDay")} />
    ),
    render: () => <DayTurnsPanel epoch={epoch} day={day} />,
  };
}

/** Explicit root directory of all recorded days (Today + archived). */
export function openDayListBrowser(epoch: number): void {
  useInspectorStore.getState().open(dayListEntry(epoch));
}

/** Primary History button entry: defaults to Today's turns with All Days underneath. */
export function openHistoryBrowser(epoch: number): void {
  const activeDay = selectActiveDay(useConnectionStore.getState());
  if (activeDay !== null) {
    useInspectorStore
      .getState()
      .openStack([
        dayListEntry(epoch),
        dayTurnsEntry(epoch, { day: activeDay, active: true }),
      ]);
    return;
  }
  openDayListBrowser(epoch);
}

/** Open the turn list drawer for a specific day (used by ChatOutlineRail top cap). */
export function openDayHistoryDrawer(epoch: number, day: DayEntry): void {
  useInspectorStore
    .getState()
    .openStack([dayListEntry(epoch), dayTurnsEntry(epoch, day)]);
}

/** Toggle History drawer from the TopBar. */
export function toggleHistoryBrowser(epoch: number): void {
  const entries = useInspectorStore.getState().entries;
  const activeDay = selectActiveDay(useConnectionStore.getState());
  const topKey = entries[entries.length - 1]?.key ?? "";
  if (
    entries[0]?.key === "history:days" &&
    ((activeDay !== null && topKey === `history:day:${activeDay}`) ||
      (activeDay === null && topKey === "history:days"))
  ) {
    useInspectorStore.getState().close();
    return;
  }
  openHistoryBrowser(epoch);
}

/** One day's committed turns (plus the live/queued rows of the active day). */
export function pushDayTurns(epoch: number, day: DayEntry): void {
  useInspectorStore.getState().push(dayTurnsEntry(epoch, day));
}

/** The Session map of one day: topics, interpretations, turns. */
export function openSessionMap(epoch: number, day: string): void {
  useInspectorStore.getState().open({
    key: `session-map:${day}`,
    title: <LocalizedText value={message("history.sessionMap")} />,
    subtitle: day,
    render: () => <SessionMapPanel epoch={epoch} day={day} />,
  });
}

let refEntryCounter = 0;

/** Push an inspect detail for one Session ref (topic, edge, turn, fact…). */
export function pushSessionRef(
  epoch: number,
  day: string,
  ref: string,
  title?: string,
): void {
  refEntryCounter += 1;
  useInspectorStore.getState().push({
    key: `session-ref:${day}:${ref}:${refEntryCounter}`,
    title: title ?? shortRef(ref),
    subtitle: ref,
    copyText: ref,
    render: () => <SessionRefPanel epoch={epoch} day={day} targetRef={ref} />,
  });
}

/** Push a deterministic locate-in-scope result for one Session ref. */
export function pushSessionQuery(
  epoch: number,
  day: string,
  ref: string,
  query: string,
): void {
  refEntryCounter += 1;
  useInspectorStore.getState().push({
    key: `session-ref:${day}:${ref}:query:${refEntryCounter}`,
    title: <LocalizedText value={message("history.locate", { query })} />,
    subtitle: ref,
    render: () => (
      <SessionRefPanel epoch={epoch} day={day} targetRef={ref} initialQuery={query} />
    ),
  });
}

/**
 * Jump to a committed turn in the continuous conversation stream:
 * - Active day (Today): stay in the live ChatView and smooth-scroll to `turnId`.
 * - Archived day: open that day's full chronological stream anchored at `turnId`.
 */
export function openHistoryConversation(
  epoch: number,
  turnId: string,
  day: string,
): void {
  useInspectorStore.getState().close();
  useAppStore.getState().setActiveTab("chat");
  const activeDay = selectActiveDay(useConnectionStore.getState());
  if (activeDay !== null && day === activeDay) {
    if (useTurnStore.getState().historyView) {
      useTurnStore.getState().clearTurn();
      void syncFromStatus(epoch);
    }
    useTurnStore.getState().requestScrollToTurn(turnId);
    return;
  }
  void openArchivedDay(epoch, day, { anchorTurnId: turnId });
}

/** Open an archived day's full continuous conversation stream from its turn list. */
export function openArchivedDayConversation(epoch: number, day: string): void {
  useInspectorStore.getState().close();
  useAppStore.getState().setActiveTab("chat");
  void openArchivedDay(epoch, day);
}

/** Leave history and return to the live turn (or the active day stream when idle). */
export function backToLiveTurn(epoch: number): void {
  useInspectorStore.getState().close();
  useAppStore.getState().setActiveTab("chat");
  useTurnStore.getState().clearTurn();
  void syncFromStatus(epoch);
}
