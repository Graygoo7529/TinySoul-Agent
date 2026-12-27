// @vitest-environment jsdom
import { protocolText, t } from "../../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { JsonObject, ObservationEvent } from "../../../api/v2/types";
import { useAppStore } from "../../../store/appStore";
import { useInspectorStore } from "../../../store/inspectorStore";
import { useUiPrefsStore } from "../../../store/uiPrefsStore";
import { useWorkspacePage } from "../../workspace/store";
import {
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  queryOf,
  resetAppStores,
  wireConnectedStores,
} from "../../../app/testing";
import { openTurnProcess, pushActionDetail, pushJobDetail } from "../entries";
import { ProcessPanel } from "./ProcessPanel";
import { ActivityTimeline } from "./ActivityTimeline";
import { ActionDetailPanel } from "./ActionDetailPanel";
import { JobPanel } from "./JobPanel";

import jobDetailFixture from "../../../../test/fixtures/contracts/job-detail.json";
import jobOutputFixture from "../../../../test/fixtures/contracts/job-output.json";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let epoch: number;

const TURN_ID = "contract-turn";
const HEAD = 900;

function event(
  name: string,
  sequence: number,
  payload: JsonObject,
  scope: { level: string; name: string }[] = [],
): ObservationEvent {
  return {
    sequence,
    name,
    level: "verbose",
    source: "test",
    scope,
    message: name,
    payload,
    created_at: sequence,
  };
}

const TURN = { level: "turn", name: TURN_ID };
const CYCLE = { level: "cycle", name: "cycle_1" };
const PHASE1 = { level: "phase", name: "phase1" };
const PHASE2 = { level: "phase", name: "phase2" };
const PHASE3 = { level: "phase", name: "phase3" };

it("updates an open trace title without replacing its entry or rereading events", async () => {
  serveEvents([]);
  openTurnProcess(epoch, TURN_ID);
  const entry = useInspectorStore.getState().entries[0];
  render(<><h1>{entry.title}</h1>{entry.render()}</>);
  await flush();
  expect(container.querySelector("h1")?.textContent).toBe(t("trace.turnTrace"));
  const reads = endpoint.calls("/v2/events").length;
  act(() => useUiPrefsStore.setState({ pending: { locale: "en-US" } }));
  await flush();
  expect(useInspectorStore.getState().entries[0]).toBe(entry);
  expect(container.querySelector("h1")?.textContent).toBe(t("trace.turnTrace"));
  expect(endpoint.calls("/v2/events")).toHaveLength(reads);
});

function serveEvents(events: ObservationEvent[], gap = false) {
  endpoint.get("/v2/events", () =>
    jsonResponse({
      instance_id: "instance_1",
      events,
      next_sequence: HEAD,
      gap,
    }),
  );
}

beforeEach(() => {
  resetAppStores();
  useInspectorStore.setState({ entries: [] });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  endpoint = new FakeEndpoint();
  epoch = wireConnectedStores(
    endpoint,
    makeStatus({ activeTurnId: TURN_ID, latestEventSequence: HEAD }),
  ).epoch;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetAppStores();
  useInspectorStore.setState({ entries: [] });
});

async function flush(rounds = 10) {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {});
  }
}

function render(element: React.ReactElement) {
  act(() => {
    root.render(element);
  });
}

function clickButton(text: string) {
  const target = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.includes(text),
  );
  if (target === undefined) throw new Error(`button "${text}" not found`);
  act(() => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** Expand one phase card by its phase token (rendered as a row-end marker). */
function clickPhase(phase: string) {
  const target = container.querySelector(`button[data-phase="${phase}"]`);
  if (target === null) throw new Error(`phase "${phase}" not found`);
  act(() => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

// ---------------------------------------------------------------------------
// ProcessPanel
// ---------------------------------------------------------------------------

describe("ActivityTimeline", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps successive intents in Thinking and expands intent and Context details inline", () => {
    const phase = { level: "phase", name: "phase1" };
    const events = [
      event("llm.model.response", 1, {
        tool_calls: [{ id: "select", name: "select_action_domains", kind: "control",
          arguments: { domains: ["home"], intent: "First intent\nRead the relevant resources." } }],
      }, [TURN, CYCLE, phase]),
      event("loop.phase.completed", 2, { phase: "phase1", selected_domains: ["home"] }, [TURN, CYCLE, phase]),
      event("llm.model.request", 3, { task_id: "t2", provenance: [{ refs: ["home:mount/domain/home"] }] }, [TURN, CYCLE, PHASE2]),
      event("context.control.applied", 4, { operation: "set_milestone", details: {
        content: "Found the relevant document\nIts section on testing explains the decision.",
      } }, [TURN, CYCLE, phase]),
    ];
    render(<ActivityTimeline events={events} turnId={TURN_ID} epoch={epoch} day={null} />);
    expect(container.textContent).toContain(t("chat.selectedDomains"));
    // Phase group headers show in the unfiltered view…
    expect(container.textContent).toContain(t("trace.phase1"));
    expect(container.textContent).toContain(t("trace.phase2"));
    clickButton(t("trace.thinking"));
    // …and disappear under a single-kind filter.
    expect(container.textContent).not.toContain(t("trace.phase1"));
    expect(container.textContent).toContain("First intent");
    expect(container.textContent).not.toContain(t("chat.taskGuidance"));
    const nextCycle = { level: "cycle", name: "cycle_2" };
    render(<ActivityTimeline events={[...events,
      event("llm.model.response", 5, {
        tool_calls: [{ id: "select", name: "select_action_domains", kind: "control",
          arguments: { domains: ["workspace"], intent: "Second intent\nVerify the result against the source." } }],
      }, [TURN, nextCycle, phase]),
      event("loop.phase.completed", 6, { phase: "phase1", selected_domains: ["workspace"] }, [TURN, nextCycle, phase]),
    ]} turnId={TURN_ID} epoch={epoch} day={null} />);
    expect(container.textContent).toContain("First intent");
    expect(container.textContent).toContain("Second intent");
    expect(container.textContent).not.toContain(t("chat.inProgress"));
    expect(container.textContent).toContain(t("chat.selectedDomains"));
    const intentButton = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes("Second intent"));
    expect(intentButton?.parentElement?.textContent).not.toContain(t("chat.selectedDomains"));
    clickButton("Second intent");
    expect(container.textContent).toContain("Verify the result against the source.");
    expect(container.textContent).toContain(t("chat.selectedDomains"));
    clickButton("Second intent");
    expect(container.textContent).not.toContain("Verify the result against the source.");
    clickButton(t("trace.context"));
    expect(container.textContent).toContain(t("chat.taskGuidance"));
    expect(container.textContent).not.toContain("Second intent");
    clickButton(t("chat.milestone"));
    expect(container.textContent).toContain("Its section on testing explains the decision.");
    clickButton(t("chat.milestone"));
    expect(container.textContent).not.toContain("Its section on testing explains the decision.");
  });
});

