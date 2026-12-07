import { beforeEach, describe, expect, it } from "vitest";
import {
  canvasTreeScript,
  MAX_TREE_DEPTH,
  MAX_TREE_NODES,
  MAX_TREE_TEXT,
  parseCanvasTreePayload,
} from "../src/main/canvas-tree";
import type { CanvasTreeNode } from "../src/shared/ipc";

/**
 * Phase 2.5 S5: snapshot the layer tree without trusting the page.
 *
 * The script half is exercised against the real jsdom document, because the
 * selectors it emits must match the ones click/marquee produce. The parser half
 * is fed hand-built payloads, including hostile ones.
 */

/** Runs the injected IIFE in the test realm, where `document` exists. */
function snapshot(): unknown {
  return new Function(`return ${canvasTreeScript()};`)();
}

function bodySnapshot(): CanvasTreeNode {
  const payload = parseCanvasTreePayload(snapshot());
  if (payload?.root == null) throw new Error("expected a root node");
  return payload.root;
}

function byId(node: CanvasTreeNode, id: string): CanvasTreeNode | null {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = byId(child, id);
    if (found !== null) return found;
  }
  return null;
}

function validNode(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    tagName: "DIV",
    id: null,
    className: null,
    selector: "div:nth-of-type(1)",
    children: [],
    ...overrides,
  };
}

beforeEach(() => {
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

describe("canvasTreeScript", () => {
  it("walks body and gives every node its selection selector", () => {
    document.body.innerHTML = `
      <div id="hero" class="a b">
        <h1 id="title">Title</h1>
        <span>text</span>
      </div>
      <div class="dup"></div>
      <div class="dup"></div>
    `;
    // Tags the tree must never show as layers.
    document.head.innerHTML = `<meta charset="utf-8"><style>.a{}</style>`;
    document.body.appendChild(document.createElement("script"));

    const root = bodySnapshot();

    expect(root.tagName).toBe("BODY");
    expect(root.selector).toBe("html > body:nth-of-type(1)");

    const hero = byId(root, "hero");
    expect(hero).not.toBeNull();
    expect(hero?.selector).toBe("div#hero");
    expect(hero?.className).toBe("a b");
    expect(hero?.children.map((child) => child.tagName)).toEqual(["H1", "SPAN"]);
    expect(hero?.children[1]?.selector).toBe("div#hero > span:nth-of-type(1)");

    // The same tag at body level is numbered by nth-of-type.
    expect(root.children[1]?.selector).toBe(
      "html > body:nth-of-type(1) > div:nth-of-type(2)",
    );
    expect(root.children[2]?.selector).toBe(
      "html > body:nth-of-type(1) > div:nth-of-type(3)",
    );
  });

  it("skips head, script, style, link, meta and Astra's overlays", () => {
    document.body.innerHTML = `<div id="page"></div>`;
    for (const tag of ["script", "style", "link", "meta"]) {
      const element = document.createElement(tag);
      element.id = `hidden-${tag}`;
      document.body.appendChild(element);
    }
    const overlay = document.createElement("div");
    overlay.setAttribute("data-astra-overlay", "selection");
    overlay.id = "overlay";
    document.body.appendChild(overlay);

    const root = bodySnapshot();
    const tags = root.children.map((child) => child.tagName);

    expect(tags).toEqual(["DIV"]);
    expect(byId(root, "overlay")).toBeNull();
    expect(root.children[0]?.id).toBe("page");
  });

  it("returns a null root rather than throwing on a broken document", () => {
    // jsdom always has a body, so this exercises the parser's tolerance of the
    // script's own catch path instead: a payload with no root is rejected.
    expect(parseCanvasTreePayload({ root: null })).toEqual({ root: null });
    expect(parseCanvasTreePayload({})).toBeNull();
  });
});

describe("parseCanvasTreePayload", () => {
  it("accepts a valid snapshot", () => {
    const payload = { root: validNode({ children: [validNode({ tagName: "SPAN" })] }) };
    const parsed = parseCanvasTreePayload(payload);

    expect(parsed?.root?.tagName).toBe("DIV");
    expect(parsed?.root?.children[0]?.tagName).toBe("SPAN");
  });

  it("accepts an empty document", () => {
    expect(parseCanvasTreePayload({ root: null })).toEqual({ root: null });
  });

  it("rejects values that are not tree payloads", () => {
    expect(parseCanvasTreePayload(null)).toBeNull();
    expect(parseCanvasTreePayload([])).toBeNull();
    expect(parseCanvasTreePayload("tree")).toBeNull();
    expect(parseCanvasTreePayload({})).toBeNull();
    expect(parseCanvasTreePayload({ root: [] })).toBeNull();
  });

  it("rejects malformed nodes instead of coercing them", () => {
    expect(parseCanvasTreePayload({ root: validNode({ tagName: "" }) })).toBeNull();
    expect(parseCanvasTreePayload({ root: validNode({ tagName: 7 }) })).toBeNull();
    expect(parseCanvasTreePayload({ root: validNode({ selector: null }) })).toBeNull();
    expect(parseCanvasTreePayload({ root: validNode({ id: 42 }) })).toBeNull();
    expect(parseCanvasTreePayload({ root: validNode({ children: "none" }) })).toBeNull();
    expect(
      parseCanvasTreePayload({ root: validNode({ children: [validNode({ selector: "" })] }) }),
    ).toBeNull();
  });

  it("rejects a tree deeper than the depth budget", () => {
    let node: Record<string, unknown> = validNode();
    for (let depth = 0; depth <= MAX_TREE_DEPTH; depth += 1) {
      node = validNode({ children: [node] });
    }
    expect(parseCanvasTreePayload({ root: node })).toBeNull();
  });

  it("rejects a tree with more nodes than the node budget", () => {
    const children = Array.from({ length: MAX_TREE_NODES }, () => validNode());
    expect(parseCanvasTreePayload({ root: validNode({ children }) })).toBeNull();
  });

  it("rejects a label longer than the text budget", () => {
    const longId = "x".repeat(MAX_TREE_TEXT + 1);
    expect(parseCanvasTreePayload({ root: validNode({ id: longId }) })).toBeNull();
  });
});
