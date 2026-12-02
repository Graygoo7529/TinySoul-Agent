// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeInteraction, resetAppStores } from "../../../app/testing";
import { t } from "../../../i18n";
import { useInspectorStore } from "../../../store/inspectorStore";
import { ChatOutlineRail } from "./ChatOutlineRail";
import {
  buildOutlineTurnItem,
  computeBoundedOutlineWindow,
  MAX_OUTLINE_TURNS,
  stripMarkdownPreview,
  type OutlineTurnItem,
} from "./outlineModel";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function makeItems(count: number): OutlineTurnItem[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    return buildOutlineTurnItem({
      turnId: `2026-11-30/${num}`,
      ordinal: num,
      items: [
        makeInteraction({
          id: `in-${num}`,
          role: "user.input",
          text: `Prompt #${num}: **Design** context window`,
        }),
        makeInteraction({
          id: `out-${num}`,
          role: "agent.output",
          text: `Answer #${num}: Resolved segment budget allocation.`,
        }),
      ],
      status: "answered",
      result: null,
      isLive: false,
      hasPendingQuestion: false,
    });
  });
}

beforeEach(() => {
  resetAppStores();
  useInspectorStore.getState().close();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetAppStores();
  useInspectorStore.getState().close();
});

describe("outlineModel", () => {
  it("strips markdown decorations cleanly while preserving snake_case identifiers", () => {
    expect(
      stripMarkdownPreview("### Title\nCheck [spec](docs/design.md), `opt_b`, and max_window_tokens!"),
    ).toBe("Title Check spec, opt_b, and max_window_tokens!");
  });

  it("keeps at most 10 visible turns and freezes window start while locked", () => {
    // Default tail window for 15 turns -> [5, 15)
    const initial = computeBoundedOutlineWindow(15, 14, 5, false);
    expect(initial).toEqual({
      start: 5,
      end: 15,
      hiddenAbove: 5,
      hiddenBelow: 0,
    });

    // Scrolling up to turn index 2 shifts window when unlocked -> [0, 10)
    const shifted = computeBoundedOutlineWindow(15, 2, initial.start, false);
    expect(shifted.start).toBe(0);
    expect(shifted.end).toBe(MAX_OUTLINE_TURNS);

    // While pointer is inside the rail (`locked = true`), even if activeIndex moves to 14, start stays locked at 0
    const locked = computeBoundedOutlineWindow(15, 14, shifted.start, true);
    expect(locked.start).toBe(0);
    expect(locked.end).toBe(MAX_OUTLINE_TURNS);
  });
});

describe("ChatOutlineRail", () => {
  it("stays hidden when fewer than 2 turns exist", () => {
    act(() => {
      root.render(
        <ChatOutlineRail
          epoch={1}
          day="2026-11-30"
          activeDayView
          items={makeItems(1)}
          activeTurnId="2026-11-30/1"
          pinned
          urgentBottom={false}
          onSelectTurn={() => {}}
          onJumpLatest={() => {}}
        />,
      );
    });
    expect(container.querySelector('[data-testid="chat-outline-rail"]')).toBeNull();
  });

  it("caps ticks at 10, opens day history from top slot, jumps to latest from bottom slot, and renders dual-section preview", () => {
    const onSelect = vi.fn();
    const onLatest = vi.fn();
    const items = makeItems(14);

    act(() => {
      root.render(
        <ChatOutlineRail
          epoch={1}
          day="2026-11-30"
          activeDayView
          items={items}
          activeTurnId="2026-11-30/12"
          pinned={false}
          urgentBottom
          onSelectTurn={onSelect}
          onJumpLatest={onLatest}
        />,
      );
    });

    const ticks = container.querySelectorAll("[data-outline-turn]");
    expect(ticks).toHaveLength(10);
    expect(ticks[0]?.getAttribute("data-outline-turn")).toBe("2026-11-30/5");
    expect(ticks[9]?.getAttribute("data-outline-turn")).toBe("2026-11-30/14");

    // Hovering a tick surfaces the dual-section prompt + answer preview card
    act(() => {
      ticks[2]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const preview = container.querySelector('[data-testid="chat-outline-preview"]');
    expect(preview?.textContent).toContain("#7");
    expect(preview?.textContent).toContain("Prompt #7: Design context window");
    expect(preview?.textContent).toContain("Answer #7: Resolved segment budget allocation.");

    // Clicking a tick selects that turn
    act(() => {
      (ticks[2] as HTMLButtonElement).click();
    });
    expect(onSelect).toHaveBeenCalledWith("2026-11-30/7");

    // Top, middle, and bottom elements all use unified horizontal ticks (no jarring icons)
    const rail = container.querySelector('[data-testid="chat-outline-rail"]')!;
    expect(rail.querySelectorAll("svg")).toHaveLength(0);
    expect(rail.querySelectorAll(".chat-outline-tick")).toHaveLength(12);

    // Top cap opens Today's conversation history drawer with DayList underneath
    const topCap = container.querySelector(
      '[data-testid="chat-outline-history"]',
    ) as HTMLButtonElement;
    expect(topCap.getAttribute("data-hidden-above")).toBe("4");
    act(() => {
      topCap.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(
      container.querySelector('[data-testid="chat-outline-preview"]')?.textContent,
    ).toContain(t("chat.outline.hiddenAbove", { count: 4 }));
    act(() => {
      topCap.click();
    });
    const stack = useInspectorStore.getState().entries;
    expect(stack).toHaveLength(2);
    expect(stack[0]?.key).toBe("history:days");
    expect(stack[1]?.key).toBe("history:day:2026-11-30");

    // Bottom cap jumps back to latest message
    const bottomCap = container.querySelector(
      '[data-testid="chat-outline-latest"]',
    ) as HTMLButtonElement;
    expect(bottomCap.getAttribute("aria-label")).toBe(t("chat.outline.jumpLatest"));
    act(() => {
      bottomCap.click();
    });
    expect(onLatest).toHaveBeenCalledTimes(1);
  });
});
