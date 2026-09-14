/**
 * Execution store — the program, its recorded trace, and the playhead.
 *
 * The trace is immutable once received; "execution" in the UI is just moving
 * `step` around it. Anything that changes what the tracer must record
 * (code, stdin, watches, conditional breakpoints) marks the trace stale or
 * triggers a re-run that keeps the playhead where it was.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Trace } from "@codelens/core";
import { ApiError, runProgram } from "../lib/api";
import { defaultExample, type Example } from "../lib/examples";
import { languageSpec, type LanguageId } from "../lib/languages";
import { setValueLanguage } from "../lib/values";
import {
  clampStep,
  continueBackward,
  continueForward,
  runToLine,
  stepOutBackward,
  stepOutForward,
  stepOverBackward,
  stepOverForward,
  type BreakpointMap,
} from "../lib/navigation";
import { useSettings } from "./settingsStore";

export type RunStatus = "idle" | "running" | "ready" | "error";

export type Motion =
  | "first"
  | "last"
  | "back"
  | "forward"
  | "overBack"
  | "over"
  | "outBack"
  | "out"
  | "continueBack"
  | "continue";

interface Draft {
  code: string;
  stdin: string;
  watches: string[];
  breakpoints: BreakpointMap;
}

interface ExecutionStore {
  language: LanguageId;
  /** unsaved programs of the languages not currently selected */
  drafts: Partial<Record<LanguageId, Draft>>;
  code: string;
  stdin: string;
  watches: string[];
  breakpoints: BreakpointMap;

  trace: Trace | null;
  /** exact inputs the current trace was recorded from */
  tracedWith: { code: string; stdin: string } | null;
  step: number;
  status: RunStatus;
  error: string | null;
  playing: boolean;
  toast: { id: number; text: string } | null;

  setCode(code: string): void;
  setStdin(stdin: string): void;
  /** replace the program (an example or a saved program) and record it */
  loadExample(example: Pick<Example, "code" | "stdin" | "watches"> & { language?: string }): void;
  /** switch language, keeping each language's code as a draft */
  setLanguage(language: LanguageId): void;
  run(opts?: { keepStep?: boolean }): Promise<void>;
  setStep(step: number): void;
  move(motion: Motion): void;
  runToLine(line: number): void;
  play(): void;
  pause(): void;
  togglePlay(): void;
  toggleBreakpoint(line: number): void;
  setBreakpoint(line: number, condition: string | undefined): void;
  removeBreakpoint(line: number): void;
  clearBreakpoints(): void;
  remapBreakpoints(map: BreakpointMap): void;
  addWatch(expr: string): void;
  removeWatch(index: number): void;
  showToast(text: string): void;
}

let inflight: AbortController | null = null;
let toastId = 0;

export const isStale = (s: Pick<ExecutionStore, "trace" | "tracedWith" | "code" | "stdin">) =>
  !!s.trace && !!s.tracedWith && (s.tracedWith.code !== s.code || s.tracedWith.stdin !== s.stdin);

