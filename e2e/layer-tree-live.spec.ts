import { expect, test } from "@playwright/test";
import { _electron as electron, type ElectronApplication, type Page } from "playwright";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Phase 2.5 S5: the layer tree follows the live preview DOM.
 *
 * The test never presses the panel's Refresh button. It renames an existing
 * element, inserts a new one and removes a third, and reads the tree's node
 * titles — each node's title is exactly the selector a click would produce, so
 * a tree that updates with a wrong selector would fail this spec.
 *
 * The signal path is: preview preload observes a mutation → sends the
 * payload-free `astra:canvas:dom-changed` → main walks the DOM and pushes the
 * snapshot on `astra:canvas:tree` → the store renders it.
 */

const APP_ROOT = process.cwd();

let app: ElectronApplication;
let page: Page;
let fixtureRoot: string;

function writeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "astra-s5-"));
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "index.html"),
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>S5 fixture</title>
</head>
<body>
  <div id="row">
    <div id="one">one</div>
    <div id="two">two</div>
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

test("a DOM mutation updates the layer tree without pressing Refresh", async () => {
  // The panel is only rendered while its section is active; the store is already
  // subscribed from the canvas mount, so the first snapshot is not tied to this
  // click. Refresh is deliberately never clicked.
  await page.getByRole("tab", { name: "Components" }).click();

  await expect(page.getByTitle("html > body:nth-of-type(1)")).toBeVisible();
  await expect(page.getByTitle("div#one")).toBeVisible();
  await expect(page.getByTitle("div#three")).toBeVisible();

  // 1. Rename: the selector itself changes, so this can only pass if the main
  // process re-read the page.
  await canvasEvaluate(`document.getElementById("one").id = "renamed"; true`);
  await expect(page.getByTitle("div#renamed")).toBeVisible();
  await expect(page.getByTitle("div#one")).toHaveCount(0);

  // 2. Insert: a node that did not exist when the panel opened.
  await canvasEvaluate(`
    (function () {
      var element = document.createElement("div");
      element.id = "added";
      document.body.appendChild(element);
      return true;
    })()
  `);
  await expect(page.getByTitle("div#added")).toBeVisible();

  // 3. Remove: the stale layer must disappear.
  await canvasEvaluate(`document.getElementById("three").remove(); true`);
  await expect(page.getByTitle("div#three")).toHaveCount(0);

  // The tree is still a working selection surface after the change: clicking
  // the renamed node selects the element the live selector points at.
  await page.getByTitle("div#renamed").click();
  await expect(page.getByTestId("canvas-selected")).toHaveText("div#renamed");
});
