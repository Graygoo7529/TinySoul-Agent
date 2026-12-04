import { t, useI18n, message } from "../../i18n";
/**
 * Workspace page sidebar (plan §10/P06): the day selector (active writable,
 * archived read-only), the manifest-driven directory tree with tags, filter
 * and drafts, the Files/Trash tabs and drag-in upload (the blob write route
 * exists, so dropping files is a real capability). Search reads the active
 * Workspace only — opening it from an archived day switches back with an
 * explicit note.
 */

import {
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactElement,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  FilePlus2,
  Folder as FolderIcon,
  FolderPlus,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";

import type { DayEntry } from "../../api/v2/session";
import type {
  WorkspaceManifest,
  WorkspaceTrashItem,
  WorkspaceTrashPage,
} from "../../api/v2/types";
import { nextContinuation } from "../../api/v2/pagination";
import { EmptyState } from "../../components/ui/EmptyState";
import { SkeletonRows } from "../../components/ui/Skeleton";
import { Badge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { Tabs } from "../../components/ui/Tabs";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { formatDateTime, formatSize } from "../../utils/format";
import { usePagedSequence } from "../history/usePagedSequence";
import { PathInputModal } from "./modals";
import type { WorkspaceMutations } from "./mutations";
import { useWorkspacePage } from "./store";
import {
  buildWorkspaceTree,
  fileKindIcon,
  filterWorkspaceTree,
  type WorkspaceTreeNode,
} from "./tree";

export function Sidebar({
  epoch,
  days,
  viewDay,
  activeDay,
  manifest,
  manifestLoading,
  mutations,
}: {
  epoch: number;
  /** Day directory first page; null while unavailable. */
  days: DayEntry[] | null;
  viewDay: string | null;
  activeDay: string | null;
  manifest: { day: string; records: WorkspaceManifest["resources"] } | null;
  manifestLoading: boolean;
  mutations: WorkspaceMutations;
}): ReactElement {
  useI18n();
  const isActive = viewDay === null || viewDay === activeDay;
  const apiDay = isActive ? null : viewDay;
  const panel = useWorkspacePage((s) => s.panel);
  const setPanel = useWorkspacePage((s) => s.setPanel);
  const setDay = useWorkspacePage((s) => s.setDay);
  const setSearchOpen = useWorkspacePage((s) => s.setSearchOpen);
  const drafts = useWorkspacePage((s) => s.drafts);
  const [filter, setFilter] = useState("");
  const [createModal, setCreateModal] = useState<"file" | "folder" | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const dirtyLinks = useMemo(() => {
    const prefix = `${apiDay ?? ""}|`;
    const refs = new Set<string>();
    for (const key of Object.keys(drafts)) {
      if (key.startsWith(prefix)) refs.add(key.slice(prefix.length));
    }
    return refs;
  }, [drafts, apiDay]);

  const tree = useMemo(
    () => filterWorkspaceTree(buildWorkspaceTree(manifest?.records ?? []), filter),
    [manifest, filter],
  );

  const openSearch = () => {
    if (!isActive) {
      setDay(null);
      setSearchOpen(true);
      useAppStore
        .getState()
        .pushToast(
          "info",
          message("workspace.searchActive"),
        );
      return;
    }
    setSearchOpen(true);
  };

  const onDrop = (event: DragEvent, targetDir: string): void => {
    event.preventDefault();
    event.stopPropagation();
    setDropActive(false);
    if (!isActive) return;
    const files = [...event.dataTransfer.files];
    if (files.length > 0) void mutations.upload(files, targetDir);
  };
  const onDragOver = (event: DragEvent): void => {
    if (!isActive) return;
    event.preventDefault();
    setDropActive(true);
  };

  return (
    <aside
      className={`flex h-full w-64 shrink-0 flex-col border-r border-line bg-bg-elev/40 ${
        dropActive ? "ring-2 ring-inset ring-accent" : ""
      }`}
      onDragOver={onDragOver}
      onDragLeave={() => setDropActive(false)}
      onDrop={(event) => onDrop(event, "")}
    >
      <div className="space-y-2 border-b border-line px-3 py-2.5">
        <div className="flex items-center gap-2">
          <select
            value={viewDay ?? ""}
            onChange={(event) =>
              setDay(event.target.value === "" ? null : event.target.value)
            }
            aria-label={t("workspace.workspaceDay")}
            className="h-7 min-w-0 flex-1 rounded-lg border border-line bg-bg-elev px-2 text-[12px] outline-none focus:border-accent"
          >
            {days === null && <option value="">{t("workspace.activeWorkspace")}</option>}
            {days?.map((entry) => (
              <option key={entry.day} value={entry.active ? "" : entry.day}>
                {entry.active ? t("workspace.activeDay", { day: entry.day }) : t("workspace.archivedDay", { day: entry.day })}
              </option>
            ))}
            {days !== null &&
              viewDay !== null &&
              !days.some((entry) => entry.day === viewDay) && (
                <option value={viewDay}>{viewDay} {t("memory.archived")}</option>
              )}
          </select>
          <IconButton label={t("workspace.search")} onClick={openSearch}>
            <Search size={15} />
          </IconButton>
        </div>
        <Tabs
          items={[
            { value: "files", label: t("workspace.filesTab") },
            { value: "trash", label: t("workspace.trashTab") },
          ]}
          value={panel}
          onChange={setPanel}
        />
      </div>

      {panel === "files" ? (
        <>
          <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={t("workspace.filter")}
              aria-label={t("workspace.filterFiles")}
              className="h-6.5 min-w-0 flex-1 rounded-md border border-line bg-bg-elev px-2 text-[12px] outline-none focus:border-accent"
            />
            {isActive && (
              <>
                <IconButton
                  label={t("workspace.newFile")}
                  className="h-6.5 w-6.5"
                  onClick={() => setCreateModal("file")}
                >
                  <FilePlus2 size={13} />
                </IconButton>
                <IconButton
                  label={t("workspace.newFolder")}
                  className="h-6.5 w-6.5"
                  onClick={() => setCreateModal("folder")}
                >
                  <FolderPlus size={13} />
                </IconButton>
                <IconButton
                  label={t("workspace.upload")}
                  className="h-6.5 w-6.5"
                  onClick={() => uploadInputRef.current?.click()}
                >
                  <Upload size={13} />
                </IconButton>
                {/* Click and drop share the same upload path (root target). */}
                <input
                  ref={uploadInputRef}
                  type="file"
                  multiple
                  aria-hidden="true"
                  className="hidden"
                  onChange={(event) => {
                    const files = [...(event.target.files ?? [])];
                    event.target.value = "";
                    if (files.length > 0) void mutations.upload(files, "");
                  }}
                />
              </>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
            {manifestLoading ? (
              <div role="status">
                <span className="sr-only">{t("workspace.loadingManifest")}</span>
                <SkeletonRows />
              </div>
            ) : tree.length === 0 ? (
              <EmptyState
                title={filter === "" ? t("workspace.noFiles") : t("memory.matches")}
                description={
                  filter === "" && isActive
                    ? t("workspace.createHint")
                    : undefined
                }
              />
            ) : (
              <TreeLevel
                nodes={tree}
                depth={0}
                dirtyLinks={dirtyLinks}
                onDrop={onDrop}
                onDragOver={onDragOver}
              />
            )}
          </div>
          {isActive && (
            <div className="border-t border-line px-3 py-1.5 text-[10.5px] text-fg-faint">
              <Upload size={10} className="mr-1 inline" />
              {t("workspace.dropFilesUploadExistingNamesRefused")}</div>
          )}
        </>
      ) : (
        <TrashPanel epoch={epoch} apiDay={apiDay} isActive={isActive} mutations={mutations} />
      )}

      {createModal === "file" && (
        <PathInputModal
          title={t("workspace.newFile")}
          label={t("workspace.pathEGNotesTodoMd")}
          submitLabel={t("workspace.createFile")}
          busy={mutations.busy}
          onSubmit={(path) => {
            void mutations.createFile(path).then((created) => {
              if (created !== null) {
                setCreateModal(null);
                useWorkspacePage.getState().select(`workspace:${created}`);
              }
            });
          }}
          onClose={() => setCreateModal(null)}
        />
      )}
      {createModal === "folder" && (
        <PathInputModal
          title={t("workspace.newFolder")}
          label={t("workspace.pathEGNotesAssets")}
          submitLabel={t("workspace.createFolder")}
          busy={mutations.busy}
          onSubmit={(path) => {
            void mutations.createDirectory(path).then((created) => {
              if (created !== null) setCreateModal(null);
            });
          }}
          onClose={() => setCreateModal(null)}
        />
      )}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------

function TreeLevel({
  nodes,
  depth,
  dirtyLinks,
  onDrop,
  onDragOver,
}: {
  nodes: WorkspaceTreeNode[];
  depth: number;
  dirtyLinks: ReadonlySet<string>;
  onDrop: (event: DragEvent, targetDir: string) => void;
  onDragOver: (event: DragEvent) => void;
}): ReactElement {
  return (
    <div>
      {nodes.map((node) => (
        <TreeNodeRow
          key={node.path}
          node={node}
          depth={depth}
          dirtyLinks={dirtyLinks}
          onDrop={onDrop}
          onDragOver={onDragOver}
        />
      ))}
    </div>
  );
}

function TreeNodeRow({
  node,
  depth,
  dirtyLinks,
  onDrop,
  onDragOver,
}: {
  node: WorkspaceTreeNode;
  depth: number;
  dirtyLinks: ReadonlySet<string>;
  onDrop: (event: DragEvent, targetDir: string) => void;
  onDragOver: (event: DragEvent) => void;
}): ReactElement {
  useI18n();
  const [collapsed, setCollapsed] = useState(false);
  const selectedLink = useWorkspacePage((s) => s.ref);
  const select = useWorkspacePage((s) => s.select);
  const ref = `workspace:${node.path}`;

  if (node.kind === "directory") {
    const selected = selectedLink === ref;
    return (
      <div
        onDrop={(event) => onDrop(event, node.path)}
        onDragOver={(event) => {
          event.stopPropagation();
          onDragOver(event);
        }}
      >
        <div
          className={`relative flex h-7 w-full items-center rounded-md border pr-1 text-[12.5px] transition-colors ${
            selected
              ? "aurora-sheath-calm bg-bg-elev font-medium text-accent dark:bg-white/[0.04]"
              : "border-transparent text-fg-muted hover:bg-hover"
          }`}
          style={{ paddingLeft: `${depth * 12 + 2}px` }}
        >
          <button
            type="button"
            aria-label={node.name}
            onClick={() => setCollapsed((value) => !value)}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-faint hover:text-fg"
          >
            {collapsed ? (
              <ChevronRight size={12} className="shrink-0" />
            ) : (
              <ChevronDown size={12} className="shrink-0" />
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              if (node.record !== null) {
                select(ref);
              } else {
                setCollapsed((value) => !value);
              }
            }}
            onDoubleClick={() => setCollapsed((value) => !value)}
            className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
            title={node.path}
          >
            <FolderIcon
              size={13}
              className={`shrink-0 ${selected ? "text-accent" : "text-domain-workspace opacity-80"}`}
            />
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
          </button>
        </div>
        {!collapsed && (
          <TreeLevel
            nodes={node.children}
            depth={depth + 1}
            dirtyLinks={dirtyLinks}
            onDrop={onDrop}
            onDragOver={onDragOver}
          />
        )}
      </div>
    );
  }

  const selected = selectedLink === ref;
  const { Icon: KindIcon, className: kindIconClass } =
    node.record !== null
      ? fileKindIcon(node.record)
      : { Icon: FileIcon, className: "text-fg-faint" };
  return (
    <button
      type="button"
      onClick={() => select(ref)}
      className={`relative flex h-7 w-full items-center gap-1.5 rounded-md border px-1.5 text-left text-[12.5px] transition-colors ${
        selected
          ? "aurora-sheath-calm bg-bg-elev font-medium text-accent dark:bg-white/[0.04]"
          : "border-transparent text-fg-muted hover:bg-hover"
      }`}
      style={{ paddingLeft: `${depth * 12 + 22}px` }}
      title={
        node.record !== null
          ? t("workspace.fileModified", { path: node.path, date: formatDateTime(node.record.mtime_ns / 1e9) })
          : node.path
      }
    >
      <KindIcon size={13} className={`shrink-0 ${kindIconClass}`} />
      <span className="min-w-0 flex-1 truncate">{node.name}</span>
      {dirtyLinks.has(ref) && (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
          title={t("workspace.unsavedEdits")}
        />
      )}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Trash
// ---------------------------------------------------------------------------

function TrashPanel({
  epoch,
  apiDay,
  isActive,
  mutations,
}: {
  epoch: number;
  apiDay: string | null;
  isActive: boolean;
  mutations: WorkspaceMutations;
}): ReactElement {
  useI18n();
  const trash = usePagedSequence<WorkspaceTrashItem, WorkspaceTrashPage>(
    (token, signal) => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        return Promise.reject(new Error("Not connected to a backend."));
      }
      return clients.workspace.listTrash(
        {
          day: apiDay ?? undefined,
          continuation: token ?? undefined,
          limit: 50,
        },
        { signal },
      );
    },
    nextContinuation,
    [epoch, apiDay],
  );

  if (trash.loading) {
    return (
      <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-fg-faint">
        <Loader2 size={13} className="animate-spin-slow" />
        {t("workspace.loadingTrash")}</div>
    );
  }
  if (trash.items.length === 0) {
    return (
      <EmptyState
        icon={<Trash2 size={22} />}
        title={t("workspace.trashEmpty")}
        description={
          trash.error !== null ? trash.error : t("workspace.trashHint")
        }
        action={
          trash.error !== null ? (
            <Button variant="outline" size="xs" onClick={trash.reload}>
              <RotateCcw size={12} />
              {t("common.retry")}</Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
      {trash.items.map((item) => (
        <div
          key={item.ref}
          className="mb-1 rounded-lg border border-line bg-bg-elev px-2.5 py-2"
        >
          <div
            className="truncate text-[12px] font-medium text-fg-muted"
            title={item.original.relative_path}
          >
            {item.original.relative_path}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-fg-faint">
            {item.original.kind !== "directory" && (
              <>
                <span>{formatSize(item.original.size)}</span>
                <span>·</span>
              </>
            )}
            <span>{formatDateTime(item.trashed_at)}</span>
            {item.descendants.length > 0 && (
              <Badge tone="gray" className="px-1 text-[9.5px]">
                +{item.descendants.length} {t("workspace.inside")}</Badge>
            )}
            {item.day !== "" && <span>· {item.day}</span>}
          </div>
          {isActive && (
            <div className="mt-1.5">
              <Button
                variant="outline"
                size="xs"
                loading={mutations.busy}
                onClick={() => {
                  void mutations.restore(item.ref).then((ok) => {
                    if (ok) {
                      useAppStore.getState().pushToast(
                        "success",
                        message("workspace.restored", { path: item.original.relative_path }),
                      );
                      trash.reload();
                    }
                  });
                }}
              >
                <RotateCcw size={11} />
                {t("settings.restore")}</Button>
            </div>
          )}
        </div>
      ))}
      {trash.next !== null && (
        <Button
          variant="outline"
          size="xs"
          className="w-full"
          loading={trash.loadingMore}
          onClick={trash.loadMore}
        >
          {t("common.showMore")}</Button>
      )}
      {trash.error !== null && (
        <div className="px-2 py-1.5 text-[11px] text-danger">{trash.error}</div>
      )}
    </div>
  );
}
