import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Maximize2,
  Minimize2,
  RotateCcw,
  Sparkles,
} from "lucide-react";

import { Badge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { t, useI18n } from "../../i18n";
import { useUiPrefs } from "../../store/uiPrefsStore";
import type { MemoryCatalogItem } from "./catalogModel";
import {
  ACTIVE_MEMORY_NODE_ID,
  applyCameraAngles,
  buildAmbientStardust,
  buildCelestialConstellation,
  easeCelestial,
  interpolateCelestialPositions,
  projectCelestialPoint,
  rotateSphereTowardFocus,
  type ActiveMemoryGraphAnchor,
  type AmbientDustStar,
  type CelestialNode,
  type ProjectedStar,
  type Vec3,
} from "./constellationModel";
import { memoryKindMeta } from "./kindMeta";

export interface MemoryStarMapProps {
  mode: "pod" | "stage";
  catalogItems: readonly MemoryCatalogItem[];
  activeMemory: ActiveMemoryGraphAnchor | null;
  focusId: string | null;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onExpandStage?: () => void;
  onExitStage?: () => void;
  onSelectNode: (nodeId: string) => void;
}

const ROTATION_DURATION_MS = 680;
const DRAG_CLICK_THRESHOLD_PX = 5;

export function MemoryStarMap({
  mode,
  catalogItems,
  activeMemory,
  focusId,
  collapsed = false,
  onToggleCollapse,
  onExpandStage,
  onExitStage,
  onSelectNode,
}: MemoryStarMapProps): ReactElement {
  useI18n();
  const { theme, backdropMotion, reducedMotion } = useUiPrefs();
  const isDark = theme === "dark";
  const motionEnabled = !reducedMotion && backdropMotion !== "off";

  const maxNodes = mode === "stage" ? 68 : 30;
  const dustCount = mode === "stage" ? 96 : 44;

  const ambientDust = useMemo(
    () => buildAmbientStardust(dustCount),
    [dustCount],
  );

  const constellation = useMemo(
    () =>
      buildCelestialConstellation({
        catalogItems,
        activeMemory,
        focusId,
        maxNodes,
      }),
    [catalogItems, activeMemory, focusId, maxNodes],
  );

  // Live 3D unit-sphere positions for factual memory nodes and ambient deep-sky dust
  const livePositionsRef = useRef<Map<string, Vec3>>(new Map());
  const liveDustRef = useRef<Vec3[]>(ambientDust.map((s) => s.pos));
  const [positions, setPositions] = useState<Map<string, Vec3>>(() => {
    const initial = new Map<string, Vec3>();
    for (const node of constellation.nodes) {
      initial.set(node.id, node.targetPos);
    }
    return initial;
  });
  const [dustPositions, setDustPositions] = useState<Vec3[]>(() =>
    ambientDust.map((s) => s.pos),
  );

  useEffect(() => {
    liveDustRef.current = ambientDust.map((s) => s.pos);
    setDustPositions(liveDustRef.current);
  }, [ambientDust]);

  useEffect(() => {
    if (!motionEnabled || livePositionsRef.current.size === 0) {
      const next = new Map<string, Vec3>();
      for (const node of constellation.nodes) {
        next.set(node.id, node.targetPos);
      }
      livePositionsRef.current = next;
      setPositions(next);
      return;
    }

    const snapshotStart = new Map(livePositionsRef.current);
    const snapshotDustStart = [...liveDustRef.current];
    const focusStart: Vec3 =
      (constellation.focusId !== null
        ? snapshotStart.get(constellation.focusId)
        : undefined) ?? [0, 0, 1];
    const startedAt = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const rawT = Math.min(1, (now - startedAt) / ROTATION_DURATION_MS);
      const u = easeCelestial(rawT);
      const interpolated = interpolateCelestialPositions(
        snapshotStart,
        constellation,
        u,
      );
      const rotatedDust = snapshotDustStart.map((vec) =>
        rotateSphereTowardFocus(vec, focusStart, u),
      );
      livePositionsRef.current = interpolated;
      liveDustRef.current = rotatedDust;
      setPositions(interpolated);
      setDustPositions(rotatedDust);
      if (rawT < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, [constellation, motionEnabled]);

  // Interactive camera rotation & zoom (primarily for full-stage mode)
  const [camera, setCamera] = useState<{
    yaw: number;
    pitch: number;
    zoom: number;
  }>({ yaw: 0, pitch: 0, zoom: 1 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    baseYaw: number;
    basePitch: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    if (mode === "pod") {
      setCamera({ yaw: 0, pitch: 0, zoom: 1 });
    }
  }, [mode, constellation.focusId]);

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (mode !== "stage" || event.button !== 0) return;
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseYaw: camera.yaw,
      basePitch: camera.pitch,
      moved: false,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragStateRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) >= DRAG_CLICK_THRESHOLD_PX) {
      drag.moved = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    if (drag.moved) {
      const nextYaw = drag.baseYaw + dx * 0.0065;
      const nextPitch = Math.max(
        -1.25,
        Math.min(1.25, drag.basePitch + dy * 0.0065),
      );
      setCamera((prev) => ({ ...prev, yaw: nextYaw, pitch: nextPitch }));
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragStateRef.current;
    if (drag !== null && drag.pointerId === event.pointerId) {
      const wasMoved = drag.moved;
      if (!wasMoved) {
        dragStateRef.current = null;
      } else {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
        window.setTimeout(() => {
          dragStateRef.current = null;
        }, 0);
      }
    }
  };

  const handleWheel = (event: ReactWheelEvent<SVGSVGElement>) => {
    if (mode !== "stage") return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.09 : 1 / 1.09;
    setCamera((prev) => ({
      ...prev,
      zoom: Math.max(0.65, Math.min(2.35, prev.zoom * factor)),
    }));
  };

  const svgW = mode === "stage" ? 920 : 272;
  const svgH = mode === "stage" ? 620 : 192;
  const centerX = svgW / 2;
  const centerY = svgH / 2;
  const globeRadius = mode === "stage" ? 196 : 68;

  const projectedById = useMemo(() => {
    const map = new Map<string, ProjectedStar>();
    for (const node of constellation.nodes) {
      const rawVec = positions.get(node.id) ?? node.targetPos;
      const viewed = applyCameraAngles(rawVec, camera.yaw, camera.pitch);
      map.set(
        node.id,
        projectCelestialPoint(
          viewed,
          centerX,
          centerY,
          globeRadius,
          camera.zoom,
        ),
      );
    }
    return map;
  }, [
    constellation.nodes,
    positions,
    camera.yaw,
    camera.pitch,
    camera.zoom,
    centerX,
    centerY,
    globeRadius,
  ]);

  const projectedDust = useMemo(
    () =>
      ambientDust.map((star, idx) => {
        const rawVec = dustPositions[idx] ?? star.pos;
        const viewed = applyCameraAngles(rawVec, camera.yaw, camera.pitch);
        const proj = projectCelestialPoint(
          viewed,
          centerX,
          centerY,
          globeRadius * star.shellScale,
          camera.zoom,
        );
        return { star, proj };
      }),
    [
      ambientDust,
      dustPositions,
      camera.yaw,
      camera.pitch,
      camera.zoom,
      centerX,
      centerY,
      globeRadius,
    ],
  );

  // Sort back-to-front (`z` ascending) so foreground stars crisp-overlap distant sky stars.
  const depthSortedNodes = useMemo(
    () =>
      [...constellation.nodes].sort((a, b) => {
        const za = projectedById.get(a.id)?.z ?? 0;
        const zb = projectedById.get(b.id)?.z ?? 0;
        return za - zb;
      }),
    [constellation.nodes, projectedById],
  );

  const focusedNode =
    constellation.focusId !== null
      ? (constellation.nodeById.get(constellation.focusId) ?? null)
      : null;
  const hoveredNode =
    hoveredId !== null ? (constellation.nodeById.get(hoveredId) ?? null) : null;

  const cameraModified =
    Math.abs(camera.yaw) > 0.01 ||
    Math.abs(camera.pitch) > 0.01 ||
    Math.abs(camera.zoom - 1) > 0.02;

  const renderAstrolabeSvg = (): ReactElement => {
    if (constellation.nodes.length === 0) {
      return (
        <div className="flex h-full items-center justify-center px-4 text-center text-[11.5px] text-fg-faint">
          {t("memory.starmap.empty")}
        </div>
      );
    }

    return (
      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        data-memory-starmap={mode}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        className={`block h-full w-full select-none ${
          mode === "stage" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <defs>
          {/* Deep-space nebula depth well (no mechanical rings) */}
          <radialGradient id={`nebula-core-${mode}`} cx="50%" cy="50%" r="54%">
            <stop
              offset="0%"
              stopColor={isDark ? "#818cf8" : "#6366f1"}
              stopOpacity={isDark ? "0.14" : "0.075"}
            />
            <stop
              offset="46%"
              stopColor={isDark ? "#38bdf8" : "#4f46e5"}
              stopOpacity={isDark ? "0.045" : "0.024"}
            />
            <stop offset="100%" stopColor="transparent" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`nebula-wisp-${mode}`} cx="38%" cy="36%" r="48%">
            <stop
              offset="0%"
              stopColor={isDark ? "#a78bfa" : "#8b5cf6"}
              stopOpacity={isDark ? "0.075" : "0.035"}
            />
            <stop offset="100%" stopColor="transparent" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Deep-space cosmic nebula backdrop */}
        <circle
          cx={centerX}
          cy={centerY}
          r={globeRadius * 1.48 * camera.zoom}
          fill={`url(#nebula-core-${mode})`}
          pointerEvents="none"
        />
        <circle
          cx={centerX}
          cy={centerY}
          r={globeRadius * 1.32 * camera.zoom}
          fill={`url(#nebula-wisp-${mode})`}
          pointerEvents="none"
        />

        {/* 3D parallax ambient deep-sky stardust shell (rotates with sphere & camera) */}
        <g pointerEvents="none">
          {projectedDust.map(({ star, proj }) => {
            const depthFade = 0.25 + 0.75 * Math.pow(proj.depth, 1.35);
            const alpha =
              star.luminosity * depthFade * (isDark ? 0.85 : 0.48);
            const r = star.radius * (0.72 + 0.36 * proj.depth);
            return (
              <circle
                key={star.key}
                cx={proj.x}
                cy={proj.y}
                r={r}
                fill={dustColorForTint(star.tint, isDark)}
                fillOpacity={alpha}
              />
            );
          })}
        </g>

        {/* Gossamer geodesic constellation filaments (strictly real reference edges) */}
        <g pointerEvents="none">
          {constellation.edges.map((edge) => {
            const pA = projectedById.get(edge.source);
            const pB = projectedById.get(edge.target);
            if (!pA || !pB) return null;
            const avgDepth = (pA.depth + pB.depth) * 0.5;
            const isHoveredEdge =
              hoveredId !== null &&
              (edge.source === hoveredId || edge.target === hoveredId);

            // Subtle celestial arc curvature
            const midX = (pA.x + pB.x) * 0.5;
            const midY = (pA.y + pB.y) * 0.5;
            const bend = 0.075;
            const ctrlX = midX + (midX - centerX) * bend;
            const ctrlY = midY + (midY - centerY) * bend;
            const d = `M ${pA.x.toFixed(1)} ${pA.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${pB.x.toFixed(1)} ${pB.y.toFixed(1)}`;

            let stroke: string;
            let opacity: number;
            let width: number;

            if (isHoveredEdge) {
              stroke = isDark ? "#e0e7ff" : "#4f46e5";
              opacity = 0.82;
              width = mode === "stage" ? 1.15 : 0.95;
            } else if (edge.tier === "primary") {
              stroke =
                edge.focusRelation === "incoming"
                  ? isDark
                    ? "#93c5fd"
                    : "#2563eb"
                  : isDark
                    ? "#a5b4fc"
                    : "#4f46e5";
              opacity = (0.16 + avgDepth * 0.34) * (hoveredId ? 0.45 : 1);
              width = mode === "stage" ? 0.85 : 0.7;
            } else if (edge.tier === "secondary") {
              stroke = isDark ? "#94a3b8" : "#64748b";
              opacity = (0.06 + avgDepth * 0.16) * (hoveredId ? 0.38 : 1);
              width = 0.55;
            } else {
              stroke = isDark ? "#64748b" : "#94a3b8";
              opacity = 0.035 + avgDepth * 0.08;
              width = 0.45;
            }

            return (
              <path
                key={edge.key}
                d={d}
                fill="none"
                stroke={stroke}
                strokeOpacity={opacity}
                strokeWidth={width}
              />
            );
          })}
        </g>

        {/* Pinpoint star nodes sorted back-to-front (zero permanent text labels) */}
        {depthSortedNodes.map((node) => {
          const proj = projectedById.get(node.id);
          if (!proj) return null;
          const isFocus = node.id === constellation.focusId;
          const isHovered = node.id === hoveredId;
          const color = starColorForNode(node, isDark);

          const baseR = isFocus
            ? mode === "stage"
              ? 3.2
              : 2.45
            : node.hop === 1
              ? mode === "stage"
                ? 2.15
                : 1.7
              : node.hop === 2
                ? mode === "stage"
                  ? 1.45
                  : 1.15
                : mode === "stage"
                  ? 1.05
                  : 0.82;

          const r =
            baseR *
            (0.68 + 0.46 * Math.pow(proj.depth, 1.2)) *
            (isHovered ? 1.28 : 1);

          const alpha = isFocus
            ? 1
            : isHovered
              ? 0.98
              : Math.max(0.14, 0.14 + 0.86 * Math.pow(proj.depth, 1.55));

          const spikeSpan = isFocus
            ? r * (mode === "stage" ? 3.8 : 3.4)
            : isHovered
              ? r * 3.1
              : 0;

          return (
            <g
              key={node.id}
              data-star-node={node.id}
              data-star-hop={node.hop}
              role="button"
              tabIndex={0}
              aria-label={node.label}
              onClick={() => {
                if (dragStateRef.current?.moved) return;
                onSelectNode(node.id);
              }}
              onDoubleClick={() => {
                if (mode === "stage" && onExitStage) {
                  onSelectNode(node.id);
                  onExitStage();
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectNode(node.id);
                }
              }}
              onMouseEnter={() => setHoveredId(node.id)}
              onMouseLeave={() =>
                setHoveredId((cur) => (cur === node.id ? null : cur))
              }
              className="cursor-pointer outline-none"
            >
              {/* Generous invisible pointer hit target for effortless pinpoint selection */}
              <circle
                cx={proj.x}
                cy={proj.y}
                r={mode === "stage" ? 12 : 10}
                fill="transparent"
              />

              {/* Multi-layered soft astronomical glow (replaces flat large discs) */}
              {(isFocus || node.hop <= 1 || isHovered) && (
                <>
                  <circle
                    cx={proj.x}
                    cy={proj.y}
                    r={r * (isFocus ? 4.4 : isHovered ? 3.8 : 2.9)}
                    fill={color}
                    fillOpacity={
                      (isFocus ? 0.085 : isHovered ? 0.09 : 0.048) * alpha
                    }
                  />
                  <circle
                    cx={proj.x}
                    cy={proj.y}
                    r={r * (isFocus ? 2.35 : isHovered ? 2.15 : 1.75)}
                    fill={color}
                    fillOpacity={
                      (isFocus ? 0.2 : isHovered ? 0.19 : 0.11) * alpha
                    }
                  />
                </>
              )}

              {/* Delicate 4-point diffraction spikes on focused / hovered star */}
              {spikeSpan > 0 && (
                <path
                  d={fourPointSpikePath(proj.x, proj.y, spikeSpan, r * 0.36)}
                  fill={isDark ? "#eef2ff" : color}
                  fillOpacity={
                    (isFocus ? (isDark ? 0.78 : 0.52) : isDark ? 0.65 : 0.45) *
                    alpha
                  }
                />
              )}

              {/* Pinpoint star gem core */}
              <circle
                cx={proj.x}
                cy={proj.y}
                r={r}
                fill={color}
                fillOpacity={alpha}
              />

              {/* Incandescent hot-white star heart */}
              {(isFocus || isHovered || proj.depth > 0.54) && (
                <circle
                  cx={proj.x}
                  cy={proj.y}
                  r={Math.max(0.55, r * 0.48)}
                  fill="#ffffff"
                  fillOpacity={(isDark ? 0.92 : 0.78) * alpha}
                />
              )}
            </g>
          );
        })}
      </svg>
    );
  };

  if (mode === "stage") {
    const hoverKindLabel =
      hoveredNode !== null && hoveredNode.kind !== "active"
        ? memoryKindMeta(hoveredNode.kind).label
        : null;
    return (
      <div className="flex h-full min-h-0 flex-col">
        {/* 40px datum-aligned Full-Stage Star-Map Header */}
        <div className="header-glint flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-line bg-bg-sidebar/45 px-4 py-0.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Sparkles size={13.5} className="shrink-0 text-accent" />
            <span className="truncate text-[13px] font-medium text-fg">
              {t("memory.starmap.title")}
            </span>
            {focusedNode !== null && (
              <Badge tone="accent">{focusedNode.label}</Badge>
            )}
            <span className="text-[11px] text-fg-faint tabular-nums">
              {t("memory.starmap.connections", {
                count: constellation.focusDegree,
              })}
            </span>
            <span className="hidden truncate text-[11px] text-fg-faint xl:inline">
              · {t("memory.starmap.stageHint")}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {cameraModified && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setCamera({ yaw: 0, pitch: 0, zoom: 1 })}
              >
                <RotateCcw size={12} />
                {t("memory.starmap.resetView")}
              </Button>
            )}
            {onExitStage && (
              <Button
                variant="outline"
                size="xs"
                onClick={onExitStage}
                className="aurora-sheath btn-aurora-action px-2.5"
              >
                <BookOpen size={12} />
                {t("memory.starmap.backToDoc")}
              </Button>
            )}
          </div>
        </div>

        <div className="relative min-h-0 flex-1 overflow-hidden">
          {renderAstrolabeSvg()}
          {hoveredNode !== null && (
            <div className="glass-elev aurora-sheath-calm pointer-events-none absolute bottom-4 left-4 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[11.5px] text-fg shadow-card">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: starColorForNode(hoveredNode, isDark) }}
              />
              <span className="font-medium">{hoveredNode.label}</span>
              {hoverKindLabel !== null && (
                <span className="text-[10.5px] text-fg-muted">
                  · {hoverKindLabel}
                </span>
              )}
              <span className="font-mono text-[10px] text-fg-faint">
                {hoveredNode.id}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Frameless sidebar pod mode (`mode === "pod"`) — seamlessly blends into `.chrome-sidebar` star-mist
  return (
    <div
      data-memory-starmap-pod
      className="relative shrink-0 bg-linear-to-b from-transparent via-bg-sunken/15 to-bg-sunken/35 dark:via-black/10 dark:to-black/28"
    >
      {/* Center-fading whisper glint divider instead of a hard full-width box border */}
      <div
        aria-hidden="true"
        className="pointer-events-none mx-3 h-px bg-linear-to-r from-transparent via-line-strong/80 to-transparent"
      />
      <div className="flex h-7.5 items-center justify-between gap-1 px-2.5">
        <button
          type="button"
          onClick={onToggleCollapse}
          title={
            focusedNode !== null
              ? `${focusedNode.label} · ${t("memory.starmap.connections", { count: constellation.focusDegree })}`
              : t("memory.starmap.title")
          }
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-[11px] font-medium text-fg-muted transition-colors hover:text-fg focus-ring"
        >
          <Sparkles size={11} className="shrink-0 text-accent/80" />
          <span className="shrink-0">{t("memory.starmap.title")}</span>
          {focusedNode !== null && (
            <span className="min-w-0 truncate text-[10.5px] font-normal text-fg-faint">
              · {focusedNode.label}
            </span>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          {onExpandStage ? (
            <IconButton
              label={t("memory.starmap.expand")}
              className="h-6 w-6"
              onClick={onExpandStage}
            >
              <Maximize2 size={11.5} />
            </IconButton>
          ) : onExitStage ? (
            <IconButton
              label={t("memory.starmap.backToDoc")}
              className="h-6 w-6 text-accent"
              onClick={onExitStage}
            >
              <Minimize2 size={11.5} />
            </IconButton>
          ) : null}
          {onToggleCollapse && (
            <IconButton
              label={
                collapsed
                  ? t("memory.starmap.expandPod")
                  : t("memory.starmap.collapsePod")
              }
              className="h-6 w-6"
              onClick={onToggleCollapse}
            >
              {collapsed ? (
                <ChevronUp size={12} />
              ) : (
                <ChevronDown size={12} />
              )}
            </IconButton>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="relative h-48 w-full overflow-hidden">
          {renderAstrolabeSvg()}
          {hoveredNode !== null && (
            <div className="glass-elev aurora-sheath-calm pointer-events-none absolute inset-x-2.5 bottom-1.5 flex items-center justify-between gap-1.5 rounded-md border px-2 py-1 text-[10.5px] text-fg">
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor: starColorForNode(hoveredNode, isDark),
                  }}
                />
                <span className="truncate font-medium">{hoveredNode.label}</span>
              </span>
              <span className="shrink-0 font-mono text-[9.5px] text-fg-faint">
                {hoveredNode.hop === 0
                  ? "•"
                  : hoveredNode.hop === 1
                    ? "1-hop"
                    : hoveredNode.hop === 2
                      ? "2-hop"
                      : ""}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Crisp 4-point astronomical diffraction spike path centered at `(cx, cy)`. */
function fourPointSpikePath(
  cx: number,
  cy: number,
  arm: number,
  waist: number,
): string {
  const x = cx;
  const y = cy;
  return [
    `M ${x.toFixed(2)} ${(y - arm).toFixed(2)}`,
    `L ${(x + waist).toFixed(2)} ${(y - waist).toFixed(2)}`,
    `L ${(x + arm).toFixed(2)} ${y.toFixed(2)}`,
    `L ${(x + waist).toFixed(2)} ${(y + waist).toFixed(2)}`,
    `L ${x.toFixed(2)} ${(y + arm).toFixed(2)}`,
    `L ${(x - waist).toFixed(2)} ${(y + waist).toFixed(2)}`,
    `L ${(x - arm).toFixed(2)} ${y.toFixed(2)}`,
    `L ${(x - waist).toFixed(2)} ${(y - waist).toFixed(2)}`,
    "Z",
  ].join(" ");
}

function dustColorForTint(
  tint: AmbientDustStar["tint"],
  isDark: boolean,
): string {
  switch (tint) {
    case "indigo":
      return isDark ? "#a5b4fc" : "#4f46e5";
    case "ice":
      return isDark ? "#bae6fd" : "#0284c7";
    case "warm":
      return isDark ? "#fde68a" : "#b45309";
    default:
      return isDark ? "#cbd5e1" : "#64748b";
  }
}

function starColorForNode(node: CelestialNode, isDark: boolean): string {
  if (node.kind === "active" || node.id === ACTIVE_MEMORY_NODE_ID) {
    return isDark ? "#e0e7ff" : "#4338ca";
  }
  switch (node.kind) {
    case "daily":
      return isDark ? "#f6c467" : "#c27803";
    case "entity":
      return isDark ? "#7dd3fc" : "#0284c7";
    case "concept":
      return isDark ? "#a5b4fc" : "#4f46e5";
    case "fact":
      return isDark ? "#5eead4" : "#0d9488";
    case "note":
      return isDark ? "#cbd5e1" : "#475569";
    default:
      return isDark ? "#94a3b8" : "#64748b";
  }
}
