import { t, useI18n } from "../../../i18n";
/**
 * Dedicated Models & Uses settings page (plan §16.5): the
 * `infra.model_services.models` and `infra.model_services.uses` object_list
 * atoms. Models bind ordered specialized providers (adapter must match the
 * model kind); uses name logical capabilities consumed by owner configuration
 * and Action model-use bindings. Entries are addressed by stable `id`; the
 * consumers of a use are shown read-only with links to the owning pages.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";

import type { JsonValue } from "../../../api/v2/types";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { prismForId } from "../../../utils/hue";
import { useConfigDraftStore } from "../draft/store";
import { useSettingsUiStore } from "../uiStore";
import {
  cloneJsonValue,
  moveItem,
  projectAtomEntries,
  serviceModelReferences,
  stringField,
  useConsumers,
  type ObjectReference,
  type ProjectedAtomEntry,
} from "./collectionDrafts";
import {
  FieldRow,
  FieldSection,
  NumberInput,
  OrderableListFooter,
  OrderableRow,
  SelectInput,
  TextInput,
} from "./modelControls";
import {
  CreateObjectModal,
  DeleteObjectModal,
  ObjectEditorLayout,
} from "./ObjectEditor";
import { atomWriteSource, setAtomEntries } from "./objectEditing";
import { MODEL_SERVICES_SOURCE, PROVIDERS_PATH } from "./DedicatedProvidersPage";

const MODELS_PATH = "infra.model_services.models";
const USES_PATH = "infra.model_services.uses";

function kindOptions() { return [
  { value: "embedding", label: "Embedding" },
  { value: "decision", label: t("settings.decisionModel") },
]; }

/** The provider adapter a model of the given kind may bind. */
export function expectedProviderAdapter(kind: string): string {
  return kind === "embedding" ? "openai_embedding" : "typesafe_system_one";
}

export function DedicatedModelsPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<"models" | "uses">("models");
  const switcher = (
    <div className="border-b border-line px-2.5 py-2">
      <SegmentedControl
        ariaLabel={t("settings.dedicatedModels")}
        layoutId="dedicated-models-tab"
        fullWidth
        items={[
          { value: "models" as const, label: t("settings.models") },
          { value: "uses" as const, label: t("settings.uses") },
        ]}
        value={tab}
        onChange={setTab}
      />
    </div>
  );
  return tab === "models" ? (
    <ServiceModelsTab listHeader={switcher} />
  ) : (
    <ServiceUsesTab listHeader={switcher} />
  );
}

// ---------------------------------------------------------------------------
// Shared atom plumbing
// ---------------------------------------------------------------------------

function useAtom(path: string) {
  const state = useConfigDraftStore();
  const atom = useMemo(
    () => projectAtomEntries(state, path),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.saved, state.drafts],
  );
  const writeSource = atomWriteSource(path, MODEL_SERVICES_SOURCE);
  const effective = atom.entries.filter((entry) => entry.status !== "deleted");
  const deleted = atom.entries.filter((entry) => entry.status === "deleted");
  const commit = (next: Record<string, JsonValue>[]) => {
    if (writeSource !== null) setAtomEntries(path, next, writeSource);
  };
  return { atom, effective, deleted, writeSource, commit };
}

