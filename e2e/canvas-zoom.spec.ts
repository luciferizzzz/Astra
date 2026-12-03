import { expect, test } from "@playwright/test";
import { _electron as electron, type ElectronApplication, type Page } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Phase 2.5 S3: zoom & pan.
 *
 * Contract (21 Nov 2026): zoom is a *render scale* of the preview, pan is
 * *document scroll*. Neither may touch the project's files, and neither may
 * reload the document or lose the selection.
 *
 * S3-1: Zoom In raises the main-process factor and the toolbar label, and the
 *       preview lays out in fewer CSS pixels (a render scale, not a transform).
 * S3-2: Zoom Out walks the ladder down to 50% and stops there.
 * S3-3: the percentage button resets to actual size.
 * S3-4: zoom survives a layout change without a reload (same renderer, same
 *       document, same scroll).
 * S3-5: clicking still selects the right element while zoomed.
 * S3-6: a middle-button drag pans the document; the source file is unchanged.
 * S3-7: a plain wheel scrolls (pan); a ctrl+wheel does not change Astra's zoom.
 */

const APP_ROOT = process.cwd();
const OUTLINE_ID = "__astra_selection_outline";

interface CanvasFacts {
  url: string | null;
  visible: boolean;
  bounds: { x: number; y: number; width: number; height: number } | null;
  webContentsId: number | null;
  zoom: number;
}

let app: ElectronApplication;
let page: Page;
let fixtureRoot: string;
let fixtureFile: string;
let sourceBefore: string;

function writeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "astra-s3-"));
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "index.html"),
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>S3 fixture</title>
  <style>
    body { margin: 0; font: 16px/1.4 system-ui, sans-serif; }
    #alpha { height: 180px; padding: 12px; background: #fee; }
    #spacer { height: 1800px; background: linear-gradient(#fafafa, #ddd); }
    #beta { height: 200px; padding: 12px; background: #efe; }
  </style>
</head>
<body>
  <section id="alpha">alpha</section>
  <div id="spacer"></div>
  <section id="beta">beta</section>
