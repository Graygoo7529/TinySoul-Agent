// @vitest-environment jsdom
import { t } from "../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { JsonObject } from "../../api/v2/json";
import {
  bodyJson,
  errorResponse,
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  queryOf,
  resetAppStores,
  wireConnectedStores,
} from "../../app/testing";
import { useResourceTargets } from "../resources/targetsStore";
import { useMemoryPage } from "./store";
import { MemoryPage } from "./MemoryPage";
import { useAppStore } from "../../store/appStore";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ACTIVE = "2026-09-29";
const ARCHIVE = "2026-09-28";

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let scrollSpy: ReturnType<typeof vi.fn>;
let originalScrollIntoView: typeof Element.prototype.scrollIntoView;

beforeEach(() => {
  resetAppStores();
  useMemoryPage.setState({
    navTab: "recent",
    section: "active",
    stageMode: "document",
    starPodCollapsed: false,
    activeDay: null,
    activeFragment: null,
    activeDirectRefs: [],
    kind: null,
    ref: null,
    fragment: null,
    currentDirectRefs: [],
    currentMeta: null,
    rightPanel: "none",
  });
  useResourceTargets.setState({ home: null, memory: null });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  endpoint = new FakeEndpoint();
  wireConnectedStores(endpoint, makeStatus({ activeDay: ACTIVE }));
  endpoint.get("/v2/days", () =>
    jsonResponse({
      items: [
        { day: ACTIVE, active: true },
        { day: ARCHIVE, active: false },
      ],
      next_before: null,
    }),
  );
  endpoint.get("/v2/memory/catalog", () =>
    jsonResponse({ items: [], next_continuation: null }),
  );
  scrollSpy = vi.fn();
  originalScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollSpy as never;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Element.prototype.scrollIntoView = originalScrollIntoView;
  vi.restoreAllMocks();
  resetAppStores();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function activePage(
  day: string,
  chunks: { ref: string; text: string }[],
): JsonObject {
  return {
    ref: "memory:current",
    view: "content",
    items: chunks,
    metadata: { day, locator: { ref: "memory:current", day } },
  };
}

function documentPage(
  ref: string,
  metadata: Partial<JsonObject> = {},
  chunks: { ref: string; text: string }[] = [
    { ref: `${ref}#L1-L2`, text: "Document body.\n" },
  ],
  references: string[] = [],
): JsonObject {
  return {
    ref: ref,
    view: "content",
    items: [...chunks, ...references.map((target) => ({ kind: "child", ref: target, title: "Project", text: "Related project" }))],
    metadata: {
      kind: "entity",
      status: "active",
      display: ref.split("/").pop() ?? ref,
      resolution_chain: [ref],
      locator: { ref },
      ...metadata,
    },
  };
}

function catalogItem(ref: string, kind: string, extra: Partial<JsonObject> = {}): JsonObject {
  return {
    ref,
    kind,
    display: ref.split("/").pop() ?? ref,
    status: "active",
    redirect_to: null,
    locator: { ref },
    ...extra,
  };
}

function memorySearchAction(): JsonObject {
  return {
    id: "memory.search",
    tool: {
      description: "Search memory",
      schema: {
        oneOf: [
          {
            properties: {
              source: {
                oneOf: [
                  {
                    properties: {
                      kind: { enum: ["query"] },
                      query: {
                        oneOf: [
                          { type: "string" },
                          { type: "object", properties: { document_ref: { type: "string" } } },
                        ],
                      },
                    },
                  },
                  { properties: { kind: { enum: ["backlinks"] }, anchor_ref: { type: "string" } } },
                ],
              },
            },
          },
        ],
      },
    },
    retrieval: {
      scope: { enum: ["all", "daily", "entity", "concept", "fact", "note"] },
      where: { properties: {} },
      sources: ["query", "backlinks", "directory", "refs", "result"],
      operations: ["select", "rerank", "filter"],
      query: { channels: ["lexical", "embedding"] },
      steps: {},
      max_steps: 2,
      page: { max_items: 50, max_chars: 40000 },
    },
  };
}

async function renderPage(): Promise<void> {
  await act(async () => {
    root.render(<MemoryPage />);
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === text ||
      candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`button "${text}" not rendered`);
  return button as HTMLButtonElement;
}

// ---------------------------------------------------------------------------
// Active memory
// ---------------------------------------------------------------------------

describe("MemoryPage active memory", () => {
  it("reads the active Memory.md, copies its locator ref, and re-reads on a day change", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    endpoint.get("/v2/memory/active", () =>
      jsonResponse(activePage(ACTIVE, [{ ref: "memory:current#L1-L1", text: "Today I learned.\n" }])),
    );
    await renderPage();
    expect(container.textContent).toContain("Today I learned.");
    expect(container.textContent).toContain(t("memory.activeDate", { day: ACTIVE }));
    expect(container.textContent).toContain("memory:current");
    const copyBtn = container.querySelector(
      `button[aria-label="${t("workspace.copyRef", { ref: "memory:current" })}"]`,
    ) as HTMLButtonElement | null;
    expect(copyBtn).not.toBeNull();
    await act(async () => {
      copyBtn!.click();
    });
    expect(writeText).toHaveBeenCalledWith("memory:current");
    const reads = endpoint.calls("/v2/memory/active");
    expect(reads).toHaveLength(1);
    expect(queryOf(reads[0], "day")).toBeNull();

    // Binding an archive day via the compact calendar popover re-reads with the day parameter.
    const dayTrigger = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("memory.memoryDay")}"]`,
    );
    expect(dayTrigger).not.toBeNull();
    expect(dayTrigger?.getAttribute("data-archived")).toBe("false");
    await act(async () => {
      dayTrigger!.click();
    });
    const archiveOption = document.body.querySelector<HTMLButtonElement>(
      `[data-day-option="${ARCHIVE}"]`,
    );
    expect(archiveOption).not.toBeNull();
    await act(async () => {
      archiveOption!.click();
    });
    expect(dayTrigger?.getAttribute("data-archived")).toBe("true");
    expect(dayTrigger?.textContent).toBe("");
    expect(dayTrigger?.title).toContain(ARCHIVE);
    const after = endpoint.calls("/v2/memory/active");
    expect(after).toHaveLength(2);
    expect(queryOf(after[1], "day")).toBe(ARCHIVE);
  });

  it("distinguishes an unarchived day from an empty Memory.md", async () => {
    endpoint.get("/v2/memory/active", (request) =>
      queryOf(request, "day") === ARCHIVE
        ? errorResponse(404, "resource.not_found")
        : jsonResponse(
            // The owner's empty document still delivers one empty chunk.
            activePage(ACTIVE, [{ ref: "memory:current#L1-L1", text: "" }]),
          ),
    );
    await renderPage();
    // The active day reads fine but is empty — a fact, not a failure.
    expect(container.textContent).toContain(t("memory.nothingRecordedYet"));

    await act(async () => {
      useMemoryPage.getState().setActiveDay(ARCHIVE);
    });
    await flush();
    expect(container.textContent).toContain(t("memory.archivedMemoryDay"));
  });
});

