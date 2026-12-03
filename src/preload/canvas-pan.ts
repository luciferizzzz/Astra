/**
 * Middle-drag pan for the sandboxed canvas (Phase 2.5 S3).
 *
 * Pan is **document scroll**, not a canvas transform. S3 was approved as
 * "zoom = render scale, pan = preview document scroll; not an artboard", so the
 * gesture only ever calls `scrollBy` on the preview window — the project's
 * markup, CSS and scroll model are untouched. Wheel and scrollbar scrolling
 * already work natively; the middle button adds the drag a design tool's users
 * reach for.
 *
 * Why the preview and not the editor: the canvas is a native view above the UI
 * document, so pointer events during a drag arrive here, not in `Canvas.tsx`.
 * No IPC channel is involved and the page learns nothing it could read — it
 * only sees its own scroll position change.
 */

/** What the caller gets back; enough to remove every listener this installed. */
export interface CanvasPan {
  /** Removes the listeners. Does not change the document's scroll position. */
  dispose: () => void;
}

/**
 * Installs middle-button drag panning on `doc`.
 *
 * Only the middle button starts a pan. Left-click stays selection (S1/S2) and
 * right-click stays navigational, so the gesture cannot swallow a selection.
 * `preventDefault` on the press is what suppresses Chromium's middle-click
 * autoscroll, and on `auxclick` it suppresses the middle-click default after
 * release.
 *
 * `win` is passed separately from `doc` so the unit test can drive a tiny
 * scroll stub; in production it is the preview's own window.
 */
export function installCanvasPan(doc: Document, win: Window): CanvasPan {
  let panning = false;
  let lastX = 0;
  let lastY = 0;

  const end = (): void => {
    panning = false;
  };

  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 1) return;
    panning = true;
    lastX = event.clientX;
    lastY = event.clientY;
    // Middle mousedown would otherwise start Chromium's autoscroll widget.
    event.preventDefault();
  };

  const onMouseMove = (event: MouseEvent): void => {
    if (!panning) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    // Drag right → content follows the pointer → scroll left.
    win.scrollBy(-dx, -dy);
    event.preventDefault();
  };

  const onAuxClick = (event: MouseEvent): void => {
    if (event.button === 1) event.preventDefault();
  };

  const onBlur = (): void => {
    end();
  };

  doc.addEventListener("mousedown", onMouseDown, { capture: true, passive: false });
  doc.addEventListener("auxclick", onAuxClick, { capture: true });
  win.addEventListener("mousemove", onMouseMove, { capture: true, passive: false });
  win.addEventListener("mouseup", end, true);
  win.addEventListener("blur", onBlur);

  return {
    dispose() {
      doc.removeEventListener("mousedown", onMouseDown, { capture: true } as EventListenerOptions);
      doc.removeEventListener("auxclick", onAuxClick, { capture: true } as EventListenerOptions);
      win.removeEventListener("mousemove", onMouseMove, { capture: true } as EventListenerOptions);
      win.removeEventListener("mouseup", end, true);
      win.removeEventListener("blur", onBlur);
      end();
    },
  };
}
