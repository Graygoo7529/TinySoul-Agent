// @vitest-environment jsdom
import { formatDateTime } from "../../utils/format";
import { t } from "../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Braces, File, FileCode, FileText, Image } from "lucide-react";

import type { JsonObject } from "../../api/v2/json";
import type { WorkspaceResourceRecord } from "../../api/v2/types";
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
import { useAppStore } from "../../store/appStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { useUiPrefsStore } from "../../store/uiPrefsStore";
import { useComposerDraft } from "../chat/composer/composerDraft";
import { resetTurnController } from "../chat/turnController";
import { useWorkspacePage } from "./store";
import { resolveWorkspaceMoveTarget } from "./Sidebar";
import { directoryStats, fileKindIcon, mediaTypeLabel } from "./tree";
import { WorkspacePage } from "./WorkspacePage";
import {
  highlightLinesToHtml,
  languageForFilename,
} from "../../components/markdown/highlightCode";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

if (typeof Range !== "undefined") {
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0);
  Range.prototype.getClientRects ??= () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }) as unknown as DOMRectList;
}

const ACTIVE = "2026-09-29";
const ARCHIVE = "2026-09-28";

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let scrollSpy: ReturnType<typeof vi.fn>;
let originalScrollIntoView: typeof Element.prototype.scrollIntoView;

beforeEach(() => {
  resetTurnController();
  resetAppStores();
  useInspectorStore.getState().close();
  useWorkspacePage.setState({
    day: null,
    ref: null,
    fragment: null,
    panel: "files",
    searchOpen: false,
    drafts: {},
    quickDraft: "",
    activeDocument: null,
    scrollState: { scrollable: false, progress: 0, activeOutlineId: null },
    activeControllers: null,
  });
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
  scrollSpy = vi.fn();
  originalScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollSpy as never;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Element.prototype.scrollIntoView = originalScrollIntoView;
  vi.restoreAllMocks();
  resetTurnController();
  resetAppStores();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function textRecord(
  path: string,
  overrides: Partial<WorkspaceResourceRecord> = {},
): WorkspaceResourceRecord {
  return {
    ref: `workspace:${path}`,
    relative_path: path,
    kind: "text",
    media_type: "text/markdown",
    suffix: ".md",
    summary: "Markdown, 128 bytes",
    size: 128,
    mtime_ns: 1000,
    ...overrides,
  };
}

function manifest(
  day: string,
  records: WorkspaceResourceRecord[],
): Record<string, unknown> {
  return { schema_version: 5, day, resources: records };
}

function textPage(
  ref: string,
  day: string,
  text: string,
  page: { complete?: boolean; next?: string | null; editable?: boolean } = {},
): JsonObject {
  return {
    ref,
    locator: { ref, day },
    day,
    text,
    size: text.length,
    media_type: "text/markdown",
    editable: page.editable ?? true,
    truncated: false,
    complete: page.complete ?? true,
    next_continuation: page.next ?? null,
  };
}

async function renderPage(): Promise<void> {
  await act(async () => {
    root.render(<WorkspacePage />);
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

function fileRow(path: string): HTMLButtonElement {
  // The row tooltip's first line is the path; the second carries the mtime.
  const row = Array.from(container.querySelectorAll("button[title]")).find(
    (candidate) => candidate.getAttribute("title")?.split("\n")[0] === path,
  );
  if (!row) throw new Error(`file row "${path}" not rendered`);
  return row as HTMLButtonElement;
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

describe("WorkspacePage reading", () => {
  it("renders the manifest tree and opens a file", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("notes/a.md"), textRecord("b.txt", { media_type: "text/plain", suffix: ".txt" })])),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(textPage("workspace:notes/a.md", ACTIVE, "# Hello\nworld")),
    );
    await renderPage();

    expect(container.textContent).toContain("notes");
    expect(container.textContent).toContain("a.md");
    expect(container.textContent).toContain("b.txt");

    await act(async () => {
      fileRow("notes/a.md").click();
    });
    expect(useWorkspacePage.getState().ref).toBe("workspace:notes/a.md");
    const reads = endpoint.calls("/v2/workspace/resource");
    expect(reads).toHaveLength(1);
    expect(queryOf(reads[0], "ref")).toBe("workspace:notes/a.md");
    expect(queryOf(reads[0], "day")).toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("Hello");
  });

  it("pages a long file with Show more and the continuation token", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("a.md")])),
    );
    endpoint.get("/v2/workspace/resource", (request) =>
      queryOf(request, "continuation") === null
        ? jsonResponse(textPage("workspace:a.md", ACTIVE, "line1\nline2", { complete: false, next: "tok1" }))
        : jsonResponse(textPage("workspace:a.md", ACTIVE, "line3", { complete: true })),
    );
    await renderPage();
    await act(async () => {
      fileRow("a.md").click();
    });
    expect(container.textContent).toContain("line1");
    expect(container.textContent).not.toContain("line3");

    await act(async () => {
      buttonByText(t("common.showMore")).click();
    });
    await flush();
    expect(container.textContent).toContain("line3");
    const reads = endpoint.calls("/v2/workspace/resource");
    expect(reads).toHaveLength(2);
    expect(queryOf(reads[1], "continuation")).toBe("tok1");
    expect(container.textContent).not.toContain(t("common.showMore"));
  });

  it("locates a #L fragment in the line view and highlights the real line", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("a.md")])),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(textPage("workspace:a.md", ACTIVE, "one\ntwo\nthree\nfour\nfive")),
    );
    useWorkspacePage.getState().openFile({
      ref: "workspace:a.md",
      day: null,
      fragment: "L3",
    });
    await renderPage();
    await flush();

    const highlighted = container.querySelector("#ws-line-3");
    expect(highlighted).not.toBeNull();
    expect(highlighted?.className).toContain("bg-accent-soft");
    expect(highlighted?.textContent).toContain("three");
    expect(scrollSpy).toHaveBeenCalled();

    // The rendered view stays one click away.
    await act(async () => {
      buttonByText(t("workspace.showRendered")).click();
    });
    expect(container.querySelector("#ws-line-3")).toBeNull();
    expect(container.textContent).toContain("three");
  });
});

