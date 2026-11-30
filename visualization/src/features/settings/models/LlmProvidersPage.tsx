import { localizeCollection, t, useI18n, translatedField as matchField } from "../../../i18n";
import { NetworkPolicyEditor } from "../editors/NetworkPolicyEditor";
/**
 * LLM Providers settings page (plan §16.1): the provider collection with the
 * retained left-list/right-editor object pattern, now staging every edit into
 * the shared ConfigDraft. The credential area shows the declared env
 * references and their readiness (dotenv / runtime credential projection) and
 * edits secrets through the same dotenv draft as the Credentials page.
 * `enabled` is a configuration fact, never a reachability test result.
 */

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Copy, Trash2 } from "lucide-react";

import type { JsonValue } from "../../../api/v2/types";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { isPlainRecord } from "../draft/model";
import { useConfigDraftStore } from "../draft/store";
import { useSettingsUiStore } from "../uiStore";
import {
  cloneJsonValue,
  fieldLockReason,
  llmObjectIdError,
  projectCollection,
  providerCredentialStates,
  providerReferences,
  stringField,
  stringListField,
  type ProjectedObject,
} from "./collectionDrafts";
import {
  FieldRow,
  FieldSection,
  StringListEditor,
  TextInput,
  Toggle,
  selectClass,
} from "./modelControls";
import { InlineDisclosure } from "../../../components/ui/Collapsible";
import { CredentialValueEditor, KeyValueMapEditor } from "../editors/draftCompositeControls";
import {
  CreateObjectModal,
  DeleteObjectModal,
  ObjectEditorLayout,
} from "./ObjectEditor";
import {
  clearObjectField,
  objectFieldDirty,
  setObjectField,
  stageObjectCreate,
  stageObjectDelete,
} from "./objectEditing";

const ROOT = "llm.providers";

