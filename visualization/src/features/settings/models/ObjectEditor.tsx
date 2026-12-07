import { useI18n } from "../../../i18n";
import type { CSSProperties } from "react";
/**
 * Shared object-editor chrome for the Models & Services pages (plan §16):
 * the left list / right editor layout retained from the original settings
 * pages, plus create / delete / rename modals. All actions only
 * stage ConfigDraft entries — nothing here talks to the backend.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronRight, Plus, Search } from "lucide-react";

import { Badge } from "../../../components/ui/Badge";
import { Button, IconButton } from "../../../components/ui/Button";
import { EmptyState } from "../../../components/ui/EmptyState";
import { Modal } from "../../../components/ui/Modal";
import { inputClass } from "./modelControls";
import { prismForId } from "../../../utils/hue";
import { SettingsPicker } from "../SettingsPicker";
import { useSettingsUiStore } from "../uiStore";
import { objectIdError, type ObjectReference } from "./collectionDrafts";

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export interface ObjectListItem {
  id: string;
  summary?: ReactNode;
  dirty?: boolean;
  isNew?: boolean;
  /** Optional group label; a header is rendered whenever it changes. */
  group?: string;
}

export function ObjectEditorLayout({
  title,
  description,
  items,
  selected,
  onSelect,
  onAdd,
  addDisabled = false,
  addTitle,
  headerBadges,
  headerActions,
  children,
  listHeader,
  renderList,
  searchable = true,
  groupTint,
  colorizeIds = false,
}: {
  title: string;
  description: string;
  items: ObjectListItem[];
  selected: string | null;
  onSelect: (id: string) => void;
  onAdd?: () => void;
  addDisabled?: boolean;
  addTitle?: string;
  /** Extra content rendered in the selected object's header. */
  headerBadges?: ReactNode;
  /** Action buttons (rename/delete) for the selected object. */
  headerActions?: ReactNode;
  children: ReactNode;
  /** Optional content rendered between the list header and the items. */
  listHeader?: ReactNode;
  /** Tint group headers (e.g. domain colors on the actions page). */
  groupTint?: (group: string) => string | undefined;
  /** Tint each row's id text with its stable hash hue (provider lists). */
  colorizeIds?: boolean;
  /** A specialized candidate list can replace the default object navigation. */
  renderList?: (select: (id: string) => void) => ReactNode;
  /** Pages with a specialized search control supply it in listHeader. */
  searchable?: boolean;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const editor = useRef<HTMLElement>(null);
  const focusPath = useSettingsUiStore((s) => s.focusPath);
  useEffect(() => {
    if (focusPath === null || selected === null || !(focusPath === selected || focusPath.split(".").includes(selected) || focusPath.startsWith(`${selected}.`))) return;
    const frame = requestAnimationFrame(() => {
      const root = editor.current;
      if (!root) return;
      const sections = [...root.querySelectorAll<HTMLDetailsElement>("details[data-settings-paths]")].filter((section) =>
        section.dataset.settingsPaths?.split(" ").some((path) => path !== "" && (focusPath === path || focusPath.startsWith(`${path}.`))));
      sections.forEach((section) => { section.open = true; });
      const field = root.querySelector<HTMLElement>(`[data-field-path="${CSS.escape(focusPath)}"]`);
      (field ?? sections[sections.length - 1] ?? root).scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      useSettingsUiStore.getState().clearFocus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusPath, selected]);
  const visibleItems = items.filter((item) => `${item.id} ${item.group ?? ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return (
    <div className="settings-object-layout min-h-full min-w-0" data-unselected={selected === null}>
      <SettingsPicker kind="objects" label={selected ?? t("settings.selectObjectTitle", { title })}>{(close) => <aside className="settings-object-aside chrome-sidebar flex min-h-0 flex-col overflow-hidden border-r border-line bg-bg-sidebar/80">
        <div className="settings-object-aside-head flex shrink-0 items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
          <div className="min-w-0">
            <div className="text-[12.5px] font-semibold text-fg">{title}</div>
            <div className="text-[10.5px] text-fg-faint">
              {t("settings.configured")}{items.length} {t("settings.itemCountUnit")}</div>
          </div>
          {onAdd !== undefined && (
            <IconButton
              label={addTitle ?? t("settings.addObjectTitle", { title })}
              disabled={addDisabled}
              onClick={() => { close(); onAdd(); }}
            >
              <Plus size={15} />
            </IconButton>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
        {renderList ? renderList((id) => { onSelect(id); close(); }) : <>
        {listHeader}
        {searchable && <label className="mx-2.5 mt-2.5 flex items-center gap-2 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-fg-faint transition-colors focus-within:border-accent">
          <Search size={12.5} className="shrink-0" /><input aria-label={t("settings.searchObjects")} placeholder={t("settings.searchPlaceholder")} value={query} onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-fg outline-none" />
        </label>}
        <div className="settings-object-list space-y-1 p-2">
          {visibleItems.map((item, index) => (
            <div key={item.id} className="min-w-0">
              {(index === 0 || visibleItems[index - 1]?.group !== item.group) &&
                item.group !== undefined && (
                  <div
                    className={`px-2.5 pt-2 pb-1 text-[10px] font-semibold tracking-wide uppercase first:pt-0.5 ${
                      groupTint?.(item.group) !== undefined ? "obj-group-tinted" : "text-fg-faint"
                    }`}
                    style={(() => {
                      const tint = item.group !== undefined ? groupTint?.(item.group) : undefined;
                      return tint !== undefined ? { "--gt": tint } as CSSProperties : undefined;
                    })()}
                  >
                    {item.group}
                  </div>
                )}
              <button
                type="button"
                onClick={() => { onSelect(item.id); close(); }}
                className={`settings-object-item group relative flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                  selected === item.id
                    ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.04]"
                    : "border-transparent hover:bg-hover"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {colorizeIds && (
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: prismForId(item.id).dot }}
                      />
                    )}
                    <span
                      className={`truncate font-mono text-[11.5px] font-medium ${
                        selected === item.id ? "text-accent" : "text-fg"
                      }`}
                    >
                      {item.id}
                    </span>
                    {item.isNew && <Badge tone="accent">{t("settings.newBadge")}</Badge>}
                    {!item.isNew && item.dirty && (
                      <Badge tone="accent" title={t("settings.modifiedLocally")}>{t("common.modified")}</Badge>
                    )}
                  </div>
                  {item.summary !== undefined && (
                    <div className="mt-1 truncate text-[10.5px] text-fg-faint">
                      {item.summary}
                    </div>
                  )}
                </div>
                <ChevronRight
                  size={13}
                  aria-hidden
                  className="settings-object-chevron shrink-0 text-fg-faint opacity-0 transition-[opacity,transform] duration-150 group-hover:translate-x-0.5 group-hover:opacity-80"
                />
              </button>
            </div>
          ))}
          {visibleItems.length === 0 && (
            <div className="px-2.5 py-3 text-[11px] text-fg-faint">
              {items.length === 0 ? t("settings.unconfigured") : t("settings.noMatches")}
            </div>
          )}
        </div>
        </>}
        </div>
      </aside>}</SettingsPicker>
      <main ref={editor} className="settings-form min-w-0">
        {selected === null ? (
          <div className="sticky top-0 flex max-h-[calc(100vh-8rem)] min-h-[320px] items-center justify-center">
            <EmptyState
              title={t("settings.selectObjectTitle", { title })}
              description={description}
              action={
                items.length > 0 ? (
                  <UnselectedOverview
                    items={items}
                    onSelect={onSelect}
                    groupTint={groupTint}
                    colorizeIds={colorizeIds}
                  />
                ) : undefined
              }
            />
          </div>
        ) : (
          <div className="flex min-h-full flex-col">
            <div className="settings-object-header sticky top-0 z-10 flex min-h-14 flex-wrap items-center gap-3 border-b border-line bg-bg/85 px-6 py-3 backdrop-blur-md">
              <div className="settings-object-identity min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate font-mono text-[14.5px] font-semibold text-fg">
                    {selected}
                  </h2>
                  {headerBadges}
                </div>
                <p className="mt-0.5 text-[11px] text-fg-muted">{description}</p>
              </div>
              {headerActions && (
                <div className="flex shrink-0 items-center gap-1.5">
                  {headerActions}
                </div>
              )}
            </div>
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-5">
              {children}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function UnselectedOverview({
  items,
  onSelect,
  groupTint,
  colorizeIds = false,
}: {
  items: ObjectListItem[];
  onSelect: (id: string) => void;
  groupTint?: (group: string) => string | undefined;
  colorizeIds?: boolean;
}) {
  const { t } = useI18n();
  const groups: { name: string; count: number; firstId: string }[] = [];
  const byGroup = new Map<string, { name: string; count: number; firstId: string }>();
  for (const item of items) {
    if (!item.group) continue;
    const existing = byGroup.get(item.group);
    if (existing !== undefined) {
      existing.count += 1;
    } else {
      const entry = { name: item.group, count: 1, firstId: item.id };
      byGroup.set(item.group, entry);
      groups.push(entry);
    }
  }
  if (groups.length > 0) {
    return (
      <div className="flex max-w-md flex-wrap justify-center gap-1.5">
        {groups.map((group) => {
          const tint = groupTint?.(group.name);
          return (
            <button
              key={group.name}
              type="button"
              onClick={() => onSelect(group.firstId)}
              style={tint !== undefined ? ({ "--gt": tint } as CSSProperties) : undefined}
              className={`inline-flex items-center gap-1.5 rounded-full border bg-bg-elev px-2.5 py-1 text-[11px] font-medium text-fg-muted transition-colors hover:text-fg dark:bg-white/[0.03] ${
                tint !== undefined
                  ? "obj-overview-pill"
                  : "border-line hover:border-line-strong hover:bg-hover"
              }`}
            >
              {tint !== undefined && (
                <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: tint }} />
              )}
              <span>{t("settings.objectGroupSummary", { group: group.name, count: group.count })}</span>
            </button>
          );
        })}
      </div>
    );
  }
  if (colorizeIds) {
    return (
      <div className="flex max-w-md flex-wrap justify-center gap-1.5">
        {items.slice(0, 12).map((item) => {
          const tint = prismForId(item.id).dot;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              style={{ "--gt": tint } as CSSProperties}
              className="obj-overview-pill inline-flex items-center gap-1.5 rounded-full border bg-bg-elev px-2.5 py-1 font-mono text-[11px] font-medium text-fg-muted transition-colors hover:text-fg dark:bg-white/[0.03]"
            >
              <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: tint }} />
              <span>{item.id}</span>
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <Button variant="outline" size="xs" onClick={() => onSelect(items[0]!.id)}>
      {t("settings.openFirstEntry")}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Create modal
// ---------------------------------------------------------------------------

export function CreateObjectModal({
  title,
  validateId = objectIdError,
  idTitle,
  idDescription,
  existing,
  open,
  onClose,
  onCreate,
  valid = true,
  validHint,
  children,
}: {
  title: string;
  validateId?: (id: string) => string | null;
  idTitle: string;
  idDescription: string;
  existing: string[];
  open: boolean;
  onClose: () => void;
  onCreate: (id: string) => void;
  valid?: boolean;
  validHint?: string;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [id, setId] = useState("");
  useEffect(() => {
    if (!open) setId("");
  }, [open]);
  if (!open) return null;
  const validation = validateId(id);
  const available = id !== "" && validation === null && !existing.includes(id);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-[11px] font-medium text-fg-muted">
            {idTitle}
          </span>
          <input
            autoFocus
            aria-label={idTitle}
            value={id}
            onChange={(event) => setId(event.target.value)}
            className={`${inputClass} font-mono`}
            aria-invalid={validation !== null}
          />
          <span
            className={`mt-1 block text-[10px] ${validation !== null ? "text-danger" : "text-fg-faint"}`}
          >
            {validation ?? idDescription}
          </span>
          {id !== "" && validation === null && existing.includes(id) && (
            <span className="mt-1 block text-[10px] text-danger">{t("settings.anEntryWithThisIdAlreadyExists")}</span>
          )}
        </label>
        {children}
        {!valid && validHint !== undefined && (
          <div className="flex gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-[11px] text-warning">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            {validHint}
          </div>
        )}
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button size="xs" variant="ghost" onClick={onClose}>{t("settings.cancel")}</Button>
          <Button
            size="xs"
            variant="primary"
            disabled={!available || !valid}
            onClick={() => onCreate(id)}
          >
            <Plus size={13} />{t("settings.create")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Delete modal (shows reference locations before staging the delete)
// ---------------------------------------------------------------------------

export function DeleteObjectModal({
  title,
  objectId,
  references,
  open,
  onClose,
  onDelete,
}: {
  title: string;
  objectId: string;
  references: ObjectReference[];
  open: boolean;
  onClose: () => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  if (!open) return null;
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-[12px] leading-5 text-fg-muted">{t("settings.delete")}<span className="font-mono text-fg">{objectId}</span>{t("settings.deleteDraftHint")}</p>
        {references.length > 0 && (
          <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-warning">
              <AlertTriangle size={13} /> {t("settings.referenceCount", { count: references.length })} {t("settings.referencesHint")}</div>
            <ul className="mt-1.5 space-y-1">
              {references.map((reference, index) => (
                <li key={index} className="font-mono text-[11px] break-all text-fg">
                  {reference.path}
                  {reference.detail !== undefined && (
                    <span className="text-fg-faint"> ({reference.detail})</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button size="xs" variant="ghost" onClick={onClose}>{t("settings.cancel")}</Button>
          <Button size="xs" variant="danger" onClick={onDelete}>{t("settings.delete")}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Rename modal (explicit reference handling)
// ---------------------------------------------------------------------------

export function RenameObjectModal({
  title,
  validateId = objectIdError,
  objectId,
  existing,
  references,
  referenceNote,
  open,
  onClose,
  onRename,
}: {
  title: string;
  validateId?: (id: string) => string | null;
  objectId: string;
  existing: string[];
  references: ObjectReference[];
  /** Shown above the update-references toggle. */
  referenceNote: string;
  open: boolean;
  onClose: () => void;
  /** updateReferences=true asks the caller to also rewrite known references. */
  onRename: (newId: string, updateReferences: boolean) => void;
}) {
  const { t } = useI18n();
  const [id, setId] = useState(objectId);
  const [updateRefs, setUpdateRefs] = useState(true);
  useEffect(() => {
    if (open) {
      setId(objectId);
      setUpdateRefs(true);
    }
  }, [open, objectId]);
  if (!open) return null;
  const validation = validateId(id);
  const available =
    id !== objectId && validation === null && !existing.includes(id);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-[11px] font-medium text-fg-muted">
            {t("settings.renameId", { id: objectId })}
          </span>
          <input
            autoFocus
            aria-label={t("settings.newIdPlaceholder")}
            value={id}
            onChange={(event) => setId(event.target.value)}
            className={`${inputClass} font-mono`}
            aria-invalid={validation !== null}
          />
          {validation !== null && (
            <span className="mt-1 block text-[10px] text-danger">{validation}</span>
          )}
          {id !== objectId && validation === null && existing.includes(id) && (
            <span className="mt-1 block text-[10px] text-danger">{t("settings.anEntryWithThisIdAlreadyExists")}</span>
          )}
        </label>
        {references.length > 0 && (
          <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-warning">
              <AlertTriangle size={13} /> {referenceNote}
            </div>
            <ul className="mt-1.5 space-y-1">
              {references.map((reference, index) => (
                <li key={index} className="font-mono text-[11px] break-all text-fg">
                  {reference.path}
                  {reference.detail !== undefined && (
                    <span className="text-fg-faint"> ({reference.detail})</span>
                  )}
                </li>
              ))}
            </ul>
            <label className="mt-2 flex items-center gap-2 text-[11px] text-fg">
              <input
                type="checkbox"
                checked={updateRefs}
                onChange={(event) => setUpdateRefs(event.target.checked)}
                className="accent-accent"
              />{t("settings.alsoUpdateTheseReferencesToTheNewIdIn")}</label>
          </div>
        )}
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button size="xs" variant="ghost" onClick={onClose}>{t("settings.cancel")}</Button>
          <Button
            size="xs"
            variant="primary"
            disabled={!available}
            onClick={() => onRename(id, updateRefs)}
          >{t("settings.rename")}</Button>
        </div>
      </div>
    </Modal>
  );
}
