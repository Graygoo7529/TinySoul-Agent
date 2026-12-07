/** Project-scoped presentation contracts; independent of Agent generation/day. */
export type ComponentStyle = "etched" | "luminous" | "minimal";
export type BackdropStyle = "starfield" | "aurora" | "blueprint" | "plain";
export type BackdropMotion = "off" | "subtle" | "vivid";
export type ChromeStyle = "starfield" | "aurora" | "blueprint" | "plain";
export type SansFont = "inter" | "system" | "noto_serif" | "serif";
export type ProseFont = "inherit" | "noto_serif" | "inter" | "system" | "serif";
export type MonoFont = "jetbrains" | "system" | "cascadia";

export interface InterfaceSettings {
  locale: "zh-CN" | "en-US";
  theme: "light" | "dark";
  component_style: ComponentStyle;
  backdrop: BackdropStyle;
  backdrop_motion: BackdropMotion;
  chrome_style: ChromeStyle;
  font_sans: SansFont;
  font_prose: ProseFont;
  font_mono: MonoFont;
  font_size: number;
  code_font_size: number;
  line_height: number;
  paragraph_spacing: number;
  density: "compact" | "comfortable" | "roomy";
  reduced_motion: boolean;
}

export interface PresentationConfig {
  id: "interface";
  path: string;
  exists: boolean;
  values: InterfaceSettings;
  defaults: InterfaceSettings;
}

export interface ShortcutSettings {
  toggle_fullscreen: string;
  open_context: string;
  open_history: string;
  open_settings: string;
  workspace_save: string;
  workspace_toggle_edit: string;
  workspace_rename: string;
  workspace_search: string;
  editor_heading_1: string;
  editor_heading_2: string;
  editor_heading_3: string;
  editor_code_block: string;
  editor_math_block: string;
  editor_blockquote: string;
}

export interface ShortcutsConfig {
  id: "shortcuts";
  path: string;
  exists: boolean;
  values: ShortcutSettings;
  defaults: ShortcutSettings;
}

export interface PresentationAsset {
  path: string;
  media_type: string;
  size: number;
}

export interface PresentationAssets {
  items: PresentationAsset[];
}
