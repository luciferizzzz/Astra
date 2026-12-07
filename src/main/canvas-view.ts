import { BrowserWindow, WebContentsView, ipcMain, protocol, session, type Session } from "electron";
import { promises as fs } from "node:fs";
import { realpath } from "node:fs/promises";
import { joinUnderRoot, isWithinRoot, isIgnoredPath } from "./project-paths";
import { PREVIEW_PARTITION, previewWebPreferences } from "./preview-posture";
import {
  PREVIEW_CSP,
  PREVIEW_SCHEME,
  contentTypeFor,
  isPreviewOriginUrl,
  previewUrlFor,
  relativePathFromPreviewUrl,
  toWholePixels,
} from "./preview-protocol";
import {
  IPC_CHANNELS,
  type CanvasBounds,
  type CanvasClickPayload,
  type CanvasMarqueePayload,
  type CanvasSelectionMember,
  type CanvasSelectionPayload,
  type CanvasTreePayload,
} from "../shared/ipc";
import { CANVAS_ZOOM_DEFAULT, clampZoom } from "../shared/zoom";
import {
  applyClickSelection,
  applyMarqueeSelection,
  buildSelectionPayload,
  isSelectionMember,
  memberFromHit,
} from "./canvas-selection";
import { canvasTreeScript, parseCanvasTreePayload } from "./canvas-tree";
import { PAGE_HELPERS } from "./page-helpers";

/**
 * The canvas surface: the site itself, painted by its own Electron renderer.
 *
 * The canvas is *not* a region of the UI document. It is a `WebContentsView`
 * — a second, untrusted renderer laid over the rectangle the UI reserves for
 * it — so project JavaScript runs in a process that holds none of Astra's
 * privileges and shares no DOM with the editor (PRD §11.2, §11.7, SEC-001,
 * SEC-002).
 *
 * What this module owns:
 *
 *   - **One view, at most.** `attach` replaces whatever was there; a second
 *     project never gets a second renderer.
 *   - **Placement.** The UI renderer reports the rectangle (it is the only
 *     component that knows the layout), and this module moves the view to
 *     match. Electron wants whole pixels, so the rectangle is rounded here.
 *   - **Asset delivery.** The project is served over `astra-preview://`, a
 *     scheme with no meaning outside the open project's root. See
 *     `preview-protocol.ts` for the grammar and `handle` below for the read.
 *   - **Hardening.** The preview session denies every permission, navigation
 *     and popup, and the view gets the same no-Node posture the Phase 0 spike
 *     proved (`preview-posture.ts`).
 *
 * Registration is split: `registerPreviewScheme` must run *before* the app is
 * ready (Electron requires privileged schemes to be declared that early), while
 * the handler and the view are created later, when a project exists.
 */

/** A file the preview asked for, as bytes ready to be handed to the browser. */
interface PreviewResponse {
  readonly status: number;
  readonly body?: Buffer;
  readonly headers: Record<string, string>;
}

/**
 * Reads one project file for the preview.
 *
 * Containment is decided twice for the same reason the filesystem adapter does
 * it: the URL parser refuses `..` and absolute forms, and the resolved path is
 * checked against the canonical root so a symlink inside the project cannot
 * point out of it (SEC-013). Files under an ignored directory are refused too —
 * the explorer never lists them, and the canvas has no more business reading
 * `node_modules` than the tree does.
 */
async function readProjectFile(
  root: string,
  relativePath: string,
): Promise<PreviewResponse> {
  if (isIgnoredPath(relativePath)) {
    return { status: 404, headers: securityHeaders() };
  }

  const candidate = joinUnderRoot(root, relativePath);
  let canonical: string;
  try {
    canonical = await realpath(candidate);
  } catch {
    return { status: 404, headers: securityHeaders() };
  }
  if (!isWithinRoot(root, canonical)) {
    return { status: 404, headers: securityHeaders() };
  }

  let body: Buffer;
  try {
    const stats = await fs.stat(canonical);
    if (!stats.isFile()) {
      return { status: 404, headers: securityHeaders() };
    }
    body = await fs.readFile(canonical);
  } catch {
    return { status: 404, headers: securityHeaders() };
  }

  return {
    status: 200,
    body,
    headers: {
      ...securityHeaders(),
      "Content-Type": contentTypeFor(relativePath),
    },
  };
}

