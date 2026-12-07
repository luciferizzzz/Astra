import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DOM_CHANGE_DELAY_MS,
  installDomChangeWatcher,
  isRelevantMutation,
} from "../src/preload/dom-observer";

/**
 * Phase 2.5 S5: the preview reports *that* the document changed, not what it
 * now looks like.
 *
 * The noise rules matter as much as the signal: Astra's own overlay is painted
 * into the same document and a hover move rewrites one of its styles, so an
 * unfiltered observer would rebuild the layer tree on every pointer move.
 */

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** MutationObserver callbacks are delivered in a microtask, not a timer. */
async function flushMutations(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function addElement(parent: Node = document.body, tag = "div"): HTMLElement {
  const element = document.createElement(tag);
  parent.appendChild(element);
  return element;
}

describe("isRelevantMutation", () => {
  it("accepts an element added to the body", async () => {
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(document.body, { childList: true });

    addElement();
    await flushMutations();
    observer.disconnect();

    expect(records).toHaveLength(1);
    expect(isRelevantMutation(records[0]!)).toBe(true);
  });

  it("ignores text-only changes, which cannot alter a layer label", async () => {
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(document.body, { childList: true });

    document.body.appendChild(document.createTextNode("hello"));
    await flushMutations();
    observer.disconnect();

    expect(records).toHaveLength(1);
    expect(isRelevantMutation(records[0]!)).toBe(false);
  });
});

describe("installDomChangeWatcher", () => {
  it("coalesces a burst into one signal", async () => {
    const onChange = vi.fn();
    const watcher = installDomChangeWatcher(document, onChange);

    addElement();
    addElement();
    addElement();
    await flushMutations();

    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);
    expect(onChange).toHaveBeenCalledTimes(1);

    watcher.dispose();
  });

  it("reports again for a later burst", async () => {
    const onChange = vi.fn();
    const watcher = installDomChangeWatcher(document, onChange);

    addElement();
    await flushMutations();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);

    addElement();
    await flushMutations();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);

    expect(onChange).toHaveBeenCalledTimes(2);
    watcher.dispose();
  });

  it("never reports when only Astra's own overlays changed", async () => {
    const onChange = vi.fn();
    const watcher = installDomChangeWatcher(document, onChange);

    const overlay = document.createElement("div");
    overlay.setAttribute("data-astra-overlay", "hover");
    document.documentElement.appendChild(overlay);
    overlay.style.left = "10px";
    overlay.id = "moved";

    await flushMutations();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);

    expect(onChange).not.toHaveBeenCalled();
    watcher.dispose();
  });

  it("watches id and class but not other attributes", async () => {
    const onChange = vi.fn();
    const watcher = installDomChangeWatcher(document, onChange);
    const element = addElement();

    // The insertion itself is a real change; drain it before testing styles.
    await flushMutations();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);
    expect(onChange).toHaveBeenCalledTimes(1);
    onChange.mockClear();

    element.style.width = "20px";
    await flushMutations();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);
    expect(onChange).not.toHaveBeenCalled();

    element.id = "renamed";
    await flushMutations();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);
    expect(onChange).toHaveBeenCalledTimes(1);

    element.className = "box";
    await flushMutations();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);
    expect(onChange).toHaveBeenCalledTimes(2);

    watcher.dispose();
  });

  it("ignores head changes because the snapshot starts at body", async () => {
    const onChange = vi.fn();
    const watcher = installDomChangeWatcher(document, onChange);

    document.head.appendChild(document.createElement("style"));
    await flushMutations();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);

    expect(onChange).not.toHaveBeenCalled();
    watcher.dispose();
  });

  it("cancels a pending signal and stops listening on dispose", async () => {
    const onChange = vi.fn();
    const watcher = installDomChangeWatcher(document, onChange);

    addElement();
    await flushMutations();
    watcher.dispose();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);

    addElement();
    await flushMutations();
    vi.advanceTimersByTime(DOM_CHANGE_DELAY_MS);

    expect(onChange).not.toHaveBeenCalled();
  });
});
