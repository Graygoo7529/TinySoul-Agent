import type { DirectReference } from "../../api/v2/common";
/**
 * Memory page state (plan §12/P08).
 *
 * Left navigation switches between `[近期记忆 | 记忆库]` (`navTab: "recent" | "library"`).
 * Two independent readings share the right stage (`section: "active" | "persistent"`):
 * the active `Memory.md` (bound to `activeDay`; `null` = current active day) and one
 * persistent knowledge document (`ref`). The stage can also expand the interactive 3D
 * Memory Star-Map (`stageMode: "document" | "starmap"`).
 */

import { create } from "zustand";

import type { MemoryTarget } from "../resources/targetsStore";

export type MemoryNavTab = "recent" | "library";
export type MemorySection = "active" | "persistent";
export type MemoryStageMode = "document" | "starmap";
export type MemoryRightPanel = "none" | "search" | "references";

/** Facts of the currently read persistent document (from page metadata). */
export interface MemoryDocMeta {
  kind: string;
  status: string;
  display: string;
  resolutionChain: string[];
}

interface MemoryPageState {
  navTab: MemoryNavTab;
  section: MemorySection;
  stageMode: MemoryStageMode;
  starPodCollapsed: boolean;
  /** Day binding of the active Memory.md; null = the current active day. */
  activeDay: string | null;
  /** Fragment waiting to be located in the active Memory.md. */
  activeFragment: string | null;
  /** Direct references parsed from the currently read active Memory.md. */
  activeDirectRefs: DirectReference[];
  /** Persistent catalog kind filter (Library tab); null = all kinds. */
  kind: string | null;
  /** Selected persistent document ref (fragment-free). */
  ref: string | null;
  /** Fragment waiting to be located in the selected document. */
  fragment: string | null;
  /** Direct refs of the currently read persistent document (from its page metadata). */
  currentDirectRefs: DirectReference[];
  /** Kind/status/display/redirect chain of the currently read persistent document. */
  currentMeta: MemoryDocMeta | null;
  rightPanel: MemoryRightPanel;

  setNavTab: (navTab: MemoryNavTab) => void;
  setSection: (section: MemorySection) => void;
  setStageMode: (stageMode: MemoryStageMode) => void;
  setStarPodCollapsed: (collapsed: boolean) => void;
  setActiveDay: (day: string | null) => void;
  openActiveMemory: (day?: string | null, fragment?: string | null) => void;
  setActiveDirectRefs: (refs: DirectReference[]) => void;
  setKind: (kind: string | null) => void;
  select: (ref: string | null, fragment?: string | null) => void;
  setRightPanel: (panel: MemoryRightPanel) => void;
  /** Document reader installs the current document's facts. */
  setCurrentDocument: (refs: DirectReference[], meta: MemoryDocMeta | null) => void;
  /** Router entry: open the pending target recorded by the ResourceRouter. */
  openTarget: (target: MemoryTarget) => void;
}

export const useMemoryPage = create<MemoryPageState>()((set) => ({
  navTab: "recent",
  section: "active",
  stageMode: "document",
  starPodCollapsed: false,
  activeDay: null,
  activeFragment: null,
  activeDirectRefs: [],
  kind: null,
  ref: null,
  fragment: null,
  currentDirectRefs: [],
  currentMeta: null,
  rightPanel: "none",

  setNavTab: (navTab) => set({ navTab }),
  setSection: (section) => set({ section }),
  setStageMode: (stageMode) => set({ stageMode }),
  setStarPodCollapsed: (starPodCollapsed) => set({ starPodCollapsed }),
  setActiveDay: (activeDay) =>
    set({ activeDay, activeFragment: null, activeDirectRefs: [] }),
  openActiveMemory: (activeDay = null, activeFragment = null) =>
    set((state) => ({
      section: "active",
      activeDay,
      activeFragment,
      activeDirectRefs:
        state.activeDay === activeDay ? state.activeDirectRefs : [],
    })),
  setActiveDirectRefs: (activeDirectRefs) => set({ activeDirectRefs }),
  setKind: (kind) => set({ kind }),
  select: (ref, fragment = null) =>
    set((state) => ({
      section: ref !== null ? "persistent" : state.section,
      ref,
      fragment,
      currentDirectRefs: state.ref === ref ? state.currentDirectRefs : [],
      currentMeta: state.ref === ref ? state.currentMeta : null,
    })),
  setRightPanel: (rightPanel) => set({ rightPanel }),
  setCurrentDocument: (currentDirectRefs, currentMeta) =>
    set({ currentDirectRefs, currentMeta }),
  openTarget: (target) => {
    if (target.ref === "memory:current") {
      set((state) => ({
        navTab: "recent",
        section: "active",
        stageMode: "document",
        activeDay: target.day,
        activeFragment: target.fragment,
        activeDirectRefs:
          state.activeDay === target.day ? state.activeDirectRefs : [],
      }));
      return;
    }
    set({
      section: "persistent",
      stageMode: "document",
      ref: target.ref,
      fragment: target.fragment,
      currentDirectRefs: [],
      currentMeta: null,
    });
  },
}));
