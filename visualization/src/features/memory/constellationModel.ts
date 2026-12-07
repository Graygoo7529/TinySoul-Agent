/**
 * Pure 3D Celestial Sphere topology, recency derivation, and great-circle
 * focus-rotation math for the Memory page (`近期记忆` + `记忆星图`).
 *
 * All edges come strictly from validated owner facts (`MemoryCatalogItem.outgoingRefs`
 * and `ActiveMemoryView` `directRefs`); no similarity edges are ever fabricated.
 */

import type { DirectReference } from "../../api/v2/common";
import type { DayEntry } from "../../api/v2/session";
import type { MemoryCatalogItem } from "./catalogModel";

export const ACTIVE_MEMORY_NODE_ID = "memory:current";

export type Vec3 = readonly [number, number, number];

export interface RecentTimelineDay {
  day: string;
  /**
   * `"daily"` when a settled `memory:daily/YYYY-MM-DD` document exists (preferred);
   * `"unorganized_active"` when only an archived `Memory.md` exists for that day.
   */
  kind: "daily" | "unorganized_active";
  dailyItem: MemoryCatalogItem | null;
  hasArchivedActive: boolean;
}

export interface RecentMemoriesView {
  activeDay: string | null;
  /** Settled `memory:daily/<activeDay>` if today was already organized once. */
  todayDaily: MemoryCatalogItem | null;
  /** Recent historical days (`< activeDay`), prioritizing settled Daily logs. */
  recentDays: RecentTimelineDay[];
  /** Recent linked or recently updated structured memories (`entity/concept/fact/note`). */
  recentKnowledge: MemoryCatalogItem[];
  /** Set of ISO dates that have a settled `memory:daily/YYYY-MM-DD`. */
  settledDailyDays: Set<string>;
  /** Set of recorded archived ISO dates that do NOT yet have a `memory:daily/YYYY-MM-DD`. */
  pendingDailyDays: Set<string>;
}

const INACTIVE_STATUSES = new Set(["merged", "superseded", "retracted"]);

export function stripRefFragment(ref: string): string {
  const hash = ref.indexOf("#");
  return hash >= 0 ? ref.slice(0, hash) : ref;
}

