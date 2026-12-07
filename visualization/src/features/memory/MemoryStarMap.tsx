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
  buildCelestialConstellation,
  easeCelestial,
  fitStarLabel,
  interpolateCelestialPositions,
  projectCelestialPoint,
  type ActiveMemoryGraphAnchor,
  type CelestialNode,
  type ProjectedStar,
  type Vec3,
} from "./constellationModel";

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

  const maxNodes = mode === "stage" ? 64 : 28;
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

  // Live 3D unit-sphere positions driven by celestial rotation when `constellation` changes.
  const livePositionsRef = useRef<Map<string, Vec3>>(new Map());
  const [positions, setPositions] = useState<Map<string, Vec3>>(() => {
    const initial = new Map<string, Vec3>();
    for (const node of constellation.nodes) {
      initial.set(node.id, node.targetPos);
    }
    return initial;
  });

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
      livePositionsRef.current = interpolated;
      setPositions(interpolated);
      if (rawT < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, [constellation, motionEnabled]);

  // Interactive camera rotation & zoom (primarily for full-stage mode; subtle reset on focus change in pod)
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
      // Delay clearing `moved` by a macrotask only when a drag occurred so click handlers suppress drag-clicks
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
      zoom: Math.max(0.65, Math.min(2.25, prev.zoom * factor)),
    }));
  };

  const svgW = mode === "stage" ? 920 : 272;
  const svgH = mode === "stage" ? 620 : 196;
  const centerX = svgW / 2;
  const centerY = svgH / 2 + (mode === "pod" ? 2 : 4);
  const globeRadius = mode === "stage" ? 186 : 64;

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

  // Limit permanent 1-hop labels in compact pod mode to top 6 closest/highest-degree neighbors
  const visibleLabelIds = useMemo(() => {
    const set = new Set<string>();
    if (constellation.focusId !== null) set.add(constellation.focusId);
    const hop1 = constellation.nodes
      .filter((n) => n.hop === 1)
      .sort((a, b) => {
        const da = projectedById.get(a.id)?.depth ?? 0;
        const db = projectedById.get(b.id)?.depth ?? 0;
        return db - da;
      });
    const cap = mode === "stage" ? 22 : 6;
    for (const node of hop1.slice(0, cap)) {
      set.add(node.id);
    }
    if (mode === "stage") {
      const hop2 = constellation.nodes
        .filter((n) => n.hop === 2)
        .filter((n) => (projectedById.get(n.id)?.depth ?? 0) > 0.54)
        .slice(0, 12);
      for (const node of hop2) set.add(node.id);
    }
    return set;
  }, [constellation.focusId, constellation.nodes, projectedById, mode]);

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

    const ringStroke = isDark
      ? "rgba(186, 198, 228, 0.085)"
      : "rgba(30, 41, 59, 0.08)";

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
          <radialGradient id={`star-core-glow-${mode}`} cx="50%" cy="50%" r="50%">
            <stop
              offset="0%"
              stopColor={isDark ? "#a5b4fc" : "#6366f1"}
              stopOpacity={isDark ? "0.26" : "0.14"}
            />
            <stop
              offset="60%"
              stopColor={isDark ? "#6366f1" : "#6366f1"}
              stopOpacity={isDark ? "0.06" : "0.03"}
            />
            <stop offset="100%" stopColor="transparent" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Subtle celestial astrolabe orbit rings */}
        <circle
          cx={centerX}
          cy={centerY}
          r={globeRadius * 1.12 * camera.zoom}
          fill={`url(#star-core-glow-${mode})`}
          pointerEvents="none"
        />
        <circle
          cx={centerX}
          cy={centerY}
          r={globeRadius * 0.56 * camera.zoom}
          fill="none"
          stroke={ringStroke}
          strokeWidth={0.9}
          strokeDasharray="2.5 4.5"
          pointerEvents="none"
        />
        <circle
          cx={centerX}
          cy={centerY}
          r={globeRadius * 1.02 * camera.zoom}
          fill="none"
          stroke={ringStroke}
          strokeWidth={0.85}
          pointerEvents="none"
        />

        {/* Geodesic constellation filaments */}
        <g pointerEvents="none">
          {constellation.edges.map((edge) => {
            const pA = projectedById.get(edge.source);
            const pB = projectedById.get(edge.target);
            if (!pA || !pB) return null;
            const avgDepth = (pA.depth + pB.depth) * 0.5;
            const isHoveredEdge =
              hoveredId !== null &&
              (edge.source === hoveredId || edge.target === hoveredId);

            // Slight spherical arc toward/away from center so chords read as celestial arcs
            const midX = (pA.x + pB.x) * 0.5;
            const midY = (pA.y + pB.y) * 0.5;
            const bend = 0.08;
            const ctrlX = midX + (midX - centerX) * bend;
            const ctrlY = midY + (midY - centerY) * bend;
            const d = `M ${pA.x.toFixed(1)} ${pA.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${pB.x.toFixed(1)} ${pB.y.toFixed(1)}`;

            let stroke: string;
            let opacity: number;
            let width: number;

            if (isHoveredEdge) {
              stroke = isDark ? "#c7d2fe" : "#4f46e5";
              opacity = 0.88;
              width = mode === "stage" ? 1.65 : 1.35;
            } else if (edge.tier === "primary") {
              stroke =
                edge.focusRelation === "incoming"
                  ? isDark
                    ? "#93c5fd"
                    : "#2563eb"
                  : isDark
                    ? "#a5b4fc"
                    : "#4f46e5";
              opacity = (0.28 + avgDepth * 0.42) * (hoveredId ? 0.55 : 1);
              width = mode === "stage" ? 1.25 : 1.05;
            } else if (edge.tier === "secondary") {
              stroke = isDark ? "#94a3b8" : "#64748b";
              opacity = (0.1 + avgDepth * 0.24) * (hoveredId ? 0.45 : 1);
              width = 0.85;
            } else {
              stroke = isDark ? "#64748b" : "#94a3b8";
              opacity = 0.06 + avgDepth * 0.12;
              width = 0.7;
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

        {/* Star nodes sorted back-to-front */}
        {depthSortedNodes.map((node) => {
          const proj = projectedById.get(node.id);
          if (!proj) return null;
          const isFocus = node.id === constellation.focusId;
          const isHovered = node.id === hoveredId;
          const color = starColorForNode(node, isDark);

          const baseR = isFocus
            ? mode === "stage"
              ? 6.4
              : 4.8
            : node.hop === 1
              ? mode === "stage"
                ? 4.2
                : 3.1
              : node.hop === 2
                ? mode === "stage"
                  ? 3.1
                  : 2.2
                : mode === "stage"
                  ? 2.3
                  : 1.65;

          const r =
            baseR *
            (0.68 + 0.48 * Math.pow(proj.depth, 1.15)) *
            (isHovered ? 1.22 : 1);

          const alpha = isFocus
            ? 1
            : isHovered
              ? 0.98
              : Math.max(0.16, 0.16 + 0.84 * Math.pow(proj.depth, 1.45));

          const showLabel =
            isFocus || isHovered || visibleLabelIds.has(node.id);
          const dx = proj.x - centerX;
          const dy = proj.y - centerY;
          const radialSide: "left" | "right" | "center" = isFocus
            ? "center"
            : dx < -16
              ? "left"
              : dx > 16
                ? "right"
                : "center";
          const labelX =
            radialSide === "left"
              ? proj.x - r - 4.5
              : radialSide === "right"
                ? proj.x + r + 4.5
                : proj.x;
          const labelY = isFocus
            ? proj.y + r + (mode === "stage" ? 15 : 12.5)
            : radialSide !== "center"
              ? proj.y + 3.2
              : dy < 0
                ? proj.y - r - 5
                : proj.y + r + 11;
          const labelAnchor =
            radialSide === "left"
              ? "end"
              : radialSide === "right"
                ? "start"
                : "middle";

          const maxChars =
            mode === "stage" ? (isFocus ? 26 : 18) : isFocus ? 15 : 10;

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
              {/* Generous invisible pointer hit target */}
              <circle
                cx={proj.x}
                cy={proj.y}
                r={Math.max(10, r + 6)}
                fill="transparent"
              />

              {/* Soft outer corona halo */}
              {(isFocus || node.hop <= 1 || isHovered) && (
                <circle
                  cx={proj.x}
                  cy={proj.y}
                  r={r * (isFocus ? 2.85 : isHovered ? 2.5 : 2.05)}
                  fill={color}
                  fillOpacity={
                    (isFocus ? 0.22 : isHovered ? 0.2 : 0.12) * alpha
                  }
                />
              )}

              {/* Focus astrolabe reticle ring */}
              {isFocus && (
                <circle
                  cx={proj.x}
                  cy={proj.y}
                  r={r * 1.9}
                  fill="none"
                  stroke={color}
                  strokeOpacity={isDark ? 0.55 : 0.45}
                  strokeWidth={1}
                />
              )}

              {/* Star gem core */}
              <circle
                cx={proj.x}
                cy={proj.y}
                r={r}
                fill={color}
                fillOpacity={alpha}
              />

              {/* Specular hot-white pinpoint inside foreground stars */}
              {(isFocus || proj.depth > 0.58) && (
                <circle
                  cx={proj.x}
                  cy={proj.y}
                  r={Math.max(0.8, r * 0.42)}
                  fill="#ffffff"
                  fillOpacity={(isDark ? 0.85 : 0.7) * alpha}
                />
              )}

              {/* Depth-of-field star label (radially anchored outward to avoid center overlap) */}
              {showLabel && (
                <text
                  x={labelX}
                  y={labelY}
                  textAnchor={labelAnchor}
                  fontSize={
                    mode === "stage"
                      ? isFocus
                        ? 12.5
                        : 11
                      : isFocus
                        ? 10.5
                        : 9.5
                  }
                  fontWeight={isFocus || isHovered ? 600 : 450}
                  style={{
                    fill: isFocus || isHovered ? "var(--fg)" : "var(--fg-muted)",
                    fillOpacity: isFocus || isHovered ? 0.96 : Math.min(0.86, alpha),
                    paintOrder: "stroke",
                    stroke: isDark
                      ? "rgba(8, 10, 14, 0.88)"
                      : "rgba(250, 249, 245, 0.92)",
                    strokeWidth: mode === "stage" ? 3.2 : 2.6,
                    strokeLinejoin: "round",
                  }}
                >
                  {fitStarLabel(node.label, maxChars)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    );
  };

  if (mode === "stage") {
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
            <div className="glass-elev pointer-events-none absolute bottom-4 left-4 flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-[11.5px] text-fg shadow-card">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: starColorForNode(hoveredNode, isDark) }}
              />
              <span className="font-medium">{hoveredNode.label}</span>
              <span className="font-mono text-[10.5px] text-fg-faint">
                {hoveredNode.id}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Compact sidebar pod mode (`mode === "pod"`)
  return (
    <div
      data-memory-starmap-pod
      className="shrink-0 border-t border-line/85 bg-bg-sunken/35 dark:bg-black/20"
    >
      <div className="flex h-7.5 items-center justify-between gap-1 px-2.5">
        <button
          type="button"
          onClick={onToggleCollapse}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-[11px] font-medium text-fg-muted transition-colors hover:text-fg focus-ring"
        >
          <Sparkles size={11.5} className="shrink-0 text-accent/85" />
          <span className="truncate">{t("memory.starmap.title")}</span>
          {constellation.nodes.length > 0 && (
            <span className="shrink-0 font-mono text-[10px] text-fg-faint tabular-nums">
              ·{" "}
              {t("memory.starmap.connections", {
                count: constellation.focusDegree,
              })}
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
        <div className="relative h-49 w-full overflow-hidden">
          {renderAstrolabeSvg()}
          {hoveredNode !== null && hoveredNode.id !== constellation.focusId && (
            <div className="glass-elev pointer-events-none absolute inset-x-2 bottom-1.5 flex items-center justify-between gap-1.5 rounded-md border border-line/80 px-2 py-1 text-[10.5px] text-fg">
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
                {hoveredNode.hop === 1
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
