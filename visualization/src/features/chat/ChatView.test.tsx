// @vitest-environment jsdom
import { t } from "../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Interaction, TurnSnapshot, TurnSummary } from "../../api/v2/types";
import { useConnectionStore } from "../../store/connectionStore";
import { useTurnStore } from "../../store/turnStore";
import configViews from "../../../test/fixtures/contracts/config-views.json";
import {
  FakeEndpoint,
  bodyJson,
  deferred,
  jsonResponse,
  makeInteractionsPage,
  makeInteraction,
  makeStatus,
  questionInteractionFixture,
  replyInteractionFixture,
  resetAppStores,
  runningSnapshot,
  waitingSnapshot,
  wireConnectedStores,
} from "../../app/testing";
import { useConfigDraftStore } from "../settings/draft/store";
import { useWorkspacePage } from "../workspace/store";
import { useComposerDraft } from "./composer/composerDraft";
import {
  openSessionTurn,
  refreshDisplayedTurn,
  refreshRuntimeTurns,
  refreshRuntimeTurn,
  resetTurnController,
  syncFromStatus,
} from "./turnController";
import {
  replyToQuestion,
  grantBudget,
  cancelReflection,
} from "./turnInteractions";
import { ChatView } from "./ChatView";
import { turnStatusText } from "../../components/trace/labels";
import { presentationStore } from "./presentationStore";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let epoch: number;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // jsdom has no matchMedia; useReducedMotion subscribes to it.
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
  useConfigDraftStore.getState().reset();
  useComposerDraft.getState().setDraft("");
  useWorkspacePage.setState({ day: null, ref: null, fragment: null });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  endpoint = new FakeEndpoint();
  endpoint.get("/v2/requests", () => jsonResponse({ items: [], completed_limit: 32 }));
  // The Composer run-plan entry lazily loads the shared config snapshots.
  endpoint.get("/v2/config", () => jsonResponse(configViews.saved));
  endpoint.get("/v2/config/catalog", () =>
    jsonResponse({
      surfaces: [],
      field_groups: [],
      collections: [],
      fields: [],
      document_fields: [],
    }),
  );
  endpoint.get("/v2/config/presets", () => jsonResponse({ presets: [] }));
  epoch = wireConnectedStores(endpoint, makeStatus()).epoch;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetTurnController();
  resetAppStores();
  vi.unstubAllGlobals();
});

function turnState() {
  return useTurnStore.getState();
}

/** Open the contract turn live with the given formal items already read. */
async function openLiveTurn(items: Interaction[] = []) {
  endpoint.get("/v2/requests/contract-turn", () => jsonResponse(runningSnapshot()));
  endpoint.get("/v2/requests/contract-turn/interactions", () =>
    jsonResponse(makeInteractionsPage({ items })),
  );
  useConnectionStore
    .getState()
    .applyStatus(
      epoch,
      makeStatus({ activity: "user_turn", activeTurnId: "contract-turn" }),
    );
  await act(async () => {
    await syncFromStatus(epoch);
  });
  expect(turnState().loading).toBe(false);
}

async function renderChat() {
  // Flush inside act: the Composer preset entry's first config load resolves
  // within these microtasks.
  await act(async () => {
    root.render(<ChatView />);
    await Promise.resolve();
    await Promise.resolve();
  });
}

function scrollElement(): HTMLDivElement {
  const node = container.querySelector(".chat-grid");
  if (!node) throw new Error("scroll container not rendered");
  return node as HTMLDivElement;
}

/** jsdom has no layout: pin explicit metrics on the scroll container. */
function fakeScrollMetrics(scrollHeight: number, clientHeight: number) {
  const node = scrollElement();
  Object.defineProperty(node, "scrollHeight", {
    value: scrollHeight,
    configurable: true,
  });
  Object.defineProperty(node, "clientHeight", {
    value: clientHeight,
    configurable: true,
  });
  const turn = container.querySelector("[data-turn-root]") as HTMLElement;
  turn.getBoundingClientRect = () => ({ top: 700 - node.scrollTop } as DOMRect);
  return node;
}

function bubbleCount(): number {
  return container.querySelectorAll(".bubble-user").length;
}