function MissingSourceNotice({ path }: { path: string }) {
  useI18n();
  return (
    <div className="flex h-full items-center justify-center p-6">
      <EmptyState
        title={t("settings.writableSourceList")}
        description={t("settings.modelServicesReadOnly", { path })}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Models tab
// ---------------------------------------------------------------------------

function ServiceModelsTab({ listHeader }: { listHeader?: ReactNode }) {
  const { t } = useI18n();
  const { effective, deleted, writeSource, commit } = useAtom(MODELS_PATH);
  const providers = useAtom(PROVIDERS_PATH).effective;
  const uses = useAtom(USES_PATH).effective;

  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  useEffect(() => {
    if (selected !== null && !effective.some((item) => item.id === selected)) {
      setSelected(null);
    }
  }, [effective, selected]);
  const current = effective.find((entry) => entry.id === selected) ?? null;

  if (writeSource === null) return <MissingSourceNotice path={MODELS_PATH} />;

  const effectiveValues = () => effective.map((entry) => entry.value);

  return (
    <>
      <ObjectEditorLayout
        title={t("settings.dedicatedModels")}
        description={t("settings.logicalSpecializedModelsAndTheirOrderedProviderBindings")}
        listHeader={listHeader}
        items={[
          ...effective.map((entry) => ({
            id: entry.id,
            dirty: entry.status === "modified",
            isNew: entry.status === "new",
            group: kindLabel(stringField(entry.value, "kind")),
            summary: modelSummary(entry.value),
          })),
          ...deleted.map((entry) => ({
            id: entry.id,
            summary: t("settings.deletePending"),
          })),
        ]}
        selected={selected}
        onSelect={(id) => {
          if (!deleted.some((entry) => entry.id === id)) setSelected(id);
        }}
        groupTint={(group) => prismForId(group).dot}
        onAdd={() => setCreating(true)}
        addTitle={t("settings.newDedicatedModel")}
        headerBadges={
          current !== null && (
            <>
              {current.status === "new" && <Badge tone="accent">{t("settings.draftCreated")}</Badge>}
              {current.status === "modified" && <Badge tone="accent">{t("common.modified")}</Badge>}
              <Badge tone="gray">{kindLabel(stringField(current.value, "kind"))}</Badge>
            </>
          )
        }
        headerActions={
          current !== null && (
            <Button size="xs" variant="danger" onClick={() => setDeleting(current.id)}>
              <Trash2 size={13} />{t("settings.delete")}</Button>
          )
        }
      >
        {current !== null && (
          <ServiceModelEditor
            entry={current.value}
            providers={providers.map((entry) => entry.value)}
            onReplace={(value) =>
              commit(
                effectiveValues().map((item) =>
                  item.id === current.id ? value : item,
                ),
              )
            }
          />
        )}
        {current === null && deleted.length > 0 && (
          <PendingDeletions
            entries={deleted}
            onRestore={(entry) => commit([...effectiveValues(), cloneJsonValue(entry.value)])}
          />
        )}
      </ObjectEditorLayout>

      <CreateObjectModal
        title={t("settings.newDedicatedModel")}
        idTitle={t("settings.modelId")}
        idDescription={t("settings.dedicatedModelIdHint")}
        existing={effective.map((entry) => entry.id)}
        open={creating}
        onClose={() => setCreating(false)}
        onCreate={(id) => {
          commit([
            ...effectiveValues(),
            {
              id,
              kind: "embedding",
              provider_bindings: [],
              dimensions: 1024,
              batch_size: 64,
            },
          ]);
          setSelected(id);
          setCreating(false);
        }}
      />
      <DeleteObjectModal
        title={t("settings.deleteDedicatedModel")}
        objectId={deleting ?? ""}
        references={
          deleting !== null
            ? serviceModelReferences(
                uses.map((entry) => entry.value),
                deleting,
              )
            : []
        }
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onDelete={() => {
          if (deleting !== null) {
            commit(effectiveValues().filter((entry) => entry.id !== deleting));
          }
          setDeleting(null);
        }}
      />
    </>
  );
}

function kindLabel(kind: string): string {
  return kindOptions().find((option) => option.value === kind)?.label ?? kind;
}

function modelSummary(value: Record<string, JsonValue>): string {
  const bindings = Array.isArray(value.provider_bindings)
    ? value.provider_bindings
    : [];
  return t("settings.bindingCount", { count: bindings.length });
}

function ServiceModelEditor({
  entry,
  providers,
  onReplace,
}: {
  entry: Record<string, JsonValue>;
  providers: Record<string, JsonValue>[];
  onReplace: (value: Record<string, JsonValue>) => void;
}) {
  const { t } = useI18n();
  const kind = stringField(entry, "kind");
  const expectedAdapter = expectedProviderAdapter(kind);
  const eligibleProviders = providers.filter(
    (provider) => stringField(provider, "adapter") === expectedAdapter,
  );
  const bindings = readBindings(entry.provider_bindings);
  const knownProviderIds = new Set(
    providers.map((provider) => stringField(provider, "id")),
  );
  const patch = (changes: Record<string, JsonValue>) =>
    onReplace({ ...entry, ...changes });

  return (
    <div className="flex flex-col gap-4">
      <FieldSection
        title={t("settings.identity")}
        description={t("settings.theCapabilityKindDecidesWhichProviderAdaptersThisModel")}
      >
        <FieldRow
          title={t("settings.kind")}
          description={t("settings.embeddingModelsBindOpenaiCompatibleEmbeddingProvidersDecisionModels")}
        >
          <SelectInput
            ariaLabel={t("settings.kind")}
            value={kind}
            options={kindOptions()}
            onChange={(next) => {
              const updated: Record<string, JsonValue> = { ...entry, kind: next };
              if (next !== "embedding") delete updated.dimensions;
              onReplace(updated);
            }}
          />
        </FieldRow>
        {kind === "embedding" ? (
          <FieldRow
            title={t("settings.dimensions")}
            description={t("settings.vectorDimensionsProducedByThisEmbeddingModelRequired")}
          >
            <NumberInput
              ariaLabel={t("settings.dimensions")}
              integer
              min={1}
              value={typeof entry.dimensions === "number" ? entry.dimensions : 0}
              onCommit={(value) => patch({ dimensions: value })}
            />
          </FieldRow>
        ) : null}
        <FieldRow title={t("settings.batchSize")} description={t("settings.itemsPerProviderCall1256")}>
          <NumberInput
            ariaLabel={t("settings.batchSize")}
            integer
            min={1}
            max={256}
            value={typeof entry.batch_size === "number" ? entry.batch_size : 64}
            onCommit={(value) => patch({ batch_size: value })}
          />
        </FieldRow>
      </FieldSection>

      <FieldSection
        title={t("settings.providerBindings")}
        description={t("settings.providersTriedInOrderOnlyProvidersWhoseAdapterMatches")}
        meta={<Badge>{bindings.length}</Badge>}
      >
        <div className="space-y-2 px-4 py-3.5">
          {bindings.length === 0 && (
            <div className="flex items-center gap-1.5 text-[11px] text-warning">
              <AlertTriangle size={13} />{t("settings.addAtLeastOneProviderBindingBeforeApplying")}</div>
          )}
          {(() => {
            const seen = new Set<string>();
            return bindings.map((binding, index) => {
              const rowKey = seen.has(binding.provider_id)
                ? `${binding.provider_id}__${index}`
                : binding.provider_id;
              seen.add(binding.provider_id);
              const provider = providers.find(
                (item) => stringField(item, "id") === binding.provider_id,
              );
              const mismatch =
                provider !== undefined &&
                stringField(provider, "adapter") !== expectedAdapter;
              return (
                <OrderableRow
                  key={rowKey}
                  index={index}
                  count={bindings.length}
                  disabled={false}
                  ariaLabel={`Binding ${index + 1}`}
                  onMove={(target) =>
                    patch({ provider_bindings: moveItem(bindings, index, target) })
                  }
                  onRemove={() =>
                    patch({
                      provider_bindings: bindings.filter(
                        (_, itemIndex) => itemIndex !== index,
                      ),
                    })
                  }
                  notice={
                    mismatch ? (
                      <div className="mt-1 flex items-center gap-1.5 pl-7 text-[10.5px] text-warning">
                        <AlertTriangle size={12} />{" "}
                        {t("settings.providerAdapterMismatch", {
                          provider: binding.provider_id,
                          adapter: expectedAdapter,
                        })}
                      </div>
                    ) : undefined
                  }
                >
                  <SelectInput
                    ariaLabel={`Provider ${index + 1}`}
                    value={binding.provider_id}
                    options={[
                      ...(knownProviderIds.has(binding.provider_id)
                        ? []
                        : [
                            {
                              value: binding.provider_id,
                              label: t("settings.missingId", { id: binding.provider_id }),
                            },
                          ]),
                      ...eligibleProviders.map((provider) => ({
                        value: stringField(provider, "id"),
                        label: stringField(provider, "id"),
                        disabled: bindings.some(
                          (item, itemIndex) =>
                            itemIndex !== index && item.provider_id === provider.id,
                        ),
                      })),
                    ]}
                    onChange={(value) =>
                      patch({
                        provider_bindings: bindings.map((item, itemIndex) =>
                          itemIndex === index ? { ...item, provider_id: value } : item,
                        ),
                      })
                    }
                  />
                  <TextInput
                    ariaLabel={t("settings.providerModelNumber", { index: index + 1 })}
                    value={binding.model}
                    mono
                    placeholder={t("settings.remoteModelId")}
                    onCommit={(value) => {
                      const trimmed = value.trim();
                      if (trimmed === "") return;
                      patch({
                        provider_bindings: bindings.map((item, itemIndex) =>
                          itemIndex === index ? { ...item, model: trimmed } : item,
                        ),
                      });
                    }}
                  />
                </OrderableRow>
              );
            });
          })()}
          <OrderableListFooter>
            <Button
              size="xs"
              variant="outline"
              disabled={
                eligibleProviders.length === 0 ||
                eligibleProviders.every((provider) =>
                  bindings.some((binding) => binding.provider_id === provider.id),
                )
              }
              onClick={() => {
                const provider = eligibleProviders.find(
                  (item) =>
                    !bindings.some(
                      (binding) => binding.provider_id === stringField(item, "id"),
                    ),
                );
                if (provider === undefined) return;
                patch({
                  provider_bindings: [
                    ...bindings,
                    {
                      provider_id: stringField(provider, "id"),
                      model: stringField(entry, "id"),
                    },
                  ],
                });
              }}
            >
              <Plus size={13} />{t("settings.addBinding")}</Button>
            {eligibleProviders.length === 0 && (
              <span className="text-[10px] text-fg-faint">
                {t("settings.noAdapterProvider", { adapter: expectedAdapter })}
              </span>
            )}
          </OrderableListFooter>
        </div>
      </FieldSection>
    </div>
  );
}

/** One provider binding row (a type alias so it stays assignable to JsonValue). */
type ServiceBinding = {
  provider_id: string;
  model: string;
};

function readBindings(value: JsonValue | undefined): ServiceBinding[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return [];
    const record = item as Record<string, JsonValue>;
    if (typeof record.provider_id !== "string" || typeof record.model !== "string") {
      return [];
    }
    return [{ provider_id: record.provider_id, model: record.model }];
  });
}

