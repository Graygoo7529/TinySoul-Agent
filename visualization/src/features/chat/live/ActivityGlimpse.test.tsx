// @vitest-environment jsdom
import { t } from "../../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { glimpseBody } from "./ActivityGlimpse";
import type { ActionGlimpseData } from "../presentation";
import searchExample from "../../../../test/fixtures/contracts/search-evidence.json";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const result = (patch: Partial<ActionGlimpseData>): ActionGlimpseData => ({ actionId: "workspace.inspect", domain: "workspace", kind: "result", result: { status: "success" }, ...patch });

it("keeps terminal output compact and reveals the earlier lines on request", () => {
  act(() => root.render(glimpseBody(result({ actionId: "execution.run", payload: { exit_code: 0, stdout: "one\ntwo\nthree\nfour\n" } }))));
  expect(host.textContent).toContain("three\nfour");
  expect(host.textContent).not.toContain("one\ntwo");
  act(() => host.querySelector("button")!.click());
  expect(host.textContent).toContain("one\ntwo\nthree\nfour");
});

it("shows actual search previews and bounds the live inset to three hits", () => {
  act(() => root.render(glimpseBody(result({ actionId: "home.search", payload: {
    items: [1, 2, 3, 4].map((i) => ({ ...searchExample.items[0], ref: `home:top/skills/${i}`, title: `Skill ${i}` })),
  } }))));
  expect(host.textContent).toContain("Workspace guidance");
  expect(host.textContent).toContain("Skill 3");
  expect(host.textContent).not.toContain("Skill 4");
});

it("adapts ordered v2 edits and anchor insertions without fake deletions, retaining failure feedback", () => {
  act(() => root.render(glimpseBody(result({ actionId: "workspace.edit", kind: "plan", params: { edits: [{ old_text: "old", new_text: "new" }] } }))));
  expect(host.textContent).toContain("− old");
  expect(host.textContent).toContain("+ new");

  act(() => root.render(glimpseBody(result({
    actionId: "workspace.edit",
    kind: "plan",
    params: { edits: [{ old_text: "## Heading", new_text: "Inserted paragraph", position: "after" }] },
  }))));
  expect(host.textContent).toContain(t("chat.insertAfterAnchor"));
  expect(host.textContent).toContain("@ ## Heading");
  expect(host.textContent).toContain("+ Inserted paragraph");
  expect(host.textContent).not.toContain("− ## Heading");

  act(() => root.render(glimpseBody(result({ result: { status: "failure" }, failure: {
    reason: "resource_missing", scope: "workspace", disposition: "change_request", feedback: "Resource missing",
  } }))));
  expect(host.textContent).toBe("Resource missing");
  expect(glimpseBody(result({ actionId: "core.answer", payload: { text: "Already shown in chat" } }))).toBeNull();
});

it("keeps the result preview grounded in the returned write facts", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "workspace.edit",
    params: { edits: [{ old_text: "old", new_text: "new" }] },
    payload: { changed: true, written: 42, ref: "workspace:notes.md", summary: "Saved" },
  }))));
  expect(host.textContent).toContain(t("trace.changed"));
  expect(host.textContent).toContain(t("chat.written"));
  expect(host.textContent).toContain("workspace:notes.md");
  expect(host.textContent).not.toContain("+ new");
});

it("labels Memory character counts and Home resource sizes with their actual units", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "memory.memorize",
    payload: { ref: "memory:current", changed: true, chars: 126 },
  }))));
  expect(host.textContent).toContain(`126 ${t("resources.chars")}`);
  expect(host.textContent).not.toContain(`126 ${t("common.bytes")}`);

  act(() => root.render(glimpseBody(result({
    actionId: "home.resource.write",
    payload: { ref: "home:resource/agent/resources/guide.md", size: 240 },
  }))));
  expect(host.textContent).toContain("240");
  expect(host.textContent).not.toContain(`240 ${t("common.bytes")}`);
});

it("summarizes compose, document conversion and DisclosurePage inspect items from their actual fields", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "workspace.compose",
    payload: {
      ref: "workspace:reports/weekly.md",
      fragment: "summary",
      mode: "after",
      generated_chars: 640,
      summary: "Markdown, 8420 bytes",
    },
  }))));
  expect(host.textContent).toContain(t("chat.composed"));
  expect(host.textContent).toContain("#summary");
  expect(host.textContent).toContain("workspace:reports/weekly.md");
  expect(host.textContent).toContain("Markdown, 8420 bytes");

  act(() => root.render(glimpseBody(result({
    actionId: "workspace.convert_with_pypdf",
    payload: {
      source_ref: "workspace:raw/paper.pdf",
      markdown_ref: "workspace:parsed/paper.md",
      converter: "pypdf",
      generated_resource_count: 3,
      markdown_lines: 1360,
      markdown_chars: 82386,
    },
  }))));
  expect(host.textContent).toContain(t("chat.converted"));
  expect(host.textContent).toContain("pypdf");
  expect(host.textContent).toContain(t("trace.lineCount", { count: (1360).toLocaleString() }));
  expect(host.textContent).toContain(`${(82386).toLocaleString()} ${t("chat.characters")}`);
  expect(host.textContent).toContain("workspace:parsed/paper.md");

  act(() => root.render(glimpseBody(result({
    actionId: "workspace.inspect",
    payload: {
      ref: "workspace:notes.md",
      view: "content",
      items: [{ ref: "workspace:notes.md", title: "notes.md", text: "单页完整披露正文" }],
    },
  }))));
  expect(host.textContent).toContain("notes.md");
  expect(host.textContent).toContain("单页完整披露正文");
});

