import type { CanvasTreeNode, CanvasTreePayload } from "../shared/ipc";
import { PAGE_HELPERS } from "./page-helpers";

/**
 * The layer-tree snapshot: build it in the page, parse it in the main process.
 *
 * The snapshot is produced by an injected script because only the preview
 * renderer can see the live DOM. The reply is untrusted like any other value
 * that crosses from project markup — a project may redefine DOM getters — so
 * `parseCanvasTreePayload` narrows it into the declared `CanvasTreePayload`
 * shape before the main process forwards it to the UI.
 *
 * The script reuses `PAGE_HELPERS`, so a node's `selector` is byte-for-byte the
 * selector a click or a tree click would produce. That equality is what makes
 * the tree highlight the element the canvas selected (FR-C06).
 *
 * Bounds keep a hostile or runaway document from turning a snapshot into an
 * unbounded payload: at most `MAX_TREE_NODES` nodes, `MAX_TREE_DEPTH` levels and
 * `MAX_TREE_TEXT` characters per label. A tree that exceeds them is rejected as
 * a whole rather than silently truncated, because a truncated tree would show
 * elements that are not where the UI says they are.
 */
export const MAX_TREE_NODES = 5_000;
export const MAX_TREE_DEPTH = 100;
export const MAX_TREE_TEXT = 4_096;

/**
 * The script `canvas-view.ts` injects to snapshot the layer tree.
 *
 * It skips Astra's own runtime overlays (`data-astra-overlay`) in addition to
 * the document tags that are never layers (`script`, `style`, `link`, `meta`,
 * `head`). Overlays are painted into the preview, so without the skip a hover
 * box could temporarily appear as a layer.
 */
export function canvasTreeScript(): string {
  return `(function(){
    try {
      ${PAGE_HELPERS}
      function build(e){
        if (!e) return null;
        if (astraIsSkipped(e) || astraIsOverlay(e)) return null;
        var node = {
          tagName: e.tagName,
          id: e.id || null,
          className: e.getAttribute('class'),
          selector: astraSelector(e),
          children: []
        };
        var kids = e.children || [];
        for (var i = 0; i < kids.length; i += 1) {
          var child = build(kids[i]);
          if (child) node.children.push(child);
        }
        return node;
      }
      var root = document.body || document.documentElement;
      return { root: build(root) };
    } catch (ex) { return { root: null }; }
  })()`;
}

class TreeShapeError extends Error {}

interface Budget {
  nodes: number;
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TreeShapeError("expected a plain object");
  }
  return value as Record<string, unknown>;
}

function requireText(value: unknown, field: string, allowEmpty: boolean): string {
  if (typeof value !== "string") throw new TreeShapeError(`"${field}" must be a string`);
  if (!allowEmpty && value === "") throw new TreeShapeError(`"${field}" must not be empty`);
  if (value.length > MAX_TREE_TEXT) throw new TreeShapeError(`"${field}" is too long`);
  return value;
}

function requireNullableText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return requireText(value, field, true);
}

function readNode(value: unknown, depth: number, budget: Budget): CanvasTreeNode {
  if (depth > MAX_TREE_DEPTH) throw new TreeShapeError("tree is too deep");
  budget.nodes += 1;
  if (budget.nodes > MAX_TREE_NODES) throw new TreeShapeError("tree has too many nodes");

  const record = requireRecord(value);
  const tagName = requireText(record["tagName"], "tagName", false);
  const id = requireNullableText(record["id"], "id");
  const className = requireNullableText(record["className"], "className");
  const selector = requireText(record["selector"], "selector", false);

  const rawChildren = record["children"];
  if (!Array.isArray(rawChildren)) throw new TreeShapeError('"children" must be an array');
  const children = rawChildren.map((child) => readNode(child, depth + 1, budget));

  return { tagName, id, className, selector, children };
}

/**
 * Narrows a preview reply into `CanvasTreePayload`, or `null` when malformed.
 *
 * `{ root: null }` is valid and means the preview has no document to describe
 * (hidden, destroyed, or still loading). `null` is the rejection value: the
 * main process then keeps the snapshot the UI already has instead of blanking
 * it over a transient page failure.
 */
export function parseCanvasTreePayload(value: unknown): CanvasTreePayload | null {
  try {
    const record = requireRecord(value);
    if (!("root" in record)) throw new TreeShapeError('missing "root"');
    if (record["root"] === null) return { root: null };
    return { root: readNode(record["root"], 0, { nodes: 0 }) };
  } catch {
    return null;
  }
}
