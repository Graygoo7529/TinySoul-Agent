import { useI18n } from "../../../i18n";

/**
 * The Composer run-plan quick entry.
 *
 * Clean icon-only trigger (`SlidersHorizontal`, distinct from TopBar's
 * Context `Layers` icon), opening a refined popover that shares the same
 * comparison and draft confirmation flow as `Settings → 运行方案`.
 */

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Settings2,
  SlidersHorizontal,
} from "lucide-react";

import type { Preset, PresetSummary } from "../../../api/v2/types";
import { refreshConnectionStatus } from "../../../app/connection";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { useAppStore } from "../../../store/appStore";
import { useConnectionStore } from "../../../store/connectionStore";
import { ensureConfigLoaded } from "../../settings/applyController";
import {
  activationBlocker,
  selectDraftCount,
  useConfigDraftStore,
} from "../../settings/draft/store";
import { useSettingsUiStore } from "../../settings/uiStore";
import { usePresetApplyFlow } from "../../settings/presets/PresetApplyDialog";
import {
  decodePresetDefinition,
  parseValidationIssues,
  presetScopes,
  primaryMatchedPreset,
  sortPresetsForDisplay,
} from "../../settings/presets/presetsModel";
import {
  PresetChanges,
  PresetContent,
  PresetMatchBadge,
} from "../../settings/presets/PresetChanges";

export function PresetEntry({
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
  const loadPhase = useConfigDraftStore((s) => s.loadPhase);
  const loadError = useConfigDraftStore((s) => s.loadError);
  const presets = useConfigDraftStore((s) => s.presets);
  const draftCount = useConfigDraftStore(selectDraftCount);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;

  useEffect(() => {
    if (clients !== null) ensureConfigLoaded(clients);
  }, [clients]);

  const updateOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(open) : next;
    if (controlledOpen === undefined) {
      setUncontrolledOpen(resolved);
    }
    onOpenChange?.(resolved);
  };

  if (!connected) return null;

  const matched = primaryMatchedPreset(presets, draftCount);
  const orderedPresets = sortPresetsForDisplay(presets, draftCount);
  const pillLabel = matched
    ? matched.name
    : presets !== null && presets.length > 0
      ? t("chat.planShortCustom")
      : t("settings.overview.runPlans");
  const buttonTitle = matched
    ? t("chat.planTooltipMatched", { name: matched.name })
    : presets !== null && presets.length > 0
      ? `${t("settings.overview.runPlans")} · ${t("chat.planCustomState")}`
      : t("settings.overview.runPlans");

  return (
    <div data-slot="preset-entry" className="relative">
      <button
        type="button"
        title={buttonTitle}
        aria-label={t("settings.overview.runPlans")}
        aria-expanded={open}
        onClick={() => updateOpen((value) => !value)}
        className={`relative inline-flex h-7 max-w-38 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors ${
          open
            ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.04]"
            : "aurora-sheath-hover border-line bg-bg-elev text-fg-muted hover:text-fg"
        }`}
      >
        {loadPhase === "loading" && presets === null ? (
          <Loader2 size={13} className="shrink-0 animate-spin-slow" />
        ) : (
          <SlidersHorizontal size={13} strokeWidth={1.7} className="shrink-0" />
        )}
        <span className="truncate">{pillLabel}</span>
      </button>
      {open && (
        <PresetPopover
          presets={orderedPresets}
          matched={matched}
          draftCount={draftCount}
          loadError={loadError}
          onClose={() => updateOpen(false)}
        />
      )}
    </div>
  );
}

