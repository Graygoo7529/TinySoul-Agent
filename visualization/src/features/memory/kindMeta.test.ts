import { BookMarked, Box, CheckCircle2, Compass, Feather } from "lucide-react";
import { describe, expect, it } from "vitest";
import { memoryKindFromRef, memoryKindMeta, type MemoryKind } from "./kindMeta";

const cases: Array<[MemoryKind, string, string, typeof BookMarked]> = [
  ["daily", "日记", "yellow", BookMarked],
  ["entity", "实体", "blue", Box],
  ["concept", "概念", "purple", Compass],
  ["fact", "事实", "teal", CheckCircle2],
  ["note", "便签", "slate", Feather],
];

describe("memory kind metadata", () => {
  it.each(cases)("maps %s to one icon, tone and Chinese label", (kind, label, tone, icon) => {
    const meta = memoryKindMeta(kind);
    expect(meta.label).toBe(label);
    expect(meta.tone).toBe(tone);
    expect(meta.icon).toBe(icon);
  });

  it("keeps unknown kinds raw and derives kinds only from memory refs", () => {
    const unknown = memoryKindMeta("custom");
    expect(unknown.label).toBe("custom");
    expect(unknown.tone).toBe("gray");
    expect(memoryKindFromRef("memory:fact/context-owner")).toBe("fact");
    expect(memoryKindFromRef("memory:custom/item")).toBe("custom");
    expect(memoryKindFromRef("memory:current")).toBeNull();
    expect(memoryKindFromRef("workspace:notes.md")).toBeNull();
  });
});
