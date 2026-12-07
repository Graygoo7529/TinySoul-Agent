import { describe, expect, it } from "vitest";

import type { MemoryCatalogItem } from "./catalogModel";
import {
  ACTIVE_MEMORY_NODE_ID,
  buildAmbientStardust,
  buildCelestialConstellation,
  deriveRecentMemories,
  interpolateCelestialPositions,
  projectCelestialPoint,
  slerpVec3,
} from "./constellationModel";

function makeItem(
  ref: string,
  kind: string,
  overrides: Partial<MemoryCatalogItem> = {},
): MemoryCatalogItem {
  return {
    ref,
    kind,
    display: ref.split("/").pop() ?? ref,
    status: "active",
    redirectTo: null,
    updatedOn: "2026-12-05",
    outgoingRefs: [],
    ...overrides,
  };
}

describe("deriveRecentMemories", () => {
  it("prioritizes settled Daily logs, falls back to unorganized archived Memory.md, and ranks linked active knowledge", () => {
    const items: MemoryCatalogItem[] = [
      makeItem("memory:daily/2026-12-06", "daily", {
        updatedOn: "2026-12-06",
        outgoingRefs: ["memory:concept/constellation"],
      }),
      makeItem("memory:entity/tinysoul", "entity", {
        updatedOn: "2026-12-01",
      }),
      makeItem("memory:concept/constellation", "concept", {
        updatedOn: "2026-12-02",
      }),
      makeItem("memory:fact/verified", "fact", {
        updatedOn: "2026-12-07",
      }),
      makeItem("memory:note/old-merged", "note", {
        status: "merged",
        redirectTo: "memory:fact/verified",
      }),
    ];

    const recent = deriveRecentMemories({
      activeDay: "2026-12-07",
      days: [
        { day: "2026-12-07", active: true },
        { day: "2026-12-06", active: false },
        { day: "2026-12-05", active: false },
      ],
      catalogItems: items,
      activeDirectRefs: [
        {
          ref: "memory:entity/tinysoul#L3",
          title: "TinySoul",
          clue: "Line 3",
        },
      ],
    });

    expect(recent.activeDay).toBe("2026-12-07");
    expect(recent.recentDays).toHaveLength(2);
    // 2026-12-06 has a settled Daily log -> prioritized over raw archived Memory.md
    expect(recent.recentDays[0]?.day).toBe("2026-12-06");
    expect(recent.recentDays[0]?.kind).toBe("daily");
    expect(recent.recentDays[0]?.dailyItem?.ref).toBe("memory:daily/2026-12-06");
    // 2026-12-05 has no Daily log -> falls back to unorganized archived Memory.md
    expect(recent.recentDays[1]?.day).toBe("2026-12-05");
    expect(recent.recentDays[1]?.kind).toBe("unorganized_active");

    expect(recent.settledDailyDays.has("2026-12-06")).toBe(true);
    expect(recent.pendingDailyDays.has("2026-12-05")).toBe(true);

    // Priority 1: linked by today's Memory.md; Priority 2: linked by recent Daily; Priority 3: updatedOn
    expect(recent.recentKnowledge.map((i) => i.ref)).toEqual([
      "memory:entity/tinysoul",
      "memory:concept/constellation",
      "memory:fact/verified",
    ]);
  });
});

describe("buildCelestialConstellation and 3D spherical rotation", () => {
  const items: MemoryCatalogItem[] = [
    makeItem("memory:daily/2026-12-06", "daily", {
      outgoingRefs: ["memory:concept/context", "memory:entity/tinysoul"],
    }),
    makeItem("memory:concept/context", "concept", {
      outgoingRefs: ["memory:fact/budget"],
    }),
    makeItem("memory:entity/tinysoul", "entity"),
    makeItem("memory:fact/budget", "fact"),
    makeItem("memory:note/ambient", "note"),
  ];

  it("places focus at front pole (0,0,1), 1-hop in front ring, 2-hop near equator, and ambient in far hemisphere without fake edges", () => {
    const constellation = buildCelestialConstellation({
      catalogItems: items,
      activeMemory: {
        day: "2026-12-07",
        label: "Memory.md",
        outgoingRefs: ["memory:daily/2026-12-06"],
      },
      focusId: "memory:daily/2026-12-06",
      maxNodes: 20,
    });

    expect(constellation.focusId).toBe("memory:daily/2026-12-06");
    // 1 incoming from Memory.md + 2 outgoing (context, tinysoul) = degree 3
    expect(constellation.focusDegree).toBe(3);

    const focusNode = constellation.nodeById.get("memory:daily/2026-12-06")!;
    expect(focusNode.hop).toBe(0);
    expect(focusNode.targetPos).toEqual([0, 0, 1]);

    const activeNode = constellation.nodeById.get(ACTIVE_MEMORY_NODE_ID)!;
    expect(activeNode.hop).toBe(1);
    expect(activeNode.targetPos[2]).toBeGreaterThan(0.5);

    const hop2Node = constellation.nodeById.get("memory:fact/budget")!;
    expect(hop2Node.hop).toBe(2);

    const ambientNode = constellation.nodeById.get("memory:note/ambient")!;
    expect(ambientNode.hop).toBe(3);
    expect(ambientNode.targetPos[2]).toBeLessThan(0);

    // Unlinked ambient node has zero fabricated edges
    expect(
      constellation.edges.some(
        (e) =>
          e.source === "memory:note/ambient" ||
          e.target === "memory:note/ambient",
      ),
    ).toBe(false);
  });

  it("rotates smoothly along the unit sphere when switching focus without NaN or radius collapse", () => {
    const first = buildCelestialConstellation({
      catalogItems: items,
      activeMemory: null,
      focusId: "memory:daily/2026-12-06",
    });
    const prevMap = new Map(first.nodes.map((n) => [n.id, n.targetPos]));

    const second = buildCelestialConstellation({
      catalogItems: items,
      activeMemory: null,
      focusId: "memory:fact/budget",
    });

    const mid = interpolateCelestialPositions(prevMap, second, 0.5);
    for (const vec of mid.values()) {
      const norm = Math.hypot(vec[0], vec[1], vec[2]);
      expect(Number.isFinite(norm)).toBe(true);
      expect(norm).toBeCloseTo(1, 5);
      const projected = projectCelestialPoint(vec, 136, 98, 64, 1);
      expect(Number.isFinite(projected.x)).toBe(true);
      expect(Number.isFinite(projected.y)).toBe(true);
    }

    const end = interpolateCelestialPositions(prevMap, second, 1);
    expect(end.get("memory:fact/budget")).toEqual([0, 0, 1]);

    // Antipodal slerp guard stays finite and unit-length
    const antipodalMid = slerpVec3([0, 0, 1], [0, 0, -1], 0.5);
    expect(
      Math.hypot(antipodalMid[0], antipodalMid[1], antipodalMid[2]),
    ).toBeCloseTo(1, 5);
  });

  it("generates deterministic 3D Fibonacci-sphere ambient stardust with pinpoint radii", () => {
    const dustA = buildAmbientStardust(44);
    const dustB = buildAmbientStardust(44);
    expect(dustA).toHaveLength(44);
    expect(dustA).toEqual(dustB);
    for (const star of dustA) {
      expect(Math.hypot(star.pos[0], star.pos[1], star.pos[2])).toBeCloseTo(1, 5);
      expect(star.radius).toBeLessThan(1);
      expect(star.shellScale).toBeGreaterThan(1.1);
    }
  });
});
