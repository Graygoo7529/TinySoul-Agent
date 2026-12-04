import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, RotateCcw, Zap } from "lucide-react";

import type { V2Clients } from "../../../api/v2/clients";
import { useI18n } from "../../../i18n";
import { useConnectionStore } from "../../../store/connectionStore";
import { ensureConfigLoaded, loadConfig } from "../../settings/applyController";
import { useConfigDraftStore } from "../../settings/draft/store";
import {
  formatEffortLabel,
  resolveActiveEffortChains,
  useRuntimeEffortStore,
  type ActiveChainModelEffort,
  type ActiveEffortChain,
} from "../../settings/models/reasoningEffortModel";

type PopoverView =
  | { kind: "primary" }
  | { kind: "fallbacks"; profile: string };

/**
 * Chat Composer live reasoning-effort trigger & multi-chain capsule slider popover.
 *
 * - Constant-width `h-7 w-7` icon trigger (`<Zap />`) so adjusting effort levels
 *   never shifts toolbar button anchors.
 * - Calm 1px aurora rim (`.effort-override-sheath`) when any chain model carries
 *   a live override in the active generation.
 * - Multi-chain primary view with strictly right-aligned effort readouts; non-primary
 *   fallback models fold into a fixed-width `›` slot opening a secondary view.
 */
export function ReasoningEffortEntry({
  open: controlledOpen,
  onOpenChange,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
} = {}) {
  const { t } = useI18n();
  const phase = useConnectionStore((s) => s.phase);
  const clients = useConnectionStore((s) => s.clients);
  const connected = phase === "connected" && clients !== null;

  const active = useConfigDraftStore((s) => s.active);
  const supported = useRuntimeEffortStore((s) => s.supported);
  const choices = useRuntimeEffortStore((s) => s.choices);
  const overrides = useRuntimeEffortStore((s) => s.overrides);
  const pending = useRuntimeEffortStore((s) => s.pending);

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;

  useEffect(() => {
    if (clients !== null) ensureConfigLoaded(clients);
  }, [clients]);

  const chains = useMemo(
    () => resolveActiveEffortChains(active, supported, choices, overrides, t),
    [active, supported, choices, overrides, t],
  );

  const updateOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(open) : next;
    if (controlledOpen === undefined) {
      setUncontrolledOpen(resolved);
    }
    onOpenChange?.(resolved);
  };

  if (!connected || clients === null || chains.length === 0) {
    return null;
  }

  const hasAnyOverride = chains.some((chain) => chain.hasLiveOverride);
  const summaryText = chains
    .map(
      (chain) =>
        `${chain.roleLabel}: ${formatEffortLabel(chain.primary.effectiveEffort, t)}`,
    )
    .join(" · ");
  const tooltip = hasAnyOverride
    ? t("chat.effort.tooltipOverridden", { summary: summaryText })
    : t("chat.effort.tooltipIdle");

  return (
    <div data-slot="reasoning-effort-entry" className="relative">
      <button
        type="button"
        title={tooltip}
        aria-label={t("chat.effort.title")}
        aria-expanded={open}
        data-overridden={hasAnyOverride ? "true" : "false"}
        onClick={() => updateOpen((value) => !value)}
        className={`relative inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
          open
            ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.04]"
            : hasAnyOverride
              ? "aurora-sheath effort-override-sheath bg-bg-elev text-accent hover:text-accent-strong"
              : "aurora-sheath-hover border-line bg-bg-elev text-fg-muted hover:text-fg"
        }`}
      >
        <Zap size={13} strokeWidth={1.7} />
      </button>
      {open && (
        <ReasoningEffortPopover
          clients={clients}
          chains={chains}
          hasAnyOverride={hasAnyOverride}
          pending={pending}
          onClose={() => updateOpen(false)}
        />
      )}
    </div>
  );
}