export function LlmProvidersPage() {
  const { t, locale } = useI18n();
  const state = useConfigDraftStore();
  const objects = useMemo(
    () => projectCollection(state, ROOT),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.saved, state.drafts],
  );
  const models = useMemo(
    () => projectCollection(state, "llm.models"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.saved, state.drafts],
  );
  const credentialStates = useMemo(
    () => providerCredentialStates(state),
    [state.active, state.saved],
  );
  const rawCollection = state.catalog?.collections.find(
    (item) => item.root === ROOT,
  );
  const collection = rawCollection ? localizeCollection(rawCollection, locale) : undefined;
  const createSource = collection?.createSource ?? "";
  const createSourceAvailable =
    createSource !== "" &&
    (state.saved?.sources.some(
      (source) => source.id === createSource && source.writable,
    ) ??
      false);

  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [duplicateFrom, setDuplicateFrom] = useState<ProjectedObject | null>(null);
  const [deleting, setDeleting] = useState<ProjectedObject | null>(null);

  // Consume one-shot focus requests (search hits, apply-error locate, jumps).
  const focusPath = useSettingsUiStore((s) => s.focusPath);
  const clearFocus = useSettingsUiStore((s) => s.clearFocus);
  useEffect(() => {
    if (focusPath !== null && focusPath.startsWith(`${ROOT}.`)) {
      const id = focusPath.slice(ROOT.length + 1).split(".", 1)[0];
      if (id !== undefined && id !== "") setSelected(id);
      clearFocus();
    }
  }, [focusPath, clearFocus]);
  useEffect(() => {
    if (selected !== null && !objects.some((item) => item.id === selected)) {
      setSelected(null);
    }
  }, [objects, selected]);

  const current = objects.find((item) => item.id === selected) ?? null;

  return (
    <>
      <ObjectEditorLayout
        colorizeIds
        title={t("settings.providers")}
        description={
          collection?.description ||
          t("settings.providersDescription")
        }
        items={objects.map((item) => ({
          id: item.id,
          dirty: item.dirty,
          isNew: item.isNew,
          summary: providerSummary(item, credentialStates.get(item.id)),
        }))}
        selected={selected}
        onSelect={setSelected}
        onAdd={() => {
          setDuplicateFrom(null);
          setCreating(true);
        }}
        addDisabled={!createSourceAvailable}
        addTitle={
          createSourceAvailable
            ? t("settings.newProvider")
            : t("settings.providersReadOnly")
        }
        headerBadges={
          current !== null && (
            <>
              {current.isNew && <Badge tone="accent">{t("settings.draftCreated")}</Badge>}
              {!current.isNew && current.dirty && <Badge tone="accent">{t("common.modified")}</Badge>}
              {current.value.enabled === true ? (
                <Badge tone="blue">{t("settings.enabled")}</Badge>
              ) : (
                <Badge tone="gray">{t("settings.disabled")}</Badge>
              )}
            </>
          )
        }
        headerActions={
          current !== null && (
            <>
              <Button
                size="xs"
                variant="outline"
                disabled={!createSourceAvailable}
                onClick={() => setDuplicateFrom(current)}
              >
                <Copy size={13} />{t("settings.duplicate")}</Button>
              <Button
                size="xs"
                variant="danger"
                onClick={() => setDeleting(current)}
              >
                <Trash2 size={13} />{t("settings.delete")}</Button>
            </>
          )
        }
      >
        {current !== null && (
          <ProviderEditor
            object={current}
            createSource={createSource}
            credentialState={credentialStates.get(current.id) ?? null}
          />
        )}
      </ObjectEditorLayout>

      <CreateObjectModal
        validateId={llmObjectIdError}
        title={t("settings.newProvider")}
        idTitle={t("settings.providerId")}
        idDescription="Stable identifier referenced by model provider chains; dots, outer whitespace and numeric-only ids are not allowed."
        existing={objects.map((item) => item.id)}
        open={creating}
        onClose={() => setCreating(false)}
        valid={createSourceAvailable}
        validHint="The providers include file declared by the catalog is missing or read-only; create configs/llm/providers.toml first."
        onCreate={(id) => {
          const template = cloneJsonValue(
            (collection?.createTemplate ?? {}) as Record<string, never>,
          );
          const value: Record<string, JsonValue> = {
            enabled: false,
            endpoints: { "openai-chat": { base_url: "" } },
            api_key_envs: [defaultApiKeyEnv(id)],
            ...template,
          };
          // Always derive the credential name from the id.
          value.api_key_envs = [defaultApiKeyEnv(id)];
          stageObjectCreate(ROOT, id, value, createSource);
          setSelected(id);
          setCreating(false);
        }}
      />
      <CreateObjectModal
        validateId={llmObjectIdError}
        title={t("settings.duplicateProviderName", { id: duplicateFrom?.id ?? "" })}
        idTitle="New provider ID"
        idDescription="The copy starts disabled; adjust its endpoint and credentials before enabling."
        existing={objects.map((item) => item.id)}
        open={duplicateFrom !== null}
        onClose={() => setDuplicateFrom(null)}
        onCreate={(id) => {
          if (duplicateFrom === null) return;
          const value = cloneJsonValue(duplicateFrom.value);
          value.enabled = false;
          stageObjectCreate(ROOT, id, value, createSource);
          setSelected(id);
          setDuplicateFrom(null);
        }}
      />
      <DeleteObjectModal
        title={t("settings.deleteProvider")}
        objectId={deleting?.id ?? ""}
        references={deleting !== null ? providerReferences(models, deleting.id) : []}
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onDelete={() => {
          if (deleting !== null) stageObjectDelete(ROOT, deleting);
          setDeleting(null);
        }}
      />
    </>
  );
}

function providerSummary(
  object: ProjectedObject,
  credential:
    | { credentialState: "configured" | "missing" | "unknown" }
    | undefined,
): string {
  const modes = isPlainRecord(object.value.endpoints)
    ? Object.keys(object.value.endpoints)
    : [];
  const parts: string[] = [];
  parts.push(object.value.enabled === true ? t("runtime.enabled") : t("settings.disabled"));
  if (modes.length > 0) parts.push(modes.join(", "));
  if (credential !== undefined && credential.credentialState !== "unknown") {
    parts.push(
      credential.credentialState === "configured"
        ? t("settings.credentialConfigured")
        : t("settings.credentialMissing"),
    );
  }
  return parts.join(" · ");
}

/** Derive the default env variable name for a new provider id. */
export function defaultApiKeyEnv(providerId: string): string {
  const normalized = providerId
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const stem = normalized === "" ? "CUSTOM_PROVIDER" : normalized;
  return `${/^\d/.test(stem) ? `PROVIDER_${stem}` : stem}_API_KEY`;
}

