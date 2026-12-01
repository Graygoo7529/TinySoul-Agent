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

function serveSessionOverview(state: "active" | "final" = "active", turnId = TURN_ID) {
  endpoint.get("/v2/context/session", () =>
    jsonResponse({
      ...structuredClone(overviewFixture),
      available: true,
      state,
      turn_id: turnId,
      captured_at: `2026-11-30T10:00:0${endpoint.calls("/v2/context/session").length}+00:00`,
    }),
  );
}

function serveEmptySessionOverview() {
  endpoint.get("/v2/context/session", () =>
    jsonResponse({
      available: false,
      state: "empty",
      generation_id: "gen_1",
      scenario: "user",
      day: "2026-09-29",
    }),
  );
}

function serveRequestOverview(turnId = TURN_ID) {
  endpoint.get(`/v2/requests/${turnId}/context`, () =>
    jsonResponse(structuredClone(overviewFixture)),
  );
}

async function openOverview(state: "active" | "final" = "active") {
  serveSessionOverview(state);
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
    new URL(request.url).pathname.includes("/context/session/segments/"),
  );
}

describe("openContextDrawer", () => {
  it("retains already read Reflection background after completion without a Session fallback", async () => {
    endpoint.get(`/v2/requests/${TURN_ID}/context/background`, () =>
      jsonResponse({
        source: "context",
        snapshot_available: true,
        continuation: null,
        items: [
          {
            owner: "home",
            ref: "home:top/skills/review",
            title: "Review skill",
            source: "phase1",
            content: "Review these changes carefully.",
          },
        ],
      }),
    );
    act(() =>
      root.render(
        <BackgroundPanel
          epoch={epoch}
          turnId={TURN_ID}
          day="2026-09-29"
          active
          committed={false}
          reflection
          owner="home"
        />,
      ),
    );
    await flush();
    expect(container.textContent).toContain("Review these changes carefully.");
    act(() =>
      root.render(
        <BackgroundPanel
          epoch={epoch}
          turnId={TURN_ID}
          day="2026-09-29"
          active={false}
          committed={false}
          reflection
          owner="home"
        />,
      ),
    );
    await flush();
    expect(container.textContent).toContain(t("chat.reflection.ended"));
    expect(container.textContent).toContain("Review these changes carefully.");
    expect(endpoint.calls(`/v2/session/turns/${TURN_ID}/background`)).toHaveLength(0);
  });

  it("defaults unconditionally to Session Context with 3 single-row tabs and no history jumps", async () => {
    useConnectionStore
      .getState()
      .applyStatus(epoch, makeStatus({ activity: "idle", activeTurnId: null }));
    serveEmptySessionOverview();

    act(() => openContextDrawer(epoch));
    expect(entries()).toHaveLength(1);
    expect(topEntry().key).toBe("context:session");

    renderTop();
    await flush();
    expect(container.textContent).toContain(t("context.tab.sessionContext"));
    expect(container.textContent).toContain(t("context.tab.loadedHome"));
    expect(container.textContent).toContain(t("context.tab.loadedMemory"));
    expect(container.textContent).not.toContain(t("context.tab.session"));
    expect(container.textContent).toContain(t("context.emptySessionTitle"));
    expect(container.textContent).not.toContain(t("context.browseHistory"));
  });

  it("opens the final session context snapshot when idle after a completed turn", async () => {
    useConnectionStore
      .getState()
      .applyStatus(epoch, makeStatus({ activity: "idle", activeTurnId: null }));
    await openOverview("final");

    expect(container.textContent).toContain(t("context.stateFinal"));
    expect(container.textContent).toContain("3.7k");
    expect(container.textContent).not.toContain(t("context.browseHistory"));
  });

  it("opens the overview of the active turn, grouped by the three slots", async () => {
    await openOverview("active");

    expect(topEntry().key).toBe("context:session");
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
    expect(container.textContent).toContain("3.7k");
    expect(container.textContent).toContain("32.8k");
    expect(container.textContent).toContain("1 dir collapsed");
    expect(container.textContent).toContain(t("context.characterUsage", { count: "11,317" }));
    expect(container.textContent).toContain(t("context.baselinePlus", { tokens: "2.5k" }));
    expect(container.textContent).toContain(t("context.heapStatus", { installed: 7, available: 3 }));
    expect(endpoint.calls("/v2/context/session")).toHaveLength(1);
    expect(segmentRequests()).toHaveLength(0);
  });

  it("marks the overview refreshable on context install; refresh re-reads it", async () => {
    await openOverview("active");
    expect(container.textContent).not.toContain(t("context.changed"));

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
    expect(endpoint.calls("/v2/context/session")).toHaveLength(2);
    expect(container.textContent).not.toContain(t("context.changed"));
    expect(container.textContent).toContain("identity");
  });

  it("does not show a false refresh notice when opened mid-turn after background contextGeneration bumps", async () => {
    serveSessionOverview("active");
    // Simulate ContextUsageRing having fetched gen 0, followed by two context installs
    // before the user opens the drawer at gen 2.
    act(() => {
      root.render(<TopBar />);
    });
    act(() => {
      useConnectionStore.getState().noteContextInstalled();
      useConnectionStore.getState().noteContextInstalled();
      openContextDrawer(epoch);
    });
    renderTop();
    await flush();

    expect(endpoint.calls("/v2/context/session")).toHaveLength(1);
    expect(container.textContent).not.toContain(t("context.changed"));

    // Only a context install AFTER opening marks the open view stale.
    act(() => {
      useConnectionStore.getState().noteContextInstalled();
    });
    expect(container.textContent).toContain(t("context.changed"));
  });

  it("transitions smoothly to final snapshot badge when the active turn ends", async () => {
    await openOverview("active");
    expect(container.textContent).toContain(t("context.stateActive"));

    serveSessionOverview("final");
    act(() => {
      useConnectionStore
        .getState()
        .applyStatus(epoch, makeStatus({ activity: "idle", activeTurnId: null }));
    });
    await flush();
    expect(container.textContent).toContain(t("context.stateFinal"));
    expect(container.textContent).toContain("identity");
    expect(container.textContent).not.toContain(t("context.browseHistory"));
  });

  it("pushes the selected segment and reads its session body without browse-day links", async () => {
    endpoint.get("/v2/context/session/segments/session", () =>
      jsonResponse({ turn_id: TURN_ID, segment_id: "session", state: "final", messages: [] }),
    );
    await openOverview("final");

    clickText("session");
    expect(entries()).toHaveLength(2);
    expect(segmentRequests()).toHaveLength(0);

    renderTop();
    await flush();
    expect(segmentRequests()).toHaveLength(1);
    expect(container.textContent).toContain(t("context.installedBody"));
    expect(container.textContent).not.toContain(t("context.browseDay"));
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

    serveRequestOverview();
    clickText("重试");
    await flush();
    expect(container.textContent).toMatch(/背景|Background/);
  });

  it("shows closed state without browse-history button when request context answers 409", async () => {
    endpoint.get(`/v2/requests/${TURN_ID}/context`, () =>
      errorResponse(409, "context.unavailable"),
    );
    act(() => {
      root.render(<ContextOverviewPanel epoch={epoch} turnId={TURN_ID} />);
    });
    await flush();
    expect(container.textContent).toContain(t("context.turnSContextClosed"));
    expect(container.textContent).not.toContain(t("context.browseHistory"));
  });
});