describe("Reflection in the shared conversation", () => {
  it("shows a scheduled skip on its execution day without inventing a model process", async () => {
    const day = makeStatus().active_day!;
    const reflection = { trigger: "scheduled" as const, target_day: "2026-09-28", instructions_excerpt: "", truncated: false };
    const summary: TurnSummary = { request_id: "request-reflection", turn_id: "skipped-reflection", kind: "memory", state: "finished", status: "skipped",
      active_day: day, generation_id: "g1", accepted_at: "2026-09-29T09:00:00Z", started_at: "2026-09-29T09:00:01Z",
      finished_at: "2026-09-29T09:00:02Z", reflection };
    const snapshot: TurnSnapshot = { ...runningSnapshot(), ...summary,
      result: { request_id: summary.request_id, turn_id: summary.turn_id, active_day: day, status: "skipped",
        tasks: [{ kind: "memory", status: "skipped", reason: "target_sources_empty", details: {} }] } };
    endpoint.get("/v2/requests", () => jsonResponse({ items: [summary], completed_limit: 32 }));
    endpoint.get(`/v2/requests/${summary.request_id}`, () => jsonResponse(snapshot));
    endpoint.get(`/v2/requests/${summary.request_id}/interactions`, () => jsonResponse(makeInteractionsPage({ turn_id: summary.turn_id, items: [] })));
    await act(async () => { await refreshRuntimeTurns(epoch); });
    await renderChat();
    const card = container.querySelector('[data-reflection="memory"]');
    expect(card?.textContent).toContain(t("chat.reflection.automatic"));
    expect(card?.textContent).toContain("2026-09-28");
    expect(card?.textContent).toContain(t("chat.reflection.skipped"));
    expect(card?.textContent).toContain("该日期没有可供整理的会话或记忆");
    expect(card?.querySelector("[data-live-body]")).toBeNull();
    expect(card?.textContent).not.toContain(t("common.details"));
    expect(endpoint.calls(`/v2/session/turns/${summary.turn_id}`)).toHaveLength(0);
  });

  it("recovers a retained root, keeps activity while a User request queues, and targets its own controls", async () => {
    const day = makeStatus().active_day!;
    const origin = { trigger: "manual" as const, target_day: "2026-09-28", instructions_excerpt: "Review the day", truncated: false };
    let snapshot: TurnSnapshot = { ...waitingSnapshot(), request_id: "reflection-1", turn_id: "reflection-1", kind: "memory", active_day: day, reflection: origin };
    const summary = (): TurnSummary => ({ request_id: snapshot.request_id, turn_id: snapshot.turn_id, kind: "memory", state: snapshot.state,
      status: snapshot.result?.status ?? null, active_day: day, generation_id: "g1", accepted_at: "2026-09-29T09:00:00Z",
      started_at: "2026-09-29T09:00:01Z", finished_at: snapshot.state === "finished" ? "2026-09-29T09:01:00Z" : null, reflection: origin });
    endpoint.get("/v2/requests", () => jsonResponse({ items: [summary()], completed_limit: 32 }));
    endpoint.get("/v2/requests/reflection-1", () => jsonResponse(snapshot));
    endpoint.get("/v2/requests/reflection-1/interactions", () => jsonResponse(makeInteractionsPage({ turn_id: "reflection-1", items: [] })));
    useConnectionStore.getState().applyStatus(epoch, makeStatus({ activity: "reflection", activeTurnId: "reflection-1" }));
    await act(async () => { await refreshRuntimeTurns(epoch); });
    await renderChat();
    const card = container.querySelector('[data-reflection="memory"]');
    expect(card?.textContent).toContain(`${t("shell.memory")} ${t("shell.organize")}`);
    expect(card?.textContent).toContain("2026-09-28");
    expect(turnState().turnId).toBeNull();
    act(() => presentationStore.getState().addEvent({ sequence: 10, name: "llm.model.response", level: "model", source: "test", message: "",
      scope: [{ level: "turn", name: "reflection-1" }], created_at: Date.now() / 1000,
      payload: { reasoning: { summary: "Organize the source day carefully." } } }));
    const live = card?.querySelector(".live-border");
    expect(live).not.toBeNull();
    act(() => useTurnStore.setState({ requestId: "queued-user", snapshot: { ...runningSnapshot(), turn_id: "queued-user", state: "queued" },
      items: [], outgoing: [{ echoId: "echo", kind: "new-turn", requestId: "queued-user", text: "Independent message", questionId: null, state: "accepted", error: null, turnClosed: false }] }));
    expect(card?.querySelector(".live-border")).toBe(live);
    expect(presentationStore.getState().entries["reflection-1"].activity.thinking.current).toContain("Organize the source day");
    endpoint.post("/v2/requests/reflection-1/reply", () => jsonResponse({ accepted: true }));
    endpoint.post("/v2/requests/reflection-1/grant", () => jsonResponse({ accepted: true }));
    endpoint.post("/v2/requests/reflection-1/cancel", () => jsonResponse({ accepted: true }));
    await act(async () => {
      await replyToQuestion(epoch, "reflection-1", snapshot.question!.question_id, { kind: "text", text: "Proceed" }, "Proceed");
      await grantBudget(epoch, "reflection-1", snapshot.budget_request!.request_id, 5);
      await cancelReflection(epoch, "reflection-1");
    });
    expect(endpoint.calls("/v2/requests/queued-user/reply", "POST")).toHaveLength(0);
    expect(endpoint.calls("/v2/requests/reflection-1/reply", "POST")).toHaveLength(1);
    expect(endpoint.calls("/v2/requests/reflection-1/grant", "POST")).toHaveLength(1);
    expect(endpoint.calls("/v2/requests/reflection-1/cancel", "POST")).toHaveLength(1);
    snapshot = { ...snapshot, state: "finished", question: null, budget_request: null,
      result: { request_id: "reflection-1", turn_id: "reflection-1", active_day: day, status: "partial", tasks: [{ kind: "memory", status: "awaiting_user", details: {}, turn: { status: "awaiting_user", completion: { text: "One decision remains." }, failure: null, finish_failures: [], cleanup: [] } }] } };
    await act(async () => { await refreshRuntimeTurn(epoch, "reflection-1"); });
    expect(container.querySelector('[data-reflection="memory"]')).toBe(card);
    expect(card?.textContent).toContain(t("chat.reflection.partial"));
    expect(card?.textContent).toContain("One decision remains.");
    expect(card?.querySelector('input[type="radio"]')).toBeNull();
    expect(card?.querySelector(".answer-card")).toBeNull();
    expect(endpoint.calls("/v2/session/turns/reflection-1")).toHaveLength(0);
  });
});

