import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  nativeTheme,
  session,
  type OpenDialogOptions,
} from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { IPC_CHANNELS, MENU_COMMANDS, type MenuCommand, type ProjectFsEvent } from "../shared/ipc";
import type { SettingsTheme } from "../shared/settings";
import { createCanvasView, registerPreviewScheme, setPreviewRootReader } from "./canvas-view";
import { registerIpcHandlers } from "./ipc";
import { buildMenuTemplate } from "./menu";
import { openPreview } from "./preview";
import { createProjectSession } from "./project-session";
import { hardenSession, hardenWebContents } from "./security";
import { createSettingsStore } from "./settings-store";
import { instanceRole, secondInstanceAction } from "./single-instance";
import type { TrustedRendererTarget } from "./trusted-url";

/**
 * Astra's Electron entry point.
 *
 * The process model is deliberately narrow: one main process that owns the
 * filesystem, one sandboxed renderer that owns nothing. The preview surface
 * becomes its own process later (PRD §11.2) and must never share this window.
 */

// Electron keeps a window alive only while a JavaScript reference to it exists.
let mainWindow: BrowserWindow | null = null;

/**
 * One process owns a given `userData` directory. The lock is taken before the
 * project session, canvas, scheme, or window exist, so a rejected launch never
 * touches Chromium's cache. The incumbent answers by surfacing its own window.
 */
const role = instanceRole(app.requestSingleInstanceLock());
if (role === "secondary") {
  app.quit();
} else {
  app.on("second-instance", () => {
    const window = mainWindow;
    const action = secondInstanceAction({
      present: window !== null,
      minimized: window?.isMinimized() ?? false,
      destroyed: window?.isDestroyed() ?? true,
    });
    if (action === "ignore") return;
    if (action === "restore-and-focus") window?.restore();
    window?.focus();
  });
}

/**
 * The open project, if any. Created at module scope so the quit path can stop
 * its watcher even if the window never opened.
 */
const project = createProjectSession({
  // Verified external changes are forwarded to the renderer as data; deciding
  // what they mean (quiet reload vs. conflict prompt) is the sync layer's job.
  onChanges: (changes) => {
    sendToRenderer(IPC_CHANNELS.projectFsEvent, { changes } satisfies ProjectFsEvent);
  },
  onWatcherFallback: (reason) => {
    console.warn(`[astra] filesystem watcher fell back to polling: ${reason}`);
  },
});

/**
 * The canvas preview: a second, untrusted renderer laid over the UI window.
 *
 * Created at module scope so the `will-quit` path can destroy it alongside the
 * project, and so the read handler has a single owner. It paints nothing until
 * the UI reports a rectangle — see `canvas-view.ts`.
 */
const canvas = createCanvasView();
// The handler serves only the open project, measured at request time rather
// than captured once, so switching projects cannot leave it pointing at the old
// root.
setPreviewRootReader(() => project.root);

/**
 * Where the renderer lives.
 *
 * `electron-vite` points `ELECTRON_RENDERER_URL` at the Vite dev server when
 * running `npm run dev`. In a packaged build there is no server, and the
 * renderer is read from `file://` inside `out/renderer`.
 */
function resolveRendererTarget(): TrustedRendererTarget {
  const devServerUrl = process.env["ELECTRON_RENDERER_URL"];
  const fileUrl = pathToFileURL(join(__dirname, "../renderer/index.html")).toString();

  return devServerUrl ? { devServerUrl, fileUrl } : { fileUrl };
}

/**
 * The surface colour for a theme, in the same values the renderer's tokens use.
 *
 * Painted before the renderer has loaded, so the window matches the interface
 * the moment it appears instead of flashing the wrong background.
 */
function surfaceColorFor(theme: SettingsTheme): string {
  const dark = theme === "dark" || (theme === "system" && nativeTheme.shouldUseDarkColors);
  return dark ? "#0a0a0b" : "#f4f4f5";
}

/**
 * The window icon, for development only.
 *
 * A packaged window inherits its icon from the executable (which electron-builder
 * takes from `resources/icon.ico`), but during `npm run dev` the host is
 * `electron.exe` — so the window would wear the default Electron icon. Point it
 * at the real file instead; absent or unset, packaged builds are untouched.
 */
function devWindowIcon(): string | undefined {
  if (app.isPackaged) return undefined;
  const icon = join(app.getAppPath(), "resources", "icon.ico");
  return existsSync(icon) ? icon : undefined;
}

function createMainWindow(target: TrustedRendererTarget, backgroundColor: string): BrowserWindow {
  const window = new BrowserWindow({
    title: "Astra",
    icon: devWindowIcon(),
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    center: true,
    // Revealed on `ready-to-show`, so the user never sees a blank frame.
    show: false,
    // Matches --color-surface-0 for the stored theme, so the first painted frame
    // is never the wrong colour.
    backgroundColor,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      // `sandbox` is what makes the preload meaningful: with it on, the
      // renderer has no Node.js at all and the preload can only require a
      // fixed set of builtins. See PRD §14.4 (SEC-016, SEC-017).
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      spellcheck: false,
    },
  });

  window.once("ready-to-show", () => window.show());
  hardenWebContents(window.webContents, target);

  // The canvas is a child view of this window, not a region of its document:
  // it is composited on top of the UI, and the UI tells us where (PRD §11.2).
  canvas.attachTo(window.contentView);

  if (target.devServerUrl) {
    void window.loadURL(`${target.devServerUrl}/`);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"));
  }

  return window;
}

/**
 * Forwards a message to the renderer, if it is still there.
 *
 * The menu and the filesystem watcher both live in the main process, but what
 * they report — a click, a changed file — is renderer business. Guarded on
 * `isDestroyed` because both can outlive the window for a moment.
 */
