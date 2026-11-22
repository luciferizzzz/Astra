import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron, type ElectronApplication } from "playwright";

/**
 * Single-instance regression for the `userData` bug (12 Nov 2026).
 *
 * The lock is scoped to a `userData` directory, so every launch here gets an
 * explicit temporary profile. That keeps the developer's own dev process —
 * which lives in the default profile — out of the test entirely.
 *
 * `npm run test:e2e` builds first, so these run against `out/`, the same bundles
 * a packaged install ships.
 */

const APP_ROOT = process.cwd();

function profileArg(directory: string): string {
  return `--user-data-dir=${directory}`;
}

async function removeProfile(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true });
}

test("a second launch on the same userData exits itself and leaves the first alone", async () => {
  const userDataDir = await mkdtemp(join(tmpdir(), "astra-single-instance-"));
  let incumbent: ElectronApplication | undefined;

  try {
    incumbent = await electron.launch({ args: [APP_ROOT, profileArg(userDataDir)] });
    const page = await incumbent.firstWindow();
    await expect(page.getByRole("heading", { name: "Astra" })).toBeVisible();

    // Raw spawn, not `electron.launch`: Playwright waits for a ready signal
    // that a correctly rejected second instance never sends.
    const env = { ...process.env };
    delete env["ELECTRON_RUN_AS_NODE"];
    const second = spawn(
      incumbent.process().spawnfile,
      [APP_ROOT, profileArg(userDataDir)],
      { env, stdio: "ignore" },
    );

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        second.kill();
        reject(new Error("second instance stayed alive instead of exiting"));
      }, 30_000);
      second.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      second.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    expect(exitCode).toBe(0);
    // The incumbent was neither replaced nor disturbed.
    expect(incumbent.windows()).toHaveLength(1);
    await expect(page.getByTestId("bridge-status")).toHaveText("connected");
  } finally {
    await incumbent?.close();
    await removeProfile(userDataDir);
  }
});

test("a different userData may run its own instance", async () => {
  const firstDir = await mkdtemp(join(tmpdir(), "astra-instance-a-"));
  const secondDir = await mkdtemp(join(tmpdir(), "astra-instance-b-"));
  let first: ElectronApplication | undefined;
  let second: ElectronApplication | undefined;

  try {
    first = await electron.launch({ args: [APP_ROOT, profileArg(firstDir)] });
    second = await electron.launch({ args: [APP_ROOT, profileArg(secondDir)] });

    await expect((await second.firstWindow()).getByRole("heading", { name: "Astra" })).toBeVisible();
    expect(second.process().pid).not.toBe(first.process().pid);
  } finally {
    await second?.close();
    await first?.close();
    await removeProfile(secondDir);
    await removeProfile(firstDir);
  }
});