/**
 * Headers every preview response carries.
 *
 * `nosniff` matters more here than in an ordinary site: without it a browser
 * will happily treat an extension-less project file as HTML and run it.
 *
 * `Cache-Control: no-store` keeps a reload honest — an edit must be visible on
 * the next load, not served from Chromium's cache. The preview document also
 * gets `Content-Security-Policy` (see `PREVIEW_CSP`), which is what confines it
 * to the project's own files.
 */
function securityHeaders(): Record<string, string> {
  return {
    "Content-Security-Policy": PREVIEW_CSP,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  };
}

/**
 * The elements the canvas injects into the project document to mark a
 * selection set (Phase 2.5 S4 widened this from one element to a set).
 *
 * Outlines have to live *inside* the preview renderer, not in the UI document:
 * the view is composited above the window's web contents, so an absolutely
 * positioned `<div>` in `Canvas.tsx` would always be hidden behind the site it
 * is supposed to mark. Painting them here also means the coordinates come from
 * the document that measured them — no DIP/CSS-pixel conversion, no lag while
 * the UI re-renders.
 *
 * Nothing about these elements touches the project's own files: they are
 * created at runtime, have `pointer-events: none`, and disappear with the
 * document.
 */
const OUTLINE_ELEMENT_ID = "__astra_selection_outline";

/** The label an outline carries, e.g. `section#hero`. */
function outlineLabel(member: CanvasSelectionMember): string {
  const tag = member.tagName.toLowerCase();
  if (tag === "") return "";
  return member.id ? `${tag}#${member.id}` : tag;
}

/**
 * Script that replaces every in-canvas selection outline with `members`.
 *
 * The primary (last) member keeps the canonical id `__astra_selection_outline`
 * so readers written against S1–S3 keep finding the element they expect; the
 * others get a stable suffix. The whole set is removed first, so a marquee that
 * selects fewer elements than the last one cannot leave a stale box behind.
 */
function outlineScript(members: readonly CanvasSelectionMember[]): string {
  const items = members.map((member) => ({ rect: member.rect, label: outlineLabel(member) }));
  return `(function(){
    var id = ${JSON.stringify(OUTLINE_ELEMENT_ID)};
    var previous = document.querySelectorAll('[data-astra-overlay="selection"]');
    for (var p = previous.length - 1; p >= 0; p -= 1) {
      var old = previous[p];
      if (old.parentNode) old.parentNode.removeChild(old);
    }
    var items = ${JSON.stringify(items)};
    if (!document.documentElement || items.length === 0) return false;

    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      var rect = item.rect;
      if (!rect) continue;

      var box = document.createElement('div');
      // The last item is the primary selection: the one the inspector and the
      // chrome label describe, and the one legacy readers look up by id.
      box.id = i === items.length - 1 ? id : (id + '_' + i);
      box.setAttribute('data-astra-overlay', 'selection');
      box.style.cssText = [
        'position:absolute',
        'pointer-events:none',
        'z-index:2147483647',
        'box-sizing:border-box',
        'border:1px solid #4f9bff',
        'background:rgba(79,155,255,0.10)'
      ].join(';');
      box.style.left = (rect.x + window.scrollX) + 'px';
      box.style.top = (rect.y + window.scrollY) + 'px';
      box.style.width = rect.width + 'px';
      box.style.height = rect.height + 'px';

      if (item.label) {
        var tag = document.createElement('span');
        tag.textContent = item.label;
        tag.style.cssText = [
          'position:absolute',
          'left:-1px',
          'top:-17px',
          'padding:0 4px',
          'line-height:16px',
          'font:10px/16px system-ui,sans-serif',
          'color:#fff',
          'background:#4f9bff',
          'border-radius:2px',
          'white-space:nowrap'
        ].join(';');
        box.appendChild(tag);
      }

      document.documentElement.appendChild(box);
    }
    return true;
  })()`;
}

/**
 * Paints the whole selection set inside the preview.
 *
 * Failure is swallowed on purpose: an outline is feedback, never a gate. If the
 * document navigated away between hit-test and paint, the selection has already
 * been reported to the UI and must not be turned into an error it never caused.
 */
async function paintOutlines(
  contents: WebContentsView["webContents"],
  members: readonly CanvasSelectionMember[],
): Promise<void> {
  try {
    await contents.executeJavaScript(outlineScript(members));
  } catch {
    // cosmetic only
  }
}

/**
 * The element-description helpers every page script shares.
 *
 * Moved to `page-helpers.ts` in S5 so the layer-tree snapshot (`canvas-tree.ts`)
 * and the selection scripts below inject the same selector logic without
 * importing the Electron main process into unit tests.
 */


