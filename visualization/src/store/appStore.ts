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
  toasts: ToastItem[];

  setActiveTab: (tab: AppTab) => void;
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
      toasts: [],

      setActiveTab: (activeTab) => set({ activeTab }),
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
        syncCloseToTrayWithHost(closeToTray);
        return {
          ...currentState,
          activeTab: normalizePersistedActiveTab(persisted.activeTab),
          autoHideTopBar: persisted.autoHideTopBar === true,
          closeToTray,
        };
      },
    },
  ),
);