it("keeps web gists focused on primary content and adds only discovery states", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "web.search_by_kimi",
    kind: "plan",
    params: { query: "TinySoul context recovery", mode: "pro" },
  }))));
  expect(host.textContent).toContain("TinySoul context recovery");

  act(() => root.render(glimpseBody(result({
    actionId: "web.search_by_kimi",
    payload: {
      answer: "不应重复插入 gist 的搜索回答",
      mode: "pro",
      result_count: 2,
      results: [
        { title: "Context design", url: "https://example.com/context", snippet: "Context slots and recovery" },
        {
          title: "Pro chunk hit",
          url: "https://example.com/pro",
          snippet: "",
          chunks: [{ text: "Fallback passage from Kimi Pro chunk", score: 0.94 }],
        },
      ],
    },
  }))));
  expect(host.textContent).toContain("Context design");
  expect(host.textContent).toContain("Context slots and recovery");
  expect(host.textContent).toContain("Pro chunk hit");
  expect(host.textContent).toContain("Fallback passage from Kimi Pro chunk");
  expect(host.textContent).not.toContain("不应重复插入 gist 的搜索回答");

  act(() => root.render(glimpseBody(result({
    actionId: "web.fetch_with_kimi",
    payload: { title: "Kimi Fetch Guide", excerpt: "Clean extracted body via Kimi REST.", content_chars: 9200, extractor: "kimi" },
  }))));
  expect(host.textContent).toContain("Kimi Fetch Guide");
  expect(host.textContent).toContain("Clean extracted body via Kimi REST.");

  act(() => root.render(glimpseBody(result({
    actionId: "web.fetch_with_defuddle",
    payload: { title: "Recovery guide", excerpt: "Bounded content is reclaimed.", content_chars: 18420, extractor: "defuddle" },
  }))));
  expect(host.textContent).toContain("Recovery guide");
  expect(host.textContent).toContain("Bounded content is reclaimed.");
  expect(host.textContent).not.toContain("18,420");
  expect(host.textContent).not.toContain("defuddle");

  act(() => root.render(glimpseBody(result({
    actionId: "web.discover_pages",
    payload: {
      page_count: 4, visited_count: 2, failed_count: 1, candidate_count: 1,
      pages: [
        { title: "Getting started", state: "visited", url: "https://example.com/start" },
        { title: "Advanced setup", state: "failed", failure_reason: "request timeout", url: "https://example.com/advanced" },
        { anchor_text: "API reference", state: "candidate", url: "https://example.com/api" },
        { title: "第四页不进入有界 gist", state: "candidate", url: "https://example.com/fourth" },
      ],
    },
  }))));
  expect(host.textContent).toContain(t("trace.visited"));
  expect(host.textContent).toContain(t("common.failed"));
  expect(host.textContent).toContain(t("trace.candidate"));
  expect(host.textContent).toContain("request timeout");
  expect(host.textContent).toContain("API reference");
  expect(host.textContent).not.toContain(t("trace.pageCount", { count: 4 }));
  expect(host.textContent).not.toContain(t("trace.visitedCount", { count: 2 }));
  expect(host.textContent).not.toContain("第四页不进入有界 gist");
});

it("shows the first nonempty guide line for core.reason planning", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "core.reason", kind: "plan",
    params: {
      guide_blocks: [{ text: "\n判断由谁负责容量恢复\n第二行不进入摘要" }],
      input_blocks: [{ text: "输入区不进入摘要" }],
      output_blocks: [{ text: "输出协议不进入摘要" }],
    },
  }))));
  expect(host.textContent).toContain(t("chat.inferenceTask"));
  expect(host.textContent).toContain("判断由谁负责容量恢复");
  expect(host.textContent).not.toContain("第二行不进入摘要");
  expect(host.textContent).not.toContain("输入区不进入摘要");
  expect(host.textContent).not.toContain("输出协议不进入摘要");
});

it("summarizes the first readable scalar in a core.reason JSON object", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "core.reason",
    payload: { decision: "rebuild_context", confidence: 0.86, evidence: [{ ref: "turn:trace/1" }] },
  }))));
  expect(host.textContent).toContain("JSON");
  expect(host.textContent).toContain("decision: rebuild_context");
  expect(host.textContent).not.toContain("confidence");
  expect(host.textContent).not.toContain("evidence");

  act(() => root.render(glimpseBody(result({
    actionId: "core.reason",
    payload: { cache_hit: false, retries: 0 },
  }))));
  expect(host.textContent).toContain("cache_hit: false");
  expect(host.textContent).not.toContain("retries");
});

