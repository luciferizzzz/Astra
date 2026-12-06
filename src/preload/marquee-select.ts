/**
 * Marquee multi-select for the sandboxed canvas (Phase 2.5 S4).
 *
 * The rectangle is drawn by the preview renderer itself, then handed to the
 * main process as two document-space corners. Nothing is selected here: the
 * preview never decides what a rectangle *means*, it only reports the gesture.
 * That keeps the selection set in one owner (`canvas-view.ts`) and keeps the
 * page from acquiring an editing capability it could inspect or call.
 *
 * Why a drag needs its own listener rather than reusing `click`:
 *
 *   - A click is reported on `mouseup`. By then the rectangle the user drew is
 *     gone, so the start corner has to be remembered from `mousedown`.
 *   - A drag still produces a `click` event on release. Left alone it would
 *     replace the marquee's work with a single-element selection, so the module
 *     exposes a one-shot suppression flag that the click reporter consumes.
 *
 * A movement below `DRAG_THRESHOLD` is deliberately *not* a marquee: it is a
 * click with a shaky hand, and it keeps the S1 selection path unchanged.
 *
 * Only the left button starts a drag. Middle is pan (S3) and right stays
 * navigational. The gesture is enabled only in `edit`; `preview` behaves like a
 * browser and must not grow selection affordances.
 */

import type { CanvasMarqueePayload, CanvasRect } from "../shared/ipc";

/** The marquee box's id. Distinct from hover and selection overlays. */
export const MARQUEE_ELEMENT_ID = "__astra_marquee";

/** Attribute that marks every runtime overlay injected into the preview. */
const OVERLAY_ATTR = "data-astra-overlay";

/** A press that moves less than this many CSS pixels is still a click. */
export const DRAG_THRESHOLD = 4;

/** Normalises two drawn corners into a non-negative rectangle. */
export function marqueeRect(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): CanvasRect {
  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    width: Math.abs(endX - startX),
    height: Math.abs(endY - startY),
  };
}

export interface MarqueeSelect {
  /** Enables or disables the gesture. Disabling cancels a drag in progress. */
  setEnabled: (enabled: boolean) => void;
  /**
   * True exactly once after a real drag, so the click reporter can ignore the
   * synthetic click that follows the release. Consuming it keeps a later,
   * genuine click unaffected.
   */
  consumeClickSuppression: () => boolean;
  /** Removes listeners and any box left on screen. */
  dispose: () => void;
}

/**
 * Installs the gesture on a document and returns its controls.
 *
 * `send` is injected rather than importing `ipcRenderer` here so unit tests can
 * drive the gesture without an Electron runtime. Production passes a function
 * that sends `IPC_CHANNELS.canvasMarquee`.
 */
export function installMarqueeSelect(
  doc: Document,
  win: Window,
  send: (payload: CanvasMarqueePayload) => void,
): MarqueeSelect {
  let enabled = true;
  let dragging = false;
  let moved = false;
  let suppressed = false;

  let startClientX = 0;
  let startClientY = 0;
  let startDocX = 0;
  let startDocY = 0;

  const removeBox = (): void => {
    doc.getElementById(MARQUEE_ELEMENT_ID)?.remove();
  };

  const paintBox = (rect: CanvasRect): void => {
    if (!doc.documentElement) return;
    let box = doc.getElementById(MARQUEE_ELEMENT_ID);
    if (box === null) {
      box = doc.createElement("div");
      box.id = MARQUEE_ELEMENT_ID;
      box.setAttribute(OVERLAY_ATTR, "marquee");
      box.style.cssText = [
        "position:absolute",
        "pointer-events:none",
        // Above both the selection outline and the hover box: the rectangle is
        // transient feedback for the gesture the user is performing right now.
        "z-index:2147483647",
        "box-sizing:border-box",
        "border:1px dashed #4f9bff",
        "background:rgba(79,155,255,0.12)",
      ].join(";");
      doc.documentElement.appendChild(box);
    }
    box.style.left = `${rect.x}px`;
    box.style.top = `${rect.y}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  };

  const cancel = (): void => {
    dragging = false;
    moved = false;
    removeBox();
  };

  const docX = (clientX: number): number => clientX + win.scrollX;
  const docY = (clientY: number): number => clientY + win.scrollY;

  const onMouseDown = (event: MouseEvent): void => {
    if (!enabled) return;
    if (event.button !== 0) return;

    dragging = true;
    moved = false;
    startClientX = event.clientX;
    startClientY = event.clientY;
    startDocX = docX(event.clientX);
    startDocY = docY(event.clientY);
  };

  const onMouseMove = (event: MouseEvent): void => {
    if (!dragging) return;

    const dx = event.clientX - startClientX;
    const dy = event.clientY - startClientY;
    if (!moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved = true;
      // The browser may already have begun a text selection under the drag.
      // The page's own selection is not ours to keep once the gesture is a
      // marquee, and leaving it behind fights the rectangle for the eye.
      try {
        win.getSelection()?.removeAllRanges();
      } catch {
        // A document without a selection object is still safe to drag over.
      }
    }

    event.preventDefault();
    paintBox(marqueeRect(startDocX, startDocY, docX(event.clientX), docY(event.clientY)));
  };

  const finish = (event: MouseEvent): void => {
    if (!dragging) return;
    const wasDragging = moved;
    dragging = false;
    moved = false;
    removeBox();

    if (!wasDragging) return;

    // The click that follows this release is the gesture's tail, not a new
    // instruction. Suppress exactly one.
    suppressed = true;

    send({
      startDocX,
      startDocY,
      endDocX: docX(event.clientX),
      endDocY: docY(event.clientY),
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    });
  };

  const onBlur = (): void => {
    cancel();
  };

  const onScroll = (): void => {
    // A scroll mid-drag would leave the painted rectangle describing a region
    // the pointer is no longer over. Cancelling is the honest outcome; the user
    // can draw again.
    if (dragging) cancel();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && dragging) cancel();
  };

  doc.addEventListener("mousedown", onMouseDown, { capture: true });
  win.addEventListener("mousemove", onMouseMove, { capture: true, passive: false });
  win.addEventListener("mouseup", finish, { capture: true });
  win.addEventListener("blur", onBlur);
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
  doc.addEventListener("keydown", onKeyDown, { capture: true });

  return {
    setEnabled(next) {
      enabled = next;
      if (!enabled) {
        cancel();
        suppressed = false;
      }
    },
    consumeClickSuppression() {
      if (!suppressed) return false;
      suppressed = false;
      return true;
    },
    dispose() {
      doc.removeEventListener("mousedown", onMouseDown, { capture: true } as EventListenerOptions);
      win.removeEventListener("mousemove", onMouseMove, { capture: true } as EventListenerOptions);
      win.removeEventListener("mouseup", finish, { capture: true } as EventListenerOptions);
      win.removeEventListener("blur", onBlur);
      doc.removeEventListener("scroll", onScroll, { capture: true } as EventListenerOptions);
      doc.removeEventListener("keydown", onKeyDown, { capture: true } as EventListenerOptions);
      cancel();
    },
  };
}
