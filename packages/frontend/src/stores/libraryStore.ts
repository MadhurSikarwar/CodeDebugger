/** The user's own saved programs (browser-local). */
import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface SavedProgram {
  name: string;
  language?: string;
  code: string;
  stdin: string;
  watches: string[];
  updatedAt: number;
}

interface LibraryStore {
  programs: SavedProgram[];
  /** saves or overwrites by name (case-insensitive); returns true when it overwrote */
  save(program: Omit<SavedProgram, "updatedAt">): boolean;
  remove(name: string): void;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export const useLibrary = create<LibraryStore>()(
  persist(
    (set, get) => ({
      programs: [],
      save: (program) => {
        const existed = get().programs.some((p) => same(p.name, program.name));
        const entry = { ...program, name: program.name.trim(), updatedAt: Date.now() };
        set((s) => ({ programs: [entry, ...s.programs.filter((p) => !same(p.name, program.name))] }));
        return existed;
      },
      remove: (name) => set((s) => ({ programs: s.programs.filter((p) => !same(p.name, name)) })),
    }),
    { name: "codelens.library.v1" },
  ),
);
