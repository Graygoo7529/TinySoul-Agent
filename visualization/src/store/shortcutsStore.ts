/**
 * Shared project keyboard shortcuts (`presentation/configs/shortcuts.toml`):
 * state, cross-platform chord formatting, keystroke recording, conflict checks,
 * and `KeyboardEvent` matching.
 */

import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import type { ShortcutSettings } from "../api/v2/presentation";

export type ShortcutActionId = keyof ShortcutSettings;

export type ShortcutCategory = "global" | "workspace" | "editor";

export const SHORTCUT_DEFAULTS: ShortcutSettings = {
  toggle_fullscreen: "F11",
  open_context: "Mod+Shift+C",
  open_history: "Mod+Shift+H",
  open_settings: "Mod+,",
  workspace_save: "Mod+S",
  workspace_toggle_edit: "Mod+E",
  workspace_rename: "F2",
  workspace_search: "Mod+Shift+F",
  editor_heading_1: "Mod+1",
  editor_heading_2: "Mod+2",
  editor_heading_3: "Mod+3",
  editor_code_block: "Mod+Shift+K",
  editor_math_block: "Mod+Shift+M",
  editor_blockquote: "Mod+Shift+Q",
};

export const SHORTCUT_GROUPS: readonly {
  id: ShortcutCategory;
  actions: readonly ShortcutActionId[];
}[] = [
  {
    id: "global",
    actions: ["toggle_fullscreen", "open_context", "open_history", "open_settings"],
  },
  {
    id: "workspace",
    actions: [
      "workspace_save",
      "workspace_toggle_edit",
      "workspace_rename",
      "workspace_search",
    ],
  },
  {
    id: "editor",
    actions: [
      "editor_heading_1",
      "editor_heading_2",
      "editor_heading_3",
      "editor_code_block",
      "editor_math_block",
      "editor_blockquote",
    ],
  },
];

export const ALL_SHORTCUT_KEYS: readonly ShortcutActionId[] = SHORTCUT_GROUPS.flatMap(
  (group) => group.actions,
);

export interface ShortcutsState {
  saved: ShortcutSettings;
  defaults: ShortcutSettings;
  pending: Partial<ShortcutSettings>;
  phase: "idle" | "loading" | "ready" | "error";
  loadError: string | null;
  saving: boolean;
  saveError: string | null;
}

export function initialShortcutsState(): ShortcutsState {
  return {
    saved: { ...SHORTCUT_DEFAULTS },
    defaults: { ...SHORTCUT_DEFAULTS },
    pending: {},
    phase: "idle",
    loadError: null,
    saving: false,
    saveError: null,
  };
}

export const useShortcutsStore = create<ShortcutsState>()(initialShortcutsState);

export function useShortcuts(): ShortcutSettings {
  return useShortcutsStore(
    useShallow((state) => ({ ...state.saved, ...state.pending })),
  );
}

export function currentShortcuts(): ShortcutSettings {
  const state = useShortcutsStore.getState();
  return { ...state.saved, ...state.pending };
}

// ---------------------------------------------------------------------------
// Platform & canonical chord utilities
// ---------------------------------------------------------------------------

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const source = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  return /Mac|iPhone|iPad|iPod/i.test(source);
}

const BARE_ALLOWED_KEYS = new Set([
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "Escape",
]);

const MODIFIER_EVENT_KEYS = new Set([
  "Control",
  "Shift",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
]);

const PUNCTUATION_BY_CODE: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
};

const NAMED_KEY_ALIASES: Record<string, string> = {
  " ": "Space",
  Spacebar: "Space",
  Esc: "Escape",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
};

/** Extract the canonical base key token from a DOM or React KeyboardEvent. */
export function extractCanonicalKey(event: {
  key: string;
  code?: string;
}): string | null {
  if (MODIFIER_EVENT_KEYS.has(event.key)) return null;

  const code = event.code ?? "";
  const digitMatch = /^Digit([0-9])$/.exec(code);
  if (digitMatch) return digitMatch[1]!;

  const letterMatch = /^Key([A-Z])$/.exec(code);
  if (letterMatch) return letterMatch[1]!;

  if (code in PUNCTUATION_BY_CODE) {
    return PUNCTUATION_BY_CODE[code]!;
  }

  const fnCodeMatch = /^F([1-9]|1[0-2])$/.exec(code);
  if (fnCodeMatch) return `F${fnCodeMatch[1]}`;

  const raw = event.key;
  if (raw in NAMED_KEY_ALIASES) {
    return NAMED_KEY_ALIASES[raw]!;
  }
  if (/^[a-zA-Z0-9]$/.test(raw)) {
    return raw.toUpperCase();
  }
  if (/^f(?:[1-9]|1[0-2])$/i.test(raw)) {
    return raw.toUpperCase();
  }
  if (
    raw === "Escape" ||
    raw === "Enter" ||
    raw === "Tab" ||
    raw === "Space" ||
    raw === "Backspace" ||
    raw === "Delete" ||
    raw === "ArrowUp" ||
    raw === "ArrowDown" ||
    raw === "ArrowLeft" ||
    raw === "ArrowRight" ||
    raw === "," ||
    raw === "." ||
    raw === "/" ||
    raw === "\\" ||
    raw === "-" ||
    raw === "=" ||
    raw === "[" ||
    raw === "]" ||
    raw === ";" ||
    raw === "'" ||
    raw === "`"
  ) {
    return raw;
  }
  return null;
}