// ---------------------------------------------------------------------------
// Knowledge catalog
// ---------------------------------------------------------------------------

describe("MemoryPage knowledge catalog", () => {
  it("renders Recent Memories (settled Daily + linked knowledge + 3D star-map pod) and filters Library via the single kind popover button", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/memory/catalog", () =>
      jsonResponse({
        items: [
          catalogItem("memory:daily/2026-09-28", "daily", {
            updated_on: "2026-09-28",
            outgoing_refs: ["memory:concept/tinysoul"],
          }),
          catalogItem("memory:entity/project", "entity", {
            updated_on: "2026-09-29",
          }),
          catalogItem("memory:concept/tinysoul", "concept", {
            updated_on: "2026-09-28",
          }),
        ],
        next_continuation: null,
      }),
    );
    await renderPage();
    const activeCard = container.querySelector("[data-memory-active-card]");
    expect(activeCard).not.toBeNull();
    // Pinned today's active Memory.md row is named directly by YYYY-MM-DD without colored status dots
    expect(activeCard?.textContent).toContain(ACTIVE);
    expect(activeCard?.querySelector(".rounded-full")).toBeNull();
    const podSvg = container.querySelector('[data-memory-starmap="pod"]');
    expect(podSvg).not.toBeNull();
    // Deep-space pinpoint star-map omits permanent SVG <text> labels
    expect(podSvg?.querySelectorAll("text")).toHaveLength(0);
    // Duplicate sidebar organize button is removed (centralized in TopBar)
    expect(
      container.querySelector(`button[aria-label="${t("memory.organize")}"]`),
    ).toBeNull();
    expect(container.textContent).toContain("2026-09-28");
    expect(container.textContent).toContain("project");
    expect(container.textContent).toContain("tinysoul");
    expect(container.querySelector("svg.lucide-box")).not.toBeNull();
    expect(container.querySelector("svg.lucide-compass")).not.toBeNull();
    expect(container.querySelector('input[type="text"]')).toBeNull();
    expect(endpoint.calls("/v2/memory/catalog")).toHaveLength(1);

    // Switch to Library tab and filter by Entity via the single KindFilterPopoverButton
    await act(async () => {
      buttonByText(t("memory.persistent")).click();
    });
    const filterTrigger = container.querySelector<HTMLButtonElement>(
      "[data-kind-filter-trigger]",
    );
    expect(filterTrigger).not.toBeNull();
    await act(async () => {
      filterTrigger!.click();
    });
    const entityOption = document.body.querySelector<HTMLButtonElement>(
      '[data-kind-option="entity"]',
    );
    expect(entityOption).not.toBeNull();
    await act(async () => {
      entityOption!.click();
    });
    const reads = endpoint.calls("/v2/memory/catalog");
    expect(reads).toHaveLength(2);
    expect(queryOf(reads[1], "kind")).toBe("entity");

    // Expand full-stage 3D Star-Map and select a star node
    const expandStarBtn = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("memory.starmap.expand")}"]`,
    );
    expect(expandStarBtn).not.toBeNull();
    await act(async () => {
      expandStarBtn!.click();
    });
    expect(useMemoryPage.getState().stageMode).toBe("starmap");
    expect(container.querySelector('[data-memory-starmap="stage"]')).not.toBeNull();
    const starNode = container.querySelector<SVGGElement>(
      '[data-star-node="memory:concept/tinysoul"]',
    );
    expect(starNode).not.toBeNull();
    await act(async () => {
      starNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(useMemoryPage.getState().ref).toBe("memory:concept/tinysoul");
  });

  it("uses the same kind icon and Chinese label in the document header and switches back to Memory.md in one click", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/memory/catalog", () =>
      jsonResponse({ items: [catalogItem("memory:concept/tinysoul", "concept")], next_continuation: null }),
    );
    endpoint.get("/v2/memory/document", () =>
      jsonResponse(documentPage("memory:concept/tinysoul", { kind: "concept", display: "上下文容量治理" })),
    );
    await renderPage();
    await act(async () => {
      buttonByText("tinysoul").click();
    });
    await flush();
    expect(useMemoryPage.getState().section).toBe("persistent");
    // The selected catalog row is confirmed by the calm aurora sheath rim.
    expect(container.querySelector('button[title="memory:concept/tinysoul"]')?.className).toContain("aurora-sheath-calm");
    const title = container.querySelector('div[title="memory:concept/tinysoul"]');
    expect(title?.textContent).toBe("上下文容量治理");
    expect(title?.parentElement?.textContent).toContain(t("memory.scopeConcept"));
    expect(title?.parentElement?.querySelector("svg.lucide-compass")).not.toBeNull();
    expect(title?.parentElement?.querySelector("span.rounded.border")?.textContent).toBe("memory:concept/tinysoul");
    expect(
      title?.parentElement?.querySelector(
        `button[aria-label="${t("workspace.copyRef", { ref: "memory:concept/tinysoul" })}"]`,
      ),
    ).not.toBeNull();

    // Clicking the pinned active Memory.md card switches back immediately.
    await act(async () => {
      (container.querySelector("[data-memory-active-card]") as HTMLButtonElement).click();
    });
    expect(useMemoryPage.getState().section).toBe("active");
  });

  it("presents non-active statuses and redirects in Chinese in the Library tab without adding active badges", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/memory/catalog", () => jsonResponse({
      items: [
        catalogItem("memory:entity/project", "entity"),
        catalogItem("memory:entity/old-project", "entity", { status: "merged", redirect_to: "memory:entity/project" }),
        catalogItem("memory:concept/old-context", "concept", { status: "superseded", redirect_to: "memory:concept/context" }),
        catalogItem("memory:note/old-note", "note", { status: "retracted" }),
        catalogItem("memory:fact/legacy", "fact", { status: "legacy" }),
      ],
      next_continuation: null,
    }));
    await renderPage();
    await act(async () => {
      buttonByText(t("memory.persistent")).click();
    });
    const row = (ref: string) => container.querySelector(`button[title="${ref}"]`);
    expect(row("memory:entity/project")?.textContent).not.toContain("active");
    expect(row("memory:entity/old-project")?.textContent).toContain("已合并");
    expect(row("memory:entity/old-project")?.textContent).toContain(t("memory.redirect"));
    expect(row("memory:entity/old-project")?.textContent).not.toContain("merged");
    expect(row("memory:entity/old-project")?.textContent).not.toContain("redirect");
    expect(row("memory:concept/old-context")?.textContent).toContain("已被取代");
    expect(row("memory:note/old-note")?.textContent).toContain(t("history.retracted"));
    expect(row("memory:fact/legacy")?.textContent).toContain("legacy");
  });

  it("offers conversation or organize when the knowledge base is empty", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/memory/catalog", () =>
      jsonResponse({ items: [], next_continuation: null }),
    );
    endpoint.get("/v2/reflection", () =>
      jsonResponse({
        availability: {
          checked_day: ACTIVE,
          home_pending: false,
          home_change_count: 0,
          home_skill_memory_count: 0,
          memory_pending: false,
          memory_days: [],
          missing_daily_days: [],
          next_before: null,
          scanned_days: 0,
        },
      }),
    );
    await renderPage();
    expect(container.textContent).toContain(t("memory.persistentKnowledgeYet"));
    buttonByText(t("memory.startConversation"));
    buttonByText(t("memory.organize"));
  });
});

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

