import { describe, expect, it } from "vitest";
import {
  applyClickSelection,
  applyMarqueeSelection,
  buildSelectionPayload,
  isCanvasRect,
  isSelectionMember,
  MAX_MARQUEE_MEMBERS,
  memberFromHit,
} from "../src/main/canvas-selection";
import type { CanvasSelectionMember, CanvasSelectionPayload } from "../src/shared/ipc";

/**
 * Phase 2.5 S4: the selection set and its two transitions.
 *
 * The set lives in the main process, so its rules are pure and testable without
 * a renderer: a plain click/box replaces, `Shift` extends or toggles, and the
 * payload's primary fields mirror the last member for single-selection readers.
 */

function member(id: string): CanvasSelectionMember {
  return {
    selector: `div#${id}`,
    tagName: "DIV",
    id,
    className: null,
    rect: { x: 0, y: 0, width: 100, height: 40 },
    path: ["body", `div#${id}`],
  };
}

function hit(id: string): CanvasSelectionPayload {
  return {
    found: true,
    selector: `div#${id}`,
    tagName: "DIV",
    id,
    className: null,
    rect: { x: 0, y: 0, width: 100, height: 40 },
    path: ["body", `div#${id}`],
  };
}

describe("isCanvasRect", () => {
  it("accepts finite boxes with a non-negative size", () => {
    expect(isCanvasRect({ x: 0, y: 10, width: 100, height: 20 })).toBe(true);
  });

  it("accepts a negative origin (element scrolled above/left of the viewport)", () => {
    expect(isCanvasRect({ x: -12, y: -40, width: 100, height: 20 })).toBe(true);
  });

  it("rejects missing, negative-size, and non-finite values", () => {
    expect(isCanvasRect(null)).toBe(false);
    expect(isCanvasRect([])).toBe(false);
    expect(isCanvasRect({ x: 0, y: 0, width: -1, height: 20 })).toBe(false);
    expect(isCanvasRect({ x: 0, y: 0, width: 20, height: -1 })).toBe(false);
    expect(isCanvasRect({ x: 0, y: 0, width: Number.NaN, height: 20 })).toBe(false);
    expect(isCanvasRect({ x: 0, y: 0, width: 10 })).toBe(false);
  });
});

describe("isSelectionMember", () => {
  it("accepts a well-formed member", () => {
    expect(isSelectionMember(member("a"))).toBe(true);
  });

  it("rejects an empty selector, a malformed path, or a bad rect", () => {
    expect(isSelectionMember({ ...member("a"), selector: "" })).toBe(false);
    expect(isSelectionMember({ ...member("a"), path: ["body", 3] })).toBe(false);
    expect(isSelectionMember({ ...member("a"), rect: { x: 0, y: 0, width: 1 } })).toBe(false);
  });
});

describe("memberFromHit", () => {
  it("returns null for a miss and a clone for a hit", () => {
    expect(memberFromHit(null)).toBeNull();
    expect(memberFromHit({ found: false, reason: "background" })).toBeNull();

    const source = hit("a");
    const copy = memberFromHit(source);
    expect(copy).not.toBeNull();
    expect(copy).toEqual(member("a"));

    // The set must not alias the payload it was built from.
    (source.path as string[]).push("mutated");
    expect(copy?.path).toEqual(["body", "div#a"]);
  });

  it("drops a hit whose selector is empty", () => {
    expect(memberFromHit({ found: true, selector: "", tagName: "DIV" })).toBeNull();
  });
});

describe("applyClickSelection", () => {
  it("replaces the set on a plain click", () => {
    const next = applyClickSelection([member("a"), member("b")], member("c"), false);
    expect(next.map((entry) => entry.id)).toEqual(["c"]);
  });

  it("appends on Shift+click", () => {
    const next = applyClickSelection([member("a")], member("b"), true);
    expect(next.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("toggles an already-selected member off and keeps the remaining order", () => {
    const next = applyClickSelection([member("a"), member("b"), member("c")], member("b"), true);
    expect(next.map((entry) => entry.id)).toEqual(["a", "c"]);
  });
});

describe("applyMarqueeSelection", () => {
  it("replaces the set on a plain marquee", () => {
    const next = applyMarqueeSelection([member("a")], [member("b"), member("c")], false);
    expect(next.map((entry) => entry.id)).toEqual(["b", "c"]);
  });

  it("clears on an empty plain marquee", () => {
    expect(applyMarqueeSelection([member("a")], [], false)).toEqual([]);
  });

  it("unions without duplicating on Shift+marquee", () => {
    const next = applyMarqueeSelection([member("a"), member("b")], [member("b"), member("c")], true);
    expect(next.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });

  it("keeps the current set for an empty Shift+marquee", () => {
    const current = [member("a")];
    const next = applyMarqueeSelection(current, [], true);
    expect(next.map((entry) => entry.id)).toEqual(["a"]);
  });

  it("guards the payload with a cap", () => {
    const many = Array.from({ length: MAX_MARQUEE_MEMBERS + 25 }, (_, index) =>
      member(`m${index}`),
    );
    expect(applyMarqueeSelection([], many, false)).toHaveLength(MAX_MARQUEE_MEMBERS);
  });
});

describe("buildSelectionPayload", () => {
  it("marks an empty set as not found", () => {
    const payload = buildSelectionPayload([], "canvas");
    expect(payload.found).toBe(false);
    expect(payload.members).toEqual([]);
    expect(payload.count).toBe(0);
  });

  it("mirrors the last member into the primary fields", () => {
    const payload = buildSelectionPayload([member("a"), member("b")], "tree");
    expect(payload.found).toBe(true);
    expect(payload.selector).toBe("div#b");
    expect(payload.tagName).toBe("DIV");
    expect(payload.id).toBe("b");
    expect(payload.path).toEqual(["body", "div#b"]);
    expect(payload.source).toBe("tree");
    expect(payload.members?.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(payload.count).toBe(2);
  });
});
