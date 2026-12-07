import { message, resolveText } from "../../i18n/core";
import { effectiveLocale } from "../../i18n/locale";
import type { UiText } from "../../i18n/core";
import type { Locale } from "../../i18n/types";
import {
  BookMarked,
  Box,
  CheckCircle2,
  Compass,
  Feather,
  FileText,
  type LucideIcon,
} from "lucide-react";
import type { BadgeTone } from "../../components/ui/Badge";

export type MemoryKind = "daily" | "entity" | "concept" | "fact" | "note";

export interface MemoryKindMeta {
  icon: LucideIcon;
  tone: BadgeTone;
  label: string;
  iconClass: string;
  /** Low-saturation gem hue for dark-mode celestial star nodes. */
  starColorDark: string;
  /** Low-saturation gem hue for light-mode warm-paper star nodes. */
  starColorLight: string;
}

const META: Record<
  MemoryKind,
  Omit<MemoryKindMeta, "label"> & { label: UiText }
> = {
  daily: {
    icon: BookMarked,
    tone: "yellow",
    label: message("memory.kind.daily"),
    iconClass: "text-amber-600/85 dark:text-amber-300/85",
    starColorDark: "#f6c467",
    starColorLight: "#c27803",
  },
  entity: {
    icon: Box,
    tone: "blue",
    label: message("memory.kind.entity"),
    iconClass: "text-sky-600/85 dark:text-sky-300/85",
    starColorDark: "#7dd3fc",
    starColorLight: "#0284c7",
  },
  concept: {
    icon: Compass,
    tone: "purple",
    label: message("memory.kind.concept"),
    iconClass: "text-indigo-600/85 dark:text-indigo-300/85",
    starColorDark: "#a5b4fc",
    starColorLight: "#4f46e5",
  },
  fact: {
    icon: CheckCircle2,
    tone: "teal",
    label: message("memory.kind.fact"),
    iconClass: "text-teal-600/85 dark:text-teal-300/85",
    starColorDark: "#5eead4",
    starColorLight: "#0d9488",
  },
  note: {
    icon: Feather,
    tone: "slate",
    label: message("memory.kind.note"),
    iconClass: "text-slate-500 dark:text-slate-300/85",
    starColorDark: "#cbd5e1",
    starColorLight: "#475569",
  },
};

export function memoryKindMeta(
  kind: string,
  locale: Locale = effectiveLocale(),
): MemoryKindMeta {
  const meta = META[kind as MemoryKind];
  return meta
    ? { ...meta, label: resolveText(meta.label, locale) }
    : {
        icon: FileText,
        tone: "gray",
        label: kind,
        iconClass: "text-fg-faint",
        starColorDark: "#94a3b8",
        starColorLight: "#64748b",
      };
}

export function memoryKindFromRef(ref: string): string | null {
  if (!ref.startsWith("memory:")) return null;
  const path = ref.slice("memory:".length);
  const slash = path.indexOf("/");
  return slash > 0 ? path.slice(0, slash) : null;
}
