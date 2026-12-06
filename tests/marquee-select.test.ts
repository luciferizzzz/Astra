import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DRAG_THRESHOLD,
  installMarqueeSelect,
  MARQUEE_ELEMENT_ID,
  marqueeRect,
  type MarqueeSelect,
} from "../src/preload/marquee-select";
import type { CanvasMarqueePayload } from "../src/shared/ipc";

/**
 * Phase 2.5 S4: the marquee gesture is a report, not a selection.
 *
 * jsdom has no layout, so these tests drive the two facts the module owns:
 * when a press becomes a drag, what rectangle is painted, and what payload is
 * sent on release. The hit-test that turns the rectangle into elements belongs
 * to the main process and is covered by the e2e spec.
 */

let send: ReturnType<typeof vi.fn>;
let marquee: MarqueeSelect;

function press(button: number, x: number, y: number): void {
  document.dispatchEvent(
    new MouseEvent("mousedown", { button, clientX: x, clientY: y, bubbles: true, cancelable: true }),
  );
}

function move(x: number, y: number): void {
  window.dispatchEvent(
    new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true, cancelable: true }),
  );
}

function release(x: number, y: number, shiftKey = false): void {
  window.dispatchEvent(
    new MouseEvent("mouseup", {
      clientX: x,
      clientY: y,
      shiftKey,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function box(): HTMLElement | null {
  return document.getElementById(MARQUEE_ELEMENT_ID);
}

beforeEach(() => {
  document.body.innerHTML = "";
  Object.defineProperty(window, "scrollX", { configurable: true, value: 5 });
  Object.defineProperty(window, "scrollY", { configurable: true, value: 120 });
  send = vi.fn();
  marquee = installMarqueeSelect(
    document,
    window,
    send as unknown as (payload: CanvasMarqueePayload) => void,
  );
});

afterEach(() => {
  marquee.dispose();
  vi.restoreAllMocks();
});

describe("marqueeRect", () => {
  it("normalises a rectangle drawn in any direction", () => {
    expect(marqueeRect(60, 80, 10, 20)).toEqual({ x: 10, y: 20, width: 50, height: 60 });
  });
});

describe("installMarqueeSelect", () => {
  it("paints the box during the drag and sends document-space corners on release", () => {
    press(0, 10, 10);
    move(60, 40);

    const mark = box();
    expect(mark).not.toBeNull();
    expect(mark?.parentElement).toBe(document.documentElement);
    expect(mark?.style.left).toBe("15px");
    expect(mark?.style.top).toBe("130px");
    expect(mark?.style.width).toBe("50px");
    expect(mark?.style.height).toBe("30px");
    expect(mark?.style.pointerEvents).toBe("none");

    release(60, 40);

    expect(send).toHaveBeenCalledWith({
      startDocX: 15,
      startDocY: 130,
      endDocX: 65,
      endDocY: 160,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
    });
    expect(box()).toBeNull();
  });

  it("suppresses exactly the click that follows a real drag", () => {
    press(0, 10, 10);
    move(60, 40);
    release(60, 40);

    expect(marquee.consumeClickSuppression()).toBe(true);
    expect(marquee.consumeClickSuppression()).toBe(false);
  });

  it("treats a movement below the threshold as a click, not a marquee", () => {
    press(0, 10, 10);
    move(10 + DRAG_THRESHOLD - 1, 10);
    release(10 + DRAG_THRESHOLD - 1, 10);

    expect(box()).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(marquee.consumeClickSuppression()).toBe(false);
  });

  it("reports Shift so the main process can union instead of replace", () => {
    press(0, 10, 10);
    move(80, 80);
    release(80, 80, true);

    expect(send).toHaveBeenCalledWith(expect.objectContaining({ shiftKey: true }));
  });

  it("ignores the middle and right buttons", () => {
    press(1, 10, 10);
    move(80, 80);
    release(80, 80);
    press(2, 10, 10);
    move(80, 80);
    release(80, 80);

    expect(box()).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("does nothing at all while disabled (preview mode)", () => {
    marquee.setEnabled(false);
    press(0, 10, 10);
    move(80, 80);
    release(80, 80);

    expect(box()).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(marquee.consumeClickSuppression()).toBe(false);
  });

  it("cancels the drag when the page scrolls", () => {
    press(0, 10, 10);
    move(60, 40);
    expect(box()).not.toBeNull();

    document.dispatchEvent(new Event("scroll"));

    expect(box()).toBeNull();
    release(60, 40);
    expect(send).not.toHaveBeenCalled();
  });

  it("removes every listener on dispose", () => {
    marquee.dispose();
    press(0, 10, 10);
    move(60, 40);
    release(60, 40);

    expect(box()).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
