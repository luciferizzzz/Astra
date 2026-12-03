/**
 * The application menu template.
 *
 * The template is built here as plain data, with no runtime dependency on
 * `electron`, so its shape, its accelerators and the disabled/enabled verdicts
 * for every item can be unit-tested. The entry point (`src/main/index.ts`) is
 * what actually hands it to `Menu.buildFromTemplate`.
 *
 * The guiding rule is the same one the toolbar follows: an item whose feature
 * does not exist yet is rendered **disabled**, not hidden. A menu that silently
 * omits "Open Project" reads as a build that cannot open projects; a greyed-out
 * item reads as a build that will. Only the items that genuinely work today are
 * enabled — Open/Close Project, Settings, Exit, About, the viewport presets, the
 * panel toggles, the preview toggle and the canvas zoom controls. See PRD §9.3
 * and FR-A02.
 */

import type { MenuItemConstructorOptions } from "electron";
import { MENU_COMMANDS, type MenuCommand } from "../shared/ipc";

export interface MenuHandlers {
  /** Open the renderer's settings surface. */
  onOpenSettings: () => void;
  /** Show the About dialog. */
  onAbout: () => void;
  /** Forward a renderer-owned command (projects, panels, viewport, zoom, preview). */
  onCommand: (command: MenuCommand) => void;
}

export interface MenuBuildOptions {
  readonly handlers: MenuHandlers;
  /** Adds Reload and Developer Tools. Never true in a packaged build. */
  readonly isDevelopment: boolean;
  /**
   * Whether a project is currently open.
   *
   * "Close Project" is meaningless without one and is greyed out until there is.
   * "Open Project…" stays live either way: opening a second folder is how a user
   * switches projects, and the session replaces the first. Defaults to `false`
   * so a caller that does not track projects gets the conservative menu.
   */
  readonly hasProject?: boolean;
  /** Defaults to the running platform; overridable so tests can pin it. */
  readonly platform?: NodeJS.Platform;
}

/**
 * A greyed-out item that documents a feature on the roadmap.
 *
 * `accelerator` is still declared so the shortcut appears next to the label:
 * seeing `Ctrl+S` on a disabled "Save" tells the user the action exists and is
 * coming, which is truer than an empty menu.
 */
function comingSoon(label: string, accelerator?: string): MenuItemConstructorOptions {
  return accelerator ? { label, accelerator, enabled: false } : { label, enabled: false };
}

export function buildMenuTemplate(options: MenuBuildOptions): MenuItemConstructorOptions[] {
  const { handlers, isDevelopment } = options;
  const platform = options.platform ?? process.platform;
  const hasProject = options.hasProject ?? false;

  const fileMenu: MenuItemConstructorOptions = {
    label: "File",
    submenu: [
      comingSoon("New File"),
      {
        label: "Open Project…",
        accelerator: "CmdOrCtrl+O",
        enabled: true,
        click: () => handlers.onCommand(MENU_COMMANDS.openProject),
      },
      {
        label: "Close Project",
        enabled: hasProject,
        click: () => handlers.onCommand(MENU_COMMANDS.closeProject),
      },
      { type: "separator" },
      comingSoon("Save", "CmdOrCtrl+S"),
      comingSoon("Save All", "CmdOrCtrl+Shift+S"),
      { type: "separator" },
      {
        label: "Settings…",
        accelerator: "CmdOrCtrl+,",
        click: () => handlers.onOpenSettings(),
      },
      { type: "separator" },
      // The OS already offers this; keeping it here matches FR-A02 and gives a
      // menu path for users who expect one.
      { label: "Exit", role: "quit" },
    ],
  };

  const editMenu: MenuItemConstructorOptions = {
    label: "Edit",
    submenu: [
      comingSoon("Undo", "CmdOrCtrl+Z"),
      comingSoon("Redo", "CmdOrCtrl+Shift+Z"),
      { type: "separator" },
      comingSoon("Find…", "CmdOrCtrl+F"),
    ],
  };

  const viewMenu: MenuItemConstructorOptions = {
    label: "View",
    submenu: [
      {
        label: "Desktop",
        accelerator: "CmdOrCtrl+1",
        click: () => handlers.onCommand(MENU_COMMANDS.viewportDesktop),
      },
      {
        label: "Tablet",
        accelerator: "CmdOrCtrl+2",
        click: () => handlers.onCommand(MENU_COMMANDS.viewportTablet),
      },
      {
        label: "Mobile",
        accelerator: "CmdOrCtrl+3",
        click: () => handlers.onCommand(MENU_COMMANDS.viewportMobile),
      },
      { type: "separator" },
      // S3 made the canvas real, so in/out/actual size are live. "Zoom to Fit"
      // needs a measured content width from the preview and is still deferred.
      comingSoon("Zoom to Fit"),
      {
        label: "Actual Size",
        accelerator: "CmdOrCtrl+0",
        click: () => handlers.onCommand(MENU_COMMANDS.zoomReset),
      },
      {
        label: "Zoom In",
        accelerator: "CmdOrCtrl+Plus",
        click: () => handlers.onCommand(MENU_COMMANDS.zoomIn),
      },
      {
        label: "Zoom Out",
        accelerator: "CmdOrCtrl+-",
        click: () => handlers.onCommand(MENU_COMMANDS.zoomOut),
      },
      { type: "separator" },
      {
        label: "Toggle Sidebar",
        click: () => handlers.onCommand(MENU_COMMANDS.toggleSidebar),
      },
      {
        label: "Toggle Inspector",
        click: () => handlers.onCommand(MENU_COMMANDS.toggleInspector),
      },
      {
        label: "Toggle Code Editor",
        click: () => handlers.onCommand(MENU_COMMANDS.toggleEditor),
      },
      { type: "separator" },
      {
        label: "Toggle Preview",
        accelerator: "CmdOrCtrl+P",
        click: () => handlers.onCommand(MENU_COMMANDS.togglePreview),
      },
      ...(isDevelopment
        ? ([
            { type: "separator" },
            { label: "Reload", role: "reload" },
            { label: "Toggle Developer Tools", role: "toggleDevTools" },
          ] satisfies MenuItemConstructorOptions[])
        : []),
    ],
  };

  const helpMenu: MenuItemConstructorOptions = {
    label: "Help",
    submenu: [
      {
        label: "About Astra",
        click: () => handlers.onAbout(),
      },
    ],
  };

  // macOS puts an application menu first; the same handlers appear there.
  const appMenu: MenuItemConstructorOptions = {
    label: "Astra",
    submenu: [
      { label: "About Astra", role: "about" },
      { type: "separator" },
      {
        label: "Settings…",
        accelerator: "CmdOrCtrl+,",
        click: () => handlers.onOpenSettings(),
      },
      { type: "separator" },
      { label: "Quit Astra", role: "quit" },
    ],
  };

  return platform === "darwin"
    ? [appMenu, fileMenu, editMenu, viewMenu, helpMenu]
    : [fileMenu, editMenu, viewMenu, helpMenu];
}