// ---------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------

describe("WorkspacePage editing", () => {
  it("gates editing behind the full read and saves with overwrite", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("a.md")])),
    );
    endpoint.get("/v2/workspace/resource", (request) =>
      queryOf(request, "full") === "true"
        ? jsonResponse(textPage("workspace:a.md", ACTIVE, "full text here"))
        : jsonResponse(textPage("workspace:a.md", ACTIVE, "partial", { complete: false, next: "tok1" })),
    );
    endpoint.on("PUT", "/v2/workspace/resource", () =>
      jsonResponse({
        record: textRecord("a.md", { mtime_ns: 2000 }),
        manifest: manifest(ACTIVE, [textRecord("a.md", { mtime_ns: 2000 })]),
      }),
    );
    await renderPage();
    await act(async () => {
      fileRow("a.md").click();
    });

    // The paged screen is not the whole file: editing needs the full read.
    await act(async () => {
      buttonByText(t("common.edit")).click();
    });
    const reads = endpoint.calls("/v2/workspace/resource");
    expect(reads.some((request) => queryOf(request, "full") === "true")).toBe(true);
    // Markdown files open in the WYSIWYG editor; drive source mode for the textarea.
    await act(async () => {
      buttonByText(t("workspace.editorSource")).click();
    });
    const editor = container.querySelector("textarea");
    expect(editor).not.toBeNull();
    expect(editor?.value).toBe("full text here");
    const readsBeforeSwitch = endpoint.calls("/v2/workspace/resource").length;
    act(() => useUiPrefsStore.setState({ pending: { locale: "en-US" } }));
    expect(container.querySelector("textarea")).toBe(editor);
    expect(editor?.value).toBe("full text here");
    expect(endpoint.calls("/v2/workspace/resource")).toHaveLength(readsBeforeSwitch);
    expect(endpoint.calls("/v2/workspace/resource", "PUT")).toHaveLength(0);

    await act(async () => {
      buttonByText(t("common.save")).click();
    });
    const writes = endpoint.calls("/v2/workspace/resource", "PUT");
    expect(writes).toHaveLength(1);
    expect(bodyJson(writes[0])).toEqual({
      ref: "workspace:a.md",
      text: "full text here",
      overwrite: true,
    });
    // The draft is cleared; the committed manifest replaced the index.
    expect(container.querySelector("textarea")).toBeNull();
  });

  it("keeps the file read-only when the full read is rejected", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("a.md")])),
    );
    endpoint.get("/v2/workspace/resource", (request) =>
      queryOf(request, "full") === "true"
        ? errorResponse(422, "workspace.too_large")
        : jsonResponse(textPage("workspace:a.md", ACTIVE, "partial", { complete: false, next: "tok1" })),
    );
    await renderPage();
    await act(async () => {
      fileRow("a.md").click();
    });
    await act(async () => {
      buttonByText(t("common.edit")).click();
    });
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.textContent).toContain("partial");
  });
});

// ---------------------------------------------------------------------------
// Archive
// ---------------------------------------------------------------------------

describe("WorkspacePage archived day", () => {
  it("reads the archived day read-only, never falling back to today", async () => {
    endpoint.get("/v2/workspace/manifest", (request) =>
      queryOf(request, "day") === ARCHIVE
        ? jsonResponse(manifest(ARCHIVE, [textRecord("old.md")]))
        : jsonResponse(manifest(ACTIVE, [textRecord("today.md")])),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(textPage("workspace:old.md", ARCHIVE, "archived body")),
    );
    await renderPage();
    expect(container.querySelector(`button[aria-label="${t("workspace.newFile")}"]`)).not.toBeNull();
    await act(async () => useWorkspacePage.getState().setDay(ARCHIVE));

    expect(container.textContent).toContain("old.md");
    expect(container.textContent).not.toContain("today.md");
    await act(async () => {
      fileRow("old.md").click();
    });
    const reads = endpoint.calls("/v2/workspace/resource");
    expect(queryOf(reads[0], "day")).toBe(ARCHIVE);
    expect(container.textContent).toContain(t("workspace.archivedReadOnly"));
    // No write affordances in an archived view.
    expect(container.textContent).not.toContain(t("common.edit"));
    expect(container.querySelector(`button[aria-label="${t("workspace.newFile")}"]`)).toBeNull();
    expect(container.querySelector(`button[aria-label="${t("workspace.moveTrash")}"]`)).toBeNull();
    expect(container.querySelector("textarea")).toBeNull();
    expect(endpoint.calls("/v2/workspace/resource", "PUT")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Trash and restore
// ---------------------------------------------------------------------------

describe("WorkspacePage trash", () => {
  it("moves a file to the trash and clears the selection", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("a.md")])),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(textPage("workspace:a.md", ACTIVE, "body")),
    );
    endpoint.post("/v2/workspace/trash", () =>
      jsonResponse({
        trash: {
          ref: "trash:1",
          trash_id: "1",
          original: textRecord("a.md"),
          descendants: [],
          trashed_at: 1_727_500_000,
          day: ACTIVE,
        },
        manifest: manifest(ACTIVE, []),
      }),
    );
    await renderPage();
    await act(async () => {
      fileRow("a.md").click();
    });
    await act(async () => {
      (container.querySelector(`button[aria-label="${t("workspace.moveTrash")}"]`) as HTMLButtonElement).click();
    });
    await act(async () => {
      buttonByText(t("workspace.moveTrash")).click();
    });
    const trashed = endpoint.calls("/v2/workspace/trash", "POST");
    expect(trashed).toHaveLength(1);
    expect(bodyJson(trashed[0])).toEqual({ ref: "workspace:a.md" });
    expect(useWorkspacePage.getState().ref).toBeNull();
    expect(container.textContent).toContain(t("workspace.noFiles"));
  });

  it("restores a trashed item", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [])),
    );
    let trashReads = 0;
    endpoint.get("/v2/workspace/trash", () => {
      trashReads += 1;
      return jsonResponse({
        day: ACTIVE,
        items:
          trashReads === 1
            ? [
                {
                  ref: "trash:1",
                  trash_id: "1",
                  original: textRecord("a.md"),
                  descendants: [],
                  trashed_at: 1_727_500_000,
                  day: ACTIVE,
                },
              ]
            : [],
        next_continuation: null,
      });
    });
    endpoint.post("/v2/workspace/restore", () =>
      jsonResponse({
        record: textRecord("a.md"),
        manifest: manifest(ACTIVE, [textRecord("a.md")]),
      }),
    );
    await renderPage();
    await act(async () => {
      buttonByText(t("workspace.trash")).click();
    });
    expect(container.textContent).toContain("a.md");

    await act(async () => {
      buttonByText(t("settings.restore")).click();
    });
    const restores = endpoint.calls("/v2/workspace/restore", "POST");
    expect(restores).toHaveLength(1);
    expect(bodyJson(restores[0])).toEqual({ trash_ref: "trash:1" });
    // The trash list re-read and is now empty; the file is back in the index.
    await act(async () => {
      buttonByText(t("workspace.files")).click();
    });
    expect(container.textContent).toContain("a.md");
  });
});

