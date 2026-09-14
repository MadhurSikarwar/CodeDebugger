/**
 * Predict mode: generate "what happens next?" questions from a recorded trace
 * and check free-text answers against Python's own rendering of the value.
 */
import type { HeapObject, Trace, Value } from "@codelens/core";
import { computeChanges, varKey } from "./diff";
import { shortText } from "./values";

export interface Question {
  kind: "value" | "return";
  /** where the playhead sits while the question is open */
  askStep: number;
  /** the step that reveals the answer */
  revealStep: number;
  prompt: string;
  /** source line the question is about */
  line: number;
  answer: string;
  /** raw string for str answers, so unquoted replies are accepted */
  rawString?: string;
}

const MAX_SCAN = 20_000;
const FALLBACK_TEXT = /^[\w.]+\[\d+\]$/; // shortText's "list[12]" summary

function predictable(v: Value, heap: Record<string, HeapObject>, text: string): boolean {
  if (text.length > 60 || text.includes("…")) return false;
  switch (v.k) {
    case "none":
    case "bool":
    case "int":
    case "float":
      return true;
    case "str":
      return !v.cut;
    case "prim":
      return false;
    case "ref": {
      const obj = heap[String(v.id)];
      if (!obj || !["list", "tuple", "set", "dict"].includes(obj.kind)) return false;
      return !FALLBACK_TEXT.test(text);
    }
  }
}

export function nextQuestion(trace: Trace, from: number): Question | null {
  const steps = trace.steps;
  const end = Math.min(steps.length, from + MAX_SCAN);

  for (let j = Math.max(1, from + 1); j < end; j++) {
    const cur = steps[j];
    const prev = steps[j - 1];
    const top = cur.stack[cur.stack.length - 1];

    // "What will f(x) return?" — asked right after the call
    if (cur.ev === "call") {
      const meta = trace.frames[top.id];
      if (meta && meta.kind === "function" && !meta.unwound && meta.retStep !== undefined && meta.fn !== "__init__") {
        const retTop = steps[meta.retStep]?.stack.at(-1);
        if (retTop?.id === top.id && retTop.ret && retTop.ret.k !== "none") {
          const text = shortText(retTop.ret, steps[meta.retStep].heap, 60);
          if (predictable(retTop.ret, steps[meta.retStep].heap, text)) {
            const args = meta.args.filter(([n]) => n !== "self").map(([n, v]) => `${n}=${v}`).join(", ");
            return {
              kind: "return",
              askStep: j,
              revealStep: meta.retStep,
              prompt: `\`${meta.name}(${args})\` was just called. What will it return?`,
              line: meta.defLine,
              answer: text,
              rawString: retTop.ret.k === "str" ? retTop.ret.v : undefined,
            };
          }
        }
      }
    }

    // "After this line runs, what is x?" — only for lines that finish in the same frame
    if (prev.ev !== "line" || prev.stack.at(-1)?.id !== top.id || j - 1 < from) continue;
    const ch = computeChanges(prev, cur);
    for (const [name, v] of top.vars) {
      const key = varKey(top.id, name);
      if (!ch.changedVars.has(key) && !ch.newVars.has(key)) continue;
      const text = shortText(v, cur.heap, 60);
      if (!predictable(v, cur.heap, text)) continue;
      return {
        kind: "value",
        askStep: j - 1,
        revealStep: j,
        prompt: `After line ${prev.line} runs, what will \`${name}\` be?`,
        line: prev.line,
        answer: text,
        rawString: v.k === "str" ? v.v : undefined,
      };
    }
    // in-place mutation of a list/dict the frame references (append, item assignment)
    for (const [name, v] of top.vars) {
      if (v.k !== "ref" || ![...ch.changedSlots].some((s) => s.startsWith(`${v.id}/`))) continue;
      const text = shortText(v, cur.heap, 60);
      if (!predictable(v, cur.heap, text)) continue;
      return {
        kind: "value",
        askStep: j - 1,
        revealStep: j,
        prompt: `After line ${prev.line} runs, what will \`${name}\` contain?`,
        line: prev.line,
        answer: text,
      };
    }
  }
  return null;
}

/** Canonical form: whitespace outside quotes removed, quotes unified, True/False/None case-folded. */
export function normalizeAnswer(s: string): string {
  let out = "";
  let quote: string | null = null;
  for (const ch of s.trim()) {
    if (quote) {
      if (ch === quote) {
        quote = null;
        out += "'";
      } else out += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += "'";
    } else if (!/\s/.test(ch)) {
      out += ch;
    }
  }
  return out.replace(/\b(true|false|none)\b/gi, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

export function checkAnswer(q: Question, reply: string): boolean {
  const given = normalizeAnswer(reply);
  if (!given) return false;
  if (given === normalizeAnswer(q.answer)) return true;
  if (q.rawString !== undefined && reply.trim() === q.rawString.trim()) return true;
  const a = Number(given);
  const b = Number(normalizeAnswer(q.answer));
  return given !== "" && Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
}