export function normalizeChordKeyToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed in NAMED_KEY_ALIASES) return NAMED_KEY_ALIASES[trimmed]!;
  if (/^[a-z0-9]$/i.test(trimmed)) return trimmed.toUpperCase();
  if (/^f(?:[1-9]|1[0-2])$/i.test(trimmed)) return trimmed.toUpperCase();
  return trimmed;
}

export interface ParsedChord {
  mod: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

export function parseShortcutChord(chord: string | undefined): ParsedChord | null {
  if (typeof chord !== "string") return null;
  const trimmed = chord.trim();
  if (trimmed === "") return null;
  const parts = trimmed.split("+");
  let mod = false;
  let alt = false;
  let shift = false;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const token = parts[i]!.trim().toLowerCase();
    if (token === "mod" || token === "ctrl" || token === "cmd" || token === "meta") {
      mod = true;
    } else if (token === "alt" || token === "option") {
      alt = true;
    } else if (token === "shift") {
      shift = true;
    } else {
      return null;
    }
  }
  const key = normalizeChordKeyToken(parts[parts.length - 1] ?? "");
  if (key === "") return null;
  return { mod, alt, shift, key };
}

export function serializeShortcutChord(parsed: ParsedChord): string {
  const tokens: string[] = [];
  if (parsed.mod) tokens.push("Mod");
  if (parsed.alt) tokens.push("Alt");
  if (parsed.shift) tokens.push("Shift");
  tokens.push(parsed.key);
  return tokens.join("+");
}

/** True when `event` matches the configured `chord` (empty string never matches). */
export function matchesShortcut(
  event: {
    key: string;
    code?: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  },
  chord: string,
  mac = isMacPlatform(),
): boolean {
  const parsed = parseShortcutChord(chord);
  if (parsed === null) return false;

  const primaryMod = mac ? event.metaKey : event.ctrlKey;
  const secondaryMod = mac ? event.ctrlKey : event.metaKey;
  if (secondaryMod) return false;
  if (primaryMod !== parsed.mod) return false;
  if (event.altKey !== parsed.alt) return false;
  if (event.shiftKey !== parsed.shift) return false;

  const eventKey = extractCanonicalKey(event);
  return eventKey !== null && eventKey === parsed.key;
}

export type RecordedShortcutOutcome =
  | { kind: "modifier-only" }
  | { kind: "cancel" }
  | { kind: "invalid"; reason: "modifier_required" | "unsupported_key" }
  | { kind: "recorded"; chord: string };

/** Convert a keydown inside the shortcut recorder into a validated canonical chord. */
export function recordShortcutFromEvent(
  event: {
    key: string;
    code?: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  },
  mac = isMacPlatform(),
): RecordedShortcutOutcome {
  if (MODIFIER_EVENT_KEYS.has(event.key)) {
    return { kind: "modifier-only" };
  }
  const primaryMod = mac ? event.metaKey : event.ctrlKey;
  // Bare Escape cancels recording instead of overwriting the shortcut.
  if (
    event.key === "Escape" &&
    !primaryMod &&
    !event.altKey &&
    !event.shiftKey
  ) {
    return { kind: "cancel" };
  }
  const key = extractCanonicalKey(event);
  if (key === null) {
    return { kind: "invalid", reason: "unsupported_key" };
  }
  if (!primaryMod && !event.altKey && !BARE_ALLOWED_KEYS.has(key)) {
    return { kind: "invalid", reason: "modifier_required" };
  }
  return {
    kind: "recorded",
    chord: serializeShortcutChord({
      mod: primaryMod,
      alt: event.altKey,
      shift: event.shiftKey,
      key,
    }),
  };
}

/** Find another action already bound to the same non-empty chord, if any. */
export function findShortcutConflict(
  shortcuts: ShortcutSettings,
  targetAction: ShortcutActionId,
  chord: string,
): ShortcutActionId | null {
  const parsed = parseShortcutChord(chord);
  if (parsed === null) return null;
  const canonical = serializeShortcutChord(parsed);
  for (const key of ALL_SHORTCUT_KEYS) {
    if (key === targetAction) continue;
    const other = parseShortcutChord(shortcuts[key]);
    if (other !== null && serializeShortcutChord(other) === canonical) {
      return key;
    }
  }
  return null;
}

/** Human-friendly keycap tokens for rendering (`["Ctrl", "1"]` or `["⌘", "1"]`). */
export function formatShortcutTokens(
  chord: string,
  mac = isMacPlatform(),
): string[] {
  const parsed = parseShortcutChord(chord);
  if (parsed === null) return [];
  const out: string[] = [];
  if (parsed.mod) out.push(mac ? "⌘" : "Ctrl");
  if (parsed.alt) out.push(mac ? "⌥" : "Alt");
  if (parsed.shift) out.push(mac ? "⇧" : "Shift");
  const keyDisplay: Record<string, string> = {
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    Escape: "Esc",
    Backspace: "⌫",
    Delete: "Del",
  };
  out.push(keyDisplay[parsed.key] ?? parsed.key);
  return out;
}

/** Compact inline string for tooltips (`Ctrl+1` or `⌘1`). */
export function formatShortcutInline(
  chord: string,
  mac = isMacPlatform(),
): string {
  const tokens = formatShortcutTokens(chord, mac);
  if (tokens.length === 0) return "";
  return mac ? tokens.join("") : tokens.join("+");
}

/** True when a shortcut recorder control is currently capturing keystrokes. */
export function isRecordingShortcutTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('[data-shortcut-recorder="true"]') !== null
  );
}