export const useExecution = create<ExecutionStore>()(
  persist(
    (set, get) => ({
      language: "python",
      drafts: {},
      code: defaultExample("python").code,
      stdin: defaultExample("python").stdin ?? "",
      watches: [],
      breakpoints: {},

      trace: null,
      tracedWith: null,
      step: 0,
      status: "idle",
      error: null,
      playing: false,
      toast: null,

      setCode: (code) => set({ code }),
      setStdin: (stdin) => set({ stdin }),

      setLanguage: (language) => {
        const s = get();
        if (language === s.language) return;
        inflight?.abort();
        const current: Draft = { code: s.code, stdin: s.stdin, watches: s.watches, breakpoints: s.breakpoints };
        const example = defaultExample(language);
        const next: Draft = s.drafts[language] ?? {
          code: example.code,
          stdin: example.stdin ?? "",
          watches: example.watches ?? [],
          breakpoints: {},
        };
        set({
          language,
          drafts: { ...s.drafts, [s.language]: current },
          ...next,
          trace: null,
          tracedWith: null,
          step: 0,
          status: "idle",
          error: null,
          playing: false,
        });
        void get().run();
      },

      loadExample: (example) => {
        inflight?.abort();
        const s = get();
        const language = (example.language as LanguageId | undefined) ?? s.language;
        if (language !== s.language) {
          set({
            language,
            drafts: { ...s.drafts, [s.language]: { code: s.code, stdin: s.stdin, watches: s.watches, breakpoints: s.breakpoints } },
          });
        }
        set({
          code: example.code,
          stdin: example.stdin ?? "",
          watches: example.watches ?? [],
          breakpoints: {},
          trace: null,
          tracedWith: null,
          step: 0,
          status: "idle",
          error: null,
          playing: false,
        });
        void get().run();
      },

      run: async ({ keepStep = false } = {}) => {
        inflight?.abort();
        const controller = new AbortController();
        inflight = controller;
        const { code, stdin, watches, breakpoints, language, step: oldStep } = get();
        set({ status: "running", error: null, playing: false });
        try {
          const trace = await runProgram(
            {
              language,
              code,
              stdin,
              watches,
              maxSteps: useSettings.getState().maxSteps,
              timeoutSec: languageSpec(language).timeoutSec,
              breakpoints: Object.entries(breakpoints)
                .filter(([, bp]) => bp.enabled && bp.condition)
                .map(([line, bp]) => ({ line: Number(line), condition: bp.condition })),
            },
            controller.signal,
          );
          if (inflight !== controller) return;
          setValueLanguage(trace.language);
          set({
            trace,
            tracedWith: { code, stdin },
            step: keepStep ? clampStep(trace, oldStep) : 0,
            status: "ready",
          });
        } catch (e) {
          if ((e as Error).name === "AbortError") return;
          set({ status: "error", error: e instanceof ApiError ? e.message : String(e) });
        } finally {
          if (inflight === controller) inflight = null;
        }
      },

      setStep: (step) => set((s) => ({ step: clampStep(s.trace, step) })),

      move: (motion) => {
        const { trace, step, breakpoints } = get();
        if (!trace || trace.steps.length === 0) return;
        const boe = useSettings.getState().breakOnExceptions;
        const target = {
          first: () => 0,
          last: () => trace.steps.length - 1,
          back: () => step - 1,
          forward: () => step + 1,
          overBack: () => stepOverBackward(trace, step),
          over: () => stepOverForward(trace, step),
          outBack: () => stepOutBackward(trace, step),
          out: () => stepOutForward(trace, step),
          continueBack: () => continueBackward(trace, step, breakpoints, boe),
          continue: () => continueForward(trace, step, breakpoints, boe),
        }[motion]();
        set({ step: clampStep(trace, target), playing: false });
      },

      runToLine: (line) => {
        const { trace, step } = get();
        if (!trace) return;
        const target = runToLine(trace, step, line);
        if (target === null) get().showToast(`Line ${line} never runs in this execution.`);
        else set({ step: target, playing: false });
      },

      play: () => {
        const { trace, step } = get();
        if (!trace || trace.steps.length === 0) return;
        // replay from the start when parked at the end
        set({ playing: true, step: step >= trace.steps.length - 1 ? 0 : step });
      },
      pause: () => set({ playing: false }),
      togglePlay: () => (get().playing ? get().pause() : get().play()),

      toggleBreakpoint: (line) =>
        set((s) => {
          const next = { ...s.breakpoints };
          const hadCondition = !!next[line]?.condition;
          if (next[line]) delete next[line];
          else next[line] = { enabled: true };
          if (hadCondition) queueMicrotask(() => get().trace && get().run({ keepStep: true }));
          return { breakpoints: next };
        }),

      setBreakpoint: (line, condition) => {
        const cond = condition?.trim() || undefined;
        const prev = get().breakpoints[line]?.condition;
        set((s) => ({ breakpoints: { ...s.breakpoints, [line]: { enabled: true, condition: cond } } }));
        // conditions are evaluated by the tracer, so they need a fresh recording
        if (cond !== prev && get().trace) void get().run({ keepStep: true });
      },

      removeBreakpoint: (line) =>
        set((s) => {
          const next = { ...s.breakpoints };
          delete next[line];
          return { breakpoints: next };
        }),

      clearBreakpoints: () => set({ breakpoints: {} }),
      remapBreakpoints: (map) => set({ breakpoints: map }),

      addWatch: (expr) => {
        const e = expr.trim();
        if (!e || get().watches.includes(e)) return;
        set((s) => ({ watches: [...s.watches, e] }));
        if (get().trace) void get().run({ keepStep: true });
      },

      removeWatch: (index) => {
        set((s) => ({ watches: s.watches.filter((_, i) => i !== index) }));
        if (get().trace) void get().run({ keepStep: true });
      },

      showToast: (text) => set({ toast: { id: ++toastId, text } }),
    }),
    {
      name: "codelens.program.v1",
      partialize: (s) => ({
        drafts: s.drafts,
        code: s.code,
        stdin: s.stdin,
        watches: s.watches,
        breakpoints: s.breakpoints,
        language: s.language,
      }),
    },
  ),
);
