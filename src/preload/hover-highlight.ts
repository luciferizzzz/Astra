/**
 * Hover highlight for the sandboxed canvas (Phase 2.5 S2).
 *
 * The hover box is painted by the preview renderer itself, not by the editor
 * document and not by the main process.
 *
 * Why here:
 *
 *   - The canvas is a `WebContentsView` composited above the UI document, so a
 *     box drawn in `Canvas.tsx` would sit behind the site it is supposed to
 *     mark. The selection outline already lives inside the preview for the same
 *     reason (`canvas-view.ts`).
 *   - Hover is a pointer-rate signal. Reporting every `mousemove` to the main
 *     process and awaiting an `executeJavaScript` reply would either flood the
 *     IPC channel or lag a frame behind the cursor. `elementFromPoint` plus a
 *     `position:absolute` box is local work with no round trip.
 *   - It costs no contract: no IPC channel, no bridge, no project file access,
 *     nothing the page can read. The box is created at runtime, is
 *     `pointer-events:none`, and disappears with the document.
 *
 * Separation from selection is deliberate: the selection outline keeps its own
 * element (`__astra_selection_outline`, solid, labelled) and the hover box uses
 * `__astra_hover_outline` with a dashed outline and no label. Painting one
 * never removes the other, and the hover box is hidden in `preview` mode where
 * the canvas behaves like a browser.
 */

/** Attribute that marks every runtime overlay injected into the preview. */
const OVERLAY_ATTR = "data-astra-overlay";

/** The hover box's id. Distinct from the selection outline on purpose. */
export const HOVER_ELEMENT_ID = "__astra_hover_outline";

/** Elements that are never worth highlighting. */
function isHighlightable(hit: Element | null): hit is Element {
  if (hit === null) return false;
  if (!hit.isConnected) return false;

  const tag = hit.tagName.toLowerCase();
  if (tag === "html" || tag === "body") return false;

  // A run of overlay boxes would otherwise highlight itself: `pointer-events`
  // is `none` today, so this is defence in depth rather than the mechanism.
  if (hit.closest(`[${OVERLAY_ATTR}]`) !== null) return false;

  const rect = hit.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * Returns the element a hover box should mark at viewport coordinates, or
 * `null` when nothing should be highlighted.
 *
 * Kept pure and exported so the decision can be unit-tested without a live
 * renderer.
 */
export function hoverTargetAt(
  doc: Document,
  clientX: number,
  clientY: number,
): Element | null {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  const hit = doc.elementFromPoint(clientX, clientY);
  return isHighlightable(hit) ? hit : null;
}

/**
 * Paints (or removes) the hover box for `element`.
 *
 * Coordinates are document-space (`rect + scroll`) because the box is
 * absolutely positioned inside the page; the same convention the selection
 * outline uses. Returns whether a box is visible afterwards.
 */
export function paintHover(doc: Document, element: Element | null): boolean {
  const existing = doc.getElementById(HOVER_ELEMENT_ID);

  if (element === null) {
    existing?.remove();
    return false;
  }

  const view = doc.defaultView;
  if (view === null) return false;

  const rect = element.getBoundingClientRect();
  const box = existing ?? doc.createElement("div");
  if (existing === null) {
    box.id = HOVER_ELEMENT_ID;
    box.setAttribute(OVERLAY_ATTR, "hover");
    box.style.cssText = [
      "position:absolute",
      "pointer-events:none",
      // One below the selection outline: when both mark the same element the
      // solid selection border stays readable.
      "z-index:2147483646",
      "box-sizing:border-box",
      "border:1px dashed rgba(79,155,255,0.85)",
      "background:rgba(79,155,255,0.04)",
    ].join(";");
    (doc.documentElement ?? doc.body)?.appendChild(box);
  }

  box.style.left = `${rect.left + view.scrollX}px`;
  box.style.top = `${rect.top + view.scrollY}px`;
  box.style.width = `${rect.width}px`;
  box.style.height = `${rect.height}px`;
  return true;
}

export interface HoverHighlight {
  /** Enables or disables tracking. Disabling also clears the box. */
  setEnabled: (enabled: boolean) => void;
  /** Removes the box without changing whether tracking is enabled. */
  clear: () => void;
  /** Removes listeners and the box. */
  dispose: () => void;
}

/**
 * Wires pointer tracking on a document and returns its controls.
 *
 * `requestFrame` is injectable so tests do not depend on jsdom's animation
 * frame support. Production passes the preview window's own scheduler.
 */
export function installHover(
  doc: Document,
  requestFrame?: (callback: () => void) => number,
): HoverHighlight {
  const view = doc.defaultView;
  let enabled = true;
  let scheduled = false;
  let frameHandle: number | null = null;
  let lastX = 0;
  let lastY = 0;

  const schedule: (callback: () => void) => number =
    requestFrame ??
    (view && typeof view.requestAnimationFrame === "function"
      ? (callback) => view.requestAnimationFrame(callback)
      : (callback) => {
          callback();
          return 0;
        });

  const cancel = (handle: number): void => {
    if (requestFrame !== undefined) return;
    view?.cancelAnimationFrame?.(handle);
  };

  const render = (): void => {
    scheduled = false;
    frameHandle = null;
    if (!enabled) return;
    paintHover(doc, hoverTargetAt(doc, lastX, lastY));
  };

  const track = (event: MouseEvent): void => {
    if (!enabled) return;
    lastX = event.clientX;
    lastY = event.clientY;
    if (scheduled) return;
    scheduled = true;
    frameHandle = schedule(render);
  };

  const clear = (): void => {
    if (scheduled) {
      if (frameHandle !== null) cancel(frameHandle);
      scheduled = false;
      frameHandle = null;
    }
    paintHover(doc, null);
  };

  const onMouseLeave = (): void => {
    clear();
  };
  const onScroll = (): void => {
    // An absolutely positioned box would be correct after scroll, but hiding it
    // until the next pointer move avoids marking an element the user has
    // already scrolled away from.
    clear();
  };

  doc.addEventListener("mousemove", track as EventListener, { passive: true });
  doc.addEventListener("mouseleave", onMouseLeave, { passive: true });
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });

  return {
    setEnabled(next) {
      enabled = next;
      if (!enabled) clear();
    },
    clear,
    dispose() {
      doc.removeEventListener("mousemove", track as EventListener);
      doc.removeEventListener("mouseleave", onMouseLeave);
      doc.removeEventListener("scroll", onScroll, { capture: true } as EventListenerOptions);
      clear();
    },
  };
}
