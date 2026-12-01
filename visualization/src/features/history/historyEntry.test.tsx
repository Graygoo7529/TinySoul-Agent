// @vitest-environment jsdom
import { t } from "../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionTurnSummary } from "../../api/v2/types";
import {
  FakeEndpoint,
  jsonResponse,
  makeInteraction,
  makeInteractionsPage,
  makeStatus,
  resetAppStores,
  wireConnectedStores,
} from "../../app/testing";
import { useConnectionStore } from "../../store/connectionStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { useTurnStore } from "../../store/turnStore";
import { TopBar } from "../../components/shell/TopBar";
import { ChatView } from "../chat/ChatView";
import { openSessionTurn, resetTurnController } from "../chat/turnController";
import { openHistoryConversation } from "./entries";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let epoch: number;

beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  resetTurnController();
  resetAppStores();
  useInspectorStore.getState().close();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  endpoint = new FakeEndpoint();
  epoch = wireConnectedStores(endpoint, makeStatus()).epoch;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetTurnController();
  resetAppStores();
  useInspectorStore.getState().close();
});

function turnSummary(
  overrides: Partial<SessionTurnSummary> = {},
): SessionTurnSummary {
  return {
    turn_id: "t-old",
    ref: "session:turn/t-old",
    day: "2026-09-29",
    status: "answered",
    initial_input_excerpt: "Summarize the release plan",
    output_excerpt: "",
    question_count: 0,
    ...overrides,
  };
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`button "${text}" not rendered`);
  return button as HTMLButtonElement;
}

/** Put a committed turn of the given day on screen as read-only history. */
async function openHistoryTurn(turnId: string, day: string) {
  endpoint.get(`/v2/session/turns/${turnId}`, () =>
    jsonResponse(
      makeInteractionsPage({
        ref: `session:turn/${turnId}`,
        turn_id: turnId,
        day,
      }),
    ),
  );
  await act(async () => {
    await openSessionTurn(epoch, turnId, day);
  });
  expect(useTurnStore.getState().historyView).toBe(true);
}

