// @vitest-environment jsdom
import { t } from "../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useConnectionStore } from "../../store/connectionStore";
import { useInspectorStore } from "../../store/inspectorStore";
import type { InspectorEntry } from "../../components/inspector";
import { TopBar } from "../../components/shell/TopBar";
import {
  errorResponse,
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  resetAppStores,
  wireConnectedStores,
} from "../../app/testing";
import { openContextDrawer } from "./entries";
import { ContextOverviewPanel } from "./OverviewPanel";
import { BackgroundPanel } from "./BackgroundPanel";

import overviewFixture from "../../../test/fixtures/contracts/context-overview.json";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let epoch: number;

const TURN_ID = "contract-turn";

beforeEach(() => {
  resetAppStores();
  useInspectorStore.setState({ entries: [] });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  endpoint = new FakeEndpoint();
  epoch = wireConnectedStores(
    endpoint,
    makeStatus({ activity: "user_turn", activeTurnId: TURN_ID }),
  ).epoch;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetAppStores();
  useInspectorStore.setState({ entries: [] });
});

/** Drain the fetch → setState microtask chains of panel reads. */
async function flush(rounds = 10) {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {});
  }
}

function entries(): InspectorEntry[] {
  return useInspectorStore.getState().entries;
}

function topEntry(): InspectorEntry {
  const list = entries();
  const top = list[list.length - 1];
  if (top === undefined) throw new Error("inspector stack is empty");
  return top;
}

function renderTop() {
  const entry = topEntry();
  act(() => {
    root.render(<>{entry.render()}</>);
  });
}

function serveOverview() {
  endpoint.get(`/v2/requests/${TURN_ID}/context`, () =>
    jsonResponse(structuredClone(overviewFixture)),
  );
}

async function openOverview() {
  serveOverview();
  act(() => openContextDrawer(epoch));
  renderTop();
  await flush();
  expect(container.textContent).toMatch(/背景|Background/);
}

