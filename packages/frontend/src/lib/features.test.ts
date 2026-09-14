/** Tests for variable history, predict mode, error hints and tree layout. */
import { describe, expect, it } from "vitest";
import type { HeapObject, Step, Trace, Value } from "@codelens/core";
import recursionJson from "./__fixtures__/recursion.json";
import pointersJson from "./__fixtures__/pointers.json";
import { errorHint } from "./errorHints";
import { defaultExample, EXAMPLES } from "./examples";
import { LANGUAGE_ORDER } from "./languages";
import { primText, setValueLanguage } from "./values";
import { INLINE_KINDS, layoutHeap } from "./heapLayout";
import { currentEntryIndex, variableHistory } from "./history";
import { checkAnswer, nextQuestion, normalizeAnswer, type Question } from "./quiz";

const recursion = recursionJson as unknown as Trace;
const pointers = pointersJson as unknown as Trace;

describe("variable history", () => {
  it("lists every value of a global with the line that set it", () => {
    const h = variableHistory(recursion, { frameId: "global", name: "total" })!;
    expect(h.entries.map((e) => [e.step, e.line, e.kind, e.text])).toEqual([
      [2, 6, "created", "0"],
      [8, 8, "changed", "1"],
      [18, 8, "changed", "3"],
      [32, 8, "changed", "9"],
    ]);
    expect(h.series?.map((p) => p.value).slice(0, 3)).toEqual([0, 0, 0]);
    expect(currentEntryIndex(h, 10)).toBe(1);
    expect(currentEntryIndex(h, 0)).toBe(-1);
  });

  it("scopes local history to one invocation and marks arguments", () => {
    const h = variableHistory(recursion, { frameId: "f5", name: "n" })!;
    expect(h.firstStep).toBe(23);
    expect(h.lastStep).toBe(30);
    expect(h.entries).toEqual([expect.objectContaining({ step: 23, line: null, kind: "created", text: "2" })]);
  });

  it("tracks in-place mutation of referenced lists and drops non-numeric series", () => {
    const h = variableHistory(pointers, { frameId: "global", name: "nums" })!;
    expect(h.entries.map((e) => e.text)).toEqual(["[4, 2, 9]", "[4, 7, 9]"]);
    expect(h.series).toBeNull();
  });

  it("returns null for frames that never ran", () => {
    expect(variableHistory(recursion, { frameId: "f999", name: "n" })).toBeNull();
  });
});

describe("predict mode", () => {
  it("asks about the next variable change from the start", () => {
    const q = nextQuestion(recursion, 0)!;
    expect(q).toMatchObject({ kind: "value", askStep: 1, revealStep: 2, line: 6, answer: "0" });
    expect(q.prompt).toContain("`total`");
  });

  it("asks what a call returns and reveals at its return step", () => {
    const q = nextQuestion(recursion, 20)!;
    expect(q).toMatchObject({ kind: "return", askStep: 23, revealStep: 30, answer: "2" });
    expect(q.prompt).toContain("`fact(n=2)`");
  });

  it("asks about new variables, then in-place list mutation", () => {
    const n = pointers.steps.length;
    expect(nextQuestion(pointers, n - 3)).toMatchObject({ answer: "1", prompt: expect.stringContaining("`i`") });
    const q = nextQuestion(pointers, n - 2)!; // line 11: nums[i] = 7
    expect(q.answer).toBe("[4, 7, 9]");
    expect(q.prompt).toContain("contain");
  });

  it("returns null at the end of the trace", () => {
    expect(nextQuestion(recursion, recursion.steps.length - 1)).toBeNull();
  });

  it("checks answers leniently but not sloppily", () => {
    const list: Question = { kind: "value", askStep: 0, revealStep: 1, prompt: "", line: 1, answer: "[4, 7, 9]" };
    expect(checkAnswer(list, "[4,7,9]")).toBe(true);
    expect(checkAnswer(list, "[4, 9, 7]")).toBe(false);
    const str: Question = { ...list, answer: "'hello world'", rawString: "hello world" };
    expect(checkAnswer(str, '"hello world"')).toBe(true);
    expect(checkAnswer(str, "hello world")).toBe(true);
    expect(checkAnswer(str, "'helloworld'")).toBe(false);
    expect(checkAnswer({ ...list, answer: "88.5" }, "88.50")).toBe(true);
    expect(checkAnswer({ ...list, answer: "True" }, "true")).toBe(true);
    expect(checkAnswer(list, "   ")).toBe(false);
    expect(normalizeAnswer("{ 'a' : None }")).toBe("{'a':None}");
  });
});

