import { useCallback, useEffect, useRef, useState } from "react";
import { VIEWPORT_WIDTHS, useAppStore } from "@/store/app-store";
import { bridge } from "@/store/bridge";
import { useProjectStore } from "@/store/project-store";
import { useCanvasStore } from "@/store/canvas-store";
import { useCanvasTreeStore } from "@/store/canvas-tree-store";

/**
 * The design surface.
 *
 * The site itself is not rendered here. Project markup is untrusted, so it runs
 * in its own Electron renderer laid *over* this region by the main process
 * (PRD §11.2, §11.7) — this component's whole job is to reserve the rectangle.
 *
 * Two things follow from that:
 *
 *   - The region must be measured, not styled into place. Only the renderer
 *     knows the layout after panels toggle and the window resizes, so a
 *     `ResizeObserver` reports the rectangle to the main process, which moves
 *     the view to match.
 *   - The region must not be filled with anything. Whatever is painted here
 *     would be covered by the view anyway, so it stays a frame that says what
 *     would appear and what is stopping it.
 *
 * The frame is not inert: the active viewport preset sizes it — Tablet and
 * Mobile render as a fixed-width column, Desktop stays fluid (FR-H01) — and the
 * strip above names both the preset and whether the surface is in edit or
 * preview mode.
 */

const VIEWPORT_LABELS = { desktop: "Desktop", tablet: "Tablet", mobile: "Mobile" } as const;