// ---------------------------------------------------------------------------
// Uses tab
// ---------------------------------------------------------------------------

function ServiceUsesTab({ listHeader }: { listHeader?: ReactNode }) {
  const { t } = useI18n();
  const state = useConfigDraftStore();
  const { effective, deleted, writeSource, commit } = useAtom(USES_PATH);
  const models = useAtom(MODELS_PATH).effective;

  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  useEffect(() => {
    if (selected !== null && !effective.some((item) => item.id === selected)) {
      setSelected(null);
    }
  }, [effective, selected]);
  const current = effective.find((entry) => entry.id === selected) ?? null;

  if (writeSource === null) return <MissingSourceNotice path={USES_PATH} />;

  const effectiveValues = () => effective.map((entry) => entry.value);

  return (
    <>
      <ObjectEditorLayout
        title={t("settings.uses")}
        description={t("settings.namedCapabilitiesSelectedByBusinessConsumersHomeMemorySearch")}
        listHeader={listHeader}
        items={[
          ...effective.map((entry) => ({
            id: entry.id,
            dirty: entry.status === "modified",
            isNew: entry.status === "new",
            group: kindLabel(stringField(entry.value, "kind")),
            summary: `→ ${stringField(entry.value, "model_id") || t("settings.noModel")}`,
          })),
          ...deleted.map((entry) => ({
            id: entry.id,
            summary: t("settings.deletePending"),
          })),
        ]}
        selected={selected}
        onSelect={(id) => {
          if (!deleted.some((entry) => entry.id === id)) setSelected(id);
        }}
        groupTint={(group) => prismForId(group).dot}
        onAdd={() => setCreating(true)}
        addTitle={t("settings.newUse")}
        headerBadges={
          current !== null && (
            <>
              {current.status === "new" && <Badge tone="accent">{t("settings.draftCreated")}</Badge>}
              {current.status === "modified" && <Badge tone="accent">{t("common.modified")}</Badge>}
              <Badge tone="gray">{kindLabel(stringField(current.value, "kind"))}</Badge>
            </>
          )
        }
        headerActions={
          current !== null && (
            <Button size="xs" variant="danger" onClick={() => setDeleting(current.id)}>
              <Trash2 size={13} />{t("settings.delete")}</Button>
          )
        }
      >
        {current !== null && (
          <ServiceUseEditor
            entry={current.value}
            models={models.map((entry) => entry.value)}
            consumers={useConsumers(state, current.id)}
            onReplace={(value) =>
              commit(
                effectiveValues().map((item) =>
                  item.id === current.id ? value : item,
                ),
              )
            }
          />
        )}
        {current === null && deleted.length > 0 && (
          <PendingDeletions
            entries={deleted}
            onRestore={(entry) => commit([...effectiveValues(), cloneJsonValue(entry.value)])}
          />
        )}
      </ObjectEditorLayout>

      <CreateObjectModal
        title={t("settings.newUse")}
        idTitle={t("settings.useId")}
        idDescription={t("settings.useIdHint")}
        existing={effective.map((entry) => entry.id)}
        open={creating}
        onClose={() => setCreating(false)}
        onCreate={(id) => {
          const firstModel = models.find(
            (entry) => stringField(entry.value, "kind") === "embedding",
          );
          commit([
            ...effectiveValues(),
            {
              id,
              kind: "embedding",
              model_id: firstModel ? stringField(firstModel.value, "id") : "",
            },
          ]);
          setSelected(id);
          setCreating(false);
        }}
      />
      <DeleteObjectModal
        title={t("settings.deleteUse")}
        objectId={deleting ?? ""}
        references={deleting !== null ? useReferences(state, deleting) : []}
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onDelete={() => {
          if (deleting !== null) {
            commit(effectiveValues().filter((entry) => entry.id !== deleting));
          }
          setDeleting(null);
        }}
      />
    </>
  );
}