describe("TopBar integration", () => {
  it("orders workspace buttons Context → History → Organize with unified style", () => {
    act(() => {
      root.render(<TopBar />);
    });
    const toolbar = container.querySelector('[role="toolbar"]')!;
    const labels = Array.from(toolbar.querySelectorAll("button")).map((btn) =>
      btn.getAttribute("aria-label"),
    );
    expect(labels).toEqual([
      t("shell.context"),
      t("shell.history"),
      t("shell.organize"),
    ]);
  });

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

  it("toggles the session context drawer from the TopBar button", () => {
    serveSessionOverview();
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
    expect(topEntry().key).toBe("context:session");

    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(entries()).toHaveLength(0);
  });

  it("never calls the stream's first attach a reconnect", () => {
    useConnectionStore.getState().setEventsPhase("connecting");
    act(() => {
      root.render(<TopBar />);
    });
    expect(container.textContent).toContain(t("connection.connecting"));
    expect(container.textContent).not.toContain(t("connection.reconnecting"));

    act(() => {
      useConnectionStore.getState().setEventsPhase("reconnecting");
    });
    expect(container.textContent).toContain(t("connection.reconnecting"));

    act(() => {
      useConnectionStore.getState().setEventsPhase("live");
    });
    expect(container.textContent).not.toContain(t("connection.connecting"));
    expect(container.textContent).not.toContain(t("connection.reconnecting"));
  });
});