describe("error hints", () => {
  it("explains common runtime errors", () => {
    expect(errorHint("IndexError", "list index out of range")).toContain("n - 1");
    expect(errorHint("TypeError", "'NoneType' object is not subscriptable")).toContain("return");
    expect(errorHint("TypeError", 'can only concatenate str (not "int") to str')).toContain("str(n)");
    expect(errorHint("NameError", "name 'totl' is not defined")).toContain("`totl`");
    expect(errorHint("RecursionError", "maximum recursion depth exceeded")).toContain("base case");
  });

  it("explains syntax errors and stays quiet for unknown ones", () => {
    expect(errorHint("SyntaxError", "expected ':'")).toContain("`:`");
    expect(errorHint("SyntaxError", "something odd")).toBeNull();
    expect(errorHint("MyCustomError", "boom")).toBeNull();
    expect(errorHint(undefined, undefined)).toBeNull();
  });
});

describe("languages", () => {
  it("spells values the way each language does", () => {
    try {
      setValueLanguage("javascript");
      expect(primText({ k: "none" })).toBe("null");
      expect(primText({ k: "bool", v: true })).toBe("true");
      expect(primText({ k: "str", v: "it's" })).toBe('"it\'s"');
      setValueLanguage("cpp");
      expect(primText({ k: "none" })).toBe("nullptr");
      setValueLanguage("c");
      expect(primText({ k: "none" })).toBe("NULL");
      setValueLanguage("python");
      expect(primText({ k: "bool", v: false })).toBe("False");
    } finally {
      setValueLanguage("python");
    }
  });

  it("picks error hints per language", () => {
    expect(errorHint("NullPointerException", "", "java")).toContain("`null`");
    expect(errorHint("TypeError", "Cannot read properties of undefined (reading 'x')", "javascript")).toContain("`.x`");
    expect(errorHint("SIGSEGV", "Segmentation fault", "c")).toContain("`NULL`");
    expect(errorHint("std::invalid_argument", "", "cpp")).toContain("catch");
    // Python rules don't leak into other languages
    expect(errorHint("IndexError", "list index out of range", "java")).toBeNull();
  });

  it("has examples for every language, each with a default", () => {
    for (const id of LANGUAGE_ORDER) {
      expect(EXAMPLES.filter((e) => e.language === id).length).toBeGreaterThanOrEqual(4);
      expect(defaultExample(id).language).toBe(id);
    }
  });
});

describe("tree layout", () => {
  const ref = (id: number): Value => ({ k: "ref", id });
  const none: Value = { k: "none" };
  const node = (key: number, left: Value, right: Value): HeapObject => ({
    kind: "instance",
    type: "TreeNode",
    fields: [
      ["key", { k: "int", v: key }],
      ["left", left],
      ["right", right],
    ],
  });
  //        8(1)
  //      /      \
  //    3(2)     10(3)
  //   /   \
  // 1(4)  6(5)
  const step: Step = {
    line: 1,
    ev: "line",
    out: 0,
    stack: [{ id: "global", line: 1, vars: [["root", ref(1)]] }],
    heap: {
      "1": node(8, ref(2), ref(3)),
      "2": node(3, ref(4), ref(5)),
      "3": node(10, none, none),
      "4": node(1, none, none),
      "5": node(6, none, none),
    },
  };

  it("draws a binary tree sideways: left subtree along the row, right subtree below", () => {
    const grid = layoutHeap(step, step.stack, INLINE_KINDS);
    const at = Object.fromEntries(grid.cells.map((c) => [c.id, [c.row, c.col]]));
    expect(at).toEqual({
      "1": [0, 0],
      "2": [0, 1],
      "4": [0, 2],
      "5": [1, 2],
      "3": [2, 1],
    });
    expect(grid.rows).toBe(3);
    expect(grid.cols).toBe(3);
  });
});
