import { describe, expect, it } from "vitest";

import type { ContextLayout, ContextOverview, JsonValue } from "../../../api/v2/types";
import { t } from "../../../i18n";
import overviewFixture from "../../../../test/fixtures/contracts/context-overview.json";
import layoutFixture from "../../../../test/fixtures/contracts/config-context.json";
import { segmentPresentation } from "./segmentPresentation";
import {
  budgetAnchor,
  formatCompactTokens,
  formatRatio,
  liveWindowModel,
  modelRows,
  plannedConfigPaths,
  plannedWindowModel,
  type ConfigReader,
} from "./windowModel";

const overview = overviewFixture as unknown as ContextOverview;
const layout = layoutFixture as unknown as ContextLayout;

/** Reader over a plain map: absent unless listed, `null` marks a delete draft. */
function reader(values: Record<string, JsonValue | null> = {}): ConfigReader {
  return (path) => {
    if (!(path in values)) return { kind: "absent" };
    const value = values[path];
    return value === null ? { kind: "deleted" } : { kind: "value", value: value as JsonValue };
  };
}

function row(model: ReturnType<typeof liveWindowModel>, id: string) {
  const found = modelRows(model).find((item) => item.id === id);
  if (found === undefined) throw new Error(`row ${id} missing`);
  return found;
}

describe("liveWindowModel", () => {
  const model = liveWindowModel(overview);

  it("groups rows by slot in assembly order with slot totals", () => {
    expect(model.groups.map((group) => group.slot)).toEqual(["background", "trace", "working"]);
    expect(model.groups[0]!.rows.map((item) => item.id)).toEqual([
      "identity",
      "session",
      "inputs",
      "journal",
      "home",
      "memory",
    ]);
    expect(model.groups[1]!.total).toBe(699);
  });

  it("reports the share of used content, not of the window", () => {
    expect(row(model, "home").share).toBeCloseTo(2539 / 3697);
    expect(row(model, "trace").share).toBeCloseTo(699 / 3697);
  });

  it("splits a protected baseline from the reclaimable part on the meter", () => {
    const home = row(model, "home");
    expect(home.baseline).toBe(2539);
    expect(home.meterValue).toBe(0);
    expect(home.allocation).toBe(4096);
    expect(row(model, "session").baseline).toBeNull();
  });

  it("normalizes pool badges over installed pool segments and keeps settings anchors", () => {
    expect(row(model, "trace").badge.text).toBe(t("context.budgetPool", { percent: 60 }));
    expect(row(model, "session").anchor).toBe("session.context.mode");
    expect(row(model, "workspace").anchor).toBe("workspace.max_context_tokens");
    expect(row(model, "identity").anchor).toBeNull();
    expect(row(model, "journal").empty).toBe(true);
  });
});

