/** Transient UI state shared by the memory view: hover links and view toggles. */
import { create } from "zustand";

interface HighlightStore {
  /** heap id currently hovered (object card or a pointer to it) */
  heapId: string | null;
  /** pointer source key currently hovered, e.g. "f3/node" */
  ptrKey: string | null;
  /** heap ids rendered as bar charts instead of cells */
  bars: Record<string, boolean>;
  /** bumped whenever card geometry changes outside a step change */
  layoutTick: number;
  hover(heapId: string | null, ptrKey?: string | null): void;
  toggleBars(id: string): void;
  bumpLayout(): void;
}

export const useHighlight = create<HighlightStore>()((set) => ({
  heapId: null,
  ptrKey: null,
  bars: {},
  layoutTick: 0,
  hover: (heapId, ptrKey = null) => set({ heapId, ptrKey }),
  toggleBars: (id) =>
    set((s) => ({ bars: { ...s.bars, [id]: !s.bars[id] }, layoutTick: s.layoutTick + 1 })),
  bumpLayout: () => set((s) => ({ layoutTick: s.layoutTick + 1 })),
}));
