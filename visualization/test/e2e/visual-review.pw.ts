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
    data: { changes: { locale: "zh-CN", theme: "light" } },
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
  const plainText = `e2e-plain visual review ${runId}`;
  const askText = `e2e-ask visual review ${runId}`;
  const commentText = `e2e-reply-comment visual ${runId}`;
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await connect(page);
  await shot(page, "01-chat-empty-light", page.getByText(t("chat.startConversation")));

  const composer = page.getByPlaceholder(t("chat.composer.newTurn"));
  await composer.fill(plainText);
  await composer.press("Enter");
  const firstAnswer = page.locator(".answer-card", { hasText: `You said: ${plainText}.` });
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
  await page.getByTitle(t("shell.switchToLight"), { exact: true }).click();

  await page.getByRole("button", { name: t("shell.history"), exact: true }).click();
  const history = page.getByRole("dialog", { name: t("history.title"), exact: true });
  await shot(page, "08-history-days-light", history.getByRole("button", { name: t("history.sessionMapDay") }).first());
  await history.getByRole("button", { name: t("history.sessionMapDay") }).first().click();
  const sessionMap = page.getByRole("dialog", { name: t("history.sessionMap"), exact: true });
  await shot(page, "09-history-session-map-light", sessionMap.getByRole("heading", { name: t("history.sessionMap") }));
  await sessionMap.getByRole("button", { name: t("common.close"), exact: true }).click();

  await page.getByTitle(t("shell.settings"), { exact: true }).click();
  await shot(page, "10-settings-overview-light", page.locator("h1", { hasText: t("settings.page.overview.title") }));

  const settingsNav = page.locator("main nav").first();
  await settingsNav.getByRole("button", { name: t("settings.page.context.title"), exact: true }).click();
  await shot(page, "10b-settings-context-light", page.locator("h1", { hasText: t("settings.page.context.title") }));

  await settingsNav.getByRole("button", { name: t("settings.page.session.title"), exact: true }).click();
  await shot(page, "10c-settings-session-light", page.locator("h1", { hasText: t("settings.page.session.title") }));

  await settingsNav.getByRole("button", { name: t("settings.page.home.title"), exact: true }).click();
  await shot(page, "10d-settings-home-light", page.locator("h1", { hasText: t("settings.page.home.title") }));

  await settingsNav.getByRole("button", { name: t("settings.page.workspace.title"), exact: true }).click();
  await shot(page, "10e-settings-workspace-light", page.locator("h1", { hasText: t("settings.page.workspace.title") }));

  await settingsNav.getByRole("button", { name: t("settings.page.llm-models.title"), exact: true }).click();
  await shot(page, "11-settings-llm-models-light", page.locator("h1", { hasText: t("settings.page.llm-models.title") }));
  await settingsNav.getByRole("button", { name: t("settings.page.actions.title"), exact: true }).click();
  await shot(page, "12-settings-actions-light", page.locator("h1", { hasText: t("settings.page.actions.title") }));
  await settingsNav.getByRole("button", { name: t("settings.page.plans.title"), exact: true }).click();
  await shot(page, "13-settings-plans-light", page.locator("h1", { hasText: t("settings.page.plans.title") }));

  await page.getByTitle(t("shell.home"), { exact: true }).click();
  await expect(page.getByText(t("home.effectiveHint"))).toBeVisible();
  await page.getByRole("button", { name: t("home.actual"), exact: true }).click();
  const homeEntry = page.locator('main button[title^="home:"]').first();
  await expect(homeEntry).toBeVisible({ timeout: BACKEND_WAIT });
  await homeEntry.click();
  await shot(page, "14-home-actual-light", page.locator("main .md-body:visible").first());

  await page.getByTitle(t("shell.memory"), { exact: true }).click();
  await shot(page, "15-memory-active-light", page.getByText(t("memory.activeHint"), { exact: true }).first());
  await page.getByRole("button", { name: t("memory.persistent"), exact: true }).click();
  const filter = page.getByPlaceholder(t("memory.filterKnowledge"));
  await expect(filter).toBeVisible({ timeout: BACKEND_WAIT });
  const memoryDoc = page.locator('main button[title^="memory:"]').first();
  if (await memoryDoc.count()) {
    await memoryDoc.click();
    await expect(page.locator("main .md-body:visible").first()).toBeVisible({ timeout: BACKEND_WAIT });
  }
  await shot(page, "16-memory-knowledge-light", filter);

  await page.getByTitle(t("shell.workspace"), { exact: true }).click();
  const baseline = page.getByText("baseline.md", { exact: true }).first();
  await expect(baseline).toBeVisible({ timeout: BACKEND_WAIT });
  await baseline.click();
  await shot(page, "17-workspace-light", page.getByRole("heading", { name: "Baseline read", exact: true }));
  await page.getByTitle(t("workspace.findReplace"), { exact: true }).click();
  await shot(page, "17b-workspace-replace-modal-light", page.getByRole("button", { name: t("workspace.editModeBefore") }));
  await page.getByRole("button", { name: t("runtime.cancel"), exact: true }).click();

  await page.getByTitle(t("shell.runtime"), { exact: true }).click();
  await shot(page, "18-runtime-execution-light", page.getByRole("button", { name: "Execution", exact: true }));
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await shot(page, "19-runtime-jobs-light", page.getByRole("button", { name: "Jobs", exact: true }));
  await page.getByRole("button", { name: "MCP", exact: true }).click();
  await shot(page, "20-runtime-mcp-light", page.getByRole("button", { name: "MCP", exact: true }));

  await page.setViewportSize({ width: 800, height: 900 });
  await page.getByTitle(t("shell.chat"), { exact: true }).click();
  await expect(page.locator(".answer-card")).toHaveCount(2, { timeout: BACKEND_WAIT });
  await shot(page, "21-chat-narrow-800-light", finalAnswer);
  await page.getByTitle(t("shell.settings"), { exact: true }).click();
  await page.getByRole("button", { name: t("settings.nav.label"), exact: true }).click();
  await page.getByRole("button", { name: t("settings.page.overview.title"), exact: true }).click();
  await shot(page, "22-settings-narrow-800-light", page.locator("h1", { hasText: t("settings.page.overview.title") }));

  expect(pageErrors, pageErrors.join("\n")).toEqual([]);
});
