import { describe, expect, it } from "vitest";

import type { JsonObject, JsonValue, ObservationEvent } from "../../../api/v2/types";
import { buildTraceExport } from "./export";

function event(
  name: string,
  sequence: number,
  payload: JsonObject,
  phase: string,
  cycle = "cycle_1",
): ObservationEvent {
  return {
    sequence,
    name,
    level: name.startsWith("llm.model") || name === "model.call.detail" ? "model" : "verbose",
    source: "test",
    scope: [
      { level: "turn", name: "20261012/5" },
      { level: "cycle", name: cycle },
      { level: "phase", name: phase },
    ],
    message: name,
    payload,
    created_at: sequence,
  };
}

function window(events: ObservationEvent[]) {
  return {
    events,
    through: 100,
    truncated: false,
    instanceId: "instance-1",
  };
}

function file(bundle: ReturnType<typeof buildTraceExport>, suffix: string): string {
  const item = bundle.files.find((entry) => entry.path.endsWith(suffix));
  if (item === undefined) throw new Error(`Missing export file ${suffix}`);
  return item.contents;
}

function expectLinksToResolve(bundle: ReturnType<typeof buildTraceExport>): void {
  const paths = new Set(bundle.files.map((entry) => entry.path));
  expect(paths.size).toBe(bundle.files.length);
  expect(bundle.files.every((entry) => entry.path.startsWith(`${bundle.root}/`))).toBe(true);
  const check = (value: JsonValue): void => {
    if (Array.isArray(value)) value.forEach(check);
    else if (value !== null && typeof value === "object") Object.values(value).forEach(check);
    else if (typeof value === "string" && /\.(json|md)$/.test(value)) expect(paths.has(`${bundle.root}/${value}`), value).toBe(true);
  };
  check(bundle.index);
  for (const entry of bundle.files.filter((entry) => entry.path.endsWith("/meta.json"))) {
    check(JSON.parse(entry.contents) as JsonValue);
  }
  for (const match of file(bundle, "/turn.md").matchAll(/\]\(([^)]+)\)/g)) {
    expect(paths.has(`${bundle.root}/${match[1]}`), match[1]).toBe(true);
  }
}