/** Delete-modal references for a use: owner configuration and Action consumers. */
function useReferences(
  state: ReturnType<typeof useConfigDraftStore.getState>,
  useId: string,
): ObjectReference[] {
  const consumers = useConsumers(state, useId);
  return [
    ...consumers.ownerRefs.map((reference) => ({
      owner: reference.label,
      path: reference.path,
      detail: t("settings.ownerConfiguration"),
    })),
    ...consumers.consumers.map((consumer) => ({
      owner: consumer,
      path: "action.models.bindings",
      detail: t("settings.modelUseBinding"),
    })),
  ];
}

function ServiceUseEditor({
  entry,
  models,
  consumers,
  onReplace,
}: {
  entry: Record<string, JsonValue>;
  models: Record<string, JsonValue>[];
  consumers: ReturnType<typeof useConsumers>;
  onReplace: (value: Record<string, JsonValue>) => void;
}) {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);
  const kind = stringField(entry, "kind");
  const modelId = stringField(entry, "model_id");
  const eligibleModels = models.filter(
    (model) => stringField(model, "kind") === kind,
  );
  const knownIds = new Set(models.map((model) => stringField(model, "id")));

  return (
    <div className="flex flex-col gap-4">
      <FieldSection
        title={t("settings.binding")}
        description={t("settings.theUseNamesACapabilityKindAndTheLogical")}
      >
        <FieldRow title={t("settings.kind")}>
          <SelectInput
            ariaLabel={t("settings.kind")}
            value={kind}
            options={kindOptions()}
            onChange={(next) => {
              const modelStillValid = models.some(
                (model) =>
                  stringField(model, "id") === modelId &&
                  stringField(model, "kind") === next,
              );
              onReplace({
                ...entry,
                kind: next,
                ...(modelStillValid ? {} : { model_id: "" }),
              });
            }}
          />
        </FieldRow>
        <FieldRow
          title={t("settings.model")}
          description={t("settings.onlyModelKind", { kind: kindLabel(kind) })}
        >
          <SelectInput
            ariaLabel={t("settings.model")}
            value={modelId}
            emptyLabel={t("settings.selectModelPlaceholder")}
            options={[
              ...(modelId !== "" && !knownIds.has(modelId)
                ? [{ value: modelId, label: `${modelId} (missing)` }]
                : []),
              ...eligibleModels.map((model) => ({
                value: stringField(model, "id"),
                label: stringField(model, "id"),
              })),
            ]}
            onChange={(value) => onReplace({ ...entry, model_id: value })}
          />
        </FieldRow>
        {modelId === "" && (
          <div className="flex items-center gap-1.5 px-5 py-2.5 text-[11px] text-warning">
            <AlertTriangle size={13} />{t("settings.noModelSelectedApplyWillBeRejected")}</div>
        )}
      </FieldSection>

      <FieldSection
        title={t("settings.consumers")}
        description={t("settings.whoSelectsThisUseTodayTheseLocationsAreEdited")}
      >
        <div className="space-y-1.5 px-4 py-3.5">
          {consumers.ownerRefs.length === 0 && consumers.consumers.length === 0 && (
            <div className="text-[11px] text-fg-faint">{t("settings.notReferencedByAnyOwnerConfigurationOrActionModel")}</div>
          )}
          {consumers.ownerRefs.map((reference) => (
            <div
              key={reference.path}
              className="flex items-center justify-between gap-2"
            >
              <span className="text-[11px] text-fg">
                {reference.label}{" "}
                <span className="font-mono text-fg-faint">({reference.path})</span>
              </span>
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  navigateTo(
                    reference.path.startsWith("home.") ? "home" : "memory",
                    reference.path,
                  )
                }
              >
                {t("common.open")}{reference.path.startsWith("home.") ? t("settings.page.home.title") : t("settings.page.memory.title")}
              </Button>
            </div>
          ))}
          {consumers.consumers.map((consumer) => (
            <div key={consumer} className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-fg">{consumer}</span>
              <Button size="xs" variant="ghost" onClick={() => navigateTo("actions")}>{t("settings.openActions")}</Button>
            </div>
          ))}
        </div>
      </FieldSection>
    </div>
  );
}

function PendingDeletions({
  entries,
  onRestore,
}: {
  entries: ProjectedAtomEntry[];
  onRestore: (entry: ProjectedAtomEntry) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2 px-5 py-4">
      <div className="text-[12px] font-medium text-fg">{t("settings.deletedItems")}</div>
      {entries.map((entry) => (
        <div
          key={entry.id}
          className="flex items-center justify-between gap-2 rounded-md border border-line bg-bg px-3 py-2"
        >
          <span className="font-mono text-[11px] text-fg">{entry.id}</span>
          <Button size="xs" variant="outline" onClick={() => onRestore(entry)}>{t("settings.restore")}</Button>
        </div>
      ))}
    </div>
  );
}