describe("ChatView: echo convergence", () => {
  it("keeps the initial bubble mounted from local send through receipt and formal input", async () => {
    await renderChat();
    const echo = { echoId: "command-local", kind: "new-turn" as const, requestId: null,
      questionId: null, text: "initial input", state: "sending" as const, error: null, turnClosed: false };
    act(() => useTurnStore.setState({ outgoing: [echo] }));
    const bubble = container.querySelector(".bubble-user");
    const turn = bubble?.closest("[data-turn-root]");
    expect(bubble?.textContent).toBe(echo.text);
    expect(container.querySelector(".live-border")).toBeNull();
    act(() => useTurnStore.setState({ outgoing: [{ ...echo, requestId: "contract-turn", state: "accepted" }] }));
    expect(container.querySelector(".bubble-user")).toBe(bubble);
    act(() => useTurnStore.setState({ turnId: "contract-turn", snapshot: runningSnapshot(), loading: false,
      items: [makeInteraction({ id: "initial", role: "user.input", text: "initial input normalized" })], outgoing: [] }));
    expect(container.querySelector(".bubble-user")).toBe(bubble);
    expect(bubble?.closest("[data-turn-root]")).toBe(turn);
    expect(bubble?.textContent).toBe("initial input normalized");
    expect(bubbleCount()).toBe(1);
    expect(container.querySelectorAll("[data-turn-root]")).toHaveLength(1);
  });

  it("keeps a queued initial input outside the running turn's Agent area", async () => {
    await openLiveTurn([makeInteraction({ id: "initial", role: "user.input", text: "current input" })]);
    await renderChat();
    const active = container.querySelector('[data-turn-id="contract-turn"]');
    act(() => useTurnStore.setState({ outgoing: [{ echoId: "next", kind: "new-turn", requestId: "queued-turn",
      questionId: null, text: "next input", state: "accepted", error: null, turnClosed: false }] }));
    const queued = container.querySelector('[data-turn-id="queued-turn"]');
    expect(queued?.querySelector(".bubble-user")?.textContent).toBe("next input");
    expect(queued?.querySelector(".live-border")).toBeNull();
    expect(active?.contains(queued)).toBe(false);
    expect(active?.textContent).not.toContain("next input");
  });

});