export default function Canvas() {
  const viewport = useAppStore((state) => state.viewport);
  const mode = useAppStore((state) => state.mode);
  const zoom = useAppStore((state) => state.zoom);
  const settingsOpen = useAppStore((state) => state.settingsOpen);
  const width = VIEWPORT_WIDTHS[viewport];

  const entryPoint = useProjectStore((state) => state.entryPoint);
  const root = useProjectStore((state) => state.root);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const selection = useCanvasStore((state) => state.selection);
  const subscribeCanvas = useCanvasStore((state) => state.subscribe);
  const subscribeTree = useCanvasTreeStore((state) => state.subscribe);

  useEffect(() => {
    return subscribeCanvas();
  }, [subscribeCanvas]);

  // The layer tree is fed by the main process whenever the preview DOM changes
  // (S5). Subscribing here, next to the canvas surface, means the panel receives
  // pushes even while another sidebar section is showing.
  useEffect(() => {
    return subscribeTree();
  }, [subscribeTree]);

  /**
   * Bumped whenever the entry page must be re-rendered even though its path did
   * not change: an external edit, or a project reopened at the same name. The
   * main process reloads on a different value.
   */
  const [revision] = useState(0);

  /**
   * Reports the surface's rectangle to the main process.
   *
   * `getBoundingClientRect` returns viewport coordinates, which is exactly the
   * space a child view is placed in — the UI document fills the window's client
   * area and does not scroll as a whole, so no offset correction is needed.
   *
   * A modal (today: Settings) suspends the surface instead of being drawn over
   * it. The view is a native layer above the entire UI document, so a dialog in
   * the DOM — `fixed inset-0 z-50` or otherwise — is painted *behind* the site
   * and cannot be clicked. No z-index crosses that boundary; the only honest
   * fix is to hide the view for as long as the modal is up. Hiding is not
   * destroying: the loaded document survives, so closing the dialog shows the
   * same page without a reload.
   */
  const report = useCallback(() => {
    const api = bridge();
    if (!api?.setCanvasSurface) return;

    const element = surfaceRef.current;
    const visible =
      root !== null && entryPoint !== null && element !== null && !settingsOpen;
    if (!visible) {
      void api
        .setCanvasSurface({ bounds: null, entryPath: null, revision, mode })
        .catch(() => undefined);
      return;
    }

    const rect = element.getBoundingClientRect();
    void api
      .setCanvasSurface({
        bounds: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
        entryPath: entryPoint,
        revision,
        mode,
        zoom,
      })
      .catch(() => undefined);
  }, [entryPoint, mode, revision, root, settingsOpen, zoom]);

  // Placement follows the element, not a render: a panel toggle or a window
  // resize changes the rectangle without changing anything React subscribes to.
  useEffect(() => {
    const element = surfaceRef.current;
    report();
    if (element === null) return;

    // `ResizeObserver` is absent under jsdom, where there is no layout to
    // observe and therefore nothing to report. The window listener is kept in
    // both environments so the effect still has a lifetime to clean up.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => report());
    observer?.observe(element);
    window.addEventListener("resize", report);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", report);
    };
  }, [report]);

  // Hiding is a promise, not an unmount: the surface must be told to disappear
  // before the window it lives over goes away.
  useEffect(() => () => {
    const api = bridge();
    void api?.setCanvasSurface?.({ bounds: null, entryPath: null, revision: 0 })?.catch?.(
      () => undefined,
    );
  }, []);

  return (
    <main
      aria-label="Canvas"
      className="flex min-h-0 min-w-0 flex-1 flex-col items-center gap-3 overflow-hidden bg-surface-0 p-6"
    >
      <div className="flex shrink-0 items-center gap-2 text-[11px] text-fg-subtle">
        <span data-testid="canvas-viewport">{VIEWPORT_LABELS[viewport]}</span>
        <span aria-hidden="true">·</span>
        <span data-testid="canvas-mode">{mode}</span>
        {selection?.found && (selection.tagName || selection.selector) ? (
          <>
            <span aria-hidden="true">·</span>
            {/*
              The selection label lives *here*, in chrome outside the measured
              box, because the box itself is covered by the native view. The
              outline that marks the element is painted inside the preview by
              the main process (`canvas-view.ts`).
            */}
            <span data-testid="canvas-selected" className="text-fg-muted">
              {selection.tagName ? selection.tagName.toLowerCase() : ""}
              {selection.id ? `#${selection.id}` : ""}
            </span>
            {/*
              Breadcrumb (S4). It is the same `path` the inspector shows, read
              from the primary (last) member of the selection set. Each segment
              is a separate node so a long ancestry can be truncated without
              losing the element the label above already names.
            */}
            {selection.path && selection.path.length > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <nav
                  aria-label="Selection breadcrumb"
                  data-testid="canvas-breadcrumb"
                  className="flex min-w-0 items-center gap-1 overflow-hidden text-fg-faint"
                >
                  {selection.path.map((segment, index) => (
                    <span key={`${segment}-${index}`} className="flex min-w-0 items-center gap-1">
                      {index > 0 ? <span aria-hidden="true">›</span> : null}
                      <span className="truncate">{segment}</span>
                    </span>
                  ))}
                </nav>
              </>
            ) : null}
            {(selection.members?.length ?? 0) > 1 ? (
              <>
                <span aria-hidden="true">·</span>
                <span data-testid="canvas-selection-count" className="text-fg-muted">
                  {selection.members?.length} selected
                </span>
              </>
            ) : null}
          </>
        ) : null}
      </div>

      {/*
        The measured region is the device viewport itself: the preview renderer
        is placed edge-to-edge over this box, so the box must be exactly the
        width a browser would be handed — padding or a border *inside* it would
        shrink every project by that much and make the presets lie (FR-H01).

        Desktop is fluid, so the box fills the column; Tablet and Mobile are
        fixed widths, capped by the column when the window is too narrow to hold
        them. The dashed outline marks where the site will paint, and is drawn
        on the box rather than around it so no pixels of the box are reserved
        for chrome.
      */}
      <div
        ref={surfaceRef}
        data-testid="canvas-surface"
        className="relative min-h-0 flex-1 rounded border border-dashed border-border-subtle"
        style={width === null ? { width: "100%" } : { width, maxWidth: "100%" }}
      >
        <div className="absolute inset-0 flex items-center justify-center p-6">
          {root !== null && entryPoint !== null ? (
            // The site is painted over this box by the main process; the text is
            // only ever seen for the moment before the view arrives.
            <p className="text-xs text-fg-faint" data-testid="canvas-pending">
              Rendering {entryPoint}…
            </p>
          ) : (
            <div className="max-w-xs text-center">
              <p className="text-sm text-fg-muted">Open a project folder to begin</p>
              <p className="mt-1 text-xs leading-relaxed text-fg-faint">
                Your site will render here, isolated from the editor and from your machine.
              </p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
