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
import { IPC_CHANNELS, type CanvasClickPayload, type CanvasSelectionPayload } from "../shared/ipc";
import type { CanvasBounds } from "../shared/ipc";
import { CANVAS_ZOOM_DEFAULT, clampZoom } from "../shared/zoom";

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
 * The element the canvas injects into the project document to mark a selection.
 *
 * The outline has to live *inside* the preview renderer, not in the UI document:
 * the view is composited above the window's web contents, so an absolutely
 * positioned `<div>` in `Canvas.tsx` would always be hidden behind the site it
 * is supposed to mark. Painting it here also means the coordinates come from
 * the document that measured them — no DIP/CSS-pixel conversion, no lag while
 * the UI re-renders.
 *
 * Nothing about this element touches the project's own files: it is created at
 * runtime, has `pointer-events: none`, and disappears with the document.
 */
const OUTLINE_ELEMENT_ID = "__astra_selection_outline";

/** The label a selection's outline carries, e.g. `section#hero`. */
function outlineLabel(selection: CanvasSelectionPayload): string {
  const tag = (selection.tagName ?? "").toLowerCase();
  if (tag === "") return "";
  return selection.id ? `${tag}#${selection.id}` : tag;
}

/** Script that replaces (or clears) the in-canvas selection outline. */
function outlineScript(selection: CanvasSelectionPayload): string {
  return `(function(){
    var id = ${JSON.stringify(OUTLINE_ELEMENT_ID)};
    var previous = document.getElementById(id);
    if (previous && previous.parentNode) previous.parentNode.removeChild(previous);
    var rect = ${JSON.stringify(selection.rect ?? null)};
    var label = ${JSON.stringify(outlineLabel(selection))};
    if (!rect || !document.documentElement) return false;

    var box = document.createElement('div');
    box.id = id;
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

    if (label) {
      var tag = document.createElement('span');
      tag.textContent = label;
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
    return true;
  })()`;
}

/**
 * Paints the selection outline inside the preview.
 *
 * Failure is swallowed on purpose: an outline is feedback, never a gate. If the
 * document navigated away between hit-test and paint, the selection has already
 * been reported to the UI and must not be turned into an error it never caused.
 */
