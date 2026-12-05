import { LocalizedText, resolveText, useI18n } from "../../../i18n";
/**
 * Credentials settings page (plan §16.6): the unified editor for every
 * credential reference the catalog declares (provider env names, dedicated
 * provider keys, MCP header env refs) merged with the dotenv contents. Values
 * are always redacted in read projections; the masked placeholder is never
 * written back. All edits stage the same dotenv draft the provider pages use.
 */

import { useMemo, useState } from "react";
import { KeyRound, Plus, RotateCcw, Search } from "lucide-react";

import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { Card, SectionCard } from "../../../components/ui/Card";
import { EmptyState } from "../../../components/ui/EmptyState";
import { useConfigDraftStore } from "../draft/store";
import { deriveCredentials, groupCredentials, type CredentialEntry } from "./collectionDrafts";
import { CredentialValueEditor, SettingsPageBody } from "../editors/draftCompositeControls";
import { inputClass } from "./modelControls";

export function CredentialsPage() {
  const { t, locale } = useI18n();
  const state = useConfigDraftStore();
  const credentials = useMemo(
    () => deriveCredentials(state),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.saved, state.drafts, state.catalog],
  );
  const dotenv = state.saved?.sources.find((source) => source.kind === "dotenv");
  const dotenvId = dotenv?.id ?? "dotenv";
  const pendingCount = Object.values(state.drafts).filter(
    (entry) => entry.sourceId === dotenvId,
  ).length;

  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");

  const discardCredentialDrafts = () => {
    const keys = Object.values(state.drafts)
      .filter((entry) => entry.sourceId === dotenvId)
      .map((entry) => entry.key);
    if (keys.length > 0) state.resetEntries(keys);
  };

  const needle = query.trim().toLowerCase();
  const visible = credentials.filter(
    (entry) =>
      needle === "" ||
      entry.name.toLowerCase().includes(needle) ||
      entry.references.some((reference) =>
        reference.path.toLowerCase().includes(needle),
      ),
  );
  const groups = groupCredentials(visible).sort((a, b) => {
    if (a.key === "unreferenced") return 1;
    if (b.key === "unreferenced") return -1;
    return resolveText(a.title, locale).localeCompare(resolveText(b.title, locale), locale);
  });

  const nameError =
    newName.trim() === ""
      ? null
      : !/^[A-Za-z_][A-Za-z0-9_]*$/.test(newName.trim())
        ? t("settings.credentialNameHint")
        : credentials.some((entry) => entry.name === newName.trim())
          ? t("settings.credentialNameDuplicate")
          : null;

  return (
    <SettingsPageBody>
      <Card className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-bg-sunken text-fg-muted">
              <KeyRound size={15} />
            </span>
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold text-fg">
                {t("settings.credentialsTitle")}
              </div>
              <div className="mt-0.5 text-[11.5px] leading-4.5 text-fg-muted">
                {t("settings.credentialLocation")}
                {dotenv !== undefined ? ` (${dotenv.path})` : ""}
                {t("settings.credentialHint")}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {pendingCount > 0 && (
              <Button size="xs" variant="outline" onClick={discardCredentialDrafts}>
                <RotateCcw size={13} /> {t("common.discard")}
                {pendingCount} {t("settings.credentialChanges")}
              </Button>
            )}
            <Button
              size="xs"
              variant="outline"
              disabled={dotenv !== undefined && !dotenv.writable}
              onClick={() => setAdding((open) => !open)}
            >
              <Plus size={13} />
              {t("settings.addCredential")}
            </Button>
          </div>
        </div>

        <label className="mt-3.5 flex items-center gap-2 rounded-lg border border-line bg-bg px-3 py-1.5 text-fg-faint focus-within:border-accent">
          <Search size={13} className="shrink-0" />
          <input
            aria-label={t("settings.filterCredentials")}
            value={query}
            placeholder={t("settings.credentialFilterHint")}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none"
          />
        </label>

        {adding && (
          <div className="mt-3.5 space-y-2 rounded-xl border border-line bg-bg-sunken/45 p-3.5">
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
              <input
                aria-label={t("settings.newCredentialName")}
                value={newName}
                placeholder="PROVIDER_API_KEY"
                onChange={(event) => setNewName(event.target.value)}
                className={`${inputClass} font-mono text-[12px]`}
                aria-invalid={nameError !== null}
              />
              <input
                aria-label={t("settings.newCredentialValue")}
                type="password"
                value={newValue}
                placeholder={t("settings.credentialValueHint")}
                onChange={(event) => setNewValue(event.target.value)}
                className={`${inputClass} font-mono text-[12px]`}
              />
              <Button
                size="xs"
                variant="primary"
                disabled={nameError !== null || newName.trim() === "" || newValue === ""}
                onClick={() => {
                  state.setValue(dotenvId, newName.trim(), newValue);
                  setNewName("");
                  setNewValue("");
                  setAdding(false);
                }}
              >
                {t("settings.stageValue")}
              </Button>
            </div>
            {nameError !== null && (
              <div className="text-[11px] text-danger">{nameError}</div>
            )}
            <div className="text-[11px] text-fg-faint">
              {t("settings.preferNamesReferencedByAProviderOrMcpServer")}
            </div>
          </div>
        )}
      </Card>

      {credentials.length === 0 && !adding ? (
        <EmptyState
          title={t("settings.noCredentialRefs")}
          description={t("settings.credentialRefsHint")}
        />
      ) : (
        groups.map((group) => (
          <SectionCard
            key={group.key}
            title={<LocalizedText value={group.title} />}
            actions={<Badge tone="gray">{group.entries.length}</Badge>}
          >
            <div className="space-y-2">
              {group.entries.map((entry) => (
                <CredentialRow key={entry.name} entry={entry} />
              ))}
            </div>
          </SectionCard>
        ))
      )}
      {visible.length === 0 && credentials.length > 0 && (
        <div className="px-1 py-3 text-center text-[12px] text-fg-faint">
          {t("settings.noCredentialMatchesTheFilter")}
        </div>
      )}
    </SettingsPageBody>
  );
}

function CredentialRow({ entry }: { entry: CredentialEntry }) {
  const { t } = useI18n();
  return (
    <div className="rounded-lg border border-line/85 bg-bg/65 px-3 py-2.5 dark:bg-bg-sunken/40">
      <CredentialValueEditor name={entry.name} />
      {entry.references.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {entry.references.map((reference) => (
            <Badge
              key={reference.path}
              tone="gray"
              title={`${reference.path} (${reference.kind === "header" ? t("settings.httpHeaderValue") : t("settings.environmentVariable")})`}
            >
              {reference.path}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