/** Hit-tests one document-space point and describes the element under it. */
function clickScript(docX: number, docY: number): string {
  return `(function(){
    try {
      ${PAGE_HELPERS}
      var x = ${docX} - window.scrollX;
      var y = ${docY} - window.scrollY;
      var el = document.elementFromPoint(x, y);
      if (!el) return { found: false, reason: 'not-found' };
      if (el === document.documentElement || el === document.body) {
        return { found: false, reason: 'background' };
      }
      if (astraIsOverlay(el)) return { found: false, reason: 'overlay' };
      var member = astraMember(el);
      if (member.rect.width <= 0 || member.rect.height <= 0) {
        return { found: false, reason: 'empty' };
      }
      return {
        found: true,
        selector: member.selector,
        tagName: member.tagName,
        id: member.id,
        className: member.className,
        rect: member.rect,
        path: member.path
      };
    } catch (ex) { return { found: false, reason: String(ex) }; }
  })()`;
}

/**
 * Collects the *deepest* elements whose boxes intersect a document-space
 * rectangle.
 *
 * "Deepest" is the rule that keeps a marquee from selecting `body` plus every
 * wrapper on the way down. An element with a child that also intersects the
 * rectangle is represented by that child; an element whose children are outside
 * the rectangle is itself the sensible target. The 200 cap mirrors the
 * main-process guard — a project with a huge DOM cannot make the reply
 * unbounded.
 */
function marqueeScript(
  startDocX: number,
  startDocY: number,
  endDocX: number,
  endDocY: number,
): string {
  return `(function(){
    try {
      ${PAGE_HELPERS}
      var left = Math.min(${startDocX}, ${endDocX});
      var right = Math.max(${startDocX}, ${endDocX});
      var top = Math.min(${startDocY}, ${endDocY});
      var bottom = Math.max(${startDocY}, ${endDocY});
      var all = document.body ? document.body.querySelectorAll('*') : [];
      // First gather every element the rectangle touches (bounded), then keep
      // only those that are not an ancestor of another candidate. Testing
      // *direct* children alone is not enough: a wrapper can have a child
      // outside the rectangle while a grandchild sits inside it, and the
      // wrapper would wrongly survive. Descendant-aware filtering is what makes
      // "deepest element wins" true rather than a special case.
      var candidates = [];
      for (var i = 0; i < all.length && candidates.length < 1000; i += 1) {
        var el = all[i];
        if (astraIsSkipped(el) || astraIsOverlay(el)) continue;
        if (!astraIntersects(el, left, top, right, bottom)) continue;
        candidates.push(el);
      }

      var members = [];
      for (var c = 0; c < candidates.length && members.length < 200; c += 1) {
        var candidate = candidates[c];
        var wrapsAnother = false;
        for (var d = 0; d < candidates.length; d += 1) {
          var other = candidates[d];
          if (other !== candidate && candidate.contains(other)) { wrapsAnother = true; break; }
        }
        if (wrapsAnother) continue;
        members.push(astraMember(candidate));
      }

      return { found: members.length > 0, members: members };
    } catch (ex) { return { found: false, members: [], reason: String(ex) }; }
  })()`;
}

/**
 * Declares the preview scheme as privileged.
 *
 * Must be called before `app.whenReady()`. `standard` makes the scheme behave
 * like `http:` — relative URLs resolve against it and it gets a real origin —
 * which is what lets a site's own `./styles.css` and `../assets/logo.png`
 * references work at all. `secure` keeps the document out of mixed-content
 * trouble, `supportFetchAPI` lets project JavaScript fetch its own files, and
 * `corsEnabled` is what allows those cross-origin reads from an opaque origin.
 */
export function registerPreviewScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PREVIEW_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

/** The live canvas surface, or `null` when no project is open. */
export interface CanvasView {
  /**
   * Shows `relativePath` of `root` at `bounds`, reloading only when the file,
   * the revision, or the interaction mode changed. Passing `null` bounds hides
   * the surface.
   */
  show(
    root: string,
    relativePath: string,
    bounds: CanvasBounds | null,
    revision: number,
    mode?: "edit" | "preview",
    zoom?: number,
  ): void;
  /** Hides the surface without destroying it. */
  hide(): void;
  /** Destroys the underlying renderer. */
  destroy(): void;
  /** Places the surface as a child of `parent`, on top of its document. */
  attachTo(parent: BaseWindowContentView): void;
  /** Whether the surface is currently shown. */
  isVisible(): boolean;
  /** The rectangle the surface occupies, or `null` before it is shown. */
  currentBounds(): CanvasBounds | null;
  /** The render scale last applied to the preview (`1` = 100%). */
  currentZoom(): number;
  /** The renderer itself, for the main process and tests. `null` before `show`. */
  readonly contents: WebContentsView["webContents"] | null;
}