// ---------------------------------------------------------------------------
// External changes
// ---------------------------------------------------------------------------

describe("WorkspacePage external changes", () => {
  it("keeps the unsaved draft and asks before reloading", async () => {
    const recordV1 = textRecord("a.md", { mtime_ns: 1000, size: 8 });
    const recordV2 = textRecord("a.md", { mtime_ns: 2000, size: 9 });
    let manifestReads = 0;
    endpoint.get("/v2/workspace/manifest", () => {
      manifestReads += 1;
      return jsonResponse(manifest(ACTIVE, [manifestReads === 1 ? recordV1 : recordV2]));
    });
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(textPage("workspace:a.md", ACTIVE, "original")),
    );
    await renderPage();
    await act(async () => {
      fileRow("a.md").click();
    });
    await act(async () => {
      buttonByText(t("common.edit")).click();
    });
    await act(async () => {
      buttonByText(t("workspace.editorSource")).click();
    });
    expect(container.querySelector("textarea")?.value).toBe("original");

    // An external change arrives through a manifest refresh (window refocus).
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(container.textContent).toContain(t("workspace.changedOnDisk"));
    // The draft was never overwritten.
    expect(container.querySelector("textarea")?.value).toBe("original");

    await act(async () => {
      buttonByText(t("workspace.keepEditing")).click();
    });
    expect(container.textContent).not.toContain(t("workspace.changedOnDisk"));
    expect(container.querySelector("textarea")?.value).toBe("original");

    // No new change: the banner does not come back on the next refresh.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(container.textContent).not.toContain(t("workspace.changedOnDisk"));
  });
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

describe("WorkspacePage search", () => {
  it("runs a query and opens the hit in place with its fragment", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("notes/a.md")])),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(textPage("workspace:notes/a.md", ACTIVE, "hello\nworld")),
    );
    endpoint.get("/v2/config/actions", () =>
      jsonResponse({
        scenario: "user",
        domains: ["workspace"],
        actions: [
          {
            id: "workspace.search",
            tool: {
              description: "Search the workspace",
              schema: {
                oneOf: [
                  {
                    properties: {
                      source: {
                        oneOf: [
                          {
                            properties: {
                              kind: { enum: ["query"] },
                              query: { type: "string" },
                              literal: { type: "boolean" },
                              regex: { type: "boolean" },
                            },
                          },
                        ],
                      },
                    },
                  },
                ],
              },
            },
            retrieval: {
              scope: { properties: { kind: { enum: ["workspace", "directory", "file"] } } },
              where: { properties: { tags: { type: "array" } } },
              sources: ["query", "directory", "refs", "result"],
              operations: ["select", "rerank", "filter"],
              query: { channels: ["lexical", "embedding"] },
              steps: {},
              max_steps: 2,
              page: { max_items: 50, max_chars: 40000 },
            },
          },
        ],
      }),
    );
    endpoint.post("/v2/workspace/search", () =>
      jsonResponse({
        result_handle: "sr:1",
        scope: { kind: "workspace" },
        source: "query",
        items: [
          {
            ref: "workspace:notes/a.md#L1",
            title: "a.md",
            rank: 1,
            evidence: [
              {
                ref: "workspace:notes/a.md#L1",
                text: "hello world",
                kind: "content",
                basis: ["lexical"],
                matches: [{ kind: "lexical", start: 0, end: 5, relation: null }],
              },
            ],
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
    await renderPage();

    await act(async () => {
      (container.querySelector(`button[aria-label="${t("workspace.search")}"]`) as HTMLButtonElement).click();
    });
    await flush();
    const input = container.querySelector(`input[aria-label="${t("home.searchContent")}"]`) as HTMLInputElement;
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(input, "hello");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      buttonByText(t("resources.search")).click();
    });
    const searches = endpoint.calls("/v2/workspace/search", "POST");
    expect(searches).toHaveLength(1);
    expect(bodyJson(searches[0])).toMatchObject({
      source: { kind: "query", scope: { kind: "workspace" }, query: "hello" },
      page: { limit: 20 },
    });
    // The evidence excerpt highlights the real match range.
    expect(container.querySelector("mark")?.textContent).toBe("hello");

    // Open the hit from inside the panel (the tree row shows the same name).
    const panel = container.querySelector(`aside[aria-label="${t("workspace.search")}"]`);
    expect(panel).not.toBeNull();
    const resultButton = Array.from(panel!.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === "a.md",
    );
    expect(resultButton).toBeDefined();
    await act(async () => {
      (resultButton as HTMLButtonElement).click();
    });
    const page = useWorkspacePage.getState();
    expect(page.ref).toBe("workspace:notes/a.md");
    expect(page.fragment).toBe("L1");
    // The frozen results stay open behind the opened file.
    expect(page.searchOpen).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tree presentation
// ---------------------------------------------------------------------------

describe("fileKindIcon", () => {
  it("maps recognized suffixes and image media types, gray File otherwise", () => {
    expect(fileKindIcon(textRecord("a.md"))).toMatchObject({ Icon: FileText });
    expect(fileKindIcon(textRecord("a.md")).className).toContain("text-info");
    expect(fileKindIcon(textRecord("a.MD", { suffix: ".MD" })).Icon).toBe(FileText);
    expect(
      fileKindIcon(textRecord("build.py", { suffix: ".py", media_type: "text/x-python" })).Icon,
    ).toBe(FileCode);
    expect(
      fileKindIcon(textRecord("data.json", { suffix: ".json", media_type: "application/json" })).Icon,
    ).toBe(Braces);
    expect(
      fileKindIcon(textRecord("chart.png", { suffix: ".png", media_type: "image/png" })).Icon,
    ).toBe(Image);
    const unknown = fileKindIcon(
      textRecord("report.pdf", { suffix: ".pdf", media_type: "application/pdf" }),
    );
    expect(unknown.Icon).toBe(File);
    expect(unknown.className).toBe("text-fg-faint");
  });
});

describe("WorkspacePage tree presentation", () => {
  it("renders typed icons in the tree and opens explicit directory records on click", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [
        textRecord("notes", { kind: "directory", media_type: "inode/directory", suffix: "", size: 0, summary: "Directory" }),
        textRecord("notes/a.md"),
        textRecord("data.json", { suffix: ".json", media_type: "application/json" }),
        textRecord("archive/report.pdf", { suffix: ".pdf", media_type: "application/pdf" }),
      ])),
    );
    await renderPage();
    const mdRow = fileRow("notes/a.md");
    expect(mdRow.querySelector("svg.text-info")).not.toBeNull();
    const jsonRow = fileRow("data.json");
    expect(jsonRow.querySelector("svg.text-warning")).not.toBeNull();
    const pdfRow = fileRow("archive/report.pdf");
    expect(pdfRow.querySelector("svg.text-fg-faint")).not.toBeNull();

    const dirRow = container.querySelector('button[title="notes"]') as HTMLButtonElement;
    await act(async () => {
      dirRow.click();
    });
    expect(useWorkspacePage.getState().ref).toBe("workspace:notes");
    expect(container.textContent).toContain(t("workspace.directoryHint"));
  });
});