describe("MemoryPage documents", () => {
  it("keeps the redirect original and offers an explicit target entry", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/memory/catalog", () =>
      jsonResponse({ items: [catalogItem("memory:entity/old-project", "entity")], next_continuation: null }),
    );
    endpoint.get("/v2/memory/document", (request) =>
      queryOf(request, "ref") === "memory:entity/old-project"
        ? jsonResponse(
            documentPage("memory:entity/old-project", {
              status: "merged",
              display: "old-project",
              resolution_chain: ["memory:entity/old-project", "memory:entity/project"],
            }, undefined, ["memory:entity/project"]),
          )
        : jsonResponse(documentPage("memory:entity/project")),
    );
    useMemoryPage.setState({ section: "persistent", ref: "memory:entity/old-project" });
    await renderPage();
    await flush();

    // The original document stays on screen; the redirect is an entry, not
    // a silent swap.
    expect(container.textContent).toContain("已合并");
    expect(container.textContent).toContain(t("memory.redirectPrefix"));
    expect(container.textContent).toContain("memory:entity/project");
    expect(container.textContent).toContain("Document body.");
    let reads = endpoint.calls("/v2/memory/document");
    expect(reads).toHaveLength(1);

    await act(async () => {
      buttonByText(t("memory.openTarget")).click();
    });
    reads = endpoint.calls("/v2/memory/document");
    expect(reads).toHaveLength(2);
    expect(queryOf(reads[1], "ref")).toBe("memory:entity/project");
    expect(useMemoryPage.getState().ref).toBe("memory:entity/project");
    expect(container.textContent).not.toContain(t("memory.redirectPrefix"));
  });

  it("distinguishes a missing document from an empty one", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/memory/catalog", () =>
      jsonResponse({
        items: [
          catalogItem("memory:entity/gone", "entity"),
          catalogItem("memory:entity/empty", "entity"),
        ],
        next_continuation: null,
      }),
    );
    endpoint.get("/v2/memory/document", (request) =>
      queryOf(request, "ref") === "memory:entity/gone"
        ? errorResponse(404, "resource.not_found")
        : jsonResponse(
            // The owner's empty document still delivers one empty chunk.
            documentPage("memory:entity/empty", {}, [
              { ref: "memory:entity/empty#L1-L1", text: "" },
            ]),
          ),
    );
    useMemoryPage.setState({ section: "persistent", ref: "memory:entity/gone" });
    await renderPage();
    await flush();
    expect(container.textContent).toContain(t("memory.documentMissing"));

    await act(async () => {
      (container.querySelector('button[title="memory:entity/empty"]') as HTMLButtonElement).click();
    });
    expect(container.textContent).toContain(t("home.documentEmpty"));
    expect(container.textContent).not.toContain(t("memory.documentMissing"));
  });

  it("lists direct refs and runs backlinks only on an explicit request", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/memory/catalog", () =>
      jsonResponse({ items: [catalogItem("memory:entity/old-project", "entity")], next_continuation: null }),
    );
    endpoint.get("/v2/memory/document", () =>
      jsonResponse(
        documentPage("memory:entity/old-project", {
          status: "merged",
          display: "old-project",
          resolution_chain: ["memory:entity/old-project", "memory:entity/project"],
        }, undefined, ["memory:entity/project"]),
      ),
    );
    endpoint.get("/v2/config/actions", () =>
      jsonResponse({ scenario: "user", domains: ["memory"], actions: [memorySearchAction()] }),
    );
    endpoint.post("/v2/memory/search", () =>
      jsonResponse({
        result_handle: "sr:1",
        scope: "all",
        source: "backlinks",
        items: [
          {
            ref: "memory:daily/2026-09-28",
            title: "2026-09-28",
            rank: 1,
            evidence: [],
            content_coverage: "full",
            preview_coverage: "full",
            attributes: {},
          },
        ],
        coverage: { final_count: 1 },
        page: { offset: 0, count: 1, total: 1, continuation: null },
        continuation: null,
      }),
    );
    useMemoryPage.setState({ section: "persistent", ref: "memory:entity/old-project" });
    await renderPage();
    await flush();

    await act(async () => {
      (container.querySelector(`button[aria-label="${t("home.referencesBacklinks")}"]`) as HTMLButtonElement).click();
    });
    await flush();
    // Direct refs are read with the document — no search call yet; the owner
    // title/clue stay the primary text with the full ref as the locator.
    expect(container.textContent).toContain(t("resources.outgoing"));
    expect(container.textContent).toContain("Project");
    expect(container.textContent).toContain("Related project");
    expect(container.textContent).toContain("memory:entity/project");
    expect(endpoint.calls("/v2/memory/search", "POST")).toHaveLength(0);

    await act(async () => {
      buttonByText(t("resources.findBacklinks")).click();
    });
    const searches = endpoint.calls("/v2/memory/search", "POST");
    expect(searches).toHaveLength(1);
    expect(bodyJson(searches[0])).toMatchObject({
      source: { kind: "backlinks", scope: "all", anchor_ref: "memory:entity/old-project" },
      page: { limit: 20 },
    });
    expect(container.textContent).toContain("2026-09-28");
  });

  it("switches to the graph, fires backlinks once and re-anchors on roam", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/memory/catalog", () =>
      jsonResponse({ items: [catalogItem("memory:entity/old-project", "entity")], next_continuation: null }),
    );
    endpoint.get("/v2/memory/document", (request) => {
      const ref = new URL(request.url).searchParams.get("ref") ?? "memory:entity/old-project";
      return jsonResponse(
        documentPage(ref, {}, undefined, ref === "memory:entity/old-project" ? ["memory:entity/project"] : []),
      );
    });
    endpoint.get("/v2/config/actions", () =>
      jsonResponse({ scenario: "user", domains: ["memory"], actions: [memorySearchAction()] }),
    );
    endpoint.post("/v2/memory/search", () =>
      jsonResponse({
        result_handle: "sr:1",
        scope: "all",
        source: "backlinks",
        items: [
          {
            ref: "memory:daily/2026-09-28",
            title: "2026-09-28",
            rank: 1,
            evidence: [],
            content_coverage: "full",
            preview_coverage: "full",
            attributes: {},
          },
        ],
        coverage: { final_count: 1 },
        page: { offset: 0, count: 1, total: 1, continuation: null },
        continuation: null,
      }),
    );
    useMemoryPage.setState({ section: "persistent", ref: "memory:entity/old-project" });
    await renderPage();
    await flush();
    await act(async () => {
      (container.querySelector(`button[aria-label="${t("home.referencesBacklinks")}"]`) as HTMLButtonElement).click();
    });
    await flush();
    expect(endpoint.calls("/v2/memory/search", "POST")).toHaveLength(0);

    // Switching to the graph is the explicit ask: backlinks fire once.
    await act(async () => {
      buttonByText(t("resources.graph")).click();
    });
    await flush();
    expect(endpoint.calls("/v2/memory/search", "POST")).toHaveLength(1);
    expect(container.textContent).toContain("old-project");
    expect(container.textContent).toContain("2026-09-28");
    expect(container.textContent).toContain("Project");

    // Toggling back and forth reuses the loaded results.
    await act(async () => {
      buttonByText(t("resources.list")).click();
    });
    await act(async () => {
      buttonByText(t("resources.graph")).click();
    });
    await flush();
    expect(endpoint.calls("/v2/memory/search", "POST")).toHaveLength(1);

    // Roaming re-anchors the panel at the neighbor and queries its backlinks.
    await act(async () => {
      (container.querySelector('g[role="button"][aria-label*="memory:daily/2026-09-28"]') as SVGGElement)
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(useMemoryPage.getState().ref).toBe("memory:daily/2026-09-28");
    const searches = endpoint.calls("/v2/memory/search", "POST");
    expect(searches).toHaveLength(2);
    expect(bodyJson(searches[1])).toMatchObject({
      source: { kind: "backlinks", scope: "all", anchor_ref: "memory:daily/2026-09-28" },
    });
  });

  it("shows the real memory kind in search results without replacing titles or refs", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/config/actions", () =>
      jsonResponse({ scenario: "user", domains: ["memory"], actions: [memorySearchAction()] }),
    );
    endpoint.post("/v2/memory/search", () =>
      jsonResponse({
        result_handle: "sr:1",
        scope: "all",
        source: "query",
        items: [{
          ref: "memory:fact/context-owner",
          title: "Context owner 负责回收",
          rank: 1,
          evidence: [],
          content_coverage: "full",
          preview_coverage: "full",
          attributes: {},
        }],
        coverage: { final_count: 1 },
        page: { offset: 0, count: 1, total: 1, continuation: null },
        continuation: null,
      }),
    );
    await renderPage();
    const searchBtn = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("memory.search")}"]`,
    );
    expect(searchBtn).not.toBeNull();
    await act(async () => {
      searchBtn!.click();
    });
    await flush();
    const input = container.querySelector(`input[aria-label="${t("home.searchContent")}"]`) as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, "Context");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.trim() === t("resources.search"))!;
    await act(async () => {
      submit.click();
    });
    await flush();
    expect(container.textContent).toContain("Context owner 负责回收");
    expect(container.textContent).toContain("memory:fact/context-owner");
    expect(container.textContent).toContain(t("memory.scopeFact"));
    expect(container.querySelector("svg.lucide-circle-check")).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Organize memory