export function dailyDayFromRef(ref: string): string | null {
  const clean = stripRefFragment(ref);
  if (!clean.startsWith("memory:daily/")) return null;
  const day = clean.slice("memory:daily/".length);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/**
 * Derive the `近期记忆` (Recent Memories) timeline, linked structured knowledge,
 * and calendar status clues from `/v2/days`, `/v2/memory/catalog`, and today's
 * `Memory.md` direct references.
 */
export function deriveRecentMemories({
  activeDay,
  days,
  catalogItems,
  activeDirectRefs,
  maxRecentDays = 7,
  maxRecentKnowledge = 12,
}: {
  activeDay: string | null;
  days: readonly DayEntry[] | null;
  catalogItems: readonly MemoryCatalogItem[];
  activeDirectRefs: readonly DirectReference[];
  maxRecentDays?: number;
  maxRecentKnowledge?: number;
}): RecentMemoriesView {
  const inferredActiveDay =
    activeDay ?? days?.find((entry) => entry.active)?.day ?? null;

  const dailyByDay = new Map<string, MemoryCatalogItem>();
  const catalogByRef = new Map<string, MemoryCatalogItem>();
  const degreeCount = new Map<string, number>();

  for (const item of catalogItems) {
    catalogByRef.set(item.ref, item);
    const dailyDay = item.kind === "daily" ? dailyDayFromRef(item.ref) : null;
    if (dailyDay !== null) {
      dailyByDay.set(dailyDay, item);
    }
  }
  for (const item of catalogItems) {
    degreeCount.set(
      item.ref,
      (degreeCount.get(item.ref) ?? 0) + item.outgoingRefs.length,
    );
    for (const target of item.outgoingRefs) {
      const clean = stripRefFragment(target);
      degreeCount.set(clean, (degreeCount.get(clean) ?? 0) + 1);
    }
  }

  const archivedDaysSet = new Set<string>();
  for (const entry of days ?? []) {
    if (!entry.active && entry.day !== inferredActiveDay) {
      archivedDaysSet.add(entry.day);
    }
  }

  const settledDailyDays = new Set<string>(dailyByDay.keys());
  const pendingDailyDays = new Set<string>();
  for (const d of archivedDaysSet) {
    if (!settledDailyDays.has(d)) {
      pendingDailyDays.add(d);
    }
  }

  const historicalCandidateDays = new Set<string>([
    ...archivedDaysSet,
    ...settledDailyDays,
  ]);
  if (inferredActiveDay !== null) {
    historicalCandidateDays.delete(inferredActiveDay);
  }

  const sortedHistoricalDays = [...historicalCandidateDays]
    .filter((d) => inferredActiveDay === null || d < inferredActiveDay)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    .slice(0, maxRecentDays);

  const recentDays: RecentTimelineDay[] = sortedHistoricalDays.map((day) => {
    const dailyItem = dailyByDay.get(day) ?? null;
    return {
      day,
      kind: dailyItem !== null ? "daily" : "unorganized_active",
      dailyItem,
      hasArchivedActive: archivedDaysSet.has(day),
    };
  });

  const todayDaily =
    inferredActiveDay !== null ? (dailyByDay.get(inferredActiveDay) ?? null) : null;

  // Priority-ranked recent structured knowledge (`entity / concept / fact / note`)
  const recentKnowledge: MemoryCatalogItem[] = [];
  const addedRefs = new Set<string>();
  const tryPushKnowledge = (rawRef: string) => {
    if (recentKnowledge.length >= maxRecentKnowledge) return;
    const clean = stripRefFragment(rawRef);
    if (addedRefs.has(clean)) return;
    const item = catalogByRef.get(clean);
    if (
      item === undefined ||
      item.kind === "daily" ||
      INACTIVE_STATUSES.has(item.status)
    ) {
      return;
    }
    addedRefs.add(clean);
    recentKnowledge.push(item);
  };

  // 1) Directly referenced by today's active Memory.md
  for (const ref of activeDirectRefs) {
    tryPushKnowledge(ref.ref);
  }
  if (todayDaily !== null) {
    for (const ref of todayDaily.outgoingRefs) {
      tryPushKnowledge(ref);
    }
  }
  // 2) Directly referenced by recent Daily logs
  for (const entry of recentDays) {
    if (entry.dailyItem !== null) {
      for (const target of entry.dailyItem.outgoingRefs) {
        tryPushKnowledge(target);
      }
    }
  }
  // 3) Recently updated active structured knowledge
  const remainingStructured = catalogItems
    .filter(
      (item) =>
        item.kind !== "daily" &&
        !INACTIVE_STATUSES.has(item.status) &&
        !addedRefs.has(item.ref),
    )
    .sort((a, b) => {
      const dateA = a.updatedOn ?? "";
      const dateB = b.updatedOn ?? "";
      if (dateA !== dateB) return dateA < dateB ? 1 : -1;
      const degDiff =
        (degreeCount.get(b.ref) ?? 0) - (degreeCount.get(a.ref) ?? 0);
      if (degDiff !== 0) return degDiff;
      return a.ref.localeCompare(b.ref);
    });
  for (const item of remainingStructured) {
    if (recentKnowledge.length >= maxRecentKnowledge) break;
    addedRefs.add(item.ref);
    recentKnowledge.push(item);
  }

  return {
    activeDay: inferredActiveDay,
    todayDaily,
    recentDays,
    recentKnowledge,
    settledDailyDays,
    pendingDailyDays,
  };
}

// ---------------------------------------------------------------------------
// 3D Celestial Sphere Constellation Topology & Rotation Math
// ---------------------------------------------------------------------------

export interface CelestialNode {
  id: string;
  /** `"active"` for `Memory.md`, or `"daily" | "entity" | "concept" | "fact" | "note"`. */
  kind: string;
  label: string;
  updatedOn: string | null;
  /** Graph distance from `focusId`: 0 = focus, 1 = direct neighbor, 2 = 2-hop, 3 = ambient sky. */
  hop: 0 | 1 | 2 | 3;
  /** Total real reference degree (incoming + outgoing) in the full memory graph. */
  degree: number;
  /** Target unit-sphere position `[x, y, z]` (`+z` faces viewer; `(0,0,1)` is front pole). */
  targetPos: Vec3;
}

export interface CelestialEdge {
  key: string;
  source: string;
  target: string;
  /** `"primary"` touches focus node; `"secondary"` touches 1-hop; `"far"` is deeper sky. */
  tier: "primary" | "secondary" | "far";
  /** For `"primary"` edges: direction relative to the focused star. */
  focusRelation: "outgoing" | "incoming" | "other";
}

export interface CelestialConstellation {
  focusId: string | null;
  nodes: CelestialNode[];
  nodeById: Map<string, CelestialNode>;
  edges: CelestialEdge[];
  focusDegree: number;
}

export interface ActiveMemoryGraphAnchor {
  day: string | null;
  label: string;
  outgoingRefs: readonly string[];
}

/** Deterministic FNV-1a 32-bit hash in `[0, 1)`. */
export function hashUnit(seed: string, salt = 0): number {
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

export function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-8) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function sphericalToVec3(theta: number, phi: number): Vec3 {
  const sinT = Math.sin(theta);
  return [sinT * Math.cos(phi), sinT * Math.sin(phi), Math.cos(theta)];
}

/** Intrinsic far-hemisphere seed vector for a newly entering star. */
export function intrinsicSeedVec3(id: string): Vec3 {
  const u = hashUnit(id, 17);
  const v = hashUnit(id, 53);
  const theta = (104 + u * 42) * (Math.PI / 180);
  const phi = v * Math.PI * 2;
  return sphericalToVec3(theta, phi);
}

/** Spherical linear interpolation on the unit sphere `S^2`, safe for all angles. */
export function slerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const na = normalizeVec3(a);
  const nb = normalizeVec3(b);
  let dot = na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2];
  dot = Math.max(-1, Math.min(1, dot));

  if (dot > 0.9995) {
    return normalizeVec3([
      na[0] + (nb[0] - na[0]) * t,
      na[1] + (nb[1] - na[1]) * t,
      na[2] + (nb[2] - na[2]) * t,
    ]);
  }

  // Near-antipodal guard: pick an orthogonal great-circle normal
  if (dot < -0.999) {
    const ortho: Vec3 =
      Math.abs(na[0]) < 0.9
        ? normalizeVec3([0, -na[2], na[1]])
        : normalizeVec3([-na[2], 0, na[0]]);
    const angle = Math.PI * t;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    return [
      na[0] * ca + ortho[0] * sa,
      na[1] * ca + ortho[1] * sa,
      na[2] * ca + ortho[2] * sa,
    ];
  }

  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);
  const wA = Math.sin((1 - t) * omega) / sinOmega;
  const wB = Math.sin(t * omega) / sinOmega;
  return [
    na[0] * wA + nb[0] * wB,
    na[1] * wA + nb[1] * wB,
    na[2] * wA + nb[2] * wB,
  ];
}

