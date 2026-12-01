import { useEffect, useRef, useState, type ReactElement } from "react";
import { ArrowDown, List } from "lucide-react";

import { tStatus, useI18n } from "../../../i18n";
import { openDayHistoryDrawer } from "../../history/entries";
import {
  computeBoundedOutlineWindow,
  MAX_OUTLINE_TURNS,
  type OutlineTurnItem,
} from "./outlineModel";

type HoveredSlot =
  | { kind: "history" }
  | { kind: "turn"; turnId: string; indexInWindow: number }
  | { kind: "latest" };

/**
 * Right-edge bounded conversation outline rail (`会话大纲`).
 *
 * - Top cap: opens the current day's conversation history drawer.
 * - Middle ticks: at most `MAX_OUTLINE_TURNS` (10) turns, sliding smoothly with
 *   viewport position when idle and freezing while pointer-hovered; hovering
 *   reveals a dual-section prompt/answer preview card to the left.
 * - Bottom cap: returns to the latest message when scrolled up or new activity arrives.
 */
export function ChatOutlineRail({
  epoch,
  day,
  activeDayView,
  items,
  activeTurnId,
  pinned,
  urgentBottom,
  onSelectTurn,
  onJumpLatest,
}: {
  epoch: number;
  day: string | null;
  activeDayView: boolean;
  items: OutlineTurnItem[];
  activeTurnId: string | null;
  pinned: boolean;
  urgentBottom: boolean;
  onSelectTurn: (turnId: string) => void;
  onJumpLatest: () => void;
}): ReactElement | null {
  const { t } = useI18n();
  const [railHovered, setRailHovered] = useState(false);
  const [hovered, setHovered] = useState<HoveredSlot | null>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const windowStartRef = useRef(Math.max(0, items.length - MAX_OUTLINE_TURNS));

  useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) clearTimeout(clearTimerRef.current);
    };
  }, []);

  if (items.length < 2) return null;

  const effectiveActiveId =
    pinned && items.length > 0 ? items[items.length - 1]!.turnId : activeTurnId;
  const activeIndex = effectiveActiveId
    ? items.findIndex((item) => item.turnId === effectiveActiveId)
    : items.length - 1;

  const win = computeBoundedOutlineWindow(
    items.length,
    activeIndex,
    windowStartRef.current,
    railHovered,
    MAX_OUTLINE_TURNS,
  );
  windowStartRef.current = win.start;

  const visibleTurns = items.slice(win.start, win.end);
  const canJumpLatest = !pinned || win.hiddenBelow > 0 || urgentBottom;

  const enterSlot = (slot: HoveredSlot) => {
    if (clearTimerRef.current !== null) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    setHovered(slot);
  };

  const leaveSlot = () => {
    if (clearTimerRef.current !== null) clearTimeout(clearTimerRef.current);
    clearTimerRef.current = setTimeout(() => {
      clearTimerRef.current = null;
      setHovered(null);
    }, 85);
  };

  const hoveredTurn =
    hovered?.kind === "turn"
      ? visibleTurns.find((entry) => entry.turnId === hovered.turnId) ?? null
      : null;

  return (
    <aside
      aria-label={t("chat.outline.label")}
      data-testid="chat-outline-rail"
      onMouseEnter={() => setRailHovered(true)}
      onMouseLeave={() => {
        setRailHovered(false);
        leaveSlot();
      }}
      className="chat-outline-rail pointer-events-auto absolute top-1/2 right-3 z-10 hidden -translate-y-1/2 flex-col items-end select-none @[900px]/chat:flex"
    >
      {/* Top cap: open day history drawer */}
      <button
        type="button"
        data-testid="chat-outline-history"
        aria-label={
          activeDayView
            ? t("chat.outline.openTodayHistory", { count: items.length })
            : t("chat.outline.openDayHistory", { day: day ?? "", count: items.length })
        }
        onMouseEnter={() => enterSlot({ kind: "history" })}
        onFocus={() => enterSlot({ kind: "history" })}
        onBlur={leaveSlot}
        onClick={() => {
          if (day !== null) {
            openDayHistoryDrawer(epoch, { day, active: activeDayView });
          }
        }}
        className="chat-outline-cap mb-1 inline-flex h-6 min-w-6 items-center justify-center gap-0.5 rounded-md px-1.5 text-fg-faint transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none"
      >
        <List size={11} />
        {win.hiddenAbove > 0 && (
          <span className="font-mono text-[9.5px] leading-none tabular-nums">
            +{win.hiddenAbove}
          </span>
        )}
      </button>

      {/* Bounded <= 10 turn ticks */}
      <div className="flex flex-col items-end">
        {visibleTurns.map((item, idx) => {
          const isActive = item.turnId === effectiveActiveId;
          const isHovered = hovered?.kind === "turn" && hovered.turnId === item.turnId;
          const tone =
            item.hasPendingQuestion
              ? "warning"
              : item.status === "failed"
                ? "danger"
                : "default";
          return (
            <button
              key={item.turnId}
              type="button"
              data-outline-turn={item.turnId}
              data-active={isActive || undefined}
              aria-label={`${item.badge} ${item.promptExcerpt}`}
              aria-current={isActive ? "location" : undefined}
              onMouseEnter={() =>
                enterSlot({ kind: "turn", turnId: item.turnId, indexInWindow: idx })
              }
              onFocus={() =>
                enterSlot({ kind: "turn", turnId: item.turnId, indexInWindow: idx })
              }
              onBlur={leaveSlot}
              onClick={() => onSelectTurn(item.turnId)}
              className="group flex h-5 w-7 items-center justify-end pr-1 focus-visible:outline-none"
            >
              <span
                data-active={isActive || undefined}
                data-hovered={isHovered || undefined}
                data-tone={tone}
                className="chat-outline-tick"
              />
            </button>
          );
        })}
      </div>

      {/* Bottom cap: return to latest message */}
      <button
        type="button"
        data-testid="chat-outline-latest"
        aria-label={canJumpLatest ? t("chat.outline.jumpLatest") : t("chat.outline.atLatest")}
        disabled={!canJumpLatest}
        onMouseEnter={() => enterSlot({ kind: "latest" })}
        onFocus={() => enterSlot({ kind: "latest" })}
        onBlur={leaveSlot}
        onClick={() => {
          if (canJumpLatest) onJumpLatest();
        }}
        className={`chat-outline-cap relative mt-1 inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 transition-colors focus-visible:outline-none ${
          canJumpLatest
            ? "text-fg-muted hover:bg-hover hover:text-accent"
            : "cursor-default text-fg-faint/40"
        }`}
      >
        <ArrowDown size={11} />
        {urgentBottom && !pinned && (
          <span className="animate-pulse-dot absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-accent" />
        )}
      </button>

      {/* Left-floating preview card */}
      {hovered !== null && (
        <OutlineFloatingPreview
          hovered={hovered}
          hoveredTurn={hoveredTurn}
          visibleCount={visibleTurns.length}
          totalCount={items.length}
          day={day}
          activeDayView={activeDayView}
          canJumpLatest={canJumpLatest}
        />
      )}
    </aside>
  );
}

