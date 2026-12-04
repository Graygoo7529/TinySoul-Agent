import type { CSSProperties } from "react";

export interface PrismSwatch {
  readonly hue: number;
  readonly dot: string;
  readonly lightFg: string;
  readonly darkFg: string;
}

/**
 * Curated Aurora Prism palette: light-mode crisp jewel ink + dark-mode
 * luminous pastel-jewel text, keeping high contrast on both surfaces without
 * clashing with semantic status red/green alerts.
 */
const PRISM_PALETTE: readonly PrismSwatch[] = [
  { hue: 20, dot: "#e06d3b", lightFg: "#b54c20", darkFg: "#f7a27e" }, // coral (Claude / Anthropic)
  { hue: 222, dot: "#3b82f6", lightFg: "#1d5fd6", darkFg: "#80b6ff" }, // sapphire (DeepSeek)
  { hue: 196, dot: "#0ea5e9", lightFg: "#0369a1", darkFg: "#67d4fc" }, // cerulean (Gemini / Google)
  { hue: 164, dot: "#10b981", lightFg: "#067a57", darkFg: "#5eead4" }, // jade (GPT / OpenAI)
  { hue: 266, dot: "#8b5cf6", lightFg: "#6338d1", darkFg: "#c4a7ff" }, // violet (Grok / xAI)
  { hue: 244, dot: "#6366f1", lightFg: "#4346cf", darkFg: "#a5b4fc" }, // iris (Qwen / Tongyi)
  { hue: 180, dot: "#14b8a6", lightFg: "#0f766e", darkFg: "#5eead4" }, // seafoam (GLM / Zhipu)
  { hue: 208, dot: "#38bdf8", lightFg: "#0277bd", darkFg: "#7dd3fc" }, // glacier (Kimi / Moonshot)
  { hue: 292, dot: "#c062e8", lightFg: "#8d35b5", darkFg: "#e2a4ff" }, // orchid (MiniMax)
];

const KNOWN_FAMILY_PREFIXES: readonly [RegExp, number][] = [
  [/claude|anthropic/i, 0],
  [/deepseek/i, 1],
  [/gemini|google|vertex/i, 2],
  [/gpt|openai|\bo1\b|\bo3\b|\bo4\b/i, 3],
  [/grok|xai/i, 4],
  [/qwen|tongyi|dashscope/i, 5],
  [/glm|zhipu|chatglm/i, 6],
  [/kimi|moonshot/i, 7],
  [/minimax|abab/i, 8],
];

function fnv1a(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function prismForId(id: string): PrismSwatch {
  const trimmed = id.trim();
  for (const [pattern, index] of KNOWN_FAMILY_PREFIXES) {
    if (pattern.test(trimmed)) {
      return PRISM_PALETTE[index]!;
    }
  }
  return PRISM_PALETTE[fnv1a(trimmed) % PRISM_PALETTE.length]!;
}

export function prismStyleForId(id: string): CSSProperties {
  const swatch = prismForId(id);
  return {
    "--prism-dot": swatch.dot,
    "--prism-fg": swatch.lightFg,
    "--prism-fg-dark": swatch.darkFg,
  } as CSSProperties;
}

/** Stable numeric hue identity retained for callers needing an angle. */
export function hueForId(id: string): number {
  return prismForId(id).hue;
}