// ---------------------------------------------------------------------------
// Header semantics
// ---------------------------------------------------------------------------

describe("mediaTypeLabel", () => {
  it("labels known types, passes unknown values through, hides empty", () => {
    expect(mediaTypeLabel("text/markdown")).toBe("Markdown");
    expect(mediaTypeLabel("text/x-python")).toBe("Python");
    expect(mediaTypeLabel("image/png")).toBe("PNG 图片");
    expect(mediaTypeLabel("inode/directory")).toBe("目录");
    expect(mediaTypeLabel("application/octet-stream")).toBe("二进制");
    expect(mediaTypeLabel("application/x-custom")).toBe("application/x-custom");
    expect(mediaTypeLabel("")).toBeNull();
  });
});

describe("WorkspacePage header semantics", () => {
  it("shows a readable type label and file size in the header", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [
        textRecord("notes/a.md"),
      ])),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(textPage("workspace:notes/a.md", ACTIVE, "# Hello")),
    );
    await renderPage();
    await act(async () => {
      fileRow("notes/a.md").click();
    });
    expect(container.textContent).toContain("Markdown");
    expect(container.textContent).not.toContain("text/markdown");
    expect(container.querySelector('span[title="text/markdown"]')).not.toBeNull();
    expect(container.textContent).toContain("128 B");
  });

  it("labels directories without showing a meaningless 0 B size", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [
        textRecord("notes", {
          kind: "directory",
          media_type: "inode/directory",
          suffix: "",
          size: 0,
          summary: "Directory",
        }),
        textRecord("notes/a.md"),
      ])),
    );
    await renderPage();
    act(() => {
      useWorkspacePage.getState().select("workspace:notes");
    });
    expect(container.textContent).toContain(t("trace.directory"));
    expect(container.textContent).toContain(t("workspace.directoryHint"));
    expect(container.textContent).not.toContain("0 B");
  });
});

// ---------------------------------------------------------------------------
// Upload entry
// ---------------------------------------------------------------------------

describe("WorkspacePage upload entry", () => {
  it("uploads through the toolbar button via the same writeBlob path as drop", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("a.md")])),
    );
    endpoint.on("PUT", "/v2/workspace/blob", (request) =>
      jsonResponse({
        record: textRecord(queryOf(request, "ref")?.replace(/^workspace:/, "") ?? "photo.png"),
        manifest: manifest(ACTIVE, [textRecord("a.md")]),
      }),
    );
    await renderPage();

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.multiple).toBe(true);
    const button = container.querySelector(`button[aria-label="${t("workspace.upload")}"]`) as HTMLButtonElement;
    expect(button).not.toBeNull();

    // The button opens the picker (input.click()); the choice arrives as change.
    const clickSpy = vi.spyOn(input, "click").mockImplementation(() => {});
    await act(async () => {
      button.click();
    });
    expect(clickSpy).toHaveBeenCalled();

    const file = new window.File([new Uint8Array([1, 2])], "photo.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const puts = endpoint.calls("/v2/workspace/blob", "PUT");
    expect(puts).toHaveLength(1);
    expect(queryOf(puts[0], "ref")).toBe("workspace:photo.png");
    expect(queryOf(puts[0], "overwrite")).toBe("false");
    // The picker resets so the same file can be chosen again.
    expect(input.value).toBe("");
  });

  it("hides the upload button on archived days", async () => {
    endpoint.get("/v2/workspace/manifest", (request) =>
      queryOf(request, "day") === ARCHIVE
        ? jsonResponse(manifest(ARCHIVE, [textRecord("old.md")]))
        : jsonResponse(manifest(ACTIVE, [textRecord("today.md")])),
    );
    await renderPage();
    expect(container.querySelector(`button[aria-label="${t("workspace.upload")}"]`)).not.toBeNull();
    await act(async () => {
      useWorkspacePage.getState().setDay(ARCHIVE);
    });
    await flush();
    expect(container.querySelector(`button[aria-label="${t("workspace.upload")}"]`)).toBeNull();
    expect(container.querySelector(`button[aria-label="${t("workspace.newFile")}"]`)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Tree row facts
// ---------------------------------------------------------------------------

describe("WorkspacePage tree row facts", () => {
  it("keeps rows free of size text and shows the modified time in the row tooltip", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [
        textRecord("notes/a.md", { size: 128, mtime_ns: 1759968000 * 1e9 }),
        textRecord("big.json", { suffix: ".json", media_type: "application/json", size: 18 * 1024 }),
        textRecord("crowded.md", { size: 999 }),
      ])),
    );
    await renderPage();
    const aRow = fileRow("notes/a.md");
    expect(aRow.textContent).not.toContain("128 B");
    expect(aRow.title).toContain("notes/a.md");
    expect(aRow.title).toContain(formatDateTime(1759968000));
    const bigRow = fileRow("big.json");
    expect(bigRow.textContent).not.toContain("18.0 KB");
    const crowdedRow = fileRow("crowded.md");
    expect(crowdedRow.textContent).not.toContain("999 B");
    // Directory rows keep the plain path tooltip.
    const dirRow = container.querySelector('button[title="notes"]') as HTMLButtonElement;
    expect(dirRow).not.toBeNull();
    expect(dirRow.title).toBe("notes");
  });
});

