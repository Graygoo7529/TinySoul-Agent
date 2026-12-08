/**
 * Local UI preferences and shell feedback.
 *
 * After the v2 switch this store deliberately holds no backend business
 * state: formal snapshots live in connectionStore/turnStore, request drafts
 * live with their feature, and this store keeps only client-local
 * preferences (active tab, window/topbar shell behavior) and transient toasts.
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import { create } from "zustand";
import { readLocal, removeLocal, writeLocal } from "../app/localStore/localStore";
import { createJSONStorage, persist } from "zustand/middleware";

import type { AppTab } from "../types";
import { randomId } from "../utils/randomId";
import type { UiText } from "../i18n/core";

type RestorableAppTab = Exclude<AppTab, "settings">;

export type StudioSidebarTab = "workspace" | "home" | "memory";

export type WorkspaceDockStyle = "orb" | "capsule";

export function isStudioSidebarTab(tab: AppTab): tab is StudioSidebarTab {
  return tab === "workspace" || tab === "home" || tab === "memory";
}

const INITIAL_SIDEBAR_COLLAPSED: Record<StudioSidebarTab, boolean> = {
  workspace: false,
  home: false,
  memory: false,
};

export function normalizePersistedActiveTab(value: unknown): RestorableAppTab {
  switch (value) {
    case "workspace":
    case "home":
    case "memory":
      return value;
    case "monitor": // v1 tab name: the runtime observation page replaces it
      return "runtime";
    case "runtime":
      return "runtime";
    default:
      return "chat";
  }
}

export function syncCloseToTrayWithHost(enabled: boolean): void {
  if (!isTauri()) return;
  void invoke("set_close_to_tray", { enabled }).catch(() => undefined);
}

export interface ToastAction {
  label: UiText;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  kind: "success" | "error" | "info";
  text: UiText;
  /** Optional action button rendered inside the toast; clicking it runs the
      callback and dismisses the toast. */
  action?: ToastAction;
}

export interface AppState {
  activeTab: AppTab;
  autoHideTopBar: boolean;
  closeToTray: boolean;
  sidebarCollapsed: Record<StudioSidebarTab, boolean>;
  /** True when entering a studio tab right after leaving another studio tab whose sidebar was collapsed. */
  sidebarRevealOnEnter: boolean;
  /** Monotonic counter incremented on cross-tab switches into studio pages. */
  studioTransitionSeq: number;
  workspaceDockStyle: WorkspaceDockStyle;
  toasts: ToastItem[];

  setActiveTab: (tab: AppTab) => void;
  activateOrToggleTab: (tab: AppTab) => void;
  setSidebarCollapsed: (tab: StudioSidebarTab, collapsed: boolean) => void;
  toggleSidebarCollapsed: (tab: StudioSidebarTab) => void;
  setWorkspaceDockStyle: (style: WorkspaceDockStyle) => void;
  setAutoHideTopBar: (enabled: boolean) => void;
  setCloseToTray: (enabled: boolean) => void;
  pushToast: (
    kind: ToastItem["kind"],
    text: UiText,
    action?: ToastAction,
  ) => void;
  dismissToast: (id: string) => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      activeTab: "chat",
      autoHideTopBar: false,
      closeToTray: true,
      sidebarCollapsed: { ...INITIAL_SIDEBAR_COLLAPSED },
      sidebarRevealOnEnter: false,
      studioTransitionSeq: 0,
      workspaceDockStyle: "orb",
      toasts: [],

      setActiveTab: (activeTab) =>
        set((state) => {
          if (state.activeTab === activeTab) return state;
          const fromCollapsedStudio =
            isStudioSidebarTab(state.activeTab) &&
            state.sidebarCollapsed[state.activeTab];
          const enteringStudio = isStudioSidebarTab(activeTab);
          return {
            activeTab,
            sidebarCollapsed: enteringStudio
              ? { ...state.sidebarCollapsed, [activeTab]: false }
              : state.sidebarCollapsed,
            sidebarRevealOnEnter: enteringStudio && fromCollapsedStudio,
            studioTransitionSeq: enteringStudio
              ? state.studioTransitionSeq + 1
              : state.studioTransitionSeq,
          };
        }),
      activateOrToggleTab: (tab) =>
        set((state) => {
          if (state.activeTab === tab) {
            if (!isStudioSidebarTab(tab)) return state;
            return {
              sidebarCollapsed: {
                ...state.sidebarCollapsed,
                [tab]: !state.sidebarCollapsed[tab],
              },
              sidebarRevealOnEnter: false,
            };
          }
          const fromCollapsedStudio =
            isStudioSidebarTab(state.activeTab) &&
            state.sidebarCollapsed[state.activeTab];
          const enteringStudio = isStudioSidebarTab(tab);
          return {
            activeTab: tab,
            sidebarCollapsed: enteringStudio
              ? { ...state.sidebarCollapsed, [tab]: false }
              : state.sidebarCollapsed,
            sidebarRevealOnEnter: enteringStudio && fromCollapsedStudio,
            studioTransitionSeq: enteringStudio
              ? state.studioTransitionSeq + 1
              : state.studioTransitionSeq,
          };
        }),
      setSidebarCollapsed: (tab, collapsed) =>
        set((state) => ({
          sidebarCollapsed: { ...state.sidebarCollapsed, [tab]: collapsed },
        })),
      toggleSidebarCollapsed: (tab) =>
        set((state) => ({
          sidebarCollapsed: {
            ...state.sidebarCollapsed,
            [tab]: !state.sidebarCollapsed[tab],
          },
        })),
      setWorkspaceDockStyle: (workspaceDockStyle) => set({ workspaceDockStyle }),
      setAutoHideTopBar: (autoHideTopBar) => set({ autoHideTopBar }),
      setCloseToTray: (closeToTray) => {
        syncCloseToTrayWithHost(closeToTray);
        set({ closeToTray });
      },

      pushToast: (kind, text, action) =>
        set((state) => ({
          toasts: [
            ...state.toasts.slice(-4),
            { id: randomId(), kind, text, action },
          ],
        })),
      dismissToast: (id) =>
        set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
    }),
    {
      name: "tinysoul-ui-state",
      storage: createJSONStorage(() => ({
        getItem: (name) => readLocal(name),
        setItem: (name, value) => {
          void writeLocal(name, value);
        },
        removeItem: (name) => {
          void removeLocal(name);
        },
      })),
      partialize: (state) => ({
        activeTab: normalizePersistedActiveTab(state.activeTab),
        autoHideTopBar: state.autoHideTopBar,
        closeToTray: state.closeToTray,
        workspaceDockStyle: state.workspaceDockStyle,
      }),
      merge: (persistedState, currentState) => {
        const persisted =
          persistedState !== null && typeof persistedState === "object"
            ? (persistedState as Record<string, unknown>)
            : {};
        const closeToTray =
          typeof persisted.closeToTray === "boolean"
            ? persisted.closeToTray
            : true;
        const workspaceDockStyle: WorkspaceDockStyle =
          persisted.workspaceDockStyle === "capsule" ? "capsule" : "orb";
        syncCloseToTrayWithHost(closeToTray);
        return {
          ...currentState,
          activeTab: normalizePersistedActiveTab(persisted.activeTab),
          autoHideTopBar: persisted.autoHideTopBar === true,
          closeToTray,
          workspaceDockStyle,
        };
      },
    },
  ),
);
