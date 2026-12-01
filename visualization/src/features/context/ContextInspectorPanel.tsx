import { t, useI18n } from "../../i18n";
import { useState, type ReactElement } from "react";
import { BookOpen, Brain, Layers } from "lucide-react";

import { selectActiveDay, useConnectionStore } from "../../store/connectionStore";
import { useTurnStore } from "../../store/turnStore";
import { EmptyState } from "../../components/ui/EmptyState";
import { SegmentedControl, type SegmentedItem } from "../../components/ui/SegmentedControl";
import { BackgroundPanel } from "./BackgroundPanel";
import { ContextOverviewPanel, SessionContextOverviewPanel } from "./OverviewPanel";
import { useSessionContextSync } from "./sessionContextStore";

type SessionContextTab = "context" | "home" | "memory";

/**
 * Unified Session Context drawer (`会话语境 | 已加载 Home | 已加载 Memory`).
 *
 * Defaults unconditionally to `会话语境` (live during an active User Turn, or
 * the final snapshot of the latest completed User Turn in this generation/day).
 * When an explicit `turnId` is passed (e.g. per-request inspection), reads that
 * specific Turn's context.
 */
export function ContextInspectorPanel({
  epoch,
  turnId = null,
}: {
  epoch: number;
  turnId?: string | null;
}): ReactElement {
  useI18n();
  const [tab, setTab] = useState<SessionContextTab>("context");
  const [visited, setVisited] = useState<Set<SessionContextTab>>(
    () => new Set<SessionContextTab>(["context"]),
  );
  const activeDay = useConnectionStore(selectActiveDay);
  const turns = useTurnStore((s) => s.sessionTurns);
  const sessionState = useSessionContextSync(epoch, { autoRefreshOnInstall: false });

  const sessionData = sessionState.data;
  const fallbackTurn = turns?.[0] ?? null;

  const items: Array<SegmentedItem<SessionContextTab>> = [
    {
      value: "context",
      title: t("context.tab.sessionContext"),
      label: (
        <>
          <Layers size={13} className="hidden min-[400px]:inline shrink-0" />
          <span className="truncate">{t("context.tab.sessionContext")}</span>
        </>
      ),
    },
    {
      value: "home",
      title: t("context.tab.loadedHome"),
      label: (
        <>
          <BookOpen size={13} className="hidden min-[400px]:inline shrink-0" />
          <span className="truncate">{t("context.tab.loadedHome")}</span>
        </>
      ),
    },
    {
      value: "memory",
      title: t("context.tab.loadedMemory"),
      label: (
        <>
          <Brain size={13} className="hidden min-[400px]:inline shrink-0" />
          <span className="truncate">{t("context.tab.loadedMemory")}</span>
        </>
      ),
    },
  ];

  const selectTab = (next: SessionContextTab) => {
    setVisited((current) => new Set(current).add(next));
    setTab(next);
  };

  return (
    <div className="space-y-3">
      <SegmentedControl
        items={items}
        value={tab}
        onChange={selectTab}
        layoutId="session-context-drawer-tabs"
        ariaLabel={t("context.sessionTitle")}
        fullWidth
      />

      {visited.has("context") && (
        <div hidden={tab !== "context"}>
          {turnId !== null ? (
            <ContextOverviewPanel key={turnId} epoch={epoch} turnId={turnId} />
          ) : (
            <SessionContextOverviewPanel epoch={epoch} />
          )}
        </div>
      )}

      {(visited.has("home") || visited.has("memory")) && (
        <div hidden={tab !== "home" && tab !== "memory"}>
          {turnId !== null ? (
            <BackgroundPanel
              key={turnId}
              epoch={epoch}
              turnId={turnId}
              day={activeDay ?? ""}
              active
              committed={false}
              owner={tab === "memory" ? "memory" : "home"}
            />
          ) : sessionData?.available ? (
            <BackgroundPanel
              key={`session:${sessionData.turn_id}:${sessionData.state}`}
              epoch={epoch}
              turnId={sessionData.turn_id}
              day={sessionData.day ?? activeDay ?? ""}
              active={sessionData.state === "active"}
              committed={false}
              sessionContext
              owner={tab === "memory" ? "memory" : "home"}
            />
          ) : fallbackTurn !== null ? (
            <BackgroundPanel
              key={`committed:${fallbackTurn.turn_id}`}
              epoch={epoch}
              turnId={fallbackTurn.turn_id}
              day={fallbackTurn.day}
              active={false}
              committed
              owner={tab === "memory" ? "memory" : "home"}
            />
          ) : (
            <EmptyState title={t("context.noBackground")} />
          )}
        </div>
      )}
    </div>
  );
}