async function paintOutline(
  contents: WebContentsView["webContents"],
  selection: CanvasSelectionPayload,
): Promise<void> {
  try {
    await contents.executeJavaScript(outlineScript(selection));
  } catch {
    // cosmetic only
  }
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
    });

    if (host !== null) host.addChildView(created);
    view = created;
    return created;
  }

  // Listen for clicks from preview preload
  try {
    ipcMain.on(IPC_CHANNELS.canvasClick, async (_event, payload: CanvasClickPayload) => {
      const targetView = view;
      if (targetView === null || targetView.webContents.isDestroyed()) return;
      if (!visible) return;
      const contents = targetView.webContents;

      // Hit-test: find element at coordinates. Run in page context.
      const docX = Number((payload as { docX?: unknown }).docX);
      const docY = Number((payload as { docY?: unknown }).docY);
      if (!Number.isFinite(docX) || !Number.isFinite(docY)) return;
      const script = `(function(){
        try {
          var docX = ${docX};
          var docY = ${docY};
          var x = docX - window.scrollX;
          var y = docY - window.scrollY;
          var el = document.elementFromPoint(x, y);
          if (!el) return {found:false, reason:"not-found"};
          // Build a simple selector/path
          function selector(e){
            if (!e || e === document.documentElement) return e.tagName.toLowerCase();
            var name = e.tagName.toLowerCase();
            if (e.id) return name + '#' + e.id;
            var p = e.parentElement;
            if (!p) return name;
            var idx = 1;
            var sib = e.previousElementSibling;
            while(sib){ if(sib.tagName===e.tagName) idx++; sib = sib.previousElementSibling; }
            return selector(p) + ' > ' + name + ':nth-of-type(' + idx + ')';
          }
          function path(e, acc){
            if (!e || e === document.body || e === document.documentElement) { acc.unshift(e.tagName.toLowerCase()); return acc; }
            acc.unshift(e.tagName.toLowerCase() + (e.id?('#'+e.id):''));
            return path(e.parentElement, acc);
          }
          var r = el.getBoundingClientRect();
          return {
            found: true,
            selector: selector(el),
            tagName: el.tagName,
            id: el.id || null,
            className: el.getAttribute('class'),
            rect: {x: r.left, y: r.top, width: r.width, height: r.height},
            path: path(el, [])
          };
        } catch(ex){ return {found:false, reason:String(ex)}; }
      })();`;

      try {
        const result = (await contents.executeJavaScript(script)) as CanvasSelectionPayload;
        // Paint before announcing: the UI and the canvas then show the same
        // element by the time the tree and inspector update.
        if (result?.found) await paintOutline(contents, result);
        // Send to all BrowserWindows (renderer)
        const wins = BrowserWindow.getAllWindows();
        for (const w of wins) {
          if (!w.isDestroyed()) {
            w.webContents.send(IPC_CHANNELS.canvasSelection, result);
          }
        }
      } catch {
        const wins = BrowserWindow.getAllWindows();
        for (const w of wins) {
          if (!w.isDestroyed()) {
            w.webContents.send(IPC_CHANNELS.canvasSelection, { found: false, reason: "error" });
          }
        }
      }
    });

    ipcMain.handle(IPC_CHANNELS.canvasGetTree, async () => {
      const targetView = view;
      if (targetView === null || targetView.webContents.isDestroyed()) return { root: null };
      if (!visible) return { root: null };
      const contents = targetView.webContents;
      const script = `(function(){
        try {
          function sel(x){
            if(!x || x === document.documentElement) return x.tagName.toLowerCase();
            var name = x.tagName.toLowerCase();
            if(x.id) return name + '#' + x.id;
            var p = x.parentElement;
            if(!p) return name;
            var idx=1; var sib=x.previousElementSibling;
            while(sib){ if(sib.tagName===x.tagName) idx++; sib=sib.previousElementSibling; }
            return sel(p)+' > '+name+':nth-of-type('+idx+')';
          }
          function build(e){
            if(!e) return null;
            var tag = e.tagName.toLowerCase();
            if(tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'link' || tag === 'head') return null;
            var node = {
              tagName: e.tagName,
              id: e.id || null,
              className: e.getAttribute('class'),
              selector: sel(e),
              children: []
            };
            var kids = e.children || [];
            for(var i=0;i<kids.length;i++){
              var c = build(kids[i]);
              if(c) node.children.push(c);
            }
            return node;
          }
          var root = document.body || document.documentElement;
          return { root: build(root) };
        }catch(ex){ return { root: null }; }
      })();`;
      try {
        return await contents.executeJavaScript(script);
      } catch {
        return { root: null };
      }
    });

    // UI -> main: select element by selector for two-way sync (FR-C06)
    ipcMain.on(IPC_CHANNELS.canvasSelectBySelector, async (_event, payload: { selector?: string; source?: string } | string) => {
      const targetView = view;
      if (targetView === null || targetView.webContents.isDestroyed()) return;
      if (!visible) return;
      const contents = targetView.webContents;
      const selector = typeof payload === "string" ? payload : (payload?.selector || "");
      const source = typeof payload === "object" && payload?.source ? payload.source : "tree";
      if (!selector) {
        const wins = BrowserWindow.getAllWindows();
        for (const w of wins) {
          if (!w.isDestroyed()) {
            w.webContents.send(IPC_CHANNELS.canvasSelection, { found: false, reason: "empty-selector", source: source as any });
          }
        }
        return;
      }
      const script = `(function(){
        try {
          var sel = ${JSON.stringify(selector)};
          var el = document.querySelector(sel);
          if (!el) return {found:false, reason:"not-found", selector: sel};
          function buildPath(e, acc){
            if (!e || e === document.body || e === document.documentElement) { acc.unshift(e.tagName.toLowerCase()); return acc; }
            acc.unshift(e.tagName.toLowerCase() + (e.id?('#'+e.id):''));
            return buildPath(e.parentElement, acc);
          }
          // Scroll first, measure second: a rectangle captured before
          // scrollIntoView describes where the element *was*.
          try { el.scrollIntoView({block:'nearest', inline:'nearest'}); } catch(e){}
          var r = el.getBoundingClientRect();
          return {
            found: true,
            selector: sel,
            tagName: el.tagName,
            id: el.id || null,
            className: el.getAttribute('class'),
            rect: {x: r.left, y: r.top, width: r.width, height: r.height},
            path: buildPath(el, [])
          };
        } catch(ex){ return {found:false, reason:String(ex)}; }
      })();`;
      try {
        const result = (await contents.executeJavaScript(script)) as CanvasSelectionPayload;
        if (result?.found) await paintOutline(contents, result);
        const wins = BrowserWindow.getAllWindows();
        for (const w of wins) {
          if (!w.isDestroyed()) {
            w.webContents.send(IPC_CHANNELS.canvasSelection, { ...result, source: source as any });
          }
        }
      } catch {
        const wins = BrowserWindow.getAllWindows();
        for (const w of wins) {
          if (!w.isDestroyed()) {
            w.webContents.send(IPC_CHANNELS.canvasSelection, { found: false, reason: "error", source: source as any });
          }
        }
      }
    });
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
