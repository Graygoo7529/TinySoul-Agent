import { t, useI18n, message } from "../../i18n";
/**
 * Workspace directory & trash sidebar (plan §10/P06 + v7 PIN / `.project.md` / `inputs/` guard).
 *
 * Uses the `w-68` (`272px`) architectural sidebar bezel shared with Home &
 * Memory, supports folder-targeted external file drops, provides 5px-threshold
 * pointer drag-to-move for moving writable files and folders across directories
 * (blocking managed read-only `inputs/`), and renders dual-state PIN indicators.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  File as FileIcon,
  FilePlus2,
  Folder as FolderIcon,
  FolderKanban,
  FolderPlus,
  FolderTree,
  ListTree,
  Loader2,
  Pin,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";

import type { DayEntry } from "../../api/v2/session";
import type {
  WorkspaceManifest,
  WorkspaceResourceRecord,
  WorkspaceTrashItem,
  WorkspaceTrashPage,
} from "../../api/v2/types";
import { nextContinuation } from "../../api/v2/pagination";
import { EmptyState } from "../../components/ui/EmptyState";
import { SkeletonRows } from "../../components/ui/Skeleton";
import { Badge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { CalendarPopover } from "../../components/ui/CalendarPopover";
import { Tabs } from "../../components/ui/Tabs";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { formatShortcutInline, useShortcuts } from "../../store/shortcutsStore";
import { formatDateTime, formatSize } from "../../utils/format";
import { usePagedSequence } from "../history/usePagedSequence";
import { useMarkdownHeadingPreview } from "./headingPreview";
import type { WorkspaceMutations } from "./mutations";
import { isMarkdownResource } from "./outlineModel";
import { describeDerivedPinSources } from "./ProjectLensCard";
import { useWorkspacePage, type WorkspacePanel } from "./store";
import { WorkspaceOutlinePanel } from "./WorkspaceOutlinePanel";
import {
  buildWorkspaceTree,
  classifyPinState,
  fileKindIcon,
  isManagedReadOnlyPath,
  type WorkspaceTreeNode,
} from "./tree";

interface HoveredFilePreviewAnchor {
  ref: string;
  record: WorkspaceResourceRecord;
  centerY: number;
  rowRight: number;
}

const DRAG_THRESHOLD_PX = 5;

/**
 * Validate moving `sourcePath` (`file` or `directory`) into `targetDir` (`""` = root).
 * Returns the normalized destination path, or `null` when the move is a no-op,
 * touches read-only `inputs/`, or attempts to move a directory into itself.
 */
export function resolveWorkspaceMoveTarget(
  sourcePath: string,
  sourceKind: "file" | "directory",
  targetDir: string,
): string | null {
  if (isManagedReadOnlyPath(sourcePath) || isManagedReadOnlyPath(targetDir)) {
    return null;
  }
  const baseName = sourcePath.split("/").pop() ?? sourcePath;
  const nextPath = targetDir === "" ? baseName : `${targetDir}/${baseName}`;
  if (nextPath === sourcePath) return null;
  if (
    sourceKind === "directory" &&
    (targetDir === sourcePath || targetDir.startsWith(`${sourcePath}/`))
  ) {
    return null;
  }
  return nextPath;
}

interface ActivePointerDrag {
  sourcePath: string;
  sourceName: string;
  sourceKind: "file" | "directory";
  startX: number;
  startY: number;
  x: number;
  y: number;
  started: boolean;
  hoverDir: string | null;
}

function findDropDirAtPoint(
  clientX: number,
  clientY: number,
  fallbackTarget: EventTarget | null,
): string | null {
  const hitElement =
    typeof document !== "undefined" && typeof document.elementFromPoint === "function"
      ? document.elementFromPoint(clientX, clientY)
      : null;
  const candidate =
    hitElement instanceof HTMLElement
      ? hitElement
      : fallbackTarget instanceof HTMLElement
        ? fallbackTarget
        : null;
  if (candidate === null) return null;
  const zone = candidate.closest<HTMLElement>(
    "[data-ws-no-drop], [data-ws-drop-dir]",
  );
  if (zone === null || zone.hasAttribute("data-ws-no-drop")) return null;
  return zone.dataset.wsDropDir ?? "";
}

