import { ipcRenderer } from "electron";
import { IPC_CHANNELS, type CanvasClickPayload } from "../shared/ipc";
import { installHover } from "./hover-highlight";

/**
 * Minimal preload for the sandboxed canvas renderer.
 *
 * The preview must report as little as possible, so this file does two things:
 * forward click coordinates from inside the project page to the main process,
 * which performs the hit-test (Option C from the Phase 2 planning), and paint a
 * local hover box for the element under the cursor (Phase 2.5 S2). The page
 * itself never learns a selector, never receives a reply, and has no bridge
 * back into Astra — if this preload were removed the canvas would still render,
 * it just could not be clicked and would not show hover feedback.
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

function setMode(next: unknown): void {
  if (next === "edit" || next === "preview") {
    mode = next;
    hover.setEnabled(mode === "edit");
  }
}

function reportClick(event: MouseEvent): void {
  try {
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

function install(): void {
  const capture: AddEventListenerOptions = { capture: true, passive: false };
  const onMode = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail;
    setMode(detail);
  };

  document.addEventListener("__astra:mode", onMode as EventListener);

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
