/** Project-scoped presentation contracts; independent of Agent generation/day. */
export type ComponentStyle = "etched" | "luminous" | "minimal";
export type SansFont = "inter" | "system" | "noto_serif" | "serif";
export type ProseFont = "inherit" | "noto_serif" | "inter" | "system" | "serif";
export type MonoFont = "jetbrains" | "system" | "cascadia";

export interface InterfaceSettings {
  locale: "zh-CN" | "en-US";
  theme: "light" | "dark";
  component_style: ComponentStyle;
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

export interface PresentationAsset {
  path: string;
  media_type: string;
  size: number;
}

export interface PresentationAssets {
  items: PresentationAsset[];
}
