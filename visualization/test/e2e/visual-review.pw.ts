import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "playwright/test";
import { t } from "../../src/i18n/core";

/** Representative screenshots for human review against the real backend harness. */
const here = path.dirname(fileURLToPath(import.meta.url));
const connectionFile = path.resolve(here, "../../../.local-test/e2e-backend/connection.json");
const shotsDir = path.resolve(here, "../../.local-test/visual-review");
const BACKEND_WAIT = 30_000;
const MIN_PNG_BYTES = 15_000;

interface BackendConnection {
  address: string;
  token: string;
}

function backendConnection(): BackendConnection {
  return JSON.parse(readFileSync(process.env.TINYSOUL_E2E_CONNECTION ?? connectionFile, "utf-8")) as BackendConnection;
}

test.beforeEach(async ({ request }) => {
  const { address, token } = backendConnection();
  const response = await request.patch(`http://${address}/v2/presentation/configs/interface`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      changes: {
        locale: "zh-CN",
        theme: "light",
        component_style: "etched",
        backdrop: "starfield",
        backdrop_motion: "subtle",
        chrome_style: "starfield",
      },
    },
  });
  expect(response.ok()).toBe(true);
});

async function shot(page: Page, name: string, ready: Locator, waitForIdle = true): Promise<void> {
  await test.step(name, async () => {
    await expect(ready).toBeVisible({ timeout: BACKEND_WAIT });
    if (waitForIdle) await expect(page.locator("main .animate-spin-slow:visible")).toHaveCount(0, { timeout: BACKEND_WAIT });
    if (await ready.evaluate((element) => element.classList.contains("answer-card"))) {
      await expect.poll(() => ready.evaluate((element) => ({
        card: getComputedStyle(element).opacity,
        terminal: getComputedStyle(element, "::after").opacity,
      }))).toEqual({ card: "1", terminal: "0" });
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
      const finite = document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
      await Promise.race([
        Promise.allSettled(finite.map((animation) => animation.finished)),
        new Promise<void>((resolve) => setTimeout(resolve, 800)),
      ]);
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const file = path.join(shotsDir, `${name}.png`);
    await page.screenshot({ path: file });
    const size = statSync(file).size;
    expect(size, `${name}.png looks blank (${size} bytes)`).toBeGreaterThan(MIN_PNG_BYTES);
  });
}

async function connect(page: Page): Promise<void> {
  const { address, token } = backendConnection();
  await page.goto("/");
  await page.getByPlaceholder("127.0.0.1:1430").fill(address);
  await page.locator('input[type="password"]').fill(token);
  await page.getByRole("button", { name: t("connection.connect") }).click();
  await expect(page.getByText(t("chat.startConversation"))).toBeVisible({ timeout: BACKEND_WAIT });
  await expect(page.getByTitle(t("shell.workspace"), { exact: true })).toBeEnabled();
}

test("representative page visual review", async ({ page }) => {
  test.setTimeout(300_000);
  mkdirSync(shotsDir, { recursive: true });
  const runId = Date.now().toString(36);
  const plainText = `e2e-plain **温润重音** \`workspace:baseline.md\` visual review ${runId}`;
  const askText = `e2e-ask visual review ${runId}`;
  const commentText = `e2e-reply-comment visual ${runId}`;
  const organizeText = `e2e-organize visual review ${runId}`;
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await connect(page);
  await shot(page, "01-chat-empty-light", page.getByText(t("chat.startConversation")));
  await page.getByTestId("nav-rail-mascot").click();
  await expect(page.locator('[data-tinysoul-bot="mascot"][data-reaction="happy"]')).toHaveCount(1);
  await shot(page, "01b-nav-mascot-happy-light", page.getByText(t("chat.startConversation")), false);
  await page.waitForTimeout(900);

  const composer = page.getByPlaceholder(t("chat.composer.newTurn"));
  await composer.fill(plainText);
  await composer.press("Enter");
  const firstAnswer = page.locator(".answer-card", { hasText: `visual review ${runId}.` });
  await expect(firstAnswer).toHaveCount(1, { timeout: BACKEND_WAIT });
  await expect(page.locator(".answer-streaming, .answer-settling")).toHaveCount(0, { timeout: BACKEND_WAIT });
  await shot(page, "02-chat-answer-light", firstAnswer);

  await composer.fill(askText);
  await composer.press("Enter");
  const dock = page.getByRole("dialog", { name: t("chat.waitingReply") });
  const question = dock.getByText("Which option do you pick?", { exact: true });
  await expect(question).toBeVisible({ timeout: BACKEND_WAIT });
  await shot(page, "03-chat-question-light", question, false);

  await page.getByRole("button", { name: t("shell.context"), exact: true }).click();
  const drawer = page.locator('aside[role="dialog"]').first();
  await shot(page, "04-context-overview-light", drawer.locator("section").first(), false);

  await drawer.locator("section button").first().click();
  await shot(page, "05-context-segment-light", page.getByRole("button", { name: t("common.back"), exact: true }), false);
  await drawer.getByRole("button", { name: t("common.close"), exact: true }).click();
  await expect(drawer).toHaveCount(0);

  // Capture Context Overview in Dark mode while the turn is active!
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await page.getByRole("button", { name: t("shell.context"), exact: true }).click();
  const darkDrawer = page.locator('aside[role="dialog"]').first();
  await shot(page, "04b-context-overview-dark", darkDrawer.locator("section").first(), false);
  await darkDrawer.getByRole("button", { name: t("common.close"), exact: true }).click();
  await expect(darkDrawer).toHaveCount(0);
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();

  await dock.getByRole("button", { name: t("chat.collapseQuestion") }).click();
  const earlierSteps = page.getByRole("button", { name: t("chat.allSteps") });
  if (await earlierSteps.count()) await earlierSteps.click();
  const inspectResult = page.locator('[data-activity-gist="result"]').filter({ hasText: "baseline-output-ready" });
  await expect(inspectResult).toBeVisible({ timeout: BACKEND_WAIT });
  await inspectResult.getByRole("button", { name: t("common.details"), exact: true }).click();
  const inspectDialog = page.getByRole("dialog", { name: "workspace.inspect", exact: true });
  await shot(page, "05b-trace-inspect-disclosure-light", inspectDialog.getByText("baseline-output-ready"), false);
  await inspectDialog.getByRole("button", { name: t("common.close"), exact: true }).click();
  const expandQuestion = dock.getByRole("button", { name: t("chat.expandQuestion") });
  if (await expandQuestion.count()) await expandQuestion.click();

  await dock.locator("label", { hasText: "Option B" }).click();
  await dock.getByPlaceholder(t("chat.question.additionalThoughts")).fill(commentText);
  await dock.getByRole("button", { name: t("chat.question.reply"), exact: true }).click();
  const finalAnswer = page.locator(".answer-card", { hasText: "You picked Option B (opt_b)." });
  await expect(finalAnswer).toHaveCount(1, { timeout: BACKEND_WAIT });
  await expect(page.locator('[data-question-form="readonly"]')).toContainText(commentText);
  await expect(page.locator(".answer-streaming, .answer-settling")).toHaveCount(0, { timeout: BACKEND_WAIT });
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await page.reload();
  await expect(page.locator(".answer-card")).toHaveCount(2, { timeout: BACKEND_WAIT });
  await shot(page, "06-chat-conversation-dark", finalAnswer);
  // Verify Auto-Hide TopBar collapsed state + top-edge hover frosted-glass slide-out.
  await page.getByTitle(t("shell.autoHideTopBar"), { exact: true }).click();
  await page.mouse.move(500, 420);
  await expect.poll(() =>
    page.locator("header").evaluate((el) => getComputedStyle(el).opacity),
  ).toBe("0");
  await shot(page, "06f-chat-autohide-collapsed-dark", finalAnswer);
  await page.getByTestId("topbar-hover-zone").hover();
  await expect.poll(() =>
    page.locator("header").evaluate((el) => getComputedStyle(el).opacity),
  ).toBe("1");
  await shot(page, "06g-chat-autohide-hover-dark", page.locator("header"));
  await page.getByTitle(t("shell.pinTopBar"), { exact: true }).click();
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();

  // Review Luminous/Etched/Minimal + composable Stage Backdrop & Chrome across Light and Dark.
  const { address, token } = backendConnection();
  const setStyle = async (
    component_style: "etched" | "luminous" | "minimal",
    theme: "light" | "dark",
    backdrop: "starfield" | "aurora" | "blueprint" | "plain" = "starfield",
    chrome_style: "starfield" | "aurora" | "blueprint" | "plain" = "starfield",
    backdrop_motion: "off" | "subtle" | "vivid" = "subtle",
  ) => {
    const res = await page.request.patch(`http://${address}/v2/presentation/configs/interface`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { changes: { component_style, theme, backdrop, chrome_style, backdrop_motion } },
    });
    expect(res.ok()).toBe(true);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-ui-style", component_style);
    await expect(page.locator("html")).toHaveAttribute("data-backdrop", backdrop);
    await expect(page.locator("html")).toHaveAttribute("data-chrome-style", chrome_style);
    await expect(page.locator(".answer-card")).toHaveCount(2, { timeout: BACKEND_WAIT });
  };
  await setStyle("luminous", "light", "aurora", "aurora");
  await shot(page, "06b-chat-luminous-light", finalAnswer);
  await setStyle("luminous", "dark", "aurora", "aurora");
  await shot(page, "06c-chat-luminous-dark", finalAnswer);
  // Capture default Stellar Glass (`luminous` + `starfield` stage + `starfield` chrome) + full-bleed composer + hovered `.ref-chip-link`!
  await setStyle("luminous", "dark", "starfield", "starfield", "subtle");
  const chatRefChip = firstAnswer.locator("code.ref-chip-link").first();
  await expect(chatRefChip).toBeVisible();
  await chatRefChip.hover();
  await shot(page, "06i-chat-starfield-dark", finalAnswer, false);
  await page.mouse.move(10, 200);
  await setStyle("luminous", "light", "starfield", "starfield", "subtle");
  await shot(page, "06j-chat-starfield-light", finalAnswer);
  // Capture Cyber Blueprint (`etched` + `blueprint` stage + `blueprint` chrome + `vivid` scan wave)!
  await setStyle("etched", "dark", "blueprint", "blueprint", "vivid");
  await shot(page, "06k-chat-cyber-blueprint-dark", finalAnswer);
  await setStyle("luminous", "dark", "starfield", "starfield", "subtle");
  // Capture NavRail bottom-left Host & Connection frosted popover in default dark Stellar Glass mode.
  await page.getByTitle(t("shell.hostAndConnection"), { exact: true }).click();
  await shot(
    page,
    "06h-nav-host-popover-dark",
    page.getByRole("menu", { name: t("shell.hostAndConnection"), exact: true }),
    false,
  );
  await page.keyboard.press("Escape");
  await setStyle("minimal", "light", "plain", "plain", "off");
  await shot(page, "06d-chat-minimal-light", finalAnswer);
  await setStyle("minimal", "dark", "plain", "plain", "off");
  await shot(page, "06e-chat-minimal-dark", finalAnswer);
  await setStyle("luminous", "light", "starfield", "starfield", "subtle");

  // Organize today's Session so both SessionOrganizeView and SessionMap v2 are visually verified.
  await composer.fill(organizeText);
  await composer.press("Enter");
  const organizeAnswer = page.locator(".answer-card", { hasText: "Session organized with topics and relations." });
  await expect(organizeAnswer).toHaveCount(1, { timeout: BACKEND_WAIT });
  await expect(page.locator(".answer-streaming, .answer-settling")).toHaveCount(0, { timeout: BACKEND_WAIT });
  await page.locator("main").getByRole("button", { name: t("common.details"), exact: true }).last().click();
  const traceDrawer = page.locator('aside[role="dialog"]').first();
  await traceDrawer.getByRole("button", { name: t("trace.processTab"), exact: true }).click();
  await shot(page, "07a-trace-process-tree-light", traceDrawer.getByText("core.session.organize").first(), false);
  await traceDrawer.getByRole("button", { name: t("trace.overviewTab"), exact: true }).click();
  await traceDrawer.getByRole("button", { name: /core\.session\.organize/ }).first().click();
  const organizeDialog = page.getByRole("dialog", { name: "core.session.organize", exact: true });
  await shot(page, "07-trace-session-organize-light", organizeDialog.getByText("基线巡检与方案确认"));
  await organizeDialog.getByRole("button", { name: t("common.close"), exact: true }).click();
  await expect(organizeDialog).toHaveCount(0);
  const openTraceAside = page.locator('aside[role="dialog"]');
  if (await openTraceAside.count()) {
    await openTraceAside.first().getByRole("button", { name: t("common.close"), exact: true }).click();
    await expect(openTraceAside).toHaveCount(0);
  }

  // Verify idle Session Context drawer (`本轮最终语境`) and strictly 0px hover height jump.
  await page.getByRole("button", { name: t("shell.context"), exact: true }).click();
  const idleContextDrawer = page.locator('aside[role="dialog"]').first();
  await expect(idleContextDrawer.getByText(t("context.stateFinal"))).toBeVisible({ timeout: BACKEND_WAIT });
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.allSettled(finite.map((animation) => animation.finished));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  const telemetryCard = idleContextDrawer.getByRole("region", { name: t("context.windowHeading") });
  const beforeHoverBox = await telemetryCard.boundingBox();
  await idleContextDrawer.locator('[data-segment-id="home"]').hover();
  await expect(idleContextDrawer.locator('[data-testid="context-hover-readout"]')).toBeVisible();
  const duringHoverBox = await telemetryCard.boundingBox();
  expect(duringHoverBox?.height).toBe(beforeHoverBox?.height);
  await shot(page, "07b-context-final-hover-light", idleContextDrawer.locator('[data-testid="context-hover-readout"]'), false);
  await idleContextDrawer.getByRole("button", { name: t("common.close"), exact: true }).click();
  await expect(idleContextDrawer).toHaveCount(0);

  // Verify bounded Conversation Outline (`ChatOutlineRail`) + dual-section floating preview card, and Composer ring popover.
  const outlineRail = page.locator('[data-testid="chat-outline-rail"]');
  await expect(outlineRail).toBeVisible({ timeout: BACKEND_WAIT });
  await outlineRail.locator("[data-outline-turn]").nth(1).hover();
  await shot(page, "07c-chat-outline-preview-light", page.locator('[data-testid="chat-outline-preview"]'), false);
  await page.mouse.move(10, 10);

  const ringButton = page.locator('[data-slot="context-usage-ring"] button');
  await ringButton.hover();
  await shot(page, "07d-composer-context-ring-light", page.locator('[data-testid="context-ring-popover"]'), false);
  await page.mouse.move(10, 10);

  // History button defaults to Today's conversations, with one-click navigation to All Days & Session Map.
  await page.getByRole("button", { name: t("shell.history"), exact: true }).click();
  const todayHistory = page.getByRole("dialog", { name: t("history.todayTitle"), exact: true });
  await shot(page, "08-history-today-light", todayHistory.getByRole("button", { name: t("history.allDays"), exact: true }));
  await todayHistory.getByRole("button", { name: t("history.allDays"), exact: true }).click();
  const history = page.getByRole("dialog", { name: t("history.title"), exact: true });
  await shot(page, "08b-history-days-light", history.getByRole("button", { name: t("history.sessionMapDay") }).first());
  await history.getByRole("button", { name: t("history.sessionMapDay") }).first().click();
  const sessionMap = page.getByRole("dialog", { name: t("history.sessionMap"), exact: true });
  await shot(page, "09-history-session-map-light", sessionMap.getByText("基线巡检与方案确认"));
  await sessionMap.getByRole("button", { name: /基线巡检与方案确认/ }).first().click();
  const topicPanel = page.locator('aside[role="dialog"]').first();
  await shot(page, "09b-history-topic-detail-light", topicPanel.getByText(t("history.relations")));
  await topicPanel.getByRole("button", { name: t("common.close"), exact: true }).click();

  await page.getByTitle(t("shell.settings"), { exact: true }).click();
  await shot(page, "10-settings-overview-light", page.locator("h1", { hasText: t("settings.page.overview.title") }));

  const settingsNav = page.locator("main nav").first();
  await settingsNav.getByRole("button", { name: t("settings.page.interface.title"), exact: true }).click();
  await shot(page, "10a-settings-interface-light", page.getByText(t("settings.language"), { exact: true }).first());
  await settingsNav.getByRole("button", { name: t("settings.page.appearance.title"), exact: true }).click();
  await shot(page, "10a1-settings-appearance-light", page.locator('[data-style-option="luminous"]'));
  await page.getByText(t("settings.prosePreviewTitle"), { exact: true }).scrollIntoViewIfNeeded();
  await shot(page, "10a3-settings-appearance-prose-preview-light", page.getByText(t("settings.prosePreviewTitle"), { exact: true }));
  await page.locator('[data-style-option="luminous"]').scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: t("settings.theme.dark"), exact: true }).click();
  await shot(page, "10a2-settings-appearance-dark", page.locator('[data-style-option="luminous"]'));
  await page.locator('[data-chrome-option="starfield"]').scrollIntoViewIfNeeded();
  await shot(page, "10a2b-settings-appearance-chrome-dark", page.locator('[data-chrome-option="starfield"]'));
  await page.getByText(t("settings.prosePreviewTitle"), { exact: true }).scrollIntoViewIfNeeded();
  await shot(page, "10a4-settings-appearance-prose-preview-dark", page.getByText(t("settings.prosePreviewTitle"), { exact: true }));
  await page.locator('[data-style-option="luminous"]').scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: t("settings.theme.light"), exact: true }).click();

  await settingsNav.getByRole("button", { name: t("settings.page.shortcuts.title"), exact: true }).click();
  await shot(page, "10a5-settings-shortcuts-light", page.locator('[data-shortcut-action="editor_heading_1"]'));
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await shot(page, "10a6-settings-shortcuts-dark", page.locator('[data-shortcut-action="editor_heading_1"]'));
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();

  await settingsNav.getByRole("button", { name: t("settings.page.context.title"), exact: true }).click();
  await shot(page, "10b-settings-context-light", page.locator('[data-segment-id="trace"]'));
  await page.getByRole("button", { name: t("context.scenario.memory_reflection"), exact: true }).click();
  await shot(page, "10b2-settings-context-memory-light", page.locator('[data-segment-id="workspace_archive"]'));
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await shot(page, "10b3-settings-context-dark", page.locator('[data-segment-id="workspace_archive"]'));
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();
  await page.getByRole("button", { name: t("context.scenario.user"), exact: true }).click();

  await settingsNav.getByRole("button", { name: t("settings.page.session.title"), exact: true }).click();
  await shot(page, "10c-settings-session-light", page.getByRole("button", { name: t("settings.openContextWindow") }));

  await settingsNav.getByRole("button", { name: t("settings.page.home.title"), exact: true }).click();
  await shot(page, "10d-settings-home-light", page.getByRole("button", { name: t("settings.openContextWindow") }));

  await settingsNav.getByRole("button", { name: t("settings.page.workspace.title"), exact: true }).click();
  await shot(page, "10e-settings-workspace-light", page.getByRole("button", { name: t("settings.openContextWindow") }));

  await settingsNav.getByRole("button", { name: t("settings.page.llm-providers.title"), exact: true }).click();
  await shot(page, "11a-settings-llm-providers-light", page.locator("h1", { hasText: t("settings.page.llm-providers.title") }));

  await settingsNav.getByRole("button", { name: t("settings.page.llm-models.title"), exact: true }).click();
  await shot(page, "11-settings-llm-models-light", page.locator("h1", { hasText: t("settings.page.llm-models.title") }));
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await shot(page, "11a2-settings-llm-models-dark", page.locator("h1", { hasText: t("settings.page.llm-models.title") }));
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();
  await page.locator("main").getByRole("button", { name: /Gemini ·/ }).click();
  await expect(page.locator("main h2")).toHaveText("gemini-carbon");
  await page.locator("main summary", { hasText: t("settings.listDisplay") }).click();
  await page.locator(`button[aria-label="${t("settings.collapsed")}"]`).scrollIntoViewIfNeeded();
  await shot(page, "11b-settings-llm-model-detail-light", page.locator('input[aria-label="定位标签"]'));
  await settingsNav.getByRole("button", { name: t("settings.page.llm-tasks.title"), exact: true }).click();
  await page.locator('aside button', { hasText: "frame-phase2" }).click();
  await shot(page, "11c-settings-llm-tasks-light", page.locator('button[aria-label="Model 1"]'));
  // Verify real browser Pointer-Capture live reorder on LlmTaskChainsPage.
  await page.getByRole("button", { name: t("settings.addModel"), exact: true }).click();
  const pickerDialog = page.getByRole("dialog", { name: t("settings.addModel"), exact: true });
  await pickerDialog.getByLabel(t("settings.searchModels"), { exact: true }).fill("gemini-carbon");
  await pickerDialog.getByRole("button", { name: /gemini-carbon/ }).click();
  await expect(page.locator('button[aria-label="Model 2"]')).toContainText("gemini-carbon");
  const handle0 = page
    .locator('[data-orderable-index="0"]')
    .getByRole("button", { name: t("settings.dragToReorder"), exact: true });
  const row1 = page.locator('[data-orderable-index="1"]');
  const hBox = (await handle0.boundingBox())!;
  const rBox = (await row1.boundingBox())!;
  await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(hBox.x + hBox.width / 2, rBox.y + rBox.height - 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('button[aria-label="Model 1"]')).toContainText("gemini-carbon");
  await shot(page, "11c2-settings-llm-tasks-reordered-light", page.locator('button[aria-label="Model 1"]'));
  await page.locator("footer.settings-footer").getByRole("button", { name: t("settings.bottom.resetPage") }).click();

  await settingsNav.getByRole("button", { name: t("settings.page.dedicated-models.title"), exact: true }).click();
  const firstDedicatedModel = page.locator("main aside button[aria-pressed]").first();
  if (await firstDedicatedModel.count()) await firstDedicatedModel.click();
  await shot(page, "11d-settings-dedicated-models-light", page.getByRole("button", { name: t("settings.uses"), exact: true }));

  await settingsNav.getByRole("button", { name: t("settings.page.credentials.title"), exact: true }).click();
  await shot(page, "11e-settings-credentials-light", page.getByText(t("settings.credentialsTitle"), { exact: true }));

  await settingsNav.getByRole("button", { name: t("settings.page.actions.title"), exact: true }).click();
  await shot(page, "12-settings-actions-light", page.locator("h1", { hasText: t("settings.page.actions.title") }));
  await settingsNav.getByRole("button", { name: t("settings.page.search-policies.title"), exact: true }).click();
  await shot(page, "12a-settings-search-policies-light", page.locator("h1", { hasText: t("settings.page.search-policies.title") }));
  await settingsNav.getByRole("button", { name: t("settings.page.web.title"), exact: true }).click();
  await shot(page, "12b-settings-web-light", page.getByText(t("settings.kimiWebService"), { exact: true }));

  // Verify ACP/MCP Switch alignment & knob containment inside ObjRow in Dark True-Black Studio.
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await settingsNav.getByRole("button", { name: t("settings.page.mcp.title"), exact: true }).click();
  const newMcpInput = page.getByPlaceholder(t("settings.newIdPlaceholder"));
  await newMcpInput.fill("notion-mcp");
  await newMcpInput.press("Enter");
  const mcpSwitches = page.locator("main [role='switch']");
  await expect(mcpSwitches.first()).toBeVisible({ timeout: BACKEND_WAIT });
  const checkSwitchGeometry = async (sw: Locator) => {
    const geom = await sw.evaluate((btn) => {
      const track = btn.getBoundingClientRect();
      const knob = btn.querySelector("span")!.getBoundingClientRect();
      return { trackLeft: track.left, trackRight: track.right, knobLeft: knob.left, knobRight: knob.right };
    });
    expect(geom.knobLeft).toBeGreaterThanOrEqual(geom.trackLeft + 1);
    expect(geom.knobRight).toBeLessThanOrEqual(geom.trackRight - 1);
  };
  await checkSwitchGeometry(mcpSwitches.first());
  await mcpSwitches.first().click();
  await checkSwitchGeometry(mcpSwitches.first());
  // Also verify right-edge alignment across all Switch controls on MCP & ACP
  await page.locator("main h1").scrollIntoViewIfNeeded();
  await shot(page, "12b2-settings-mcp-switches-dark", mcpSwitches.first());
  await page.locator("footer.settings-footer").getByRole("button", { name: t("settings.bottom.resetPage") }).click();

  await settingsNav.getByRole("button", { name: t("settings.page.acp.title"), exact: true }).click();
  const newAcpInput = page.getByPlaceholder(t("settings.newIdPlaceholder"));
  await newAcpInput.fill("claude-acp");
  await newAcpInput.press("Enter");
  const acpSwitches = page.locator("main [role='switch']");
  await expect(acpSwitches).toHaveCount(2, { timeout: BACKEND_WAIT });
  const acpRightEdges = await acpSwitches.evaluateAll((nodes) =>
    nodes.map((el) => Math.round(el.getBoundingClientRect().right)),
  );
  expect(new Set(acpRightEdges).size).toBe(1);
  await acpSwitches.first().click();
  await shot(page, "12b3-settings-acp-switches-dark", acpSwitches.first());
  await page.locator("footer.settings-footer").getByRole("button", { name: t("settings.bottom.resetPage") }).click();
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();
  await settingsNav.getByRole("button", { name: t("settings.page.system.title"), exact: true }).click();
  await shot(page, "12c-settings-system-light", page.getByText(t("settings.configurationSources"), { exact: true }));
  await settingsNav.getByRole("button", { name: t("settings.page.network.title"), exact: true }).click();
  await shot(page, "12d-settings-network-light", page.getByTestId("network-routes"));
  await settingsNav.getByRole("button", { name: t("settings.page.plans.title"), exact: true }).click();
  await page.getByRole("button", { name: t("settings.newPlan"), exact: true }).first().click();
  const createPlanModal = page.locator(".fixed").first();
  await createPlanModal.getByLabel(t("settings.planName")).fill("标准对话方案");
  await createPlanModal.locator('input[type="text"]').nth(1).fill("默认平衡推理与上下文窗口");
  await createPlanModal.getByRole("button", { name: t("settings.savePlan"), exact: true }).click();
  await shot(page, "13-settings-plans-light", page.getByText("标准对话方案").locator("visible=true").first());

  // Capture Composer bottom-right 2+2 PresetEntry pill + PresetPopover, then live ReasoningEffortEntry + sliders.
  await page.getByTitle(t("shell.chat"), { exact: true }).click();
  await page.locator('[data-slot="preset-entry"] > button').click();
  await shot(
    page,
    "13b-composer-preset-popover-light",
    page.locator('[data-slot="preset-entry"] > div').getByText("标准对话方案").first(),
    false,
  );
  await page.keyboard.press("Escape");

  // ScriptedLLM in backend_server.py has no ReasoningEffortControl (`supported=false`), so verify
  // `[data-slot="reasoning-effort-entry"]` stays hidden by default, then project an active generation
  // with multi-chain choices & fallbacks to visually verify alignment, sliders, sub-panel, and sheath.
  await expect(page.locator('[data-slot="reasoning-effort-entry"]')).toHaveCount(0);
  let mockedOverrides: Record<string, Record<string, string>> = {
    "frame-phase1": { "gemini-hydrogen": "low" },
  };
  const mockedChoices = {
    "gemini-hydrogen": ["minimal", "low", "medium", "high"],
    "gemini-neon": ["minimal", "low", "medium", "high"],
    "claude-opus": ["low", "medium", "high", "max"],
  };
  await page.route("**/v2/config?view=active", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    const fields = (body.fields ?? {}) as Record<string, unknown>;
    fields["llm.tasks.frame-phase1.models"] = {
      value: ["gemini-hydrogen"],
      source: "project:configs/llm/tasks.toml",
      writable: true,
    };
    fields["llm.tasks.frame-phase2.models"] = {
      value: ["gemini-neon", "claude-opus", "deepseek-pro"],
      source: "project:configs/llm/tasks.toml",
      writable: true,
    };
    fields["llm.tasks.llm-action.models"] = {
      value: ["gemini-neon"],
      source: "project:configs/llm/tasks.toml",
      writable: true,
    };
    const runtime = ((body.runtime ?? {}) as Record<string, unknown>);
    const llm = ((runtime.llm ?? {}) as Record<string, unknown>);
    llm.reasoning_effort_control = true;
    llm.reasoning_effort_choices = mockedChoices;
    llm.reasoning_effort_overrides = mockedOverrides;
    runtime.llm = llm;
    body.runtime = runtime;
    await route.fulfill({ response, json: body });
  });
  await page.route("**/v2/runtime/reasoning-efforts*", async (route) => {
    if (route.request().method() === "PATCH") {
      const payload = JSON.parse(route.request().postData() ?? "{}") as {
        generation_id: string;
        overrides: { profile: string; model_id: string; effort: string | null }[];
      };
      for (const item of payload.overrides ?? []) {
        const map = { ...(mockedOverrides[item.profile] ?? {}) };
        if (item.effort === null) delete map[item.model_id];
        else map[item.model_id] = item.effort;
        if (Object.keys(map).length === 0) delete mockedOverrides[item.profile];
        else mockedOverrides[item.profile] = map;
      }
    } else if (route.request().method() === "DELETE") {
      mockedOverrides = {};
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        generation_id: "visual_gen",
        supported: true,
        choices: mockedChoices,
        overrides: mockedOverrides,
      }),
    });
  });

  await page.reload();
  await expect(page.locator('[data-slot="reasoning-effort-entry"] > button')).toBeVisible({ timeout: BACKEND_WAIT });
  await expect(page.locator('[data-slot="reasoning-effort-entry"] > button')).toHaveClass(/effort-override-sheath/);
  await shot(page, "13c0-composer-sheath-closed-light", page.locator('[data-slot="reasoning-effort-entry"] > button'));
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await shot(page, "13c1-composer-sheath-closed-dark", page.locator('[data-slot="reasoning-effort-entry"] > button'));
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();
  await page.locator('[data-slot="reasoning-effort-entry"] > button').click();
  const effortDialog = page.getByRole("dialog", { name: t("chat.effort.title"), exact: true });
  await expect(effortDialog).toBeVisible();
  // Verify pixel-strict right-edge alignment across all task-chain effort labels (with & without fallback `›`)
  const rightEdges = await effortDialog
    .locator('[data-slot="effort-value-label"]')
    .evaluateAll((nodes) => nodes.map((el) => Math.round(el.getBoundingClientRect().right)));
  expect(new Set(rightEdges).size).toBe(1);
  await shot(page, "13c-composer-effort-primary-light", effortDialog, false);

  await effortDialog.locator('[data-slot="open-fallbacks"]').click();
  await shot(
    page,
    "13d-composer-effort-fallbacks-light",
    effortDialog.getByText("#2", { exact: true }),
    false,
  );
  await effortDialog.locator('[data-slot="back-to-primary"]').click();
  await page.keyboard.press("Escape");

  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await page.locator('[data-slot="reasoning-effort-entry"] > button').click();
  await shot(
    page,
    "13e-composer-effort-primary-dark",
    page.getByRole("dialog", { name: t("chat.effort.title"), exact: true }),
    false,
  );
  await page.keyboard.press("Escape");
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();
  await page.unroute("**/v2/config?view=active");
  await page.unroute("**/v2/runtime/reasoning-efforts*");
  await page.reload();
  await expect(page.locator(".answer-card")).toHaveCount(3, { timeout: BACKEND_WAIT });

  await page.getByTitle(t("shell.home"), { exact: true }).click();
  await expect(page.locator("[data-app-crest]")).toBeVisible();
  await expect(page.getByRole("button", { name: t("home.effective"), exact: true })).toBeVisible();
  await page.getByRole("button", { name: t("home.actual"), exact: true }).click();
  const homeEntry = page.locator('main button[title^="home:"]').first();
  await expect(homeEntry).toBeVisible({ timeout: BACKEND_WAIT });
  await homeEntry.click();
  await shot(page, "14-home-actual-light", page.locator("main .md-body:visible").first());
  // Verify 40px horizontal datum alignment between Home sidebar top bar and content header
  const homeAlignmentDelta = await page.evaluate(() => {
    const sideTop = document.querySelector("main aside.chrome-sidebar > div")?.getBoundingClientRect();
    const docTop = document.querySelector("main .studio-stage .border-b")?.getBoundingClientRect();
    return sideTop && docTop ? Math.abs(Math.round(sideTop.bottom - docTop.bottom)) : 99;
  });
  expect(homeAlignmentDelta).toBeLessThanOrEqual(1);
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await shot(page, "14b-home-actual-dark", page.locator("main .md-body:visible").first());
  await page.getByRole("button", { name: t("home.changes"), exact: true }).click();
  await shot(page, "14c-home-changes-dark", page.getByRole("button", { name: t("home.changes"), exact: true }));
  // Verify both TopBar (`.chrome-header`) and Sidebar (`.chrome-sidebar`) actively run star drift & scintillation animations
  const chromeMotion = await page.evaluate(() => {
    const header = document.querySelector("header.chrome-header");
    const sidebar = document.querySelector("aside.chrome-sidebar");
    return {
      headerBefore: header ? getComputedStyle(header, "::before").animationName : "",
      headerAfter: header ? getComputedStyle(header, "::after").animationName : "",
      sidebarBefore: sidebar ? getComputedStyle(sidebar, "::before").animationName : "",
      sidebarAfter: sidebar ? getComputedStyle(sidebar, "::after").animationName : "",
    };
  });
  expect(chromeMotion.headerBefore).toContain("chrome-star-drift-a");
  expect(chromeMotion.headerBefore).toContain("chrome-star-scint-subtle-a");
  expect(chromeMotion.headerAfter).toContain("chrome-star-drift-b");
  expect(chromeMotion.sidebarBefore).toContain("chrome-star-drift-a");
  expect(chromeMotion.sidebarAfter).toContain("chrome-star-drift-b");

  // Verify upgraded luminous ReflectionDialog opened from TopBar (Home ↔ Memory smooth alignment)
  await page.getByRole("button", { name: t("shell.organize"), exact: true }).click();
  await shot(
    page,
    "14d-reflection-dialog-dark",
    page.getByRole("button", { name: t("resources.startHomeReflection"), exact: true }),
    false,
  );
  const homeDialogHeight = await page.locator('[role="dialog"]').first().evaluate((el) => el.getBoundingClientRect().height);
  await page.getByRole("button", { name: new RegExp(t("resources.memoryReflectionTitle")) }).click();
  await shot(
    page,
    "14e-reflection-dialog-memory-dark",
    page.getByRole("button", { name: t("resources.startMemoryReflection"), exact: true }),
    false,
  );
  const memoryDialogHeight = await page.locator('[role="dialog"]').first().evaluate((el) => el.getBoundingClientRect().height);
  expect(Math.abs(homeDialogHeight - memoryDialogHeight)).toBeLessThanOrEqual(24);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: t("home.effective"), exact: true }).click();
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();

  await page.getByTitle(t("shell.memory"), { exact: true }).click();
  const activeMemoryCard = page.locator("[data-memory-active-card]");
  await expect(activeMemoryCard).toBeVisible({ timeout: BACKEND_WAIT });
  await shot(page, "15-memory-active-light", activeMemoryCard);
  const memoryAlignmentDelta = await page.evaluate(() => {
    const sideTop = document.querySelector("main aside.chrome-sidebar > div")?.getBoundingClientRect();
    const docTop = document.querySelector("main .studio-stage .border-b")?.getBoundingClientRect();
    return sideTop && docTop ? Math.abs(Math.round(sideTop.bottom - docTop.bottom)) : 99;
  });
  expect(memoryAlignmentDelta).toBeLessThanOrEqual(1);

  // Seed rich multi-hop Memory constellation projection relative to the backend's
  // actual active_day so the test stays deterministic on any calendar date.
  const statusRes = await page.request.get(`http://${address}/v2/status`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const realActiveDay =
    ((await statusRes.json()) as { active_day?: string }).active_day ??
    "2026-12-07";
  const shiftIso = (iso: string, deltaDays: number): string => {
    const dt = new Date(`${iso}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    return dt.toISOString().slice(0, 10);
  };
  const d1 = shiftIso(realActiveDay, -1);
  const d2 = shiftIso(realActiveDay, -2);
  const d4 = shiftIso(realActiveDay, -4);

  await page.route("**/v2/days*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          { day: realActiveDay, active: true },
          { day: d1, active: false },
          { day: d2, active: false },
          { day: d4, active: false },
        ],
        next_before: null,
      }),
    });
  });
  const demoCatalogItems = [
    {
      ref: `memory:daily/${d1}`,
      kind: "daily",
      display: `${d1} · 表面插槽与星辰画布定稿`,
      status: "active",
      redirect_to: null,
      updated_on: d1,
      outgoing_refs: [
        "memory:concept/surface-slots",
        "memory:entity/tinysoul-ui",
        "memory:fact/zero-cas-workspace",
      ],
      locator: { ref: `memory:daily/${d1}` },
    },
    {
      ref: `memory:daily/${d4}`,
      kind: "daily",
      display: `${d4} · 检索管道与反链边界`,
      status: "active",
      redirect_to: null,
      updated_on: d4,
      outgoing_refs: [
        "memory:concept/context-compaction",
        "memory:fact/real-backlink-edges",
      ],
      locator: { ref: `memory:daily/${d4}` },
    },
    {
      ref: "memory:entity/tinysoul-ui",
      kind: "entity",
      display: "TinySoul 认知工作台",
      status: "active",
      redirect_to: null,
      updated_on: d1,
      outgoing_refs: [
        "memory:concept/surface-slots",
        "memory:concept/context-compaction",
        "memory:note/eye-comfort-ink",
      ],
      locator: { ref: "memory:entity/tinysoul-ui" },
    },
    {
      ref: "memory:concept/surface-slots",
      kind: "concept",
      display: "三大可组装表面插槽",
      status: "active",
      redirect_to: null,
      updated_on: d1,
      outgoing_refs: ["memory:note/eye-comfort-ink"],
      locator: { ref: "memory:concept/surface-slots" },
    },
    {
      ref: "memory:concept/context-compaction",
      kind: "concept",
      display: "语境高低水位协同回收",
      status: "active",
      redirect_to: null,
      updated_on: d2,
      outgoing_refs: ["memory:fact/real-backlink-edges"],
      locator: { ref: "memory:concept/context-compaction" },
    },
    {
      ref: "memory:fact/zero-cas-workspace",
      kind: "fact",
      display: "Workspace 单文件原子提交无 CAS",
      status: "active",
      redirect_to: null,
      updated_on: d1,
      outgoing_refs: ["memory:entity/tinysoul-ui"],
      locator: { ref: "memory:fact/zero-cas-workspace" },
    },
    {
      ref: "memory:fact/real-backlink-edges",
      kind: "fact",
      display: "反链严格源自真实持久引用边",
      status: "active",
      redirect_to: null,
      updated_on: d4,
      outgoing_refs: [],
      locator: { ref: "memory:fact/real-backlink-edges" },
    },
    {
      ref: "memory:note/eye-comfort-ink",
      kind: "note",
      display: "暗色长文护眼墨色与温润半粗重音",
      status: "active",
      redirect_to: null,
      updated_on: d1,
      outgoing_refs: [],
      locator: { ref: "memory:note/eye-comfort-ink" },
    },
  ];
  await page.route("**/v2/memory/catalog*", async (route) => {
    const url = new URL(route.request().url());
    const kindParam = url.searchParams.get("kind");
    const items = kindParam
      ? demoCatalogItems.filter((item) => item.kind === kindParam)
      : demoCatalogItems;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items, next_continuation: null }),
    });
  });
  await page.route("**/v2/memory/document*", async (route) => {
    const url = new URL(route.request().url());
    const docRef = url.searchParams.get("ref") ?? "memory:concept/surface-slots";
    const found = demoCatalogItems.find((item) => item.ref === docRef) ?? demoCatalogItems[0]!;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ref: found.ref,
        view: "content",
        items: [
          {
            ref: `${found.ref}#L1-L6`,
            text: `# ${found.display}\n\n围绕 **深空星辰** 与 **星雾磨砂** 建立清晰持久的知识脉络，关联引用 \`memory:entity/tinysoul-ui\` 与 \`memory:concept/surface-slots\`。\n`,
          },
          ...found.outgoing_refs.map((target) => ({
            kind: "child",
            ref: target,
            title: target,
            text: "Line 3",
          })),
        ],
        metadata: {
          kind: found.kind,
          status: "active",
          display: found.display,
          resolution_chain: [found.ref],
          locator: { ref: found.ref },
        },
      }),
    });
  });

  await page.reload();
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await expect(page.locator('[data-memory-starmap="pod"]')).toBeVisible({ timeout: BACKEND_WAIT });
  // Focus the rich Daily log so both right-hand Markdown and bottom 3D Star-Map illuminate!
  await page.locator(`main button[title="memory:daily/${d1}"]`).first().click();
  await expect(page.locator("main .md-body:visible").first()).toBeVisible({ timeout: BACKEND_WAIT });
  await page.waitForTimeout(760);
  await shot(page, "15b-memory-active-dark", page.locator("main .md-body:visible").first());

  // Open CalendarPopover on Recent Memories to inspect frosted month grid & status micro-dots
  await page.locator(`main button[aria-label="${t("memory.memoryDay")}"]`).click();
  await shot(page, "15c-memory-calendar-popover-dark", page.locator("[data-calendar-popover]"), false);
  await page.keyboard.press("Escape");

  // Switch to Library tab and inspect KindFilterPopover & clean low-saturation icons
  await page.getByRole("button", { name: t("memory.persistent"), exact: true }).click();
  await page.locator("[data-kind-filter-trigger]").click();
  await shot(page, "16b-memory-library-dark", page.locator("[data-kind-filter-popover]"), false);
  await page.keyboard.press("Escape");
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();
  await shot(page, "16-memory-knowledge-light", page.locator('main button[title="memory:entity/tinysoul-ui"]').first());

  // Expand Full-Stage 3D Celestial Star-Map in Dark mode and rotate focus onto `memory:entity/tinysoul-ui`
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await page.locator(`button[aria-label="${t("memory.starmap.expand")}"]`).click();
  await expect(page.locator('[data-memory-starmap="stage"]')).toBeVisible({ timeout: BACKEND_WAIT });
  await page
    .locator('[data-memory-starmap="stage"] [data-star-node="memory:entity/tinysoul-ui"] circle')
    .first()
    .click();
  await expect(page.locator(".studio-stage .header-glint")).toContainText("TinySoul 认知工作台", {
    timeout: BACKEND_WAIT,
  });
  await page.waitForTimeout(780);
  await shot(page, "16c-memory-starmap-stage-dark", page.locator('[data-memory-starmap="stage"]'));
  await page
    .locator(".studio-stage")
    .getByRole("button", { name: t("memory.starmap.backToDoc"), exact: true })
    .click();

  await page.unroute("**/v2/days*");
  await page.unroute("**/v2/memory/catalog*");
  await page.unroute("**/v2/memory/document*");
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();

  // Seed code-preview.md and notes/pipeline.py before opening Workspace so initial manifest includes them cleanly.
  const pyWrite = await page.request.put(`http://${address}/v2/workspace/resource`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      ref: "workspace:notes/pipeline.py",
      overwrite: true,
      text: [
        "from dataclasses import dataclass",
        "",
        "@dataclass(frozen=True)",
        "class RetrievalStep:",
        "    op: str",
        "    limit: int = 20",
        "",
        "def run_pipeline(steps: list[RetrievalStep]) -> list[str]:",
        '    """Execute bounded retrieval operations in deterministic order."""',
        '    return [f"{s.op}:{s.limit}" for s in steps if s.limit > 0]',
      ].join("\n"),
    },
  });
  expect(pyWrite.ok()).toBe(true);

  const codeWrite = await page.request.put(`http://${address}/v2/workspace/resource`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      ref: "workspace:code-preview.md",
      overwrite: true,
      text: [
        "# Code & Rich Block Harmony",
        "",
        "在护眼柔和的长文阅读中，**温润半粗重音**与正文自然过渡；协议引用胶囊 `workspace:baseline.md` 与普通代码片段 `std::vector<int>` 同行排布清晰协调。",
        "",
        "```python",
        "# Muted Mist syntax highlighting with 18px inset",
        "def summarize_turn(steps: list[str], *, limit: int = 5) -> str:",
        "    visible = steps[:limit]",
        '    return f"Settled {len(visible)} / {len(steps)} steps"',
        "```",
        "",
        "```json",
        "{",
        '  "theme": "dark",',
        '  "style": "luminous",',
        '  "typography": {',
        '    "font_size": 15,',
        '    "code_font_size": 13,',
        '    "line_height": 1.7',
        "  },",
        '  "languages": ["python", "json", "rust"],',
        '  "top_gloss": false',
        "}",
        "```",
        "",
        "## Structured Formula & Calm Fences",
        "",
        "$$",
        "\\mathcal{L}(\\theta) = \\sum_{t=1}^{T} \\log p_\\theta(y_t \\mid y_{<t}, x)",
        "$$",
        "",
        "### Plain Unlabeled Source",
        "",
        "```",
        "plain unlabeled fence — calm silver-mist ink & unified whisper header",
        "```",
        "",
      ].join("\n"),
    },
  });
  expect(codeWrite.ok()).toBe(true);

  await page.getByTitle(t("shell.workspace"), { exact: true }).click();
  const baseline = page.getByText("baseline.md", { exact: true }).first();
  await expect(baseline).toBeVisible({ timeout: BACKEND_WAIT });
  await baseline.click();
  await shot(page, "17-workspace-light", page.getByRole("heading", { name: "Baseline read", exact: true }));

  // Verify line-numbered Python syntax highlighting + single-row breadcrumb header in Dark True-Black Studio.
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  const pyEntry = page.getByText("pipeline.py", { exact: true }).first();
  await expect(pyEntry).toBeVisible({ timeout: BACKEND_WAIT });
  await pyEntry.click();
  await expect(page.locator("#ws-line-8 .hljs-keyword")).toBeVisible({ timeout: BACKEND_WAIT });
  await shot(page, "17b-workspace-python-dark", page.locator("#ws-line-8"));
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();

  const codePreviewEntry = page.getByText("code-preview.md", { exact: true }).first();
  await expect(codePreviewEntry).toBeVisible({ timeout: BACKEND_WAIT });
  await codePreviewEntry.click();
  await shot(page, "17c-workspace-codeblocks-light", page.locator(".md-code-wrap").first());
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await shot(page, "17d-workspace-codeblocks-dark", page.locator(".md-code-wrap").first());
  const wsAlignmentDelta = await page.evaluate(() => {
    const sideTop = document.querySelector("main aside.chrome-sidebar > div")?.getBoundingClientRect();
    const docTop = document.querySelector("main .studio-stage .border-b")?.getBoundingClientRect();
    return sideTop && docTop ? Math.abs(Math.round(sideTop.bottom - docTop.bottom)) : 99;
  });
  expect(wsAlignmentDelta).toBeLessThanOrEqual(1);
  // Capture live Workspace Outline panel, then verify NavRail sidebar collapse + bottom-right multi-step Companion Dock
  await page.getByRole("button", { name: t("workspace.outlineTab"), exact: true }).click();
  await expect(page.getByTestId("workspace-outline-panel")).toContainText("Structured Formula & Calm Fences");
  await shot(page, "17d2-workspace-outline-dark", page.getByTestId("workspace-outline-panel"));

  // Click active Workspace NavRail icon to smoothly collapse the sidebar, and unfold the bottom-right Quick-Send Dock
  await page.getByTitle(t("shell.workspace"), { exact: true }).click();
  await expect(page.locator('[data-studio-sidebar="workspace"]')).toHaveAttribute("data-collapsed", "true");
  await page.getByTestId("ws-dock-trigger-orb").click();
  await expect(page.getByTestId("ws-dock-toolbar")).toBeVisible();
  await page.getByTestId("ws-dock-quick-chat").click();
  await expect(page.getByTestId("ws-dock-composer")).toBeVisible();
  await page.getByTestId("ws-dock-textarea").fill("请结合当前工作区文档，梳理结构公式与代码块的设计一致性。");
  await shot(page, "17d3-workspace-collapsed-dock-dark", page.getByTestId("ws-dock-composer"), false);

  // Switch dock morphology to zero-gap corner-adsorbed quiet capsule (auto-collapses to rest!), capture, and restore default orb + expanded sidebar
  await page.getByTestId("ws-dock-textarea").fill("");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("ws-dock-toolbar")).toBeVisible();
  await page.getByTestId("ws-dock-toggle-style").click();
  await expect(page.getByTestId("ws-dock-trigger-capsule")).toBeVisible();
  await shot(page, "17d4-workspace-quiet-capsule-dark", page.getByTestId("ws-dock-trigger-capsule"), false);
  await page.getByTestId("ws-dock-trigger-capsule").click();
  await expect(page.getByTestId("ws-dock-toolbar")).toBeVisible();
  await page.getByTestId("ws-dock-toggle-style").click();
  await expect(page.getByTestId("ws-dock-trigger-orb")).toBeVisible();
  await page.getByTitle(t("shell.workspace"), { exact: true }).click();
  await expect(page.locator('[data-studio-sidebar="workspace"]')).toHaveAttribute("data-collapsed", "false");

  await page.getByRole("button", { name: t("workspace.filesTab"), exact: true }).click();
  // Verify Workspace file-row hover floating `# H1` preview tag (both unmounted backend peek & mounted document)
  await page.locator('[data-ws-node-path="baseline.md"]').hover();
  await expect(page.getByTestId("ws-file-h1-preview")).toContainText("Baseline read", { timeout: BACKEND_WAIT });
  await page.locator('[data-ws-node-path="code-preview.md"]').hover();
  await expect(page.getByTestId("ws-file-h1-preview")).toContainText("Code & Rich Block Harmony", { timeout: BACKEND_WAIT });
  await shot(page, "17d5-workspace-file-h1-hover-dark", page.getByTestId("ws-file-h1-preview"), false);
  await page.mouse.move(720, 14);
  await expect(page.getByTestId("ws-file-h1-preview")).toHaveCount(0);

  await page.getByRole("button", { name: t("resources.collapseAll"), exact: true }).click();
  await shot(page, "17e-workspace-json-collapsed-dark", page.locator(".md-json-view").first());

  // Enter WYSIWYG MarkdownEditor, verify single-frame code block (no inner <pre> border), live KaTeX formula card + `/` Slash menu!
  await page.getByRole("button", { name: t("common.edit"), exact: true }).click();
  const editorBox = page.locator(".md-editor");
  await expect(editorBox).toBeVisible({ timeout: BACKEND_WAIT });
  await expect(editorBox.locator(".cb-math .katex")).toBeVisible();
  const innerPreBorder = await editorBox
    .locator(".md-code-wrap > pre.md-code-pre")
    .first()
    .evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(innerPreBorder).toBe("0px");
  const outerWrapBorder = await editorBox
    .locator(".md-code-wrap")
    .first()
    .evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(outerWrapBorder).toBe("1px");
  await editorBox.locator("h1").click({ position: { x: 4, y: 10 } });
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  await expect(editorBox.locator("p[data-slash-placeholder]").first()).toHaveAttribute(
    "data-slash-placeholder",
    /\//,
  );
  await shot(page, "17e2-workspace-editor-clean-dark", editorBox.locator(".md-code-wrap").first());
  await page.keyboard.type("/");
  const slashMenu = page.locator('[data-slash-menu="true"]');
  await expect(slashMenu).toBeVisible({ timeout: BACKEND_WAIT });
  await expect(slashMenu.locator('[role="menuitem"]')).toHaveCount(4);
  await shot(page, "17f-workspace-editor-slash-dark", slashMenu, false);
  await page.keyboard.press("Backspace");
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();
  await editorBox.locator("p").first().click();
  await page.keyboard.type("/");
  await expect(slashMenu).toBeVisible({ timeout: BACKEND_WAIT });
  await shot(page, "17g-workspace-editor-slash-light", slashMenu, false);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: t("common.discard"), exact: true }).click();
  // Capture Workspace in Dark Cyber Blueprint (`blueprint` stage + `blueprint` sidebar & header chrome)
  await page.request.patch(`http://${address}/v2/presentation/configs/interface`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { changes: { theme: "dark", component_style: "etched", backdrop: "blueprint", chrome_style: "blueprint", backdrop_motion: "vivid" } },
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-chrome-style", "blueprint");
  const blueprintCodeEntry = page.getByText("code-preview.md", { exact: true }).first();
  await expect(blueprintCodeEntry).toBeVisible({ timeout: BACKEND_WAIT });
  await blueprintCodeEntry.click();
  await expect(page.locator(".md-code-wrap").first()).toBeVisible({ timeout: BACKEND_WAIT });
  await shot(page, "17h-workspace-cyber-blueprint-dark", page.locator(".md-code-wrap").first());
  // Restore default Starfield stage & chrome, capture Dark Runtime stage + header, then return to Light for remaining shots
  await page.request.patch(`http://${address}/v2/presentation/configs/interface`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { changes: { theme: "dark", component_style: "luminous", backdrop: "starfield", chrome_style: "starfield", backdrop_motion: "subtle" } },
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-chrome-style", "starfield");

  await page.getByTitle(t("shell.runtime"), { exact: true }).click();
  await shot(page, "18b-runtime-execution-dark", page.getByRole("button", { name: t("runtime.execution"), exact: true }));
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();
  await shot(page, "18-runtime-execution-light", page.getByRole("button", { name: t("runtime.execution"), exact: true }));
  await page.getByRole("button", { name: t("runtime.jobs"), exact: true }).click();
  await shot(page, "19-runtime-jobs-light", page.getByRole("button", { name: t("runtime.jobs"), exact: true }));
  await page.getByRole("button", { name: t("runtime.mcp"), exact: true }).click();
  await shot(page, "20-runtime-mcp-light", page.getByRole("button", { name: t("runtime.mcp"), exact: true }));

  await page.setViewportSize({ width: 800, height: 900 });
  await page.getByTitle(t("shell.chat"), { exact: true }).click();
  await expect(page.locator(".answer-card")).toHaveCount(3, { timeout: BACKEND_WAIT });
  await shot(page, "21-chat-narrow-800-light", organizeAnswer);
  await page.getByTitle(t("shell.settings"), { exact: true }).click();
  await page.getByRole("button", { name: t("settings.nav.label"), exact: true }).click();
  await page.getByRole("button", { name: t("settings.page.overview.title"), exact: true }).click();
  await shot(page, "22-settings-narrow-800-light", page.locator("h1", { hasText: t("settings.page.overview.title") }));
  const footerBox = await page.locator("footer.settings-footer").boundingBox();
  expect(footerBox?.width ?? 0).toBeGreaterThan(700);

  // Verify narrow (< 1200px) Settings clickable object list card & picker modal aesthetics.
  await page.getByRole("button", { name: t("settings.nav.label"), exact: true }).click();
  await page.getByRole("button", { name: t("settings.page.llm-providers.title"), exact: true }).click();
  await shot(
    page,
    "22b-settings-narrow-providers-list-light",
    page.locator("h1", { hasText: t("settings.page.llm-providers.title") }),
  );
  await page.getByTitle(t("shell.switchToDark"), { exact: true }).click();
  await shot(
    page,
    "22c-settings-narrow-providers-list-dark",
    page.locator("h1", { hasText: t("settings.page.llm-providers.title") }),
  );
  await page.locator(".settings-object-item").first().click();
  await page.locator('.settings-picker[data-kind="objects"] > .settings-picker-trigger').click();
  await shot(
    page,
    "22d-settings-narrow-picker-open-dark",
    page.getByRole("dialog", { name: t("settings.selectObject"), exact: true }),
    false,
  );
  await page.keyboard.press("Escape");
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();

  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
});
