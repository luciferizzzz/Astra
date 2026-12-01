import { expect, test } from "@playwright/test";
import { _electron as electron, type ElectronApplication, type Page } from "playwright";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Phase 2.5 S1: real edit/preview mode + anchor-selection fix.
 *
 * K1: Ctrl+P toggles mode and the preview behaviour changes.
 * K2: In edit mode, clicks do not navigate; they still select.
 * K3: Clicking a href="#" anchor after scrolling selects the link itself
 *     (anchor bug) — the structural fix, proven with smooth scroll.
 * K4: In preview mode, docX/docY hit-testing stays correct during scroll and
 *     browsing/navigation is allowed.
 */

const APP_ROOT = process.cwd();
const OUTLINE_ID = "__astra_selection_outline";

let app: ElectronApplication;
let page: Page;
let fixtureRoot: string;

function writeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "astra-s1-"));
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "index.html"),
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>S1 fixture</title>
  <style>
    html { scroll-behavior: smooth; }
    body { margin: 0; font: 16px/1.4 system-ui, sans-serif; }
    #spacer { height: 1400px; background: linear-gradient(#fafafa, #ddd); }
    #anchor { display: block; padding: 12px; background: #fee; }
    #target { height: 200px; background: #efe; }
    #plain { padding: 12px; background: #eef; }
  </style>
</head>
<body>
  <div id="target">top target</div>
  <div id="spacer"></div>
  <a id="anchor" href="#">Watch Video</a>
  <p id="plain">plain text</p>
