import { create } from "zustand";
import { bridge } from "./bridge";
import type { CanvasTreePayload } from "../../../shared/ipc";

/**
 * The layer-tree snapshot shown in the Components panel.
 *
 * Since Phase 2.5 S5 the store has two sources: a manual `refresh()` for the
 * panel's Refresh button, and a push subscription fed by the main process
 * whenever the preview DOM changes. Both write the same `tree`, so the panel
 * does not care which one produced the current snapshot.
 *
 * A module-level token orders the two. A refresh started before a push must not
 * overwrite that newer push when its reply finally lands.
 */
let writeToken = 0;

interface CanvasTreeState {
  readonly tree: CanvasTreePayload | null;
  readonly loading: boolean;
  refresh: () => Promise<void>;
  subscribe: () => () => void;
}

export const useCanvasTreeStore = create<CanvasTreeState>((set) => ({
  tree: null,
  loading: false,
  refresh: async () => {
    const api = bridge();
    if (!api?.getCanvasTree) return;
    const token = ++writeToken;
    set({ loading: true });
    try {
      const tree = await api.getCanvasTree();
      if (token !== writeToken) return;
      set({ tree, loading: false });
    } catch {
      if (token === writeToken) set({ loading: false });
    }
  },
  subscribe: () => {
    const api = bridge();
    if (!api?.onCanvasTree) return () => undefined;
    return api.onCanvasTree((tree) => {
      writeToken += 1;
      set({ tree, loading: false });
    });
  },
}));
