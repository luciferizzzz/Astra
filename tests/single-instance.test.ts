import { describe, expect, it } from "vitest";
import { instanceRole, secondInstanceAction } from "../src/main/single-instance";

/**
 * The lock decision is a process-level contract: getting it backwards would
 * either let two processes share `userData` or shut Astra down on every launch.
 * Both decisions are pure values here so no Electron process is needed.
 */

describe("instanceRole", () => {
  it("keeps the process that obtained the lock", () => {
    expect(instanceRole(true)).toBe("primary");
  });

  it("sends a process that lost the lock to the exit path", () => {
    expect(instanceRole(false)).toBe("secondary");
  });
});

describe("secondInstanceAction", () => {
  it("focuses the incumbent when the window is already visible", () => {
    expect(secondInstanceAction({ present: true, minimized: false, destroyed: false })).toBe(
      "focus",
    );
  });

  it("restores before focusing a minimized window", () => {
    expect(secondInstanceAction({ present: true, minimized: true, destroyed: false })).toBe(
      "restore-and-focus",
    );
  });

  it("ignores the launch when no window is present", () => {
    expect(secondInstanceAction({ present: false, minimized: false, destroyed: false })).toBe(
      "ignore",
    );
  });

  it("ignores the launch when the incumbent window was destroyed", () => {
    expect(secondInstanceAction({ present: true, minimized: true, destroyed: true })).toBe(
      "ignore",
    );
  });
});