describe("ChatView: scroll anchoring", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it("unpinned by scrolling up; new content raises the jump entry instead of stealing the scroll", async () => {
    await openLiveTurn([
      makeInteraction({ id: "i-1", role: "user.input", text: "start" }),
    ]);
    await renderChat();
    const node = fakeScrollMetrics(1000, 200);

    // The user scrolls up: the view unpins.
    act(() => {
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      node.scrollTop = 100;
      node.dispatchEvent(new Event("scroll"));
    });

    // New formal content arrives: the scroll position is left alone and the
    // "New content" entry appears.
    endpoint.on("GET", "/v2/requests/contract-turn/interactions", () =>
      jsonResponse(
        makeInteractionsPage({
          items: [
            makeInteraction({ id: "i-1", role: "user.input", text: "start" }),
            makeInteraction({ id: "i-2", role: "agent.reason", text: "thinking" }),
          ],
        }),
      ),
    );
    await act(async () => {
      await refreshDisplayedTurn(epoch);
    });
    expect(node.scrollTop).toBe(100);
    const pill = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === t("chat.newContent"),
    );
    expect(pill).toBeDefined();

    // Jumping back to the latest re-pins and dismisses the entry.
    act(() => {
      (pill as HTMLButtonElement).click();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    // c479ca0 anchors the latest Turn 20px below the viewport top.
    expect(node.scrollTop).toBe(680);
    expect(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === t("chat.newContent"),
      ),
    ).toBeUndefined();
  });

  it("a waiting question surfaces as a 'question waiting' entry while unpinned", async () => {
    await openLiveTurn();
    await renderChat();
    const node = fakeScrollMetrics(1000, 200);
    act(() => {
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      node.scrollTop = 50;
      node.dispatchEvent(new Event("scroll"));
    });

    // The turn starts waiting on a question while the user reads above.
    endpoint.on("GET", "/v2/requests/contract-turn", () =>
      jsonResponse(waitingSnapshot()),
    );
    endpoint.on("GET", "/v2/requests/contract-turn/interactions", () =>
      jsonResponse(makeInteractionsPage()),
    );
    await act(async () => {
      await refreshDisplayedTurn(epoch);
    });

    const pill = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === t("chat.questionPending"),
    );
    expect(pill).toBeDefined();
    expect(node.scrollTop).toBe(50);
  });

  it("does not rewrite scroll state when a hidden ChatView reports zero size", async () => {
    let resize: (() => void) | undefined;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    await openLiveTurn([makeInteraction({ id: "i-1", role: "user.input", text: "start" })]);
    await renderChat();
    const node = fakeScrollMetrics(1000, 200);
    node.scrollTop = 120;
    Object.defineProperty(node, "clientHeight", { value: 0, configurable: true });
    expect(resize).toBeDefined();
    act(() => resize?.());
    expect(node.scrollTop).toBe(120);
  });
});

describe("ChatView: answer streaming and settle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a fresh answer types in behind the terminal stream and then settles", async () => {
    await openLiveTurn([
      makeInteraction({ id: "i-1", role: "user.input", text: "start" }),
    ]);
    await renderChat();

    endpoint.on("GET", "/v2/requests/contract-turn/interactions", () =>
      jsonResponse(
        makeInteractionsPage({
          items: [
            makeInteraction({ id: "i-1", role: "user.input", text: "start" }),
            makeInteraction({
              id: "a-1",
              role: "agent.output",
              text: "The final answer.",
            }),
          ],
        }),
      ),
    );
    await act(async () => {
      await refreshDisplayedTurn(epoch);
    });

    const streaming = container.querySelector(".answer-card.answer-streaming");
    expect(streaming).not.toBeNull();
    // The stream starts empty and reveals the text progressively.
    expect(streaming?.textContent).not.toContain("The final answer.");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    const settling = container.querySelector(".answer-card");
    expect(settling?.textContent).toContain("The final answer.");
    expect(settling?.className).toContain("answer-settling");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    const settled = container.querySelector(".answer-card");
    expect(settled?.className).not.toContain("answer-settling");
    expect(settled?.className).not.toContain("answer-streaming");
    expect(settled?.textContent).toContain("The final answer.");
  });

  it("answers present in the first projection render settled, never replayed", async () => {
    await openLiveTurn([
      makeInteraction({ id: "i-1", role: "user.input", text: "start" }),
      makeInteraction({
        id: "a-1",
        role: "agent.output",
        text: "Already there.",
      }),
    ]);
    await renderChat();
    const card = container.querySelector(".answer-card");
    expect(card).not.toBeNull();
    expect(card?.className).not.toContain("answer-streaming");
    expect(card?.textContent).toContain("Already there.");
  });

  it("the Session take-over preserves an already displayed answer across new refs", async () => {
    await openLiveTurn([
      makeInteraction({ id: "i-1", role: "user.input", text: "start" }),
      makeInteraction({ id: "a-1", role: "agent.output", text: "Settled answer." }),
    ]);
    await renderChat();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // The turn finished; the Session projection takes over with session refs
    // (new identities for the same content).
    endpoint.on("GET", "/v2/requests/contract-turn", () =>
      jsonResponse({ ...runningSnapshot(), state: "finished" }),
    );
    endpoint.on("GET", "/v2/requests/contract-turn/interactions", () =>
      jsonResponse(
        makeInteractionsPage({
          ref: "session:turn/contract-turn",
          state: "finished",
          items: [
            makeInteraction({
              id: "session:turn/contract-turn#input/0",
              role: "user.input",
              text: "start",
            }),
            makeInteraction({
              id: "session:turn/contract-turn#output/1",
              role: "agent.output",
              text: "Settled answer.",
            }),
          ],
        }),
      ),
    );
    await act(async () => {
      await refreshDisplayedTurn(epoch);
    });
    expect(turnState().source).toBe("session");
    const card = container.querySelector(".answer-card");
    expect(card).not.toBeNull();
    expect(card?.className).not.toContain("answer-streaming");
    expect(card?.textContent).toContain("Settled answer.");
  });
});