export function Sidebar({
  epoch,
  viewDay,
  activeDay,
  days,
  onSelectDay,
  manifest,
  manifestLoading,
  manifestExpired = false,
  mutations,
  externalDropDir,
  searchOpen,
  onToggleSearch,
  onCreateFile,
  onCreateProject,
  onCreateFolder,
  onUploadClick,
}: {
  epoch: number;
  viewDay: string | null;
  activeDay: string | null;
  days: readonly DayEntry[] | null;
  onSelectDay: (day: string | null) => void;
  manifest: {
    day: string;
    schemaVersion?: number;
    records: WorkspaceManifest["resources"];
  } | null;
  manifestLoading: boolean;
  manifestExpired?: boolean;
  mutations: WorkspaceMutations;
  externalDropDir: string | null;
  searchOpen: boolean;
  onToggleSearch: () => void;
  onCreateFile: () => void;
  onCreateProject?: () => void;
  onCreateFolder: () => void;
  onUploadClick: () => void;
}): ReactElement {
  useI18n();
  const isActive = viewDay === null || viewDay === activeDay;
  const apiDay = isActive ? null : viewDay;
  const panel = useWorkspacePage((s) => s.panel);
  const setPanel = useWorkspacePage((s) => s.setPanel);
  const drafts = useWorkspacePage((s) => s.drafts);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed.workspace);
  const shortcuts = useShortcuts();
  const asideRef = useRef<HTMLElement | null>(null);
  const [drag, setDrag] = useState<ActivePointerDrag | null>(null);
  const [hoveredFile, setHoveredFile] =
    useState<HoveredFilePreviewAnchor | null>(null);
  const dragRef = useRef<ActivePointerDrag | null>(null);
  const suppressNextClickRef = useRef(false);

  useEffect(() => {
    if (panel !== "files" || sidebarCollapsed || drag !== null) {
      setHoveredFile(null);
    }
  }, [panel, sidebarCollapsed, drag !== null]);

  useEffect(() => {
    setHoveredFile(null);
  }, [apiDay]);

  const hoveredH1 = useMarkdownHeadingPreview(
    apiDay,
    panel === "files" && !sidebarCollapsed && drag === null ? hoveredFile : null,
  );

  const dirtyLinks = useMemo(() => {
    const prefix = `${apiDay ?? ""}|`;
    const refs = new Set<string>();
    for (const key of Object.keys(drafts)) {
      if (key.startsWith(prefix)) refs.add(key.slice(prefix.length));
    }
    return refs;
  }, [drafts, apiDay]);

  const allRecords = manifest?.records ?? [];
  const schemaVersion = manifest?.schemaVersion;
  const unknownSchema =
    schemaVersion !== undefined &&
    schemaVersion !== 5 &&
    schemaVersion !== 6 &&
    schemaVersion !== 7;
  const canMutateActive = isActive && manifest !== null && !unknownSchema;
  const tree = useMemo(() => buildWorkspaceTree(allRecords), [allRecords]);

  const handleTogglePin = useCallback(
    async (record: WorkspaceResourceRecord) => {
      const missingV7Flags =
        schemaVersion === 7 && typeof record.read_only !== "boolean";
      if (
        !canMutateActive ||
        missingV7Flags ||
        record.can_pin !== true ||
        mutations.busy
      ) {
        return;
      }
      const currentState = classifyPinState(record);
      const nextPinned = currentState !== "explicit";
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
    },
    [isActive, mutations],
  );

  // Pointer drag lifecycle for internal file/folder move.
  useEffect(() => {
    if (drag === null) return;

    const onPointerMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (current === null) return;
      const dist = Math.hypot(
        event.clientX - current.startX,
        event.clientY - current.startY,
      );
      if (!current.started && dist < DRAG_THRESHOLD_PX) return;

      const rawDir = findDropDirAtPoint(
        event.clientX,
        event.clientY,
        event.target,
      );
      const validDir =
        rawDir !== null &&
        resolveWorkspaceMoveTarget(
          current.sourcePath,
          current.sourceKind,
          rawDir,
        ) !== null
          ? rawDir
          : null;

      const next: ActivePointerDrag = {
        ...current,
        started: true,
        x: event.clientX,
        y: event.clientY,
        hoverDir: validDir,
      };
      dragRef.current = next;
      setDrag(next);
    };

    const finishDrag = (commit: boolean, event?: PointerEvent) => {
      const current = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!current || !current.started) return;

      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 60);

      if (!commit) return;
      const rawDir =
        event !== undefined
          ? (findDropDirAtPoint(event.clientX, event.clientY, event.target) ??
            current.hoverDir)
          : current.hoverDir;
      if (rawDir === null) return;
      const destination = resolveWorkspaceMoveTarget(
        current.sourcePath,
        current.sourceKind,
        rawDir,
      );
      if (destination === null) return;

      const sourceRef = `workspace:${current.sourcePath}`;
      void mutations.move(sourceRef, destination).then((moved) => {
        if (moved === null) return;
        const selected = useWorkspacePage.getState().ref;
        if (selected === sourceRef) {
          useWorkspacePage.getState().select(`workspace:${moved}`);
        } else if (
          current.sourceKind === "directory" &&
          selected !== null &&
          selected.startsWith(`${sourceRef}/`)
        ) {
          const suffix = selected.slice(sourceRef.length);
          useWorkspacePage.getState().select(`workspace:${moved}${suffix}`);
        }
      });
    };

    const onPointerUp = (event: PointerEvent) => finishDrag(true, event);
    const onPointerCancel = () => finishDrag(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finishDrag(false);
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [drag !== null, mutations]);

  const beginNodeDrag = (
    node: WorkspaceTreeNode,
    event: ReactPointerEvent<HTMLElement>,
  ) => {
    setHoveredFile(null);
    if (!canMutateActive || mutations.busy || event.button !== 0) return;
    if (
      schemaVersion === 7 &&
      node.record !== null &&
      typeof node.record.read_only !== "boolean"
    ) {
      return;
    }
    if (isManagedReadOnlyPath(node.path, node.record)) return;
    const initial: ActivePointerDrag = {
      sourcePath: node.path,
      sourceName: node.name,
      sourceKind: node.kind,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      started: false,
      hoverDir: null,
    };
    dragRef.current = initial;
    setDrag(initial);
  };

  const handleHoverFile = (anchor: HoveredFilePreviewAnchor) => {
    if (dragRef.current !== null || sidebarCollapsed) return;
    setHoveredFile(anchor);
  };

  const handleLeaveFile = (ref: string) => {
    setHoveredFile((prev) => (prev?.ref === ref ? null : prev));
  };

  const activeDropDir =
    externalDropDir ?? (drag?.started ? drag.hoverDir : null);

  const portalRoot =
    typeof document !== "undefined"
      ? (document.getElementById("root") ?? document.body)
      : null;

  const dragGhost =
    drag?.started === true ? (
      <div
        aria-hidden="true"
        style={{
          position: "fixed",
          left: drag.x + 12,
          top: drag.y + 12,
        }}
        className="glass-elev shadow-pop pointer-events-none z-(--z-toast) flex items-center gap-1.5 rounded-lg border border-line-strong px-2.5 py-1 text-[12px] text-fg"
      >
        {drag.sourceKind === "directory" ? (
          <FolderIcon size={12.5} className="shrink-0 text-domain-workspace" />
        ) : (
          <FileIcon size={12.5} className="shrink-0 text-accent" />
        )}
        <span className="max-w-[180px] truncate font-medium">
          {drag.sourceName}
        </span>
        {drag.hoverDir !== null && (
          <span className="font-mono text-[11px] text-accent">
            → {drag.hoverDir === "" ? t("workspace.rootDir") : drag.hoverDir}
          </span>
        )}
      </div>
    ) : null;

  const h1PreviewTag = (() => {
    if (
      hoveredFile === null ||
      hoveredH1 === null ||
      drag !== null ||
      sidebarCollapsed ||
      panel !== "files"
    ) {
      return null;
    }
    const sidebarRight = asideRef.current?.getBoundingClientRect().right;
    const rawLeft = Math.round(
      (sidebarRight !== undefined && sidebarRight > 0
        ? sidebarRight
        : hoveredFile.rowRight) + 8,
    );
    const viewportW = typeof window !== "undefined" ? window.innerWidth : 0;
    const viewportH = typeof window !== "undefined" ? window.innerHeight : 0;
    const left =
      viewportW > 360
        ? Math.min(Math.max(8, rawLeft), viewportW - 328)
        : Math.max(8, rawLeft);
    const rawTop = Math.round(hoveredFile.centerY);
    const top =
      viewportH > 48 ? Math.min(Math.max(18, rawTop), viewportH - 18) : rawTop;

    return (
      <div
        data-testid="ws-file-h1-preview"
        data-ws-preview-ref={hoveredFile.ref}
        style={{
          position: "fixed",
          left,
          top,
        }}
        className="glass-elev aurora-sheath-calm animate-fade-in shadow-pop pointer-events-none z-(--z-overlay) flex max-w-80 -translate-y-1/2 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] text-fg"
      >
        <span className="shrink-0 rounded bg-accent/14 px-1 py-px font-mono text-[9.5px] font-semibold tracking-tight text-accent">
          H1
        </span>
        <span className="min-w-0 truncate font-medium leading-snug text-fg">
          {hoveredH1}
        </span>
      </div>
    );
  })();

  const searchTooltip = shortcuts.workspace_search
    ? `${t("workspace.search")} (${formatShortcutInline(shortcuts.workspace_search)})`
    : t("workspace.search");

  return (
    <aside
      ref={asideRef}
      data-ws-drop-dir=""
      className={`chrome-sidebar flex h-full w-68 shrink-0 flex-col border-r border-line bg-bg-sidebar transition-shadow ${
        activeDropDir === "" ? "ring-2 ring-inset ring-accent/55" : ""
      }`}
    >
      {/* Row 1: 40px datum-aligned view switcher ([Outline | Files | Trash]) + calendar popover */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1.5 border-b border-line px-2.5">
        <Tabs<WorkspacePanel>
          compact
          items={[
            {
              value: "outline",
              label: (
                <span className="inline-flex items-center gap-1">
                  <ListTree size={11.5} strokeWidth={1.7} />
                  <span>{t("workspace.outlineTab")}</span>
                </span>
              ),
            },
            {
              value: "files",
              label: (
                <span className="inline-flex items-center gap-1">
                  <FolderTree size={11.5} strokeWidth={1.7} />
                  <span>{t("workspace.filesTab")}</span>
                </span>
              ),
            },
            {
              value: "trash",
              label: (
                <span className="inline-flex items-center gap-1">
                  <Trash2 size={11.5} strokeWidth={1.7} />
                  <span>{t("workspace.trashTab")}</span>
                </span>
              ),
            },
          ]}
          value={panel}
          onChange={setPanel}
        />
        <CalendarPopover
          ariaLabel={t("workspace.workspaceDay")}
          days={days}
          selectedDay={viewDay}
          activeDay={activeDay}
          activeLabel={(day) => t("workspace.activeDay", { day })}
          archivedLabel={(day) => t("workspace.archivedDay", { day })}
          fallbackActiveLabel={t("workspace.activeWorkspace")}
          onChange={onSelectDay}
        />
      </div>

      {panel === "files" ? (
        <>
          {/* Row 2: Compact icon action bar ([New File | New Project | New Folder | Upload | Search]) */}
          <div className="flex h-8.5 shrink-0 items-center justify-between gap-1 border-b border-line/70 px-2">
            {isActive ? (
              <div className="flex items-center gap-0.5">
                <IconButton
                  label={t("workspace.newFile")}
                  disabled={!canMutateActive || mutations.busy}
                  onClick={onCreateFile}
                >
                  <FilePlus2 size={14} strokeWidth={1.65} />
                </IconButton>
                {onCreateProject && (
                  <IconButton
                    label={t("workspace.newProject")}
                    disabled={!canMutateActive || mutations.busy}
                    onClick={onCreateProject}
                  >
                    <FolderKanban size={14} strokeWidth={1.65} />
                  </IconButton>
                )}
                <IconButton
                  label={t("workspace.newFolder")}
                  disabled={!canMutateActive || mutations.busy}
                  onClick={onCreateFolder}
                >
                  <FolderPlus size={14} strokeWidth={1.65} />
                </IconButton>
                <IconButton
                  label={t("workspace.upload")}
                  disabled={!canMutateActive || mutations.busy}
                  onClick={onUploadClick}
                >
                  <Upload size={14} strokeWidth={1.65} />
                </IconButton>
              </div>
            ) : (
              <span className="truncate px-1.5 text-[11px] text-warning">
                {t("workspace.archivedReadOnly")}
              </span>
            )}
            <IconButton
              label={t("workspace.search")}
              title={searchTooltip}
              active={searchOpen}
              onClick={onToggleSearch}
            >
              <Search size={14} strokeWidth={1.65} />
            </IconButton>
          </div>

          <div
            data-ws-drop-dir=""
            onScroll={() => setHoveredFile(null)}
            onMouseLeave={() => setHoveredFile(null)}
            className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5 select-none"
          >
            {manifestLoading ? (
              <div role="status">
                <span className="sr-only">{t("workspace.loadingManifest")}</span>
                <SkeletonRows />
              </div>
            ) : manifestExpired ? (
              <EmptyState
                icon={<Clock size={22} />}
                title={t("workspace.archiveExpiredTitle", {
                  day: viewDay ?? "",
                })}
              />
            ) : tree.length === 0 ? (
              <EmptyState
                title={t("workspace.noFiles")}
                description={isActive ? t("workspace.createHint") : undefined}
              />
            ) : (
              <TreeLevel
                nodes={tree}
                depth={0}
                isActive={canMutateActive}
                schemaVersion={schemaVersion}
                allRecords={allRecords}
                dirtyLinks={dirtyLinks}
                draggingPath={drag?.started ? drag.sourcePath : null}
                highlightedDir={activeDropDir}
                suppressClickRef={suppressNextClickRef}
                onPointerDownNode={beginNodeDrag}
                onHoverFile={handleHoverFile}
                onLeaveFile={handleLeaveFile}
                onTogglePin={handleTogglePin}
              />
            )}
          </div>
          {isActive && (
            <div className="border-t border-line px-3 py-1.5 text-[10.5px] text-fg-faint">
              <Upload size={10} className="mr-1 inline" />
              {t("workspace.dropFilesUploadExistingNamesRefused")}
            </div>
          )}
        </>
      ) : panel === "outline" ? (
        <WorkspaceOutlinePanel
          searchOpen={searchOpen}
          searchTooltip={searchTooltip}
          onToggleSearch={onToggleSearch}
        />
      ) : (
        <TrashPanel
          epoch={epoch}
          apiDay={apiDay}
          isActive={isActive}
          mutations={mutations}
        />
      )}

      {h1PreviewTag !== null
        ? portalRoot !== null
          ? createPortal(h1PreviewTag, portalRoot)
          : h1PreviewTag
        : null}

      {dragGhost !== null
        ? portalRoot !== null
          ? createPortal(dragGhost, portalRoot)
          : dragGhost
        : null}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------

function TreeLevel({
  nodes,
  depth,
  isActive,
  schemaVersion,
  allRecords,
  dirtyLinks,
  draggingPath,
  highlightedDir,
  suppressClickRef,
  onPointerDownNode,
  onHoverFile,
  onLeaveFile,
  onTogglePin,
}: {
  nodes: WorkspaceTreeNode[];
  depth: number;
  isActive: boolean;
  schemaVersion?: number;
  allRecords: readonly WorkspaceResourceRecord[];
  dirtyLinks: ReadonlySet<string>;
  draggingPath: string | null;
  highlightedDir: string | null;
  suppressClickRef: { current: boolean };
  onPointerDownNode: (
    node: WorkspaceTreeNode,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  onHoverFile: (anchor: HoveredFilePreviewAnchor) => void;
  onLeaveFile: (ref: string) => void;
  onTogglePin: (record: WorkspaceResourceRecord) => Promise<void>;
}): ReactElement {
  return (
    <div>
      {nodes.map((node) => (
        <TreeNodeRow
          key={node.path}
          node={node}
          depth={depth}
          isActive={isActive}
          schemaVersion={schemaVersion}
          allRecords={allRecords}
          dirtyLinks={dirtyLinks}
          draggingPath={draggingPath}
          highlightedDir={highlightedDir}
          suppressClickRef={suppressClickRef}
          onPointerDownNode={onPointerDownNode}
          onHoverFile={onHoverFile}
          onLeaveFile={onLeaveFile}
          onTogglePin={onTogglePin}
        />
      ))}
    </div>
  );
}

function RowPinSlot({
  record,
  isActive,
  schemaVersion,
  allRecords,
  onTogglePin,
}: {
  record: WorkspaceResourceRecord | null;
  isActive: boolean;
  schemaVersion?: number;
  allRecords: readonly WorkspaceResourceRecord[];
  onTogglePin: (record: WorkspaceResourceRecord) => Promise<void>;
}): ReactElement | null {
  useI18n();
  if (record === null) return null;
  const pinState = classifyPinState(record);
  const missingV7Flags =
    schemaVersion === 7 && typeof record.read_only !== "boolean";
  const canManualPin = isActive && !missingV7Flags && record.can_pin === true;
  if (pinState === "none" && !canManualPin) return null;

  const derivedTooltip = describeDerivedPinSources(record.pin_sources, allRecords);

  if (canManualPin) {
    const label =
      pinState === "explicit"
        ? t("workspace.pinExplicit")
        : pinState === "derived"
          ? `${derivedTooltip ?? t("workspace.pinDerivedProjectSelf")} · ${t("workspace.pinAddExplicit")}`
          : t("workspace.pin");
    return (
      <button
        type="button"
        data-ws-pin-toggle={record.relative_path}
        data-ws-pin-state={pinState}
        aria-label={label}
        title={label}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          void onTogglePin(record);
        }}
        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-opacity ${
          pinState === "explicit"
            ? "text-accent opacity-100 hover:bg-hover"
            : pinState === "derived"
              ? "text-fg-faint opacity-90 hover:bg-hover hover:text-accent"
              : "text-fg-faint opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-hover hover:text-fg"
        }`}
      >
        <Pin
          size={11}
          strokeWidth={1.75}
          className={
            pinState === "explicit"
              ? "fill-current"
              : pinState === "derived"
                ? "-rotate-12"
                : ""
          }
        />
      </button>
    );
  }

  return (
    <span
      data-ws-pin-state={pinState}
      title={
        pinState === "explicit"
          ? t("workspace.pin")
          : (derivedTooltip ?? t("workspace.pinDerivedProjectSelf"))
      }
      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center ${
        pinState === "explicit" ? "text-accent/85" : "text-fg-faint"
      }`}
    >
      <Pin
        size={10.5}
        strokeWidth={1.75}
        className={pinState === "explicit" ? "fill-current" : "-rotate-12"}
      />
    </span>
  );
}

function TreeNodeRow({
  node,
  depth,
  isActive,
  schemaVersion,
  allRecords,
  dirtyLinks,
  draggingPath,
  highlightedDir,
  suppressClickRef,
  onPointerDownNode,
  onHoverFile,
  onLeaveFile,
  onTogglePin,
}: {
  node: WorkspaceTreeNode;
  depth: number;
  isActive: boolean;
  schemaVersion?: number;
  allRecords: readonly WorkspaceResourceRecord[];
  dirtyLinks: ReadonlySet<string>;
  draggingPath: string | null;
  highlightedDir: string | null;
  suppressClickRef: { current: boolean };
  onPointerDownNode: (
    node: WorkspaceTreeNode,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  onHoverFile: (anchor: HoveredFilePreviewAnchor) => void;
  onLeaveFile: (ref: string) => void;
  onTogglePin: (record: WorkspaceResourceRecord) => Promise<void>;
}): ReactElement {
  useI18n();
  const [collapsed, setCollapsed] = useState(false);
  const selectedLink = useWorkspacePage((s) => s.ref);
  const select = useWorkspacePage((s) => s.select);
  const ref = `workspace:${node.path}`;
  const isBeingDragged = draggingPath === node.path;
  const readOnlyNode = isManagedReadOnlyPath(node.path, node.record);

  if (node.kind === "directory") {
    const selected = selectedLink === ref;
    const dropTarget = !readOnlyNode && highlightedDir === node.path;
    return (
      <div
        {...(readOnlyNode
          ? { "data-ws-no-drop": "true" }
          : { "data-ws-drop-dir": node.path })}
      >
        <div
          data-ws-node-path={node.path}
          data-ws-node-kind="directory"
          onPointerDown={(event) => onPointerDownNode(node, event)}
          className={`group relative flex h-7 w-full items-center rounded-md border pr-1 text-[12.5px] transition-colors ${
            dropTarget
              ? "border-accent/65 bg-accent-soft/45 font-medium text-accent ring-1 ring-accent/35"
              : selected
                ? "aurora-sheath-calm bg-bg-elev font-medium text-accent dark:bg-white/[0.05]"
                : "border-transparent text-fg-muted hover:bg-hover"
          } ${isBeingDragged ? "opacity-45" : ""}`}
          style={{ paddingLeft: `${depth * 12 + 2}px` }}
        >
          <button
            type="button"
            aria-label={node.name}
            onPointerDown={(event) => event.stopPropagation()}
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
              if (suppressClickRef.current) return;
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
              className={`shrink-0 ${
                selected || dropTarget
                  ? "text-accent"
                  : readOnlyNode
                    ? "text-fg-faint"
                    : "text-domain-workspace opacity-85"
              }`}
            />
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
          </button>
          <RowPinSlot
            record={node.record}
            isActive={isActive}
            schemaVersion={schemaVersion}
            allRecords={allRecords}
            onTogglePin={onTogglePin}
          />
        </div>
        {!collapsed && (
          <TreeLevel
            nodes={node.children}
            depth={depth + 1}
            isActive={isActive}
            schemaVersion={schemaVersion}
            allRecords={allRecords}
            dirtyLinks={dirtyLinks}
            draggingPath={draggingPath}
            highlightedDir={highlightedDir}
            suppressClickRef={suppressClickRef}
            onPointerDownNode={onPointerDownNode}
            onHoverFile={onHoverFile}
            onLeaveFile={onLeaveFile}
            onTogglePin={onTogglePin}
          />
        )}
      </div>
    );
  }

  const selected = selectedLink === ref;
  const parentDir = node.path.includes("/")
    ? node.path.slice(0, node.path.lastIndexOf("/"))
    : "";
  const parentReadOnly = readOnlyNode || isManagedReadOnlyPath(parentDir);
  const { Icon: KindIcon, className: kindIconClass } =
    node.record !== null
      ? fileKindIcon(node.record)
      : { Icon: FileIcon, className: "text-fg-faint" };
  const canPreviewH1 =
    node.record !== null && isMarkdownResource(node.record);

  return (
    <div
      data-ws-node-path={node.path}
      data-ws-node-kind="file"
      {...(parentReadOnly
        ? { "data-ws-no-drop": "true" }
        : { "data-ws-drop-dir": parentDir })}
      onPointerDown={(event) => onPointerDownNode(node, event)}
      onMouseEnter={(event) => {
        if (!canPreviewH1 || node.record === null) return;
        const rect = event.currentTarget.getBoundingClientRect();
        onHoverFile({
          ref,
          record: node.record,
          centerY: rect.top + rect.height / 2,
          rowRight: rect.right,
        });
      }}
      onMouseLeave={() => {
        if (canPreviewH1) onLeaveFile(ref);
      }}
      className={`group relative flex h-7 w-full items-center gap-1 rounded-md border pr-1 text-[12.5px] transition-colors ${
        selected
          ? "aurora-sheath-calm bg-bg-elev font-medium text-accent dark:bg-white/[0.05]"
          : "border-transparent text-fg-muted hover:bg-hover"
      } ${isBeingDragged ? "opacity-45" : ""}`}
      style={{ paddingLeft: `${depth * 12 + 22}px` }}
    >
      <button
        type="button"
        onFocus={(event) => {
          if (!canPreviewH1 || node.record === null) return;
          if (!event.currentTarget.matches(":focus-visible")) return;
          const rect = event.currentTarget.getBoundingClientRect();
          onHoverFile({
            ref,
            record: node.record,
            centerY: rect.top + rect.height / 2,
            rowRight: rect.right,
          });
        }}
        onBlur={() => {
          if (canPreviewH1) onLeaveFile(ref);
        }}
        onClick={() => {
          if (suppressClickRef.current) return;
          select(ref);
        }}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
        title={
          node.record !== null
            ? t("workspace.fileModified", {
                path: node.path,
                date: formatDateTime(node.record.mtime_ns / 1e9),
              })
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
      <RowPinSlot
        record={node.record}
        isActive={isActive}
        schemaVersion={schemaVersion}
        allRecords={allRecords}
        onTogglePin={onTogglePin}
      />
    </div>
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
        {t("workspace.loadingTrash")}
      </div>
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
              {t("common.retry")}
            </Button>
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
                +{item.descendants.length} {t("workspace.inside")}
              </Badge>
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
                        message("workspace.restored", {
                          path: item.original.relative_path,
                        }),
                      );
                      trash.reload();
                    }
                  });
                }}
              >
                <RotateCcw size={11} />
                {t("settings.restore")}
              </Button>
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
          {t("common.showMore")}
        </Button>
      )}
      {trash.error !== null && (
        <div className="px-2 py-1.5 text-[11px] text-danger">{trash.error}</div>
      )}
    </div>
  );
}