/** Rodrigues rotation of vector `v` around unit axis `axis` by `angle` radians. */
export function rotateAroundAxis(v: Vec3, axis: Vec3, angle: number): Vec3 {
  if (Math.abs(angle) < 1e-7) return v;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dot = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
  const crossX = axis[1] * v[2] - axis[2] * v[1];
  const crossY = axis[2] * v[0] - axis[0] * v[2];
  const crossZ = axis[0] * v[1] - axis[1] * v[0];
  return [
    v[0] * c + crossX * s + axis[0] * dot * (1 - c),
    v[1] * c + crossY * s + axis[1] * dot * (1 - c),
    v[2] * c + crossZ * s + axis[2] * dot * (1 - c),
  ];
}

/**
 * Rotate the entire previous celestial sphere by fraction `u` (`0..1`) of the
 * great-circle rotation that brings `newFocusStart` onto the front pole `(0,0,1)`,
 * plus a subtle axial astrolabe precession spin so transitions feel alive.
 */
export function rotateSphereTowardFocus(
  point: Vec3,
  newFocusStart: Vec3,
  u: number,
): Vec3 {
  const from = normalizeVec3(newFocusStart);
  // Cross product `from × (0, 0, 1)` = `(from.y, -from.x, 0)`
  const ax = from[1];
  const ay = -from[0];
  const axisLen = Math.hypot(ax, ay);
  const clampedZ = Math.max(-1, Math.min(1, from[2]));
  const fullAngle = Math.acos(clampedZ);

  let rotated = point;
  if (axisLen > 1e-5 && fullAngle > 1e-5) {
    const axis: Vec3 = [ax / axisLen, ay / axisLen, 0];
    rotated = rotateAroundAxis(rotated, axis, fullAngle * u);
  } else if (clampedZ < 0 && fullAngle > 1e-5) {
    rotated = rotateAroundAxis(rotated, [0, 1, 0], Math.PI * u);
  }
  // Gentle 16-degree celestial astrolabe spin around Z during transition
  const spin = (16 * Math.PI * u * (1 - u)) / 180;
  return rotateAroundAxis(rotated, [0, 0, 1], spin);
}