describe("ChatView: snapshot-driven waiting cards", () => {
  it("the waiting question is answerable before the interaction pages drain", async () => {
    // The interaction read hangs; the snapshot alone drives the waiting area.
    const gate = deferred<void>();
    let page = makeInteractionsPage();
    let liveSnapshot: TurnSnapshot = waitingSnapshot();
    endpoint.get("/v2/requests/contract-turn", () => jsonResponse(liveSnapshot));
    endpoint.get("/v2/requests/contract-turn/interactions", async () => {
      await gate.promise;
      return jsonResponse(page);
    });
    let replyBody: Record<string, unknown> | null = null;
    endpoint.post("/v2/requests/contract-turn/reply", (request) => {
      replyBody = bodyJson(request) as Record<string, unknown>;
      return jsonResponse({
        accepted: true,
        record_id: "reply_action_result_1",
        sequence: 3,
      });
    });
    useConnectionStore
      .getState()
      .applyStatus(
        epoch,
        makeStatus({ activity: "user_turn", activeTurnId: "contract-turn" }),
      );

    await renderChat();
    let sync: Promise<void>;
    await act(async () => {
      sync = syncFromStatus(epoch);
      await Promise.resolve();
    });
    // The snapshot lands while the interaction read stays hung on the gate.
    for (let i = 0; i < 50 && turnState().snapshot === null; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }

    // Still draining — but the question card and the budget card are live.
    expect(turnState().loading).toBe(true);
    expect(container.textContent).not.toContain(t("chat.loading"));
    expect(container.querySelectorAll('[data-question-form="active"]')).toHaveLength(1);
    expect(container.querySelectorAll('input[type="radio"]')).toHaveLength(1);
    expect(container.querySelector('[data-waiting-dock]')).not.toBeNull();
    expect(container.textContent).toContain(t("chat.budgetWaiting"));

    // The card submits against the snapshot's question right away.
    act(() => {
      (
        container.querySelector('input[type="radio"]') as HTMLInputElement
      ).click();
    });
    const reply = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === t("chat.question.reply"),
    );
    expect(reply).toBeDefined();
    await act(async () => {
      (reply as HTMLButtonElement).click();
    });
    expect(replyBody).toEqual({
      question_id: "action_result_1",
      answer: { kind: "choice", option_id: "a" },
    });

    // The runtime may clear its waiting question before the interaction page
    // carrying the formal reply arrives. Keep the submitted board visible.
    liveSnapshot = { ...liveSnapshot, question: null };
    act(() => useTurnStore.getState().applySnapshot(liveSnapshot));
    expect(container.querySelector('[data-waiting-dock]')).not.toBeNull();
    expect(container.querySelector('[data-question-form="readonly"]')).not.toBeNull();

    // The formal agent.question arrives (still unanswered): the same single
    // question row stays hidden while the accepted local reply is retained.
    page = makeInteractionsPage({
      items: [{ ...questionInteractionFixture(), answered: false }],
    });
    gate.resolve();
    await act(async () => {
      await sync;
    });
    // Absorb the reply-triggered background refresh applying the same page.
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(turnState().loading).toBe(false);
    expect(container.querySelectorAll('[data-question-form="active"]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-question-form="readonly"]')).toHaveLength(1);
    expect(container.querySelectorAll('input[type="radio"]')).toHaveLength(0);

    // The formal reply settles the card into its read-only state.
    page = makeInteractionsPage({
      ref: "session:turn/contract-turn",
      items: [questionInteractionFixture(), replyInteractionFixture()],
    });
    await act(async () => {
      await refreshDisplayedTurn(epoch);
    });
    expect(container.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(container.querySelector('[data-question-form="readonly"]')).not.toBeNull();
    expect(container.textContent).toContain("Execute");
    expect(container.textContent).not.toContain("Execute (a)");
    expect(container.querySelector(".question-comment")?.textContent).toContain("Proceed");
    expect(container.querySelector('[data-waiting-dock]')).toBeNull();
    expect(turnState().outgoing).toEqual([]);
  });
});