/**
 * The slice of `BrowserWindow.contentView` this module needs.
 *
 * Narrowed to a structural type so `canvas-view.ts` never has to name a window
 * it does not own — the entry point passes its own `contentView` in.
 */
export interface BaseWindowContentView {
  addChildView(view: WebContentsView): void;
  removeChildView(view: WebContentsView): void;
}

/**
 * Creates the canvas host.
 *
 * The view is created lazily — a user who never opens a project never pays for
 * a second renderer — and reused for the life of the window, because creating
 * one per file change would thrash the process model for no gain.
 */
export function createCanvasView(): CanvasView {
  let view: WebContentsView | null = null;
  let host: BaseWindowContentView | null = null;
  let loadedRoot: string | null = null;
  let loadedPath: string | null = null;
  let loadedRevision = -1;
  let loadedMode: "edit" | "preview" = "edit";
  let loadedZoom = CANVAS_ZOOM_DEFAULT;
  let visible = false;

  /**
   * The selection set, oldest first (S4). The main process owns it because it
   * is also the party that paints the outlines and reloads the document; a set
   * kept in the preview would die with every reload, and a set kept in the UI
   * would be unable to mark members the UI has not seen.
   */
  let selection: CanvasSelectionMember[] = [];

  /**
   * A layer-tree rebuild is an `await` into the page (S5). A signal arriving
   * while one walk is in flight must not start a parallel walk over the same
   * DOM; it only marks the tree dirty, and the next snapshot is read when the
   * current one has landed. That keeps at most one `executeJavaScript` walk
   * alive no matter how fast the page mutates.
   */
  let treePushInFlight = false;
  let treePushQueued = false;

  /**
   * Bumped whenever the preview document changes identity (navigation, crash,
   * destroy). A hit-test is an `await` into the page, so a task that started
   * against the old document can resolve after the new one is in place. Such a
   * task must not publish selectors that now point at a different page, so it
   * captures the generation and bails when it no longer matches.
   */
  let documentGeneration = 0;

  /**
   * Selection mutations run one at a time. Each is a hit-test round trip into
   * the preview, and a `Shift`+click arriving before the previous paint
   * finished would otherwise read a stale set and drop a member.
   */
  let selectionQueue: Promise<void> = Promise.resolve();

  function enqueueSelection(task: () => Promise<void>): void {
    selectionQueue = selectionQueue.then(task).catch(() => undefined);
  }

  /**
   * Forgets the selection because the document that owned it is gone.
   *
   * Always bumps the generation so an in-flight hit-test is discarded. When
   * `announce` is set and something was selected, the UI is told the set is
   * empty — otherwise it would keep a breadcrumb that points at a page which no
   * longer exists.
   */
  function forgetSelection(announce: boolean): void {
    documentGeneration += 1;
    const hadSelection = selection.length > 0;
    selection = [];
    if (announce && hadSelection) {
      announceSelection(buildSelectionPayload([], "canvas"));
    }
  }

  /** Sends one selection payload to every UI window that is still alive. */
  function announceSelection(payload: CanvasSelectionPayload): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.canvasSelection, payload);
      }
    }
  }

  /** Sends one layer-tree snapshot to every UI window that is still alive. */
  function announceTree(payload: CanvasTreePayload): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.canvasTree, payload);
      }
    }
  }

  /**
   * Rebuilds the layer tree in the preview and pushes it to the UI (S5).
   *
   * The preview only signals *that* the DOM changed; this is the trusted half:
   * the main process walks the document with `executeJavaScript`, validates the
   * reply and pushes the snapshot on `astra:canvas:tree`. A result that belongs
   * to a document which has since gone away is dropped, exactly like a stale
   * hit-test, because its selectors would point at the next page.
   *
   * Failure is not announced: keeping the snapshot the UI already has is more
   * honest than blanking the tree over a transient page error.
   */
  async function pushTree(): Promise<void> {
    const targetView = view;
    if (targetView === null || targetView.webContents.isDestroyed()) return;
    if (!visible) return;

    if (treePushInFlight) {
      treePushQueued = true;
      return;
    }

    treePushInFlight = true;
    const contents = targetView.webContents;
    const generation = documentGeneration;
    try {
      const payload = parseCanvasTreePayload(
        await contents.executeJavaScript(canvasTreeScript()),
      );
      if (payload === null) return;
      if (generation !== documentGeneration) return;
      if (view === null || view.webContents !== contents || contents.isDestroyed()) return;
      if (!visible) return;
      announceTree(payload);
    } catch {
      // The document may have navigated away between the check and the walk.
    } finally {
      treePushInFlight = false;
      if (treePushQueued) {
        treePushQueued = false;
        void pushTree();
      }
    }
  }

  /**
   * Paints `selection` and tells the UI what it now is.
   *
   * `generation` is captured by the caller so a task that lost the race with a
   * document change does not announce stale state after its paint resolves.
   */
  async function publishSelection(
    contents: WebContentsView["webContents"],
    source: CanvasSelectionPayload["source"] = "canvas",
    generation: number = documentGeneration,
  ): Promise<void> {
    await paintOutlines(contents, selection);
    if (generation !== documentGeneration) return;
    announceSelection(buildSelectionPayload(selection, source));
  }

  /**
   * Applies the render scale to the preview.
   *
   * `setZoomFactor` is Chromium's page zoom: layout stays flowing and the
   * document is not rewritten, which is exactly the contract S3 was approved
   * with (zoom = render scale, not an artboard). The value is kept so a reload
   * or renderer recreation can reapply it — Chromium normally preserves zoom per
   * origin, but relying on that would make the toolbar disagree with the canvas
   * after a crash.
   */
  function applyZoom(contents: WebContentsView["webContents"], zoom: number): void {
    if (contents.isDestroyed()) return;
    const factor = clampZoom(zoom);
    loadedZoom = factor;
    if (Math.abs(contents.getZoomFactor() - factor) < 1e-4) return;
    try {
      contents.setZoomFactor(factor);
    } catch {
      // The renderer may be gone between the check and the call.
    }
  }

  async function pushModeToPreview(
    contents: WebContentsView["webContents"],
    mode: "edit" | "preview",
  ): Promise<void> {
    if (contents.isDestroyed()) return;
    try {
      await contents.executeJavaScript(
        `document.dispatchEvent(new CustomEvent("__astra:mode",{detail:${JSON.stringify(mode)}}));`,
      );
    } catch {
      // The document may be gone between the check and the injection.
    }
  }

  /** Builds the view and its hardened session on first use. */
  function ensureView(): WebContentsView {
    if (view !== null && !view.webContents.isDestroyed()) return view;

    // Hardens the partition *and* installs the `astra-preview://` handler on
    // it. Called for its effect: the session is resolved by name from the
    // view's `webPreferences`, which is what makes the two the same session.
    hardenCanvasSession();
    const created = new WebContentsView({
      webPreferences: previewWebPreferences(PREVIEW_PARTITION),
    });

    const contents = created.webContents;
    // The session carries the permission denials; these three cover the routes
    // a session cannot: navigation away from the served document, redirects to
    // somewhere else, and a popup.
    //
    // In-page navigation *within* the project is allowed — clicking a link to
    // another page of the same site is browsing, not an escape, and the host
    // component tells the protocol handler which project is open. Anything that
    // does not address the preview origin is cancelled here; the handler would
    // answer it 404 anyway, but refusing before the request is made is the
    // clearer posture (PRD §11.7).
    contents.on("will-navigate", (event, url) => {
      if (!isPreviewOriginUrl(url)) event.preventDefault();
    });
    contents.on("will-redirect", (event, url) => {
      if (!isPreviewOriginUrl(url)) event.preventDefault();
    });
    contents.on("will-attach-webview", (event) => {
      event.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    // Pinch/visual zoom is not the canvas zoom and would bypass the toolbar's
    // state. Ctrl+wheel is additionally cancelled in the preview preload.
    void contents.setVisualZoomLevelLimits(1, 1);
    contents.on("dom-ready", () => {
      // Both are per-document facts: a reloaded project must come back in the
      // mode and scale the toolbar is showing.
      applyZoom(contents, loadedZoom);
      void pushModeToPreview(contents, loadedMode);
      // A new document invalidates the old selection: its elements no longer
      // exist. Bump the generation so an in-flight hit-test started against the
      // previous document bails, and tell the UI if anything was selected.
      forgetSelection(true);
      // The layer tree is per-document too: push the new structure so the panel
      // does not keep showing the previous page's layers (S5).
      void pushTree();
    });

    // A preview renderer that dies takes the canvas with it: the dead view is
    // detached from the host before being forgotten (a destroyed webContents
    // left in the tree would keep a hole in the window), and the next `show`
    // rebuilds it rather than leaving a blank rectangle over the UI.
    contents.on("render-process-gone", () => {
      if (view !== null && !view.webContents.isDestroyed() && host !== null) {
        host.removeChildView(view);
      }
      view = null;
      loadedRoot = null;
      loadedPath = null;
      loadedRevision = -1;
      loadedMode = "edit";
      loadedZoom = CANVAS_ZOOM_DEFAULT;
      visible = false;
      forgetSelection(true);
      // A dead renderer has no tree; leaving the last snapshot up would describe
      // a document that no longer exists (S5).
      announceTree({ root: null });
    });

    if (host !== null) host.addChildView(created);
    view = created;
    return created;
  }

  // Preview -> main: one click. The main process hit-tests and owns the set.
  try {
    ipcMain.on(IPC_CHANNELS.canvasClick, (_event, payload: CanvasClickPayload) => {
      enqueueSelection(async () => {
        const targetView = view;
        if (targetView === null || targetView.webContents.isDestroyed()) return;
        if (!visible) return;
        const contents = targetView.webContents;
        const generation = documentGeneration;

        const docX = Number((payload as { docX?: unknown })?.docX);
        const docY = Number((payload as { docY?: unknown })?.docY);
        if (!Number.isFinite(docX) || !Number.isFinite(docY)) return;
        const additive = (payload as { shiftKey?: unknown })?.shiftKey === true;

        let hit: CanvasSelectionPayload;
        try {
          hit = (await contents.executeJavaScript(clickScript(docX, docY))) as CanvasSelectionPayload;
        } catch {
          // The document changed under us, or the page threw. Keep the set the
          // UI already shows rather than inventing an empty one.
          if (generation === documentGeneration) {
            announceSelection(buildSelectionPayload(selection, "canvas"));
          }
          return;
        }

        // A navigation during the hit-test means this result describes a page
        // that is no longer the one on screen — publish nothing.
        if (generation !== documentGeneration) return;

        const member = memberFromHit(hit);
        if (member !== null) {
          selection = applyClickSelection(selection, member, additive);
        } else {
          // A click on the background is the gesture that clears a set. A
          // malformed hit (an exception inside the page) is not: leave the set
          // alone rather than erasing a selection over a transient failure.
          const reason = hit?.reason;
          const onBackground =
            reason === "background" ||
            reason === "not-found" ||
            reason === "overlay" ||
            reason === "empty";
          if (onBackground && !additive) selection = [];
        }

        await publishSelection(contents, "canvas", generation);
      });
    });

    // Preview -> main: a completed marquee. Same ownership rule as a click.
    ipcMain.on(IPC_CHANNELS.canvasMarquee, (_event, payload: CanvasMarqueePayload) => {
      enqueueSelection(async () => {
        const targetView = view;
        if (targetView === null || targetView.webContents.isDestroyed()) return;
        if (!visible) return;
        const contents = targetView.webContents;
        const generation = documentGeneration;

        const startDocX = Number((payload as { startDocX?: unknown })?.startDocX);
        const startDocY = Number((payload as { startDocY?: unknown })?.startDocY);
        const endDocX = Number((payload as { endDocX?: unknown })?.endDocX);
        const endDocY = Number((payload as { endDocY?: unknown })?.endDocY);
        if (
          !Number.isFinite(startDocX) ||
          !Number.isFinite(startDocY) ||
          !Number.isFinite(endDocX) ||
          !Number.isFinite(endDocY)
        ) {
          return;
        }
        const additive = (payload as { shiftKey?: unknown })?.shiftKey === true;

        let result: { readonly members?: unknown };
        try {
          result = (await contents.executeJavaScript(
            marqueeScript(startDocX, startDocY, endDocX, endDocY),
          )) as { readonly members?: unknown };
        } catch {
          if (generation === documentGeneration) {
            announceSelection(buildSelectionPayload(selection, "canvas"));
          }
          return;
        }
        if (generation !== documentGeneration) return;

        const incoming = Array.isArray(result?.members) ? result.members : [];
        const members = incoming.filter(isSelectionMember);
        selection = applyMarqueeSelection(selection, members, additive);
        await publishSelection(contents, "canvas", generation);
      });
    });

    // Preview -> main: the document changed (S5). The payload is empty on
    // purpose; only the renderer that owns this view may announce a change, so
    // the UI cannot use this channel to make the main process walk the preview.
    ipcMain.on(IPC_CHANNELS.canvasDomChanged, (event) => {
      const targetView = view;
      if (targetView === null || targetView.webContents.isDestroyed()) return;
      if (event.sender !== targetView.webContents) return;
      if (!visible) return;
      void pushTree();
    });

    ipcMain.handle(IPC_CHANNELS.canvasGetTree, async () => {
      const targetView = view;
      if (targetView === null || targetView.webContents.isDestroyed()) return { root: null };
      if (!visible) return { root: null };
      const contents = targetView.webContents;
      try {
        const payload = parseCanvasTreePayload(
          await contents.executeJavaScript(canvasTreeScript()),
        );
        return payload ?? { root: null };
      } catch {
        return { root: null };
      }
    });

    // UI -> main: select element by selector for two-way sync (FR-C06).
    // A tree click is a single selection: it replaces the set, exactly like a
    // plain canvas click, so the two directions stay symmetrical.
    ipcMain.on(
      IPC_CHANNELS.canvasSelectBySelector,
      (_event, payload: { selector?: string; source?: string } | string) => {
        enqueueSelection(async () => {
          const targetView = view;
          if (targetView === null || targetView.webContents.isDestroyed()) return;
          if (!visible) return;
          const contents = targetView.webContents;
          const generation = documentGeneration;

          const objectPayload = typeof payload === "object" && payload !== null ? payload : null;
          const selector =
            typeof payload === "string" ? payload : (objectPayload?.selector ?? "");
          const rawSource = objectPayload?.source;
          const source: CanvasSelectionPayload["source"] =
            rawSource === "canvas" || rawSource === "programmatic" ? rawSource : "tree";

          if (!selector) {
            selection = [];
            await publishSelection(contents, source, generation);
            return;
          }

          const script = `(function(){
            try {
              ${PAGE_HELPERS}
              var sel = ${JSON.stringify(selector)};
              var el = document.querySelector(sel);
              if (!el) return { found: false, reason: 'not-found', selector: sel };
              // Scroll first, measure second: a rectangle captured before
              // scrollIntoView describes where the element *was*.
              try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
              var member = astraMember(el);
              return {
                found: true,
                selector: sel,
                tagName: member.tagName,
                id: member.id,
                className: member.className,
                rect: member.rect,
                path: member.path
              };
            } catch (ex) { return { found: false, reason: String(ex) }; }
          })();`;

          let result: CanvasSelectionPayload;
          try {
            result = (await contents.executeJavaScript(script)) as CanvasSelectionPayload;
          } catch {
            if (generation === documentGeneration) {
              announceSelection(buildSelectionPayload(selection, source));
            }
            return;
          }
          if (generation !== documentGeneration) return;

          const member = memberFromHit(result);
          selection = member === null ? [] : [member];
          await publishSelection(contents, source, generation);
        });
      },
    );
  } catch {
    // ignore if already registered
  }

  return {
    get contents() {
      return view?.webContents ?? null;
    },

    attachTo(parent) {
      host = parent;
      // A view already built (a window reopened) is re-parented rather than
      // rebuilt, so the renderer survives a window replacement.
      if (view !== null && !view.webContents.isDestroyed()) {
        parent.addChildView(view);
      }
    },

    isVisible() {
      return visible;
    },

    currentBounds() {
      if (view === null || view.webContents.isDestroyed()) return null;
      const bounds = view.getBounds();
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    },

    currentZoom() {
      return loadedZoom;
    },

    show(root, relativePath, bounds, revision, mode = "edit", zoom = CANVAS_ZOOM_DEFAULT) {
      // A hidden request must not build a renderer: the view is created lazily
      // on first display, so "hide the canvas" is never a reason to spend a
      // process.
      if (bounds === null) {
        this.hide();
        return;
      }

      const target = ensureView();
      const contents = target.webContents;

      // Visibility and geometry are cheap; they run on every layout change.
      target.setBounds(toWholePixels(bounds));
      target.setVisible(true);
      visible = true;

      const nextMode = mode === "preview" ? "preview" : "edit";
      const modeChanged = loadedMode !== nextMode;
      loadedMode = nextMode;

      // Zoom is view-only: it never sets `needsLoad`, so changing it must not
      // throw away scroll position, selection, or the loaded document.
      applyZoom(contents, zoom);

      const needsLoad =
        loadedRoot !== root || loadedPath !== relativePath || loadedRevision !== revision;
      if (needsLoad) {
        loadedRoot = root;
        loadedPath = relativePath;
        loadedRevision = revision;
        // The document that owned the selected elements is going away. Bump the
        // generation, drop the set, and tell the UI now: the replacement's
        // `dom-ready` will find an empty set and stay quiet.
        forgetSelection(true);
        // The tree describes the previous document; clear it until the new one
        // is ready (S5). An in-flight rebuild is discarded by the generation.
        announceTree({ root: null });
        // The path is encoded segment by segment, so a file whose *name* contains
        // a slash-like character cannot smuggle a path separator through.
        void contents.loadURL(previewUrlFor(relativePath));
        // dom-ready will push the mode for the newly loaded document.
        return;
      }

      if (modeChanged) {
        void pushModeToPreview(contents, loadedMode);
      }
    },

    hide() {
      if (view === null || view.webContents.isDestroyed()) return;
      if (!visible) return;
      view.setVisible(false);
      visible = false;
    },

    destroy() {
      if (view === null) return;
      if (host !== null && !view.webContents.isDestroyed()) {
        host.removeChildView(view);
      }
      if (!view.webContents.isDestroyed()) {
        // Closing the webContents releases its renderer. `WebContentsView` has
        // no `destroy` of its own: dropping the last reference and closing the
        // contents is what frees the process.
        view.webContents.close();
      }
      view = null;
      loadedRoot = null;
      loadedPath = null;
      loadedRevision = -1;
      loadedMode = "edit";
      loadedZoom = CANVAS_ZOOM_DEFAULT;
      visible = false;
      forgetSelection(true);
      announceTree({ root: null });
    },
  };
}

/**
 * Applies the preview session's hardening and installs the file handler.
 *
 * The handler is registered on *this session's* protocol, not the default
 * module: the preview view runs in its own partition
 * (`PREVIEW_PARTITION`), and the default session's handlers do not apply to
 * it. Registering on the right session is what makes the scheme resolvable
 * inside the sandboxed document at all.
 *
 * Idempotent by asking the session, not by keeping a flag: `fromPartition`
 * hands back the same session every time, and `protocol.handle` throws if a
 * scheme is already registered on it. Rebuilding the view after a renderer
 * crash therefore re-hardens the session without re-registering.
 */
function hardenCanvasSession(): Session {
  const ses = session.fromPartition(PREVIEW_PARTITION, { cache: false });
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);

  if (!ses.protocol.isProtocolHandled(PREVIEW_SCHEME)) {
    ses.protocol.handle(PREVIEW_SCHEME, (request) => answerPreviewRequest(request.url));
  }
  return ses;
}

