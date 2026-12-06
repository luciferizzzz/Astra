import { expect, test } from "@playwright/test";
import { _electron as electron, type ElectronApplication, type Page } from "playwright";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Phase 2.5 S4: multi-select (`Shift`+click, marquee) and the breadcrumb.
 *
 * The fixture keeps the selected elements as leaf blocks, so the marquee's
 * "deepest element wins" rule is visible in the assertions: dragging over the
 * row selects `#one` and `#two`, not the `#row` wrapper that contains them.
 *
 * The breadcrumb is read from the same `CanvasSelectionPayload.path` the
 * inspector shows. The primary (last) member drives the chrome label, the
 * breadcrumb, and any single-selection consumer.
 */

const APP_ROOT = process.cwd();
const OUTLINE_ID = "__astra_selection_outline";

let app: ElectronApplication;
let page: Page;
let fixtureRoot: string;

function writeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "astra-s4-"));
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "index.html"),
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>S4 fixture</title>
  <style>
    body { margin: 0; padding: 20px; font: 16px/1.4 system-ui, sans-serif; }
    #row { display: flex; gap: 20px; }
    .box { width: 100px; height: 60px; padding: 8px; background: #eef; }
    #three { width: 100px; height: 60px; padding: 8px; margin-top: 200px; background: #efe; }
  </style>
</head>
<body>
  <div id="row">
    <div id="one" class="box">one</div>
    <div id="two" class="box">two</div>
  </div>
  <div id="three">three</div>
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

async function clickCanvas(
  target: { x: number; y: number },
  modifiers: Array<"shift"> = [],
): Promise<void> {
  const id = await waitForCanvas();
  await app.evaluate(
    async ({ webContents }, args) => {
      const contents = webContents.fromId(args.id);
      if (!contents) throw new Error("the canvas renderer vanished");
      contents.focus();
      contents.sendInputEvent({
        type: "mouseDown",
        x: args.x,
        y: args.y,
        button: "left",
        clickCount: 1,
        modifiers: args.modifiers,
      });
      contents.sendInputEvent({
        type: "mouseUp",
        x: args.x,
        y: args.y,
        button: "left",
        clickCount: 1,
        modifiers: args.modifiers,
      });
    },
    { id, ...target, modifiers },
  );
  await page.waitForTimeout(120);
}

/** A left-button drag with real Chromium input events, not synthetic ones. */
async function dragMarquee(
  start: { x: number; y: number },
  end: { x: number; y: number },
): Promise<void> {
  const id = await waitForCanvas();
  await app.evaluate(
    async ({ webContents }, args) => {
      const contents = webContents.fromId(args.id);
      if (!contents) throw new Error("the canvas renderer vanished");
      contents.focus();
      contents.sendInputEvent({ type: "mouseDown", x: args.start.x, y: args.start.y, button: "left", clickCount: 1 });
      await new Promise((resolve) => setTimeout(resolve, 40));
      contents.sendInputEvent({
        type: "mouseMove",
        x: Math.round((args.start.x + args.end.x) / 2),
        y: Math.round((args.start.y + args.end.y) / 2),
        button: "left",
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      contents.sendInputEvent({ type: "mouseMove", x: args.end.x, y: args.end.y, button: "left" });
      await new Promise((resolve) => setTimeout(resolve, 40));
      contents.sendInputEvent({ type: "mouseUp", x: args.end.x, y: args.end.y, button: "left", clickCount: 1 });
    },
    { id, start, end },
  );
  await page.waitForTimeout(200);
}

/** Clears the selection through the background-click path. */
async function clearSelection(): Promise<void> {
  await clickCanvas({ x: 2, y: 2 });
  await expect(page.getByTestId("canvas-selected")).toHaveCount(0);
}

async function breadcrumbText(): Promise<string> {
  return (await page.getByTestId("canvas-breadcrumb").textContent()) ?? "";
}

async function readOutlines(): Promise<
  Array<{ id: string; label: string | null; marker: boolean }>
> {
  return canvasEvaluate(`
    (function () {
      var marks = document.querySelectorAll('[data-astra-overlay="selection"]');
      var result = [];
      for (var i = 0; i < marks.length; i += 1) {
        var mark = marks[i];
        result.push({
          id: mark.id,
          label: mark.textContent,
          marker: mark.querySelector('span') !== null
        });
      }
      return result;
    })()
  `);
}

async function unionOf(ids: string[]): Promise<{
  left: number;
  top: number;
  right: number;
  bottom: number;
}> {
  return canvasEvaluate(`
    (function () {
      var ids = ${JSON.stringify(ids)};
      var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (var i = 0; i < ids.length; i += 1) {
        var el = document.getElementById(ids[i]);
        if (!el) throw new Error("no element #" + ids[i]);
        var box = el.getBoundingClientRect();
        left = Math.min(left, box.left);
        top = Math.min(top, box.top);
        right = Math.max(right, box.right);
        bottom = Math.max(bottom, box.bottom);
      }
      return { left: left, top: top, right: right, bottom: bottom };
    })()
  `);
}

test("Shift+click extends the selection and the breadcrumb follows the primary", async () => {
  await clearSelection();

  await clickCanvas(await centerOf("one"));
  await expect(page.getByTestId("canvas-selected")).toHaveText("div#one");
  expect((await readOutlines()).length).toBe(1);
  expect(await breadcrumbText()).toContain("body");
  expect(await breadcrumbText()).toContain("div#row");
  expect(await breadcrumbText()).toContain("div#one");
  await expect(page.getByTestId("canvas-selection-count")).toHaveCount(0);

  await clickCanvas(await centerOf("two"), ["shift"]);

  // The newly clicked member becomes primary; both remain selected.
  await expect(page.getByTestId("canvas-selected")).toHaveText("div#two");
  await expect(page.getByTestId("canvas-selection-count")).toHaveText("2 selected");
  expect(await breadcrumbText()).toContain("div#two");
  const outlines = await readOutlines();
  expect(outlines).toHaveLength(2);
  expect(outlines.map((outline) => outline.label).sort()).toEqual(["div#one", "div#two"]);
  // Exactly one outline carries the canonical id and a label.
  expect(outlines.filter((outline) => outline.id === OUTLINE_ID)).toHaveLength(1);
  expect(outlines.every((outline) => outline.marker)).toBe(true);

  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByTestId("inspector-selection-count")).toHaveText("2 elements");
  await expect(inspector).toContainText("div#one");
  await expect(inspector).toContainText("div#two");
});

test("Shift+click on an already-selected element removes it", async () => {
  // Previous test left #one and #two selected.
  await clickCanvas(await centerOf("one"), ["shift"]);

  await expect(page.getByTestId("canvas-selected")).toHaveText("div#two");
  await expect(page.getByTestId("canvas-selection-count")).toHaveCount(0);
  const outlines = await readOutlines();
  expect(outlines).toHaveLength(1);
  expect(outlines[0]?.label).toBe("div#two");
  expect(await breadcrumbText()).toContain("div#two");
  expect(await breadcrumbText()).not.toContain("div#one");
});

test("a plain click replaces a multi-selection", async () => {
  // Rebuild a two-element set, then click a third element without Shift.
  await clickCanvas(await centerOf("one"), ["shift"]);
  await expect(page.getByTestId("canvas-selection-count")).toHaveText("2 selected");

  await clickCanvas(await centerOf("three"));
  await expect(page.getByTestId("canvas-selected")).toHaveText("div#three");
  await expect(page.getByTestId("canvas-selection-count")).toHaveCount(0);
  const outlines = await readOutlines();
  expect(outlines).toHaveLength(1);
  expect(outlines[0]?.label).toBe("div#three");
  expect(await breadcrumbText()).toContain("body");
  expect(await breadcrumbText()).toContain("div#three");
});

test("marquee selects both boxes and the release click does not replace them", async () => {
  await clearSelection();

  const row = await unionOf(["one", "two"]);
  await dragMarquee(
    { x: Math.floor(row.left - 8), y: Math.floor(row.top - 8) },
    { x: Math.ceil(row.right + 8), y: Math.ceil(row.bottom + 8) },
  );

  // The click Chromium emits after the drag lands on the background; if the
  // gesture's tail were not suppressed it would clear this selection.
  await expect(page.getByTestId("canvas-selection-count")).toHaveText("2 selected");
  await expect(page.getByTestId("canvas-selected")).toHaveText("div#two");

  const outlines = await readOutlines();
  expect(outlines).toHaveLength(2);
  expect(outlines.map((outline) => outline.label).sort()).toEqual(["div#one", "div#two"]);
  expect(outlines.filter((outline) => outline.id === OUTLINE_ID)).toHaveLength(1);

  // The breadcrumb is the primary member's path and includes the wrapper the
  // marquee deliberately did not select.
  const breadcrumb = await breadcrumbText();
  expect(breadcrumb).toContain("body");
  expect(breadcrumb).toContain("div#row");
  expect(breadcrumb).toContain("div#two");

  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("2 elements");
});

test("a single selection's breadcrumb is exactly the payload path", async () => {
  await clearSelection();
  await clickCanvas(await centerOf("three"));

  const breadcrumb = await breadcrumbText();
  expect(breadcrumb).toContain("body");
  expect(breadcrumb).toContain("div#three");
  expect(breadcrumb).not.toContain("div#row");

  // The inspector's Path row is the same array, so both must agree.
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector).toContainText("body > div#three");
});