describe("ChatView: direct composer", () => {
  it("appends without a mode menu and shows stop only when the draft is empty", async () => {
    await openLiveTurn();
    await renderChat();
    expect(container.querySelector(`button[title="${t("chat.composer.stop")}"]`)).not.toBeNull();
    expect(container.querySelector('button[title="Stop turn"]')).toBeNull();
    expect(container.textContent).not.toContain("Queue as next turn");
    endpoint.post("/v2/requests/contract-turn/input", () =>
      jsonResponse({ accepted: true, record_id: "added", sequence: 1 }));
    act(() => useComposerDraft.getState().setDraft("one more detail"));
    expect(container.querySelector(`button[title="${t("chat.composer.stop")}"]`)).toBeNull();
    await act(async () => {
      (container.querySelector(`button[title="${t("chat.composer.send")}"]`) as HTMLButtonElement).click();
    });
    expect(endpoint.calls("/v2/requests/contract-turn/input", "POST")).toHaveLength(1);
    expect(endpoint.calls("/v2/requests", "POST")).toHaveLength(0);
    expect(useComposerDraft.getState().draft).toBe("");
  });

  it("pins an append in flight and preserves newly typed text", async () => {
    await openLiveTurn();
    await renderChat();
    const gate = deferred<Response>();
    endpoint.post("/v2/requests/contract-turn/input", () => gate.promise);
    act(() => useComposerDraft.getState().setDraft("first addition"));
    await act(async () => {
      (container.querySelector(`button[title="${t("chat.composer.send")}"]`) as HTMLButtonElement).click();
      await Promise.resolve();
    });
    act(() => {
      useConnectionStore.getState().applyStatus(epoch, makeStatus());
      useComposerDraft.getState().setDraft("another thought");
    });
    await act(async () => gate.resolve(jsonResponse({ accepted: true, record_id: "added", sequence: 1 })));
    expect(endpoint.calls("/v2/requests", "POST")).toHaveLength(0);
    expect(useComposerDraft.getState().draft).toBe("another thought");
  });

  it("keeps the draft editable while a known user turn is synchronizing", async () => {
    await renderChat();
    act(() => {
      useConnectionStore.getState().applyStatus(epoch, makeStatus({ activity: "user_turn", activeTurnId: "loading-turn" }));
      useComposerDraft.getState().setDraft("keep this");
    });
    expect((container.querySelector("textarea") as HTMLTextAreaElement).disabled).toBe(false);
    expect((container.querySelector(`button[title="${t("chat.composer.send")}"]`) as HTMLButtonElement).disabled).toBe(true);
    expect(useComposerDraft.getState().draft).toBe("keep this");
  });
});

describe("ChatView: read-only history composer", () => {
  it("degrades and disables the composer for a committed conversation", async () => {
    endpoint.get("/v2/session/turns/t-old", () =>
      jsonResponse(
        makeInteractionsPage({
          ref: "session:turn/t-old",
          turn_id: "t-old",
          day: "2026-09-28",
          items: [
            makeInteraction({
              id: "i-1",
              role: "user.input",
              ref: "session:turn/t-old#input/i-1",
              text: "old question",
            }),
          ],
        }),
      ),
    );
    await act(async () => {
      await openSessionTurn(epoch, "t-old", "2026-09-28");
    });
    expect(turnState().historyView).toBe(true);
    await renderChat();

    // The composer is not an input path here, and it must look the part even
    // though the live runtime below would accept a new turn.
    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
    expect(textarea.placeholder).toContain("只读历史");
    const box = container.querySelector(".composer-box") as HTMLDivElement;
    expect(box.className).toContain("opacity-60");
    const send = container.querySelector(
      `button[title="${t("chat.composer.send")}"]`,
    ) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(container.textContent).toContain(t("chat.composer.returnToday"));
    // The live intent chip menu is not offered for committed history.
    expect(container.querySelector("button[aria-expanded]")).toBeNull();
  });
});

