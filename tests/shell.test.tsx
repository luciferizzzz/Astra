import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import { useAppStore } from "@/store/app-store";
import { useProjectStore } from "@/store/project-store";
import { MENU_COMMANDS } from "../src/shared/ipc";
import { DEFAULT_SETTINGS } from "../src/shared/settings";

/**
 * The Phase 1 shell: the regions exist, are named for assistive tech, and the
 * behaviour that is real — the sidebar's section switch, the viewport presets,
 * the preview toggle and the settings dialog — works.
 *
 * The store is a module singleton, so each test starts from a known shell shape;
 * otherwise a viewport chosen in one test would leak into the next.
 */
beforeEach(() => {
  Reflect.deleteProperty(window, "astra");
  delete document.documentElement.dataset["theme"];
  useAppStore.setState({
    settings: DEFAULT_SETTINGS,
    settingsOpen: false,
    panels: { sidebar: true, inspector: true, editor: true },
    sidebarCollapsed: false,
    viewport: "desktop",
    mode: "edit",
    zoom: 1,
  });
  useProjectStore.setState({
    root: null,
    name: null,
    entriesByDirectory: {},
    expanded: {},
    selectedPath: null,
    openFile: null,
    entryPoint: null,
    fileIssue: null,
    notice: null,
    opening: false,
    error: null,
  } as any);
});

describe("App shell", () => {
  it("renders every editor region", () => {
    render(<App />);

    expect(screen.getByRole("banner", { name: "Toolbar" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Sidebar" })).toBeInTheDocument();
    expect(screen.getByRole("main", { name: "Canvas" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Inspector" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Code editor" })).toBeInTheDocument();
    expect(screen.getByRole("contentinfo", { name: "Status bar" })).toBeInTheDocument();
  });

  it("brands the toolbar with the Astra logo and title", () => {
    const { container } = render(<App />);

    expect(screen.getByRole("heading", { name: "Astra" })).toBeInTheDocument();
    expect(container.querySelector("header img")).not.toBeNull();
  });

  it("keeps the controls whose features do not exist yet inert", () => {
    render(<App />);

    expect(screen.getByRole("button", { name: /open a project folder/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /undo the last change/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /redo the last undone change/i })).toBeDisabled();
  });

  it("enables the controls that do work today", () => {
    render(<App />);

    expect(screen.getByRole("button", { name: /preview at tablet width/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /toggle the preview/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /open application settings/i })).toBeEnabled();
  });

  it("switches sidebar sections and names each empty state", () => {
    render(<App />);

    expect(screen.getByText(/open a project folder to see its files here/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Components" }));
    expect(screen.getByRole("tab", { name: "Components" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(/No canvas tree yet/i)).toBeInTheDocument();
  });

  it("summarises settings in the sidebar instead of duplicating the form", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));

    expect(screen.getByText("Theme")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /open settings/i })).toBeInTheDocument();
  });

  it("prompts for a selection in the inspector and a file in the editor", () => {
    render(<App />);

    expect(screen.getByText(/select an element on the canvas/i)).toBeInTheDocument();
    expect(screen.getByText(/open a file to edit its source/i)).toBeInTheDocument();
    expect(screen.getByText(/open a project folder to begin/i)).toBeInTheDocument();
  });
});

describe("App shell — viewport and preview", () => {
  it("sizes and labels the canvas from the active viewport preset", () => {
    render(<App />);

    expect(screen.getByTestId("canvas-viewport")).toHaveTextContent("Desktop");

    fireEvent.click(screen.getByRole("button", { name: /preview at tablet width/i }));

    expect(screen.getByTestId("canvas-viewport")).toHaveTextContent("Tablet");
    expect(screen.getByTestId("status-viewport")).toHaveTextContent("Tablet · 768px");
    expect(screen.getByRole("button", { name: /preview at tablet width/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("toggles the canvas between edit and preview mode", () => {
    render(<App />);

    expect(screen.getByTestId("canvas-mode")).toHaveTextContent("edit");

    fireEvent.click(screen.getByRole("button", { name: /toggle the preview/i }));

    expect(screen.getByTestId("canvas-mode")).toHaveTextContent("preview");
    expect(screen.getByTestId("status-mode")).toHaveTextContent("preview");
  });

  it("steps the canvas zoom and resets it to actual size", () => {
    render(<App />);

    expect(screen.getByTestId("canvas-zoom")).toHaveTextContent("100%");

    fireEvent.click(screen.getByRole("button", { name: /^zoom in$/i }));
    expect(screen.getByTestId("canvas-zoom")).toHaveTextContent("110%");

    fireEvent.click(screen.getByRole("button", { name: /^zoom out$/i }));
    expect(screen.getByTestId("canvas-zoom")).toHaveTextContent("100%");

    fireEvent.click(screen.getByRole("button", { name: /^zoom in$/i }));
    fireEvent.click(screen.getByTestId("canvas-zoom"));
    expect(screen.getByTestId("canvas-zoom")).toHaveTextContent("100%");
  });

  it("applies zoom commands forwarded from the menu", () => {
    act(() => {
      useAppStore.getState().runCommand(MENU_COMMANDS.zoomIn);
    });
    expect(useAppStore.getState().zoom).toBe(1.1);

    act(() => {
      useAppStore.getState().runCommand(MENU_COMMANDS.zoomReset);
    });
    expect(useAppStore.getState().zoom).toBe(1);

    act(() => {
      useAppStore.getState().runCommand(MENU_COMMANDS.zoomOut);
    });
    expect(useAppStore.getState().zoom).toBe(0.9);
  });

  it("reports the zoom factor with the surface rectangle", async () => {
    const setCanvasSurface = vi.fn().mockResolvedValue({ shown: true, relativePath: "index.html" });
    Reflect.set(window, "astra", {
      ping: async () => ({ pong: true, nonce: "renderer-ready" }),
      getAppVersion: async () => "0.1.0",
      setCanvasSurface,
    });
    useProjectStore.setState({ root: "C:\\Projects\\site", entryPoint: "index.html" });

    render(<App />);
    await vi.waitFor(() => {
      expect(setCanvasSurface).toHaveBeenCalled();
    });
    expect(setCanvasSurface.mock.calls.at(-1)?.[0].zoom).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: /^zoom in$/i }));
    await vi.waitFor(() => {
      expect(setCanvasSurface.mock.calls.at(-1)?.[0].zoom).toBe(1.1);
    });
  });
});

describe("App shell — entry point", () => {
  it("shows the entry page and opens it when clicked", async () => {
    const read = vi.fn().mockResolvedValue({
      relativePath: "index.html",
      text: "<!doctype html><title>Home</title>",
      hash: "d".repeat(64),
    });
    Reflect.set(window, "astra", {
      ping: async () => ({ pong: true, nonce: "renderer-ready" }),
      getAppVersion: async () => "0.1.0",
      pickProjectFolder: async () => "C:\\Projects\\site",
      projectOpen: async () => ({
        root: "C:\\Projects\\site",
        entries: [{ name: "index.html", relativePath: "index.html", kind: "file" }],
      }),
      projectReadFile: read,
    });

    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /open a project folder/i }));

    const entry = await screen.findByTestId("entry-point");
    expect(entry).toHaveTextContent("Entry: index.html");

    fireEvent.click(entry);
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledWith("index.html");
    });
    expect(screen.getByText(/<title>Home<\/title>/)).toBeInTheDocument();
  });

  it("says so honestly when the project has no entry page", async () => {
    Reflect.set(window, "astra", {
      ping: async () => ({ pong: true, nonce: "renderer-ready" }),
      getAppVersion: async () => "0.1.0",
      pickProjectFolder: async () => "C:\\Projects\\plain",
      projectOpen: async () => ({
        root: "C:\\Projects\\plain",
        entries: [{ name: "about.html", relativePath: "about.html", kind: "file" }],
      }),
    });

    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /open a project folder/i }));

    expect(await screen.findByTestId("no-entry-point")).toHaveTextContent("No entry page");
  });
});