it("falls back to field counts for nested or empty core.reason results", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "core.reason",
    payload: { trace: { nodes: 3 }, tags: ["context"] },
  }))));
  expect(host.textContent).toContain(t("chat.objectFields", { count: 2 }));
  expect(host.textContent).not.toContain("nodes");

  act(() => root.render(glimpseBody(result({ actionId: "core.reason", payload: {} }))));
  expect(host.textContent).toContain(t("chat.objectFields", { count: 0 }));
  expect(glimpseBody(result({ actionId: "core.ask", payload: { question: "not a gist" } }))).toBeNull();
});

it("shows wait conditions and actual job content", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "core.wait",
    payload: { event_kind: "job", timeout_seconds: 30 },
  }))));
  expect(host.textContent).toContain(t("chat.waitJob"));
  expect(host.textContent).toContain("30s");
  expect(host.textContent).not.toContain("completed");

  act(() => root.render(glimpseBody(result({
    actionId: "core.job.status",
    payload: { job_id: "job_9", state: "running", summary: "uv run --locked --extra dev python scripts/test.py --suite full" },
  }))));
  expect(host.textContent).toContain("job_9");
  expect(host.textContent).toContain("running");
  expect(host.textContent).toContain("uv run --locked --extra dev python scripts/test.py --suite full");
});

it("shows ACP briefs and real MCP names and call content", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "subagent.delegate", kind: "plan",
    params: { connection_id: "conn_3", brief: "分析失败原因\n第二行不显示" },
  }))));
  expect(host.textContent).toContain(`${t("chat.delegation")} conn_3`);
  expect(host.textContent).toContain("分析失败原因");
  expect(host.textContent).not.toContain("第二行不显示");

  act(() => root.render(glimpseBody(result({
    actionId: "subagent.delegate",
    payload: { connection_id: "conn_3", job_id: "job_9" },
  }))));
  expect(host.textContent).toContain("conn_3");
  expect(host.textContent).toContain("job_9");
  expect(host.textContent).toContain(t("chat.accepted"));
  expect(host.textContent).not.toContain("running");

  act(() => root.render(glimpseBody(result({
    actionId: "expand.inspect",
    payload: { ref: "mcp:", items: [{ server_id: "filesystem" }, { server_id: "docs" }] },
  }))));
  expect(host.textContent).toContain("filesystem");
  expect(host.textContent).toContain("docs");

  act(() => root.render(glimpseBody(result({
    actionId: "expand.inspect",
    payload: { ref:"mcp:docs", items: [{ tool_name: "read_file" }, { tool_name: "search" }, { tool_name: "get_weather" }] },
  }))));
  expect(host.textContent).toContain("read_file");
  expect(host.textContent).toContain("search");
  expect(host.textContent).toContain("get_weather");

  act(() => root.render(glimpseBody(result({
    actionId: "expand.call",
    params: { server_id: "docs", tool_name: "search", arguments: { query: "Context" } },
    payload: { content: [{ type: "text", text: "找到 2 条相关文档，建议先读取 Context 设计部分。" }] },
  }))));
  expect(host.textContent).toContain("docs:search");
  expect(host.textContent).toContain("找到 2 条相关文档，建议先读取 Context 设计部分。");
});

it("shows created session refs, submitted Markdown and actual Home differences", () => {
  act(() => root.render(glimpseBody(result({
    actionId: "core.session.organize",
    payload: { changed_refs: ["session:node/2026-10-28/1", "session:edge/2026-10-28/2"], created_refs: { "release-review": "session:thread/2026-10-28/7" } },
  }))));
  expect(host.textContent).toContain(`${t("chat.newInterpretations")} release-review`);
  expect(host.textContent).toContain("session:thread/2026-10-28/7");

  act(() => root.render(glimpseBody(result({
    actionId: "memory.write_daily",
    params: { markdown: "## 今日进展\n- 完成 Context 容量恢复设计\n- 补充 4 个回归测试" },
    payload: { ref: "memory:daily/2026-10-28", written: true },
  }))));
  expect(host.textContent).toContain(t("chat.written"));
  expect(host.textContent).toContain("今日进展");
  expect(host.textContent).toContain("完成 Context 容量恢复设计");
  expect(host.textContent).toContain("补充 4 个回归测试");

  act(() => root.render(glimpseBody(result({
    actionId: "home.diff",
    payload: { items: [{ ref: "home:top/agent/context", kind: "change", actual: { text: "Context 容量压力由 provider 重试" }, runtime: { text: "Context 容量压力由 owner 回收并重建" } }] },
  }))));
  expect(host.textContent).toContain("− Context 容量压力由 provider 重试");
  expect(host.textContent).toContain("+ Context 容量压力由 owner 回收并重建");
});
