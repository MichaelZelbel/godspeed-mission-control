import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page, type Route } from "playwright-core";
import { startNotebook, type RealNotebook } from "@/test/real-notebook";
import { WAIT } from "@/test/wait-limits";

const UI_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SHOTS = process.env.APP_BOARD_SHOTS;

const app = (id: string, name: string) => ({
  id, name, url: `https://${id}.example`, source: "Suggested by Wingman",
  assessment: { why: "A useful fit.", watch: "Check the local pool.", checked: true, source: `${id}.example` },
  fields: [], photoIds: [], formatAdvice: "",
});

const board = {
  id: "apps", title: "My apps", instruction: "Drag apps to arrange them.", parts: [{
    kind: "app-board", id: "apps", instruction: "Drag apps to arrange them.", assistantName: "Wingman",
    sections: [
      { id: "in-use", title: "In use", empty: "No apps here.", apps: [app("feeld", "Feeld"), app("okcupid", "OkCupid")] },
      { id: "candidate", title: "Candidate apps", empty: "No candidates yet.", apps: [app("hinge", "Hinge")] },
      { id: "parked", title: "Parked", empty: "Nothing parked.", apps: [] },
    ],
    files: [], uploads: [], actions: { move: "app-move", remove: "app-remove", restore: "app-restore" },
  }],
};

function buildUi(outDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const vite = join(UI_ROOT, "node_modules/vite/bin/vite.js");
    const child = spawn(process.execPath, [vite, "build", "--outDir", outDir, "--emptyOutDir"], { cwd: UI_ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("error", reject);
    child.on("exit", code => code === 0 ? resolve() : reject(new Error(`vite build stopped (${code}): ${output.slice(-2000)}`)));
  });
}

async function launch() {
  return chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("heading", { name: "My apps" }).waitFor({ timeout: 10_000 }).catch(async error => {
    throw new Error(`${error instanceof Error ? error.message : error}\nURL: ${page.url()}\n${(await page.locator("body").innerText()).slice(0, 2000)}`);
  });
}

