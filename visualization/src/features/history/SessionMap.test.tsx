// @vitest-environment jsdom
import { t } from "../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { JsonObject, JsonValue } from "../../api/v2/types";
import {
  FakeEndpoint,
  jsonResponse,
  makeInteractionsPage,
  makeStatus,
  queryOf,
  resetAppStores,
  wireConnectedStores,
} from "../../app/testing";
import { useAppStore } from "../../store/appStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { useTurnStore } from "../../store/turnStore";
import { resetTurnController } from "../chat/turnController";
import { useResourceTargets } from "../resources/targetsStore";
import { useWorkspacePage } from "../workspace/store";
import { SessionMapPanel } from "./SessionMapPanel";
import { SessionRefPanel } from "./SessionRefPanel";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = "2026-09-28";

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let epoch: number;

beforeEach(() => {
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

function child(ref: string, title: string, clue = ""): JsonObject {
  return { kind: "child", ref, title, clue };
}

/**
 * The map root hints with the owner's English titles, deliberately
 * unordered — the panel sorts sections and localizes the stable group refs.
 */
const MAP_ITEMS: JsonValue[] = [
  child("session:annotations", "All annotations"),
  child("session:history", "All history", "1"),
  child("session:topics", "Topics"),
  child("session:unclassified", "Unclassified Turns"),
];

function mapRoute(items: JsonValue[] = MAP_ITEMS) {
  endpoint.get("/v2/session/map", () =>
    jsonResponse({ ref: "session:map", kind: "session_map", items }),
  );
}

/**
 * Inspect pages keyed by ref. A history page may split into two
 * continuation pages via `{ "": page1, c2: page2 }` — pass a record of
 * continuation → page for that.
 */
function inspectRoute(
  pages: Record<string, JsonObject | Record<string, JsonObject>>,
) {
  endpoint.get("/v2/session/inspect", (request) => {
    const ref = queryOf(request, "ref") ?? "session:map";
    const entry = pages[ref];
    if (entry !== undefined && !("kind" in entry || "items" in entry)) {
      const token = queryOf(request, "continuation") ?? "";
      const page = (entry as Record<string, JsonObject>)[token];
      if (page !== undefined) return jsonResponse(page);
    }
    if (entry !== undefined && "items" in entry) {
      return jsonResponse(entry);
    }
    return jsonResponse({ ref, kind: "session_list", items: [] });
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`button "${text}" not rendered`);
  return button as HTMLButtonElement;
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function renderAndSettle(element: React.ReactElement) {
  await act(async () => {
    root.render(element);
  });
}

const TOPIC_HINT = child(
  "session:node/n1",
  "Release plan",
  "active: Discussed the rollout",
);
const HISTORY_HINT = child(
  "session:turn/2026-09-28/1",
  "Summarize the release plan",
  "answered",
);
const RETRACTED_HINT = child(
  "session:edge/e1",
  "clarifies → Summarize the release plan",
  "retracted: superseded by a newer note",
);

describe("SessionMapPanel", () => {
  it("renders the grouped sections and mounts interpretations on demand", async () => {
    mapRoute();
    inspectRoute({
      "session:topics": { ref: "session:topics", items: [TOPIC_HINT] },
      "session:history": { ref: "session:history", items: [HISTORY_HINT] },
      "session:annotations": {
        ref: "session:annotations",
        items: [RETRACTED_HINT],
      },
    });
    await renderAndSettle(<SessionMapPanel epoch={epoch} day={DAY} />);

    // Section order: topics → unclassified → history → annotations, each
    // under its localized group title.
    const text = container.textContent ?? "";
    const topics = t("history.groupTopics");
    const unclassified = t("history.groupUnclassified");
    const history = t("history.groupHistory");
    const annotations = t("history.groupAnnotations");
    expect(text).not.toContain("Unclassified Turns");
    expect(text.indexOf(topics)).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(topics)).toBeLessThan(text.indexOf(unclassified));
    expect(text.indexOf(unclassified)).toBeLessThan(text.indexOf(history));
    expect(text.indexOf(history)).toBeLessThan(text.indexOf(annotations));
    // Topics open eagerly; the unclassified empty line is its own message.
    expect(text).toContain("Release plan");
    expect(text).toContain(
      t("history.allTurnsCovered"),
    );
    // The interpretations list stays unloaded until the section is expanded.
    const seenRefs = () =>
      endpoint.calls("/v2/session/inspect").map((call) => queryOf(call, "ref"));
    expect(seenRefs()).toContain("session:topics");
    expect(seenRefs()).toContain("session:unclassified");
    expect(seenRefs()).toContain("session:history");
    expect(seenRefs()).not.toContain("session:annotations");

    await act(async () => {
      buttonByText(t("history.groupAnnotations")).click();
    });
    expect(seenRefs()).toContain("session:annotations");
    // A retracted annotation hint keeps its status visible.
    const row = buttonByText("clarifies → Summarize the release plan");
    expect(row.querySelector(".line-through")).not.toBeNull();
    expect(row.textContent).toContain(t("history.retracted"));
    expect(row.textContent).toContain("superseded by a newer note");
  });

  it("shows the single empty state when the day has no committed turns", async () => {
    mapRoute();
    inspectRoute({});
    await renderAndSettle(<SessionMapPanel epoch={epoch} day={DAY} />);
    expect(container.textContent).toContain(
      t("history.noCompletedOn", { day: DAY }),
    );
    expect(container.textContent).not.toContain("No topics yet");
  });

  it("keeps the sections when facts exist but no topic covers them", async () => {
    mapRoute();
    inspectRoute({
      "session:history": { ref: "session:history", items: [HISTORY_HINT] },
    });
    await renderAndSettle(<SessionMapPanel epoch={epoch} day={DAY} />);
    expect(container.textContent).toContain(
      t("history.noTopicsHint"),
    );
    expect(container.textContent).not.toContain("No completed conversations");
  });

  it("pushes a topic's own inspect page from its hint", async () => {
    mapRoute();
    inspectRoute({
      "session:topics": { ref: "session:topics", items: [TOPIC_HINT] },
      "session:history": { ref: "session:history", items: [HISTORY_HINT] },
    });
    await renderAndSettle(<SessionMapPanel epoch={epoch} day={DAY} />);
    await act(async () => {
      buttonByText("Release plan").click();
    });
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].key.startsWith(`session-ref:${DAY}:session:node/n1:`)).toBe(
      true,
    );
    expect(entries[0].subtitle).toBe("session:node/n1");
  });

  it("flattens a multi-part reply clue and marks the inspect affordance with its own icon", async () => {
    mapRoute();
    inspectRoute({
      "session:unclassified": {
        ref: "session:unclassified",
        items: [
          child(
            "session:turn/2026-09-28/1",
            `${DAY} · answered`,
            "Which option? / Option B (opt_b)\nThe second option\nreply comment",
          ),
        ],
      },
      "session:history": { ref: "session:history", items: [HISTORY_HINT] },
    });
    await renderAndSettle(<SessionMapPanel epoch={epoch} day={DAY} />);

    // Question, picked option, description and comment never run together.
    expect(container.textContent).toContain(
      "Which option? · Option B (opt_b) · The second option · reply comment",
    );
    // The card body opens the conversation (chevron); the adjacent button
    // drills into the recorded facts and carries a distinct panel icon.
    const inspect = container.querySelector(
      `button[aria-label="${t("history.inspectRecordedFacts")}"]`,
    ) as HTMLButtonElement | null;
    expect(inspect).not.toBeNull();
    expect(inspect!.querySelector("svg.lucide-panel-right-open")).not.toBeNull();
    expect(inspect!.querySelector("svg.lucide-chevron-right")).toBeNull();
  });

  it("localizes owner turn groups and shows only the per-day sequence in ref pills", async () => {
    mapRoute();
    inspectRoute({
      "session:unclassified": {
        ref: "session:unclassified",
        items: [child("session:turn/2026-09-28/3", `${DAY} · answered`, "hello")],
      },
      "session:history": {
        ref: "session:history",
        items: [
          child("session:history/0", "Turn group", "Turns 1–16"),
          child("session:history/16", "Turn group", "Turns 17–20"),
        ],
      },
    });
    await renderAndSettle(<SessionMapPanel epoch={epoch} day={DAY} />);

    const text = container.textContent ?? "";
    expect(text).not.toContain("Turn group");
    expect(text).toContain(t("history.turnGroup"));
    expect(text).toContain(t("history.turnRange", { start: 1, end: 16 }));
    expect(text).toContain(t("history.turnRange", { start: 17, end: 20 }));
    const pills = Array.from(container.querySelectorAll("code"));
    const turnPill = pills.find((pill) => pill.title === "session:turn/2026-09-28/3");
    expect(turnPill?.textContent).toBe("#3");
  });

  it("opens a history conversation from its hint", async () => {
    endpoint.get("/v2/session/turns/2026-09-28/1", () =>
      jsonResponse(
        makeInteractionsPage({
          ref: "session:turn/2026-09-28/1",
          turn_id: "2026-09-28/1",
          day: DAY,
        }),
      ),
    );
    mapRoute();
    inspectRoute({
      "session:history": { ref: "session:history", items: [HISTORY_HINT] },
    });
    await renderAndSettle(<SessionMapPanel epoch={epoch} day={DAY} />);
    await act(async () => {
      buttonByText("Summarize the release plan").click();
    });
    expect(useTurnStore.getState().turnId).toBe("2026-09-28/1");
    expect(useTurnStore.getState().historyView).toBe(true);
  });

  it("locates within the day from the query box", async () => {
    mapRoute();
    inspectRoute({});
    await renderAndSettle(<SessionMapPanel epoch={epoch} day={DAY} />);
    const input = container.querySelector(
      `input[placeholder="${t("history.locateDay")}"]`,
    ) as HTMLInputElement;
    typeInto(input, "rollout");
    await act(async () => {
      buttonByText(t("settings.overview.locate")).click();
    });
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].key).toContain(":query:");
    expect(entries[0].title).toBeDefined();
  });

  it("continues a section with its continuation token", async () => {
    mapRoute();
    inspectRoute({
      "session:history": {
        "": {
          ref: "session:history",
          items: [HISTORY_HINT],
          next_continuation: "c2",
        },
        c2: {
          ref: "session:history",
          items: [child("session:turn/2026-09-28/1er", "An older conversation")],
        },
      },
    });
    await renderAndSettle(<SessionMapPanel epoch={epoch} day={DAY} />);
    expect(container.textContent).not.toContain("An older conversation");
    await act(async () => {
      buttonByText(t("common.showMore")).click();
    });
    expect(container.textContent).toContain("An older conversation");
    const calls = endpoint
      .calls("/v2/session/inspect")
      .filter((call) => queryOf(call, "ref") === "session:history");
    expect(calls).toHaveLength(2);
    expect(queryOf(calls[1], "continuation")).toBe("c2");
  });
});