describe("buildTraceExport", () => {
  it("organizes all phases, shares equal task requests, and keeps auxiliary/actions scoped", () => {
    const request = {
      task_id: "task_1",
      attempt: 1,
      messages: [{ role: "user", parts: [{ type: "text", text: "read" }] }],
      provenance: [{ segment_id: "inputs", message_indices: [0] }],
      resolved_references: { "memory:current": { ref: "memory:daily/2026-10-12" } },
      tools: [{ name: "core.answer", description: "", parameters: {}, kind: "control" }],
      tool_selection: { allowed_names: ["core.answer"], forced_name: null },
      model_id: "model-a",
      provider_id: "provider-a",
      provider_model: "model-a-remote",
      adapter: "test",
    };
    const events = [
      event("llm.task.started", 1, { task_id: "task_1", profile: "action", consumer: "loop.phase2" }, "phase2"),
      event("llm.model.request", 2, request, "phase2"),
      event("llm.model.response", 3, {
        task_id: "task_1",
        attempt: 1,
        model_id: "model-a",
        provider_id: "provider-a",
        stop_reason: "tool_calls",
        answer_text: "",
        tool_calls: [{ id: "call-1", name: "core.answer", arguments: {}, kind: "control" }],
      }, "phase2"),
      event("llm.provider.retry", 4, { task_id: "task_1", attempt: 2 }, "phase2"),
      event("llm.model.request", 5, { ...request, attempt: 2 }, "phase2"),
      event("llm.model.response", 6, {
        task_id: "task_1",
        attempt: 2,
        model_id: "model-b",
        provider_id: "provider-b",
        stop_reason: "complete",
        answer_text: "done",
        tool_calls: [],
      }, "phase2"),
      event("llm.task.completed", 7, { task_id: "task_1", status: "completed" }, "phase2"),
      event("llm.task.started", 8, { task_id: "task_2", profile: "action", consumer: "execution" }, "phase3"),
      event("llm.model.request", 9, {
        task_id: "task_2",
        attempt: 1,
        messages: [{ role: "user", parts: [{ type: "text", text: "execute" }] }],
        tools: [],
        tool_selection: { allowed_names: [], forced_name: null },
      }, "phase3"),
      event("llm.model.response", 10, {
        task_id: "task_2",
        attempt: 1,
        answer_text: "ok",
        tool_calls: [],
      }, "phase3"),
      event("model.call.started", 11, {
        call_id: "embedding-1",
        consumer: "memory.search.embedding",
        implementation: "embedding",
        provider: "test",
        model: "embed",
        attempt: 1,
      }, "phase3"),
      event("model.call.detail", 12, {
        call_id: "embedding-1",
        detail: { input_count: 2 },
      }, "phase3"),
      event("model.call.completed", 13, {
        call_id: "embedding-1",
        input_count: 2,
      }, "phase3"),
      event("action.call", 14, {
        call_id: "action-1",
        action: "execution.start",
        domain: "execution",
        params: { command: "echo ok" },
      }, "phase2"),
      event("action.result", 15, {
        call_id: "action-1",
        result_id: "result-1",
        action: "execution.start",
        status: "ok",
        payload: { summary: "started" },
      }, "phase3"),
    ];

    const bundle = buildTraceExport("20261012/5", "2026-10-12", window(events));
    expect(bundle.root).toBe("turn-trace-20261012-5");
    expect(bundle.manifest.truncated).toBe(false);
    expect(bundle.manifest.task_count).toBe(2);
    expect(bundle.manifest.attempt_count).toBe(3);
    expectLinksToResolve(bundle);
    expect(bundle.files.some((entry) => entry.path.includes("cycles/001/phase3/llm/tasks"))).toBe(true);
    expect(bundle.files.some((entry) => entry.path.includes("phase3/auxiliary-model"))).toBe(true);
    expect(bundle.files.some((entry) => entry.path.includes("phase2/actions/calls"))).toBe(true);
    expect(bundle.files.some((entry) => entry.path.includes("phase3/actions/results"))).toBe(true);

    const taskRequest = JSON.parse(file(bundle, "/phase2/llm/tasks/001/request.json")) as JsonObject;
    expect(taskRequest.messages).toBeDefined();
    expect(taskRequest.tools).toBeDefined();
    expect(taskRequest.provenance).toBeUndefined();
    expect(taskRequest.resolved_references).toBeUndefined();
    const metaFiles = bundle.files.filter((entry) => entry.path.includes("/phase2/llm/tasks/001/attempts/") && entry.path.endsWith("/meta.json"));
    expect(metaFiles).toHaveLength(2);
    expect(metaFiles.every((entry) => {
      const requestRef = (JSON.parse(entry.contents) as JsonObject).request_ref;
      return typeof requestRef === "string" && requestRef.endsWith("/request.json");
    })).toBe(true);
    const auxiliaryMeta = bundle.files.find((entry) => entry.path.includes("/phase3/auxiliary-model/") && entry.path.endsWith("meta.json"));
    expect(auxiliaryMeta === undefined ? null : (JSON.parse(auxiliaryMeta.contents) as JsonObject).status).toBe("completed");
  });

  it("keeps attempt-level requests when the logical request changes", () => {
    const events = [
      event("llm.model.request", 1, {
        task_id: "task_1",
        attempt: 1,
        messages: [{ role: "user", parts: [{ type: "text", text: "one" }] }],
      }, "phase1"),
      event("llm.model.request", 2, {
        task_id: "task_1",
        attempt: 2,
        messages: [{ role: "user", parts: [{ type: "text", text: "two" }] }],
      }, "phase1"),
    ];
    const bundle = buildTraceExport("turn", null, window(events));
    expect(bundle.files.some((entry) => entry.path.endsWith("/tasks/001/request.json"))).toBe(false);
    expect(bundle.files.filter((entry) => entry.path.includes("/attempts/") && entry.path.endsWith("/request.json"))).toHaveLength(2);
    expectLinksToResolve(bundle);
  });

  it("narrates observed phases, intentions, execution and first-seen context without inventing success", () => {
    const note = { role: "user", label: "phase_note", parts: [{ type: "json", value: { kind: "wait_resumed", reason: "job", job_id: "20261012-5-1" } }] };
    const events = [
      event("loop.phase.started", 1, { phase: "phase1" }, "phase1"),
      event("llm.model.request", 2, { task_id: "task_1", attempt: 1, messages: [
        { role: "user", label: "user_input", parts: [{ type: "text", text: "Summarize the job output." }] },
        { role: "user", label: "task_prompt:guide:phase1", parts: [{ type: "text", text: "Choose domains." }] },
      ] }, "phase1"),
      event("llm.model.response", 3, { task_id: "task_1", attempt: 1, answer_text: "", tool_calls: [{ id: "control-1", name: "set_todo", arguments: { title: "Check job" } }] }, "phase1"),
      event("llm.task.completed", 4, { task_id: "task_1", status: "failure", reason: "output_limit_reached", feedback: "Generation reached 65536 tokens." }, "phase1"),
      event("loop.phase.completed", 5, { phase: "phase1", failed: true, failure: { reason: "framework_task_failure", feedback: ["Phase1 did not complete."] } }, "phase1"),
      event("llm.model.request", 6, { task_id: "task_2", attempt: 1, messages: [note] }, "phase1", "cycle_2"),
      event("llm.model.request", 7, { task_id: "task_3", attempt: 1, messages: [note] }, "phase2", "cycle_2"),
      event("action.call", 8, { action: "execution.collect", call_id: "action-1", params: { job_id: "20261012-5-1" } }, "phase2", "cycle_2"),
      event("loop.phase.started", 9, { phase: "phase3" }, "phase3", "cycle_2"),
      event("action.result", 10, { action: "execution.collect", call_id: "action-1", status: "ok" }, "phase3", "cycle_2"),
      event("llm.model.request", 11, { task_id: "task_4", attempt: 1, messages: [
        note,
        { role: "tool_result", label: "action_result", call_id: "action-1", parts: [{ type: "text", text: "Job succeeded; output available." }] },
      ] }, "phase3", "cycle_2"),
      event("llm.model.response", 12, { task_id: "task_4", attempt: 1, answer_text: "A long answer. ".repeat(600), tool_calls: [] }, "phase3", "cycle_2"),
      { ...event("turn.completed", 13, { status: "completed" }, "phase3"), scope: [{ level: "turn", name: "20261012/5" }] },
    ];
    const bundle = buildTraceExport("20261012/5", null, { ...window([...events].reverse()), truncated: true });
    const narrative = file(bundle, "/turn.md");
    expect(bundle.manifest.cycle_count).toBe(2);
    expect(narrative).toContain("Partial export");
    expect(narrative).toContain("Cycle overview");
    expect(narrative).toContain("| failed | Not observed | Not observed |");
    expect(narrative).toContain("Phase failed");
    expect(narrative).toContain("Summarize the job output.");
    expect(narrative).toContain("Choose domains.");
    expect(narrative).toContain("Requested tool: set");
    expect(narrative).toContain("LLM task failure");
    expect(narrative).toContain("Generation reached 65536 tokens.");
    expect(narrative).toContain("Action result");
    expect(narrative).toContain("Job succeeded; output available.");
    expect(narrative.match(/wait_resumed/g)).toHaveLength(1);
    expect(narrative).toContain("first observed");
    expect(narrative).toContain("excerpt truncated");
    expect(narrative.indexOf("### #5 ")).toBeLessThan(narrative.indexOf("### #6 "));
    expect(narrative.indexOf("### #8 ")).toBeLessThan(narrative.indexOf("### #10 "));
    const cycle = JSON.parse(file(bundle, "/cycles/001/cycle.json")) as JsonObject;
    expect(cycle.lifecycle).toEqual(expect.arrayContaining([expect.objectContaining({
      sequence: 5,
      payload: expect.objectContaining({ phase: "phase1", failed: true }),
    })]));
    expectLinksToResolve(bundle);
  });

  it("preserves missing request/response and task failure without manufacturing evidence", () => {
    const bundle = buildTraceExport("partial", null, window([
      event("llm.model.response", 1, { task_id: "response_only", attempt: 1, answer_text: "retained response", tool_calls: [] }, "phase1"),
      event("llm.task.failed", 2, { task_id: "response_only", error_type: "LLMFailure", http_status: 503 }, "phase1"),
      event("llm.model.request", 3, { task_id: "request_only", attempt: 1, messages: [] }, "phase2"),
      event("llm.provider.failed", 4, { task_id: "request_only", attempt: 1, http_status: 429, provider_error_kind: "rate_limit" }, "phase2"),
    ]));
    const taskJson = JSON.parse(file(bundle, "/phase1/llm/tasks/001/task.json")) as JsonObject;
    expect(taskJson.status).toBe("failed");
    expect((taskJson.failure as JsonObject).http_status).toBe(503);
    expect(JSON.parse(file(bundle, "/phase1/llm/tasks/001/attempts/001/meta.json")).request_ref).toBeNull();
    const attemptMeta2 = JSON.parse(file(bundle, "/phase2/llm/tasks/001/attempts/001/meta.json")) as JsonObject;
    expect(attemptMeta2.response_path).toBeNull();
    expect(attemptMeta2.http_status).toBe(429);
    expect(attemptMeta2.provider_failure_kind).toBe("rate_limit");
    expect(attemptMeta2.reasoning_effort).toBeNull();
    expect(attemptMeta2.reasoning_effort_source).toBeNull();
    const partialNarrative = file(bundle, "/turn.md");
    expect(partialNarrative).toContain("LLMFailure · HTTP 503");
    expect(partialNarrative).toContain("HTTP 429 · rate\\_limit");
    expectLinksToResolve(bundle);

    const withEffort = buildTraceExport("effort-meta", null, window([
      event("llm.task.started", 1, { task_id: "task_effort", profile: "frame-phase1" }, "phase1", "cycle_1"),
      event("llm.provider.started", 2, {
        task_id: "task_effort",
        attempt: 1,
        model_id: "gemini-neon",
        provider_id: "google",
        reasoning_effort: "xhigh",
        reasoning_effort_source: "live_override",
      }, "phase1", "cycle_1"),
      event("llm.model.response", 3, { task_id: "task_effort", attempt: 1, answer_text: "ok", tool_calls: [] }, "phase1", "cycle_1"),
    ]));
    const effortMeta = JSON.parse(file(withEffort, "/cycles/001/phase1/llm/tasks/001/attempts/001/meta.json")) as JsonObject;
    expect(effortMeta.reasoning_effort).toBe("xhigh");
    expect(effortMeta.reasoning_effort_source).toBe("live_override");
    expectLinksToResolve(withEffort);

    const empty = buildTraceExport("empty", null, window([]));
    expect(empty.manifest.cycle_count).toBe(0);
    expect(file(empty, "/turn.md")).toContain("No LLM request is retained");
  });

  it("exports all five standard TokenUsage fields and single-line text phase_notes in turn.md", () => {
    const bundle = buildTraceExport("usage-and-prose-notes", "2026-12-09", window([
      event("llm.model.request", 1, {
        task_id: "task_u1",
        attempt: 1,
        messages: [
          {
            role: "user",
            label: "phase_note",
            parts: [{ type: "text", text: "Wait resumed (job: 20261209-1-1 completed)." }],
          },
        ],
        tools: [],
      }, "phase1", "cycle_1"),
      event("llm.model.response", 2, {
        task_id: "task_u1",
        attempt: 1,
        model_id: "claude-sonnet",
        provider_id: "anthropic",
        stop_reason: "complete",
        answer_text: "Ready.",
        tool_calls: [],
        usage: {
          input_tokens: 1840,
          cached_input_tokens: 1280,
          cache_creation_input_tokens: 320,
          output_tokens: 410,
          reasoning_tokens: 192,
        },
      }, "phase1", "cycle_1"),
    ]));
    const narrative = file(bundle, "/turn.md");
    expect(narrative).toContain("Wait resumed (job: 20261209-1-1 completed).");
    expect(narrative).toContain('"input_tokens": 1840');
    expect(narrative).toContain('"cached_input_tokens": 1280');
    expect(narrative).toContain('"cache_creation_input_tokens": 320');
    expect(narrative).toContain('"output_tokens": 410');
    expect(narrative).toContain('"reasoning_tokens": 192');
    expectLinksToResolve(bundle);
  });

  it("shows prompt tail changes against the last observed version, including reversions", () => {
    const guide = "# Review guide\n" + "Stable instruction.\n".repeat(100);
    const feedback = "Review feedback: check the missing reference.";
    const bodies = [guide, guide + feedback, guide + feedback, guide, guide + feedback];
    const events = bodies.map((body, index) => event("llm.model.request", index + 1, {
      task_id: `review_${index}`,
      attempt: 1,
      messages: [{ role: "user", label: "task_prompt:guide:review", parts: [{ type: "text", text: body }] }],
    }, "phase3", `cycle_${index + 1}`));
    const bundle = buildTraceExport("prompt-updates", null, window(events));
    const narrative = file(bundle, "/turn.md");
    const section = (sequence: number): string => narrative.split(`### #${sequence} `)[1]!.split("### #")[0]!;
    expect(narrative.match(/> # Review guide/g)).toHaveLength(1);
    expect(section(2)).toContain(feedback);
    expect(section(2)).toContain("Added lines");
    expect(section(2)).not.toContain("Stable instruction.");
    expect(section(3)).not.toContain("Context update");
    expect(section(4)).toContain("Removed lines");
    expect(section(4)).toContain(feedback);
    expect(section(4)).toContain("[request #3](cycles/003/phase3/llm/tasks/001/request.json)");
    expect(section(5)).toContain("Added lines");
    expect(section(5)).toContain(feedback);
    expect(section(5)).toContain("[request #4](cycles/004/phase3/llm/tasks/001/request.json)");
    for (const [index, body] of bodies.entries()) {
      const path = `/cycles/${String(index + 1).padStart(3, "0")}/phase3/llm/tasks/001/request.json`;
      expect(JSON.parse(file(bundle, path)).messages[0].parts[0].text).toBe(body);
    }
    expectLinksToResolve(bundle);
  });

  it("bounds both sides of prompt replacements without repeating unchanged lines or mixing labels", () => {
    const messages = (value: string): JsonObject[] => [
      { role: "user", label: "task_prompt:input:document", parts: [{ type: "text", text: value }] },
      { role: "user", label: "task_prompt:output:format", parts: [{ type: "text", text: "Unchanged output rule." }] },
    ];
    const oldBody = "Shared heading\nRemoved content. ".concat("x".repeat(4000), "\nShared footer");
    const newBody = "Shared heading\nAdded content. ".concat("y".repeat(4000), "\nShared footer");
    const bundle = buildTraceExport("replacement", null, window([oldBody, newBody, ""].map((body, index) =>
      event("llm.model.request", index + 1, { task_id: "task", attempt: index + 1, messages: messages(body) }, "phase2"),
    )));
    const narrative = file(bundle, "/turn.md");
    const update = narrative.split("### #2 ")[1]!.split("### #3 ")[0]!;
    expect(update).toContain("Removed content.");
    expect(update).toContain("Added content.");
    expect(update).not.toContain("Shared heading");
    expect(update).not.toContain("Shared footer");
    expect(update).not.toContain("Unchanged output rule.");
    expect(update).toContain("excerpt truncated");
    expect(update.length).toBeLessThan(2000);
    const emptied = narrative.split("### #3 ")[1]!;
    expect(emptied).toContain("Removed lines");
    expect(emptied).not.toContain("Added lines");
    expect(emptied).toContain("[request #2](cycles/001/phase2/llm/tasks/001/attempts/002/request.json)");
    expectLinksToResolve(bundle);
  });

  it("keeps a large turn overview compact while retaining navigation evidence", () => {
    const events: ObservationEvent[] = [];
    let sequence = 1;
    for (let index = 1; index <= 120; index += 1) {
      const cycle = `cycle_${index}`;
      const phase = "phase2";
      const task = `task_${index}`;
      events.push(
        event("loop.phase.started", sequence++, { phase }, phase, cycle),
        event("llm.task.started", sequence++, { task_id: task, profile: "action" }, phase, cycle),
        event("llm.provider.started", sequence++, { task_id: task, attempt: 1, provider_id: "provider-a" }, phase, cycle),
        event("llm.model.request", sequence++, {
          task_id: task,
          attempt: 1,
          messages: [{ role: "user", label: "phase_note", parts: [{ type: "text", text: "Choose the next action." }] }],
          tools: [{ name: "execution.collect" }],
        }, phase, cycle),
        event("llm.provider.completed", sequence++, { task_id: task, attempt: 1, provider_id: "provider-a" }, phase, cycle),
        event("llm.model.response", sequence++, {
          task_id: task,
          attempt: 1,
          model_id: "model-a",
          provider_id: "provider-a",
          stop_reason: "complete",
          answer_text: `Cycle ${index} is ready.`,
          tool_calls: [],
        }, phase, cycle),
        event("llm.task.completed", sequence++, { task_id: task, status: "completed" }, phase, cycle),
        event("loop.phase.completed", sequence++, { phase }, phase, cycle),
      );
      if (index === 60) events.push(event("llm.provider.retry", sequence++, { task_id: task, attempt: 2, reason: "temporary" }, phase, cycle));
    }
    const bundle = buildTraceExport("large-turn", null, window(events));
    const narrative = file(bundle, "/turn.md");
    expect(narrative.length).toBeLessThan(200_000);
    expect(narrative).toContain("Cycle overview");
    expect(narrative).toContain("LLM request");
    expect(narrative).toContain("LLM response");
    expect(narrative).toContain("LLM task completed");
    expect(narrative).toContain("Provider retry");
    expect(narrative).not.toContain("llm.provider.started");
    expect(narrative).not.toContain("llm.provider.completed");
    expect(bundle.files.some((entry) => entry.path.endsWith("/request.json"))).toBe(true);
    expect(bundle.files.some((entry) => entry.path.endsWith("/response.json"))).toBe(true);
  });

  it("retains trace_visual messages and redacted image payload lines in turn.md narrative", () => {
    const events = [
      event("llm.task.started", 1, { task_id: "task_v", profile: "action", consumer: "loop.phase2" }, "phase2"),
      event("llm.model.request", 2, {
        task_id: "task_v",
        attempt: 1,
        messages: [
          {
            role: "user",
            label: "trace_visual",
            parts: [
              { type: "text", text: "Visual attachments for this turn: #1 workspace:inputs/1432-T01-01.png" },
              {
                type: "image",
                mime_type: "image/png",
                size: 142336,
                digest: "sha256:8f2a9c11d0abcdef1234",
              },
            ],
          },
        ],
        tools: [],
        tool_selection: { allowed_names: [], forced_name: null },
      }, "phase2"),
      event("llm.task.completed", 3, { task_id: "task_v", status: "completed" }, "phase2"),
    ];
    const bundle = buildTraceExport("20261226/1", "2026-12-26", window(events));
    const narrative = file(bundle, "/turn.md");
    expect(narrative).toContain("trace_visual");
    expect(narrative).toContain("Visual attachments for this turn: #1 workspace:inputs/1432-T01-01.png");
    expect(narrative).toContain("[image: image/png");
    expect(narrative).toContain("sha256:8f2a9c11d0ab…");
    expectLinksToResolve(bundle);
  });
});
