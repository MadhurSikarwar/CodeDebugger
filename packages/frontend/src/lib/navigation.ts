/**
 * Time-travel navigation over a recorded trace.
 *
 * Every debugger motion (step over/into/out, continue, run to line) works in
 * both directions because the whole execution is already recorded — each
 * function just searches the step array.
 */
import type { Trace } from "@codelens/core";

export interface BreakpointMap {
  [line: number]: { condition?: string; enabled: boolean };
}

const depth = (t: Trace, i: number) => t.steps[i].stack.length;
const last = (t: Trace) => t.steps.length - 1;

export function clampStep(t: Trace | null, i: number): number {
  if (!t || t.steps.length === 0) return 0;
  return Math.max(0, Math.min(last(t), i));
}

/** Next step in the same frame (or a shallower one), skipping over calls. */
export function stepOverForward(t: Trace, i: number): number {
  const d = depth(t, i);
  for (let j = i + 1; j <= last(t); j++) if (depth(t, j) <= d) return j;
  return last(t);
}

export function stepOverBackward(t: Trace, i: number): number {
  const d = depth(t, i);
  for (let j = i - 1; j >= 0; j--) if (depth(t, j) <= d) return j;
  return 0;
}

/** First step after the current frame has been popped. */
export function stepOutForward(t: Trace, i: number): number {
  const d = depth(t, i);
  for (let j = i + 1; j <= last(t); j++) if (depth(t, j) < d) return j;
  return last(t);
}

/** The caller's step just before the current frame was pushed. */
export function stepOutBackward(t: Trace, i: number): number {
  const d = depth(t, i);
  for (let j = i - 1; j >= 0; j--) if (depth(t, j) < d) return j;
  return 0;
}

export function isBreakStep(t: Trace, j: number, bps: BreakpointMap, breakOnExceptions: boolean): boolean {
  const s = t.steps[j];
  if (breakOnExceptions && (s.ev === "exception" || s.ev === "uncaught")) return true;
  if (s.ev !== "line") return false;
  const bp = bps[s.line];
  if (!bp || !bp.enabled) return false;
  // conditional breakpoints were evaluated by the tracer
  return bp.condition ? !!s.bp : true;
}

export function continueForward(t: Trace, i: number, bps: BreakpointMap, breakOnExceptions: boolean): number {
  for (let j = i + 1; j <= last(t); j++) if (isBreakStep(t, j, bps, breakOnExceptions)) return j;
  return last(t);
}

export function continueBackward(t: Trace, i: number, bps: BreakpointMap, breakOnExceptions: boolean): number {
  for (let j = i - 1; j >= 0; j--) if (isBreakStep(t, j, bps, breakOnExceptions)) return j;
  return 0;
}

/** Next time `line` is about to run; null if it never runs again. */
export function runToLine(t: Trace, i: number, line: number): number | null {
  for (let j = i + 1; j <= last(t); j++) {
    const s = t.steps[j];
    if (s.line === line && (s.ev === "line" || s.ev === "call")) return j;
  }
  // wrap around: earlier occurrence (time travel makes this useful)
  for (let j = 0; j <= i; j++) {
    const s = t.steps[j];
    if (s.line === line && s.ev === "line") return j;
  }
  return null;
}

/** Steps (ascending) that stop on an enabled breakpoint. */
export function breakpointHits(t: Trace, bps: BreakpointMap): number[] {
  const hits: number[] = [];
  for (let j = 0; j < t.steps.length; j++) if (isBreakStep(t, j, bps, false)) hits.push(j);
  return hits;
}

/** How many times each line started executing, up to and including step i. */
export function lineHitCounts(t: Trace, i: number): Map<number, number> {
  const counts = new Map<number, number>();
  for (let j = 0; j <= i && j < t.steps.length; j++) {
    const s = t.steps[j];
    if (s.ev === "line") counts.set(s.line, (counts.get(s.line) ?? 0) + 1);
  }
  return counts;
}
