/**
 * Settings-shell local UI state: the active page and an optional focus target
 * (a config path a page should scroll to / highlight once). Navigation groups
 * are always expanded — there is nothing to collapse. Purely client-side;
 * nothing here persists.
 */

import { create } from "zustand";

import { useAppStore } from "../../store/appStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { pageForPath, type SettingsPageId } from "./pages";

export interface SettingsUiState {
  page: SettingsPageId;
  /** One-shot focus request consumed by the page that renders the field. */
  focusPath: string | null;

  setPage: (page: SettingsPageId) => void;
  /** Navigate to a page and ask it to focus a specific config path. */
  navigateTo: (page: SettingsPageId, focusPath?: string | null) => void;
  /** Pages call this after focusing so the request is not replayed. */
  clearFocus: () => void;
}

export const useSettingsUiStore = create<SettingsUiState>()((set) => ({
  page: "overview",
  focusPath: null,

  setPage: (page) => set({ page, focusPath: null }),
  navigateTo: (page, focusPath = null) => set({ page, focusPath }),
  clearFocus: () => set({ focusPath: null }),
}));

/**
 * Cross-module jump: switch to the Settings tab, close any open right-side
 * inspector drawer, and route to the page owning `configPath` with one-shot
 * field highlight.
 */
export function openSettingsPath(configPath: string): boolean {
  const target = pageForPath(configPath);
  if (target === null) return false;
  useInspectorStore.getState().close();
  useAppStore.getState().setActiveTab("settings");
  useSettingsUiStore.getState().navigateTo(target.id, configPath);
  return true;
}
