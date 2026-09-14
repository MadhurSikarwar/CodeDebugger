import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Theme = "dark" | "light";
export type StackOrder = "newest-top" | "oldest-top";

export interface Settings {
  theme: Theme;
  /** where the most recent frame is drawn in the stack column */
  stackOrder: StackOrder;
  /** draw functions / classes / modules as heap objects instead of inline chips */
  showFunctionObjects: boolean;
  /** show int variables such as i, j, lo, hi as pointers under list cells */
  indexPointers: boolean;
  /** show variable values at the end of executed editor lines */
  inlineValues: boolean;
  /** heat-map of how often each line ran */
  lineHeat: boolean;
  animations: boolean;
  narration: boolean;
  breakOnExceptions: boolean;
  /** steps per second while playing */
  speed: number;
  maxSteps: number;
  memoryZoom: number;
}

interface SettingsStore extends Settings {
  set<K extends keyof Settings>(key: K, value: Settings[K]): void;
  reset(): void;
}

const DEFAULTS: Settings = {
  theme: "dark",
  stackOrder: "newest-top",
  showFunctionObjects: false,
  indexPointers: true,
  inlineValues: true,
  lineHeat: true,
  animations: true,
  narration: true,
  breakOnExceptions: true,
  speed: 2,
  maxSteps: 5000,
  memoryZoom: 1,
};

export const useSettings = create<SettingsStore>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      set: (key, value) => set({ [key]: value } as Partial<Settings>),
      reset: () => set(DEFAULTS),
    }),
    { name: "codelens.settings.v1" },
  ),
);
