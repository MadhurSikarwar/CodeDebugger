/**
 * Logic tests against real traces recorded by the Python backend
 * (regenerate the fixtures if the trace schema changes).
 *
 * recursion.json — steps of interest:
 *    3 line 8 (i=0)   4 call fact(1)   7 return   8 line 7 total=1
 *    9 line 8 (i=1)  10 call fact(2)  13 call fact(1)  16 return  17 return
 *   18 line 7        19 line 8 (i=2, conditional breakpoint hit)  33 finish
 */
import { describe, expect, it } from "vitest";
import type { Trace, Value } from "@codelens/core";
import recursionJson from "./__fixtures__/recursion.json";
import pointersJson from "./__fixtures__/pointers.json";
import { buildCallTree, callStatus, GAP_X, NODE_W } from "./callTree";
import { computeChanges } from "./diff";
import { INLINE_KINDS, layoutHeap, rendersInline } from "./heapLayout";
import { narrate, segments } from "./narrate";
import {
  clampStep,
  continueBackward,
  continueForward,
  isBreakStep,
  lineHitCounts,
  runToLine,
  stepOutBackward,
  stepOutForward,
  stepOverBackward,
  stepOverForward,
} from "./navigation";
import { pyStr, shortText, valuesEqual } from "./values";

const recursion = recursionJson as unknown as Trace;
const pointers = pointersJson as unknown as Trace;
const RECURSION_CODE = "def fact(n):\n    if n <= 1:\n        return 1\n    return n * fact(n - 1)\n\ntotal = 0\nfor i in range(3):\n    total += fact(i + 1)\n".split("\n");

const globalRef = (t: Trace, step: number, name: string) => {
  const v = t.steps[step].stack[0].vars.find(([n]) => n === name)?.[1];
  if (!v || v.k !== "ref") throw new Error(`${name} is not a reference`);
  return String(v.id);
};

describe("navigation", () => {
  it("steps over calls in both directions", () => {
    expect(stepOverForward(recursion, 3)).toBe(8);
    expect(stepOverForward(recursion, 9)).toBe(18);
    expect(stepOverBackward(recursion, 18)).toBe(9);
    expect(stepOverForward(recursion, 33)).toBe(33);
  });

  it("steps out of the current frame forwards and backwards", () => {
    expect(stepOutForward(recursion, 14)).toBe(17); // inner fact(1) → back in fact(2)
    expect(stepOutBackward(recursion, 14)).toBe(12); // to the line that called it
    expect(stepOutForward(recursion, 5)).toBe(8);
  });

  it("continues to unconditional breakpoints", () => {
    const bps = { 8: { enabled: true } };
    expect(continueForward(recursion, 3, bps, false)).toBe(9);
    expect(continueBackward(recursion, 33, bps, false)).toBe(19);
    expect(continueForward(recursion, 19, bps, false)).toBe(33); // none left → end
  });

  it("honours conditions evaluated by the tracer and disabled breakpoints", () => {
    expect(continueForward(recursion, 0, { 8: { enabled: true, condition: "i == 2" } }, false)).toBe(19);
    expect(isBreakStep(recursion, 9, { 8: { enabled: false } }, false)).toBe(false);
  });

  it("runs to a line, wrapping around to earlier executions", () => {
    expect(runToLine(recursion, 0, 3)).toBe(6);
    expect(runToLine(recursion, 30, 3)).toBe(6);
    expect(runToLine(recursion, 0, 99)).toBeNull();
  });

  it("clamps and counts line hits", () => {
    expect(clampStep(recursion, -5)).toBe(0);
    expect(clampStep(recursion, 999)).toBe(33);
    expect(clampStep(null, 4)).toBe(0);
    const hits = lineHitCounts(recursion, 33);
    expect(hits.get(8)).toBe(3);
    expect(hits.get(2)).toBe(6);
  });
});

describe("diff", () => {
  it("detects pushed and popped frames", () => {
    expect([...computeChanges(recursion.steps[3], recursion.steps[4]).pushedFrames]).toEqual(["f1"]);
    expect(computeChanges(recursion.steps[7], recursion.steps[8]).poppedFrames).toEqual(["f1"]);
  });

  it("detects created and changed variables", () => {
    expect(computeChanges(recursion.steps[2], recursion.steps[3]).newVars.has("global/i")).toBe(true);
    expect(computeChanges(recursion.steps[7], recursion.steps[8]).changedVars.has("global/total")).toBe(true);
  });

  it("detects in-place container mutation by slot", () => {
    const last = pointers.steps.length - 1;
    const nums = globalRef(pointers, last, "nums");
    const ch = computeChanges(pointers.steps[last - 1], pointers.steps[last]);
    expect(ch.changedSlots.has(`${nums}/1`)).toBe(true);
    expect(ch.changedSlots.has(`${nums}/0`)).toBe(false);
  });

  it("reports nothing for the first step", () => {
    expect(computeChanges(undefined, recursion.steps[0]).changedVars.size).toBe(0);
  });
});

