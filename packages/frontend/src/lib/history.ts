/**
 * Omniscient-debugging queries: the full value history of one variable in one
 * frame invocation, derived from the recorded trace.
 */
import type { Trace, Value } from "@codelens/core";
import { isNumeric, numericValue, shortText } from "./values";

export interface VarRef {
  frameId: string;
  name: string;
}

export interface HistoryEntry {
  /** first step at which the variable holds this value */
  step: number;
  /** line whose execution produced the value; null when bound on function entry */
  line: number | null;
  kind: "created" | "changed" | "deleted";
  text: string;
  value?: Value;
}

export interface VarHistory {
  entries: HistoryEntry[];
  /** steps during which the frame is alive */
  firstStep: number;
  lastStep: number;
  /** numeric samples (one per step the variable exists) when every value is a number */
  series: { step: number; value: number }[] | null;
}

export function variableHistory(trace: Trace, ref: VarRef): VarHistory | null {
  const entries: HistoryEntry[] = [];
  const samples: { step: number; value: number }[] = [];
  let numeric = true;
  let firstStep = -1;
  let lastStep = -1;
  let prevText: string | undefined;
  let prevLine: number | null = null;

  for (let j = 0; j < trace.steps.length; j++) {
    const s = trace.steps[j];
    const frame = s.stack.find((f) => f.id === ref.frameId);
    // absent: not called yet, already returned, or a suspended generator
    if (!frame) continue;
    if (firstStep < 0) firstStep = j;
    lastStep = j;

    const value = frame.vars.find(([n]) => n === ref.name)?.[1];
    if (value === undefined) {
      if (prevText !== undefined) entries.push({ step: j, line: prevLine, kind: "deleted", text: "" });
      prevText = undefined;
    } else {
      const text = shortText(value, s.heap, 60);
      if (prevText === undefined || text !== prevText) {
        entries.push({
          step: j,
          line: j === firstStep && s.ev === "call" ? null : prevLine,
          kind: prevText === undefined ? "created" : "changed",
          text,
          value,
        });
      }
      prevText = text;
      if (isNumeric(value)) samples.push({ step: j, value: numericValue(value) });
      else numeric = false;
    }
    prevLine = frame.line;
  }

  if (firstStep < 0) return null;
  return { entries, firstStep, lastStep, series: numeric && samples.length > 1 ? samples : null };
}

/** Index of the entry in effect at `step` (the latest one at or before it), or -1. */
export function currentEntryIndex(history: VarHistory, step: number): number {
  let idx = -1;
  for (let i = 0; i < history.entries.length; i++) {
    if (history.entries[i].step <= step) idx = i;
    else break;
  }
  return idx;
}