/**
 * Interpolate all visible node positions during a focus switch (`u` eased in `[0, 1]`).
 */
export function interpolateCelestialPositions(
  prevPositions: ReadonlyMap<string, Vec3>,
  nextConstellation: CelestialConstellation,
  u: number,
): Map<string, Vec3> {
  const result = new Map<string, Vec3>();
  if (u >= 1 || prevPositions.size === 0) {
    for (const node of nextConstellation.nodes) {
      result.set(node.id, node.targetPos);
    }
    return result;
  }
  const focusStart =
    (nextConstellation.focusId !== null
      ? prevPositions.get(nextConstellation.focusId)
      : undefined) ?? [0, 0, 1];

  for (const node of nextConstellation.nodes) {
    const startPos =
      prevPositions.get(node.id) ?? intrinsicSeedVec3(node.id);
    const sweptStart = rotateSphereTowardFocus(startPos, focusStart, u);
    result.set(node.id, slerpVec3(sweptStart, node.targetPos, u));
  }
  return result;
}

/** Apply interactive user camera drag `(yaw, pitch)` to a 3D sphere point. */
export function applyCameraAngles(v: Vec3, yaw: number, pitch: number): Vec3 {
  let out = v;
  if (Math.abs(yaw) > 1e-6) {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    out = [out[0] * cy + out[2] * sy, out[1], -out[0] * sy + out[2] * cy];
  }
  if (Math.abs(pitch) > 1e-6) {
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    out = [out[0], out[1] * cp - out[2] * sp, out[1] * sp + out[2] * cp];
  }
  return out;
}

export interface ProjectedStar {
  x: number;
  y: number;
  z: number;
  /** Normalized depth in `[0, 1]` (`1` = closest front pole, `0` = farthest back pole). */
  depth: number;
  scale: number;
}

export function projectCelestialPoint(
  v: Vec3,
  centerX: number,
  centerY: number,
  globeRadius: number,
  zoom = 1,
): ProjectedStar {
  const cameraDist = 2.65;
  const denom = Math.max(0.8, cameraDist - v[2]);
  const perspective = cameraDist / denom;
  const depth = Math.max(0, Math.min(1, (v[2] + 1) * 0.5));
  return {
    x: centerX + v[0] * globeRadius * perspective * zoom,
    y: centerY + v[1] * globeRadius * perspective * zoom,
    z: v[2],
    depth,
    scale: perspective * zoom,
  };
}

/** Cubic ease-out with smooth deep-space deceleration. */
export function easeCelestial(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3.2);
}

export interface AmbientDustStar {
  key: string;
  /** Unit-sphere direction `[x, y, z]`. */
  pos: Vec3;
  /** Radial shell multiplier (`1.18..1.72`) so ambient sky spans wider than the constellation core. */
  shellScale: number;
  /** Base pinpoint radius in px (`0.42..0.82`). */
  radius: number;
  /** Base opacity multiplier (`0.12..0.38`). */
  luminosity: number;
  tint: "silver" | "indigo" | "ice" | "warm";
}

