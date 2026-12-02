import { expect, test } from "@playwright/test";
import { _electron as electron, type ElectronApplication, type Page } from "playwright";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Phase 2.5 S2: hover highlight, separate from the selection outline.
 *
 * S2-1: in edit mode, hovering an element paints a dashed box around it, with
 *       no label and no effect on the selection.
 * S2-2: moving the pointer moves the single hover box; it never stacks.
 * S2-3: clicking keeps the selection outline and the hover box as two
 *       independent elements.
 * S2-4: preview mode hides hover and does not paint a new one.
 * S2-5: returning to edit mode restores hover.
 */

const APP_ROOT = process.cwd();
const HOVER_ID = "__astra_hover_outline";
const SELECTION_ID = "__astra_selection_outline";

let app: ElectronApplication;
let page: Page;
let fixtureRoot: string;

function writeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "astra-s2-"));
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "index.html"),
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>S2 fixture</title>
  <style>
    body { margin: 0; font: 16px/1.4 system-ui, sans-serif; }
    #spacer { height: 900px; background: #fafafa; }
    #alpha { display: block; height: 160px; padding: 12px; background: #fee; }
    #beta { display: block; height: 180px; padding: 12px; background: #efe; }
  </style>
</head>
<body>
  <div id="spacer"></div>
  <section id="alpha">alpha</section>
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