describe("history entries", () => {
  it("opens the day directory from the empty chat day list", async () => {
    useTurnStore.getState().setSessionTurns([]);
    await act(async () => {
      root.render(<ChatView />);
    });
    expect(container.textContent).toContain(t("chat.startConversation"));
    await act(async () => {
      buttonByText(t("chat.browseEarlier")).click();
    });
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toBe("history:days");
  });

  it("opens the day directory from the day list header", async () => {
    useTurnStore.getState().setSessionTurns([turnSummary()]);
    await act(async () => {
      root.render(<ChatView />);
    });
    expect(container.querySelector("[data-turn-root]")).not.toBeNull();
    await act(async () => {
      buttonByText(t("chat.earlierDays")).click();
    });
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toBe("history:days");
  });

  it("defaults to Today's turns from the TopBar with All Days underneath", async () => {
    await act(async () => {
      root.render(<TopBar />);
    });
    const history = container.querySelector(
      `button[aria-label="${t("history.title")}"]`,
    ) as HTMLButtonElement;
    expect(history.disabled).toBe(false);
    await act(async () => {
      history.click();
    });
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(2);
    expect(entries[0]!.key).toBe("history:days");
    expect(entries[1]!.key).toBe("history:day:2026-09-29");
  });

  it("keeps Today's conversation continuous and requests anchor scroll when clicking a Today turn", async () => {
    useTurnStore.getState().setSessionTurns([
      turnSummary({ turn_id: "2026-09-29/2", initial_input_excerpt: "Second question" }),
      turnSummary({ turn_id: "2026-09-29/1", initial_input_excerpt: "First question" }),
    ]);
    useTurnStore.getState().setSessionProjections({
      "2026-09-29/1": {
        turnId: "2026-09-29/1",
        day: "2026-09-29",
        items: [makeInteraction({ id: "i1", role: "user.input", text: "First question" })],
        result: null,
        loading: false,
        unavailable: false,
      },
      "2026-09-29/2": {
        turnId: "2026-09-29/2",
        day: "2026-09-29",
        items: [makeInteraction({ id: "i2", role: "user.input", text: "Second question" })],
        result: null,
        loading: false,
        unavailable: false,
      },
    });

    await act(async () => {
      root.render(<ChatView />);
    });

    await act(async () => {
      openHistoryConversation(epoch, "2026-09-29/1", "2026-09-29");
    });

    expect(useTurnStore.getState().historyView).toBe(false);
    expect(container.querySelectorAll("[data-turn-id]")).toHaveLength(2);
    expect(container.textContent).toContain("First question");
    expect(container.textContent).toContain("Second question");
  });

  it("loads an archived day as a continuous chronological stream when selecting one turn", async () => {
    endpoint.get("/v2/session/turns", (request) => {
      const day = new URL(request.url).searchParams.get("day");
      if (day === "2026-09-28") {
        return jsonResponse({
          day: "2026-09-28",
          items: [
            turnSummary({
              turn_id: "2026-09-28/2",
              day: "2026-09-28",
              initial_input_excerpt: "Archived Q2",
              output_excerpt: "Archived A2",
            }),
            turnSummary({
              turn_id: "2026-09-28/1",
              day: "2026-09-28",
              initial_input_excerpt: "Archived Q1",
              output_excerpt: "Archived A1",
            }),
          ],
          next_continuation: null,
        });
      }
      return jsonResponse({ day: "2026-09-29", items: [], next_continuation: null });
    });
    endpoint.get("/v2/session/turns/2026-09-28/1", () =>
      jsonResponse(
        makeInteractionsPage({
          ref: "session:turn/2026-09-28/1",
          turn_id: "2026-09-28/1",
          day: "2026-09-28",
          items: [
            makeInteraction({ id: "q1", role: "user.input", text: "Archived Q1" }),
            makeInteraction({ id: "a1", role: "agent.output", text: "Archived A1 full" }),
          ],
        }),
      ),
    );
    endpoint.get("/v2/session/turns/2026-09-28/2", () =>
      jsonResponse(
        makeInteractionsPage({
          ref: "session:turn/2026-09-28/2",
          turn_id: "2026-09-28/2",
          day: "2026-09-28",
          items: [
            makeInteraction({ id: "q2", role: "user.input", text: "Archived Q2" }),
            makeInteraction({ id: "a2", role: "agent.output", text: "Archived A2 full" }),
          ],
        }),
      ),
    );

    await act(async () => {
      openHistoryConversation(epoch, "2026-09-28/1", "2026-09-28");
      root.render(<ChatView />);
    });
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {});
    }

    expect(useTurnStore.getState().historyView).toBe(true);
    const renderedIds = Array.from(container.querySelectorAll("[data-turn-id]")).map((el) =>
      el.getAttribute("data-turn-id"),
    );
    expect(renderedIds).toEqual(["2026-09-28/1", "2026-09-28/2"]);
    expect(container.textContent).toContain("Archived A1 full");
    expect(container.textContent).toContain("Archived A2 full");

    // Selecting another turn on the already-open archived day reuses the stream
    // without re-fetching /v2/session/turns, and flashes via an overlay span
    // instead of unmounting/remounting the turn wrapper.
    const dayListCallsBefore = endpoint.calls("/v2/session/turns").length;
    const secondTurnWrapper = container.querySelector('[data-turn-id="2026-09-28/2"]');
    expect(secondTurnWrapper).not.toBeNull();
    await act(async () => {
      openHistoryConversation(epoch, "2026-09-28/2", "2026-09-28");
    });
    expect(endpoint.calls("/v2/session/turns")).toHaveLength(dayListCallsBefore);
    expect(container.querySelector('[data-turn-id="2026-09-28/2"]')).toBe(secondTurnWrapper);
  });

  it("keeps the top-bar history entry disabled while disconnected", async () => {
    resetAppStores();
    await act(async () => {
      root.render(<TopBar />);
    });
    const history = container.querySelector(
      `button[aria-label="${t("history.title")}"]`,
    ) as HTMLButtonElement;
    expect(history.disabled).toBe(true);
  });
});

describe("history banner", () => {
  it("notices the archived-day origin and opens the day's Session map", async () => {
    useConnectionStore
      .getState()
      .applyStatus(
        epoch,
        makeStatus({ activity: "user_turn", activeTurnId: "live-1" }),
      );
    await openHistoryTurn("t-old", "2026-09-28");
    await act(async () => {
      root.render(<ChatView />);
    });

    expect(container.textContent).toContain(
      `${t("chat.readOnlyHistory")} · 2026-09-28${t("chat.archiveHint")}`,
    );
    expect(container.textContent).toContain(t("chat.returnRunning"));

    await act(async () => {
      buttonByText(t("history.sessionMap")).click();
    });
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toBe("session-map:2026-09-28");
  });

  it("offers the plain way back to today on the active day", async () => {
    endpoint.get("/v2/session/turns", () =>
      jsonResponse({ day: "2026-09-29", items: [], next_continuation: null }),
    );
    await openHistoryTurn("t-today", "2026-09-29");
    await act(async () => {
      root.render(<ChatView />);
    });

    expect(container.textContent).toContain(`${t("chat.readOnlyHistory")} · 2026-09-29`);
    expect(container.textContent).not.toContain(t("chat.archiveHint"));

    await act(async () => {
      buttonByText(t("chat.returnToday")).click();
    });
    expect(useTurnStore.getState().turnId).toBeNull();
    expect(container.textContent).toContain(t("chat.startConversation"));
  });
});