describe("ProcessPanel", () => {
  const processEvents = [
    event("action.call", 10, {
      call_id: "c1",
      action: "workspace.inspect",
      domain: "workspace",
      sequence: 1,
      params: { ref: "workspace:a.md" },
    }, [TURN, CYCLE, PHASE2]),
    event("action.result", 20, {
      result_id: "r1",
      call_id: "c1",
      action: "workspace.inspect",
      status: "success",
      stage: "execute",
      sequence: 1,
      domain: "workspace",
      invoke_id: "invoke_c1",
      batch_id: "b1",
      failure: null,
      payload: { ref: "workspace:a.md", text: "hi" },
    }, [TURN, CYCLE, PHASE3]),
    event("action.call", 30, {
      call_id: "c2",
      action: "execution.run",
      domain: "execution",
      sequence: 2,
      params: { command: "ls" },
    }, [TURN, CYCLE, PHASE2]),
    event("action.execution", 40, {
      invoke_id: "invoke_c2",
      call_id: "c2",
      state: "not_executed",
    }, [TURN, CYCLE, PHASE3]),
  ];

  it("renders the Turn → Cycle → Phase → Action tree with formal states", async () => {
    serveEvents(processEvents);
    render(<ProcessPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29" />);
    await flush();
    // The process tree lives on the 过程 tab.
    clickButton(t("trace.process"));

    expect(queryOf(endpoint.calls("/v2/events")[0]!, "turn_id")).toBe(TURN_ID);
    expect(queryOf(endpoint.calls("/v2/events")[0]!, "mode")).toBe("model");
    clickPhase("phase3");
    const text = container.textContent ?? "";
    expect(text).toContain("Cycle 1");
    expect(text).toContain("workspace.inspect");
    expect(text).toContain(t("trace.status.success"));
    expect(text).toContain("execution.run");
    // The expanded phase shows the action's result gist inline (payload text).
    expect(text).toContain("hi");
    // A not-executed action is shown as such — never as a tool answer.
    expect(text).toContain(t("trace.status.notExecuted"));
  });

  it("renders the overview metric band (elapsed, tokens, failure jump)", async () => {
    serveEvents([
      event("loop.phase.started", 10, { phase: "phase1" }, [TURN, CYCLE, PHASE1]),
      event("llm.task.started", 20, { task_id: "t1", consumer: "loop.phase1", target: "default", profile: "control" }, [TURN, CYCLE, PHASE1]),
      event("llm.model.response", 30, { task_id: "t1", usage: { input_tokens: 100, output_tokens: 5 } }, [TURN, CYCLE, PHASE1]),
      event("action.result", 40, {
        result_id: "r1", call_id: "c1", action: "workspace.inspect", status: "failed",
        stage: "execute", sequence: 1, domain: "workspace", invoke_id: "invoke_c1",
        batch_id: "b1", failure: { reason: "execution_failed", scope: "action", disposition: "change_request", feedback: "boom" }, payload: null,
      }, [TURN, CYCLE, PHASE3]),
      event("loop.phase.completed", 60, { phase: "phase1" }, [TURN, CYCLE, PHASE1]),
    ]);
    render(<ProcessPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29" />);
    await flush();
    // Elapsed from first phase start to last finish (10 → 60).
    expect(container.textContent).toContain(t("trace.totalDuration"));
    expect(container.textContent).toContain("50s");
    // Tokens summed over retained usages (100 + 5).
    expect(container.textContent).toContain("105");
    const failButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes(`1 ${t("trace.failuresUnit")}`),
    );
    expect(failButton).toBeDefined();
    act(() => {
      failButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  });

  it("pushes the action detail from a process row", async () => {
    serveEvents(processEvents);
    render(<ProcessPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29" />);
    await flush();
    clickButton(t("trace.process"));
    clickPhase("phase3");
    clickButton("workspace.inspect");
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.key).toContain("trace:action:contract-turn:c1");
  });

  it("reports a truncated retained window", async () => {
    serveEvents(processEvents, true);
    render(<ProcessPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29" />);
    await flush();
    expect(container.textContent).toContain(t("trace.retainedRange"));
  });
});

// ---------------------------------------------------------------------------
// ActionDetailPanel
// ---------------------------------------------------------------------------

describe("ActionDetailPanel", () => {
  it("locates by the same-name ordinal and renders the failure honestly", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "workspace.create", domain: "workspace", sequence: 1,
        params: { target_ref: "workspace:a.md", text: "v1" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.call", 20, {
        call_id: "c2", action: "workspace.create", domain: "workspace", sequence: 2,
        params: { target_ref: "workspace:b.md", text: "v2" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 30, {
        result_id: "r2", call_id: "c2", action: "workspace.create",
        status: "failed", stage: "hook", sequence: 2, domain: "workspace",
        invoke_id: "invoke_c2", batch_id: "b1",
        failure: { reason: "hook_rejected", scope: "action", disposition: "change_request", feedback: "write rejected by hook" },
        payload: null,
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ action: "workspace.create", ordinal: 1 }}
      />,
    );
    await flush();
    const text = container.textContent ?? "";
    expect(text).toContain(t("trace.status.failed"));
    expect(text).toContain("hook_rejected");
    expect(text).toContain("write rejected by hook");
    expect(text).toContain(t("trace.processingStep"));
    expect(text).toContain(protocolText("action.stage.hook"));
    // The second call's params are the ones shown.
    clickButton(t("settings.call"));
    await flush();
    expect(container.textContent).toContain("workspace:b.md");
    const reads = endpoint.calls("/v2/events").length;
    act(() => useUiPrefsStore.setState({ pending: { locale: "en-US" } }));
    await flush();
    expect(container.textContent).toContain(protocolText("action.stage.hook"));
    expect(container.textContent).toContain("write rejected by hook");
    expect(container.textContent).toContain("workspace:b.md");
    expect(endpoint.calls("/v2/events")).toHaveLength(reads);
  });

  it("states a missing result without inventing one", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "execution.start", domain: "execution", sequence: 1, params: {},
      }, [TURN, CYCLE, PHASE2]),
      event("action.execution", 20, {
        invoke_id: "invoke_c1", call_id: "c1", state: "cancelled",
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "c1", action: "execution.start", ordinal: 0 }}
      />,
    );
    await flush();
    const text = container.textContent ?? "";
    expect(text).toContain("cancelled");
    expect(text).toContain(t("trace.noActionResult"));
  });

  it("links the action's model calls through the module scope", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "memory.search", domain: "memory", sequence: 1,
        params: { source: { kind: "query", query: "x" }, steps: [] },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "r1", call_id: "c1", action: "memory.search",
        status: "success", stage: "execute", sequence: 1, domain: "memory",
        invoke_id: "invoke_c1", batch_id: "b1", failure: null,
        payload: { items: [], coverage: {}, page: { offset: 0, count: 0, total: 0, continuation: null } },
      }, [TURN, CYCLE, PHASE3]),
      event("llm.task.started", 30, {
        task_id: "task_7", consumer: "memory.search.rerank", profile: "search_eval",
      }, [TURN, CYCLE, PHASE3, { level: "module", name: "invoke_c1" }]),
    ]);
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "c1", action: "memory.search", ordinal: 0 }}
      />,
    );
    await flush();
    clickButton("llm · task_7");
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.key).toContain("trace:model:llm:task_7");
  });

  it("renders workspace.compose fragment facts and conversion outputs without fabricating narrative", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "workspace.compose", domain: "workspace", sequence: 1,
        params: {
          target_ref: "workspace:reports/weekly.md#summary",
          instruction: "汇总本周结果",
          references: ["workspace:src/context.ts"],
          mode: "after",
        },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "r1", call_id: "c1", action: "workspace.compose",
        status: "success", stage: "execute", sequence: 1, domain: "workspace",
        invoke_id: "invoke_c1", batch_id: "b1", failure: null,
        payload: {
          ref: "workspace:reports/weekly.md",
          kind: "text",
          media_type: "text/markdown",
          size: 8420,
          summary: "Markdown, 8420 bytes",
          fragment: "summary",
          mode: "after",
          target_range: { start_line: 12, end_line: 24 },
          generated_chars: 640,
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c1", action: "workspace.compose", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain(t("trace.planningInput"));
    expect(container.textContent).toContain(t("trace.executionResult"));
    expect(container.textContent).toContain("汇总本周结果");
    expect(container.textContent).toContain("workspace:reports/weekly.md");
    expect(container.textContent).toContain("#summary");
    expect(container.textContent).toContain(t("trace.lineRange", { start: 12, end: 24 }));
    expect(container.querySelector(".md-body")).toBeNull();
  });

  it("renders search sources and fetch extraction facts in web result cards", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "web.search_by_kimi", domain: "web", sequence: 1,
        params: { query: "Context recovery" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "r1", call_id: "c1", action: "web.search_by_kimi",
        status: "success", stage: "execute", sequence: 1, domain: "web",
        invoke_id: "invoke_c1", batch_id: "b1", failure: null,
        payload: {
          answer: "Context owner drives recovery.", result_count: 1,
          results: [{ title: "Context design", url: "https://example.com/context", snippet: "Slots and recovery" }],
          untrusted_external_content: true,
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c1", action: "web.search_by_kimi", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain("Context owner drives recovery.");
    expect(container.textContent).toContain("Context design");
    expect(container.textContent).toContain("Slots and recovery");
    expect(container.textContent).toContain("https://example.com/context");

    serveEvents([
      event("action.call", 30, {
        call_id: "c2", action: "web.fetch_with_defuddle", domain: "web", sequence: 1,
        params: { url: "https://example.com/guide", target_ref: "workspace:web/guide.md" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 40, {
        result_id: "r2", call_id: "c2", action: "web.fetch_with_defuddle",
        status: "success", stage: "execute", sequence: 1, domain: "web",
        invoke_id: "invoke_c2", batch_id: "b1", failure: null,
        payload: {
          extractor: "defuddle", title: "Recovery guide", excerpt: "Bounded content is reclaimed.",
          content_chars: 18420, markdown_ref: "workspace:web/guide.md", untrusted_external_content: true,
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c2", action: "web.fetch_with_defuddle", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain("defuddle");
    expect(container.textContent).toContain(`${(18420).toLocaleString()} ${t("home.chars")}`);
    expect(container.textContent).toContain("Recovery guide");
    expect(container.textContent).toContain("Bounded content is reclaimed.");
    expect(container.textContent).toContain(t("trace.originalPage"));
    expect(container.textContent).toContain("workspace:web/guide.md");
  });

  it("renders discovery counts, page states and failure reasons in the detail card", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "web.discover_pages", domain: "web", sequence: 1,
        params: { start_url: "https://example.com/docs/", max_visit_depth: 2 },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "r1", call_id: "c1", action: "web.discover_pages",
        status: "success", stage: "execute", sequence: 1, domain: "web",
        invoke_id: "invoke_c1", batch_id: "b1", failure: null,
        payload: {
          source: { title: "Example docs", url: "https://example.com/docs/" },
          page_count: 3, visited_count: 1, failed_count: 1, candidate_count: 1,
          skipped_count: 0, stop_reason: "completed",
          pages: [
            { title: "Getting started", state: "visited", url: "https://example.com/docs/start" },
            { title: "Advanced setup", state: "failed", failure_reason: "request timeout", url: "https://example.com/docs/advanced" },
            { anchor_text: "API reference", state: "candidate", url: "https://example.com/docs/api" },
          ],
          untrusted_external_content: true,
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c1", action: "web.discover_pages", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain("Example docs");
    expect(container.textContent).toContain(t("trace.pageCount", { count: 3 }));
    expect(container.textContent).toContain(t("trace.visitedCount", { count: 1 }));
    expect(container.textContent).toContain(t("trace.failedCount", { count: 1 }));
    expect(container.textContent).toContain(t("trace.candidateCount", { count: 1 }));
    expect(container.textContent).toContain(t("trace.stopReason", { reason: "completed" }));
    expect(container.textContent).toContain("request timeout");
    expect(container.textContent).toContain("API reference");
  });

  it("renders workspace.inspect DisclosurePage line numbers, complete narratives, and compacted recollections", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "workspace.inspect", domain: "workspace", sequence: 1,
        params: { ref: "workspace:src/context.ts#L120-L121" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "r1", call_id: "c1", action: "workspace.inspect",
        status: "success", stage: "execute", sequence: 1, domain: "workspace",
        invoke_id: "invoke_c1", batch_id: "b1", failure: null,
        payload: {
          ref: "workspace:src/context.ts#L120-L121",
          title: "src/context.ts",
          view: "content",
          items: [
            {
              ref: "workspace:src/context.ts#L120-L121",
              title: "src/context.ts",
              text: "alpha\nbeta\n",
              coverage: {
                start: 0,
                end: 11,
                total: 11,
                complete: true,
                start_line: 120,
                end_line: 121,
                total_lines: 300,
              },
            },
          ],
          next_continuation: "tok_2",
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c1", action: "workspace.inspect", ordinal: 0 }} />,
    );
    await flush();
    expect([...container.querySelectorAll("[data-line-number]")].map((node) => node.textContent))
      .toEqual(["120", "121"]);
    expect(container.textContent).toContain("L120–L121 / 300");
    expect(container.textContent).toContain(t("trace.boundedRead"));

    serveEvents([
      event("action.call", 30, {
        call_id: "c2", action: "workspace.inspect", domain: "workspace", sequence: 1,
        params: { ref: "workspace:src/context.ts" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 40, {
        result_id: "r2", call_id: "c2", action: "workspace.inspect",
        status: "success", stage: "execute", sequence: 1, domain: "workspace",
        invoke_id: "invoke_c2", batch_id: "b1", failure: null,
        payload: {
          inspected: true,
          ref: "workspace:src/context.ts",
          title: "src/context.ts",
          view: "content",
          item_count: 3,
          partial_count: 0,
          has_more: false,
          coverage: [
            {
              ref: "workspace:src/context.ts",
              title: "src/context.ts",
              coverage: { start: 0, end: 240, total: 240, complete: true, start_line: 1, end_line: 18 },
            },
          ],
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c2", action: "workspace.inspect", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain(t("trace.inspectRecollection"));
    expect(container.textContent).toContain("L1–L18");
    // Matches the backend recollection: item_count − listed coverage entries.
    expect(container.textContent).toContain(t("trace.recollectionOmitted", { count: 2 }));

    serveEvents([
      event("action.call", 50, {
        call_id: "c3", action: "workspace.inspect", domain: "workspace", sequence: 1,
        params: { ref: "workspace:src/context.ts" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 60, {
        result_id: "r3", call_id: "c3", action: "workspace.inspect",
        status: "success", stage: "execute", sequence: 1, domain: "workspace",
        invoke_id: "invoke_c3", batch_id: "b1", failure: null,
        payload: { ref: "workspace:src/context.ts", text: "plain text" },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c3", action: "workspace.inspect", ordinal: 0 }} />,
    );
    await flush();
    expect(container.querySelectorAll("[data-line-number]")).toHaveLength(0);
    expect(container.textContent).toContain("plain text");

    // Archived stored image inspected via `core.context.inspect("workspace_archive:...")` renders metadata & dated blob preview
    endpoint.get(
      "/v2/workspace/blob",
      () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "Content-Type": "image/png" } }),
    );
    serveEvents([
      event("action.call", 70, {
        call_id: "c4", action: "core.context.inspect", domain: "core", sequence: 1,
        params: { ref: "workspace_archive:2026-09-28/inputs/0915-T01-01.png" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 80, {
        result_id: "r4", call_id: "c4", action: "core.context.inspect",
        status: "success", stage: "execute", sequence: 1, domain: "core",
        invoke_id: "invoke_c4", batch_id: "b1", failure: null,
        payload: {
          ref: "workspace_archive:2026-09-28/inputs/0915-T01-01.png",
          view: "image",
          metadata: { media_type: "image/png", width: 320, height: 180, size: 4096 },
          items: [],
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c4", action: "core.context.inspect", ordinal: 0 }} />,
    );
    await flush();
    expect(
      container.querySelector('[data-testid="trace-inspect-image-preview"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("320 × 180");
    const blobCalls = endpoint.calls("/v2/workspace/blob");
    expect(blobCalls.length).toBeGreaterThanOrEqual(1);
    expect(queryOf(blobCalls[blobCalls.length - 1]!, "ref")).toBe(
      "workspace:inputs/0915-T01-01.png",
    );
    expect(queryOf(blobCalls[blobCalls.length - 1]!, "day")).toBe("2026-09-28");
  });

  it("labels organize card refs and marks created and revised interpretations", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "core.session.organize", domain: "core", sequence: 1,
        params: {
          upsert_nodes: [
            {
              id: "local:release", kind: "thread", title: "Release plan",
              turn_refs: ["session:turn/2026-09-29/1"],
              source_refs: ["session:turn/2026-09-29/1#output"],
            },
            { id: "session:node/2026-09-29/2", kind: "note", title: "Older note" },
          ],
          upsert_edges: [
            {
              id: "local:link", source: "local:release", target: "session:node/2026-09-29/2",
              relation: "clarifies", source_refs: ["session:turn/2026-09-29/1#input/0"],
            },
          ],
        },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "r1", call_id: "c1", action: "core.session.organize",
        status: "success", stage: "execute", sequence: 1, domain: "core",
        invoke_id: "invoke_c1", batch_id: "b1", failure: null,
        payload: {
          changed_refs: ["session:node/2026-09-29/3", "session:node/2026-09-29/2", "session:edge/2026-09-29/1"],
          created_refs: { "local:release": "session:node/2026-09-29/3", "local:link": "session:edge/2026-09-29/1" },
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c1", action: "core.session.organize", ordinal: 0 }} />,
    );
    await flush();
    const text = container.textContent ?? "";
    expect(text).toContain(t("trace.organizeMemberTurns"));
    expect(text.split(t("trace.organizeEvidence")).length - 1).toBe(2);
    const badges = (label: string) =>
      Array.from(container.querySelectorAll("span")).filter((node) => node.textContent === label);
    expect(badges(t("trace.organizeCreated"))).toHaveLength(2);
    expect(badges(t("trace.organizeRevised"))).toHaveLength(1);
    // With call params present, the result lists become badges only.
    expect(text).not.toContain(t("trace.createdInterpretations"));
    expect(text).not.toContain(t("trace.changedRefs"));

    serveEvents([
      event("action.call", 30, {
        call_id: "c2", action: "core.session.organize", domain: "core", sequence: 1, params: {},
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 40, {
        result_id: "r2", call_id: "c2", action: "core.session.organize",
        status: "success", stage: "execute", sequence: 1, domain: "core",
        invoke_id: "invoke_c2", batch_id: "b1", failure: null,
        payload: {
          changed_refs: ["session:node/2026-09-29/3"],
          created_refs: { "local:release": "session:node/2026-09-29/3" },
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c2", action: "core.session.organize", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain(t("trace.createdInterpretations"));
    expect(container.textContent).toContain(t("trace.changedRefs"));
  });

  it("renders job summaries, submitted Memory Markdown and Home text diffs in detail views", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "core.job.status", domain: "core", sequence: 1,
        params: { job_id: "job_9" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "r1", call_id: "c1", action: "core.job.status",
        status: "success", stage: "execute", sequence: 1, domain: "core",
        invoke_id: "invoke_c1", batch_id: "b1", failure: null,
        payload: { job_id: "job_9", state: "running", summary: "uv run --locked --extra dev python scripts/test.py --suite full" },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c1", action: "core.job.status", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain(t("trace.summary"));
    expect(container.textContent).toContain("uv run --locked --extra dev python scripts/test.py --suite full");

    const markdown = "## 今日进展\n- 完成 Context 容量恢复设计";
    serveEvents([
      event("action.call", 30, {
        call_id: "c2", action: "memory.write_daily", domain: "memory", sequence: 1,
        params: { markdown },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 40, {
        result_id: "r2", call_id: "c2", action: "memory.write_daily",
        status: "success", stage: "execute", sequence: 1, domain: "memory",
        invoke_id: "invoke_c2", batch_id: "b1", failure: null,
        payload: { ref: "memory:daily/2026-10-28", written: true },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c2", action: "memory.write_daily", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain(t("trace.submittedContentChars", { count: markdown.length }));
    expect(container.querySelector(".md-body h2")?.textContent).toBe("今日进展");

    serveEvents([
      event("action.call", 50, {
        call_id: "c3", action: "home.diff", domain: "home", sequence: 1,
        params: { paths: ["home:top/agent/context"] },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 60, {
        result_id: "r3", call_id: "c3", action: "home.diff",
        status: "success", stage: "execute", sequence: 1, domain: "home",
        invoke_id: "invoke_c3", batch_id: "b1", failure: null,
        payload: { items: [{
          ref: "home:top/agent/context", kind: "change",
          actual: { text: "Context 容量压力由 provider 重试" },
          runtime: { text: "Context 容量压力由 owner 回收并重建" },
        }] },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c3", action: "home.diff", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain("− Context 容量压力由 provider 重试");
    expect(container.textContent).toContain("+ Context 容量压力由 owner 回收并重建");
  });

  it("shows the collected subagent output before its result resources", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "c1", action: "subagent.collect", domain: "subagent", sequence: 1,
        params: { job_id: "job_9", cursor: 0 },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "r1", call_id: "c1", action: "subagent.collect",
        status: "success", stage: "execute", sequence: 1, domain: "subagent",
        invoke_id: "invoke_c1", batch_id: "b1", failure: null,
        payload: {
          job_id: "job_9",
          text: "已定位到失败原因：模型输出协议缺少 text 字段。\n建议先检查 core.answer 的生成结果，再决定是否重试。",
          next_cursor: 82,
          truncated: false,
          result_ref: "workspace:jobs/job_9/output.txt",
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29"
        selector={{ callId: "c1", action: "subagent.collect", ordinal: 0 }} />,
    );
    await flush();
    expect(container.textContent).toContain(t("trace.output"));
    expect(container.textContent).toContain("已定位到失败原因：模型输出协议缺少 text 字段。\n建议先检查 core.answer 的生成结果，再决定是否重试。");
    expect(container.textContent).toContain("workspace:jobs/job_9/output.txt");
  });

  it("renders Kimi Pro web search metadata/chunks/empty-state and web.fetch_with_kimi results", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "w1",
        action: "web.search_by_kimi",
        domain: "web",
        sequence: 1,
        params: {
          query: "TinySoul context",
          mode: "pro",
          sites: ["docs.example.com"],
          time_window: { start: "2026-11-01", end: "2026-11-30" },
        },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "rw1",
        call_id: "w1",
        action: "web.search_by_kimi",
        status: "success",
        stage: "execute",
        sequence: 1,
        domain: "web",
        invoke_id: "invoke_w1",
        batch_id: "b1",
        failure: null,
        payload: {
          query: "TinySoul context",
          mode: "pro",
          result_count: 1,
          results: [
            {
              title: "Context Architecture",
              url: "https://docs.example.com/context",
              snippet: "Segment budget model",
              site_name: "Example Docs",
              date: "2026-11-28",
              authority: "S",
              chunks: [
                { text: "Protected baselines are deducted from the elastic pool.", score: 0.92 },
              ],
            },
          ],
          truncated: true,
          see_more_at: "workspace:web/search-1.json",
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "w1", action: "web.search_by_kimi", ordinal: 0 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain("PRO");
    expect(container.textContent).toContain("docs.example.com");
    expect(container.textContent).toContain("2026-11-01 ~ 2026-11-30");
    expect(container.textContent).toContain("Example Docs");
    expect(container.textContent).toContain("2026-11-28");
    expect(container.textContent).toContain(t("trace.webAuthority", { level: "S" }));
    expect(container.textContent).toContain("Protected baselines are deducted from the elastic pool.");
    expect(container.textContent).toContain("0.92");
    expect(container.textContent).toContain("workspace:web/search-1.json");

    // Empty search results render an explicit empty state, while legacy answer payloads remain compatible.
    serveEvents([
      event("action.call", 30, {
        call_id: "w2",
        action: "web.search_by_kimi",
        domain: "web",
        sequence: 1,
        params: { query: "nonexistent" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 40, {
        result_id: "rw2",
        call_id: "w2",
        action: "web.search_by_kimi",
        status: "success",
        stage: "execute",
        sequence: 1,
        domain: "web",
        invoke_id: "invoke_w2",
        batch_id: "b1",
        failure: null,
        payload: { query: "nonexistent", mode: "basic", result_count: 0, results: [] },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "w2", action: "web.search_by_kimi", ordinal: 0 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain(t("trace.webSearchEmpty"));

    // web.fetch_with_kimi shares the readable fetch view.
    serveEvents([
      event("action.call", 50, {
        call_id: "w3",
        action: "web.fetch_with_kimi",
        domain: "web",
        sequence: 1,
        params: { url: "https://docs.example.com/context" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 60, {
        result_id: "rw3",
        call_id: "w3",
        action: "web.fetch_with_kimi",
        status: "success",
        stage: "execute",
        sequence: 1,
        domain: "web",
        invoke_id: "invoke_w3",
        batch_id: "b1",
        failure: null,
        payload: {
          markdown_ref: "workspace:web/fetch-1.md",
          extractor: "kimi",
          title: "Kimi Extracted Doc",
          excerpt: "Extracted markdown content via Kimi REST.",
          content_chars: 420,
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "w3", action: "web.fetch_with_kimi", ordinal: 0 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain("Kimi Extracted Doc");
    expect(container.textContent).toContain("kimi");
    expect(container.textContent).toContain("Extracted markdown content via Kimi REST.");
    expect(container.textContent).toContain("workspace:web/fetch-1.md");
  });

  it("renders mcp: root, spilled expand.call resources, and deduplicated compose output links without generic fallback", async () => {
    serveEvents([
      event("action.call", 1, {
        call_id: "m1",
        action: "expand.inspect",
        domain: "expand",
        sequence: 1,
        params: { ref: "mcp:" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 2, {
        result_id: "rm1",
        call_id: "m1",
        action: "expand.inspect",
        sequence: 1,
        status: "success",
        stage: "execute",
        domain: "expand",
        invoke_id: "inv_m1",
        batch_id: "b1",
        failure: null,
        payload: {
          ref: "mcp:",
          title: "MCP",
          view: "directory",
          items: [
            { ref: "mcp:notes", title: "notes", server_id: "notes" },
            { ref: "mcp:docs", title: "docs", server_id: "docs" },
          ],
          next_continuation: null,
        },
      }, [TURN, CYCLE, PHASE3]),
      event("action.call", 3, {
        call_id: "m2",
        action: "expand.call",
        domain: "expand",
        sequence: 2,
        params: { ref: "mcp:notes/export", arguments: {} },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 4, {
        result_id: "rm2",
        call_id: "m2",
        action: "expand.call",
        sequence: 2,
        status: "success",
        stage: "execute",
        domain: "expand",
        invoke_id: "inv_m2",
        batch_id: "b1",
        failure: null,
        payload: {
          server_id: "notes",
          tool_name: "export",
          is_error: false,
          result_ref: "workspace:mcp/call_1/result.json",
        },
      }, [TURN, CYCLE, PHASE3]),
      event("action.call", 5, {
        call_id: "c1",
        action: "workspace.compose",
        domain: "workspace",
        sequence: 3,
        params: { target_ref: "workspace:report.md", instruction: "Write summary" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 6, {
        result_id: "rc1",
        call_id: "c1",
        action: "workspace.compose",
        sequence: 3,
        status: "success",
        stage: "execute",
        domain: "workspace",
        invoke_id: "inv_c1",
        batch_id: "b1",
        failure: null,
        payload: {
          ref: "workspace:report.md",
          written_ref: "workspace:report.md",
          written_range: { start_line: 1, end_line: 24 },
          generated_chars: 640,
          size: 640,
          summary: "Text · 640 B",
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);

    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "m1", action: "expand.inspect", ordinal: 0 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain("notes");
    expect(container.textContent).toContain("docs");
    expect(container.textContent).not.toContain(t("trace.unknownAction"));

    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "m2", action: "expand.call", ordinal: 0 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain("notes");
    expect(container.textContent).toContain("export");
    expect(container.textContent).toContain("workspace:mcp/call_1/result.json");
    expect(container.textContent).not.toContain(t("trace.unknownAction"));

    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "c1", action: "workspace.compose", ordinal: 0 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain(t("trace.lineRange", { start: 1, end: 24 }));
    const reportButtons = Array.from(container.querySelectorAll("button")).filter(
      (btn) => btn.textContent?.trim() === "workspace:report.md",
    );
    // Once in planning input (target_ref) and once in output resources (deduplicated ref + written_ref).
    expect(reportButtons).toHaveLength(2);
  });

  it("renders expand.call content blocks in order, opens per-block workspace artifacts, deduplicates against result_ref, and isolates structured.ref and external URIs", async () => {
    useWorkspacePage.setState({ day: null, ref: null, fragment: null });
    serveEvents([
      event("action.call", 10, {
        call_id: "m_blocks",
        action: "expand.call",
        domain: "expand",
        sequence: 1,
        params: { ref: "mcp:notes/export_bundle", arguments: { topic: "context" } },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "rm_blocks",
        call_id: "m_blocks",
        action: "expand.call",
        sequence: 1,
        status: "success",
        stage: "execute",
        domain: "expand",
        invoke_id: "inv_mb",
        batch_id: "b1",
        failure: null,
        payload: {
          server_id: "notes",
          tool_name: "export_bundle",
          is_error: false,
          structured: {
            ref: "workspace:mcp/fake_structured_field.txt",
            rows: 12,
          },
          content: [
            { type: "text", text: "Bundle export completed cleanly." },
            {
              ref: "workspace:mcp/call_9/1.txt",
              summary: "First 500 chars of spilled markdown report",
            },
            {
              ref: "workspace:mcp/call_9/2.png",
              media_type: "image/png",
            },
            {
              type: "external_resource",
              uri: "https://docs.example.com/report",
              name: "Published report",
            },
            {
              type: "external_resource",
              uri: "postgres://warehouse/public/events",
              name: "Events relation",
            },
          ],
          result_ref: "workspace:mcp/call_9/result.json",
          result_refs: [
            "workspace:mcp/call_9/1.txt",
            "workspace:mcp/call_9/2.png",
            "workspace:mcp/call_9/result.json",
          ],
        },
      }, [TURN, CYCLE, PHASE3]),
      event("action.call", 30, {
        call_id: "m_folded",
        action: "expand.call",
        domain: "expand",
        sequence: 2,
        params: { ref: "mcp:notes/export_bundle", arguments: {} },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 40, {
        result_id: "rm_folded",
        call_id: "m_folded",
        action: "expand.call",
        sequence: 2,
        status: "success",
        stage: "execute",
        domain: "expand",
        invoke_id: "inv_mf",
        batch_id: "b1",
        failure: null,
        payload: {
          server_id: "notes",
          tool_name: "export_bundle",
          is_error: false,
          content: [{ type: "text", text: "Folded 600-char recollection excerpt" }],
          result_refs: ["workspace:mcp/call_9/1.txt"],
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);

    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "m_blocks", action: "expand.call", ordinal: 0 }}
      />,
    );
    await flush();

    const text = container.textContent ?? "";
    expect(text).toContain("Bundle export completed cleanly.");
    expect(text).toContain("First 500 chars of spilled markdown report");
    expect(text).toContain("image/png");
    expect(text).toContain("Published report");
    expect(text).toContain("Events relation");
    expect(text).toContain("postgres://warehouse/public/events");

    // Preserve declared content block order in the rendered DOM.
    expect(text.indexOf("Bundle export completed cleanly.")).toBeLessThan(
      text.indexOf("First 500 chars of spilled markdown report"),
    );
    expect(text.indexOf("First 500 chars of spilled markdown report")).toBeLessThan(
      text.indexOf("image/png"),
    );
    expect(text.indexOf("image/png")).toBeLessThan(text.indexOf("Published report"));
    expect(text.indexOf("Published report")).toBeLessThan(
      text.indexOf("postgres://warehouse/public/events"),
    );

    // Block-level artifacts appear once in their block (not duplicated in bottom LinksBlock);
    // top-level bundle result_ref still renders in LinksBlock.
    const buttonsMatching = (label: string) =>
      Array.from(container.querySelectorAll("button")).filter(
        (btn) => btn.textContent?.trim() === label,
      );
    expect(buttonsMatching("workspace:mcp/call_9/1.txt")).toHaveLength(1);
    expect(buttonsMatching("workspace:mcp/call_9/2.png")).toHaveLength(1);
    expect(buttonsMatching("workspace:mcp/call_9/result.json")).toHaveLength(1);

    // Negative isolation: `structured.ref` must never produce a Workspace file button.
    expect(buttonsMatching("workspace:mcp/fake_structured_field.txt")).toHaveLength(0);

    // External URIs: HTTP(S) uses <a target="_blank" rel="noopener noreferrer">,
    // custom MCP schemes stay plain text without anchor or ReferenceButton.
    const anchors = Array.from(container.querySelectorAll("a"));
    const httpAnchor = anchors.find(
      (a) => a.getAttribute("href") === "https://docs.example.com/report",
    );
    expect(httpAnchor).toBeDefined();
    expect(httpAnchor?.getAttribute("target")).toBe("_blank");
    expect(httpAnchor?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(
      anchors.find((a) => a.getAttribute("href")?.startsWith("postgres://")),
    ).toBeUndefined();
    expect(buttonsMatching("postgres://warehouse/public/events")).toHaveLength(0);

    // Clicking a per-block Workspace artifact routes directly to that file on the Turn's day.
    act(() => {
      buttonsMatching("workspace:mcp/call_9/1.txt")[0]!.click();
    });
    await flush();
    expect(useAppStore.getState().activeTab).toBe("workspace");
    expect(useWorkspacePage.getState().day).toBe("2026-09-29");
    expect(useWorkspacePage.getState().ref).toBe("workspace:mcp/call_9/1.txt");

    // Folded canonical_payload renders the single text excerpt cleanly + bottom result_refs button.
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "m_folded", action: "expand.call", ordinal: 1 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain("Folded 600-char recollection excerpt");
    expect(buttonsMatching("workspace:mcp/call_9/1.txt")).toHaveLength(1);
  });

  it("renders conversion Markdown line/char scale and workspace.compose partial total_lines + first-page preview", async () => {
    serveEvents([
      event("action.call", 10, {
        call_id: "conv_1",
        action: "workspace.convert_with_pypdf",
        domain: "workspace",
        sequence: 1,
        params: { source_ref: "workspace:raw/paper.pdf" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 20, {
        result_id: "r_conv_1",
        call_id: "conv_1",
        action: "workspace.convert_with_pypdf",
        sequence: 1,
        status: "success",
        stage: "execute",
        domain: "workspace",
        invoke_id: "inv_conv_1",
        batch_id: "b1",
        failure: null,
        payload: {
          source_ref: "workspace:raw/paper.pdf",
          markdown_ref: "workspace:parsed/paper.md",
          converter: "pypdf",
          content_status: "ready",
          generated_resource_count: 2,
          markdown_lines: 1360,
          markdown_chars: 82386,
          visual_refs: ["workspace:parsed/assets/page-1.png"],
        },
      }, [TURN, CYCLE, PHASE3]),
      event("action.call", 30, {
        call_id: "comp_partial",
        action: "workspace.compose",
        domain: "workspace",
        sequence: 2,
        params: {
          target_ref: "workspace:report.md#appendix",
          mode: "after",
          instruction: "Append appendix notes",
        },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 40, {
        result_id: "r_comp_partial",
        call_id: "comp_partial",
        action: "workspace.compose",
        sequence: 2,
        status: "success",
        stage: "execute",
        domain: "workspace",
        invoke_id: "inv_comp_partial",
        batch_id: "b1",
        failure: null,
        payload: {
          ref: "workspace:report.md",
          written_ref: "workspace:report.md#L42-L43",
          fragment: "appendix",
          mode: "after",
          written_range: { start_line: 42, end_line: 43 },
          generated_chars: 28,
          size: 4820,
          preview_complete: false,
          preview_coverage: [
            {
              start: 0,
              end: 28,
              total: 28,
              complete: true,
              start_line: 42,
              end_line: 43,
              total_lines: 210,
            },
          ],
          preview: {
            ref: "workspace:report.md#L42-L43",
            title: "report.md",
            view: "content",
            items: [
              {
                ref: "workspace:report.md#L42-L43",
                title: "report.md",
                text: "## Appendix\nComposed line 43\n",
                coverage: {
                  start: 0,
                  end: 28,
                  total: 28,
                  complete: true,
                  start_line: 42,
                  end_line: 43,
                  total_lines: 210,
                },
              },
            ],
            next_continuation: "tok_next",
          },
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);

    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "conv_1", action: "workspace.convert_with_pypdf", ordinal: 0 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain(t("trace.markdownOutput"));
    expect(container.textContent).toContain(
      t("trace.lineCount", { count: (1360).toLocaleString() }),
    );
    expect(container.textContent).toContain(
      t("trace.charCount", { count: (82386).toLocaleString() }),
    );
    // Input source_ref appears only once (Planning Input -> Source), never duplicated under Output Resources.
    const buttonsWithText = (label: string) =>
      Array.from(container.querySelectorAll("button")).filter(
        (btn) => btn.textContent?.trim() === label,
      );
    expect(buttonsWithText("workspace:raw/paper.pdf")).toHaveLength(1);
    expect(buttonsWithText("workspace:parsed/paper.md")).toHaveLength(1);
    expect(buttonsWithText("workspace:parsed/assets/page-1.png")).toHaveLength(1);

    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "comp_partial", action: "workspace.compose", ordinal: 1 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain(
      t("trace.lineRangeTotal", { start: 42, end: 43, total: 210 }),
    );
    expect(container.textContent).toContain(t("trace.composePreview"));
    expect(container.textContent).toContain("L42–L43 / 210");
    expect(container.textContent).toContain(t("trace.boundedRead"));
    expect(container.textContent).toContain("Composed line 43");
    expect(
      [...container.querySelectorAll("[data-line-number]")].map((node) => node.textContent),
    ).toEqual(["42", "43"]);
  });

  it("renders workspace.pin, workspace.copy, web.download, and workspace.inspect image vs metadata/recollection without stray blob fetches", async () => {
    const blobSpy = vi.fn(
      () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }),
    );
    endpoint.get("/v2/workspace/blob", blobSpy);

    serveEvents([
      event("action.call", 10, {
        call_id: "pin_1",
        action: "workspace.pin",
        params: { refs: ["workspace:guide.md", "workspace:docs/spec.md"], pinned: false },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 11, {
        call_id: "pin_1",
        action: "workspace.pin",
        status: "success",
        payload: {
          pinned: false,
          records: [
            { ref: "workspace:guide.md", pinned: false, pin_sources: [] },
            {
              ref: "workspace:docs/spec.md",
              pinned: true,
              pin_sources: ["workspace:projects/app.project.md"],
            },
          ],
        },
      }, [TURN, CYCLE, PHASE3]),
      event("action.call", 12, {
        call_id: "copy_1",
        action: "workspace.copy",
        params: {
          source_ref: "workspace_archive:2026-09-20/notes.md",
          target_ref: "workspace:notes/restored.md",
        },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 13, {
        call_id: "copy_1",
        action: "workspace.copy",
        status: "success",
        payload: {
          source_ref: "workspace_archive:2026-09-20/notes.md",
          ref: "workspace:notes/restored.md",
          kind: "markdown",
          size: 640,
        },
      }, [TURN, CYCLE, PHASE3]),
      event("action.call", 14, {
        call_id: "dl_1",
        action: "web.download",
        params: {
          url: "https://example.com/diagram.png",
          target_ref: "workspace:assets/diagram.png",
        },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 15, {
        call_id: "dl_1",
        action: "web.download",
        status: "success",
        payload: {
          url: "https://example.com/diagram.png",
          final_url: "https://cdn.example.com/diagram.png",
          target_ref: "workspace:assets/diagram.png",
          kind: "image",
          media_type: "image/png",
          width: 1280,
          height: 720,
          size: 51200,
        },
      }, [TURN, CYCLE, PHASE3]),
      event("action.call", 16, {
        call_id: "insp_meta",
        action: "workspace.inspect",
        params: { ref: "workspace:assets/diagram.png" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 17, {
        call_id: "insp_meta",
        action: "workspace.inspect",
        status: "success",
        payload: {
          ref: "workspace:assets/diagram.png",
          kind: "image",
          view: "metadata",
          items: [{ ref: "workspace:assets/diagram.png", title: "diagram.png", text: "Pinned image record" }],
          metadata: { media_type: "image/png", width: 1280, height: 720, size: 51200 },
        },
      }, [TURN, CYCLE, PHASE3]),
      event("action.call", 18, {
        call_id: "insp_recollect",
        action: "core.context.inspect",
        params: { ref: "workspace_archive:2026-09-20/old.png" },
      }, [TURN, CYCLE, PHASE2]),
      event("action.result", 19, {
        call_id: "insp_recollect",
        action: "core.context.inspect",
        status: "success",
        payload: {
          inspected: true,
          ref: "workspace_archive:2026-09-20/old.png",
          kind: "image",
          view: "metadata",
          item_count: 1,
          truncated: false,
          has_more: false,
          coverage: [
            {
              ref: "workspace_archive:2026-09-20/old.png",
              title: "old.png",
              clue: "Pinned image body was not archived on 2026-09-20",
            },
          ],
        },
      }, [TURN, CYCLE, PHASE3]),
    ]);

    // 1. workspace.pin shows unpinned vs still-derived pin_sources
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "pin_1", action: "workspace.pin", ordinal: 0 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain("workspace:guide.md");
    expect(container.textContent).toContain("workspace:docs/spec.md");
    expect(container.textContent).toContain(t("trace.pinnedDerived"));

    // 2. workspace.copy renders both source_ref and destination ref buttons
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "copy_1", action: "workspace.copy", ordinal: 1 }}
      />,
    );
    await flush();
    expect(container.textContent).toContain("workspace_archive:2026-09-20/notes.md");
    expect(container.textContent).toContain("workspace:notes/restored.md");

    // 3. workspace.inspect with view === "metadata" renders metadata without fetching blob bytes!
    blobSpy.mockClear();
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "insp_meta", action: "workspace.inspect", ordinal: 3 }}
      />,
    );
    await flush();
    expect(blobSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain("1280 × 720");
    expect(container.textContent).toContain("image/png");

    // 4. Archived image recollection without top-level width/height renders clue cleanly with zero blob fetch
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "insp_recollect", action: "core.context.inspect", ordinal: 4 }}
      />,
    );
    await flush();
    expect(blobSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Pinned image body was not archived on 2026-09-20");

    // 5. web.download renders dedicated WebDownloadDetails (target_ref, dimensions, media_type)
    render(
      <ActionDetailPanel
        epoch={epoch}
        turnId={TURN_ID}
        day="2026-09-29"
        selector={{ callId: "dl_1", action: "web.download", ordinal: 2 }}
      />,
    );
    await flush();
    expect(container.querySelector('[data-testid="web-download-details"]')).not.toBeNull();
    expect(container.textContent).toContain("workspace:assets/diagram.png");
    expect(container.textContent).toContain("1280 × 720");
    expect(container.textContent).toContain("image/png");
  });
});

// ---------------------------------------------------------------------------
// JobPanel
// ---------------------------------------------------------------------------

describe("JobPanel", () => {
  it("renders the owner projection and pages output on demand", async () => {
    endpoint.get(`/v2/requests/${TURN_ID}/jobs/job_1`, () =>
      jsonResponse(structuredClone(jobDetailFixture)),
    );
    endpoint.get(`/v2/requests/${TURN_ID}/jobs/job_1/output`, (request) => {
      if (queryOf(request, "cursor") === null) {
        return jsonResponse(structuredClone(jobOutputFixture));
      }
      return jsonResponse({
        job_id: "job_1",
        items: [{ channel: "stdout", text: "more\n" }],
        next_cursor: { stdout: 11, stderr: 7 },
        truncated: false,
        result_locators: [],
      });
    });
    render(<JobPanel epoch={epoch} turnId={TURN_ID} day="2026-09-29" jobId="job_1" />);
    await flush();

    const text = container.textContent ?? "";
    expect(text).toContain("job_1");
    expect(text).toContain(t("protocol.runtime.running"));
    expect(text).toContain("execution.process");
    expect(text).toContain("ready");
    expect(text).toContain("workspace:jobs/job_1/logs/stdout.log");
    // stderr stays its own channel, collapsed until asked.
    const stderrChannel = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim().startsWith("stderr7 chars") ||
        button.textContent?.trim().startsWith("stderr"),
    );
    expect(stderrChannel).toBeDefined();
    act(() => {
      stderrChannel!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(container.textContent).toContain("notice");

    clickButton(t("trace.showMoreOutput"));
    await flush();
    expect(queryOf(endpoint.calls(`/v2/requests/${TURN_ID}/jobs/job_1/output`)[1]!, "cursor")).toBe(JSON.stringify(jobOutputFixture.next_cursor));
    expect(container.textContent).toContain("more");
  });
});

// ---------------------------------------------------------------------------
// entries
// ---------------------------------------------------------------------------

describe("trace entries", () => {
  it("openTurnProcess replaces the inspector stack", () => {
    serveEvents([]);
    act(() => openTurnProcess(epoch, TURN_ID, "2026-09-29"));
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.key).toBe("trace:process:contract-turn");
  });

  it("pushActionDetail and pushJobDetail stack entries", () => {
    act(() => {
      pushActionDetail(epoch, TURN_ID, "2026-09-29", {
        callId: "c1",
        action: "workspace.inspect",
        ordinal: 0,
      });
      pushJobDetail(epoch, TURN_ID, "2026-09-29", "job_1");
    });
    const entries = useInspectorStore.getState().entries;
    expect(entries).toHaveLength(2);
    expect(entries[0]!.key).toContain("trace:action:contract-turn:c1");
    expect(entries[1]!.key).toContain("trace:job:contract-turn:job_1");
  });
});