function ProviderEditor({
  object,
  createSource,
  credentialState,
}: {
  object: ProjectedObject;
  createSource: string;
  credentialState: {
    credentialState: "configured" | "missing" | "unknown";
    apiKeyEnvs: string[];
  } | null;
}) {
  const { t } = useI18n();
  const state = useConfigDraftStore();
  const catalog = state.catalog;
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);

  const field = (subpath: string) => ({
    path: `${ROOT}.${object.id}.${subpath}`,
    meta: matchField(catalog, `${ROOT}.*.${subpath}`),
    dirty: objectFieldDirty(ROOT, object.id, subpath),
    lock: fieldLockReason(state, `${ROOT}.${object.id}.${subpath}`),
  });

  const enabled = object.value.enabled === true;
  const apiKeyEnvs = stringListField(object.value, "api_key_envs");
  const missingCredential =
    credentialState !== null && credentialState.credentialState === "missing";

  return (
    <div>
      <FieldSection
        title={t("settings.availability")}
        description={t("settings.whetherThisConnectionIsBuiltIntoTheRunningConfiguration")}
      >
        <FieldRow
          title={field("enabled").meta?.title ?? "Enabled"}
          description={
            fieldLockReason(state, `${ROOT}.${object.id}.enabled`) ??
            field("enabled").meta?.description
          }
          dirty={field("enabled").dirty}
        >
          <Toggle
            ariaLabel={t("settings.enabled")}
            checked={enabled}
            disabled={field("enabled").lock !== null}
            onChange={(next) =>
              setObjectField(ROOT, object, "enabled", next, createSource)
            }
          />
        </FieldRow>
        {enabled && missingCredential && (
          <div className="flex items-center gap-2 px-5 py-2.5 text-[11px] text-warning">
            <AlertTriangle size={13} className="shrink-0" />
            <span>{t("settings.noneOfTheDeclaredCredentialNamesCurrentlyResolvesTo")}</span>
          </div>
        )}
      </FieldSection>

      <FieldSection
        title={t("settings.connection")}
        description={t("settings.requestBehaviorAndEndpointOfThisProvider")}
      >
        <FieldRow
          title={t("settings.apiEntrypoints")}
          description={t("settings.apiEntrypointsHint")}
          dirty={field("endpoints").dirty}
        >
          <EndpointEditor
            value={isPlainRecord(object.value.endpoints) ? object.value.endpoints : {}}
            modes={(catalog?.apiModes ?? []).map((mode) => mode.id)}
            disabled={field("endpoints").lock !== null}
            onCommit={(value) => setObjectField(ROOT, object, "endpoints", value, createSource)}
          />
        </FieldRow>
        <FieldRow title={t("settings.proxySettings")} dirty={field("network").dirty}>
          <NetworkPolicyEditor value={object.value.network} parentLabel={t("settings.systemNetwork")}
            disabled={field("network").lock !== null}
            onChange={(network) => setObjectField(ROOT, object, "network", network, createSource)} />
        </FieldRow>
        <FieldRow title={t("settings.cacheHeader")} description={t("settings.cacheHeaderHint")} dirty={field("cache_key_header").dirty}>
          <TextInput ariaLabel={t("settings.cacheHeader")} value={stringField(object.value, "cache_key_header")}
            placeholder="x-opencode-session" disabled={field("cache_key_header").lock !== null}
            onCommit={(name) => name.trim()
              ? setObjectField(ROOT, object, "cache_key_header", name.trim(), createSource)
              : clearObjectField(ROOT, object, "cache_key_header", createSource)} />
        </FieldRow>
        {(["headers", "header_refs"] as const).map((key) => (
          <FieldRow
            key={key}
            title={key === "headers" ? t("settings.sharedHeaders") : t("settings.sharedHeaderRefs")}
            description={key === "headers" ? t("settings.headerHint") : t("settings.headerRefHint")}
            dirty={field(key).dirty}
          >
            <KeyValueMapEditor
              value={isPlainRecord(object.value[key]) ? object.value[key] : {}}
              disabled={field(key).lock !== null}
              onChange={(value) => setObjectField(ROOT, object, key, value, createSource)}
              keyPlaceholder={t("settings.headerName")}
              valuePlaceholder={key === "headers" ? t("settings.headerValue") : t("settings.envVariableName")}
              addLabel={key === "headers" ? t("settings.addHeader") : t("settings.addHeaderRef")}
            />
          </FieldRow>
        ))}
      </FieldSection>

      <FieldSection
        title={t("settings.credentials")}
        description={t("settings.environmentVariableNamesCheckedForThisProviderSApi")}
      >
        <FieldRow
          title={field("api_key_envs").meta?.title ?? t("settings.credentialNames")}
          description={field("api_key_envs").meta?.description}
          dirty={field("api_key_envs").dirty}
        >
          <StringListEditor
            ariaLabel={t("settings.credentialName")}
            values={apiKeyEnvs}
            placeholder="PROVIDER_API_KEY"
            disabled={field("api_key_envs").lock !== null}
            onCommit={(values) =>
              setObjectField(ROOT, object, "api_key_envs", values, createSource)
            }
          />
        </FieldRow>
        <div className="space-y-1.5 px-5 py-3">
          {apiKeyEnvs.length === 0 && (
            <div className="text-[11px] text-fg-faint">{t("settings.noCredentialNamesDeclared")}</div>
          )}
          {apiKeyEnvs.map((name) => (
            <CredentialValueEditor key={name} name={name} compact />
          ))}
          <div className="flex items-center justify-between pt-1">
            <span className="text-[10px] text-fg-faint">{t("settings.readinessReflectsTheSavedDotenvFileAndTheRunning")}</span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => navigateTo("credentials")}
            >{t("settings.openCredentials")}</Button>
          </div>
        </div>
      </FieldSection>
    </div>
  );
}

