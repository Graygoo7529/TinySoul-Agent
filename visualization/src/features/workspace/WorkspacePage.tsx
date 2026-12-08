import { t, useI18n, message } from "../../i18n";
/**
 * Workspace page (plan §10/P06).
 *
 * Unified studio workbench: top `h-11` header matching Home & Memory (`Files | Trash`
 * tabs, day selector, New File / New Folder pre-filled with the active directory
 * prefix, Upload, and Search), `w-68` architectural sidebar with external drop
 * upload + internal pointer drag-to-move, and single-row document header.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactElement,
} from "react";
import {
  FolderOpen,
  Loader2,
  RotateCcw,
  Upload,
} from "lucide-react";

import type { DayEntry } from "../../api/v2/session";
import type { WorkspaceManifest, SearchPage } from "../../api/v2/types";
import type { SearchRequestBody } from "../../api/v2/clients";
import { CollapsibleStudioSidebar } from "../../components/shell/CollapsibleStudioSidebar";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { StageBackdropFx } from "../../components/ui/StageBackdropFx";
import { useAppStore } from "../../store/appStore";
import {
  selectActiveDay,
  useConnectionStore,
} from "../../store/connectionStore";
import {
  currentShortcuts,
  isRecordingShortcutTarget,
  matchesShortcut,
} from "../../store/shortcutsStore";
import {
  resolveReference,
  routeTarget,
} from "../resources/router";
import {
  SearchPanel,
  type SearchScopeChoice,
} from "../resources/SearchPanel";
import { FilePanel } from "./FilePanel";
import { PathInputModal } from "./modals";
import { Sidebar } from "./Sidebar";
import { useWorkspaceMutations } from "./mutations";
import { WorkspaceCompanionDock } from "./WorkspaceCompanionDock";
import { useWorkspacePage } from "./store";
import { directoryStats, topLevelDirectories } from "./tree";

interface ManifestView {
  day: string;
  records: WorkspaceManifest["resources"];
}

function hasExternalFiles(event: DragEvent): boolean {
  const types = Array.from(event.dataTransfer?.types ?? []);
  return types.includes("Files") || (event.dataTransfer?.files?.length ?? 0) > 0;
}

function resolveHoveredDropDir(
  target: EventTarget | null,
  fallbackDir: string,
): string {
  if (target instanceof HTMLElement) {
    const dirHolder = target.closest<HTMLElement>("[data-ws-drop-dir]");
    if (dirHolder !== null) {
      return dirHolder.dataset.wsDropDir ?? "";
    }
  }
  return fallbackDir;
}

export function WorkspacePage(): ReactElement {
  useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const activeDay = useConnectionStore(selectActiveDay);
  const viewDay = useWorkspacePage((s) => s.day);
  const ref = useWorkspacePage((s) => s.ref);
  const fragment = useWorkspacePage((s) => s.fragment);
  const setDay = useWorkspacePage((s) => s.setDay);
  const searchOpen = useWorkspacePage((s) => s.searchOpen);
  const setSearchOpen = useWorkspacePage((s) => s.setSearchOpen);
  const select = useWorkspacePage((s) => s.select);

  const isActive = viewDay === null || viewDay === activeDay;
  const apiDay = isActive ? null : viewDay;

  const [manifest, setManifest] = useState<ManifestView | null>(null);
  const [manifestStatus, setManifestStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [days, setDays] = useState<DayEntry[] | null>(null);
  const [createModal, setCreateModal] = useState<"file" | "folder" | null>(null);
  const [externalDropDir, setExternalDropDir] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const manifestRef = useRef(manifest);
  manifestRef.current = manifest;

  const loadManifest = useCallback(
    async (fresh: boolean, signal?: AbortSignal): Promise<void> => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        if (fresh) setManifestStatus("error");
        return;
      }
      if (fresh) setManifestStatus("loading");
      try {
        const result = await clients.workspace.manifest(
          apiDay !== null ? { day: apiDay } : undefined,
          { signal },
        );
        if (signal?.aborted) return;
        setManifest({ day: result.day, records: result.resources });
        setManifestStatus("ready");
      } catch (error) {
        if (signal?.aborted) return;
        if (manifestRef.current !== null && !fresh) {
          useAppStore
            .getState()
            .pushToast(
              "error",
              message("workspace.refreshFailed", {
                detail: error instanceof Error ? error.message : String(error),
              }),
            );
        } else {
          setManifestStatus("error");
        }
      }
    },
    [apiDay],
  );

  // Fresh read on connection, day binding or day rollover.
  useEffect(() => {
    const controller = new AbortController();
    setManifest(null);
    void loadManifest(true, controller.signal);
    return () => controller.abort();
  }, [epoch, apiDay, activeDay, loadManifest]);

  // External changes surface on refocus; mutation responses keep the index
  // current in between.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void loadManifest(false);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadManifest]);

  // Day directory for the selector.
  useEffect(() => {
    const clients = useConnectionStore.getState().clients;
    if (clients === null) {
      setDays(null);
      return;
    }
    const controller = new AbortController();
    clients.session
      .days({ limit: 30 }, { signal: controller.signal })
      .then((page) => {
        if (!controller.signal.aborted) setDays(page.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setDays(null);
      });
    return () => controller.abort();
  }, [epoch]);

  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const applyMutationManifest = useCallback((result: WorkspaceManifest) => {
    if (!isActiveRef.current) return;
    setManifest({ day: result.day, records: result.resources });
    setManifestStatus("ready");
  }, []);
  const mutations = useWorkspaceMutations(applyMutationManifest);

  const record = useMemo(
    () => manifest?.records.find((item) => item.ref === ref) ?? null,
    [manifest, ref],
  );

  // Active directory context: pre-fills New File / New Folder with `dir/`.
  const activeDirectory = useMemo(() => {
    if (record === null) return "";
    if (record.kind === "directory") return record.relative_path;
    const slash = record.relative_path.lastIndexOf("/");
    return slash > 0 ? record.relative_path.slice(0, slash) : "";
  }, [record]);
  const createInitialPrefix = activeDirectory === "" ? "" : `${activeDirectory}/`;
  const defaultUploadDir = record?.kind === "directory" ? record.relative_path : "";

  const dirStats = useMemo(
    () =>
      record !== null && record.kind === "directory" && manifest !== null
        ? directoryStats(manifest.records, record.relative_path)
        : null,
    [manifest, record],
  );

  const scopes = useMemo<SearchScopeChoice[]>(
    () => [
      {
        id: "all",
        label: t("settings.all"),
        value: { kind: "workspace" },
      },
      ...topLevelDirectories(manifest?.records ?? []).map((dir) => ({
        id: `dir:${dir}`,
        label: t("workspace.directoryName", { dir }),
        value: { kind: "directory", ref: `workspace:${dir}` },
      })),
    ],
    [manifest],
  );

  const toggleSearch = useCallback(() => {
    if (!isActive) {
      setDay(null);
      setSearchOpen(true);
      useAppStore.getState().pushToast("info", message("workspace.searchActive"));
      return;
    }
    setSearchOpen(!useWorkspacePage.getState().searchOpen);
  }, [isActive, setDay, setSearchOpen]);

  // Workspace search shortcut (`Mod+Shift+F` by default).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isRecordingShortcutTarget(event.target)) return;
      if (matchesShortcut(event, currentShortcuts().workspace_search)) {
        event.preventDefault();
        toggleSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSearch]);

  const runSearch = useCallback(
    (body: SearchRequestBody, signal: AbortSignal): Promise<SearchPage> => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        return Promise.reject(new Error("Not connected to a backend."));
      }
      return clients.search.searchWorkspace(body, { signal });
    },
    [],
  );

  const openSearchRef = useCallback(
    async (targetRef: string): Promise<void> => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) return;
      const outcome = await resolveReference(clients, targetRef, {});
      if (outcome.status !== "resolved") {
        useAppStore
          .getState()
          .pushToast(outcome.status === "unbound" ? "info" : "error", outcome.detail);
        return;
      }
      const target = outcome.value.target;
      if (
        target.kind === "workspace" &&
        (target.day === null || target.day === activeDay)
      ) {
        select(target.ref, target.fragment);
        return;
      }
      routeTarget(epoch, target);
    },
    [epoch, activeDay, select],
  );

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!isActive || !hasExternalFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const nextDir = resolveHoveredDropDir(event.target, defaultUploadDir);
    if (externalDropDir !== nextDir) {
      setExternalDropDir(nextDir);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget !== null && event.currentTarget.contains(nextTarget)) {
      return;
    }
    setExternalDropDir(null);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (!isActive || !hasExternalFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const targetDir = resolveHoveredDropDir(event.target, defaultUploadDir);
    setExternalDropDir(null);
    const files = [...event.dataTransfer.files];
    if (files.length > 0) {
      void mutations.upload(files, targetDir);
    }
  };

  return (
    <div
      className="relative flex h-full min-h-0 flex-col bg-bg"
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        aria-hidden="true"
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length > 0) void mutations.upload(files, defaultUploadDir);
        }}
      />

      <div className="relative flex min-h-0 flex-1">
        <CollapsibleStudioSidebar tab="workspace">
          <Sidebar
            epoch={epoch}
            viewDay={viewDay}
            activeDay={activeDay}
            days={days}
            onSelectDay={setDay}
            manifest={manifest}
            manifestLoading={manifestStatus === "loading" && manifest === null}
            mutations={mutations}
            externalDropDir={externalDropDir}
            searchOpen={searchOpen}
            onToggleSearch={toggleSearch}
            onCreateFile={() => setCreateModal("file")}
            onCreateFolder={() => setCreateModal("folder")}
            onUploadClick={() => uploadInputRef.current?.click()}
          />
        </CollapsibleStudioSidebar>

        <div className="studio-stage relative flex min-w-0 flex-1 flex-col overflow-hidden">
          <StageBackdropFx />
          <div className="animate-studio-enter relative z-[1] flex min-h-0 min-w-0 flex-1 flex-col">
            {manifestStatus === "error" && manifest === null ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <EmptyState
                  title={t("workspace.manifestUnread")}
                  description={t("workspace.manifestUnavailable")}
                  action={
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void loadManifest(true)}
                    >
                      <RotateCcw size={13} />
                      {t("common.retry")}
                    </Button>
                  }
                />
              </div>
            ) : record !== null ? (
              <FilePanel
                viewDay={viewDay}
                activeDay={activeDay}
                record={record}
                records={manifest?.records ?? []}
                fragment={fragment}
                mutations={mutations}
                directoryStats={dirStats}
              />
            ) : ref !== null && manifestStatus === "ready" ? (
              <div className="flex flex-1 items-center justify-center p-6">
                <EmptyState
                  title={t("workspace.notInManifest")}
                  description={
                    <>
                      <span className="font-mono text-[11px]">{ref}</span>{" "}
                      {t("workspace.notInIndex", { day: manifest?.day ?? "" })}
                    </>
                  }
                  action={
                    <Button variant="outline" size="sm" onClick={() => select(null)}>
                      {t("workspace.backToTree")}
                    </Button>
                  }
                />
              </div>
            ) : manifestStatus === "loading" && manifest === null ? (
              <div className="flex flex-1 items-center justify-center text-fg-faint">
                <Loader2 size={18} className="animate-spin-slow" />
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center p-6">
                <EmptyState
                  icon={<FolderOpen size={26} />}
                  title={t("shell.workspace")}
                  description={
                    isActive
                      ? t("workspace.selectFile")
                      : t("workspace.archiveReadOnly", {
                          day: manifest?.day ?? viewDay ?? "",
                        })
                  }
                />
              </div>
            )}
          </div>

          <WorkspaceCompanionDock hidden={searchOpen && isActive} />
        </div>

        {externalDropDir !== null && (
          <div className="pointer-events-none absolute inset-3 z-30 flex items-end justify-center rounded-xl border-2 border-dashed border-accent/65 bg-accent-soft/15 pb-5">
            <div className="glass-elev shadow-pop flex items-center gap-2 rounded-full border border-accent/45 px-4 py-1.5 text-[12.5px] font-medium text-accent">
              <Upload size={14} />
              <span>
                {t("workspace.dropOverlayHint", {
                  target:
                    externalDropDir === ""
                      ? t("workspace.rootDir")
                      : externalDropDir,
                })}
              </span>
            </div>
          </div>
        )}
      </div>

      {searchOpen && isActive && (
        <SearchPanel
          epoch={epoch}
          actionId="workspace.search"
          identityKey={`workspace|${manifest?.day ?? activeDay ?? ""}`}
          title={t("workspace.search")}
          placeholder={t("workspace.searchPlaceholder")}
          scopes={scopes}
          run={runSearch}
          onOpenRef={(targetRef) => void openSearchRef(targetRef)}
          onClose={() => setSearchOpen(false)}
        />
      )}

      {createModal === "file" && (
        <PathInputModal
          title={t("workspace.newFile")}
          label={t("workspace.pathEGNotesTodoMd")}
          initial={createInitialPrefix}
          submitLabel={t("workspace.createFile")}
          busy={mutations.busy}
          onSubmit={(path) => {
            void mutations.createFile(path).then((created) => {
              if (created !== null) {
                setCreateModal(null);
                select(`workspace:${created}`);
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
          initial={createInitialPrefix}
          submitLabel={t("workspace.createFolder")}
          busy={mutations.busy}
          onSubmit={(path) => {
            void mutations.createDirectory(path).then((created) => {
              if (created !== null) {
                setCreateModal(null);
                select(`workspace:${created}`);
              }
            });
          }}
          onClose={() => setCreateModal(null)}
        />
      )}
    </div>
  );
}