// ---------------------------------------------------------------------------

describe("MemoryPage organize", () => {
  function availability(overrides: Partial<JsonObject> = {}): JsonObject {
    return {
      availability: {
        checked_day: ACTIVE,
        home_pending: false,
        home_change_count: 0,
        home_skill_memory_count: 0,
        memory_pending: true,
        memory_days: ["2026-09-28", "2026-09-27"],
        missing_daily_days: ["2026-09-27"],
        next_before: "2026-09-26",
        scanned_days: 3,
        ...overrides,
      },
    };
  }

  it("suggests a missing-daily day first and posts the chosen target_day", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/reflection", () => jsonResponse(availability()));
    endpoint.post("/v2/reflection", () =>
      jsonResponse({ accepted: true, command_id: "reflect-1", turn_id: "turn-1" }),
    );
    await renderPage();
    await act(async () => {
      buttonByText(t("memory.organize")).click();
    });
    await flush();

    // The default suggestion is the day without a daily, never blindly today.
    const checked = container.querySelector(
      'input[name="reflection-target-day"]:checked',
    ) as HTMLInputElement | null;
    expect(checked).not.toBeNull();
    const chosenLabel = checked!.closest("label");
    expect(chosenLabel?.textContent).toContain("2026-09-27");
    expect(chosenLabel?.textContent).toContain(t("resources.noDaily"));

    await act(async () => {
      buttonByText("开始 Memory 整理").click();
    });
    const posts = endpoint.calls("/v2/reflection", "POST");
    expect(posts).toHaveLength(1);
    expect(bodyJson(posts[0])).toMatchObject({ kind: "memory", target_day: "2026-09-27" });
    expect(useAppStore.getState().activeTab).toBe("chat");
    expect(container.querySelector(`textarea[aria-label="${t("resources.instructionInput")}"]`)).toBeNull();
  });

  it("allows picking an earlier historical date outside the top suggested capsules via CalendarPopover", async () => {
    endpoint.get("/v2/memory/active", () => jsonResponse(activePage(ACTIVE, [])));
    endpoint.get("/v2/reflection", () => jsonResponse(availability()));
    endpoint.post("/v2/reflection", () =>
      jsonResponse({ accepted: true, command_id: "reflect-2", turn_id: "turn-2" }),
    );
    await renderPage();
    await act(async () => {
      buttonByText(t("memory.organize")).click();
    });
    await flush();
    expect(document.body.textContent).toContain("2026-09-28");
    expect(document.body.textContent).not.toContain("2026-09-20");

    const pickerTrigger = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("resources.customDay")}"]`,
    )!;
    await act(async () => {
      pickerTrigger.click();
    });
    await flush();

    const earlierCell = document.body.querySelector<HTMLButtonElement>(
      '[data-day-option="2026-09-20"]',
    )!;
    await act(async () => {
      earlierCell.click();
    });
    await flush();

    expect(document.body.textContent).toContain("2026-09-20");
    await act(async () => {
      buttonByText("开始 Memory 整理").click();
    });
    const posts = endpoint.calls("/v2/reflection", "POST");
    expect(posts).toHaveLength(1);
    expect(bodyJson(posts[0])).toMatchObject({
      kind: "memory",
      target_day: "2026-09-20",
    });
  });
});