</body>
</html>
`,
    "utf8",
  );
  writeFileSync(
    join(root, "other.html"),
    `<!DOCTYPE html><html><body><h1 id="other-title">Other page</h1></body></html>`,
    "utf8",
  );
  return root;
}

test.beforeAll(async () => {
  fixtureRoot = writeFixture();
  app = await electron.launch({
    args: [APP_ROOT],
    env: { ...process.env, ASTRA_E2E: "1" },
  });

  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, fixtureRoot);

  page = await app.firstWindow();
  await page.getByRole("button", { name: "Open a project folder" }).click();
  await expect(page.getByTestId("entry-point")).toHaveText("Entry: index.html");
});

test.afterAll(async () => {
  await app?.close();
  rmSync(fixtureRoot, { recursive: true, force: true });
});

async function waitForCanvas(): Promise<number> {
  return app.evaluate(async () => {
    const scope = globalThis as {
      __astraCanvas?: () => { webContentsId: number | null; url: string | null };
    };
    if (!scope.__astraCanvas) throw new Error("the canvas test seam is not installed");

    for (let attempt = 0; attempt < 200; attempt += 1) {
      const facts = scope.__astraCanvas();
      if (facts.webContentsId !== null) return facts.webContentsId;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("the canvas never created a renderer");
  });
}

async function canvasEvaluate<T>(script: string): Promise<T> {
  const id = await waitForCanvas();
  return app.evaluate(
    async ({ webContents }, args) => {
      const contents = webContents.fromId(args.id);
      if (!contents) throw new Error("the canvas renderer vanished");

      for (let attempt = 0; attempt < 200 && contents.isLoading(); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const ready = await contents.executeJavaScript("document.readyState");
        if (ready === "complete") break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return contents.executeJavaScript(args.script) as Promise<never>;
    },
    { id, script: script.trim() },
  ) as Promise<T>;
}

async function centerOf(id: string): Promise<{ x: number; y: number }> {
  return canvasEvaluate<{ x: number; y: number }>(`
    (function () {
      var element = document.getElementById(${JSON.stringify(id)});
      if (!element) throw new Error("no element #" + ${JSON.stringify(id)});
      var box = element.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    })()
  `);
}

async function clickCanvas(target: { x: number; y: number }): Promise<void> {
  const id = await waitForCanvas();
  await app.evaluate(
    async ({ webContents }, args) => {
      const contents = webContents.fromId(args.id);
      if (!contents) throw new Error("the canvas renderer vanished");
      contents.focus();
      contents.sendInputEvent({ type: "mouseDown", x: args.x, y: args.y, button: "left", clickCount: 1 });
      contents.sendInputEvent({ type: "mouseUp", x: args.x, y: args.y, button: "left", clickCount: 1 });
    },
    { id, ...target },
  );
}

async function readOutline(): Promise<{
  count: number;
  label: string | null;
  box: { x: number; y: number; width: number; height: number } | null;
} | null> {
  return canvasEvaluate(`
    (function () {
      var marks = document.querySelectorAll('[data-astra-overlay="selection"]');
      var box = document.getElementById(${JSON.stringify(OUTLINE_ID)});
      if (!box) return { count: marks.length, label: null, box: null };
      var rect = box.getBoundingClientRect();
      return {
        count: marks.length,
        label: box.textContent,
        box: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
      };
    })()
  `);
}

async function boxOf(id: string): Promise<{ x: number; y: number; width: number; height: number }> {
  return canvasEvaluate<{ x: number; y: number; width: number; height: number }>(`
    (function () {
      var element = document.getElementById(${JSON.stringify(id)});
      if (!element) throw new Error("no element #" + ${JSON.stringify(id)});
      var rect = element.getBoundingClientRect();
      return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    })()
  `);
}

function expectSameBox(
  actual: { x: number; y: number; width: number; height: number } | null,
  expected: { x: number; y: number; width: number; height: number },
): void {
  expect(actual).not.toBeNull();
  if (actual === null) return;
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(actual.width - expected.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(actual.height - expected.height)).toBeLessThanOrEqual(2);
}

async function setMode(next: "edit" | "preview"): Promise<void> {
  const current = (await page.getByTestId("canvas-mode").textContent())?.trim();
  if (current === next) return;
  await page.getByRole("button", { name: /toggle the preview/i }).click();
  await expect(page.getByTestId("canvas-mode")).toHaveText(next);
}

test("K1: mode toggle changes canvas behaviour (Ctrl+P/menu command path)", async () => {
  await expect(page.getByTestId("canvas-mode")).toHaveText("edit");
  await setMode("preview");
  await expect(page.getByTestId("canvas-mode")).toHaveText("preview");
  await setMode("edit");
  await expect(page.getByTestId("canvas-mode")).toHaveText("edit");
});

test("K2: edit mode prevents anchor navigation and still selects the link", async () => {
  await setMode("edit");
  await canvasEvaluate(`
    location.hash = "";
    document.getElementById("anchor")?.scrollIntoView({ block: "center", behavior: "instant" });
  `);
  await page.waitForTimeout(100);
  const before = await canvasEvaluate<{ hash: string; scrollY: number }>(
    `({ hash: location.hash, scrollY: window.scrollY })`,
  );

  await clickCanvas(await centerOf("anchor"));

  await expect(page.getByTestId("canvas-selected")).toHaveText("a#anchor");
  const after = await canvasEvaluate<{ hash: string; scrollY: number }>(
    `({ hash: location.hash, scrollY: window.scrollY })`,
  );
  expect(after.hash).toBe("");
  expect(after.scrollY).toBe(before.scrollY);
});

test("K3: anchor click after scroll selects the link, not the element above it", async () => {
  await setMode("edit");
  await canvasEvaluate(`
    location.hash = "";
    window.scrollTo({ top: 1200, behavior: "instant" });
  `);
  await page.waitForTimeout(100);

  // Click the anchor while scrolled down. Smooth-scroll behaviour in the page
  // must not move the document and must not mis-hit the element above.
  const point = await centerOf("anchor");
  await clickCanvas(point);
  await page.waitForTimeout(250);

  await expect(page.getByTestId("canvas-selected")).toHaveText("a#anchor");
  const result = await canvasEvaluate<{ hash: string; scrollY: number }>(
    `({ hash: location.hash, scrollY: window.scrollY })`,
  );
  expect(result.hash).toBe("");
  expect(result.scrollY).toBeGreaterThan(900);

  const outline = await readOutline();
  expect(outline?.count).toBe(1);
  expect(outline?.label).toBe("a#anchor");
  expectSameBox(outline?.box ?? null, await boxOf("anchor"));

  // Inspector path/selector come from CanvasSelectionPayload.path
  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("body > a#anchor");
});

test("K4: preview mode allows browsing and docX/docY hit-test stays correct", async () => {
  await setMode("preview");
  await canvasEvaluate(`window.scrollTo({ top: 1200, behavior: "instant" });`);
  await page.waitForTimeout(100);

  // In preview mode clicking the plain element should still select it at the
  // correct document position (docX/docY converted back at hit-test time).
  const point = await centerOf("plain");
  await clickCanvas(point);
  await expect(page.getByTestId("canvas-selected")).toHaveText("p#plain");
  const outline = await readOutline();
  expectSameBox(outline?.box ?? null, await boxOf("plain"));

  // Navigation is allowed in preview mode. Navigate by clicking a link we add
  // via JS to avoid changing the fixture's default scroll state.
  await canvasEvaluate(`
    var a = document.createElement('a');
    a.id = 'nav-other';
    a.href = 'other.html';
    a.textContent = 'Go other';
    a.style.position = 'fixed';
    a.style.top = '10px';
    a.style.left = '10px';
    a.style.zIndex = '999999';
    document.body.appendChild(a);
  `);
  await page.waitForTimeout(50);
  await clickCanvas(await centerOf("nav-other"));

  await expect
    .poll(async () => canvasEvaluate<string>(`location.href`), { timeout: 5000 })
    .toContain("other.html");
});