const DUST_TINTS: readonly AmbientDustStar["tint"][] = [
  "silver",
  "indigo",
  "silver",
  "ice",
  "silver",
  "warm",
];

/**
 * Deterministic 3D Fibonacci-sphere ambient stardust shell (`pointerEvents="none"`).
 * Rotates together with the celestial sphere & camera to convey vast 3D space depth
 * without introducing any non-factual graph nodes or edges.
 */
export function buildAmbientStardust(count: number): AmbientDustStar[] {
  const stars: AmbientDustStar[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i += 1) {
    const seed = `dust-${i}`;
    const y = 1 - ((i + 0.5) / Math.max(1, count)) * 2;
    const radial = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * goldenAngle + (hashUnit(seed, 19) - 0.5) * 0.28;
    const pos: Vec3 = normalizeVec3([
      Math.cos(phi) * radial,
      y,
      Math.sin(phi) * radial,
    ]);
    const u1 = hashUnit(seed, 43);
    const u2 = hashUnit(seed, 79);
    stars.push({
      key: seed,
      pos,
      shellScale: 1.18 + u1 * 0.56,
      radius: 0.42 + u2 * 0.42,
      luminosity: 0.12 + u1 * 0.26,
      tint: DUST_TINTS[i % DUST_TINTS.length]!,
    });
  }
  return stars;
}

/**
 * Build the bounded multi-hop celestial constellation centered on `focusId`
 * from validated catalog items and the currently bound active `Memory.md`.
 */
