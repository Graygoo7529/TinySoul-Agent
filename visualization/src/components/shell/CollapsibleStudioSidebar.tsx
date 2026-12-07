import type { ReactElement, ReactNode } from "react";

import { useAppStore, type StudioSidebarTab } from "../../store/appStore";
import { useUiPrefs } from "../../store/uiPrefsStore";

/**
 * Shared clipping wrapper for the 2-column knowledge studio sidebars
 * (`workspace`, `home`, `memory`).
 *
 * Animates only the outer clipping container's width (`w-68` <-> `w-0`) while
 * keeping the inner `<aside className="chrome-sidebar w-68">` at its natural
 * width with a subtle horizontal parallax glide so tabs, file trees, and the
 * 3D Memory Star-Map never reflow or wrap mid-transition.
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

  return (
    <div
      data-studio-sidebar={tab}
      data-collapsed={collapsed ? "true" : "false"}
      aria-hidden={collapsed || undefined}
      inert={collapsed || undefined}
      className={`h-full shrink-0 overflow-hidden ${
        collapsed ? "w-0" : "w-68"
      } ${
        reducedMotion
          ? ""
          : "transition-[width] duration-240 ease-[cubic-bezier(0.22,1,0.36,1)]"
      }`}
    >
      <div
        className={`h-full w-68 ${
          collapsed
            ? "pointer-events-none -translate-x-4 opacity-0"
            : "translate-x-0 opacity-100"
        } ${
          reducedMotion
            ? ""
            : "transition-[transform,opacity] duration-240 ease-[cubic-bezier(0.22,1,0.36,1)]"
        }`}
      >
        {children}
      </div>
    </div>
  );
}