describe("ChatView: failed echo on a closed turn", () => {
  it("offers the explicit 'send as next turn' entry only on a turn-closed failure", async () => {
    await openLiveTurn();
    await renderChat();
    act(() => {
      const store = useTurnStore.getState();
      store.addEcho({
        echoId: "echo-closed",
        kind: "append",
        requestId: "contract-turn",
        questionId: null,
        text: "late addition",
        state: "failed",
        error: "This turn is closed and can no longer accept input.",
        turnClosed: true,
      });
      store.addEcho({
        echoId: "echo-retryable",
        kind: "append",
        requestId: "contract-turn",
        questionId: null,
        text: "try again",
        state: "failed",
        error: "The turn inbox cannot accept more input right now — retry shortly.",
        turnClosed: false,
      });
    });

    const entries = Array.from(container.querySelectorAll("button")).filter(
      (button) => button.textContent === t("chat.sendAsNew"),
    );
    expect(entries).toHaveLength(1);

    let createBody: Record<string, unknown> | null = null;
    endpoint.post("/v2/requests", (request) => {
      createBody = bodyJson(request) as Record<string, unknown>;
      return jsonResponse({
        accepted: true,
        command_id: createBody.command_id,
        request_id: "t-new",
          turn_id: "t-new",
        state: "queued",
        kind: "user",
      });
    });
    await act(async () => {
      (entries[0] as HTMLButtonElement).click();
    });

    // The original text became a new turn with a fresh request identity.
    expect(createBody).not.toBeNull();
    expect(createBody!.text).toBe("late addition");
    expect(createBody!.command_id).not.toBe("echo-closed");
    expect(
      turnState().outgoing.find((echo) => echo.echoId === "echo-closed"),
    ).toBeUndefined();
    // The retryable echo is untouched.
    expect(
      turnState().outgoing.some((echo) => echo.echoId === "echo-retryable"),
    ).toBe(true);
  });
});

describe("ChatView: pre-context entry", () => {
  it("keeps one bubble and one card as a preparing request becomes formal input", async () => {
    await renderChat();
    const echo = { echoId: "cmd", requestId: "contract-turn", kind: "new-turn" as const,
      text: "look into the build", state: "accepted" as const, questionId: null, error: null, turnClosed: false };
    act(() => {
      useTurnStore.getState().openRequest("contract-turn", "2026-09-29");
      useTurnStore.setState({ snapshot: { ...runningSnapshot(), state: "preparing" }, loading: false,
        outgoing: [echo], queuedRequest: { text: echo.text, truncated: false, delivery: "queued" } });
    });
    const bubble = container.querySelector(".bubble-user");
    const card = container.querySelector(".live-border");
    expect(bubble?.textContent).toBe(echo.text);
    expect(card?.textContent).toContain(t("chat.preparingContext"));
    expect(bubbleCount()).toBe(1);
    expect(container.textContent).not.toContain("Queued as the next turn");
    expect(container.textContent).not.toContain(t("chat.acceptedDisplay"));
    act(() => useTurnStore.setState({
      snapshot: runningSnapshot(),
      items: [makeInteraction({ id: "initial", role: "user.input", text: echo.text })],
      outgoing: [], queuedRequest: null,
    }));
    expect(container.querySelector(".bubble-user")).toBe(bubble);
    expect(container.querySelector(".live-border")).toBe(card);
    expect(bubbleCount()).toBe(1);
  });

  it("uses the request preview in the initial bubble and stops that user request, never Reflection", async () => {
    endpoint.get("/v2/requests/contract-turn", () => jsonResponse({ ...runningSnapshot(), state: "queued" }));
    endpoint.get("/v2/requests/contract-turn/interactions", () =>
      jsonResponse(makeInteractionsPage({ queued_request: { text: "look into the build", truncated: true, delivery: "queued" } })));
    await act(async () => {
      useConnectionStore.getState().applyStatus(epoch, makeStatus({ activity: "reflection_turn", activeTurnId: "reflection" }));
      useTurnStore.getState().openRequest("contract-turn", "2026-09-29");
      await refreshDisplayedTurn(epoch);
    });
    await renderChat();
    expect(container.querySelector(".bubble-user")?.textContent).toBe("look into the build…");
    expect(container.textContent).toContain("等待开始");
    endpoint.post("/v2/requests/contract-turn/cancel", () => jsonResponse({ accepted: true, turn_id: "contract-turn" }));
    await act(async () => (container.querySelector(`button[title="${t("chat.composer.stop")}"]`) as HTMLButtonElement).click());
    expect(endpoint.calls("/v2/requests/contract-turn/cancel", "POST")).toHaveLength(1);
    expect(endpoint.calls("/v2/requests/reflection/cancel", "POST")).toHaveLength(0);
  });
});

