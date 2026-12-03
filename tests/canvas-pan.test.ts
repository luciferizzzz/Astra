import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installCanvasPan } from "../src/preload/canvas-pan";

/**
 * Phase 2.5 S3: pan is document scroll driven by a middle-button drag.
 *
 * jsdom has no layout, so the only fact worth asserting is which calls the
 * gesture makes on the window's scroll API. The e2e spec covers the real
 * renderer.
 */

let scrollBy: ReturnType<typeof vi.fn>;
let pan: ReturnType<typeof installCanvasPan>;

function press(button: number, x: number, y: number): void {
  document.dispatchEvent(new MouseEvent("mousedown", { button, clientX: x, clientY: y, bubbles: true }));
}

function move(x: number, y: number): void {
  window.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }));
}

function release(): void {
  window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
}

beforeEach(() => {
  scrollBy = vi.fn();
  Object.defineProperty(window, "scrollBy", { configurable: true, value: scrollBy });
  pan = installCanvasPan(document, window);
});

afterEach(() => {
  pan.dispose();
  vi.restoreAllMocks();
});

describe("installCanvasPan", () => {
  it("scrolls the document in the opposite direction of the drag", () => {
    press(1, 200, 200);
    move(180, 140);

    expect(scrollBy).toHaveBeenCalledWith(20, 60);
  });

  it("keeps tracking until the button is released", () => {
    press(1, 200, 200);
    move(190, 190);
    move(180, 180);
    release();
    move(100, 100);

    expect(scrollBy.mock.calls).toEqual([
      [10, 10],
      [10, 10],
    ]);
  });

  it("does not pan on a left or right press", () => {
    press(0, 200, 200);
    move(100, 100);
    press(2, 200, 200);
    move(100, 100);

    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("cancels the middle button's own default actions", () => {
    const down = new MouseEvent("mousedown", { button: 1, clientX: 10, clientY: 10, cancelable: true, bubbles: true });
    document.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);

    const aux = new MouseEvent("auxclick", { button: 1, cancelable: true, bubbles: true });
    document.dispatchEvent(aux);
    expect(aux.defaultPrevented).toBe(true);
  });

  it("stops panning when the window loses focus", () => {
    press(1, 200, 200);
    window.dispatchEvent(new Event("blur"));
    move(100, 100);

    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("removes every listener on dispose", () => {
    pan.dispose();
    press(1, 200, 200);
    move(100, 100);

    expect(scrollBy).not.toHaveBeenCalled();
  });
});
