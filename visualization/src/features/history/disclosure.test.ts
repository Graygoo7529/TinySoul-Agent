import { describe, expect, it } from "vitest";

import { t } from "../../i18n";
import type { JsonObject, JsonValue } from "../../api/v2/json";
import {
  daySequenceRef,
  displaySessionRef,
  isAnnotationRef,
  localizeHint,
  parseAnnotation,
  parseDisclosureItems,
  sessionTurnId,
  shortRef,
  splitAnnotationClue,
} from "./disclosure";

function child(ref: string, title: string, clue = ""): JsonObject {
  return { kind: "child", ref, title, clue };
}

describe("parseDisclosureItems", () => {
  it("splits items into content, children, relations and sources in order", () => {
    const items: JsonValue[] = [
      { kind: "session_turn", ref: "session:turn/t1", day: "2026-09-29", status: "answered" },
      child("session:turn/t1#input/0", "User input", "hello"),
      { kind: "relation", source: "session:turn/t1", target: "session:turn/t1#input/0", relation: "contains", basis: "fact" },
      { kind: "source", ref: "session:turn/t1#output" },
    ];
    const parsed = parseDisclosureItems(items);
    expect(parsed.content).toEqual([
      { kind: "session_turn", ref: "session:turn/t1", day: "2026-09-29", status: "answered" },
    ]);
    expect(parsed.children).toEqual([
      { ref: "session:turn/t1#input/0", title: "User input", clue: "hello" },
    ]);
    expect(parsed.relations).toEqual([
      {
        source: "session:turn/t1",
        target: "session:turn/t1#input/0",
        relation: "contains",
        basis: "fact",
      },
    ]);
    expect(parsed.sources).toEqual(["session:turn/t1#output"]);
  });

  it("keeps interpretation edges as content (they carry no kind field)", () => {
    const edge = {
      basis: "interpretation",
      ref: "session:edge/2026-09-29/1",
      source: "session:node/2026-09-29/1",
      target: "session:node/2026-09-29/2",
      relation: "continues",
      body: "",
      source_refs: [],
      status: "active",
    };
    const parsed = parseDisclosureItems([edge]);
    expect(parsed.content).toEqual([edge]);
    expect(parsed.relations).toEqual([]);
  });

  it("drops malformed hint/relation items instead of guessing", () => {
    const parsed = parseDisclosureItems([
      { kind: "child", ref: "session:map" }, // no title
      { kind: "relation", source: "a" }, // no target/relation
      { kind: "source" }, // no ref
      "a bare string",
      42,
    ]);
    expect(parsed.children).toEqual([]);
    expect(parsed.relations).toEqual([]);
    expect(parsed.sources).toEqual([]);
    expect(parsed.content).toEqual([]);
  });
});

describe("parseAnnotation", () => {
  it("parses a thread node with turn_refs, status and evidence refs", () => {
    const view = parseAnnotation({
      basis: "interpretation",
      ref: "session:node/2026-09-29/1",
      kind: "thread",
      turn_refs: ["session:turn/2026-09-29/1", "session:turn/2026-09-29/2"],
      title: "Release plan",
      body: "Discussed the rollout",
      source_refs: ["session:turn/2026-09-29/1#output"],
      status: "active",
    });
    expect(view).toEqual({
      family: "node",
      ref: "session:node/2026-09-29/1",
      kind: "thread",
      turnRefs: ["session:turn/2026-09-29/1", "session:turn/2026-09-29/2"],
      title: "Release plan",
      body: "Discussed the rollout",
      status: "active",
      sourceRefs: ["session:turn/2026-09-29/1#output"],
    });
  });

  it("parses an edge with empty body and empty source_refs", () => {
    const view = parseAnnotation({
      basis: "interpretation",
      ref: "session:edge/2026-09-29/1",
      source: "session:node/2026-09-29/1",
      target: "session:node/2026-09-29/2",
      relation: "branches_from",
      body: "",
      source_refs: [],
      status: "retracted",
    });
    expect(view).toEqual({
      family: "edge",
      ref: "session:edge/2026-09-29/1",
      source: "session:node/2026-09-29/1",
      target: "session:node/2026-09-29/2",
      relation: "branches_from",
      body: "",
      status: "retracted",
      sourceRefs: [],
    });
  });

  it("rejects facts and malformed interpretations", () => {
    expect(
      parseAnnotation({ kind: "session_input", ref: "session:turn/t#input/0" }),
    ).toBeNull();
    expect(parseAnnotation({ basis: "interpretation" })).toBeNull();
    // An interpretation without title and without edge endpoints is unknown.
    expect(
      parseAnnotation({ basis: "interpretation", ref: "session:node/x" }),
    ).toBeNull();
  });
});