function clickText(text: string) {
  const target = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.includes(text),
  );
  if (target === undefined) throw new Error(`button "${text}" not found`);
  act(() => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function segmentRequests() {
  return endpoint.requests.filter((request) =>
    new URL(request.url).pathname.includes("/context/segments/"),
  );
}

describe("openContextDrawer", () => {
  it("retains already read Reflection background after completion without a Session fallback", async () => {
    endpoint.get(`/v2/requests/${TURN_ID}/context/background`, () => jsonResponse({
      source: "context", snapshot_available: true, continuation: null, items: [{
        owner: "home", ref: "home:top/skills/review", title: "Review skill", source: "phase1", content: "Review these changes carefully.",
      }],
    }));
    act(() => root.render(<BackgroundPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29" active committed={false} reflection owner="home" />));
    await flush();
    expect(container.textContent).toContain("Review these changes carefully.");
    act(() => root.render(<BackgroundPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29" active={false} committed={false} reflection owner="home" />));
    await flush();
    expect(container.textContent).toContain(t("chat.reflection.ended"));
    expect(container.textContent).toContain("Review these changes carefully.");
    expect(endpoint.calls(`/v2/session/turns/${TURN_ID}/background`)).toHaveLength(0);
  });

  it("keeps Session map available while installed Context tabs are empty", async () => {
    useConnectionStore
      .getState()
      .applyStatus(epoch, makeStatus({ activity: "idle", activeTurnId: null }));

    act(() => openContextDrawer(epoch));
    expect(entries()).toHaveLength(1);
    expect(topEntry().key).toBe("context:overview:null");

    renderTop();
    await flush();
    expect(container.textContent).toContain(t("context.tab.session"));
    clickText(t("context.tab.current"));
    expect(container.textContent).toContain(t("context.noActiveContext"));
    // No cached context of a previous turn is read.
    expect(endpoint.calls(`/v2/requests/${TURN_ID}/context`)).toHaveLength(0);

  });

  it("opens the overview of the active turn, grouped by the three slots", async () => {
    await openOverview();

    expect(topEntry().key).toBe(`context:overview:${TURN_ID}`);
    for (const label of [t("context.slot.trace"), t("context.slot.working")]) {
      expect(container.textContent).toContain(label);
    }
    expect(container.textContent).toMatch(/背景|Background/);
    for (const id of [
      "identity",
      "session",
      "home",
      "memory",
      "trace",
      "plan",
      "workspace",
    ]) {
      expect(container.textContent).toContain(id);
    }
    // Window telemetry reports estimated tokens, compaction summary and character counts.
    expect(container.textContent).toContain("3.7k");
    expect(container.textContent).toContain("32.8k");
    expect(container.textContent).toContain("1 dir collapsed");
    expect(container.textContent).toContain(t("context.characterUsage", { count: "11,317" }));
    expect(container.textContent).toContain(t("context.baselinePlus", { tokens: "2.5k" }));
    // Heap rows summarize installed/available.
    expect(container.textContent).toContain(t("context.heapStatus", { installed: 7, available: 3 }));
    // Only the overview was fetched — segment bodies wait for selection.
    expect(endpoint.calls(`/v2/requests/${TURN_ID}/context`)).toHaveLength(1);
    expect(segmentRequests()).toHaveLength(0);
  });

  it("marks the overview refreshable on context install; refresh re-reads it", async () => {
    await openOverview();
    expect(container.textContent).not.toContain(t("context.changed"));

    // An unrelated status re-read is not a context change.
    act(() => {
      useConnectionStore
        .getState()
        .applyStatus(
          epoch,
          makeStatus({ activity: "user_turn", activeTurnId: TURN_ID }),
        );
    });
    expect(container.textContent).not.toContain(t("context.changed"));

    act(() => {
      useConnectionStore.getState().noteContextInstalled();
    });
    expect(container.textContent).toContain(t("context.changed"));

    clickText("刷新");
    await flush();
    expect(endpoint.calls(`/v2/requests/${TURN_ID}/context`)).toHaveLength(2);
    expect(container.textContent).not.toContain(t("context.changed"));
    expect(container.textContent).toContain("identity");
  });

  it("keeps the captured view with a closed banner after the turn ends", async () => {
    await openOverview();

    act(() => {
      useConnectionStore
        .getState()
        .applyStatus(epoch, makeStatus({ activity: "idle", activeTurnId: null }));
    });
    expect(container.textContent).toContain(t("context.ended"));
    // Already-read content stays on screen.
    expect(container.textContent).toContain("identity");
    // No new turn is active: the action routes into the day history.
    clickText(t("context.browseHistory"));
    expect(topEntry().key).toBe("history:days");
  });

  it("offers the now-active turn's context when another turn took over", async () => {
    await openOverview();
    act(() => {
      useConnectionStore
        .getState()
        .applyStatus(
          epoch,
          makeStatus({ activity: "user_turn", activeTurnId: "turn_2" }),
        );
    });
    expect(container.textContent).toContain(t("context.ended"));
    clickText(t("context.openCurrent"));
    expect(topEntry().key).toBe("context:overview:turn_2");
  });

  it("shows the closed empty state when the context answers 409", async () => {
    endpoint.get(`/v2/requests/${TURN_ID}/context`, () =>
      errorResponse(409, "context.unavailable"),
    );
    act(() => openContextDrawer(epoch));
    renderTop();
    await flush();
    expect(container.textContent).toContain(t("context.turnSContextClosed"));
  });

  it("pushes the selected segment and reads its body only then", async () => {
    endpoint.get(`/v2/requests/${TURN_ID}/context/segments/home`, () =>
      jsonResponse({ turn_id: TURN_ID, segment_id: "home", messages: [] }),
    );
    await openOverview();

    clickText("home");
    expect(entries()).toHaveLength(2);
    expect(topEntry().key).toContain(`context:segment:${TURN_ID}:home:`);
    // Nothing fetched yet: the panel mounts with the entry.
    expect(segmentRequests()).toHaveLength(0);

    renderTop();
    await flush();
    expect(segmentRequests()).toHaveLength(1);
    expect(container.textContent).toContain(t("context.installedBody"));
  });
});

describe("ContextOverviewPanel direct", () => {
  it("surfaces a plain error with retry on non-409 failures", async () => {
    endpoint.get(`/v2/requests/${TURN_ID}/context`, () =>
      errorResponse(503, "service.unavailable"),
    );
    act(() => {
      root.render(<ContextOverviewPanel epoch={epoch} turnId={TURN_ID} />);
    });
    await flush();
    expect(container.textContent).toContain("test failure");
    expect(container.textContent).toContain(t("common.retry"));

    serveOverview();
    clickText("重试");
    await flush();
    expect(container.textContent).toMatch(/背景|Background/);
  });
});

describe("TopBar integration", () => {
  it("disables the Context button while disconnected", () => {
    useConnectionStore.getState().reset();
    act(() => {
      root.render(<TopBar />);
    });
    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.getAttribute("aria-label") === "语境",
    );
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(true);
  });

  it("opens the context drawer from the TopBar button", () => {
    serveOverview();
    act(() => {
      root.render(<TopBar />);
    });
    const button = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.getAttribute("aria-label") === "语境",
    )!;
    expect(button.disabled).toBe(false);
    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(topEntry().key).toBe(`context:overview:${TURN_ID}`);
  });

  it("never calls the stream's first attach a reconnect", () => {
    // Fresh handshake done, the event stream is still attaching.
    useConnectionStore.getState().setEventsPhase("connecting");
    act(() => {
      root.render(<TopBar />);
    });
    expect(container.textContent).toContain(t("connection.connecting"));
    expect(container.textContent).not.toContain(t("connection.reconnecting"));

    // A dropped live stream is the real reconnect.
    act(() => {
      useConnectionStore.getState().setEventsPhase("reconnecting");
    });
    expect(container.textContent).toContain(t("connection.reconnecting"));

    // Live again: no indicator at all.
    act(() => {
      useConnectionStore.getState().setEventsPhase("live");
    });
    expect(container.textContent).not.toContain(t("connection.connecting"));
    expect(container.textContent).not.toContain(t("connection.reconnecting"));
  });
});