describe("heap layout", () => {
  const last = pointers.steps.length - 1;
  const step = pointers.steps[last];
  const grid = layoutHeap(step, step.stack, INLINE_KINDS);
  const cell = (id: string) => grid.cells.find((c) => c.id === id)!;

  it("places a list of lists as a column of rows beside the outer list", () => {
    const outer = globalRef(pointers, last, "grid");
    const obj = step.heap[outer];
    if (obj.kind !== "list") throw new Error("grid should be a list");
    const inner = obj.items.map((v) => String((v as Extract<Value, { k: "ref" }>).id));
    expect(cell(outer)).toMatchObject({ row: 0, col: 0 });
    expect(inner.map((id) => [cell(id).row, cell(id).col])).toEqual([
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
  });

  it("keeps linked objects on one row and shares aliased objects", () => {
    const head = globalRef(pointers, last, "head");
    expect(globalRef(pointers, last, "alias")).toBe(head);
    const node = step.heap[head];
    if (node.kind !== "instance") throw new Error("head should be an instance");
    const next = String((node.fields.find(([n]) => n === "next")![1] as Extract<Value, { k: "ref" }>).id);
    expect(cell(next).row).toBe(cell(head).row);
    expect(cell(next).col).toBe(cell(head).col + 1);
    expect(grid.cells.filter((c) => c.id === head)).toHaveLength(1);
  });

  it("draws classes inline but never hides closures", () => {
    const cls = globalRef(pointers, last, "Node");
    expect(grid.cells.some((c) => c.id === cls)).toBe(false);
    expect(rendersInline({ kind: "function", type: "function", name: "f", qualname: "f", params: [] }, INLINE_KINDS)).toBe(true);
    expect(rendersInline({ kind: "function", type: "function", name: "f", qualname: "g.f", params: [], parent: "f1" }, INLINE_KINDS)).toBe(false);
  });

  it("gives every visible object exactly one cell", () => {
    const ids = grid.cells.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const positions = grid.cells.map((c) => `${c.row},${c.col}`);
    expect(new Set(positions).size).toBe(positions.length);
  });
});

describe("call tree", () => {
  const tree = buildCallTree(recursion)!;

  it("nests recursive calls under their callers", () => {
    expect(tree.nodes).toHaveLength(6);
    expect(tree.roots.map((r) => r.meta.args[0][1])).toEqual(["1", "2", "3"]);
    const fact3 = tree.roots[2];
    expect(fact3.children[0].children[0].depth).toBe(2);
    expect(tree.width).toBe(3 * (NODE_W + GAP_X) - GAP_X);
  });

  it("centres parents over their children", () => {
    const fact2 = tree.roots[1];
    expect(fact2.x).toBe(fact2.children[0].x);
  });

  it("derives call status from the playhead", () => {
    const f2 = recursion.frames.f2;
    expect(callStatus(f2, "f2", 5, "f1")).toBe("future");
    expect(callStatus(f2, "f2", 15, "f3")).toBe("active");
    expect(callStatus(f2, "f2", 17, "f2")).toBe("current");
    expect(callStatus(f2, "f2", 18, "global")).toBe("done");
  });
});

describe("narration", () => {
  it("explains calls, returns and results", () => {
    expect(narrate(recursion, 4, RECURSION_CODE)).toMatchObject({ tone: "call" });
    expect(narrate(recursion, 4, RECURSION_CODE).text).toContain("`fact(n=1)`");
    expect(narrate(recursion, 7, RECURSION_CODE).text).toContain("returns `1`");
    const back = narrate(recursion, 8, RECURSION_CODE).text;
    expect(back).toContain("result of `fact` = `1`");
    expect(back).toContain("`total`: `0` → `1`");
    expect(narrate(recursion, 33, RECURSION_CODE).tone).toBe("done");
  });

  it("splits code spans", () => {
    expect(segments("a `b` c")).toEqual([
      { code: false, text: "a " },
      { code: true, text: "b" },
      { code: false, text: " c" },
    ]);
  });
});

describe("values", () => {
  const step = pointers.steps[pointers.steps.length - 1];
  it("renders short previews through the heap", () => {
    const nums = globalRef(pointers, pointers.steps.length - 1, "nums");
    expect(shortText({ k: "ref", id: Number(nums) }, step.heap)).toBe("[4, 7, 9]");
    expect(shortText({ k: "str", v: "hi" }, step.heap)).toBe("'hi'");
    expect(shortText({ k: "none" }, step.heap)).toBe("None");
  });

  it("compares values and quotes strings like Python", () => {
    expect(valuesEqual({ k: "int", v: 1 }, { k: "int", v: 1 })).toBe(true);
    expect(valuesEqual({ k: "int", v: 1 }, { k: "float", v: 1, r: "1.0" })).toBe(false);
    expect(valuesEqual({ k: "ref", id: 3 }, { k: "ref", id: 4 })).toBe(false);
    expect(pyStr("it's")).toBe('"it\'s"');
    expect(pyStr("a\nb")).toBe("'a\\nb'");
  });
});