function PresetPopover({
  presets,
  matched,
  draftCount,
  loadError,
  onClose,
}: {
  presets: PresetSummary[];
  matched: PresetSummary | null;
  draftCount: number;
  loadError: string | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const blocker = useConfigDraftStore((state) => activationBlocker(state));
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (blocker !== null && useConfigDraftStore.getState().applyPhase === "idle") {
      void refreshConnectionStatus();
    }
    // Probe live /v2/status once on open when cached activity appears busy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { requestApply, confirmDialog, applying, previewing } = usePresetApplyFlow({
    onReview: () => goToSettings("overview"),
  });

  function goToSettings(page: "plans" | "overview" = "plans") {
    useAppStore.getState().setActiveTab("settings");
    useSettingsUiStore.getState().navigateTo(page);
    onClose();
  }

  useEffect(() => {
    if (previewing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onPointer = (event: MouseEvent) => {
      const root = rootRef.current?.parentElement;
      if (root !== null && root !== undefined && !root.contains(event.target as Node)) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [onClose, previewing]);

  return (
    <div
      ref={rootRef}
      className="glass-elev animate-glass-in absolute right-0 bottom-full z-(--z-drawer) mb-2 w-88 max-w-[calc(100vw-2rem)] rounded-xl border border-line shadow-pop"
    >
      <div className="flex items-center gap-2 border-b border-line px-3.5 py-2.5">
        <SlidersHorizontal size={13} className="shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[12.5px] font-semibold text-fg">
              {t("settings.overview.runPlans")}
            </span>
            {presets.length > 0 && (
              <span className="truncate text-[10.5px] text-fg-faint">
                ·{" "}
                {matched
                  ? t("chat.planCurrentLabel", { name: matched.name })
                  : t("chat.planCustomState")}
              </span>
            )}
          </div>
        </div>
        <Button variant="ghost" size="xs" onClick={() => goToSettings("plans")}>
          <Settings2 size={12} /> {t("settings.overview.managePlans")}
        </Button>
      </div>

      {blocker !== null && (
        <div className="border-b border-line bg-bg-sunken/50 px-3.5 py-2 text-[11px] leading-4 text-fg-faint">
          {t("chat.planApplyFailed")}
          {blocker}
        </div>
      )}
      {loadError !== null && (
        <div className="border-b border-line bg-warning-soft/50 px-3.5 py-2 text-[11px] leading-4 text-warning">
          {t("chat.configRefreshFailed")}
          {loadError}
        </div>
      )}

      <div className="max-h-[min(27rem,64vh)] space-y-1 overflow-y-auto px-2 pt-2 pb-2.5">
        {presets.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-[12px] text-fg-muted">
            {t("chat.noPlans")}
          </div>
        ) : (
          presets.map((preset) => (
            <PresetPopoverRow
              key={`${preset.id}:${preset.updated_at}`}
              preset={preset}
              isEffectiveActive={draftCount === 0 && preset.matches_current}
              isPrimaryMatch={matched?.id === preset.id}
              expanded={expandedId === preset.id}
              onToggle={() =>
                setExpandedId((current) =>
                  current === preset.id ? null : preset.id,
                )
              }
              applyDisabledReason={blocker}
              applying={applying}
              onApply={() => requestApply(preset)}
            />
          ))
        )}
      </div>
      {confirmDialog}
    </div>
  );
}

function PresetPopoverRow({
  preset,
  isEffectiveActive,
  isPrimaryMatch,
  expanded,
  onToggle,
  applyDisabledReason,
  applying,
  onApply,
}: {
  preset: PresetSummary;
  isEffectiveActive: boolean;
  isPrimaryMatch: boolean;
  expanded: boolean;
  onToggle: () => void;
  applyDisabledReason: string | null;
  applying: boolean;
  onApply: () => void;
}) {
  const { t } = useI18n();
  const issueCount = parseValidationIssues(preset.validation_issues).length;
  const applicable = applyDisabledReason === null && issueCount === 0;
  const scopes = presetScopes(preset);

  return (
    <div
      className={`relative rounded-lg border px-2.5 py-1.5 transition-colors ${
        isPrimaryMatch
          ? "aurora-sheath-calm bg-bg-elev dark:bg-white/[0.03]"
          : isEffectiveActive
            ? "border-line-strong/80 bg-bg-elev/80"
            : expanded
              ? "border-line-strong bg-bg-elev"
              : "border-transparent hover:border-line hover:bg-hover/60"
      }`}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          onClick={onToggle}
          title={expanded ? t("chat.hidePlanDetails") : t("settings.planContent")}
        >
          {expanded ? (
            <ChevronDown size={13} className="shrink-0 text-accent" />
          ) : (
            <ChevronRight size={13} className="shrink-0 text-fg-faint" />
          )}
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-fg">
            {preset.name}
          </span>
        </button>
        {issueCount > 0 && (
          <Badge tone="yellow" title={t("chat.planInvalid")}>
            <AlertTriangle size={10} /> {issueCount}
          </Badge>
        )}
        {isEffectiveActive ? (
          <PresetMatchBadge isPrimaryMatch={isPrimaryMatch} />
        ) : (
          <Button
            variant="outline"
            size="xs"
            disabled={!applicable}
            loading={applying}
            title={applyDisabledReason ?? t("chat.reviewPlan")}
            onClick={onApply}
          >
            {t("common.apply")}
          </Button>
        )}
      </div>

      {preset.description !== "" && (
        <div className="mt-0.5 line-clamp-1 pl-5 text-[11px] text-fg-muted">
          {preset.description}
        </div>
      )}
      {scopes.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1 pl-5">
          {scopes.map((scope) => (
            <span
              key={scope.id}
              className="rounded bg-bg-sunken px-1.5 py-px text-[10px] text-fg-faint ring-1 ring-line/70 ring-inset"
            >
              {scope.title}
            </span>
          ))}
        </div>
      )}
      {expanded && <PresetRowDetail preset={preset} />}
    </div>
  );
}

