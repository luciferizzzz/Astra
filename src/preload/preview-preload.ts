import { ipcRenderer } from "electron";
import { IPC_CHANNELS, type CanvasClickPayload } from "../shared/ipc";
import { installHover } from "./hover-highlight";
import { installCanvasPan } from "./canvas-pan";
import { installMarqueeSelect } from "./marquee-select";
import { installDomChangeWatcher } from "./dom-observer";

/**
 * Minimal preload for the sandboxed canvas renderer.
 *
 * The preview must report as little as possible, so this file only:
 * forward click coordinates from inside the project page to the main process,
 * which performs the hit-test (Option C from the Phase 2 planning); paint a
 * local hover box for the element under the cursor (Phase 2.5 S2); scroll
 * the document on a middle-button drag (Phase 2.5 S3, pan = document scroll);
 * report a completed marquee drag (Phase 2.5 S4) without deciding what it
 * selects; and announce that the DOM changed (Phase 2.5 S5) without saying what
 * changed.
 * The page itself never learns a selector, never receives a reply, and has no
 * bridge back into Astra — if this preload were removed the canvas would still
 * render, it just could not be clicked, would not show hover feedback, would
 * not pan by drag, could not be marquee-selected, and the layer tree would only
 * update when refreshed by hand.
 *
 * Emitted as its own bundle (`out/preload/preview-preload.js`) because
 * `preview-posture.ts` points the view's `preload` at that path. The channel
 * name comes from the shared contract on purpose: a hardcoded string here is
 * exactly how this wiring silently broke once (it sent
 * `astra:preview:click` while the main process listened on
 * `astra:canvas:click`).
 */
type CanvasMode = "edit" | "preview";
let mode: CanvasMode = "edit";

/**
 * Hover highlight (Phase 2.5 S2). Painted locally in the preview — see
 * `hover-highlight.ts`. It is enabled only in `edit`: `preview` is for browsing
 * and must look like the project in a browser, not like a design surface.
 */
const hover = installHover(document);
hover.setEnabled(mode === "edit");

/**
 * Middle-drag pan (Phase 2.5 S3). Installed in both modes: panning is how you
 * look at the page, not how you edit it. The gesture only scrolls — no IPC, no
 * source change.
 */
installCanvasPan(document, window);

/**
 * Marquee multi-select (Phase 2.5 S4). The rectangle is painted here, but the
 * report is only two corners: the main process hit-tests and owns the set.
 * Enabled only in `edit`, like hover.
 */
const marquee = installMarqueeSelect(document, window, (payload) => {
  try {
    ipcRenderer.send(IPC_CHANNELS.canvasMarquee, payload);
  } catch {
    // Never throw from inside the untrusted page.
  }
});
marquee.setEnabled(mode === "edit");

/**
 * Live layer tree (Phase 2.5 S5). The watcher filters Astra's own overlays and
 * coalesces bursts, then this callback reports only *that* the page changed.
 * The main process rebuilds the snapshot; nothing about the tree crosses from
 * preview to main.
 */
installDomChangeWatcher(document, () => {
  try {
    ipcRenderer.send(IPC_CHANNELS.canvasDomChanged);
  } catch {
    // Never throw from inside the untrusted page.
  }
});

function setMode(next: unknown): void {
  if (next === "edit" || next === "preview") {
    mode = next;
    hover.setEnabled(mode === "edit");
    marquee.setEnabled(mode === "edit");
  }
}

function reportClick(event: MouseEvent): void {
  try {
    // Selection is a left-click action. Middle is pan (S3) and right is the
    // page's own context/navigation behaviour in preview mode; neither should
    // steal the selection or be cancelled here.
    if (event.button !== 0) return;
    // A left-button drag is a marquee (S4); the click Chromium emits on release
    // is that gesture's tail. Consume it instead of replacing the marquee's
    // selection with the element under the release point.
    if (marquee.consumeClickSuppression()) {
      event.preventDefault();
      return;
    }
    if (mode === "edit") {
      event.preventDefault();
    }

    const target = event.target as Element | null;
    const payload: CanvasClickPayload = {
      docX: event.clientX + window.scrollX,
      docY: event.clientY + window.scrollY,
      button: event.button,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      tagName: target?.tagName ?? null,
    };
    ipcRenderer.send(IPC_CHANNELS.canvasClick, payload);
  } catch {
    // Never throw from inside the untrusted page
  }
}

function preventSubmit(event: Event): void {
  if (mode === "edit") {
    event.preventDefault();
  }
}

/**
 * Ctrl+wheel and trackpad pinch would let Chromium change the preview's zoom
 * without the toolbar knowing, leaving the label at 100% while the page is at
 * 150%. The canvas has exactly one zoom control (toolbar/menu, S3); gestures
 * that bypass it are cancelled. Plain wheel is untouched — it is scrolling,
 * i.e. pan.
 */
function blockGestureZoom(event: WheelEvent): void {
  if (event.ctrlKey) event.preventDefault();
}

function install(): void {
  const capture: AddEventListenerOptions = { capture: true, passive: false };
  const onMode = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail;
    setMode(detail);
  };

  document.addEventListener("__astra:mode", onMode as EventListener);
  document.addEventListener("wheel", blockGestureZoom, capture);

  const attach = (): void => {
    document.addEventListener("click", reportClick, capture);
    document.addEventListener("submit", preventSubmit, capture);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", attach, { once: true });
  } else {
    attach();
  }
}

install();
