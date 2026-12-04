// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NavRail } from "../shell/NavRail";
import { PresetMatchBadge } from "../../features/settings/presets/PresetChanges";
import { StatusPill } from "./Badge";
import { TinySoulBot } from "./TinySoulBot";
import { prismForId } from "../../utils/hue";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { useTurnStore } from "../../store/turnStore";
import { presentationStore } from "../../features/chat/presentationStore";
import {
  FakeEndpoint,
  makeStatus,
  resetAppStores,
  runningSnapshot,
  wireConnectedStores,
} from "../../app/testing";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  resetAppStores();
  presentationStore.getState().reset();
  useAppStore.setState({ activeTab: "settings", toasts: [] });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetAppStores();
  presentationStore.getState().reset();
  vi.useRealTimers();
});

describe("TinySoulBot & NavRailMascot", () => {
  it("renders monochrome avatar and dimensional chat modes cleanly", () => {
    act(() => {
      root.render(
        <div>
          <TinySoulBot mode="avatar" size={16} />
          <TinySoulBot mode="chat" size={21} active={true} />
        </div>,
      );
    });
    const avatar = container.querySelector('svg[data-tinysoul-bot="avatar"]');
    expect(avatar).not.toBeNull();
    expect(avatar?.querySelector("defs")).toBeNull();
    const chat = container.querySelector('svg[data-tinysoul-bot="chat"]');
    expect(chat).not.toBeNull();
    expect(chat?.getAttribute("data-active")).toBe("true");
    expect(chat?.querySelector(".soul-bot-screen")).not.toBeNull();
  });

  it("reflects live runtime moods and cycles click Easter-egg reactions without switching tabs", () => {
    const endpoint = new FakeEndpoint();
    const { epoch } = wireConnectedStores(endpoint, makeStatus());

    act(() => {
      root.render(<NavRail />);
    });

    const trigger = container.querySelector('[data-testid="nav-rail-mascot"]') as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    expect(trigger.className).not.toContain("aurora-sheath-calm");
    const mascot = () => trigger.querySelector('svg[data-tinysoul-bot="mascot"]')!;
    expect(mascot().getAttribute("data-mood")).toBe("idle");

    // Active turn in thinking phase -> executing phase3 -> waiting on question -> offline
    act(() => {
      useConnectionStore
        .getState()
        .applyStatus(epoch, makeStatus({ activity: "user_turn", activeTurnId: "turn-1" }));
      useTurnStore.getState().openRequest("turn-1", null);
      useTurnStore.getState().applySnapshot(runningSnapshot("turn-1"));
    });
    expect(mascot().getAttribute("data-mood")).toBe("thinking");

    act(() => {
      presentationStore.getState().createBuffer("turn-1");
      presentationStore.getState().addEvent({
        sequence: 1,
        name: "loop.phase.started",
        level: "normal",
        source: "kernel",
        scope: [
          { level: "turn", name: "turn-1" },
          { level: "cycle", name: "cycle-1" },
          { level: "phase", name: "phase3" },
        ],
        message: "phase3",
        created_at: 1,
        payload: { phase: "phase3" },
      });
    });
    expect(mascot().getAttribute("data-mood")).toBe("executing");

    act(() => {
      useTurnStore.getState().applySnapshot({
        ...runningSnapshot("turn-1"),
        state: "waiting",
        wait_reason: "user",
        question: {
          question_id: "q-1",
          details: "",
          question: "Pick?",
          text: "Pick?",
          options: [],
          allow_other: true,
          timeout_seconds: null,
        },
      });
    });
    expect(mascot().getAttribute("data-mood")).toBe("waiting");

    // Clicking cycles reactions (`happy` -> `wink` -> `sparkle`) without changing activeTab
    expect(useAppStore.getState().activeTab).toBe("settings");
    act(() => trigger.click());
    expect(useAppStore.getState().activeTab).toBe("settings");
    expect(mascot().getAttribute("data-reaction")).toBe("happy");

    act(() => trigger.click());
    expect(mascot().getAttribute("data-reaction")).toBe("wink");

    act(() => trigger.click());
    expect(mascot().getAttribute("data-reaction")).toBe("sparkle");

    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(mascot().getAttribute("data-reaction")).toBeNull();

    act(() => {
      useConnectionStore.getState().setUnreachable(true);
    });
    expect(mascot().getAttribute("data-mood")).toBe("offline");
  });
});

describe("PresetMatchBadge, StatusPill & Prism palette", () => {
  it("distinguishes primary aurora active capsule, status pills, and family prism colors", () => {
    act(() => {
      root.render(
        <div>
          <PresetMatchBadge isPrimaryMatch={true} />
          <PresetMatchBadge isPrimaryMatch={false} />
          <StatusPill variant="ready">Ready</StatusPill>
          <StatusPill variant="inactive">Readonly</StatusPill>
        </div>,
      );
    });
    const spans = container.querySelectorAll(":scope > div > span");
    expect(spans).toHaveLength(4);
    expect(spans[0]!.className).toContain("aurora-sheath-calm");
    expect(spans[1]!.className).not.toContain("aurora-sheath-calm");
    expect(spans[2]!.querySelector(".bg-success")).not.toBeNull();
    expect(spans[3]!.querySelector(".bg-success")).toBeNull();
    expect(prismForId("Claude").dot).not.toBe(prismForId("DeepSeek").dot);
    expect(prismForId("Gemini").dot).not.toBe(prismForId("GPT").dot);
  });
});