/** Stored declarations & diff preview, loaded when a row is expanded. */
function PresetRowDetail({ preset }: { preset: PresetSummary }) {
  const { t } = useI18n();
  const clients = useConnectionStore((s) => s.clients);
  const current = useConfigDraftStore((state) => state.saved);
  const [detail, setDetail] = useState<Preset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"content" | "changes">("content");

  useEffect(() => {
    if (clients === null) return;
    let cancelled = false;
    setDetail(null);
    setError(null);
    clients.config.getPreset(preset.id).then(
      (value) => {
        if (!cancelled) setDetail(value);
      },
      (cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [clients, preset.id, preset.updated_at, current]);

  if (error !== null) {
    return (
      <div className="mt-2 rounded-md bg-danger-soft px-2.5 py-1.5 text-[11px] text-danger">
        {t("chat.planReadFailedDetail")} {error}
      </div>
    );
  }
  if (detail === null) {
    return (
      <div className="mt-2 flex items-center gap-1.5 px-2 py-1 text-[11px] text-fg-faint">
        <Loader2 size={11} className="animate-spin-slow" />
        {t("chat.planLoading")}
      </div>
    );
  }

  const definition = decodePresetDefinition(detail.definition);
  const changeCount = detail.changes?.length ?? 0;

  return (
    <div className="mt-2 rounded-lg border border-line bg-bg-sunken/70 p-2.5 text-[11px]">
      {detail.changes !== undefined && changeCount > 0 && (
        <div className="mb-2 flex items-center gap-1 border-b border-line/70 pb-1.5">
          <button
            type="button"
            onClick={() => setView("content")}
            className={`rounded px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
              view === "content"
                ? "bg-bg-elev text-accent ring-1 ring-accent/30"
                : "text-fg-muted hover:text-fg"
            }`}
          >
            {t("settings.planContent")}
          </button>
          <button
            type="button"
            onClick={() => setView("changes")}
            className={`rounded px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
              view === "changes"
                ? "bg-bg-elev text-accent ring-1 ring-accent/30"
                : "text-fg-muted hover:text-fg"
            }`}
          >
            {t("settings.planChangesCount", { count: changeCount })}
          </button>
        </div>
      )}
      {view === "changes" ? (
        <PresetChanges changes={detail.changes} compact />
      ) : definition !== null ? (
        <PresetContent definition={definition} />
      ) : (
        <div className="text-fg-faint">{t("chat.planReadFailed")}</div>
      )}
    </div>
  );
}
