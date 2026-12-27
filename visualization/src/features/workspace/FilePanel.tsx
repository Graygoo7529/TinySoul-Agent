import { t, useI18n, message } from "../../i18n";
/**
 * Selected-resource panel of the Workspace page (plan §10/P06 + v7 PIN / `not_archived` / `inputs/` / `copy`).
 *
 * Merges resource metadata (transient single-hop return breadcrumb, clickable
 * path breadcrumbs, 1-click copy `workspace:` reference, media type, file size,
 * `对话输入 · 只读` / archived badges, dirty badge) and view/edit/resource
 * actions (PIN toggle, Attach image to Chat, Copy to Today's Workspace, Move,
 * Download, Trash) into a single compact `min-h-10` top bar.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  CopyPlus,
  Download,
  Folder as FolderIcon,
  FolderInput,
  FolderKanban,
  MessageSquarePlus,
  Pin,
  Trash2,
} from "lucide-react";

import type { WorkspaceResourceRecord } from "../../api/v2/types";
import { Badge, StatusPill } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { useAppStore } from "../../store/appStore";
import {
  currentShortcuts,
  isRecordingShortcutTarget,
  matchesShortcut,
} from "../../store/shortcutsStore";
import { formatSize } from "../../utils/format";
import { composerAttachmentOptions } from "../chat/composer/attachmentPrep";
import { useComposerDraft } from "../chat/composer/composerDraft";
import { BlobView } from "./BlobView";
import {
  buildCopySourceRef,
  CopyToWorkspaceModal,
  defaultCopyTargetPath,
  PathInputModal,
} from "./modals";
import type { WorkspaceMutations } from "./mutations";
import {
  describeDerivedPinSources,
  ProjectLensCard,
} from "./ProjectLensCard";
import { useWorkspacePage, workspaceDraftKey } from "./store";
import { TextFileView } from "./TextFileView";
import { downloadWorkspaceBlob } from "./download";
import {
  classifyPinState,
  isManagedReadOnlyPath,
  mediaTypeLabel,
  type DirectoryStats,
} from "./tree";

type PanelModal = "move" | "trash" | "copy" | "returnConfirm" | null;

export function WorkspaceResourceHeader({
  left,
  right,
}: {
  left: ReactNode;
  right: ReactNode;
}): ReactElement {
  return (
    <div className="header-glint flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-bg-sidebar/45 px-3.5 py-0.5">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {left}
      </div>
      <div className="flex shrink-0 items-center gap-1">{right}</div>
    </div>
  );
}

function isEditableFormTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

export function FilePanel({
  viewDay,
  activeDay,
  manifestDay,
  schemaVersion,
  record,
  records,
  fragment,
  mutations,
  directoryStats: dirStats,
}: {
  viewDay: string | null;
  activeDay: string | null;
  manifestDay?: string;
  schemaVersion?: number;
  record: WorkspaceResourceRecord;
  records: readonly WorkspaceResourceRecord[];
  fragment: string | null;
  mutations: WorkspaceMutations;
  directoryStats?: DirectoryStats | null;
}): ReactElement {
  useI18n();
  const isActive = viewDay === null || viewDay === activeDay;
  const apiDay = isActive ? null : viewDay;
  const select = useWorkspacePage((s) => s.select);
  const openFile = useWorkspacePage((s) => s.openFile);
  const returnFrom = useWorkspacePage((s) => s.returnFrom);
  const draftKey = workspaceDraftKey(apiDay, record.ref);
  const dirty = useWorkspacePage((s) => s.drafts[draftKey] !== undefined);
  const setDraft = useWorkspacePage((s) => s.setDraft);

  const [modal, setModal] = useState<PanelModal>(null);
  const [externalChange, setExternalChange] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [copiedRef, setCopiedRef] = useState(false);
  const [forcedNotArchived, setForcedNotArchived] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const baselineRef = useRef<{ mtime: number; size: number } | null>(null);

  const unknownSchema =
    schemaVersion !== undefined &&
    schemaVersion !== 5 &&
    schemaVersion !== 6 &&
    schemaVersion !== 7;
  const missingV7ActiveFlags =
    isActive && schemaVersion === 7 && typeof record.read_only !== "boolean";
  const isReadOnly =
    unknownSchema ||
    missingV7ActiveFlags ||
    isManagedReadOnlyPath(record.relative_path, record);
  const isManagedInput = isManagedReadOnlyPath(record.relative_path, record);
  const canManualPin =
    isActive && !unknownSchema && !missingV7ActiveFlags && record.can_pin === true;
  const isNotArchived =
    !isActive &&
    record.kind !== "directory" &&
    (record.body_status === "not_archived" || forcedNotArchived);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // A new selection adopts the current record as its baseline.
  useEffect(() => {
    baselineRef.current = { mtime: record.mtime_ns, size: record.size };
    setExternalChange(false);
    setCopiedRef(false);
    setForcedNotArchived(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.ref, viewDay]);

  // Clear stale text document/controller projection whenever displaying a
  // directory, binary blob, or `not_archived` historical record card.
  useEffect(() => {
    if (record.kind === "directory" || record.kind !== "text" || isNotArchived) {
      useWorkspacePage.getState().setActiveDocument(null);
      useWorkspacePage.getState().setActiveControllers(null);
    }
  }, [record.ref, record.kind, isNotArchived]);

  // Later manifest refreshes: a changed record is an external change.
  useEffect(() => {
    const baseline = baselineRef.current;
    if (baseline === null) return;
    if (record.mtime_ns === baseline.mtime && record.size === baseline.size) {
      return;
    }
    if (dirty) {
      setExternalChange(true);
    } else {
      baselineRef.current = { mtime: record.mtime_ns, size: record.size };
      setReloadToken((token) => token + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.mtime_ns, record.size, dirty]);

  // Rename/move shortcut (`F2` by default) when reading a writable active resource.
  useEffect(() => {
    if (!isActive || isReadOnly || dirty || modal !== null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        isRecordingShortcutTarget(event.target) ||
        isEditableFormTarget(event.target)
      ) {
        return;
      }
      if (matchesShortcut(event, currentShortcuts().workspace_rename)) {
        event.preventDefault();
        setModal("move");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isActive, isReadOnly, dirty, modal]);

  const adoptRecord = (committed: WorkspaceResourceRecord): void => {
    baselineRef.current = { mtime: committed.mtime_ns, size: committed.size };
    setExternalChange(false);
    setReloadToken((token) => token + 1);
  };

  const closeModal = () => setModal(null);
  const isText = record.kind === "text";
  const isImage = record.media_type.startsWith("image/");
  const typeLabel = mediaTypeLabel(record.media_type);
  const pathSegments = useMemo(
    () => record.relative_path.split("/").filter(Boolean),
    [record.relative_path],
  );
  const fileName = pathSegments[pathSegments.length - 1] ?? record.relative_path;

  const directoryRefs = useMemo(
    () =>
      new Set(
        records
          .filter((item) => item.kind === "directory")
          .map((item) => item.ref),
      ),
    [records],
  );

  const handleCopyRef = () => {
    void navigator.clipboard?.writeText(record.ref).catch(() => undefined);
    setCopiedRef(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedRef(false);
      copyTimerRef.current = null;
    }, 1400);
  };

  const handleTogglePin = useCallback(async () => {
    if (!canManualPin || mutations.busy) return;
    const pinState = classifyPinState(record);
    const nextPinned = pinState !== "explicit";
    const updated = await mutations.pin([record.ref], nextPinned);
    if (updated === null) return;
    if (nextPinned) {
      useAppStore
        .getState()
        .pushToast("success", message("workspace.pinnedToast", { count: 1 }));
    } else {
      const after = updated.find((item) => item.ref === record.ref);
      if (after?.pinned === true) {
        useAppStore
          .getState()
          .pushToast("info", message("workspace.stillPinnedDerived"));
      } else {
        useAppStore
          .getState()
          .pushToast("success", message("workspace.unpinnedToast"));
      }
    }
  }, [canManualPin, mutations, record]);

  const handleAttachToChat = () => {
    const dayForAttachment = manifestDay ?? activeDay ?? "";
    if (!dayForAttachment) return;
    const added = useComposerDraft.getState().addWorkspaceImage(
      {
        ref: record.ref,
        day: dayForAttachment,
        name: fileName,
        size: record.size,
        mediaType: record.media_type,
      },
      composerAttachmentOptions(),
    );
    if (added) {
      useAppStore
        .getState()
        .pushToast("success", message("workspace.attachedToChat"), {
          label: message("shell.chat"),
          onClick: () => {
            useAppStore.getState().setActiveTab("chat");
            useComposerDraft.getState().requestFocus();
          },
        });
    }
  };

  const runMove = async (target: string): Promise<void> => {
    const moved = await mutations.move(record.ref, target);
    if (moved !== null) {
      closeModal();
      select(`workspace:${moved}`);
    }
  };

  const runTrash = async (): Promise<void> => {
    const ok = await mutations.trash(record.ref);
    if (ok) {
      closeModal();
      select(null);
      useAppStore.getState().pushToast("success", message("workspace.trashed"), {
        label: message("workspace.viewTrash"),
        onClick: () => useWorkspacePage.getState().setPanel("trash"),
      });
    }
  };

  const pinState = classifyPinState(record);
  const derivedPinSummary = describeDerivedPinSources(
    record.pin_sources,
    records,
  );
  const derivedProjectRefs = useMemo(
    () =>
      (record.pin_sources ?? []).filter((src) => src.startsWith("workspace:")),
    [record.pin_sources],
  );

  const showReturnPill =
    isActive && returnFrom !== null && returnFrom.ref === record.ref;

  const triggerReturnToArchive = () => {
    if (returnFrom === null) return;
    if (dirty) {
      setModal("returnConfirm");
      return;
    }
    openFile({ day: returnFrom.day, ref: returnFrom.ref, fragment: null });
  };

  const canCopyToToday =
    record.kind !== "directory" &&
    !isNotArchived &&
    ((isActive && isReadOnly) || (!isActive && !unknownSchema));

  const headerIdentity = (
    <>
      {showReturnPill && returnFrom !== null && (
        <button
          type="button"
          data-testid="ws-return-archive-pill"
          onClick={triggerReturnToArchive}
          className="aurora-sheath-calm inline-flex shrink-0 items-center gap-1 rounded-full border bg-bg-elev px-2 py-0.5 text-[11px] font-medium text-accent transition-colors hover:bg-active"
        >
          <ArrowLeft size={11} />
          <span>
            {t("workspace.returnToArchiveDay", { day: returnFrom.day })}
          </span>
        </button>
      )}

      <nav
        aria-label="Workspace path"
        className="flex min-w-0 items-center gap-0.5 text-[12.5px]"
      >
        {pathSegments.slice(0, -1).map((segment, index) => {
          const ancestorPath = pathSegments.slice(0, index + 1).join("/");
          const ancestorRef = `workspace:${ancestorPath}`;
          const navigable = directoryRefs.has(ancestorRef);
          return (
            <span key={ancestorPath} className="flex shrink-0 items-center gap-0.5">
              {navigable ? (
                <button
                  type="button"
                  onClick={() => select(ancestorRef)}
                  className="max-w-[120px] truncate rounded px-1 py-0.5 text-fg-muted transition-colors hover:bg-hover hover:text-fg"
                  title={ancestorPath}
                >
                  {segment}
                </button>
              ) : (
                <span
                  className="max-w-[120px] truncate px-1 text-fg-faint"
                  title={ancestorPath}
                >
                  {segment}
                </span>
              )}
              <ChevronRight size={11} className="shrink-0 text-fg-faint/70" />
            </span>
          );
        })}
        <span
          className="min-w-0 truncate px-0.5 text-[13px] font-medium text-fg"
          title={record.ref}
        >
          {fileName}
        </span>
      </nav>

      <button
        type="button"
        onClick={handleCopyRef}
        aria-label={t("workspace.copyRef", { ref: record.ref })}
        title={record.ref}
        className="inline-flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded text-fg-faint transition-colors hover:bg-hover hover:text-fg focus-ring"
      >
        {copiedRef ? (
          <Check size={12} className="text-success" />
        ) : (
          <Copy size={11.5} />
        )}
      </button>

      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-faint">
        {!isActive && !isNotArchived && (
          <Badge tone="yellow">{t("workspace.archivedReadOnly")}</Badge>
        )}
        {isNotArchived && (
          <Badge tone="slate">{t("workspace.notArchivedBadge")}</Badge>
        )}
        {isActive && isManagedInput && (
          <Badge tone="slate">{t("workspace.managedInputReadOnly")}</Badge>
        )}
        {typeLabel !== null && (
          <span
            className="truncate rounded border border-line/70 bg-bg-sunken/80 px-1.5 py-px text-[10.5px] text-fg-muted"
            title={record.media_type}
          >
            {typeLabel}
          </span>
        )}
        {record.kind !== "directory" && (
          <span className="font-mono text-[11px] tabular-nums">
            {formatSize(record.size)}
          </span>
        )}
        {derivedProjectRefs.map((projRef) => {
          const proj = records.find((r) => r.ref === projRef);
          const label =
            proj?.project?.title ?? projRef.replace(/^workspace:/, "");
          return (
            <button
              key={projRef}
              type="button"
              onClick={() => select(projRef)}
              title={t("workspace.pinDerivedByProject", { sources: label })}
              className="inline-flex items-center gap-1 rounded-md border border-line/80 bg-bg-sunken/70 px-1.5 py-0.5 text-[10.5px] text-fg-muted transition-colors hover:border-accent/45 hover:text-accent"
            >
              <FolderKanban size={10.5} className="shrink-0 text-domain-workspace" />
              <span className="max-w-[140px] truncate">{label}</span>
            </button>
          );
        })}
        {dirty && <Badge tone="accent">{t("workspace.edited")}</Badge>}
      </div>
    </>
  );

  const pinButtonLabel =
    pinState === "explicit"
      ? t("workspace.pinExplicit")
      : pinState === "derived"
        ? `${derivedPinSummary ?? t("workspace.pinDerivedProjectSelf")} · ${t("workspace.pinAddExplicit")}`
        : t("workspace.pin");

  const fileActions = (
    <>
      {canManualPin && (
        <IconButton
          label={pinButtonLabel}
          title={pinButtonLabel}
          active={pinState === "explicit"}
          disabled={mutations.busy}
          className="h-7 w-7"
          onClick={() => void handleTogglePin()}
        >
          <Pin
            size={13.5}
            className={
              pinState === "explicit"
                ? "fill-current text-accent"
                : pinState === "derived"
                  ? "-rotate-12 text-fg-muted"
                  : ""
            }
          />
        </IconButton>
      )}
      {isActive && isImage && (
        <IconButton
          label={t("workspace.attachToChat")}
          className="h-7 w-7"
          onClick={handleAttachToChat}
        >
          <MessageSquarePlus size={14} />
        </IconButton>
      )}
      {canCopyToToday && (
        <IconButton
          label={t("workspace.copyToToday")}
          className="h-7 w-7"
          onClick={() => setModal("copy")}
        >
          <CopyPlus size={14} />
        </IconButton>
      )}
      {isActive && !isReadOnly && (
        <IconButton
          label={t("workspace.moveRename")}
          className="h-7 w-7"
          onClick={() => setModal("move")}
        >
          <FolderInput size={14} />
        </IconButton>
      )}
      {record.kind !== "directory" && !isNotArchived && (
        <IconButton
          label={t("settings.download")}
          className="h-7 w-7"
          onClick={() => void downloadWorkspaceBlob(record.ref, apiDay, fileName)}
        >
          <Download size={14} />
        </IconButton>
      )}
      {isActive && !isReadOnly && (
        <IconButton
          label={t("workspace.moveTrash")}
          className="h-7 w-7"
          onClick={() => setModal("trash")}
        >
          <Trash2 size={14} />
        </IconButton>
      )}
    </>
  );

  const externalBanner = externalChange ? (
    <div className="flex items-center gap-2 border-b border-line bg-warning-soft px-4 py-2 text-[12px] text-warning">
      <AlertTriangle size={12} className="shrink-0" />
      <span className="min-w-0 flex-1">{t("workspace.changedOnDisk")}</span>
      <button
        type="button"
        className="shrink-0 font-medium hover:underline"
        onClick={() => {
          setDraft(draftKey, null);
          baselineRef.current = {
            mtime: record.mtime_ns,
            size: record.size,
          };
          setExternalChange(false);
          setReloadToken((token) => token + 1);
        }}
      >
        {t("common.reload")}
      </button>
      <button
        type="button"
        className="shrink-0 font-medium hover:underline"
        onClick={() => setExternalChange(false)}
      >
        {t("workspace.keepEditing")}
      </button>
    </div>
  ) : null;

  const archivedDayLabel = apiDay ?? manifestDay ?? "";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {record.kind === "directory" ? (
        <>
          <WorkspaceResourceHeader left={headerIdentity} right={fileActions} />
          {externalBanner}
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="max-w-sm space-y-2 text-center">
              <FolderIcon size={26} className="mx-auto text-fg-faint" />
              <div className="text-sm font-medium text-fg-muted">
                {record.relative_path}
              </div>
              {dirStats != null && (
                <div className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg-sunken px-3 py-1 text-[11px] text-fg-muted">
                  {dirStats.files === 0 && dirStats.subdirs === 0 ? (
                    t("workspace.emptyDirectory")
                  ) : (
                    <>
                      {dirStats.files > 0 && (
                        <span>
                          <span className="font-mono font-semibold text-fg">
                            {dirStats.files}
                          </span>{" "}
                          {t("workspace.filesUnit")}
                        </span>
                      )}
                      {dirStats.files > 0 && dirStats.subdirs > 0 && (
                        <span className="text-fg-faint">·</span>
                      )}
                      {dirStats.subdirs > 0 && (
                        <span>
                          <span className="font-mono font-semibold text-fg">
                            {dirStats.subdirs}
                          </span>{" "}
                          {t("workspace.directoriesUnit")}
                        </span>
                      )}
                      <span className="text-fg-faint">·</span>
                      <span>
                        {t("workspace.totalPrefix")}
                        <span className="font-mono font-semibold text-fg">
                          {formatSize(dirStats.totalBytes)}
                        </span>
                      </span>
                    </>
                  )}
                </div>
              )}
              <div className="text-[12px] text-fg-faint">
                {t("workspace.directoryHint")}
              </div>
            </div>
          </div>
        </>
      ) : isNotArchived ? (
        <>
          <WorkspaceResourceHeader left={headerIdentity} right={fileActions} />
          <div className="doc-reading-scroll flex min-h-0 flex-1 items-start justify-center overflow-y-auto p-6">
            <div
              data-testid="ws-not-archived-card"
              className="mt-6 w-full max-w-[68ch] space-y-4 rounded-xl border border-line-strong/75 bg-bg-elev/85 px-5 py-5 shadow-card dark:bg-white/[0.03]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-accent/10 text-accent">
                    <Pin size={14} />
                  </span>
                  <h2 className="text-[14.5px] font-semibold text-fg">
                    {t("workspace.notArchivedTitle")}
                  </h2>
                </div>
                <StatusPill variant="inactive">
                  {t("workspace.notArchivedBadge")}
                </StatusPill>
              </div>

              <p className="text-[13px] leading-6 text-fg-muted">
                {t("workspace.notArchivedDesc", { day: archivedDayLabel })}
              </p>

              {(record.pin_sources?.length ?? 0) > 0 && (
                <div className="rounded-lg border border-line bg-bg-sunken/70 px-3 py-2 text-[12px] text-fg-muted">
                  <span className="font-mono text-[11.5px] text-fg">
                    {record.relative_path}
                  </span>
                  {" · "}
                  <span>{formatSize(record.size)}</span>
                  {derivedPinSummary !== null && (
                    <>
                      {" · "}
                      <span>{derivedPinSummary}</span>
                    </>
                  )}
                  {record.pin_sources?.includes("explicit") && (
                    <>
                      {" · "}
                      <span>{t("workspace.pin")}</span>
                    </>
                  )}
                </div>
              )}

              {record.project != null && (
                <ProjectLensCard
                  projectRef={record.ref}
                  project={record.project}
                  isActive={false}
                  records={records}
                  onSelectWorkspaceRef={(targetRef) => select(targetRef)}
                />
              )}

              <div className="flex items-center justify-end pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="ws-open-current-same-path"
                  className="aurora-sheath-calm"
                  onClick={() =>
                    openFile({
                      day: null,
                      ref: record.ref,
                      fragment: null,
                      returnFrom:
                        archivedDayLabel !== ""
                          ? { day: archivedDayLabel, ref: record.ref }
                          : null,
                    })
                  }
                >
                  <span>{t("workspace.openCurrentSamePath")}</span>
                  <ArrowUpRight size={13} />
                </Button>
              </div>
            </div>
          </div>
        </>
      ) : isText ? (
        <TextFileView
          ref={record.ref}
          day={apiDay}
          isActive={isActive}
          isReadOnly={isReadOnly}
          fragment={fragment}
          record={record}
          records={records}
          reloadToken={reloadToken}
          mutations={mutations}
          headerIdentity={headerIdentity}
          fileActions={fileActions}
          externalBanner={externalBanner}
          onSaved={adoptRecord}
          onConsumeFragment={() => select(record.ref)}
          onSelectWorkspaceRef={(targetRef) => select(targetRef)}
          onContentNotArchived={() => setForcedNotArchived(true)}
        />
      ) : (
        <>
          <WorkspaceResourceHeader left={headerIdentity} right={fileActions} />
          {externalBanner}
          <BlobView
            ref={record.ref}
            day={apiDay}
            record={record}
            onContentNotArchived={() => setForcedNotArchived(true)}
            onCopyToToday={canCopyToToday ? () => setModal("copy") : undefined}
          />
        </>
      )}

      {modal === "copy" && (
        <CopyToWorkspaceModal
          sourceRef={buildCopySourceRef(record.ref, apiDay)}
          defaultTargetPath={defaultCopyTargetPath(record.relative_path)}
          runCopy={mutations.copy}
          onClose={closeModal}
        />
      )}

      {modal === "move" && (
        <PathInputModal
          title={t("workspace.moveRename")}
          label={t("workspace.targetPath")}
          initial={record.relative_path}
          submitLabel={t("workspace.move")}
          busy={mutations.busy}
          onSubmit={(path) => void runMove(path)}
          onClose={closeModal}
        />
      )}

      {modal === "trash" && (
        <Modal title={t("workspace.moveTrash")} onClose={closeModal} width="max-w-sm">
          <div className="space-y-3">
            <p className="text-[13px] text-fg-muted">
              {t("workspace.move")}{" "}
              <span className="font-mono text-[12px] text-fg">
                {record.relative_path}
              </span>{" "}
              {t("workspace.trashItStaysRestorableTrashTabThere")}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closeModal}>
                {t("runtime.cancel")}
              </Button>
              <Button
                variant="danger"
                loading={mutations.busy}
                onClick={() => void runTrash()}
              >
                {t("workspace.moveTrash")}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {modal === "returnConfirm" && returnFrom !== null && (
        <Modal title={t("workspace.unsavedEdits")} onClose={closeModal} width="max-w-sm">
          <div className="space-y-3">
            <p className="text-[13px] text-fg-muted">
              {t("workspace.unsaved")}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closeModal}>
                {t("runtime.cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setDraft(draftKey, null);
                  closeModal();
                  openFile({
                    day: returnFrom.day,
                    ref: returnFrom.ref,
                    fragment: null,
                  });
                }}
              >
                {t("common.discard")}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