export function buildCelestialConstellation({
  catalogItems,
  activeMemory,
  focusId,
  maxNodes = 28,
}: {
  catalogItems: readonly MemoryCatalogItem[];
  activeMemory: ActiveMemoryGraphAnchor | null;
  focusId: string | null;
  maxNodes?: number;
}): CelestialConstellation {
  interface RawNode {
    id: string;
    kind: string;
    label: string;
    updatedOn: string | null;
    outgoing: Set<string>;
    incoming: Set<string>;
  }

  const rawMap = new Map<string, RawNode>();

  if (activeMemory !== null) {
    rawMap.set(ACTIVE_MEMORY_NODE_ID, {
      id: ACTIVE_MEMORY_NODE_ID,
      kind: "active",
      label: activeMemory.label,
      updatedOn: activeMemory.day,
      outgoing: new Set(),
      incoming: new Set(),
    });
  }

  for (const item of catalogItems) {
    if (INACTIVE_STATUSES.has(item.status) && item.ref !== focusId) continue;
    rawMap.set(item.ref, {
      id: item.ref,
      kind: item.kind,
      label: item.display,
      updatedOn: item.updatedOn ?? dailyDayFromRef(item.ref),
      outgoing: new Set(),
      incoming: new Set(),
    });
  }

  // Wire only real directed edges whose endpoints both exist in `rawMap`.
  if (activeMemory !== null && rawMap.has(ACTIVE_MEMORY_NODE_ID)) {
    const src = rawMap.get(ACTIVE_MEMORY_NODE_ID)!;
    for (const rawTarget of activeMemory.outgoingRefs) {
      const target = stripRefFragment(rawTarget);
      if (target !== ACTIVE_MEMORY_NODE_ID && rawMap.has(target)) {
        src.outgoing.add(target);
        rawMap.get(target)!.incoming.add(ACTIVE_MEMORY_NODE_ID);
      }
    }
  }

  for (const item of catalogItems) {
    const src = rawMap.get(item.ref);
    if (!src) continue;
    for (const rawTarget of item.outgoingRefs) {
      const target = stripRefFragment(rawTarget);
      if (target !== item.ref && rawMap.has(target)) {
        src.outgoing.add(target);
        rawMap.get(target)!.incoming.add(item.ref);
      }
    }
  }

  if (rawMap.size === 0) {
    return {
      focusId: null,
      nodes: [],
      nodeById: new Map(),
      edges: [],
      focusDegree: 0,
    };
  }

  const degreeOf = (n: RawNode) => n.outgoing.size + n.incoming.size;

  // Resolve effective focus node: explicit focusId if present, else highest-priority hub.
  let resolvedFocusId =
    focusId !== null && rawMap.has(focusId) ? focusId : null;
  if (resolvedFocusId === null) {
    if (rawMap.has(ACTIVE_MEMORY_NODE_ID)) {
      resolvedFocusId = ACTIVE_MEMORY_NODE_ID;
    } else {
      const sorted = [...rawMap.values()].sort((a, b) => {
        const degDiff = degreeOf(b) - degreeOf(a);
        if (degDiff !== 0) return degDiff;
        return (b.updatedOn ?? "").localeCompare(a.updatedOn ?? "");
      });
      resolvedFocusId = sorted[0]!.id;
    }
  }

  const focusRaw = rawMap.get(resolvedFocusId)!;
  const focusDegree = degreeOf(focusRaw);

  const selectedIds = new Set<string>([resolvedFocusId]);
  const hopById = new Map<string, 0 | 1 | 2 | 3>([[resolvedFocusId, 0]]);
  const parent1Hop = new Map<string, string>();

  // 1-hop neighbors
  const hop1Candidates = [
    ...new Set([...focusRaw.outgoing, ...focusRaw.incoming]),
  ]
    .map((id) => rawMap.get(id)!)
    .sort((a, b) => {
      const degDiff = degreeOf(b) - degreeOf(a);
      if (degDiff !== 0) return degDiff;
      return a.id.localeCompare(b.id);
    });

  const maxHop1 = Math.max(6, Math.floor(maxNodes * 0.48));
  const hop1Nodes: RawNode[] = [];
  for (const node of hop1Candidates.slice(0, maxHop1)) {
    if (selectedIds.size >= maxNodes) break;
    selectedIds.add(node.id);
    hopById.set(node.id, 1);
    hop1Nodes.push(node);
  }

  // 2-hop neighbors
  const hop2Pool: { node: RawNode; parentId: string }[] = [];
  const seenHop2 = new Set<string>();
  for (const h1 of hop1Nodes) {
    const neighbors = [...h1.outgoing, ...h1.incoming];
    for (const nId of neighbors) {
      if (selectedIds.has(nId) || seenHop2.has(nId)) continue;
      const raw = rawMap.get(nId);
      if (!raw) continue;
      seenHop2.add(nId);
      hop2Pool.push({ node: raw, parentId: h1.id });
    }
  }
  hop2Pool.sort((a, b) => {
    const degDiff = degreeOf(b.node) - degreeOf(a.node);
    if (degDiff !== 0) return degDiff;
    return (b.node.updatedOn ?? "").localeCompare(a.node.updatedOn ?? "");
  });

  const maxHop2 = Math.max(6, Math.floor(maxNodes * 0.34));
  const hop2Nodes: RawNode[] = [];
  for (const entry of hop2Pool.slice(0, maxHop2)) {
    if (selectedIds.size >= maxNodes) break;
    selectedIds.add(entry.node.id);
    hopById.set(entry.node.id, 2);
    parent1Hop.set(entry.node.id, entry.parentId);
    hop2Nodes.push(entry.node);
  }

  // 3-hop / ambient recent sky backdrop up to `maxNodes`
  const ambientCandidates = [...rawMap.values()]
    .filter((node) => !selectedIds.has(node.id))
    .sort((a, b) => {
      if (a.kind === "daily" && b.kind !== "daily") return -1;
      if (b.kind === "daily" && a.kind !== "daily") return 1;
      const dateCmp = (b.updatedOn ?? "").localeCompare(a.updatedOn ?? "");
      if (dateCmp !== 0) return dateCmp;
      const degDiff = degreeOf(b) - degreeOf(a);
      if (degDiff !== 0) return degDiff;
      return a.id.localeCompare(b.id);
    });

  const ambientNodes: RawNode[] = [];
  for (const node of ambientCandidates) {
    if (selectedIds.size >= maxNodes) break;
    selectedIds.add(node.id);
    hopById.set(node.id, 3);
    ambientNodes.push(node);
  }

  // Assign deterministic 3D unit-sphere coordinates
  const targetPosById = new Map<string, Vec3>();
  targetPosById.set(resolvedFocusId, [0, 0, 1]);

  // Sort 1-hop stars by their intrinsic azimuth seed so angular ordering stays coherent
  const hop1Ordered = [...hop1Nodes].sort(
    (a, b) => hashUnit(a.id, 31) - hashUnit(b.id, 31),
  );
  const hop1Phi = new Map<string, number>();
  const basePhase = hashUnit(resolvedFocusId, 11) * Math.PI * 2;
  hop1Ordered.forEach((node, idx) => {
    const count = hop1Ordered.length;
    const phi = basePhase + (idx / Math.max(1, count)) * Math.PI * 2;
    const thetaDeg =
      count >= 7 ? (idx % 2 === 0 ? 34 : 50) : count >= 4 ? 41 : 38;
    const theta = (thetaDeg * Math.PI) / 180;
    hop1Phi.set(node.id, phi);
    targetPosById.set(node.id, sphericalToVec3(theta, phi));
  });

  // Group 2-hop stars near their parent 1-hop azimuth near the celestial equator
  const childrenByParent = new Map<string, RawNode[]>();
  for (const node of hop2Nodes) {
    const pId = parent1Hop.get(node.id) ?? resolvedFocusId;
    const list = childrenByParent.get(pId) ?? [];
    list.push(node);
    childrenByParent.set(pId, list);
  }
  for (const [pId, children] of childrenByParent) {
    const centerPhi = hop1Phi.get(pId) ?? hashUnit(pId, 31) * Math.PI * 2;
    const spread = Math.min(0.95, 0.28 * children.length);
    children.forEach((child, idx) => {
      const offset =
        children.length === 1
          ? (hashUnit(child.id, 71) - 0.5) * 0.22
          : -spread * 0.5 + (spread * idx) / (children.length - 1);
      const thetaDeg = 72 + (idx % 2) * 11;
      targetPosById.set(
        child.id,
        sphericalToVec3((thetaDeg * Math.PI) / 180, centerPhi + offset),
      );
    });
  }

  // Place ambient backdrop stars across the far hemisphere (`z < 0`)
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  ambientNodes.forEach((node, idx) => {
    const frac = (idx + 0.5) / Math.max(1, ambientNodes.length);
    const thetaDeg = 98 + frac * 46; // 98°..144° -> z in [-0.14, -0.81]
    const phi =
      basePhase + idx * goldenAngle + hashUnit(node.id, 97) * 0.35;
    targetPosById.set(
      node.id,
      sphericalToVec3((thetaDeg * Math.PI) / 180, phi),
    );
  });

  const nodes: CelestialNode[] = [];
  const nodeById = new Map<string, CelestialNode>();
  for (const id of selectedIds) {
    const raw = rawMap.get(id)!;
    const node: CelestialNode = {
      id,
      kind: raw.kind,
      label: raw.label,
      updatedOn: raw.updatedOn,
      hop: hopById.get(id) ?? 3,
      degree: degreeOf(raw),
      targetPos: targetPosById.get(id) ?? intrinsicSeedVec3(id),
    };
    nodes.push(node);
    nodeById.set(id, node);
  }

  // Collect all real directed edges within `selectedIds`
  const edges: CelestialEdge[] = [];
  for (const id of selectedIds) {
    const raw = rawMap.get(id)!;
    for (const targetId of raw.outgoing) {
      if (!selectedIds.has(targetId)) continue;
      const srcHop = hopById.get(id) ?? 3;
      const dstHop = hopById.get(targetId) ?? 3;
      const minHop = Math.min(srcHop, dstHop);
      const tier: CelestialEdge["tier"] =
        minHop === 0 ? "primary" : minHop === 1 ? "secondary" : "far";
      const focusRelation: CelestialEdge["focusRelation"] =
        id === resolvedFocusId
          ? "outgoing"
          : targetId === resolvedFocusId
            ? "incoming"
            : "other";
      edges.push({
        key: `${id}->${targetId}`,
        source: id,
        target: targetId,
        tier,
        focusRelation,
      });
    }
  }

  return {
    focusId: resolvedFocusId,
    nodes,
    nodeById,
    edges,
    focusDegree,
  };
}