/** One endpoint per mode, sharing the provider credential. */
function EndpointEditor({
  value,
  modes,
  disabled,
  onCommit,
}: {
  value: Record<string, JsonValue>;
  modes: string[];
  disabled: boolean;
  onCommit: (value: Record<string, JsonValue>) => void;
}) {
  const { t } = useI18n();
  const update = (mode: string, patch: Record<string, JsonValue>) => {
    const current = isPlainRecord(value[mode]) ? value[mode] : {};
    onCommit({ ...value, [mode]: { ...current, ...patch } });
  };
  return (
    <div className="w-full space-y-3">
      {Object.entries(value).map(([mode, raw]) => {
        const endpoint = isPlainRecord(raw) ? raw : {};
        return (
          <div key={mode} className="space-y-2 rounded-md border border-line p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-xs">{mode}</span>
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled || Object.keys(value).length < 2}
                aria-label={`Remove ${mode}`}
                onClick={() => {
                  const next = { ...value };
                  delete next[mode];
                  onCommit(next);
                }}
              >{t("common.remove")}</Button>
            </div>
            <TextInput
              ariaLabel={`${mode} Base URL`}
              value={stringField(endpoint, "base_url")}
              mono
              placeholder="https://api.example.com/v1"
              disabled={disabled}
              onCommit={(base_url) => update(mode, { base_url })}
            />
            <InlineDisclosure title={t("settings.entrypointProxy")}>
              <NetworkPolicyEditor value={endpoint.network} parentLabel={t("settings.providerProxy")} disabled={disabled}
                onChange={(network) => update(mode, { network })} />
            </InlineDisclosure>
            <InlineDisclosure title={t("settings.extraHeaders")}>
              {(["headers", "header_refs"] as const).map((key) => (
                <div key={key} className="mt-2">
                  <div className="mb-1 text-[11px] text-fg-muted">
                    {key === "headers" ? t("settings.regularHeaders") : t("settings.headerRefs")}
                  </div>
                  <KeyValueMapEditor
                    value={isPlainRecord(endpoint[key]) ? endpoint[key] : {}}
                    disabled={disabled}
                    onChange={(next) => update(mode, { [key]: next })}
                    keyPlaceholder={t("settings.headerName")}
                    valuePlaceholder={key === "headers" ? t("settings.headerValue") : t("settings.envVariableName")}
                    addLabel={key === "headers" ? t("settings.addHeader") : t("settings.addHeaderRef")}
                  />
                </div>
              ))}
            </InlineDisclosure>
            {mode === "google-generate-content" && <label className="block text-xs text-fg-muted">
              {t("settings.apiVersionHint")}<TextInput ariaLabel={t("settings.googleApiVersion")} value={stringField(endpoint, "api_version")}
                placeholder="v1beta" disabled={disabled} onCommit={(api_version) => {
                  const next = { ...endpoint };
                  if (api_version.trim()) next.api_version = api_version.trim();
                  else delete next.api_version;
                  onCommit({ ...value, [mode]: next });
                }} />
            </label>}
          </div>
        );
      })}
      <select
        aria-label={t("settings.addApiMode")}
        value=""
        className={selectClass}
        disabled={disabled}
        onChange={(event) => {
          if (event.target.value) {
            onCommit({ ...value, [event.target.value]: { base_url: "" } });
          }
        }}
      >
        <option value="">{t("settings.apiModePlaceholder")}</option>
        {modes.filter((mode) => !Object.prototype.hasOwnProperty.call(value, mode)).map((mode) => (
          <option key={mode} value={mode}>{mode}</option>
        ))}
      </select>
    </div>
  );
}