describe("plannedWindowModel", () => {
  it("estimates the pool from the trigger, reserve and fixed caps and flags floor overcommit", () => {
    const model = plannedWindowModel(layout, reader());
    expect(model.window.reference).toBe(32768);
    expect(model.window.trigger).toBe(26214);
    expect(model.pool).toMatchObject({ estimate: 2222, fixedCaps: 7608, allocated: 16384, overcommit: 14162 });
    const trace = row(model, "trace");
    expect(trace.poolShare).toBe(1333);
    expect(trace.allocation).toBe(8192);
    expect(trace.bound).toBe("floor");
    expect(trace.declared).toEqual({ max: 49152, poolShare: 0.6 });
    expect(row(model, "identity").kind).toBe("actual");
    expect(row(model, "workspace").allocation).toBe(3000);
    expect(model.notes).toEqual(["estimate", "overcommit"]);
  });

  it("takes the smaller of a drafted cap and the model window; a delete falls back to the model", () => {
    const capped = plannedWindowModel(layout, reader({ "context.max_window_tokens": 20000 }));
    expect(capped.window.reference).toBe(20000);
    expect(capped.window.configLimit).toBe(20000);
    const deleted = plannedWindowModel(layout, reader({ "context.max_window_tokens": null }));
    expect(deleted.window.configLimit).toBeNull();
    expect(deleted.window.reference).toBe(32768);
  });

  it("substitutes drafts through budget.config paths, including mode switches", () => {
    const model = plannedWindowModel(
      layout,
      reader({
        "context.max_window_tokens": 200000,
        "session.context.mode": "fixed",
        "session.context.max_tokens": 10000,
      }),
      { routingDrafted: true, pendingApply: true },
    );
    // The model window (32768) still bounds the reference.
    expect(model.window.reference).toBe(32768);
    const session = row(model, "session");
    expect(session.kind).toBe("fixed");
    expect(session.allocation).toBe(10000);
    expect(model.pool?.fixedCaps).toBe(17608);
    expect(model.notes).toContain("routingDrafted");
    expect(model.notes).toContain("pendingApply");
  });

  it("treats deleting max_tokens on a switchable segment as uncapped (or missingCap in fixed mode) while keeping fixed-only defaults", () => {
    const missingFixedCap = plannedWindowModel(
      layout,
      reader({
        "session.context.mode": "fixed",
        "session.context.max_tokens": null,
        "workspace.max_context_tokens": null,
      }),
    );
    const fixedSession = row(missingFixedCap, "session");
    expect(fixedSession.kind).toBe("fixed");
    expect(fixedSession.allocation).toBeNull();
    expect(fixedSession.missingCap).toBe(true);
    expect(missingFixedCap.notes).toContain("missingCap");
    expect(row(missingFixedCap, "workspace").allocation).toBe(3000);
    expect(row(missingFixedCap, "workspace").missingCap).toBe(false);

    const wideLayout: ContextLayout = {
      ...layout,
      window: {
        ...layout.window,
        reference_window_tokens: 200_000,
        config_limit_tokens: 200_000,
        model_limit_tokens: 200_000,
      },
    };
    const uncappedPool = plannedWindowModel(
      wideLayout,
      reader({ "session.context.max_tokens": null }),
    );
    const poolSession = row(uncappedPool, "session");
    expect(poolSession.allocation).toBeGreaterThan(24_576);
    expect(poolSession.bound).toBeNull();
  });

  it("lists every path it reads", () => {
    const paths = plannedConfigPaths(layout);
    expect(paths).toContain("context.max_window_tokens");
    expect(paths).toContain("jobs.context_target_ratio");
    expect(paths).toContain("workspace.max_context_tokens");
  });
});

describe("presentation and formatting", () => {
  it("names known segments and falls back to owner, then slot hues for unknown ones", () => {
    expect(segmentPresentation({ id: "trace", owner: "context", slot: "trace" }).label).toBe(
      t("context.segmentName.trace"),
    );
    const archived = segmentPresentation({ id: "workspace_archive", owner: "workspace", slot: "working" });
    expect(archived.texture).toBe("hatch");
    const unknown = segmentPresentation({ id: "notes", owner: "memory", slot: "background" });
    expect(unknown).toMatchObject({ label: "notes", color: "var(--domain-memory)", known: false });
    expect(segmentPresentation({ id: "x", owner: "y", slot: "working" }).color).toBe("var(--seg-plan)");
  });

  it("anchors on the mode path, else the cap path", () => {
    expect(budgetAnchor({ mode: "a.mode", max_tokens: "a.max" })).toBe("a.mode");
    expect(budgetAnchor({ max_tokens: "a.max" })).toBe("a.max");
    expect(budgetAnchor(null)).toBeNull();
  });

  it("formats compact tokens and ratios", () => {
    expect(formatCompactTokens(2539)).toBe("2.5k");
    expect(formatCompactTokens(140_200)).toBe("140k");
    expect(formatCompactTokens(1_000_000)).toBe("1M");
    expect(formatRatio(0.6868)).toBe("68.7%");
    expect(formatRatio(0.0004)).toBe("<0.1%");
    expect(formatRatio(0)).toBe("0%");
  });
});