async function point(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`No box for ${selector}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

describe("My apps pointer sorting", () => {
  let browser: Browser;
  let notebook: RealNotebook;
  let dist: string;
  const moves: Record<string, string>[] = [];

  beforeAll(async () => {
    dist = mkdtempSync(join(tmpdir(), "app-board-drag-"));
    await buildUi(join(dist, "dist"));
    notebook = await startNotebook({ uiRoot: join(dist, "dist") });
    browser = await launch();
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  }, 240_000);

  afterAll(async () => {
    await browser?.close();
    await notebook?.stop();
    if (dist) rmSync(dist, { recursive: true, force: true });
  });

  async function open(width = 1280, height = 1000, hasTouch = false) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch });
    const page = await context.newPage();
    let removed = false;
    const commands: { action: string; input: Record<string, string> }[] = [];
    const answerAddon = async (route: Route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/api/addons") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ addons: [{ id: "wingman", installed: true, name: "Wingman", pages: { title: "Dating", icon: "heart", pages: [{ id: "apps", title: "My apps" }] } }] }) });
      if (path === "/api/addons/wingman/pages/apps") {
        const listing = structuredClone(board);
        if (removed) listing.parts[0].sections[0].apps.shift();
        return route.fulfill({ json: listing });
      }
      if (path === "/api/addons/wingman/action") {
        const body = request.postDataJSON();
        commands.push(body);
        if (body.action === "app-move") {
          moves.push(body.input);
          return route.fulfill({ json: { state: "done", message: "Moved.", refresh: false } });
        }
        removed = body.action === "app-remove";
        return route.fulfill({ json: { state: "done", message: removed ? "Removed." : "Restored.", refresh: true } });
      }
      return route.abort();
    };
    await page.route("**/api/addons", answerAddon);
    await page.route("**/api/addons/**", answerAddon);
    await page.goto(`${notebook.base}/dashboard/addons/wingman/apps`);
    await settle(page);
    return { page, context, commands };
  }

  it("keeps the preview under a stepped pointer and persists the visually targeted section", async () => {
    const { page, context } = await open();
    try {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, "desktop-before.png"), fullPage: true });
      const from = await point(page, 'button[aria-label="Drag Feeld to arrange it"]');
      const candidateSection = await point(page, '[data-drop-section="candidate"]');
      const parkedSection = await point(page, '[data-drop-section="parked"]');
      const candidate = { ...candidateSection, x: from.x };
      const parked = { ...parkedSection, x: from.x };
      const source = page.locator('[data-app-row="feeld"]:not([data-drag-overlay])');
      const sourceBox = await source.boundingBox();
      expect(sourceBox).not.toBeNull();
      const dragThrough = async (startY: number, endY: number) => {
        for (let step = 1; step <= 14; step++) {
          await page.mouse.move(from.x, startY + (endY - startY) * step / 14);
          await page.evaluate(() => new Promise(requestAnimationFrame));
          expect(await source.boundingBox()).toEqual(sourceBox);
        }
      };
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await dragThrough(from.y, candidate.y);
      const preview = page.locator('[data-drag-overlay="true"]');
      await expect.poll(() => preview.count()).toBe(1);
      const previewBox = await preview.boundingBox();
      expect(previewBox).not.toBeNull();
      expect(candidate.x).toBeGreaterThanOrEqual(previewBox!.x);
      expect(candidate.x).toBeLessThanOrEqual(previewBox!.x + previewBox!.width);
      expect(candidate.y).toBeGreaterThanOrEqual(previewBox!.y);
      expect(candidate.y).toBeLessThanOrEqual(previewBox!.y + previewBox!.height);
      if (SHOTS) await page.screenshot({ path: join(SHOTS, "desktop-mid-drag.png"), fullPage: true });
      await dragThrough(candidate.y, parked.y);
      await page.mouse.up();
      await expect.poll(() => moves.length).toBe(1);
      expect(moves[0]).toEqual({ app: "feeld", section: "parked", index: "0" });

      const parkedRow = page.locator('[data-drop-section="parked"] [data-app-row="feeld"]');
      expect(await parkedRow.count()).toBe(1);
      const parkedHandle = await point(page, 'button[aria-label="Drag Feeld to arrange it"]');
      await page.mouse.move(parkedHandle.x, parkedHandle.y);
      await page.mouse.down();
      await page.mouse.move(2, 2, { steps: 16 });
      await page.mouse.up();
      await page.waitForTimeout(100);
      expect(moves).toHaveLength(1);

      const cancelHandle = await point(page, 'button[aria-label="Drag Feeld to arrange it"]');
      await page.mouse.move(cancelHandle.x, cancelHandle.y);
      await page.mouse.down();
      await page.mouse.move(candidate.x, candidate.y, { steps: 12 });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
      expect(moves).toHaveLength(1);
      expect(await parkedRow.count()).toBe(1);
      expect(await preview.count()).toBe(0);
      if (SHOTS) await page.screenshot({ path: join(SHOTS, "desktop-after.png"), fullPage: true });
    } finally { await context.close(); }
  }, 60_000);

  it("moves an app with a finger on its handle, keeps the source row still, and Escape or lifting outside cancels", async () => {
    const { page, context, commands } = await open(390, 844, true);
    try {
      await page.evaluate(() => {
        const types: string[] = [];
        Object.assign(window, { pointerTypes: types });
        document.addEventListener("pointerdown", event => types.push(event.pointerType), true);
      });
      const session = await context.newCDPSession(page);
      const finger = (type: "touchStart" | "touchMove", x: number, y: number) =>
        session.send("Input.dispatchTouchEvent", { type, touchPoints: [{ x, y }] });
      const lift = () => session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      const handle = 'button[aria-label="Drag Feeld to arrange it"]';
      const preview = page.locator('[data-drag-overlay="true"]');
      const feeldIn = (section: string) => page.locator(`[data-drop-section="${section}"] [data-app-row="feeld"]:not([data-drag-overlay])`);

      await page.locator('[data-drop-section="candidate"]').evaluate(section => section.scrollIntoView({ block: "center" }));
      const from = await point(page, handle);
      const target = await point(page, '[data-app-row="hinge"]');
      expect(from.y).toBeGreaterThan(0);
      expect(target.y).toBeLessThan(844);
      const source = feeldIn("in-use");
      const sourceOffset = () => source.evaluate(row => {
        const box = row.getBoundingClientRect();
        const section = row.closest("[data-drop-section]")!.getBoundingClientRect();
        return { x: box.x - section.x, y: box.y - section.y, width: box.width, height: box.height };
      });
      const originalOffset = await sourceOffset();
      await finger("touchStart", from.x, from.y);
      for (let step = 1; step <= 14; step++) {
        await finger("touchMove", from.x, from.y + (target.y - from.y) * step / 14);
        await page.evaluate(() => new Promise(requestAnimationFrame));
        expect(await sourceOffset()).toEqual(originalOffset);
      }
      await expect.poll(() => preview.count()).toBe(1);
      const previewBox = (await preview.boundingBox())!;
      expect(from.x).toBeGreaterThanOrEqual(previewBox.x);
      expect(from.x).toBeLessThanOrEqual(previewBox.x + previewBox.width);
      expect(target.y).toBeGreaterThanOrEqual(previewBox.y);
      expect(target.y).toBeLessThanOrEqual(previewBox.y + previewBox.height);
      if (SHOTS) await page.screenshot({ path: join(SHOTS, "phone-touch-mid-drag.png") });
      await lift();
      await expect.poll(() => commands.map(({ action, input }) => [action, input]))
        .toEqual([["app-move", { app: "feeld", section: "candidate", index: "0" }]]);
      expect(await feeldIn("candidate").count()).toBe(1);
      expect(await page.evaluate(() => (window as unknown as { pointerTypes: string[] }).pointerTypes)).toEqual(["touch"]);

      const escapeFrom = await point(page, handle);
      const parked = await point(page, '[data-drop-section="parked"]');
      await finger("touchStart", escapeFrom.x, escapeFrom.y);
      for (let step = 1; step <= 10; step++) {
        await finger("touchMove", escapeFrom.x, escapeFrom.y + (parked.y - escapeFrom.y) * step / 10);
        await page.evaluate(() => new Promise(requestAnimationFrame));
      }
      await expect.poll(() => preview.count()).toBe(1);
      await page.keyboard.press("Escape");
      await expect.poll(() => preview.count()).toBe(0);
      await lift();

      const outsideFrom = await point(page, handle);
      await finger("touchStart", outsideFrom.x, outsideFrom.y);
      for (let step = 1; step <= 10; step++) {
        await finger("touchMove", outsideFrom.x + (2 - outsideFrom.x) * step / 10, outsideFrom.y + (2 - outsideFrom.y) * step / 10);
        await page.evaluate(() => new Promise(requestAnimationFrame));
      }
      await expect.poll(() => preview.count()).toBe(1);
      await lift();
      await expect.poll(() => preview.count()).toBe(0);
      await page.waitForTimeout(100);
      expect(commands).toHaveLength(1);
      expect(await feeldIn("candidate").count()).toBe(1);
      expect(await page.evaluate(() => (window as unknown as { pointerTypes: string[] }).pointerTypes)).toEqual(["touch", "touch", "touch"]);

      // Only the handle takes the finger: a swipe on the rest of a row still scrolls the page.
      const scrolled = () => page.locator('[data-drop-section="candidate"]').evaluate(section => {
        let element: Element | null = section;
        let total = 0;
        while (element) { total += element.scrollTop; element = element.parentElement; }
        return total;
      });
      const before = await scrolled();
      const row = await point(page, '[data-app-row="okcupid"] h3');
      expect(row.y).toBeGreaterThan(250);
      expect(row.y).toBeLessThan(844);
      await finger("touchStart", row.x, row.y);
      for (let step = 1; step <= 10; step++) await finger("touchMove", row.x, row.y - 20 * step);
      await lift();
      await expect.poll(scrolled).toBeGreaterThan(before);
      expect(await preview.count()).toBe(0);
      expect(commands).toHaveLength(1);
    } finally { await context.close(); }
  }, 60_000);

  it("removes an app with confirmation and restores it with Undo", async () => {
    const { page, context, commands } = await open();
    try {
      const edit = page.getByRole("button", { name: "Edit Feeld" });
      await edit.click();
      await page.getByRole("dialog").getByRole("button", { name: "Remove app" }).click();
      await page.getByRole("alertdialog", { name: "Remove Feeld?" }).getByRole("button", { name: "Remove app" }).click();
      await edit.waitFor({ state: "hidden", timeout: WAIT.timeout });
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await edit.waitFor({ state: "visible", timeout: WAIT.timeout });
      expect(commands.map(({ action, input }) => [action, input])).toEqual([
        ["app-remove", { app: "feeld" }], ["app-restore", { app: "feeld" }],
      ]);
    } finally { await context.close(); }
  }, 60_000);

  it("keeps each section as one readable column at 390px", async () => {
    const { page, context } = await open(390, 844);
    try {
      const section = page.locator('[data-drop-section="in-use"]');
      const rows = section.locator("[data-app-row]");
      const sectionBox = await section.boundingBox();
      const first = await rows.nth(0).boundingBox();
      const second = await rows.nth(1).boundingBox();
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(sectionBox).not.toBeNull();
      expect(second!.y).toBeGreaterThan(first!.y + first!.height - 1);
      expect(first!.width).toBeGreaterThan(sectionBox!.width - 40);
      if (SHOTS) await page.screenshot({ path: join(SHOTS, "phone-390.png"), fullPage: true });
    } finally { await context.close(); }
  }, 60_000);
});