</body>
</html>
`,
    "utf8",
  );
  return root;
}

test.beforeAll(async () => {
  fixtureRoot = writeFixture();
  fixtureFile = join(fixtureRoot, "index.html");
  sourceBefore = readFileSync(fixtureFile, "utf8");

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
  await expect(page.getByTestId("canvas-mode")).toHaveText("edit");
});

test.afterAll(async () => {
  await app?.close();
  rmSync(fixtureRoot, { recursive: true, force: true });
});

async function canvasFacts(): Promise<CanvasFacts> {
  return app.evaluate(() => {
    const scope = globalThis as { __astraCanvas?: () => CanvasFacts };
    if (!scope.__astraCanvas) throw new Error("the canvas test seam is not installed");
    return scope.__astraCanvas();
  });
}

/** Waits until the preview renderer has a document, then evaluates in it. */
async function canvasEvaluate<T>(script: string): Promise<T> {
  const { webContentsId } = await canvasFacts();
  if (webContentsId === null) throw new Error("the canvas never created a renderer");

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
    { id: webContentsId, script: script.trim() },
  ) as Promise<T>;
}

async function waitForCanvas(): Promise<void> {
  await expect
    .poll(
      async () => {
        const facts = await canvasFacts();
        return facts.visible && facts.webContentsId !== null && (facts.url ?? "") !== "";
      },
      { timeout: 15_000 },
    )
    .toBe(true);
}

async function zoomOf(): Promise<number> {
  return (await canvasFacts()).zoom;
}

async function label(): Promise<string> {
  return (await page.getByTestId("canvas-zoom").textContent())?.trim() ?? "";
}

/** CSS-pixel point of an element, as the preview's layout reports it. */
async function centerOf(id: string): Promise<{ x: number; y: number }> {
  return canvasEvaluate<{ x: number; y: number }>(`
    (function () {
      var element = document.getElementById(${JSON.stringify(id)});
      if (!element) throw new Error("no element #" + ${JSON.stringify(id)});
      var box = element.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()
  `);
}

/**
 * Clicks where the user *sees* the element.
 *
 * `sendInputEvent` speaks device-independent pixels at the view's origin, while
 * `getBoundingClientRect` speaks CSS pixels. Page zoom changes the exchange
 * rate, so a click test that skipped this conversion would prove nothing about
 * zoomed hit-testing.
 */
async function clickCssPoint(point: { x: number; y: number }, zoom: number): Promise<void> {
  const { webContentsId } = await canvasFacts();
  if (webContentsId === null) throw new Error("the canvas never created a renderer");
  await app.evaluate(
    async ({ webContents }, args) => {
      const contents = webContents.fromId(args.id);
      if (!contents) throw new Error("the canvas renderer vanished");
      contents.focus();
      const x = Math.round(args.x * args.zoom);
      const y = Math.round(args.y * args.zoom);
      contents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      contents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    },
    { id: webContentsId, ...point, zoom },
  );
  await page.waitForTimeout(150);
}

async function middleDrag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  const { webContentsId } = await canvasFacts();
  if (webContentsId === null) throw new Error("the canvas never created a renderer");
  await app.evaluate(
    async ({ webContents }, args) => {
      const contents = webContents.fromId(args.id);
      if (!contents) throw new Error("the canvas renderer vanished");
      contents.focus();
      contents.sendInputEvent({ type: "mouseDown", x: args.from.x, y: args.from.y, button: "middle", clickCount: 1 });
      await new Promise((resolve) => setTimeout(resolve, 40));
      contents.sendInputEvent({ type: "mouseMove", x: args.to.x, y: args.to.y, button: "middle" });
      await new Promise((resolve) => setTimeout(resolve, 40));
      contents.sendInputEvent({ type: "mouseUp", x: args.to.x, y: args.to.y, button: "middle", clickCount: 1 });
    },
    { id: webContentsId, from, to },
  );
  await page.waitForTimeout(150);
}

async function wheel(deltaY: number, modifiers: string[] = []): Promise<void> {
  const { webContentsId } = await canvasFacts();
  if (webContentsId === null) throw new Error("the canvas never created a renderer");
  await app.evaluate(
    async ({ webContents }, args) => {
      const contents = webContents.fromId(args.id);
      if (!contents) throw new Error("the canvas renderer vanished");
      contents.focus();
      contents.sendInputEvent({
        type: "mouseWheel",
        x: 200,
        y: 200,
        deltaX: 0,
        // Electron's wheel delta points against the scroll direction: a
        // negative deltaY scrolls the document down, the same input a user
        // produces with a downward flick.
        deltaY: -args.deltaY,
        wheelTicksY: -args.deltaY / 120,
        modifiers: args.modifiers as Array<"control">,
        canScroll: true,
      });
    },
    { id: webContentsId, deltaY, modifiers },
  );
  await page.waitForTimeout(200);
}

async function scrollY(): Promise<number> {
  return canvasEvaluate<number>("window.scrollY");
}

async function resetZoom(): Promise<void> {
  await page.getByTestId("canvas-zoom").click();
  await expect.poll(zoomOf, { timeout: 5000 }).toBe(1);
}

test("S3-1: Zoom In raises the render scale and shrinks the CSS viewport", async () => {
  await waitForCanvas();
  await resetZoom();
  const widthBefore = await canvasEvaluate<number>("window.innerWidth");

  await page.getByRole("button", { name: "Zoom in" }).click();

  await expect.poll(label, { timeout: 5000 }).toBe("110%");
  await expect.poll(zoomOf, { timeout: 5000 }).toBe(1.1);

  // Page zoom, not a CSS transform: the layout viewport really has fewer CSS
  // pixels to work with. A transform would leave `innerWidth` alone.
  const widthAfter = await canvasEvaluate<number>("window.innerWidth");
  expect(widthAfter).toBeLessThan(widthBefore);
  expect(Math.round(widthBefore / widthAfter * 100) / 100).toBeCloseTo(1.1, 1);
});

test("S3-2: Zoom Out walks down to 50% and stops", async () => {
  await resetZoom();
  const out = page.getByRole("button", { name: "Zoom out" });

  for (let step = 0; step < 10; step += 1) {
    if (await out.isDisabled()) break;
    await out.click();
  }

  await expect.poll(label, { timeout: 5000 }).toBe("50%");
  await expect.poll(zoomOf, { timeout: 5000 }).toBe(0.5);
  await expect(out).toBeDisabled();
});

test("S3-3: the percentage button resets to actual size", async () => {
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(label, { timeout: 5000 }).not.toBe("100%");

  await page.getByTestId("canvas-zoom").click();

  await expect.poll(label, { timeout: 5000 }).toBe("100%");
  await expect.poll(zoomOf, { timeout: 5000 }).toBe(1);
});

test("S3-4: zoom survives a layout change without reloading the document", async () => {
  await resetZoom();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(zoomOf, { timeout: 5000 }).toBe(1.25);

  await canvasEvaluate("window.scrollTo(0, 600)");
  const before = await canvasFacts();
  const scrollBefore = await scrollY();

  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1000, 720);
  });

  await expect
    .poll(async () => (await canvasFacts()).bounds?.width ?? 0, { timeout: 10_000 })
    .not.toBe(before.bounds?.width ?? -1);

  const after = await canvasFacts();
  expect(after.webContentsId).toBe(before.webContentsId);
  expect(after.url).toBe(before.url);
  expect(after.zoom).toBe(1.25);
  expect(after.visible).toBe(true);
  // The same document, so the scroll position survived the resize. Chrome may
  // clamp it if the new viewport is shorter; it must not jump back to the top.
  expect(await scrollY()).toBeGreaterThan(0);
  expect(await scrollY()).toBeLessThanOrEqual(scrollBefore + 1);

  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1280, 800);
  });
  await page.waitForTimeout(200);
});

test("S3-5: clicking selects the right element while zoomed", async () => {
  await resetZoom();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(zoomOf, { timeout: 5000 }).toBe(1.25);

  await canvasEvaluate("window.scrollTo(0, 0)");
  await page.waitForTimeout(100);

  await clickCssPoint(await centerOf("alpha"), 1.25);

  await expect(page.getByTestId("canvas-selected")).toHaveText("section#alpha", { timeout: 5000 });
  const outline = await canvasEvaluate<{ label: string | null; box: { x: number; y: number; width: number; height: number } | null }>(`
    (function () {
      var box = document.getElementById(${JSON.stringify(OUTLINE_ID)});
      if (!box) return { label: null, box: null };
      var rect = box.getBoundingClientRect();
      return { label: box.textContent, box: { x: rect.left, y: rect.top, width: rect.width, height: rect.height } };
    })()
  `);
  expect(outline.label).toBe("section#alpha");
  expect(outline.box).not.toBeNull();
});

test("S3-6: middle-drag pans the document and leaves the source alone", async () => {
  await resetZoom();
  await canvasEvaluate("window.scrollTo(0, 0)");
  await page.waitForTimeout(100);
  expect(await scrollY()).toBe(0);

  await middleDrag({ x: 400, y: 500 }, { x: 400, y: 200 });

  await expect.poll(scrollY, { timeout: 5000 }).toBeGreaterThan(200);
  // Pan is a view gesture, not a selection: the middle button must not change
  // what the inspector shows.
  await expect(page.getByTestId("canvas-selected")).toHaveText("section#alpha");

  expect(readFileSync(fixtureFile, "utf8")).toBe(sourceBefore);
});

test("S3-7: plain wheel scrolls, ctrl+wheel does not change Astra's zoom", async () => {
  await resetZoom();
  await canvasEvaluate("window.scrollTo(0, 0)");
  await page.waitForTimeout(100);

  await wheel(400);
  await expect.poll(scrollY, { timeout: 5000 }).toBeGreaterThan(100);

  const scrollAfterWheel = await scrollY();
  await wheel(-120, ["control"]);
  await page.waitForTimeout(200);

  // Ctrl+wheel would otherwise be Chromium's own zoom, which the toolbar cannot
  // see. The preview cancels it; the canvas stays at actual size.
  expect(await zoomOf()).toBe(1);
  expect(await label()).toBe("100%");
  expect(await scrollY()).toBe(scrollAfterWheel);
  expect(readFileSync(fixtureFile, "utf8")).toBe(sourceBefore);
});
