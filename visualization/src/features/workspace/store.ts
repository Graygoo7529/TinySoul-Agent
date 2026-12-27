/**
 * Workspace page state (plan §10/P06).
 *
 * The page binds one day (null = the active day) and one selected resource.
 * Unsaved editor drafts survive tab switches and survive external manifest
 * changes — a refresh never silently overwrites typed text. Drafts, the active
 * text-view projection bridge (consumed by the Outline panel and the
 * bottom-right companion dock without duplicate HTTP reads), and the quick
 * floating chat draft are in-memory only.
 */

import { create } from "zustand";

import type { WorkspaceManifest } from "../../api/v2/types";
import type { WorkspaceOutlineItem } from "./outlineModel";

export interface WorkspaceOpenFile {
  ref: string;
  /** Day binding; null means the active day. */
  day: string | null;
  /** Raw `#…` fragment carried by the reference that opened the file. */
  fragment: string | null;
  /** Optional single-hop return breadcrumb when jumping from a `not_archived` historical record to today's file. */
  returnFrom?: { day: string; ref: string } | null;
}

export type WorkspacePanel = "files" | "outline" | "trash";

/** In-memory snapshot of the currently mounted text resource in `TextFileView`. */
export interface WorkspaceActiveDocument {
  ref: string;
  day: string | null;
  relativePath: string;
  mediaType: string;
  suffix: string;
  isMarkdown: boolean;
  text: string;
  loading: boolean;
  complete: boolean;
  hasMore: boolean;
  loadingMore: boolean;
}

/** High-frequency scroll & Scroll-Spy state, isolated from `activeDocument`. */
export interface WorkspaceScrollState {
  scrollable: boolean;
  progress: number;
  activeOutlineId: string | null;
}

/** Imperative view actions registered by the active `TextFileView` / stage. */
export interface WorkspaceViewControllers {
  navigateToOutlineItem: (item: WorkspaceOutlineItem) => void;
  scrollToTop: () => void;
  loadMore: () => void;
}

const INITIAL_SCROLL_STATE: WorkspaceScrollState = {
  scrollable: false,
  progress: 0,
  activeOutlineId: null,
};

interface WorkspacePageState {
  /** Selected day; null = active day. */
  day: string | null;
  /** Selected resource ref (fragment-free). */
  ref: string | null;
  /** Fragment waiting to be located in the selected resource. */
  fragment: string | null;
  panel: WorkspacePanel;
  searchOpen: boolean;
  /** Unsaved editor text by `${day ?? ""}|${ref}`. */
  drafts: Record<string, string>;
  /** Unsent note inside the bottom-right floating quick-send composer. */
  quickDraft: string;
  /** Currently mounted text resource projection (null for directory/blob/empty). */
  activeDocument: WorkspaceActiveDocument | null;
  /** Scroll progress (`0..100`) and active Scroll-Spy outline item id. */
  scrollState: WorkspaceScrollState;
  /** Imperative scroll/navigation callbacks bound by the mounted text view. */
  activeControllers: WorkspaceViewControllers | null;
  /** Transient single-hop return link back to the archived day record that initiated "View current file". */
  returnFrom: { day: string; ref: string } | null;
  /** Latest active-day manifest committed by an out-of-page mutation (e.g. Copy from Chat/Inspector overlay). */
  externalManifest: WorkspaceManifest | null;

  setDay: (day: string | null) => void;
  select: (ref: string | null, fragment?: string | null) => void;
  /** Router entry: open one resource at its day and fragment. */
  openFile: (target: WorkspaceOpenFile) => void;
  setPanel: (panel: WorkspacePanel) => void;
  setSearchOpen: (open: boolean) => void;
  setDraft: (key: string, text: string | null) => void;
  setQuickDraft: (text: string) => void;
  setActiveDocument: (doc: WorkspaceActiveDocument | null) => void;
  setScrollState: (next: WorkspaceScrollState) => void;
  setActiveControllers: (controllers: WorkspaceViewControllers | null) => void;
  publishExternalManifest: (manifest: WorkspaceManifest) => void;
  reset: () => void;
}

export function workspaceDraftKey(day: string | null, ref: string): string {
  return `${day ?? ""}|${ref}`;
}

export const useWorkspacePage = create<WorkspacePageState>()((set) => ({
  day: null,
  ref: null,
  fragment: null,
  panel: "files",
  searchOpen: false,
  drafts: {},
  quickDraft: "",
  activeDocument: null,
  scrollState: INITIAL_SCROLL_STATE,
  activeControllers: null,
  returnFrom: null,
  externalManifest: null,

  setDay: (day) =>
    set((state) => ({
      day,
      // A day switch rebinds every read; the open selection does not carry
      // over (an archived file must never be read as if it were today's).
      ref: state.day === day ? state.ref : null,
      fragment: null,
      returnFrom: null,
    })),
  select: (ref, fragment = null) =>
    set((state) =>
      ref === null || ref === "workspace:"
        ? { ref: null, fragment: null, returnFrom: null }
        : {
            ref,
            fragment,
            returnFrom: state.returnFrom?.ref === ref ? state.returnFrom : null,
          },
    ),
  openFile: ({ ref, day, fragment, returnFrom = null }) =>
    set({
      day,
      ref: ref === "workspace:" ? null : ref,
      fragment: ref === "workspace:" ? null : fragment,
      panel: "files",
      searchOpen: false,
      returnFrom: day === null && ref !== "workspace:" ? returnFrom : null,
    }),
  setPanel: (panel) => set({ panel }),
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  setDraft: (key, text) =>
    set((state) => {
      const drafts = { ...state.drafts };
      if (text === null) delete drafts[key];
      else drafts[key] = text;
      return { drafts };
    }),
  setQuickDraft: (quickDraft) => set({ quickDraft }),
  setActiveDocument: (activeDocument) =>
    set((state) =>
      activeDocument === null
        ? {
            activeDocument: null,
            scrollState: INITIAL_SCROLL_STATE,
          }
        : {
            activeDocument,
            scrollState:
              state.activeDocument?.ref === activeDocument.ref &&
              state.activeDocument?.day === activeDocument.day
                ? state.scrollState
                : INITIAL_SCROLL_STATE,
          },
    ),
  setScrollState: (next) =>
    set((state) => {
      const cur = state.scrollState;
      if (
        cur.scrollable === next.scrollable &&
        cur.progress === next.progress &&
        cur.activeOutlineId === next.activeOutlineId
      ) {
        return state;
      }
      return { scrollState: next };
    }),
  setActiveControllers: (activeControllers) => set({ activeControllers }),
  publishExternalManifest: (externalManifest) => set({ externalManifest }),
  reset: () =>
    set({
      day: null,
      ref: null,
      fragment: null,
      panel: "files",
      searchOpen: false,
      drafts: {},
      quickDraft: "",
      activeDocument: null,
      scrollState: INITIAL_SCROLL_STATE,
      activeControllers: null,
      returnFrom: null,
      externalManifest: null,
    }),
}));
