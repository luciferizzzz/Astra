import { describe, expect, it } from "vitest";
import {
  CANVAS_ZOOM_DEFAULT,
  CANVAS_ZOOM_MAX,
  CANVAS_ZOOM_MIN,
  ZOOM_LEVELS,
  clampZoom,
  formatZoom,
  isCanvasZoom,
  nextZoom,
} from "../src/shared/zoom";

/**
 * Phase 2.5 S3: zoom is a bounded render scale, never a source edit.
 *
 * The ladder is shared by the toolbar, the menu and the validator, so its
 * endpoints and step behaviour are pinned here rather than re-derived in each
 * caller.
 */

describe("zoom values", () => {
  it("keeps the ladder inside the accepted range and ascending", () => {
    expect(ZOOM_LEVELS[0]).toBe(CANVAS_ZOOM_MIN);
    expect(ZOOM_LEVELS.at(-1)).toBe(CANVAS_ZOOM_MAX);
    expect([...ZOOM_LEVELS]).toEqual([...ZOOM_LEVELS].sort((a, b) => a - b));
    expect(new Set(ZOOM_LEVELS).size).toBe(ZOOM_LEVELS.length);
    expect(ZOOM_LEVELS).toContain(CANVAS_ZOOM_DEFAULT);
  });

  it("accepts only finite factors in [0.5, 2]", () => {
    for (const value of [0.5, 1, 1.25, 2]) expect(isCanvasZoom(value)).toBe(true);
    for (const value of [0.49, 0, -1, 2.01, Number.NaN, Number.POSITIVE_INFINITY, "1", null]) {
      expect(isCanvasZoom(value)).toBe(false);
    }
  });

  it("clamps out-of-range values but leaves in-range ones alone", () => {
    expect(clampZoom(0.1)).toBe(CANVAS_ZOOM_MIN);
    expect(clampZoom(9)).toBe(CANVAS_ZOOM_MAX);
    expect(clampZoom(Number.NaN)).toBe(CANVAS_ZOOM_DEFAULT);
    expect(clampZoom(1.25)).toBe(1.25);
  });

  it("formats a factor as a whole percentage", () => {
    expect(formatZoom(1)).toBe("100%");
    expect(formatZoom(0.67)).toBe("67%");
    expect(formatZoom(1.25)).toBe("125%");
    expect(formatZoom(0.1)).toBe("50%");
  });
});

describe("nextZoom", () => {
  it("steps up and down the ladder", () => {
    expect(nextZoom(1, 1)).toBe(1.1);
    expect(nextZoom(1, -1)).toBe(0.9);
    expect(nextZoom(0.5, 1)).toBe(0.67);
    expect(nextZoom(2, -1)).toBe(1.75);
  });

  it("stops at the ends instead of wrapping", () => {
    expect(nextZoom(2, 1)).toBe(CANVAS_ZOOM_MAX);
    expect(nextZoom(0.5, -1)).toBe(CANVAS_ZOOM_MIN);
  });

  it("moves a value that is not on the ladder toward the next level", () => {
    expect(nextZoom(1.05, 1)).toBe(1.1);
    expect(nextZoom(1.05, -1)).toBe(1);
  });
});
