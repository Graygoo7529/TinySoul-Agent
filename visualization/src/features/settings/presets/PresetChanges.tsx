import { t, useI18n, translatedField } from "../../../i18n";
import { ArrowRight, Check, ExternalLink } from "lucide-react";
import type { JsonValue, PresetChange } from "../../../api/v2/types";
import { isPlainRecord } from "../draft/model";
import { useConfigDraftStore } from "../draft/store";
import { useSettingsUiStore } from "../uiStore";
import { pageForPath } from "../pages";
import { settingsTitle } from "../labels";
import { InlineDisclosure } from "../../../components/ui/Collapsible";
import { budgetSummary, type PresetDefinitionView } from "./presetsModel";

/**
 * Shared match badge for Run Plans across Composer popover, Settings overview,
 * and PlansPage: primary active preset uses a pure aurora-indigo sheath
 * capsule (`✦ 当前生效`), while secondary coinciding presets degrade to a calm
 * neutral hairline pill (`✓ 匹配当前配置`).
 */
export function PresetMatchBadge({ isPrimaryMatch }: { isPrimaryMatch: boolean }) {
  const { t } = useI18n();
  if (isPrimaryMatch) {
    return (
      <span className="aurora-sheath-calm relative inline-flex shrink-0 items-center gap-1 rounded-full border bg-accent/[0.06] px-2 py-0.5 text-[11px] leading-4 font-medium whitespace-nowrap text-accent dark:bg-accent/[0.11]">
        <svg
          width={9.5}
          height={9.5}
          viewBox="0 0 10 10"
          aria-hidden="true"
          className="shrink-0"
        >
          <path
            d="M5 0.6 L6.12 3.88 L9.4 5 L6.12 6.12 L5 9.4 L3.88 6.12 L0.6 5 L3.88 3.88 Z"
            fill="currentColor"
          />
        </svg>
        {t("chat.planActiveMatch")}
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-bg-sunken/70 px-2 py-0.5 text-[10.5px] leading-4 font-medium whitespace-nowrap text-fg-muted dark:bg-white/[0.04]">
      <Check size={10} strokeWidth={2} className="shrink-0 text-fg-faint" />
      {t("settings.overview.matchesCurrent")}
    </span>
  );
}

function valueText(value: JsonValue): string {
  if (value === null) return t("settings.defaultValue");
  if (Array.isArray(value)) {
    if (value.length === 0) return t("settings.emptyList");
    if (
      value.every(
        (item) => isPlainRecord(item) && typeof item.consumer === "string",
      )
    ) {
      return value
        .map((item) => {
          const rec = item as Record<string, JsonValue>;
          return `${String(rec.consumer)}: ${String(rec.target ?? rec.implementation ?? "—")}`;
        })
        .join(" · ");
    }
    return value.map(valueText).join(" → ");
  }
  if (typeof value === "object") return Object.entries(value).map(([key, item]) => `${key}: ${valueText(item)}`).join("；");
  return String(value);
}

function FieldName({ path }: { path: string }) {
  const { locale } = useI18n();
  const catalog = useConfigDraftStore((state) => state.catalog);
  const field = translatedField(catalog, path, locale);
  return <span title={path}>{field?.title ?? path}</span>;
}

export function PresetChanges({
  changes,
  compact = false,
}: {
  changes: PresetChange[] | undefined;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);

  if (changes === undefined) {
    return <p className="text-[12px] text-fg-muted">{t("settings.planCompareFailed")}</p>;
  }
  if (changes.length === 0) {
    return <p className="text-[12px] text-fg-muted">{t("settings.planMatches")}</p>;
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-bg-elev">
      <table className="w-full text-left text-[12px]">
        <thead>
          <tr className="border-b border-line bg-bg-sunken/60 text-[11px] font-medium text-fg-muted">
            <th className={compact ? "px-2.5 py-1.5" : "px-3 py-2"}>{t("settings.configItem")}</th>
            <th className={compact ? "px-2.5 py-1.5" : "px-3 py-2"}>{t("settings.currentValue")}</th>
            <th className={compact ? "px-2.5 py-1.5" : "px-3 py-2"}>{t("settings.planValue")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/60">
          {changes.map((change) => {
            const joinedPath = change.path.join(".");
            const ownerPage = !compact ? pageForPath(joinedPath) : null;
            return (
              <tr
                key={JSON.stringify(change.path)}
                className="align-top transition-colors hover:bg-hover/40"
              >
                <td className={`break-all ${compact ? "px-2.5 py-1.5" : "px-3 py-2.5"}`}>
                  <div className="flex items-center gap-1.5 font-medium text-fg">
                    <FieldName path={joinedPath} />
                    {ownerPage !== null && (
                      <button
                        type="button"
                        title={settingsTitle(ownerPage)}
                        onClick={() => navigateTo(ownerPage.id, joinedPath)}
                        className="inline-flex text-fg-faint transition-colors hover:text-accent"
                      >
                        <ExternalLink size={11} />
                      </button>
                    )}
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-fg-faint">
                    {change.path.join(" / ")}
                  </div>
                </td>
                <td className={`break-words font-mono ${compact ? "px-2.5 py-1.5" : "px-3 py-2.5"}`}>
                  <span className="inline-block rounded bg-bg-sunken px-1.5 py-0.5 text-[11px] text-fg-muted ring-1 ring-line/70 ring-inset">
                    {change.before === null ? t("settings.notSet") : valueText(change.before)}
                  </span>
                </td>
                <td className={`break-words font-mono ${compact ? "px-2.5 py-1.5" : "px-3 py-2.5"}`}>
                  <span className="inline-flex flex-wrap items-center gap-1">
                    <ArrowRight size={11} className="shrink-0 text-fg-faint" />
                    {change.before === null && change.after !== null && (
                      <span className="rounded bg-success/[0.07] px-1.5 py-0.5 font-sans text-[10px] font-medium text-success ring-1 ring-success/25 ring-inset dark:bg-success/[0.09] dark:ring-success/28">
                        {t("settings.newBadge")}
                      </span>
                    )}
                    <span className="inline-block rounded bg-accent-soft/60 px-1.5 py-0.5 text-[11px] font-medium text-fg ring-1 ring-accent/25 ring-inset">
                      {valueText(change.after)}
                    </span>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ValueRow({ path, value, label }: { path: string; value: JsonValue; label?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-1 text-[12px]">
      <span className="break-all text-fg-muted">{label ?? <FieldName path={path} />}</span>
      <span className="break-all rounded bg-bg-sunken px-1.5 py-0.5 font-mono text-[11.5px] text-fg ring-1 ring-line/60 ring-inset">
        {valueText(value)}
      </span>
    </div>
  );
}

/** Actual declarations, shared by the plans page and the chat quick entry. */
export function PresetContent({ definition }: { definition: PresetDefinitionView }) {
  useI18n();
  const tasks = definition.values["llm.tasks"];
  const bindings = definition.values["action.models.bindings"];
  const budgets = budgetSummary(definition);
  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <div className="text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
          {t("settings.taskChains")}
        </div>
        {isPlainRecord(tasks) &&
          Object.entries(tasks).map(
            ([id, task]) =>
              isPlainRecord(task) && (
                <div
                  key={id}
                  className="rounded-lg border border-line bg-bg-elev px-3 py-2"
                >
                  <ValueRow
                    path={`llm.tasks.${id}.models`}
                    label={id}
                    value={task.models ?? null}
                  />
                  <InlineDisclosure title={t("settings.callParams")}>
                    {Object.entries(task)
                      .filter(([key]) => key !== "models")
                      .map(([key, value]) => (
                        <ValueRow
                          key={key}
                          path={`llm.tasks.${id}.${key}`}
                          value={value}
                        />
                      ))}
                    <p className="mt-1 text-[11px] text-fg-faint">
                      {t("settings.defaultParameters")}
                    </p>
                  </InlineDisclosure>
                </div>
              ),
          )}
      </section>

      <section className="space-y-2">
        <div className="text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
          {t("settings.routing")}
        </div>
        <div className="rounded-lg border border-line bg-bg-elev px-3 py-2">
          {["loop.cycle.phase1_task_profile", "loop.cycle.phase2_task_profile"]
            .filter((path) => path in definition.values)
            .map((path) => (
              <ValueRow key={path} path={path} value={definition.values[path]} />
            ))}
          {Array.isArray(bindings) &&
            bindings.map(
              (binding, index) =>
                isPlainRecord(binding) && (
                  <div
                    key={String(binding.consumer ?? index)}
                    className="my-2 rounded-md border border-line/80 bg-bg-sunken/50 px-2.5 py-1.5"
                  >
                    <div className="mb-1 break-all font-mono text-[11px] font-medium text-fg">
                      {String(binding.consumer)}
                    </div>
                    <ValueRow
                      path="implementation"
                      label={t("settings.implementation")}
                      value={binding.implementation ?? null}
                    />
                    <ValueRow
                      path="target"
                      label={t("settings.target")}
                      value={binding.target ?? null}
                    />
                    {isPlainRecord(binding.options) &&
                      Object.keys(binding.options).length > 0 && (
                        <ValueRow
                          path="options"
                          label={t("settings.parameters")}
                          value={binding.options}
                        />
                      )}
                  </div>
                ),
            )}
          {Object.entries(definition.retrieval)
            .filter(([, fields]) => "query.channels" in fields)
            .map(([consumer, fields]) => (
              <ValueRow
                key={consumer}
                path={`action.retrieval.${consumer}.query.channels`}
                label={t("settings.retrievalChannelsFor", { consumer })}
                value={fields["query.channels"]}
              />
            ))}
        </div>
      </section>

      <section className="space-y-2">
        <div className="text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
          {t("settings.scope.budgets")}
        </div>
        {definition.includeBudgets ? (
          <div className="rounded-lg border border-line bg-bg-elev px-3 py-2">
            {budgets.map((row) => (
              <ValueRow key={row.path} path={row.path} value={row.value} />
            ))}
          </div>
        ) : (
          <p className="text-[12px] text-fg-muted">{t("settings.noBudgetChanges")}</p>
        )}
      </section>
    </div>
  );
}
