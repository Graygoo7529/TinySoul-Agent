import { t, useI18n } from "../../../i18n";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { isTinySoulApiError } from "../../../api/v2/errors";
import type { Preset, PresetSummary } from "../../../api/v2/types";
import { Badge } from "../../../components/ui/Badge";
import { Button, IconButton } from "../../../components/ui/Button";
import { SectionCard } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { Modal } from "../../../components/ui/Modal";
import { SegmentedControl, type SegmentedItem } from "../../../components/ui/SegmentedControl";
import { useConnectionStore } from "../../../store/connectionStore";
import { activationBlocker, selectDraftCount, useConfigDraftStore } from "../draft/store";
import { useSettingsUiStore } from "../uiStore";
import { pageForPath } from "../pages";
import { createPreset, deletePreset, recapturePreset, renamePreset } from "./presetsController";
import { usePresetApplyFlow } from "./PresetApplyDialog";
import { PresetChanges, PresetContent } from "./PresetChanges";
import {
  decodePresetDefinition,
  parseValidationIssues,
  presetScopes,
  primaryMatchedPreset,
  sortPresetsForDisplay,
} from "./presetsModel";

function describeError(error: unknown): string {
  if (isTinySoulApiError(error)) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

export function PlansPage() {
  const { t } = useI18n();
  const presets = useConfigDraftStore((state) => state.presets);
  const draftCount = useConfigDraftStore(selectDraftCount);
  const focusPath = useSettingsUiStore((state) => state.focusPath);
  const clearFocus = useSettingsUiStore((state) => state.clearFocus);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const orderedPresets = sortPresetsForDisplay(presets, draftCount);
  const primaryMatch = primaryMatchedPreset(presets, draftCount);

  useEffect(() => {
    if (focusPath !== null && presets?.some((preset) => preset.id === focusPath)) {
      setSelectedId(focusPath);
      clearFocus();
    }
  }, [focusPath, presets, clearFocus]);

  const selected =
    orderedPresets.find((preset) => preset.id === selectedId) ?? orderedPresets[0] ?? null;

  return (
    <div className="mx-auto flex max-w-5xl flex-col items-start gap-4 p-5 md:flex-row">
      <SectionCard
        title={t("settings.overview.runPlans")}
        description={t("settings.plansDescription")}
        className="w-full shrink-0 md:w-72"
        actions={
          <Button variant="outline" size="xs" onClick={() => setCreating(true)}>
            <Plus size={12} />
            {t("settings.newPlan")}
          </Button>
        }
      >
        {!orderedPresets.length ? (
          <p className="py-2 text-[12px] text-fg-muted">{t("settings.noPlans")}</p>
        ) : (
          <div className="space-y-2">
            {orderedPresets.map((preset) => (
              <PlanListRow
                key={preset.id}
                preset={preset}
                selected={selected?.id === preset.id}
                isEffectiveActive={draftCount === 0 && preset.matches_current}
                isPrimaryMatch={primaryMatch?.id === preset.id}
                onSelect={() => setSelectedId(preset.id)}
              />
            ))}
          </div>
        )}
      </SectionCard>

      <div className="w-full min-w-0 flex-1">
        {selected ? (
          <PlanDetail
            key={selected.id}
            preset={selected}
            isEffectiveActive={draftCount === 0 && selected.matches_current}
            isPrimaryMatch={primaryMatch?.id === selected.id}
          />
        ) : (
          <SectionCard title={t("settings.planEmptyTitle")}>
            <EmptyState
              icon={<SlidersHorizontal size={26} />}
              title={t("settings.planEmptyTitle")}
              description={t("settings.planEmptyDescription")}
              action={
                <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
                  <Plus size={13} />
                  {t("settings.newPlan")}
                </Button>
              }
            />
          </SectionCard>
        )}
      </div>

      {creating && (
        <CaptureDialog
          title={t("settings.newPlan")}
          onClose={() => setCreating(false)}
          onCreated={(preset) => setSelectedId(preset.id)}
        />
      )}
    </div>
  );
}

export function PlanListRow({
  preset,
  selected,
  isEffectiveActive = preset.matches_current,
  isPrimaryMatch = preset.matches_current,
  onSelect,
}: {
  preset: PresetSummary;
  selected: boolean;
  isEffectiveActive?: boolean;
  isPrimaryMatch?: boolean;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  const scopes = presetScopes(preset);
  const issueCount = parseValidationIssues(preset.validation_issues).length;
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`group relative w-full rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
        isPrimaryMatch
          ? selected
            ? "aurora-sheath-calm bg-accent/[0.045] dark:bg-white/[0.045]"
            : "aurora-sheath-calm bg-bg-elev dark:bg-white/[0.03]"
          : selected
            ? "border-accent/45 bg-accent/[0.05] shadow-2xs"
            : "border-line bg-bg-elev hover:border-line-strong hover:bg-hover/60"
      }`}
    >
      {selected && !isPrimaryMatch && (
        <span
          aria-hidden="true"
          className="absolute inset-y-2 left-0 w-[2.5px] rounded-r-full bg-accent/80"
        />
      )}
      <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-fg">
        <span className="min-w-0 flex-1 truncate">{preset.name}</span>
        {isEffectiveActive && (
          <Badge tone="green">
            <Check size={10} />{" "}
            {isPrimaryMatch
              ? t("chat.planActiveMatch")
              : t("settings.overview.matchesCurrent")}
          </Badge>
        )}
        {issueCount > 0 && (
          <Badge tone="yellow">
            <AlertTriangle size={10} /> {issueCount}
          </Badge>
        )}
      </div>
      {preset.description && (
        <p className="mt-1 line-clamp-2 text-[11.5px] leading-4 text-fg-muted">
          {preset.description}
        </p>
      )}
      {scopes.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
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
    </button>
  );
}

function PlanDetail({
  preset,
  isEffectiveActive,
  isPrimaryMatch,
}: {
  preset: PresetSummary;
  isEffectiveActive: boolean;
  isPrimaryMatch: boolean;
}) {
  const { t } = useI18n();
  const clients = useConnectionStore((state) => state.clients);
  const current = useConfigDraftStore((state) => state.saved);
  const blocker = useConfigDraftStore((state) => activationBlocker(state));
  const navigateTo = useSettingsUiStore((state) => state.navigateTo);
  const [detail, setDetail] = useState<Preset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"content" | "changes">("content");
  const [compareNonce, setCompareNonce] = useState(0);
  const [renaming, setRenaming] = useState(false);
  const [recapturing, setRecapturing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!clients) return;
    let cancelled = false;
    setError(null);
    clients.config.getPreset(preset.id).then(
      (value) => {
        if (!cancelled) setDetail(value);
      },
      (cause: unknown) => {
        if (!cancelled) setError(describeError(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [clients, preset.id, preset.updated_at, current, compareNonce]);

  const { requestApply, confirmDialog, applying } = usePresetApplyFlow({
    onReview: () => navigateTo("overview"),
  });
  const definition = decodePresetDefinition(detail?.definition ?? null);
  const issues = parseValidationIssues(detail?.validation_issues ?? preset.validation_issues);
  const scopes = presetScopes(preset);
  const changeCount = detail?.changes?.length ?? 0;

  const tabs: Array<SegmentedItem<"content" | "changes">> = [
    {
      value: "content",
      label: t("settings.planContent"),
    },
    {
      value: "changes",
      label: (
        <>
          <span>{t("settings.planChanges")}</span>
          {detail?.changes !== undefined && changeCount > 0 && (
            <Badge tone="accent" className="font-mono">
              {changeCount}
            </Badge>
          )}
        </>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <SectionCard
        title={preset.name}
        description={preset.description}
        actions={
          <div className="flex items-center gap-1.5">
            <IconButton label={t("settings.rename")} onClick={() => setRenaming(true)}>
              <Pencil size={13} />
            </IconButton>
            <Button variant="outline" size="xs" onClick={() => setRecapturing(true)}>
              <RotateCcw size={12} />
              {t("settings.resave")}
            </Button>
            <IconButton label={t("settings.deletePlan")} onClick={() => setDeleting(true)}>
              <Trash2 size={13} />
            </IconButton>
          </div>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={isEffectiveActive ? "outline" : "primary"}
              size="sm"
              disabled={!clients || blocker !== null || applying}
              loading={applying}
              onClick={() => requestApply(preset)}
            >
              <UploadCloud size={13} />
              {t("settings.applyPlan")}
            </Button>
            {isEffectiveActive && (
              <Badge tone="green">
                <Check size={10} />{" "}
                {isPrimaryMatch
                  ? t("chat.planActiveMatch")
                  : t("settings.overview.matchesCurrent")}
              </Badge>
            )}
            {blocker && <span className="text-[11px] text-warning">{blocker}</span>}
          </div>

          {scopes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-faint">
              <span>{t("settings.planScopesLabel")}</span>
              {scopes.map((scope) => (
                <span
                  key={scope.id}
                  className="rounded bg-bg-sunken px-1.5 py-0.5 text-[10.5px] text-fg-muted ring-1 ring-line/70 ring-inset"
                >
                  {scope.title}
                </span>
              ))}
            </div>
          )}
        </div>

        {issues.length > 0 && (
          <div className="mt-3 space-y-1.5 rounded-lg border border-warning/30 bg-warning-soft/50 px-3 py-2">
            {issues.map((issue, index) => {
              const owner = issue.key ? pageForPath(issue.key) : null;
              return (
                <div
                  key={index}
                  className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-warning"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle size={12} className="shrink-0" />
                    <span>
                      {issue.message}
                      {issue.key && `（${issue.key}）`}
                    </span>
                  </span>
                  {owner && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => navigateTo(owner.id, issue.key)}
                    >
                      {t("settings.viewConfiguration")}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>

      <SectionCard
        title={t("settings.plan")}
        actions={
          <SegmentedControl
            items={tabs}
            value={tab}
            onChange={(nextTab) => {
              setTab(nextTab);
              if (nextTab === "changes") {
                setCompareNonce((n) => n + 1);
              }
            }}
            layoutId={`plan-detail-tabs-${preset.id}`}
            ariaLabel={t("settings.planDetails")}
          />
        }
      >
        {error ? (
          <p className="text-[12px] text-danger">{error}</p>
        ) : !detail ? (
          <div className="flex items-center gap-2 py-2 text-[12px] text-fg-faint">
            <Loader2 size={13} className="animate-spin-slow" />
            {t("settings.loadingPlan")}
          </div>
        ) : tab === "changes" ? (
          <PresetChanges changes={detail.changes} />
        ) : definition ? (
          <PresetContent definition={definition} />
        ) : (
          <p className="text-[12px] text-fg-muted">{t("settings.planUnavailable")}</p>
        )}
      </SectionCard>

      {renaming && <RenameDialog preset={preset} onClose={() => setRenaming(false)} />}
      {recapturing && (
        <CaptureDialog
          title={t("settings.recapturePlan", { name: preset.name })}
          presetId={preset.id}
          initialIncludeBudgets={preset.included_scopes.includes("budgets")}
          onClose={() => setRecapturing(false)}
        />
      )}
      {deleting && <DeleteDialog preset={preset} onClose={() => setDeleting(false)} />}
      {confirmDialog}
    </div>
  );
}

function CaptureDialog({
  title,
  presetId,
  initialIncludeBudgets = true,
  onClose,
  onCreated,
}: {
  title: string;
  presetId?: string;
  initialIncludeBudgets?: boolean;
  onClose: () => void;
  onCreated?: (preset: PresetSummary) => void;
}) {
  useI18n();
  const clients = useConnectionStore((state) => state.clients);
  const draftCount = useConfigDraftStore(selectDraftCount);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [includeBudgets, setIncludeBudgets] = useState(initialIncludeBudgets);
  const [busy, setBusy] = useState(false);
  const creating = presetId === undefined;
  const canSubmit = clients !== null && (!creating || name.trim() !== "") && !busy;

  const submit = async () => {
    if (!clients || !canSubmit) return;
    setBusy(true);
    try {
      if (creating) {
        const result = await createPreset(clients, {
          name,
          description,
          capture: { includeBudgets },
        });
        if (result) {
          onCreated?.(result);
          onClose();
        }
      } else if (await recapturePreset(clients, presetId, { includeBudgets })) {
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <div className="flex flex-col gap-3 text-[12px]">
        {creating && (
          <>
            <label className="flex flex-col gap-1 text-fg-muted">
              <span>{t("settings.name")}</span>
              <input
                type="text"
                autoFocus
                aria-label={t("settings.planName")}
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="h-8 rounded-md border border-line bg-bg px-2.5 text-[12.5px] text-fg outline-none focus:border-accent"
              />
            </label>
            <label className="flex flex-col gap-1 text-fg-muted">
              <span>{t("settings.planDescription")}</span>
              <input
                type="text"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                className="h-8 rounded-md border border-line bg-bg px-2.5 text-[12.5px] text-fg outline-none focus:border-accent"
              />
            </label>
          </>
        )}
        {draftCount > 0 && (
          <div className="rounded-lg border border-warning/30 bg-warning-soft/50 px-3 py-2 text-[11.5px] text-warning">
            {t("settings.planDraftHint")}
          </div>
        )}
        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line bg-bg-sunken/50 px-3 py-2.5">
          <input
            type="checkbox"
            checked={includeBudgets}
            onChange={(event) => setIncludeBudgets(event.target.checked)}
            className="mt-0.5 accent-accent"
          />
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-fg">{t("settings.includeBudget")}</span>
            <span className="mt-0.5 block text-[11px] text-fg-faint">
              {t("settings.planIncludeBudgetHint")}
            </span>
          </span>
        </label>
        <div className="mt-1 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("runtime.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!canSubmit}
            loading={busy}
            onClick={() => void submit()}
          >
            {creating ? t("settings.savePlan") : t("settings.resave")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function RenameDialog({
  preset,
  onClose,
}: {
  preset: PresetSummary;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const clients = useConnectionStore((s) => s.clients);
  const [name, setName] = useState(preset.name);
  const [description, setDescription] = useState(preset.description);
  const [busy, setBusy] = useState(false);
  const canSubmit = clients !== null && name.trim() !== "" && !busy;

  return (
    <Modal title={t("settings.renamePlan", { name: preset.name })} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-[12px] text-fg-muted">
          {t("settings.name")}
          <input
            type="text"
            autoFocus
            aria-label={t("settings.planName")}
            className="h-8 rounded-md border border-line bg-bg px-2.5 text-[12.5px] text-fg outline-none focus:border-accent"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-fg-muted">
          <span>
            {t("settings.description")}{" "}
            <span className="text-fg-faint">{t("settings.optional")}</span>
          </span>
          <input
            type="text"
            className="h-8 rounded-md border border-line bg-bg px-2.5 text-[12.5px] text-fg outline-none focus:border-accent"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <div className="text-[11px] leading-4 text-fg-faint">
          {t("settings.renamingNeverReCapturesTheStoredDefinitionStaysAs")}
        </div>
        <div className="mt-1 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("settings.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!canSubmit}
            loading={busy}
            onClick={() => {
              if (clients === null) return;
              setBusy(true);
              void renamePreset(clients, preset.id, { name, description }).then(
                (ok) => {
                  setBusy(false);
                  if (ok) onClose();
                },
              );
            }}
          >
            {t("settings.save")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function DeleteDialog({
  preset,
  onClose,
}: {
  preset: PresetSummary;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const clients = useConnectionStore((s) => s.clients);
  const [busy, setBusy] = useState(false);

  return (
    <Modal title={t("settings.deletePlanTitle", { name: preset.name })} onClose={onClose}>
      <p className="text-[12.5px] leading-5 text-fg-muted">
        {t("settings.deletePlanConfirm", { name: preset.name })}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t("settings.cancel")}
        </Button>
        <Button
          variant="danger"
          size="sm"
          disabled={clients === null || busy}
          loading={busy}
          onClick={() => {
            if (clients === null) return;
            setBusy(true);
            void deletePreset(clients, preset).then((ok) => {
              setBusy(false);
              if (ok) onClose();
            });
          }}
        >
          {t("settings.deletePlan")}
        </Button>
      </div>
    </Modal>
  );
}
