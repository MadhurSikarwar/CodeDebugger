/** Transient UI state shared across panels: hover links, inspector, view toggles. */
import { create } from "zustand";
import type { VarRef } from "../lib/history";

export type InspectorTab = "tree" | "history" | "watch" | "predict";

interface HighlightStore {
  /** heap id currently hovered (object card or a pointer to it) */
  heapId: string | null;
  /** pointer source key currently hovered, e.g. "f3/node" */
  ptrKey: string | null;
  /** heap ids rendered as bar charts instead of cells */
  bars: Record<string, boolean>;
  /** bumped whenever card geometry changes outside a step change */
  layoutTick: number;
  inspectorTab: InspectorTab;
  /** variable shown in the History tab */
  inspected: VarRef | null;
  /** memory view takes the whole window */
  focusMemory: boolean;
  hover(heapId: string | null, ptrKey?: string | null): void;
  toggleBars(id: string): void;
  bumpLayout(): void;
  setInspectorTab(tab: InspectorTab): void;
  inspect(ref: VarRef): void;
  toggleFocus(): void;
}

export const useHighlight = create<HighlightStore>()((set) => ({
  heapId: null,
  ptrKey: null,
  bars: {},
  layoutTick: 0,
  inspectorTab: "tree",
  inspected: null,
  focusMemory: false,
  hover: (heapId, ptrKey = null) => set({ heapId, ptrKey }),
  toggleBars: (id) =>
    set((s) => ({ bars: { ...s.bars, [id]: !s.bars[id] }, layoutTick: s.layoutTick + 1 })),
  bumpLayout: () => set((s) => ({ layoutTick: s.layoutTick + 1 })),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  inspect: (inspected) => set({ inspected, inspectorTab: "history" }),
  toggleFocus: () => set((s) => ({ focusMemory: !s.focusMemory, layoutTick: s.layoutTick + 1 })),
}));