/** Answers one `astra-preview://` request from the open project, or 404. */
async function answerPreviewRequest(rawUrl: string): Promise<Response> {
  let relativePath: string;
  try {
    relativePath = relativePathFromPreviewUrl(rawUrl);
  } catch {
    return new Response("Not found", { status: 404, headers: securityHeaders() });
  }

  const root = currentRoot();
  if (root === null) {
    return new Response("No project is open", { status: 404, headers: securityHeaders() });
  }

  const answer = await readProjectFile(root, relativePath);
  if (answer.body === undefined) {
    return new Response("Not found", { status: answer.status, headers: answer.headers });
  }
  // `BodyInit` in this lib set does not accept a Node `Buffer` directly; a
  // Blob built from the same bytes is the portable form.
  const blob = new Blob([new Uint8Array(answer.body)], { type: answer.headers["Content-Type"] });
  return new Response(blob, { status: answer.status, headers: answer.headers });
}

/**
 * How the handler learns which project is open.
 *
 * Injected rather than imported so this module keeps no dependency on the
 * session's shape and a test can drive the handler without a live project.
 * The entry point sets it once, to a function that reads the live session.
 */
let rootReader: () => string | null = () => null;

/** Points the preview handler at the project whose files it may serve. */
export function setPreviewRootReader(reader: () => string | null): void {
  rootReader = reader;
}

function currentRoot(): string | null {
  return rootReader();
}