describe("ChatView: historical markdown origin", () => {
  async function openHistoryTurn(day: string) {
    endpoint.get("/v2/session/turns/old-turn", () =>
      jsonResponse(
        makeInteractionsPage({
          ref: "session:turn/old-turn",
          turn_id: "old-turn",
          day,
          items: [
            makeInteraction({
              id: "old-1",
              role: "agent.output",
              ref: "session:turn/old-turn#output/0",
              text: "See [the spec](workspace:docs/spec.md) for details.",
            }),
          ],
        }),
      ),
    );
    await act(async () => {
      await openSessionTurn(epoch, "old-turn", day);
    });
    await renderChat();
  }

  function workspaceLink(): HTMLAnchorElement {
    const link = Array.from(container.querySelectorAll("a")).find(
      (anchor) => anchor.getAttribute("href") === "workspace:docs/spec.md",
    );
    if (!link) throw new Error("workspace link not rendered");
    return link as HTMLAnchorElement;
  }

  it("resolves an archived day's references against that day", async () => {
    await openHistoryTurn("2026-09-28");
    expect(container.textContent).toContain(t("chat.archiveHint"));

    await act(async () => {
      workspaceLink().click();
      await Promise.resolve();
    });
    expect(useWorkspacePage.getState().day).toBe("2026-09-28");
    expect(useWorkspacePage.getState().ref).toBe("workspace:docs/spec.md");
  });

  it("keeps the active day's content bound to live resources", async () => {
    await openHistoryTurn("2026-09-29");
    expect(container.textContent).not.toContain(t("chat.archiveHint"));

    await act(async () => {
      workspaceLink().click();
      await Promise.resolve();
    });
    expect(useWorkspacePage.getState().day).toBeNull();
    expect(useWorkspacePage.getState().ref).toBe("workspace:docs/spec.md");
  });
});

describe("ChatView: TurnFooter completion deduplication", () => {
  it("omits duplicate normal status/duration and inline local action failure alarm when settled, while keeping total action count and abnormal turn statuses", async () => {
    await openLiveTurn([
      makeInteraction({ id: "i-1", role: "user.input", text: "run check" }),
      makeInteraction({ id: "act-1", role: "agent.action", action: "workspace.inspect", outcome: "failed" }),
      makeInteraction({ id: "act-2", role: "agent.action", action: "workspace.inspect", outcome: "success" }),
      makeInteraction({ id: "a-1", role: "agent.output", text: "Done." }),
    ]);
    await renderChat();
    expect(container.querySelector("[data-chat-crest]")?.getAttribute("data-active")).toBe("true");
    act(() => {
      presentationStore.getState().addEvent({
        sequence: 1,
        name: "llm.model.response",
        level: "model",
        source: "test",
        message: "",
        scope: [{ level: "turn", name: "contract-turn" }],
        created_at: Date.now() / 1000,
        payload: { reasoning: { summary: "Checking." } },
      });
      useConnectionStore.getState().applyStatus(epoch, makeStatus({ activity: "idle", activeTurnId: null }));
      useTurnStore.setState({
        snapshot: { ...runningSnapshot(), state: "finished" },
        result: { request_id: "contract-turn", turn_id: "contract-turn", active_day: "2026-09-29", status: "answered" },
      });
    });
    expect(container.querySelector("[data-chat-crest]")?.getAttribute("data-active")).toBe("false");
    const footer = container.querySelector("[data-turn-footer]") as HTMLElement | null;
    expect(footer).not.toBeNull();
    expect(footer!.textContent).not.toContain(turnStatusText("answered"));
    expect(footer!.textContent).toContain(`2 ${t("chat.actionCountUnit")}`);
    expect(footer!.querySelector(".text-danger")).toBeNull();
    expect(footer!.textContent).not.toContain("失败");
    expect(footer!.textContent).toContain(t("common.details"));

    // Abnormal terminal status remains visible even alongside settled LiveStatus.
    act(() => {
      useTurnStore.setState({
        result: { request_id: "contract-turn", turn_id: "contract-turn", active_day: "2026-09-29", status: "stopped" },
      });
    });
    expect(footer!.textContent).toContain(turnStatusText("stopped"));
  });

  it("retains the status badge on historical Session turns without LiveStatus", async () => {
    endpoint.get("/v2/session/turns/hist-1", () =>
      jsonResponse(
        makeInteractionsPage({
          ref: "session:turn/hist-1",
          turn_id: "hist-1",
          day: "2026-09-28",
          status: "answered",
          result: { request_id: "hist-1", turn_id: "hist-1", active_day: "2026-09-28", status: "answered" },
          items: [
            makeInteraction({ id: "i-1", role: "user.input", text: "hello" }),
            makeInteraction({ id: "a-1", role: "agent.output", text: "hi" }),
          ],
        }),
      ),
    );
    await act(async () => {
      await openSessionTurn(epoch, "hist-1", "2026-09-28");
    });
    await renderChat();
    const footer = container.querySelector("[data-turn-footer]") as HTMLElement | null;
    expect(footer?.textContent).toContain(turnStatusText("answered"));
  });
});