describe("splitAnnotationClue", () => {
  it("strips the known status prefix of annotation hints, including empty edge bodies", () => {
    expect(splitAnnotationClue("active: Discussed the plan")).toEqual({
      status: "active",
      text: "Discussed the plan",
    });
    expect(splitAnnotationClue("active:")).toEqual({
      status: "active",
      text: "",
    });
    expect(splitAnnotationClue("retracted: superseded")).toEqual({
      status: "retracted",
      text: "superseded",
    });
  });

  it("leaves fact clues untouched", () => {
    expect(splitAnnotationClue("Run the job / then more")).toEqual({
      status: null,
      text: "Run the job / then more",
    });
    expect(splitAnnotationClue("")).toEqual({ status: null, text: "" });
  });
});

describe("ref identities", () => {
  it("sessionTurnId only matches whole turn refs", () => {
    expect(sessionTurnId("session:turn/2026-09-29/1")).toBe("2026-09-29/1");
    expect(sessionTurnId("session:turn/2026-09-29/1#input/0")).toBeNull();
    expect(sessionTurnId("session:node/abc")).toBeNull();
  });

  it("isAnnotationRef covers node and edge refs", () => {
    expect(isAnnotationRef("session:node/a")).toBe(true);
    expect(isAnnotationRef("session:edge/a")).toBe(true);
    expect(isAnnotationRef("session:turn/t")).toBe(false);
  });

  it("shortRef compacts turns and annotations, keeps other refs", () => {
    expect(shortRef("session:turn/contract-turn")).toBe("contract-turn");
    expect(shortRef("session:turn/contract-turn#output")).toBe(
      "contract-turn#output",
    );
    expect(shortRef("session:node/2026-09-29/1")).toBe("node 2026-09-29/1");
    expect(shortRef("session:map")).toBe("session:map");
  });

  it("daySequenceRef keeps only the per-day sequence of dated refs", () => {
    expect(daySequenceRef("session:turn/2026-09-29/3")).toBe("#3");
    expect(daySequenceRef("session:node/2026-09-29/2")).toBe("node #2");
    expect(daySequenceRef("session:edge/2026-09-29/5#body")).toBe("edge #5");
    expect(daySequenceRef("session:node/n1")).toBe("session:node/n1");
    expect(daySequenceRef("session:map")).toBe("session:map");
  });

  it("displaySessionRef compacts same-day refs and preserves cross-day dates", () => {
    expect(displaySessionRef("session:turn/2026-09-29/3", "2026-09-29")).toBe("#3");
    expect(displaySessionRef("session:turn/2026-09-29/1#output", "2026-09-29")).toBe("#1 · output");
    expect(displaySessionRef("session:node/2026-09-29/2", "2026-09-29")).toBe("node #2");
    expect(displaySessionRef("session:edge/2026-09-29/5", "2026-09-29")).toBe("edge #5");
    expect(displaySessionRef("session:turn/2026-09-28/3", "2026-09-29")).toBe("2026-09-28/3");
    expect(displaySessionRef("session:node/n1", "2026-09-29")).toBe("session:node/n1");
  });
});

describe("localizeHint", () => {
  it("localizes the owner's stable group refs and keeps unknown hints", () => {
    expect(localizeHint({ ref: "session:unclassified", title: "Unclassified Turns", clue: "" }))
      .toEqual({ ref: "session:unclassified", title: t("history.groupUnclassified"), clue: "" });
    expect(localizeHint({ ref: "session:history", title: "All history", clue: "4" }))
      .toEqual({ ref: "session:history", title: t("history.groupHistory"), clue: "4" });
    expect(localizeHint({ ref: "session:topics", title: "Topics", clue: "x" }).clue)
      .toBe(t("history.groupTopicsClue"));
    expect(localizeHint({ ref: "session:history/16", title: "Turn group", clue: "Turns 17–20" }))
      .toEqual({
        ref: "session:history/16",
        title: t("history.turnGroup"),
        clue: t("history.turnRange", { start: 17, end: 20 }),
      });
    expect(
      localizeHint({ ref: "session:node/2026-09-29/2", title: "Related interpretation", clue: "" }),
    ).toEqual({
      ref: "session:node/2026-09-29/2",
      title: t("history.relatedInterpretation"),
      clue: "",
    });
    expect(
      localizeHint({ ref: "session:turn/2026-09-29/1", title: "Member Turn", clue: "" }),
    ).toEqual({
      ref: "session:turn/2026-09-29/1",
      title: t("history.memberTurn"),
      clue: "",
    });
    expect(
      localizeHint({ ref: "session:turn/2026-09-29/2", title: "History fact", clue: "" }),
    ).toEqual({
      ref: "session:turn/2026-09-29/2",
      title: t("history.historyFact"),
      clue: "",
    });
    expect(
      localizeHint({
        ref: "session:turn/2026-09-29/1#timeline",
        title: "Observed order",
        clue: "Input visibility, actions and events",
      }),
    ).toEqual({
      ref: "session:turn/2026-09-29/1#timeline",
      title: t("history.observedOrder"),
      clue: t("history.observedOrderClue"),
    });
    const unknown = { ref: "session:future", title: "Future group", clue: "c" };
    expect(localizeHint(unknown)).toEqual(unknown);
  });
});
