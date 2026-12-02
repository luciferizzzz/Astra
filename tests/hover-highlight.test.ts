import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOVER_ELEMENT_ID,
  hoverTargetAt,
  installHover,
  paintHover,
} from "../src/preload/hover-highlight";

/**
 * Phase 2.5 S2: the hover box is decided and painted inside the preview.
 *
 * These tests stub layout because jsdom has none: `elementFromPoint` and
 * `getBoundingClientRect` are the two facts the module actually reads.
 */

type Rect = { left: number; top: number; width: number; height: number };

const DEFAULT_RECT: Rect = { left: 10, top: 20, width: 100, height: 40 };

function box(rect: Rect): DOMRect {
  return {
    ...rect,
    x: rect.left,
    y: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => rect,
  } as DOMRect;
}

function elementAt(
  tag = "div",
  id = "",
  rect: Rect = DEFAULT_RECT,
): HTMLElement {
  const element = document.createElement(tag);
  if (id !== "") element.id = id;
  element.getBoundingClientRect = () => box(rect);
  document.body.appendChild(element);
  return element;
}

function stubHit(element: Element | null): void {
  document.elementFromPoint = vi.fn(() => element);
}

function move(clientX: number, clientY: number): void {
  document.dispatchEvent(new MouseEvent("mousemove", { clientX, clientY }));
}

const syncFrame = (callback: () => void): number => {
  callback();
  return 0;
};

beforeEach(() => {
  document.body.innerHTML = "";
  stubHit(null);
  Object.defineProperty(window, "scrollX", { configurable: true, value: 0 });
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("hoverTargetAt", () => {
  it("returns the element under the pointer", () => {
    const target = elementAt("section", "hero");
    stubHit(target);

    expect(hoverTargetAt(document, 40, 40)).toBe(target);
  });

  it("ignores html, body, empty boxes, and injected overlays", () => {
    stubHit(document.documentElement);
    expect(hoverTargetAt(document, 1, 1)).toBeNull();

    stubHit(document.body);
    expect(hoverTargetAt(document, 1, 1)).toBeNull();

    const flat = elementAt("div", "flat", { left: 0, top: 0, width: 0, height: 0 });
    stubHit(flat);
    expect(hoverTargetAt(document, 1, 1)).toBeNull();

    const overlay = elementAt("div", "selection-mark");
    overlay.setAttribute("data-astra-overlay", "selection");
    stubHit(overlay);
    expect(hoverTargetAt(document, 1, 1)).toBeNull();
  });

  it("rejects non-finite coordinates", () => {
    stubHit(elementAt());

    expect(hoverTargetAt(document, Number.NaN, 10)).toBeNull();
    expect(hoverTargetAt(document, 10, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("paintHover", () => {
  it("draws one dashed box in document coordinates", () => {
    const target = elementAt("div", "a", { left: 12, top: 34, width: 120, height: 48 });
    Object.defineProperty(window, "scrollX", { configurable: true, value: 5 });
    Object.defineProperty(window, "scrollY", { configurable: true, value: 120 });

    expect(paintHover(document, target)).toBe(true);

    const marks = document.querySelectorAll('[data-astra-overlay="hover"]');
    expect(marks).toHaveLength(1);

    const mark = document.getElementById(HOVER_ELEMENT_ID) as HTMLElement;
    expect(mark).not.toBeNull();
    expect(mark.style.left).toBe("17px");
    expect(mark.style.top).toBe("154px");
    expect(mark.style.width).toBe("120px");
    expect(mark.style.height).toBe("48px");
    expect(mark.style.pointerEvents).toBe("none");
    expect(mark.style.border).toContain("dashed");
    // No label: only the selection outline names its element.
    expect(mark.textContent).toBe("");
  });

  it("reuses the same box and removes it when the target is gone", () => {
    const first = elementAt("div", "a");
    const second = elementAt("p", "b", { left: 0, top: 0, width: 20, height: 20 });

    paintHover(document, first);
    const mark = document.getElementById(HOVER_ELEMENT_ID);
    paintHover(document, second);

    expect(document.getElementById(HOVER_ELEMENT_ID)).toBe(mark);
    expect(document.querySelectorAll('[data-astra-overlay="hover"]')).toHaveLength(1);

    expect(paintHover(document, null)).toBe(false);
    expect(document.getElementById(HOVER_ELEMENT_ID)).toBeNull();
  });

  it("does not touch the selection outline", () => {
    const selection = document.createElement("div");
    selection.id = "__astra_selection_outline";
    selection.setAttribute("data-astra-overlay", "selection");
    document.documentElement.appendChild(selection);

    paintHover(document, elementAt());
    expect(document.getElementById("__astra_selection_outline")).toBe(selection);

    paintHover(document, null);
    expect(document.getElementById("__astra_selection_outline")).toBe(selection);
  });
});

describe("installHover", () => {
  it("tracks the element under the cursor and clears on scroll", () => {
    const target = elementAt("a", "anchor");
    stubHit(target);

    const hover = installHover(document, syncFrame);
    move(30, 30);
    expect(document.getElementById(HOVER_ELEMENT_ID)).not.toBeNull();

    document.dispatchEvent(new Event("scroll"));
    expect(document.getElementById(HOVER_ELEMENT_ID)).toBeNull();

    hover.dispose();
  });

  it("can be disabled and re-enabled, and disabling clears the box", () => {
    const target = elementAt();
    stubHit(target);

    const hover = installHover(document, syncFrame);
    move(10, 10);
    expect(document.getElementById(HOVER_ELEMENT_ID)).not.toBeNull();

    hover.setEnabled(false);
    expect(document.getElementById(HOVER_ELEMENT_ID)).toBeNull();

    move(10, 10);
    expect(document.getElementById(HOVER_ELEMENT_ID)).toBeNull();

    hover.setEnabled(true);
    move(10, 10);
    expect(document.getElementById(HOVER_ELEMENT_ID)).not.toBeNull();

    hover.dispose();
  });

  it("stops listening after dispose", () => {
    stubHit(elementAt());

    const hover = installHover(document, syncFrame);
    hover.dispose();
    move(10, 10);

    expect(document.getElementById(HOVER_ELEMENT_ID)).toBeNull();
  });
});