function OutlineFloatingPreview({
  hovered,
  hoveredTurn,
  visibleCount,
  totalCount,
  day,
  activeDayView,
  canJumpLatest,
}: {
  hovered: HoveredSlot;
  hoveredTurn: OutlineTurnItem | null;
  visibleCount: number;
  totalCount: number;
  day: string | null;
  activeDayView: boolean;
  canJumpLatest: boolean;
}): ReactElement | null {
  const { t } = useI18n();

  if (hovered.kind === "history") {
    return (
      <div
        data-testid="chat-outline-preview"
        className="chat-outline-preview pointer-events-none absolute top-0 right-full mr-2.5 w-60 px-3 py-2 text-left"
      >
        <div className="text-[12px] font-medium text-fg">
          {activeDayView
            ? t("chat.outline.openTodayHistory", { count: totalCount })
            : t("chat.outline.openDayHistory", { day: day ?? "", count: totalCount })}
        </div>
        <div className="mt-0.5 text-[11px] text-fg-faint">
          {t("chat.outline.historySubhint")}
        </div>
      </div>
    );
  }

  if (hovered.kind === "latest") {
    return (
      <div
        data-testid="chat-outline-preview"
        className="chat-outline-preview pointer-events-none absolute right-full bottom-0 mr-2.5 w-48 px-3 py-1.5 text-left"
      >
        <div className="text-[12px] font-medium text-fg">
          {canJumpLatest ? t("chat.outline.jumpLatest") : t("chat.outline.atLatest")}
        </div>
      </div>
    );
  }

  if (hoveredTurn === null) return null;

  // Align vertically near the hovered tick while clamping cleanly within the rail bounds.
  const ratio = visibleCount > 1 ? hovered.indexInWindow / (visibleCount - 1) : 0.5;
  const statusText = hoveredTurn.hasPendingQuestion
    ? t("chat.waitingReply")
    : hoveredTurn.isLive
      ? t("chat.inProgress")
      : hoveredTurn.status
        ? tStatus(hoveredTurn.status)
        : null;
  const statusToneClass = hoveredTurn.hasPendingQuestion
    ? "text-warning"
    : hoveredTurn.status === "failed"
      ? "text-danger"
      : hoveredTurn.isLive
        ? "text-accent"
        : "text-fg-faint";

  return (
    <div
      data-testid="chat-outline-preview"
      style={{
        top: `${Math.round(ratio * 100)}%`,
        transform: `translateY(-${Math.round(ratio * 100)}%)`,
      }}
      className="chat-outline-preview pointer-events-none absolute right-full mr-2.5 w-72 px-3.5 py-2.5 text-left transition-[top,transform,opacity] duration-120"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[10.5px]">
        <span className="font-mono font-semibold text-fg-muted tabular-nums">
          {hoveredTurn.badge}
        </span>
        {statusText !== null && (
          <span className={`font-medium ${statusToneClass}`}>{statusText}</span>
        )}
      </div>

      <div className="line-clamp-2 text-[12px] leading-[1.45] font-medium text-fg">
        {hoveredTurn.promptExcerpt || t("history.noInput")}
      </div>

      <div className="my-2 border-t border-line/70" />

      <div
        className={`line-clamp-3 text-[11.5px] leading-[1.5] ${
          !hoveredTurn.answerExcerpt && hoveredTurn.isLive
            ? "text-accent"
            : "text-fg-muted"
        }`}
      >
        {hoveredTurn.answerExcerpt ||
          (hoveredTurn.isLive ? t("chat.outline.noAnswerYet") : t("chat.outline.noOutput"))}
      </div>
    </div>
  );
}