// ---------------------------------------------------------------------------
// Directory stats
// ---------------------------------------------------------------------------

describe("directoryStats", () => {
  it("counts only direct children and their bytes", () => {
    const stats = directoryStats([
      textRecord("notes", { kind: "directory", media_type: "inode/directory", suffix: "" }),
      textRecord("notes/a.md", { size: 100 }),
      textRecord("notes/b.md", { size: 200 }),
      textRecord("notes/raw", { kind: "directory", media_type: "inode/directory", suffix: "" }),
      textRecord("notes/raw/nested.md", { size: 500 }),
      textRecord("other.md", { size: 999 }),
    ], "notes");
    expect(stats).toEqual({ files: 2, subdirs: 1, totalBytes: 300 });
  });

  it("returns zeros for an empty or unknown directory", () => {
    expect(directoryStats([textRecord("a.md")], "notes")).toEqual({
      files: 0,
      subdirs: 0,
      totalBytes: 0,
    });
  });
});

describe("WorkspacePage directory stats", () => {
  it("shows direct-child stats in the directory placeholder", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [
        textRecord("notes", { kind: "directory", media_type: "inode/directory", suffix: "" }),
        textRecord("notes/a.md", { size: 128 }),
        textRecord("notes/b.md", { size: 1024 }),
        textRecord("notes/raw", { kind: "directory", media_type: "inode/directory", suffix: "" }),
        textRecord("notes/raw/nested.md", { size: 4096 }),
      ])),
    );
    await renderPage();
    act(() => {
      useWorkspacePage.getState().select("workspace:notes");
    });
    expect(container.textContent).toContain("2 个文件");
    expect(container.textContent).toContain("1 个子目录");
    // Only direct file bytes — the nested file is not counted.
    expect(container.textContent).toContain("1.1 KB");
    expect(container.textContent).not.toContain("5.1 KB");
  });

  it("says 空目录 for a directory without direct children", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [
        textRecord("drafts", { kind: "directory", media_type: "inode/directory", suffix: "" }),
        textRecord("a.md"),
      ])),
    );
    await renderPage();
    act(() => {
      useWorkspacePage.getState().select("workspace:drafts");
    });
    expect(container.textContent).toContain("空目录");
  });
});

// ---------------------------------------------------------------------------
// Move validation, syntax highlighting, drop upload, and shortcuts
// ---------------------------------------------------------------------------

describe("resolveWorkspaceMoveTarget", () => {
  it("allows moving across directories or back to root while rejecting no-ops and self/descendant folder drops", () => {
    expect(resolveWorkspaceMoveTarget("b.txt", "file", "notes")).toBe("notes/b.txt");
    expect(resolveWorkspaceMoveTarget("notes/a.md", "file", "")).toBe("a.md");
    expect(resolveWorkspaceMoveTarget("notes/a.md", "file", "notes")).toBeNull();
    expect(resolveWorkspaceMoveTarget("b.txt", "file", "")).toBeNull();
    expect(resolveWorkspaceMoveTarget("notes", "directory", "notes")).toBeNull();
    expect(resolveWorkspaceMoveTarget("notes", "directory", "notes/sub")).toBeNull();
    expect(resolveWorkspaceMoveTarget("notes", "directory", "archive")).toBe("archive/notes");
  });
});

