import { create } from "zustand";

/** Shared composer draft for chat and resource references; filling it never sends. */
export interface ComposerDraftState {
  draft: string;
  focusSeq: number;
  setDraft: (draft: string) => void;
  appendDraft: (addition: string) => void;
  requestFocus: () => void;
}

export const useComposerDraft = create<ComposerDraftState>()((set) => ({
  draft: "",
  focusSeq: 0,
  setDraft: (draft) => set({ draft }),
  appendDraft: (addition) =>
    set((state) => {
      if (addition.trim() === "") return state;
      const base = state.draft.replace(/\s+$/, "");
      const incoming = addition.replace(/^\n+/, "");
      return {
        draft: base.length > 0 ? `${base}\n\n${incoming}` : incoming,
      };
    }),
  requestFocus: () => set((state) => ({ focusSeq: state.focusSeq + 1 })),
}));