describe("App shell — sidebar collapse", () => {
  it("collapses to an icon rail and expands again", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));

    expect(screen.getByRole("button", { name: "Expand sidebar" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByRole("tab", { name: "Files" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Sidebar sections" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Sidebar" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));

    expect(screen.getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");
  });

  it("expands and activates the section picked from the rail", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(screen.queryByRole("button", { name: "Expand sidebar" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Theme")).toBeInTheDocument();
  });

  it("keeps collapsing separate from the menu that hides the sidebar", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(screen.getByRole("complementary", { name: "Sidebar" })).toBeInTheDocument();

    act(() => useAppStore.getState().togglePanel("sidebar"));
    expect(screen.queryByRole("complementary", { name: "Sidebar" })).toBeNull();
  });
});

describe("App shell — settings dialog", () => {
  it("opens from the toolbar and closes from a button", () => {
    render(<App />);

    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /open application settings/i }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /close settings/i }));
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });

  it("closes on Escape", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: /open application settings/i }));
    fireEvent.keyDown(window, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });

  it("closes when the backdrop is clicked but not when the dialog is", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: /open application settings/i }));
    const dialog = screen.getByRole("dialog", { name: "Settings" });

    fireEvent.mouseDown(dialog);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();

    fireEvent.mouseDown(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });

  it("suspends the canvas surface while the dialog is open", async () => {
    // The preview is a native layer above the UI document, so a modal can only
    // be seen if the surface is taken down for its lifetime. The store is what
    // decides that; the main process just obeys the null it is handed.
    const setCanvasSurface = vi.fn().mockResolvedValue({ shown: true, relativePath: "index.html" });
    Reflect.set(window, "astra", {
      // The status bar probes the bridge on mount; a stub missing `ping` would
      // fail for a reason unrelated to this test.
      ping: async () => ({ pong: true, nonce: "renderer-ready" }),
      getAppVersion: async () => "0.1.0",
      setCanvasSurface,
    });
    useProjectStore.setState({ root: "C:\\Projects\\site", entryPoint: "index.html" });

    render(<App />);

    await vi.waitFor(() => {
      expect(setCanvasSurface).toHaveBeenCalled();
    });
    const shown = setCanvasSurface.mock.calls.at(-1)?.[0];
    expect(shown.bounds).not.toBeNull();
    expect(shown.entryPath).toBe("index.html");

    fireEvent.click(screen.getByRole("button", { name: /open application settings/i }));
    await vi.waitFor(() => {
      expect(setCanvasSurface.mock.calls.at(-1)?.[0]).toMatchObject({
        bounds: null,
        entryPath: null,
      });
    });

    fireEvent.click(screen.getByRole("button", { name: /close settings/i }));
    await vi.waitFor(() => {
      expect(setCanvasSurface.mock.calls.at(-1)?.[0].bounds).not.toBeNull();
    });
  });
});
