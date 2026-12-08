import { describe, expect, it } from "vitest";

import {
  extractFirstLevel1Heading,
  extractWorkspaceOutline,
  headingSlugByLine,
  isMarkdownResource,
  measureDocumentStats,
} from "./outlineModel";

describe("outlineModel: Markdown headings & backend slug parity", () => {
  it("extracts ATX and Setext headings, skips fenced code & math blocks, and computes backend-aligned Unicode slugs", () => {
    const markdown = [
      "## Design Goals",
      "Intro paragraph",
      "",
      "```python",
      "# Not a heading inside Python fence",
      "def run(): pass",
      "```",
      "",
      "$$",
      "# Not a heading inside math block",
      "$$",
      "",
      "### `workspace.inspect` 原则",
      "",
      "### Design Goals",
      "",
      "Setext Section",
      "--------------",
    ].join("\n");

    const outline = extractWorkspaceOutline({
      text: markdown,
      isMarkdown: true,
      suffix: ".md",
      mediaType: "text/markdown",
    });

    expect(outline.mode).toBe("markdown");
    expect(outline.items.map((item) => ({
      title: item.title,
      depth: item.depth,
      line: item.line,
      slug: item.slug,
      refFragment: item.refFragment,
    }))).toEqual([
      {
        title: "Design Goals",
        depth: 0,
        line: 1,
        slug: "design-goals",
        refFragment: "design-goals",
      },
      {
        title: "workspace.inspect 原则",
        depth: 1,
        line: 13,
        slug: "workspaceinspect-原则",
        refFragment: "workspaceinspect-原则",
      },
      {
        title: "Design Goals",
        depth: 1,
        line: 15,
        slug: "design-goals-1",
        refFragment: "design-goals-1",
      },
      {
        title: "Setext Section",
        depth: 0,
        line: 17,
        slug: "setext-section",
        refFragment: "setext-section",
      },
    ]);

    const lineMap = headingSlugByLine(markdown);
    expect(lineMap.get(1)).toBe("design-goals");
    expect(lineMap.get(13)).toBe("workspaceinspect-原则");
    expect(lineMap.get(15)).toBe("design-goals-1");
    expect(lineMap.get(5)).toBeUndefined();
    expect(extractFirstLevel1Heading(markdown)).toBeNull();
  });

  it("extracts the first level-1 ATX or Setext heading and classifies Markdown resources", () => {
    expect(
      extractFirstLevel1Heading(
        "```bash\n# shell comment\n```\n## Subtitle first\n# `TinySoul` **工作台**\n# Second H1",
      ),
    ).toBe("TinySoul 工作台");

    expect(
      extractFirstLevel1Heading("Setext Primary Title\n====================\n\nBody"),
    ).toBe("Setext Primary Title");

    expect(
      isMarkdownResource({
        kind: "text",
        media_type: "text/markdown",
        suffix: ".md",
      }),
    ).toBe(true);
    expect(
      isMarkdownResource({
        kind: "directory",
        media_type: "inode/directory",
        suffix: ".md",
      }),
    ).toBe(false);
    expect(
      isMarkdownResource({
        kind: "text",
        media_type: "text/x-python",
        suffix: ".py",
      }),
    ).toBe(false);
  });
});

describe("outlineModel: lightweight code and config symbols", () => {
  it("extracts Python classes and methods while skipping docstrings", () => {
    const py = [
      '"""',
      "def ignored_in_docstring(): pass",
      '"""',
      "class PipelineRunner:",
      "    async def execute(self):",
      "        return True",
      "",
      "def helper():",
      "    return 1",
    ].join("\n");

    const outline = extractWorkspaceOutline({
      text: py,
      isMarkdown: false,
      suffix: ".py",
      mediaType: "text/x-python",
    });

    expect(outline.mode).toBe("symbols");
    expect(outline.items).toEqual([
      {
        id: "sym-4",
        title: "PipelineRunner",
        depth: 0,
        line: 4,
        badge: "class",
        refFragment: "L4",
      },
      {
        id: "sym-5",
        title: "execute",
        depth: 1,
        line: 5,
        badge: "def",
        refFragment: "L5",
      },
      {
        id: "sym-8",
        title: "helper",
        depth: 0,
        line: 8,
        badge: "def",
        refFragment: "L8",
      },
    ]);
  });

  it("extracts TypeScript, TOML, and JSON structural entries", () => {
    const ts = [
      "export interface DockConfig {",
      "  style: string;",
      "}",
      "export async function openDock() {}",
    ].join("\n");
    const tsOutline = extractWorkspaceOutline({
      text: ts,
      isMarkdown: false,
      suffix: ".ts",
      mediaType: "text/typescript",
    });
    expect(tsOutline.items.map((i) => `${i.badge}:${i.title}@${i.refFragment}`)).toEqual([
      "interface:DockConfig@L1",
      "fn:openDock@L4",
    ]);

    const toml = "[agent]\nname = 'tiny'\n\n[agent.models]\ndefault = 'pro'\n";
    const tomlOutline = extractWorkspaceOutline({
      text: toml,
      isMarkdown: false,
      suffix: ".toml",
      mediaType: "application/toml",
    });
    expect(tomlOutline.items.map((i) => ({ title: i.title, depth: i.depth, line: i.line }))).toEqual([
      { title: "[agent]", depth: 0, line: 1 },
      { title: "[agent.models]", depth: 1, line: 4 },
    ]);

    const json = '{\n  "theme": "dark",\n  "slots": {\n    "chrome": "starfield"\n  }\n}';
    const jsonOutline = extractWorkspaceOutline({
      text: json,
      isMarkdown: false,
      suffix: ".json",
      mediaType: "application/json",
    });
    expect(jsonOutline.items.map((i) => ({ title: i.title, depth: i.depth, line: i.line }))).toEqual([
      { title: "theme", depth: 0, line: 2 },
      { title: "slots", depth: 0, line: 3 },
      { title: "chrome", depth: 1, line: 4 },
    ]);
  });
});

describe("outlineModel: measureDocumentStats", () => {
  it("counts mixed CJK characters and Latin/numeric words accurately without greedy overlap", () => {
    const stats = measureDocumentStats({
      text: "你好 TinySoul v2.0 工作台\n第二行 World!",
      isMarkdown: true,
      suffix: ".md",
      mediaType: "text/markdown",
    });
    // CJK: 你(1) 好(2) 工(3) 作(4) 台(5) 第(6) 二(7) 行(8) = 8
    // Non-CJK: TinySoul(1) v2.0(2) World(3) = 3 -> Total 11
    expect(stats.isProse).toBe(true);
    expect(stats.words).toBe(11);
    expect(stats.lines).toBe(2);
  });
});