describe("Workspace code highlighting, structured preview, drop upload, and shortcuts", () => {
  it("balances multi-line highlight.js spans across lines and highlights Python files with line numbers", async () => {
    expect(languageForFilename("scripts/run.py")).toBe("python");
    const lines = highlightLinesToHtml('msg = """hello\nworld"""\ndef f():\n    return 1', "python");
    expect(lines).toHaveLength(4);
    expect(lines?.[0]).toContain("hljs-string");
    expect(lines?.[0]?.endsWith("</span>")).toBe(true);
    expect(lines?.[1]?.startsWith('<span class="hljs-string">')).toBe(true);

    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(
        manifest(ACTIVE, [
          textRecord("run.py", {
            suffix: ".py",
            media_type: "text/x-python",
            size: 42,
          }),
          textRecord("config.json", {
            suffix: ".json",
            media_type: "application/json",
            size: 28,
          }),
        ]),
      ),
    );
    endpoint.get("/v2/workspace/resource", (request) =>
      queryOf(request, "ref") === "workspace:config.json"
        ? jsonResponse({
            ...textPage("workspace:config.json", ACTIVE, '{"alpha": 1, "beta": true}'),
            media_type: "application/json",
          })
        : jsonResponse({
            ...textPage("workspace:run.py", ACTIVE, "def compute(x: int) -> int:\n    return x + 1"),
            media_type: "text/x-python",
          }),
    );

    await renderPage();
    await act(async () => {
      fileRow("run.py").click();
    });
    await flush();
    expect(container.querySelector("#ws-line-1 .hljs-keyword")?.textContent).toBe("def");

    // JSON file supports 1-click toggle between highlighted source and JsonTree
    await act(async () => {
      fileRow("config.json").click();
    });
    await flush();
    await act(async () => {
      buttonByText(t("workspace.rendered")).click();
    });
    expect(container.querySelector(".json-tree .jt-key")?.textContent).toContain('"alpha"');
  });

  it("uploads dropped external files to the hovered folder, pre-fills active folder on New File, and handles F2 / Ctrl+E", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(
        manifest(ACTIVE, [
          textRecord("notes", {
            kind: "directory",
            media_type: "inode/directory",
            suffix: "",
            size: 0,
          }),
          textRecord("notes/a.md"),
        ]),
      ),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(textPage("workspace:notes/a.md", ACTIVE, "# Inside notes")),
    );
    endpoint.on("PUT", "/v2/workspace/blob", () =>
      jsonResponse({
        record: textRecord("notes/dropped.txt", { suffix: ".txt", media_type: "text/plain" }),
        manifest: manifest(ACTIVE, [
          textRecord("notes", { kind: "directory", media_type: "inode/directory", suffix: "", size: 0 }),
          textRecord("notes/a.md"),
          textRecord("notes/dropped.txt", { suffix: ".txt", media_type: "text/plain" }),
        ]),
      }),
    );

    await renderPage();
    await act(async () => {
      fileRow("notes/a.md").click();
    });
    await flush();

    // Markdown read-only header highlights Edit with aurora sheath and omits redundant Source toggle
    const editBtn = buttonByText(t("common.edit"));
    expect(editBtn.className).toContain("aurora-sheath");
    expect(editBtn.className).toContain("btn-aurora-action");
    expect(
      Array.from(container.querySelectorAll("button")).some(
        (btn) => btn.textContent?.trim() === t("workspace.editorSource"),
      ),
    ).toBe(false);

    // New File pre-fills "notes/" when "notes/a.md" is selected
    const newFileBtn = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("workspace.newFile")}"]`,
    )!;
    await act(async () => newFileBtn.click());
    const modalInput = document.body.querySelector<HTMLInputElement>(
      'input.font-mono',
    )!;
    expect(modalInput?.value).toBe("notes/");
    await act(async () => {
      buttonByText(t("runtime.cancel")).click();
    });

    // External file drop onto the "notes" directory row uploads to workspace:notes/dropped.txt
    const notesFolderEl = container.querySelector<HTMLElement>(
      '[data-ws-drop-dir="notes"]',
    )!;
    const droppedFile = new window.File(["hello"], "dropped.txt", {
      type: "text/plain",
    });
    await act(async () => {
      const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(dropEvent, "dataTransfer", {
        value: {
          types: ["Files"],
          files: [droppedFile],
          dropEffect: "copy",
        },
      });
      notesFolderEl.dispatchEvent(dropEvent);
    });
    await flush();
    const blobPuts = endpoint.calls("/v2/workspace/blob", "PUT");
    expect(blobPuts).toHaveLength(1);
    expect(queryOf(blobPuts[0], "ref")).toBe("workspace:notes/dropped.txt");

    // F2 opens move/rename modal; Escape closes; Ctrl+E enters edit mode
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F2", bubbles: true }),
      );
    });
    expect(document.body.textContent).toContain(t("workspace.targetPath"));
    await act(async () => {
      buttonByText(t("runtime.cancel")).click();
    });

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "e",
          code: "KeyE",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    await flush();
    expect(container.querySelector('[role="textbox"]')).not.toBeNull();
  });

  it("switches to the Outline tab and binds archived read-only days via the compact calendar popover", async () => {
    endpoint.get("/v2/workspace/manifest", (request) =>
      queryOf(request, "day") === ARCHIVE
        ? jsonResponse(manifest(ARCHIVE, [textRecord("archived.md")]))
        : jsonResponse(manifest(ACTIVE, [textRecord("today.md")])),
    );

    await renderPage();
    expect(container.textContent).toContain("today.md");
    expect(container.querySelector('input[type="text"]')).toBeNull();

    // Workspace top tab order places Outline to the left of Files ([大纲 | 文件 | 回收站]),
    // while initial default panel opens Files directly.
    const tabButtons = Array.from(
      container.querySelectorAll(
        "aside > div:first-child button:not([data-day-picker-trigger])",
      ),
    ).map((el) => el.textContent?.trim());
    expect(tabButtons).toEqual([
      t("workspace.outlineTab"),
      t("workspace.filesTab"),
      t("workspace.trashTab"),
    ]);
    expect(useWorkspacePage.getState().panel).toBe("files");

    // Switch sidebar to Outline tab when no file is selected and back to Files.
    await act(async () => {
      buttonByText(t("workspace.outlineTab")).click();
    });
    expect(useWorkspacePage.getState().panel).toBe("outline");
    expect(container.textContent).toContain(t("workspace.outlineTitle"));
    expect(container.textContent).toContain(t("workspace.outlineNoFile"));

    await act(async () => {
      buttonByText(t("workspace.filesTab")).click();
    });
    expect(useWorkspacePage.getState().panel).toBe("files");
    expect(
      container.querySelector(`button[aria-label="${t("workspace.newFile")}"]`),
    ).not.toBeNull();

    // Open compact DayPickerPopoverButton and switch to archived read-only day.
    const dayTrigger = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("workspace.workspaceDay")}"]`,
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
    await flush();

    expect(useWorkspacePage.getState().day).toBe(ARCHIVE);
    expect(dayTrigger?.getAttribute("data-archived")).toBe("true");
    expect(dayTrigger?.textContent).toBe("");
    expect(dayTrigger?.title).toContain(ARCHIVE);
    expect(container.textContent).toContain("archived.md");
    // Write actions and active-day search are hidden in archived read-only mode.
    expect(
      container.querySelector(`button[aria-label="${t("workspace.newFile")}"]`),
    ).toBeNull();

    // 1-click return to current active day from the popover footer.
    await act(async () => {
      dayTrigger!.click();
    });
    const returnActiveBtn = Array.from(
      document.body.querySelectorAll("button"),
    ).find((btn) => btn.textContent?.includes(t("workspace.switchToActiveDay")));
    expect(returnActiveBtn).toBeDefined();
    await act(async () => {
      returnActiveBtn!.click();
    });
    await flush();
    expect(useWorkspacePage.getState().day).toBeNull();
    expect(dayTrigger?.getAttribute("data-archived")).toBe("false");
  });

  it("renders live Markdown headings in WorkspaceOutlinePanel, navigates on click, and locates #heading-slug fragments", async () => {
    const docBody = [
      "# Overview",
      "Intro prose.",
      "## Design Goals",
      "Details here.",
      "### 原则",
      "Core rule.",
    ].join("\n");
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("plan.md")])),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(textPage("workspace:plan.md", ACTIVE, docBody)),
    );

    await renderPage();
    await act(async () => {
      useWorkspacePage.getState().openFile({
        ref: "workspace:plan.md",
        day: null,
        fragment: "design-goals",
      });
    });
    await flush();

    // `#design-goals` fragment attaches `data-heading-slug` and scrolls the target heading into view.
    const goalHeading = container.querySelector<HTMLElement>(
      '[data-heading-slug="design-goals"]',
    );
    expect(goalHeading).not.toBeNull();
    expect(goalHeading?.textContent).toBe("Design Goals");
    expect(scrollSpy).toHaveBeenCalled();

    // Switch sidebar to Outline and verify all 3 headings render without duplicate HTTP reads.
    const readsBefore = endpoint.calls("/v2/workspace/resource").length;
    await act(async () => {
      buttonByText(t("workspace.outlineTab")).click();
    });
    expect(endpoint.calls("/v2/workspace/resource").length).toBe(readsBefore);
    const outlinePanel = container.querySelector(
      '[data-testid="workspace-outline-panel"]',
    );
    expect(outlinePanel?.textContent).toContain("Overview");
    expect(outlinePanel?.textContent).toContain("Design Goals");
    expect(outlinePanel?.textContent).toContain("原则");

    scrollSpy.mockClear();
    const ruleBtn = Array.from(outlinePanel!.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("原则"),
    );
    expect(ruleBtn).toBeDefined();
    await act(async () => {
      ruleBtn!.click();
    });
    expect(scrollSpy).toHaveBeenCalled();
  });

  it("supports collapsible sidebar wrapper and multi-step WorkspaceCompanionDock (orb/capsule switch, idle zero-toast send, and handoff to main chat)", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(manifest(ACTIVE, [textRecord("notes.md")])),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(
        textPage("workspace:notes.md", ACTIVE, "# 标题\n你好 TinySoul 伴读测试"),
      ),
    );
    endpoint.post("/v2/requests", () =>
      jsonResponse({
        accepted: true,
        request_id: "turn_quick_1",
        turn_id: "2026-09-29/1",
        kind: "user",
        queued: false,
      }),
    );
    endpoint.get("/v2/requests/turn_quick_1", () =>
      jsonResponse({
        request_id: "turn_quick_1",
        turn_id: "2026-09-29/1",
        kind: "user",
        state: "running",
        active_day: ACTIVE,
        cancel_requested: false,
        wait_reason: null,
        question: null,
        budget_request: null,
        jobs: [],
      }),
    );
    endpoint.get("/v2/requests/turn_quick_1/interactions", () =>
      jsonResponse({
        ref: "turn:2026-09-29/1",
        turn_id: "2026-09-29/1",
        day: ACTIVE,
        items: [],
        pending_items: [],
        next_continuation: null,
      }),
    );

    useUiPrefsStore.setState((s) => ({
      ...s,
      saved: { ...s.saved, reducedMotion: true },
    }));
    useAppStore.getState().activateOrToggleTab("workspace");
    await renderPage();

    // Sidebar starts expanded, collapses on second active NavRail click, and re-expands.
    const sidebarShell = container.querySelector(
      '[data-studio-sidebar="workspace"]',
    );
    expect(sidebarShell?.getAttribute("data-collapsed")).toBe("false");
    await act(async () => {
      useAppStore.getState().activateOrToggleTab("workspace");
    });
    expect(sidebarShell?.getAttribute("data-collapsed")).toBe("true");

    // Open file to populate live word telemetry.
    await act(async () => {
      useAppStore.getState().activateOrToggleTab("workspace");
      fileRow("notes.md").click();
    });
    await flush();

    // Step 1 defaults to Star-Ring Orb (`orb`).
    const orbTrigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-trigger-orb"]',
    );
    expect(orbTrigger).not.toBeNull();

    // Click Orb -> Step 2 action icon toolbar unfurls (showing word count without `%`);
    // clicking style toggle morphs immediately into resting corner-adsorbed quiet capsule!
    await act(async () => {
      orbTrigger!.click();
    });
    const toolbar = container.querySelector('[data-testid="ws-dock-toolbar"]');
    expect(toolbar).not.toBeNull();
    expect(toolbar?.textContent).toContain("9");
    expect(toolbar?.textContent).not.toContain("%");

    const styleToggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-toggle-style"]',
    );
    await act(async () => {
      styleToggle!.click();
    });
    expect(useAppStore.getState().workspaceDockStyle).toBe("capsule");
    expect(
      container.querySelector('[data-testid="ws-dock-toolbar"]'),
    ).toBeNull();
    const restingCapsule = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-trigger-capsule"]',
    );
    expect(restingCapsule).not.toBeNull();

    // Click quiet corner capsule -> reopen toolbar -> open Step 3 floating aurora composer!
    await act(async () => {
      restingCapsule!.click();
    });
    const quickChatBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-quick-chat"]',
    );
    await act(async () => {
      quickChatBtn!.click();
    });
    const textarea = container.querySelector<HTMLTextAreaElement>(
      '[data-testid="ws-dock-textarea"]',
    );
    expect(textarea).not.toBeNull();
    const idleSendBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-send"]',
    );
    expect(idleSendBtn?.disabled).toBe(true);
    expect(idleSendBtn?.className).toContain("btn-aurora-send");
    expect(idleSendBtn?.className).not.toContain("aurora-sheath ");

    await act(async () => {
      useWorkspacePage.getState().setQuickDraft("总结这篇笔记的核心要点");
    });
    const sendBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-send"]',
    );
    expect(sendBtn?.disabled).toBe(false);
    expect(sendBtn?.className).toContain("aurora-sheath");

    await act(async () => {
      sendBtn!.click();
    });
    await flush();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const posts = endpoint.calls("/v2/requests", "POST");
    expect(posts).toHaveLength(1);
    expect(bodyJson(posts[0])).toMatchObject({
      text: "总结这篇笔记的核心要点",
    });
    expect(useWorkspacePage.getState().quickDraft).toBe("");
    // Stays on Workspace without popping any toast, and collapses back to quiet capsule!
    expect(useAppStore.getState().activeTab).toBe("workspace");
    expect(useAppStore.getState().toasts).toHaveLength(0);
    expect(
      container.querySelector('[data-testid="ws-dock-trigger-capsule"]'),
    ).not.toBeNull();

    // Now simulate an active running turn -> direct send is disabled, while handoff appends to main Composer & jumps to chat!
    await act(async () => {
      wireConnectedStores(
        endpoint,
        makeStatus({
          activeDay: ACTIVE,
          activity: "user_turn",
          activeTurnId: "turn_quick_1",
        }),
      );
      useComposerDraft.getState().setDraft("已有主对话草稿");
    });

    const capsuleTrigger = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-trigger-capsule"]',
    );
    expect(capsuleTrigger?.textContent).toContain("9");
    await act(async () => {
      capsuleTrigger!.click();
    });
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="ws-dock-quick-chat"]')!
        .click();
    });
    await act(async () => {
      useWorkspacePage.getState().setQuickDraft("补充工作区灵感");
    });

    const busySendBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-send"]',
    );
    expect(busySendBtn?.disabled).toBe(true);

    const transferBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-transfer-chat"]',
    );
    await act(async () => {
      transferBtn!.click();
    });

    expect(useWorkspacePage.getState().quickDraft).toBe("");
    expect(useComposerDraft.getState().draft).toBe(
      "已有主对话草稿\n\n补充工作区灵感",
    );
    expect(useAppStore.getState().activeTab).toBe("chat");
    expect(useComposerDraft.getState().focusSeq).toBeGreaterThan(0);
  });

  it("shows a floating first # H1 tag when hovering a Markdown file row, caches by mtime_ns, reflects live drafts, and omits when no H1 exists", async () => {
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(
        manifest(ACTIVE, [
          textRecord("guide.md", { mtime_ns: 2001 }),
          textRecord("subheadings-only.md", { mtime_ns: 2002 }),
          textRecord("script.py", {
            media_type: "text/x-python",
            suffix: ".py",
            mtime_ns: 2003,
          }),
        ]),
      ),
    );
    endpoint.get("/v2/workspace/resource", (request) => {
      const ref = queryOf(request, "ref");
      if (ref === "workspace:guide.md") {
        return jsonResponse(
          textPage(
            "workspace:guide.md",
            ACTIVE,
            "# TinySoul 工作区架构\n\n## 详细设计\n正文",
          ),
        );
      }
      return jsonResponse(
        textPage(
          "workspace:subheadings-only.md",
          ACTIVE,
          "## 只有二级标题\n没有一级标题",
        ),
      );
    });

    await renderPage();
    await flush();

    const guideBtn = fileRow("guide.md");
    const subOnlyBtn = fileRow("subheadings-only.md");
    const pyBtn = fileRow("script.py");

    // Hovering a non-Markdown `.py` file makes zero peek requests and renders no H1 tag.
    await act(async () => {
      pyBtn.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 110));
    });
    expect(endpoint.calls("/v2/workspace/resource")).toHaveLength(0);
    expect(document.body.querySelector('[data-testid="ws-file-h1-preview"]')).toBeNull();

    // Hovering `guide.md` fetches bounded header (`max_chars=2048`) and displays its first `# H1`.
    await act(async () => {
      pyBtn.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: guideBtn }),
      );
      guideBtn.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: pyBtn }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 110));
    });
    await flush();

    const resourceCalls = endpoint.calls("/v2/workspace/resource");
    expect(resourceCalls).toHaveLength(1);
    expect(queryOf(resourceCalls[0]!, "ref")).toBe("workspace:guide.md");
    expect(queryOf(resourceCalls[0]!, "max_chars")).toBe("2048");

    const preview = document.body.querySelector<HTMLElement>(
      '[data-testid="ws-file-h1-preview"]',
    );
    expect(preview).not.toBeNull();
    expect(preview?.textContent).toContain("H1");
    expect(preview?.textContent).toContain("TinySoul 工作区架构");

    // Leaving dismisses the tag; re-hovering serves from `mtime_ns` cache with 0 extra HTTP calls!
    await act(async () => {
      guideBtn.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(document.body.querySelector('[data-testid="ws-file-h1-preview"]')).toBeNull();

    await act(async () => {
      guideBtn.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(endpoint.calls("/v2/workspace/resource")).toHaveLength(1);
    expect(
      document.body.querySelector('[data-testid="ws-file-h1-preview"]')?.textContent,
    ).toContain("TinySoul 工作区架构");

    // Live unsaved draft overrides the cached `# H1` immediately!
    await act(async () => {
      useWorkspacePage
        .getState()
        .setDraft("|workspace:guide.md", "# 草稿中的新主标题\n\n内容");
    });
    expect(
      document.body.querySelector('[data-testid="ws-file-h1-preview"]')?.textContent,
    ).toContain("草稿中的新主标题");

    // Hovering a Markdown file without any level-1 heading renders no floating tag (and caches `null`).
    await act(async () => {
      guideBtn.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: subOnlyBtn }),
      );
      subOnlyBtn.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: guideBtn }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 110));
    });
    await flush();
    expect(endpoint.calls("/v2/workspace/resource")).toHaveLength(2);
    expect(document.body.querySelector('[data-testid="ws-file-h1-preview"]')).toBeNull();
  });
});
