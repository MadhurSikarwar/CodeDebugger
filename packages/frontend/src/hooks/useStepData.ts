import { useMemo } from "react";
import type { Step, Trace } from "@codelens/core";
import { computeChanges, EMPTY_CHANGES, type StepChanges } from "../lib/diff";
import { isStale, useExecution } from "../stores/executionStore";

export interface StepData {
  trace: Trace | null;
  index: number;
  step: Step | undefined;
  prev: Step | undefined;
  changes: StepChanges;
  stale: boolean;
}

// several panels need the same diff for the same step; compute it once
let cacheKey: { trace: Trace | null; index: number } = { trace: null, index: -1 };
let cacheVal: StepChanges = EMPTY_CHANGES;

function changesFor(trace: Trace | null, index: number): StepChanges {
  if (cacheKey.trace === trace && cacheKey.index === index) return cacheVal;
  cacheKey = { trace, index };
  cacheVal = trace ? computeChanges(trace.steps[index - 1], trace.steps[index]) : EMPTY_CHANGES;
  return cacheVal;
}

export function useStepData(): StepData {
  const trace = useExecution((s) => s.trace);
  const index = useExecution((s) => s.step);
  const stale = useExecution(isStale);
  return useMemo(
    () => ({
      trace,
      index,
      step: trace?.steps[index],
      prev: trace?.steps[index - 1],
      changes: changesFor(trace, index),
      stale,
    }),
    [trace, index, stale],
  );
}
