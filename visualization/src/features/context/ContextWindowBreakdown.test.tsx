// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import contextOverviewFixture from "../../../test/fixtures/contracts/context-overview.json";
import contextLayoutFixture from "../../../test/fixtures/contracts/config-context.json";
import type { ContextLayout, ContextOverview } from "../../api/v2/types";
import { t } from "../../i18n";
import { resetAppStores } from "../../app/testing";
import { useAppStore } from "../../store/appStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { openSettingsPath, useSettingsUiStore } from "../settings/uiStore";
import { ContextWindowBreakdown } from "./ContextWindowBreakdown";
import { liveWindowModel, plannedWindowModel } from "./model/windowModel";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetAppStores();
  useInspectorStore.getState().close();
  useAppStore.setState({ activeTab: "chat" });
  useSettingsUiStore.setState({ page: "overview", focusPath: null });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetAppStores();
  useInspectorStore.getState().close();
});

describe("ContextWindowBreakdown", () => {
  it("live: true-scale telemetry, used composition, share of used and settings jumps", async () => {
    const model = liveWindowModel(contextOverviewFixture as unknown as ContextOverview);
    await act(async () => {
      root.render(<ContextWindowBreakdown model={model} onOpenConfigPath={openSettingsPath} />);
    });

    const text = container.textContent ?? "";
    // Used (3,697) over the reference window (32,768); reserved is never added to used.
    expect(text).toContain("3.7k");
    expect(text).toContain("32.8k");
    expect(text).toContain("26.2k");
    expect(text).toContain("1 dir collapsed");
    // Rows show localized names, ids and the share of used content.
    expect(text).toContain(t("context.segmentName.home"));
    expect(text).toContain("68.7%");
    // Home's protected baseline reads as an unambiguous pill next to the dynamic quota.
    expect(text).toContain(t("context.baselinePlus", { tokens: "2.5k" }));
    expect(text).toContain(t("context.baselineBadge", { tokens: "2.5k" }));
    expect(text).toContain("0 / 4.1k");
    expect(text).not.toContain("2.5k + 0 / 4.1k");
    // Hovering a row surfaces an instant telemetry readout in the header card.
    const homeRow = container.querySelector('[data-segment-id="home"]') as HTMLElement;
    await act(async () => {
      homeRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const hoverReadout = container.querySelector('[data-testid="context-hover-readout"]');
    expect(hoverReadout?.textContent).toContain(t("context.segmentName.home"));
    expect(hoverReadout?.textContent).toContain("2,539 tokens");
    // Every non-empty segment is part of the composition strip.
    const strip = container.querySelector('[data-testid="context-composition"]');
    expect(strip?.children.length).toBe(9);
    // Empty segments collapse to the slot footer.
    expect(text).toContain(t("context.emptySegments"));
    expect(container.querySelector('[data-segment-id="journal"]')).toBeNull();
    // Exempt segments have no jump target.
    const identity = container.querySelector('[data-segment-id="identity"]');
    expect(identity?.querySelector("button")).toBeNull();

    const sessionConfig = container.querySelector<HTMLButtonElement>(
      'button[title*="session.context.mode"]',
    );
    expect(sessionConfig).not.toBeNull();
    await act(async () => {
      sessionConfig!.click();
    });
    expect(useAppStore.getState().activeTab).toBe("settings");
    expect(useSettingsUiStore.getState().page).toBe("session");
    expect(useSettingsUiStore.getState().focusPath).toBe("session.context.mode");
  });

  it("live: selecting a row hands the segment back", async () => {
    const model = liveWindowModel(contextOverviewFixture as unknown as ContextOverview);
    const selected: string[] = [];
    await act(async () => {
      root.render(
        <ContextWindowBreakdown model={model} onSelectSegment={(row) => selected.push(row.id)} />,
      );
    });
    const trace = container.querySelector('[data-segment-id="trace"] button');
    await act(async () => {
      (trace as HTMLButtonElement).click();
    });
    expect(selected).toEqual(["trace"]);
  });

  it("planned: names the model-limited window, the pool estimate and the floor overcommit", async () => {
    const model = plannedWindowModel(contextLayoutFixture as unknown as ContextLayout, () => ({
      kind: "absent",
    }));
    await act(async () => {
      root.render(
        <ContextWindowBreakdown
          model={model}
          stickyTelemetry
          onOpenConfigPath={openSettingsPath}
        />,
      );
    });
    const text = container.textContent ?? "";
    expect(text).toContain(t("context.windowLimitedByModel", { tokens: "262k" }));
    expect(text).toContain(t("context.poolEstimateShort", { tokens: "2.2k" }));
    expect(text).toContain(t("context.overcommitShort", { tokens: "14.2k" }));
    expect(text).toContain(t("context.plan.floor", { share: "1.3k" }));
    expect(text).toContain(t("context.plan.actualShort"));
    expect(text).toContain(t("context.note.estimate"));
    expect(container.querySelector('[data-sticky="true"]')).not.toBeNull();
    // Exempt/actual segments collapse into a single compact chip bar in planned mode.
    const compactActual = container.querySelector('[data-testid="planned-actual-background"]');
    expect(compactActual).not.toBeNull();
    expect(compactActual?.querySelectorAll("[data-segment-id]").length).toBe(4);
    expect(container.querySelector('[data-testid="context-composition"]')).toBeNull();
  });

  it("keeps the telemetry metadata strip fixed-height and smooth across inter-capsule hover gaps", async () => {
    const model = liveWindowModel(contextOverviewFixture as unknown as ContextOverview);
    await act(async () => {
      root.render(<ContextWindowBreakdown model={model} />);
    });

    const meta = container.querySelector('[data-testid="context-telemetry-meta"]') as HTMLElement;
    expect(meta.className).toContain("h-6");
    expect(meta.className).toContain("overflow-hidden");

    const homeRow = container.querySelector('[data-segment-id="home"]') as HTMLElement;
    const sessionRow = container.querySelector('[data-segment-id="session"]') as HTMLElement;

    await act(async () => {
      homeRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(meta.className).toContain("h-6");
    expect(container.querySelector('[data-testid="context-hover-readout"]')?.textContent).toContain(
      t("context.segmentName.home"),
    );

    // Crossing a brief gap between rows retains the readout until the next row enters
    await act(async () => {
      homeRow.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="context-hover-readout"]')).not.toBeNull();

    await act(async () => {
      sessionRow.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="context-hover-readout"]')?.textContent).toContain(
      t("context.segmentName.session"),
    );
  });
});