function sendToRenderer(channel: string, payload: unknown): void {
  const contents = mainWindow?.webContents;
  if (contents && !contents.isDestroyed()) {
    contents.send(channel, payload);
  }
}

/** Forwards a menu command to the renderer. */
function sendMenuCommand(command: MenuCommand): void {
  sendToRenderer(IPC_CHANNELS.menuCommand, command);
}

/**
 * Shows the operating system's folder picker.
 *
 * The renderer cannot open a native dialog, and it must never invent an absolute
 * path, so "Open Project" is answered here: this is the only place an absolute
 * path is produced. What the user picks is still only a *candidate* — the open
 * handler validates its shape and the adapter resolves and contains it before a
 * byte is read.
 */
async function pickProjectFolder(): Promise<string | null> {
  const options: OpenDialogOptions = {
    title: "Open Project",
    buttonLabel: "Open Project",
    properties: ["openDirectory"],
  };

  // Parented to the window when there is one, so the dialog is modal to it.
  const result =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);

  if (result.canceled) return null;
  return result.filePaths[0] ?? null;
}

/** The About dialog — deliberately plain, and always offline. */
async function showAboutDialog(): Promise<void> {
  const options = {
    type: "info" as const,
    title: "About Astra",
    message: `Astra ${app.getVersion()}`,
    detail:
      "Local-first desktop visual web designer.\n" +
      "Design visually — and own your code.\n\n" +
      "No account. No telemetry. Nothing leaves your machine.",
    buttons: ["Close"],
    noLink: true,
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    await dialog.showMessageBox(mainWindow, options);
  } else {
    await dialog.showMessageBox(options);
  }
}

/**
 * Installs the native application menu (FR-A02).
 *
 * Re-run whenever a project opens or closes: the menu is the main process's own
 * view of its own session, so "Close Project" is greyed out exactly when there is
 * nothing to close. That is main-process state, not a mirror of the renderer's.
 */
function installApplicationMenu(): void {
  const template = buildMenuTemplate({
    // Reload and DevTools only make sense against the dev server.
    isDevelopment: !app.isPackaged,
    hasProject: project.root !== null,
    handlers: {
      onOpenSettings: () => sendMenuCommand(MENU_COMMANDS.openSettings),
      onAbout: () => void showAboutDialog(),
      onCommand: (command) => sendMenuCommand(command),
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  if (role === "secondary") return;
  const target = resolveRendererTarget();
  const settings = createSettingsStore(app.getPath("userData"));

  hardenSession(session.defaultSession);
  registerIpcHandlers(target, settings, project, {
    pickProjectFolder,
    // The menu's enabled state follows the session, so it is re-installed
    // whenever that session changes — including after a *failed* open, which
    // still leaves the previous project closed.
    refreshMenu: installApplicationMenu,
    canvas,
  });

  // Installed before anything is awaited, not after. The menu needs neither the
  // stored settings nor the window — a click resolves `mainWindow` at the moment
  // it is pressed — so queuing it behind `settings.read()` would leave a window
  // at the ready in which the application has no menu at all.
  installApplicationMenu();

  // Read the stored theme once so the window's first frame already matches it.
  const stored = await settings.read();
  const backgroundColor = surfaceColorFor(stored.theme);
  mainWindow = createMainWindow(target, backgroundColor);

  // macOS convention: reopen the window when the dock icon is clicked.
  app.on("activate", () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      mainWindow = createMainWindow(target, backgroundColor);
    }
  });
});

/**
 * Test-only hook for the Phase 0 sandbox spike.
 *
 * Playwright drives the main process through `app.evaluate`, which cannot reach
 * into this module's scope. When `ASTRA_E2E=1` the entry point publishes a
 * single function on `globalThis` so `e2e/sandbox.spec.ts` can open a preview of
 * a hostile fixture and probe it. The hook is inert in every normal run.
 */
function installPreviewTestSeam(): void {
  if (process.env["ASTRA_E2E"] !== "1") {
    return;
  }
  const scope = globalThis as {
    __astraOpenPreview?: (url: string) => number;
    __astraCanvas?: () => {
      url: string | null;
      visible: boolean;
      bounds: { x: number; y: number; width: number; height: number } | null;
      webContentsId: number | null;
      zoom: number;
    };
  };
  scope.__astraOpenPreview = (url) => openPreview(url).id;
  // The canvas lives in the main process, so a test cannot find its renderer by
  // asking Playwright for pages. This publishes the facts a test needs — where
  // it is, what it loaded, whether it is showing — and nothing else.
  scope.__astraCanvas = () => {
    const contents = canvas.contents;
    return {
      url: contents?.getURL() ?? null,
      visible: canvas.isVisible(),
      bounds: canvas.currentBounds(),
      webContentsId: contents?.id ?? null,
      zoom: canvas.currentZoom(),
    };
  };
}

// Installed at module load rather than inside `whenReady`, so a test that
// evaluates the main process as soon as it launches cannot miss it.
installPreviewTestSeam();

app.on("window-all-closed", () => {
  mainWindow = null;
  if (process.platform !== "darwin") app.quit();
});

// Best effort: the process is on its way out, so the watcher's handles would
// be released by the OS anyway. Closing here keeps a dev relaunch from racing
// a stale watcher against the same project files.
app.on("will-quit", () => {
  void project.close();
  canvas.destroy();
});

// Declared before the app is ready, which is the only moment Electron accepts
// a privileged scheme (PRD §11.7: the preview is served from a scheme with no
// meaning outside the open project). A rejected second launch skips it.
if (role === "primary") registerPreviewScheme();

// Belt and braces. This fires while `new BrowserWindow()` is still constructing,
// so it applies to every window — including any added later — before that window
// is ever shown. `createMainWindow` then installs the refined policy on top.
app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => event.preventDefault());
});