// ---------------------------------------------------------------------------
// SessionRefPanel — one inspect page (topic, edge, turn, fact)
// ---------------------------------------------------------------------------

const NODE_PAGE: JsonObject = {
  ref: "session:node/n1",
  kind: "session_annotation",
  items: [
    {
      basis: "interpretation",
      ref: "session:node/n1",
      kind: "thread",
      title: "Release plan",
      body: "Discussed the rollout",
      turn_refs: ["session:turn/2026-09-28/1"],
      source_refs: ["session:turn/2026-09-28/1#output"],
      status: "active",
    },
    {
      // Kernel DisclosurePage.render stamps the page `ref` onto `related` slices.
      basis: "interpretation",
      ref: "session:node/n1",
      source: "session:node/n1",
      target: "session:node/n2",
      relation: "clarifies",
      status: "active",
    },
    child("session:turn/2026-09-28/1", "Member Turn", ""),
    { kind: "source", ref: "session:turn/2026-09-28/1#output" },
  ],
};

describe("SessionRefPanel", () => {
  it("renders a topic page: interpretation, member turns, related edge and evidence", async () => {
    inspectRoute({ "session:node/n1": NODE_PAGE });
    await renderAndSettle(
      <SessionRefPanel epoch={epoch} day={DAY} targetRef="session:node/n1" />,
    );

    const text = container.textContent ?? "";
    expect(text).toContain("Release plan");
    expect(text).toContain("Discussed the rollout");
    expect(text).toContain("thread");
    expect(text).toContain(t("history.interpretation"));
    expect(text).toContain(t("history.relations"));
    expect(text).toContain("clarifies");
    expect(text).toContain(t("trace.content"));
    // Member turn is already present as a HintRow under Content, so the header card omits duplicate chips.
    expect(text).toContain(t("history.memberTurn"));
    expect(text).toContain("#1");
    expect(text).toContain(t("history.evidence"));
    // Covered source_refs appear once under the page-level Evidence section in same-day short form.
    const evidenceChips = Array.from(container.querySelectorAll("button")).filter(
      (candidate) => candidate.textContent?.includes("#1 · output"),
    );
    expect(evidenceChips).toHaveLength(1);
    await act(async () => {
      buttonByText("#1 · output").click();
    });
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0].subtitle).toBe("session:turn/2026-09-28/1#output");
  });

  it("marks a retracted interpretation without hiding it", async () => {
    inspectRoute({
      "session:node/n1": {
        ref: "session:node/n1",
        kind: "session_annotation",
        items: [
          {
            basis: "interpretation",
            ref: "session:node/n1",
            kind: "note",
            title: "Old idea",
            body: "superseded",
            source_refs: [],
            status: "retracted",
          },
        ],
      },
    });
    await renderAndSettle(
      <SessionRefPanel epoch={epoch} day={DAY} targetRef="session:node/n1" />,
    );
    const title = Array.from(container.querySelectorAll("div")).find(
      (node) => node.textContent === "Old idea",
    );
    expect(title?.className).toContain("line-through");
    expect(container.textContent).toContain(t("history.retracted"));
  });

  it("re-reads the same scope with the locate query and clears it", async () => {
    inspectRoute({
      "session:node/n1": {
        ref: "session:node/n1",
        kind: "session_query",
        items: [child("session:turn/2026-09-28/1", "Located", "rollout")],
      },
    });
    await renderAndSettle(
      <SessionRefPanel
        epoch={epoch}
        day={DAY}
        targetRef="session:node/n1"
        initialQuery="rollout"
      />,
    );
    const calls = () =>
      endpoint
        .calls("/v2/session/inspect")
        .filter((call) => queryOf(call, "ref") === "session:node/n1");
    expect(queryOf(calls()[0], "query")).toBe("rollout");
    expect(container.textContent).toContain(`${t("history.locateLabel")}rollout`);
    expect(container.textContent).toContain("Located");

    await act(async () => {
      buttonByText(t("history.clear")).click();
    });
    const all = calls();
    expect(all).toHaveLength(2);
    expect(queryOf(all[1], "query")).toBeNull();
    expect(container.textContent).not.toContain("Locate: rollout");
  });

  it("renders a committed turn page with facts and opens the conversation", async () => {
    endpoint.get("/v2/session/turns/2026-09-28/1", () =>
      jsonResponse(
        makeInteractionsPage({
          ref: "session:turn/2026-09-28/1",
          turn_id: "2026-09-28/1",
          day: DAY,
        }),
      ),
    );
    inspectRoute({
      "session:turn/2026-09-28/1": {
        ref: "session:turn/2026-09-28/1",
        kind: "session_turn",
        items: [
          {
            kind: "session_turn",
            ref: "session:turn/2026-09-28/1",
            day: DAY,
            status: "answered",
          },
          {
            kind: "interaction",
            id: "input/0",
            role: "user.input",
            ref: "session:turn/2026-09-28/1#input/0",
            text: "Summarize the release plan",
          },
          {
            kind: "interaction",
            id: "output",
            role: "agent.output",
            ref: "session:turn/2026-09-28/1#output",
            text: "Here is the summary…",
          },
          {
            kind: "session_action",
            ref: "session:turn/2026-09-28/1#actions/0",
            turn_ref: "session:turn/2026-09-28/1",
            action: "shell.exec",
            request: { command: "ls" },
            outcome: "success",
          },
          {
            kind: "relation",
            source: "session:turn/2026-09-28/1",
            target: "session:turn/2026-09-28/1#input/0",
            relation: "contains",
            basis: "fact",
          },
        ],
      },
    });
    await renderAndSettle(
      <SessionRefPanel epoch={epoch} day={DAY} targetRef="session:turn/2026-09-28/1" />,
    );

    const text = container.textContent ?? "";
    expect(text).toContain(t("history.committedTurn"));
    expect(text).toContain(t("protocol.runtime.answered"));
    expect(text).toContain(t("history.you"));
    expect(text).toContain("Summarize the release plan");
    expect(text).toContain("Here is the summary…");
    expect(text).toContain("shell.exec");
    expect(text).toContain("success");
    expect(text).toContain(t("history.relations"));
    expect(text).toContain("contains");

    await act(async () => {
      buttonByText(t("history.openConversation")).click();
    });
    expect(useTurnStore.getState().turnId).toBe("2026-09-28/1");
    expect(useTurnStore.getState().historyView).toBe(true);
  });

  it("reports an exhausted empty page without inventing content", async () => {
    inspectRoute({
      "session:node/n1": { ref: "session:node/n1", items: [] },
    });
    await renderAndSettle(
      <SessionRefPanel epoch={epoch} day={DAY} targetRef="session:node/n1" />,
    );
    expect(container.textContent).toContain(
      t("history.noReferenceRecords"),
    );
  });

  it("renders structured search and inspect recollections on both turn and action leaf pages, keeps content_slice plain, and forwards historical ResourceOrigin", async () => {
    useWorkspacePage.setState({ day: null, ref: null, fragment: null });
    endpoint.get("/v2/resources/resolve", (request) => {
      const ref = queryOf(request, "ref");
      const day = queryOf(request, "day");
      const turnId = queryOf(request, "turn_id");
      const originRef = queryOf(request, "origin_ref");
      if (ref === "memory:current") {
        return jsonResponse({
          kind: "memory",
          locator: { ref: "memory:daily/2026-09-28", day: day ?? undefined },
          capabilities: ["read"],
          resolved_from: `${ref}@${turnId}`,
        });
      }
      return jsonResponse({
        kind: "home",
        locator: { ref: `${originRef}/../sub.md`, view: "effective" },
        capabilities: ["read"],
        resolved_from: ref ?? "",
      });
    });

    const longExcerpt =
      "Saved evidence excerpt preserving all 180 characters without extra truncation:Context slots partition Background, Trace, and Working state across immutable day boundaries.";
    const turnSearchInteraction: JsonObject = {
      kind: "interaction",
      id: "session:turn/2026-09-28/1#action/0",
      role: "agent.action",
      ref: "session:turn/2026-09-28/1#action/0",
      action: "workspace.search",
      outcome: "success",
      request: { source: { kind: "query", scope: "all", query: "context" } },
      result: {
        searched: true,
        source: "query",
        scope: { kind: "directory", ref: "workspace:docs" },
        shown: 5,
        has_more: true,
        incomplete_source: true,
        selected: [
          {
            ref: "workspace:docs/plan.md#L10-L24",
            title: "Release Architecture",
            excerpt: longExcerpt,
          },
          {
            ref: "mcp:docs/read",
            title: "read",
            excerpt: "Read documentation section",
          },
        ],
      },
      narrative: "RAW_SEARCH_NARRATIVE_MUST_NOT_REPEAT",
      title: "agent.action",
      coverage: { start: 0, end: 240, total: 240, complete: true },
    };

    const leafInspectFact: JsonObject = {
      kind: "session_action",
      ref: "session:turn/2026-09-28/1#action/1",
      turn_ref: "session:turn/2026-09-28/1",
      action: "home.inspect",
      outcome: "success",
      request: { ref: "home:top/skills/guide.md", view: "direct_refs" },
      result: {
        inspected: true,
        ref: "home:top/skills/guide.md",
        title: "guide.md",
        view: "direct_refs",
        item_count: 3,
        partial_count: 1,
        has_more: true,
        coverage: [
          {
            ref: "memory:current",
            title: "Active day memory",
            clue: "Line 8",
            coverage: { start: 0, end: 48, total: 120, complete: false },
          },
          {
            ref: "sub.md",
            title: "Relative guide",
            clue: "Line 14",
            coverage: { start: 0, end: 32, total: 32, complete: true },
          },
        ],
      },
      narrative: "RAW_INSPECT_NARRATIVE_MUST_NOT_REPEAT",
      title: "home.inspect",
      coverage: { start: 0, end: 310, total: 310, complete: true },
    };

    const slicedActionPage: JsonObject = {
      ref: "session:turn/2026-09-28/1#action/2",
      kind: "session_detail",
      items: [
        {
          kind: "content_slice",
          source_kind: "session_action",
          ref: "session:turn/2026-09-28/1#action/2",
          title: "workspace.search",
          text: "Sliced partial search narrative chunk",
          coverage: { start: 0, end: 37, total: 120, complete: false },
        },
      ],
      next_continuation: "slice_2",
    };

    inspectRoute({
      "session:turn/2026-09-28/1": {
        ref: "session:turn/2026-09-28/1",
        kind: "session_turn",
        items: [
          {
            kind: "session_turn",
            ref: "session:turn/2026-09-28/1",
            day: DAY,
            status: "answered",
          },
          turnSearchInteraction,
        ],
      },
      "session:turn/2026-09-28/1#action/1": {
        ref: "session:turn/2026-09-28/1#action/1",
        kind: "session_detail",
        items: [leafInspectFact],
      },
      "session:turn/2026-09-28/1#action/2": {
        "": slicedActionPage,
        slice_2: {
          ref: "session:turn/2026-09-28/1#action/2",
          kind: "session_detail",
          items: [
            {
              kind: "content_slice",
              source_kind: "session_action",
              ref: "session:turn/2026-09-28/1#action/2",
              title: "workspace.search",
              text: "Remaining slice tail",
              coverage: { start: 37, end: 120, total: 120, complete: true },
            },
          ],
        },
      },
    });

    // 1. Turn page (`interaction` + `role: agent.action` with `narrative`)
    await renderAndSettle(
      <SessionRefPanel epoch={epoch} day={DAY} targetRef="session:turn/2026-09-28/1" />,
    );
    const turnText = container.textContent ?? "";
    expect(turnText).toContain("workspace.search");
    expect(turnText).toContain("workspace:docs");
    expect(turnText).toContain(t("trace.searchShownCount", { count: 5 }));
    expect(turnText).toContain(t("trace.searchRetainedCount", { count: 2 }));
    expect(turnText).toContain(t("trace.searchRecollectionOmitted", { count: 3 }));
    expect(turnText).toContain(t("trace.recollectionHadMore"));
    expect(turnText).toContain(t("trace.sourceTruncated"));
    expect(turnText).toContain("Release Architecture");
    expect(turnText).toContain("workspace:docs/plan.md#L10-L24");
    expect(turnText).toContain(longExcerpt);
    expect(turnText).toContain("mcp:docs/read");
    expect(turnText).not.toContain("RAW_SEARCH_NARRATIVE_MUST_NOT_REPEAT");

    // Non-routable MCP tool ref degrades quietly to plain text (never a button).
    const mcpButtons = Array.from(container.querySelectorAll("button")).filter(
      (btn) => btn.textContent?.includes("mcp:docs/read"),
    );
    expect(mcpButtons).toHaveLength(0);

    // Raw facts collapsible stays available on demand.
    await act(async () => {
      buttonByText(t("history.facts")).click();
    });
    expect(container.textContent).toContain("RAW_SEARCH_NARRATIVE_MUST_NOT_REPEAT");

    // Clicking historical workspace: ref lands on archived DAY (not today's workspace).
    await act(async () => {
      buttonByText("workspace:docs/plan.md#L10-L24").click();
    });
    expect(useAppStore.getState().activeTab).toBe("workspace");
    expect(useWorkspacePage.getState().day).toBe(DAY);
    expect(useWorkspacePage.getState().ref).toBe("workspace:docs/plan.md");
    expect(useWorkspacePage.getState().fragment).toBe("L10-L24");

    // 2. `#action/1` leaf page (`session_action` + `inspected: true` with `narrative`)
    await renderAndSettle(
      <SessionRefPanel
        epoch={epoch}
        day={DAY}
        targetRef="session:turn/2026-09-28/1#action/1"
      />,
    );
    const leafText = container.textContent ?? "";
    expect(leafText).toContain("home.inspect");
    expect(leafText).toContain(t("trace.inspectRecollection"));
    expect(leafText).toContain("guide.md · home:top/skills/guide.md");
    expect(leafText).toContain("Active day memory");
    expect(leafText).toContain("memory:current");
    expect(leafText).not.toContain("RAW_INSPECT_NARRATIVE_MUST_NOT_REPEAT");

    // Dynamic `memory:current` forwards both `day` and extracted `turn_id` to `/v2/resources/resolve`.
    await act(async () => {
      buttonByText("memory:current").click();
    });
    const resolveCalls = endpoint.calls("/v2/resources/resolve");
    expect(resolveCalls).toHaveLength(1);
    expect(queryOf(resolveCalls[0]!, "ref")).toBe("memory:current");
    expect(queryOf(resolveCalls[0]!, "day")).toBe(DAY);
    expect(queryOf(resolveCalls[0]!, "turn_id")).toBe("2026-09-28/1");
    expect(queryOf(resolveCalls[0]!, "origin_ref")).toBe("home:top/skills/guide.md");
    expect(useAppStore.getState().activeTab).toBe("memory");
    expect(useResourceTargets.getState().memory?.ref).toBe("memory:daily/2026-09-28");

    // Relative ref inside inspected document forwards the inspected document's `origin_ref`.
    await act(async () => {
      buttonByText("sub.md").click();
    });
    const secondResolve = endpoint.calls("/v2/resources/resolve")[1]!;
    expect(queryOf(secondResolve, "ref")).toBe("sub.md");
    expect(queryOf(secondResolve, "origin_ref")).toBe("home:top/skills/guide.md");
    expect(queryOf(secondResolve, "turn_id")).toBe("2026-09-28/1");

    // 3. `content_slice` page stays plain slice text + coverage + DisclosurePage pager.
    await renderAndSettle(
      <SessionRefPanel
        epoch={epoch}
        day={DAY}
        targetRef="session:turn/2026-09-28/1#action/2"
      />,
    );
    expect(container.textContent).toContain("Sliced partial search narrative chunk");
    expect(container.textContent).not.toContain(t("trace.inspectRecollection"));
    await act(async () => {
      buttonByText(t("common.showMore")).click();
    });
    expect(container.textContent).toContain("Remaining slice tail");
  });

  it("renders complete pure-document items carrying only text and total_lines without falling back to JsonTree", async () => {
    inspectRoute({
      "memory:entity/project": {
        ref: "memory:entity/project",
        kind: "content",
        view: "content",
        items: [
          {
            ref: "memory:entity/project",
            title: "project",
            text: "Pure document body without narrative",
            coverage: {
              start: 0,
              end: 36,
              total: 36,
              complete: true,
              start_line: 1,
              end_line: 8,
              total_lines: 40,
            },
          },
        ],
      },
    });
    await renderAndSettle(
      <SessionRefPanel
        epoch={epoch}
        day={DAY}
        targetRef="memory:entity/project"
      />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("project");
    expect(text).toContain("Pure document body without narrative");
    expect(text).toContain(
      t("history.lineCoverageTotal", { start: 1, end: 8, total: 40 }),
    );
    expect(text).not.toContain("total_lines");

    // Non-Markdown source file slices preserve line numbers and `#` comments.
    inspectRoute({
      "workspace_archive:2026-09-28/src/worker.py#L5-L6": {
        ref: "workspace_archive:2026-09-28/src/worker.py#L5-L6",
        kind: "content",
        view: "content",
        items: [
          {
            kind: "content_slice",
            ref: "workspace_archive:2026-09-28/src/worker.py#L5-L6",
            title: "worker.py",
            text: "# worker comment\nrun()\n",
            coverage: {
              start: 0,
              end: 23,
              total: 120,
              complete: false,
              start_line: 5,
              end_line: 6,
              total_lines: 30,
            },
          },
        ],
      },
    });
    await renderAndSettle(
      <SessionRefPanel
        epoch={epoch}
        day={DAY}
        targetRef="workspace_archive:2026-09-28/src/worker.py#L5-L6"
      />,
    );
    expect(
      [...container.querySelectorAll("[data-line-number]")].map((node) => node.textContent),
    ).toEqual(["5", "6"]);
    expect(container.querySelector("h1")).toBeNull();

    // Real backend `session_input` items always carry `narrative`: attachments must still render!
    inspectRoute({
      "session:turn/2026-09-28/1#input/0": {
        ref: "session:turn/2026-09-28/1#input/0",
        kind: "content",
        view: "content",
        items: [
          {
            kind: "session_input",
            ref: "session:turn/2026-09-28/1#input/0",
            narrative: "User attached an expired screenshot.",
            attachments: ["workspace:inputs/0915-T01-01.png"],
            attachment_locators: [
              { ref: "workspace:inputs/0915-T01-01.png", day: "2026-09-28" },
            ],
            attachment_status: "expired",
          },
        ],
      },
    });
    await renderAndSettle(
      <SessionRefPanel
        epoch={epoch}
        day={DAY}
        targetRef="session:turn/2026-09-28/1#input/0"
      />,
    );
    expect(container.textContent).toContain("User attached an expired screenshot.");
    expect(
      container.querySelector('[data-testid="message-attachments-expired"]'),
    ).not.toBeNull();
  });
});