function ReasoningEffortPopover({
  clients,
  chains,
  hasAnyOverride,
  pending,
  onClose,
}: {
  clients: V2Clients;
  chains: ActiveEffortChain[];
  hasAnyOverride: boolean;
  pending: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const patchOverrides = useRuntimeEffortStore((s) => s.patchOverrides);
  const clearOverrides = useRuntimeEffortStore((s) => s.clearOverrides);

  const [view, setView] = useState<PopoverView>({ kind: "primary" });
  const [preview, setPreview] = useState<{
    key: string;
    effort: string;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);

  const fallbackChain =
    view.kind === "fallbacks"
      ? (chains.find((item) => item.profile === view.profile) ?? null)
      : null;

  useEffect(() => {
    if (
      view.kind === "fallbacks" &&
      (fallbackChain === null || fallbackChain.fallbacks.length === 0)
    ) {
      setView({ kind: "primary" });
    }
  }, [view, fallbackChain]);

  useEffect(() => {
    if (view.kind === "fallbacks") {
      backButtonRef.current?.focus();
    }
  }, [view.kind]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (
        event.key === "Backspace" &&
        view.kind === "fallbacks" &&
        !(event.target instanceof HTMLDivElement && event.target.getAttribute("role") === "slider")
      ) {
        event.preventDefault();
        setView({ kind: "primary" });
      }
    };
    const onPointer = (event: MouseEvent) => {
      const root = rootRef.current?.parentElement;
      if (
        root !== null &&
        root !== undefined &&
        !root.contains(event.target as Node)
      ) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [onClose, view.kind]);

  const anyHasFallbacks = chains.some((chain) => chain.fallbacks.length > 0);
  const reloadActive = () => loadConfig(clients);

  const commitSingleModel = (
    profile: string,
    entry: ActiveChainModelEffort,
    chosenEffort: string | null,
  ) => {
    const normalized =
      chosenEffort === null ||
      (entry.baseline !== null && chosenEffort === entry.baseline)
        ? null
        : chosenEffort;
    const currentEffective = entry.liveOverride ?? entry.baseline;
    if (normalized === null && entry.liveOverride === null) return;
    if (normalized !== null && normalized === currentEffective) return;
    void patchOverrides(
      clients,
      [{ profile, model_id: entry.modelId, effort: normalized }],
      reloadActive,
    );
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label={t("chat.effort.title")}
      className="glass-elev animate-glass-in absolute right-0 bottom-full z-(--z-drawer) mb-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-line shadow-pop"
    >
      {fallbackChain === null ? (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Zap size={13} className="shrink-0 text-accent" />
              <span className="truncate text-[12.5px] font-semibold text-fg">
                {t("chat.effort.title")}
              </span>
            </div>
            <button
              type="button"
              data-slot="reset-all-efforts"
              disabled={!hasAnyOverride || pending}
              onClick={() => void clearOverrides(clients, undefined, reloadActive)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent"
            >
              <RotateCcw size={11} />
              <span>{t("chat.effort.resetAll")}</span>
            </button>
          </div>

          <div className="max-h-[min(24rem,60vh)] space-y-3 overflow-y-auto px-3.5 py-3">
            {chains.map((chain) => {
              const previewKey = `${chain.profile}:${chain.primary.modelId}`;
              const activePreview =
                preview?.key === previewKey ? preview.effort : undefined;
              const displayedEffort =
                activePreview ?? chain.primary.effectiveEffort;
              const isOverridden =
                activePreview !== undefined
                  ? activePreview !== chain.primary.baseline
                  : chain.primary.liveOverride !== null;
              const labelText = chain.primary.adjustable
                ? formatEffortLabel(displayedEffort, t)
                : displayedEffort !== null
                  ? formatEffortLabel(displayedEffort, t)
                  : "—";

              return (
                <div
                  key={chain.profile}
                  data-chain-profile={chain.profile}
                  className="space-y-1.5"
                >
                  <div className="flex items-center gap-2">
                    <div
                      className="flex min-w-0 flex-1 items-baseline gap-1.5"
                      title={
                        chain.roleSubtitle !== null
                          ? `${chain.profile} · ${chain.roleSubtitle}`
                          : chain.profile
                      }
                    >
                      <span className="shrink-0 text-[12px] font-medium text-fg">
                        {chain.roleLabel}
                      </span>
                      <span className="truncate font-mono text-[11px] text-fg-faint">
                        {chain.primary.modelId}
                      </span>
                    </div>
                    <span
                      data-slot="effort-value-label"
                      className={`shrink-0 text-right text-[12px] font-semibold tabular-nums transition-colors ${
                        !chain.primary.adjustable
                          ? "font-normal text-fg-faint"
                          : isOverridden
                            ? "text-accent"
                            : "text-fg"
                      }`}
                    >
                      {labelText}
                    </span>
                    {anyHasFallbacks &&
                      (chain.fallbacks.length > 0 ? (
                        <button
                          type="button"
                          data-slot="open-fallbacks"
                          aria-label={t("chat.effort.openFallbacks", {
                            count: chain.fallbacks.length,
                          })}
                          title={t("chat.effort.openFallbacks", {
                            count: chain.fallbacks.length,
                          })}
                          onClick={() =>
                            setView({ kind: "fallbacks", profile: chain.profile })
                          }
                          className={`inline-flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded transition-colors hover:bg-hover ${
                            chain.hasFallbackOverride
                              ? "text-accent hover:text-accent-strong"
                              : "text-fg-faint hover:text-fg"
                          }`}
                        >
                          <ChevronRight size={13} />
                        </button>
                      ) : (
                        <span
                          data-slot="fallback-spacer"
                          className="h-4.5 w-4.5 shrink-0"
                          aria-hidden="true"
                        />
                      ))}
                  </div>

                  {chain.primary.adjustable ? (
                    <DiscreteEffortSlider
                      ariaLabel={`${chain.roleLabel} (${chain.primary.modelId})`}
                      choices={chain.primary.choices}
                      baseline={chain.primary.baseline}
                      liveOverride={chain.primary.liveOverride}
                      disabled={pending}
                      onPreviewChange={(nextPreview) =>
                        setPreview(
                          nextPreview === undefined
                            ? null
                            : { key: previewKey, effort: nextPreview },
                        )
                      }
                      onCommit={(chosen) =>
                        commitSingleModel(chain.profile, chain.primary, chosen)
                      }
                    />
                  ) : (
                    <div className="flex h-6 items-center rounded-full border border-dashed border-line bg-bg-sunken/50 px-3 text-[11px] text-fg-faint">
                      {t("chat.effort.fixedMode")}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-line px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-1">
              <button
                ref={backButtonRef}
                type="button"
                data-slot="back-to-primary"
                aria-label={t("chat.effort.backToPrimary")}
                title={t("chat.effort.backToPrimary")}
                onClick={() => setView({ kind: "primary" })}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="truncate text-[12.5px] font-semibold text-fg">
                {t("chat.effort.fallbacksTitle", {
                  chain: fallbackChain.roleLabel,
                })}
              </span>
            </div>
            <button
              type="button"
              data-slot="reset-fallback-efforts"
              aria-label={t("chat.effort.resetFallbacks")}
              title={t("chat.effort.resetFallbacks")}
              disabled={!fallbackChain.hasFallbackOverride || pending}
              onClick={() => {
                const patches = fallbackChain.fallbacks
                  .filter((item) => item.liveOverride !== null)
                  .map((item) => ({
                    profile: fallbackChain.profile,
                    model_id: item.modelId,
                    effort: null,
                  }));
                void patchOverrides(clients, patches, reloadActive);
              }}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent"
            >
              <RotateCcw size={12} />
            </button>
          </div>

          <div className="max-h-[min(24rem,60vh)] space-y-3 overflow-y-auto px-3.5 py-3">
            {fallbackChain.fallbacks.map((entry) => {
              const previewKey = `${fallbackChain.profile}:${entry.modelId}`;
              const activePreview =
                preview?.key === previewKey ? preview.effort : undefined;
              const displayedEffort = activePreview ?? entry.effectiveEffort;
              const isOverridden =
                activePreview !== undefined
                  ? activePreview !== entry.baseline
                  : entry.liveOverride !== null;

              if (!entry.adjustable) {
                return (
                  <div
                    key={entry.modelId}
                    data-fallback-model={entry.modelId}
                    className="flex items-center justify-between gap-2 pt-0.5"
                  >
                    <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
                      <span className="shrink-0 font-mono text-[11px] font-medium text-fg-muted">
                        #{entry.position}
                      </span>
                      <span className="truncate font-mono text-[11.5px] text-fg-muted">
                        {entry.modelId}
                      </span>
                    </div>
                    <span
                      data-slot="effort-value-label"
                      className="shrink-0 rounded-full border border-dashed border-line bg-bg-sunken/60 px-2.5 py-0.5 text-[10.5px] text-fg-faint"
                    >
                      {t("chat.effort.fixedMode")}
                    </span>
                  </div>
                );
              }

              const labelText = formatEffortLabel(displayedEffort, t);

              return (
                <div
                  key={entry.modelId}
                  data-fallback-model={entry.modelId}
                  className="space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
                      <span className="shrink-0 font-mono text-[11px] font-medium text-fg-muted">
                        #{entry.position}
                      </span>
                      <span className="truncate font-mono text-[11.5px] text-fg">
                        {entry.modelId}
                      </span>
                    </div>
                    <span
                      data-slot="effort-value-label"
                      className={`shrink-0 text-right text-[12px] font-semibold tabular-nums ${
                        isOverridden ? "text-accent" : "text-fg"
                      }`}
                    >
                      {labelText}
                    </span>
                  </div>

                  <DiscreteEffortSlider
                    ariaLabel={`#${entry.position} ${entry.modelId}`}
                    choices={entry.choices}
                    baseline={entry.baseline}
                    liveOverride={entry.liveOverride}
                    disabled={pending}
                    onPreviewChange={(nextPreview) =>
                      setPreview(
                        nextPreview === undefined
                          ? null
                          : { key: previewKey, effort: nextPreview },
                      )
                    }
                    onCommit={(chosen) =>
                      commitSingleModel(fallbackChain.profile, entry, chosen)
                    }
                  />
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Discrete capsule slider (inspired by reference/design/chat-reasoning.png)
// ---------------------------------------------------------------------------

const THUMB_PX = 18;
const HALF_THUMB_PX = THUMB_PX / 2;

function stopRatio(index: number, count: number): number {
  if (count <= 1) return 0.5;
  return index / (count - 1);
}

export function DiscreteEffortSlider({
  ariaLabel,
  choices,
  baseline,
  liveOverride,
  disabled = false,
  onPreviewChange,
  onCommit,
}: {
  ariaLabel: string;
  choices: string[];
  baseline: string | null;
  liveOverride: string | null;
  disabled?: boolean;
  onPreviewChange?: (effort: string | undefined) => void;
  onCommit: (effort: string | null) => void;
}) {
  const { t } = useI18n();
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const effectiveEffort = liveOverride ?? baseline;
  const committedIndex =
    effectiveEffort !== null ? choices.indexOf(effectiveEffort) : -1;
  const baselineIndex = baseline !== null ? choices.indexOf(baseline) : -1;

  const activeIndex =
    dragIndex !== null
      ? dragIndex
      : committedIndex >= 0
        ? committedIndex
        : null;
  const currentChoice =
    activeIndex !== null ? (choices[activeIndex] ?? null) : null;
  const isOverridden =
    dragIndex !== null
      ? currentChoice !== baseline
      : liveOverride !== null;

  const resolveIndexFromClientX = (clientX: number): number => {
    const element = trackRef.current;
    if (element === null || choices.length <= 1) return 0;
    const rect = element.getBoundingClientRect();
    const usableWidth = rect.width - 2 - THUMB_PX;
    if (usableWidth <= 0) return 0;
    const offset = clientX - rect.left - 1 - HALF_THUMB_PX;
    const clamped = Math.max(0, Math.min(1, offset / usableWidth));
    return Math.round(clamped * (choices.length - 1));
  };

  const finishDrag = (finalIndex: number | null) => {
    setDragIndex(null);
    onPreviewChange?.(undefined);
    if (finalIndex === null) return;
    const chosen = choices[finalIndex];
    if (chosen !== undefined) onCommit(chosen);
  };

  const activeRatio =
    activeIndex !== null ? stopRatio(activeIndex, choices.length) : null;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      aria-valuemin={0}
      aria-valuemax={Math.max(0, choices.length - 1)}
      aria-valuenow={activeIndex ?? undefined}
      aria-valuetext={formatEffortLabel(currentChoice ?? effectiveEffort, t)}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        const nextIndex = resolveIndexFromClientX(event.clientX);
        setDragIndex(nextIndex);
        onPreviewChange?.(choices[nextIndex]);
      }}
      onPointerMove={(event) => {
        if (dragIndex === null || disabled) return;
        const nextIndex = resolveIndexFromClientX(event.clientX);
        if (nextIndex !== dragIndex) {
          setDragIndex(nextIndex);
          onPreviewChange?.(choices[nextIndex]);
        }
      }}
      onPointerUp={(event) => {
        if (dragIndex === null) return;
        const nextIndex = resolveIndexFromClientX(event.clientX);
        finishDrag(nextIndex);
      }}
      onPointerCancel={() => {
        setDragIndex(null);
        onPreviewChange?.(undefined);
      }}
      onKeyDown={(event) => {
        if (disabled || choices.length === 0) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
          event.preventDefault();
          const next =
            activeIndex === null
              ? choices.length - 1
              : Math.max(0, activeIndex - 1);
          onCommit(choices[next] ?? null);
        } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
          event.preventDefault();
          const next =
            activeIndex === null
              ? 0
              : Math.min(choices.length - 1, activeIndex + 1);
          onCommit(choices[next] ?? null);
        } else if (event.key === "Home") {
          event.preventDefault();
          onCommit(choices[0] ?? null);
        } else if (event.key === "End") {
          event.preventDefault();
          onCommit(choices[choices.length - 1] ?? null);
        } else if (
          (event.key === "Backspace" || event.key === "Delete") &&
          liveOverride !== null
        ) {
          event.preventDefault();
          event.stopPropagation();
          onCommit(null);
        }
      }}
      className={`relative h-6 w-full touch-none rounded-full border border-line-strong/75 bg-bg-sunken select-none focus-ring ${
        disabled ? "cursor-not-allowed opacity-55" : "cursor-pointer"
      }`}
    >
      <div className="pointer-events-none absolute inset-0.5">
        {activeRatio !== null && (
          <div
            data-slot="slider-fill"
            style={{
              width: `calc(${THUMB_PX}px + ${activeRatio * 100}% - ${activeRatio * THUMB_PX}px)`,
            }}
            className={`absolute inset-y-0 left-0 rounded-full ${
              dragIndex === null
                ? "transition-[width,background-color] duration-120 ease-out"
                : ""
            } ${
              isOverridden
                ? "bg-accent/22 dark:bg-accent/28"
                : "bg-fg/13 dark:bg-fg/20"
            }`}
          />
        )}

        {choices.map((choice, index) => {
          const ratio = stopRatio(index, choices.length);
          const isBaselineAnchor =
            isOverridden && baselineIndex === index && activeIndex !== index;
          const isCoveredByThumb = activeIndex === index;
          const isInsideFill = activeIndex !== null && index < activeIndex;

          return (
            <span
              key={choice}
              data-slot="slider-stop"
              data-choice={choice}
              data-baseline-anchor={isBaselineAnchor ? "true" : undefined}
              style={{
                left: `calc(${HALF_THUMB_PX}px + ${ratio * 100}% - ${ratio * THUMB_PX}px)`,
              }}
              className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity ${
                isCoveredByThumb
                  ? "h-1.5 w-1.5 opacity-0"
                  : isBaselineAnchor
                    ? "h-2.5 w-2.5 bg-bg-sunken ring-[1.5px] ring-fg-muted/70"
                    : isInsideFill
                      ? isOverridden
                        ? "h-1 w-1 bg-accent/65"
                        : "h-1 w-1 bg-fg/40 dark:bg-fg/55"
                      : "h-1 w-1 bg-fg-faint/65"
              }`}
            />
          );
        })}

        {activeRatio !== null && (
          <span
            data-slot="slider-thumb"
            style={{
              left: `calc(${activeRatio * 100}% - ${activeRatio * THUMB_PX}px)`,
            }}
            className={`absolute top-0 h-4.5 w-4.5 rounded-full bg-bg-elev shadow-sm ring-1 dark:bg-fg ${
              dragIndex === null ? "transition-[left] duration-120 ease-out" : ""
            } ${
              isOverridden
                ? "ring-accent/70 dark:ring-accent"
                : "ring-line-strong dark:ring-white/30"
            }`}
          />
        )}
      </div>
    </div>
  );
}
