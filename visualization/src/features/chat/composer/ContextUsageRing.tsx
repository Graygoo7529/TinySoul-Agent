import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { Layers } from "lucide-react";

import { useI18n } from "../../../i18n";
import { Badge } from "../../../components/ui/Badge";
import { useConnectionStore } from "../../../store/connectionStore";
import { useInspectorStore } from "../../../store/inspectorStore";
import { toggleContextDrawer } from "../../context/entries";
import {
  formatCompactTokens,
  formatRatio,
  liveWindowModel,
  modelRows,
} from "../../context/model/windowModel";
import { useSessionContextSync } from "../../context/sessionContextStore";
import { useContextLayout } from "../../context/useContextLayout";

const RING_RADIUS = 7;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Compact Context usage ring in the Composer bottom-right toolbar.
 *
 * - Reflects the User Session Context (`active` live turn, `final` completed
 *   turn snapshot, or `empty` clean track ring right after startup/reload).
 * - Hover/focus reveals a miniature breakdown card; clicking toggles the
 *   `会话语境` Inspector drawer.
 */
export function ContextUsageRing({
  suppressed = false,
}: {
  /** Suppress hover popover when an adjacent toolbar popover (e.g. Run Plans) is open. */
  suppressed?: boolean;
}): ReactElement | null {
  const { t } = useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const connected = useConnectionStore(
    (s) => s.phase === "connected" && s.clients !== null,
  );
  const drawerActive = useInspectorStore((s) =>
    (s.entries[0]?.key ?? "").startsWith("context:"),
  );
  const sessionState = useSessionContextSync(epoch);
  const layoutState = useContextLayout("user");

  const [hovered, setHovered] = useState(false);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (openTimerRef.current !== null) clearTimeout(openTimerRef.current);
      if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
    };
  }, []);

  if (!connected) return null;

  const data = sessionState.data;
  const available = data?.available === true ? data : null;
  const model = available !== null ? liveWindowModel(available) : null;

  const reference =
    available?.window.reference_window_tokens ??
    layoutState.layout?.window.reference_window_tokens ??
    0;
  const triggerRatio =
    available?.window.trigger_ratio ??
    layoutState.layout?.window.trigger_ratio ??
    0.8;
  const triggerTokens =
    available?.window.trigger_tokens ??
    layoutState.layout?.window.trigger_tokens ??
    Math.round(reference * triggerRatio);
  const reserved =
    available?.window.reserved_overhead_tokens ??
    layoutState.layout?.window.reserved_overhead_tokens ??
    0;
  const used = available?.window.used_message_tokens ?? 0;

  const safeRef = Math.max(1, reference);
  const usedRatio = available !== null ? Math.min(1, Math.max(0, used / safeRef)) : 0;
  const effectiveLoad = used + reserved;
  const atDanger = available !== null && triggerTokens > 0 && effectiveLoad >= triggerTokens;
  const atWarning =
    available !== null &&
    !atDanger &&
    triggerTokens > 0 &&
    effectiveLoad >= triggerTokens * 0.85;

  const strokeColor = atDanger
    ? "var(--danger)"
    : atWarning
      ? "var(--warning)"
      : "var(--accent)";

  const dashOffset = RING_CIRCUMFERENCE * (1 - usedRatio);
  const effectiveTriggerRatio =
    reference > 0
      ? Math.max(0, Math.min(1, (triggerTokens - reserved) / safeRef))
      : triggerRatio;
  const triggerAngleRad = effectiveTriggerRatio * 2 * Math.PI - Math.PI / 2;
  const tickX = 9 + RING_RADIUS * Math.cos(triggerAngleRad);
  const tickY = 9 + RING_RADIUS * Math.sin(triggerAngleRad);

  const enterHover = () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (hovered) return;
    if (openTimerRef.current !== null) clearTimeout(openTimerRef.current);
    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null;
      setHovered(true);
    }, 110);
  };

  const leaveHover = () => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setHovered(false);
    }, 90);
  };

  const summaryLabel =
    available !== null
      ? `${t("context.ringTitle")} · ${formatCompactTokens(used)} / ${formatCompactTokens(reference)} (${formatRatio(used / safeRef)})`
      : reference > 0
        ? `${t("context.ringTitle")} · 0 / ${formatCompactTokens(reference)}`
        : t("context.ringTitle");

  const topSegments =
    model !== null
      ? modelRows(model)
          .filter((row) => (row.tokens ?? 0) > 0)
          .sort((a, b) => (b.tokens ?? 0) - (a.tokens ?? 0))
          .slice(0, 3)
      : [];

  return (
    <div
      data-slot="context-usage-ring"
      className="relative"
      onMouseEnter={enterHover}
      onMouseLeave={leaveHover}
    >
      <button
        type="button"
        aria-label={summaryLabel}
        aria-pressed={drawerActive}
        onFocus={enterHover}
        onBlur={leaveHover}
        onClick={() => {
          if (openTimerRef.current !== null) {
            clearTimeout(openTimerRef.current);
            openTimerRef.current = null;
          }
          if (closeTimerRef.current !== null) {
            clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
          }
          setHovered(false);
          toggleContextDrawer(epoch);
        }}
        className={`relative inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
          drawerActive
            ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.04]"
            : "aurora-sheath-hover border-line bg-bg-elev text-fg-muted hover:text-fg"
        }`}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 18 18"
          aria-hidden="true"
          className="overflow-visible"
        >
          {/* Base circular track */}
          <circle
            cx="9"
            cy="9"
            r={RING_RADIUS}
            fill="none"
            stroke="var(--line-strong)"
            strokeWidth="2.1"
            opacity="0.65"
          />
          {/* Progress arc when session context has token usage */}
          {available !== null && used > 0 && (
            <circle
              data-testid="context-ring-arc"
              cx="9"
              cy="9"
              r={RING_RADIUS}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 9 9)"
              opacity={available.state === "final" ? 0.82 : 1}
              className="transition-[stroke-dashoffset,stroke] duration-300"
            />
          )}
          {/* Subtle compaction trigger marker on the track */}
          {reference > 0 && (
            <circle
              cx={tickX}
              cy={tickY}
              r="1"
              fill="var(--fg-faint)"
              opacity="0.75"
            />
          )}
        </svg>
      </button>

      {hovered && !suppressed && (
        <div
          data-testid="context-ring-popover"
          className="glass-elev pointer-events-none absolute right-0 bottom-full z-(--z-drawer) mb-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-line p-3 text-left shadow-pop"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-fg">
              <Layers size={12} className="text-accent" />
              {t("context.sessionTitle")}
            </span>
            {available === null ? (
              <Badge tone="gray">{t("context.stateEmpty")}</Badge>
            ) : available.state === "active" ? (
              <Badge tone="accent">{t("context.stateActive")}</Badge>
            ) : (
              <Badge tone="gray">{t("context.stateFinal")}</Badge>
            )}
          </div>

          {available !== null ? (
            <>
              <div className="mt-2 flex items-baseline justify-between gap-2 font-mono tabular-nums">
                <div>
                  <span className="text-[15px] font-semibold text-fg">
                    {formatCompactTokens(used)}
                  </span>
                  <span className="text-[11.5px] text-fg-faint">
                    {" "}
                    / {formatCompactTokens(reference)}
                  </span>
                </div>
                <span
                  className={`text-[11px] font-medium ${
                    atDanger ? "text-danger" : atWarning ? "text-warning" : "text-accent"
                  }`}
                >
                  {formatRatio(used / safeRef)}
                </span>
              </div>

              {/* Miniature proportional composition strip */}
              {topSegments.length > 0 && (
                <div className="mt-2 space-y-1.5">
                  <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-bg-sunken">
                    {modelRows(model!)
                      .filter((row) => (row.tokens ?? 0) > 0)
                      .map((row) => (
                        <span
                          key={row.id}
                          style={
                            {
                              flexGrow: row.tokens ?? 0,
                              flexBasis: 0,
                              minWidth: 2,
                              "--c": row.presentation.color,
                            } as CSSProperties
                          }
                          className={
                            row.presentation.texture === "hatch"
                              ? "ctx-lane-hatch"
                              : "ctx-lane-solid"
                          }
                        />
                      ))}
                  </div>
                  <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono text-[10.5px] text-fg-muted tabular-nums">
                    {topSegments.map((row) => (
                      <span key={row.id} className="inline-flex items-center gap-1">
                        <span
                          style={{ "--c": row.presentation.color } as CSSProperties}
                          className={`h-1.5 w-1.5 rounded-full ${
                            row.presentation.texture === "hatch"
                              ? "ctx-lane-hatch"
                              : "ctx-lane-solid"
                          }`}
                        />
                        <span className="font-sans text-fg-faint">
                          {row.presentation.label}
                        </span>
                        <span>{formatCompactTokens(row.tokens ?? 0)}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-2 border-t border-line/60 pt-1.5 font-mono text-[10.5px] text-fg-faint tabular-nums">
                {t("context.compactAt", {
                  tokens: formatCompactTokens(triggerTokens),
                  percent: Math.round(triggerRatio * 100),
                })}
              </div>
            </>
          ) : (
            <p className="mt-1.5 text-[11.5px] leading-4 text-fg-muted">
              {reference > 0
                ? t("context.ringEmptyHint", { tokens: formatCompactTokens(reference) })
                : t("context.emptySessionDescription")}
            </p>
          )}

          <div className="mt-1.5 text-[10.5px] text-fg-faint">
            {t("context.ringOpenHint")}
          </div>
        </div>
      )}
    </div>
  );
}
