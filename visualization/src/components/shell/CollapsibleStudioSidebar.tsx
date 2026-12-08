import { useEffect, useState, type ReactElement, type ReactNode } from "react";

import { useAppStore, type StudioSidebarTab } from "../../store/appStore";
import { useUiPrefs } from "../../store/uiPrefsStore";

/**
 * Shared clipping wrapper for the 2-column knowledge studio sidebars
 * (`workspace`, `home`, `memory`).
 *
 * - In-page toggle: animates only the outer clipping container's width
 *   (`w-68` <-> `w-0`) while keeping the inner `<aside className="chrome-sidebar w-68">`
 *   at its fixed width with a subtle horizontal parallax glide so tabs, file
 *   trees, and the 3D Memory Star-Map never reflow or wrap mid-transition.
 * - Cross-page reveal: when switching from a collapsed studio page into another
 *   studio page (which defaults to expanded), starts at `w-0` on frame 0 and
 *   glides open to `w-68` on the next animation frame.
 * - Expanded-to-expanded switch: keeps the `272px` architectural bezel fixed
 *   without collapsing/re-expanding, applying a gentle opacity settle instead.
 */
export function CollapsibleStudioSidebar({
  tab,
  children,
}: {
  tab: StudioSidebarTab;
  children: ReactNode;
}): ReactElement {
  const collapsed = useAppStore((s) => s.sidebarCollapsed[tab]);
  const { reducedMotion } = useUiPrefs();
  const [mountedFrom] = useState(() => {
    const s = useAppStore.getState();
    return {
      reveal: s.sidebarRevealOnEnter,
      seq: s.studioTransitionSeq,
    };
  });
  const [revealing, setRevealing] = useState(
    () => mountedFrom.reveal && !reducedMotion && !collapsed,
  );

  useEffect(() => {
    if (!revealing) return;
    const frame = window.requestAnimationFrame(() => {
      setRevealing(false);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [revealing]);

  const visuallyCollapsed = collapsed || revealing;
  const gentleCrossEnter =
    !mountedFrom.reveal && mountedFrom.seq > 0 && !reducedMotion && !collapsed;

  return (
    <div
      data-studio-sidebar={tab}
      data-collapsed={collapsed ? "true" : "false"}
      aria-hidden={collapsed || undefined}
      inert={collapsed || undefined}
      className={`h-full shrink-0 overflow-hidden ${
        visuallyCollapsed ? "w-0" : "w-68"
      } ${
        reducedMotion
          ? ""
          : "transition-[width] duration-240 ease-[cubic-bezier(0.22,1,0.36,1)]"
      }`}
    >
      <div
        className={`h-full w-68 ${
          visuallyCollapsed
            ? "pointer-events-none -translate-x-4 opacity-0"
            : "translate-x-0 opacity-100"
        } ${
          reducedMotion
            ? ""
            : "transition-[transform,opacity] duration-240 ease-[cubic-bezier(0.22,1,0.36,1)]"
        } ${gentleCrossEnter ? "animate-studio-enter" : ""}`}
      >
        {children}
      </div>
    </div>
  );
}