async function canvasId(): Promise<number> {
  return app.evaluate(async () => {
    const scope = globalThis as {
      __astraCanvas?: () => { webContentsId: number | null };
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
  const id = await canvasId();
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

type Box = { x: number; y: number; width: number; height: number };

async function moveTo(id: string): Promise<void> {
  const contentsId = await canvasId();
  await canvasEvaluate(`
    (function () {
      var element = document.getElementById(${JSON.stringify(id)});
      if (!element) throw new Error("no element #" + ${JSON.stringify(id)});
      element.scrollIntoView({ block: "center", behavior: "instant" });
      return true;
    })()
  `);
  // The hover box hides on scroll. Let a scroll event queued by
  // `scrollIntoView` fire *before* the pointer moves, otherwise it can land
  // after the mousemove and erase the box that was just painted.
  await page.waitForTimeout(80);
  const point = await canvasEvaluate<{ x: number; y: number }>(`
    (function () {
      var element = document.getElementById(${JSON.stringify(id)});
      var box = element.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    })()
  `);
  // Chromium can coalesce a mousemove that repeats the current pointer
  // position, which leaves hover in whatever state the previous mode left it
  // (S2-4 parks the pointer on `beta`, so S2-5 used to re-send the same point).
  // Nudge first to guarantee the target move is a real position change.
  const sendMove = async (x: number, y: number): Promise<void> => {
    await app.evaluate(
      async ({ webContents }, args) => {
        const contents = webContents.fromId(args.id);
        if (!contents) throw new Error("the canvas renderer vanished");
        contents.focus();
        contents.sendInputEvent({ type: "mouseMove", x: args.x, y: args.y });
      },
      { id: contentsId, x, y },
    );
  };
  await sendMove(point.x + 3, point.y + 3);
  await page.waitForTimeout(40);
  await sendMove(point.x, point.y);
  await page.waitForTimeout(120);
}

async function clickAtCenter(id: string): Promise<void> {
  const contentsId = await canvasId();
  const point = await canvasEvaluate<{ x: number; y: number }>(`
    (function () {
      var element = document.getElementById(${JSON.stringify(id)});
      var box = element.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    })()
  `);
  await app.evaluate(
    async ({ webContents }, args) => {
      const contents = webContents.fromId(args.id);
      if (!contents) throw new Error("the canvas renderer vanished");
      contents.focus();
      contents.sendInputEvent({ type: "mouseDown", x: args.x, y: args.y, button: "left", clickCount: 1 });
      contents.sendInputEvent({ type: "mouseUp", x: args.x, y: args.y, button: "left", clickCount: 1 });
    },
    { id: contentsId, ...point },
  );
  await page.waitForTimeout(120);
}

async function readBox(id: string): Promise<Box | null> {
  return canvasEvaluate<Box | null>(`
    (function () {
      var element = document.getElementById(${JSON.stringify(id)});
      if (!element) return null;
      var rect = element.getBoundingClientRect();
      return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    })()
  `);
}

/** State of the two injected overlays: their count and the hover box's facts. */
async function readOverlays(): Promise<{
  hoverCount: number;
  selectionCount: number;
  hoverLabel: string | null;
  hoverPointerEvents: string | null;
  hoverBox: Box | null;
  selectionLabel: string | null;
}> {
  return canvasEvaluate(`
    (function () {
      var hoverMarks = document.querySelectorAll('[data-astra-overlay="hover"]');
      var selectionMarks = document.querySelectorAll('[data-astra-overlay="selection"]');
      var hover = document.getElementById(${JSON.stringify(HOVER_ID)});
      var selection = document.getElementById(${JSON.stringify(SELECTION_ID)});
      var rect = hover ? hover.getBoundingClientRect() : null;
      return {
        hoverCount: hoverMarks.length,
        selectionCount: selectionMarks.length,
        hoverLabel: hover ? hover.textContent : null,
        hoverPointerEvents: hover ? getComputedStyle(hover).pointerEvents : null,
        hoverBox: rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null,
        selectionLabel: selection ? selection.textContent : null
      };
    })()
  `);
}

function expectSameBox(actual: Box | null, expected: Box | null): void {
  expect(actual).not.toBeNull();
  expect(expected).not.toBeNull();
  if (actual === null || expected === null) return;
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
  // The UI flips first; the preview preload learns the mode through the canvas
  // surface IPC. Give that hop a beat so a pointer move right after this call
  // is not processed while hover is still in its old enabled state.
  await page.waitForTimeout(100);
}

test("S2-1: hovering paints one dashed box around the element under the pointer", async () => {
  await setMode("edit");
  await moveTo("alpha");

  await expect.poll(async () => (await readOverlays()).hoverCount).toBe(1);
  const overlays = await readOverlays();
  expect(overlays.selectionCount).toBe(0);
  expect(overlays.hoverLabel).toBe("");
  expect(overlays.hoverPointerEvents).toBe("none");
  expectSameBox(overlays.hoverBox, await readBox("alpha"));
});

test("S2-2: moving the pointer moves the same single box", async () => {
  await setMode("edit");
  await moveTo("alpha");
  await expect.poll(async () => (await readOverlays()).hoverCount).toBe(1);

  await moveTo("beta");
  await expect
    .poll(async () => {
      const overlays = await readOverlays();
      const beta = await readBox("beta");
      if (overlays.hoverBox === null || beta === null) return false;
      return Math.abs(overlays.hoverBox.y - beta.y) <= 2;
    })
    .toBe(true);

  const overlays = await readOverlays();
  expect(overlays.hoverCount).toBe(1);
  expectSameBox(overlays.hoverBox, await readBox("beta"));
});

test("S2-3: selection and hover stay two independent overlays", async () => {
  await setMode("edit");
  await moveTo("alpha");
  await expect.poll(async () => (await readOverlays()).hoverCount).toBe(1);

  await clickAtCenter("alpha");
  await expect(page.getByTestId("canvas-selected")).toHaveText("section#alpha");

  const overlays = await readOverlays();
  expect(overlays.selectionCount).toBe(1);
  expect(overlays.selectionLabel).toBe("section#alpha");
  expect(overlays.hoverCount).toBe(1);
  // The hover box never carries the selection label.
  expect(overlays.hoverLabel).toBe("");
  expectSameBox(overlays.hoverBox, await readBox("alpha"));
});

test("S2-4: preview mode hides hover and does not paint a new one", async () => {
  await setMode("preview");
  await expect.poll(async () => (await readOverlays()).hoverCount).toBe(0);

  await moveTo("beta");
  await page.waitForTimeout(150);
  expect((await readOverlays()).hoverCount).toBe(0);
});

test("S2-5: returning to edit restores hover", async () => {
  await setMode("edit");
  await moveTo("beta");

  // Poll for the box itself, not just its presence: the mode push to the
  // preview preload and the pointer move are independent asynchronous hops.
  await expect
    .poll(async () => {
      const overlays = await readOverlays();
      const beta = await readBox("beta");
      if (overlays.hoverBox === null || beta === null) return false;
      return (
        Math.abs(overlays.hoverBox.x - beta.x) <= 2 &&
        Math.abs(overlays.hoverBox.y - beta.y) <= 2
      );
    })
    .toBe(true);
  expect((await readOverlays()).hoverCount).toBe(1);
});
