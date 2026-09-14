import { create } from "zustand";
import { persist } from "zustand/middleware";

interface QuizStore {
  correct: number;
  attempted: number;
  streak: number;
  best: number;
  record(correct: boolean): void;
  resetScore(): void;
}

export const useQuiz = create<QuizStore>()(
  persist(
    (set) => ({
      correct: 0,
      attempted: 0,
      streak: 0,
      best: 0,
      record: (ok) =>
        set((s) => {
          const streak = ok ? s.streak + 1 : 0;
          return { correct: s.correct + (ok ? 1 : 0), attempted: s.attempted + 1, streak, best: Math.max(s.best, streak) };
        }),
      resetScore: () => set({ correct: 0, attempted: 0, streak: 0, best: 0 }),
    }),
    { name: "codelens.quiz.v1" },
  ),
);
