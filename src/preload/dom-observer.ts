/**
 * DOM change watcher for the sandboxed canvas (Phase 2.5 S5).
 *
 * The layer tree must follow the live document, not a snapshot taken when the
 * panel opened. The preview is the only process that can see DOM mutations, so
 * it reports "something changed" — never the tree itself, never a selector.
 * The main process rebuilds the snapshot from the page with `executeJavaScript`
 * and pushes it to the UI.
 *
 * Why a one-way signal instead of an observation API on the bridge: the preview
 * has no `contextBridge` and no reply channel by design. Adding one now would
 * hand project markup a way to ask the editor questions. A debounced, payload-
 * free `send` keeps the existing posture: the page cannot learn anything from
 * Astra, and the main process decides what the change means.
 *
 * Noise is filtered locally, before any IPC:
 *
 *   - Astra's own overlays (selection outline, hover box, marquee) live in the
 *     same document and mutate constantly — every hover move rewrites a style.
 *     Mutations inside `[data-astra-overlay]` are never page changes.
 *   - The snapshot only contains `body`, so `head` mutations cannot change it.
 *   - Text and comment changes do not change tags, ids, classes or sibling
 *     order, which are the only things the tree shows.
 *   - Only `id` and `class` attributes are observed, because they are the only
 *     attributes the tree labels (and `id` also changes selectors).
 *
 * Bursts are coalesced on a timer so a framework re-render that touches dozens
 * of nodes produces one signal, not dozens.
 */

/** Milliseconds between the first relevant mutation and the signal. */
export const DOM_CHANGE_DELAY_MS = 150;

/** Attribute that marks every runtime overlay injected into the preview. */
const OVERLAY_ATTR = "data-astra-overlay";

/** `Node.ELEMENT_NODE` without depending on a realm-global constant. */
const ELEMENT_NODE = 1;

/** The closest element for a node, including the node itself when it is one. */
function elementOf(node: Node | null): Element | null {
  if (node === null) return null;
  if (node.nodeType === ELEMENT_NODE) return node as Element;
  return node.parentElement;
}

/** True when `node` is one of Astra's overlays, or lives inside one. */
export function isOverlayNode(node: Node | null): boolean {
  const element = elementOf(node);
  if (element === null) return false;
  try {
    return element.closest(`[${OVERLAY_ATTR}]`) !== null;
  } catch {
    return false;
  }
}

/** True when `node` is `<head>` or inside it. */
export function isHeadNode(node: Node | null): boolean {
  const element = elementOf(node);
  if (element === null) return false;
  try {
    return element.closest("head") !== null;
  } catch {
    return false;
  }
}

/**
 * Whether one mutation record can change the layer tree.
 *
 * Kept exported and pure so the noise rules can be tested without a timer or a
 * live renderer.
 */
export function isRelevantMutation(record: MutationRecord): boolean {
  if (isOverlayNode(record.target) || isHeadNode(record.target)) return false;

  if (record.type === "attributes") {
    // The observer already filters to `id`/`class`; restating it here keeps the
    // rule true for a record handed in by a test or a future caller.
    return record.attributeName === "id" || record.attributeName === "class";
  }

  if (record.type !== "childList") return false;

  const changed = [...record.addedNodes, ...record.removedNodes];
  const elements = changed.filter((node) => node.nodeType === ELEMENT_NODE);
  // Text and comment nodes cannot add a layer, nor change sibling indices.
  if (elements.length === 0) return false;
  // Inserting/removing `<head>` itself is not a body change.
  return !elements.every((node) => isOverlayNode(node) || isHeadNode(node));
}

export interface DomChangeWatcher {
  /** Stops observing and cancels a pending signal. */
  dispose(): void;
}

/**
 * Observes `doc` and calls `onChange` at most once per `delayMs` while relevant
 * mutations keep arriving.
 *
 * The first relevant mutation schedules a report; further mutations in the same
 * window only mark the watcher dirty, so the signal fires once and then again
 * per window while changes continue. A single burst therefore reports once.
 */
export function installDomChangeWatcher(
  doc: Document,
  onChange: () => void,
  delayMs: number = DOM_CHANGE_DELAY_MS,
): DomChangeWatcher {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  let disposed = false;

  const report = (): void => {
    timer = null;
    if (disposed || !dirty) return;
    dirty = false;
    onChange();
  };

  const schedule = (): void => {
    dirty = true;
    if (timer !== null) return;
    timer = setTimeout(report, delayMs);
  };

  const observer = new MutationObserver((records) => {
    if (disposed) return;
    for (const record of records) {
      if (isRelevantMutation(record)) {
        schedule();
        return;
      }
    }
  });

  observer.observe(doc, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["id", "class"],
  });

  return {
    dispose() {
      disposed = true;
      observer.disconnect();
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      dirty = false;
    },
  };
}
