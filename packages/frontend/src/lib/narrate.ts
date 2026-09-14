/**
 * Plain-language narration of what a step means — written for learners.
 *
 * Text uses `backticks` for code spans; the NarrationBar renders them.
 */
import type { Step, Trace } from "@codelens/core";
import { computeChanges } from "./diff";
import { errorHint } from "./errorHints";
import { languageSpec } from "./languages";
import { nameFor, shortText } from "./values";

export type Tone = "info" | "call" | "return" | "change" | "error" | "done";

export interface Narration {
  tone: Tone;
  text: string;
  detail?: string;
}

function callLabel(trace: Trace, frameId: string): string {
  const m = trace.frames[frameId];
  if (!m) return frameId;
  if (m.kind === "class") return m.name;
  return `${m.name}(${m.args.map(([n, v]) => `${n}=${v}`).join(", ")})`;
}

function codeLine(lines: string[], line: number): string {
  return (lines[line - 1] ?? "").trim();
}

function describeEffects(prev: Step, cur: Step): string[] {
  const out: string[] = [];
  const ch = computeChanges(prev, cur);
  const top = cur.stack[cur.stack.length - 1];
  const prevTop = prev.stack.find((f) => f.id === top.id);

  for (const [name, v] of top.vars) {
    const key = `${top.id}/${name}`;
    if (ch.newVars.has(key)) out.push(`created \`${name}\` = \`${shortText(v, cur.heap, 32)}\``);
    else if (ch.changedVars.has(key)) {
      const old = prevTop?.vars.find(([n]) => n === name)?.[1];
      const oldText = old ? shortText(old, prev.heap, 20) : "?";
      out.push(`\`${name}\`: \`${oldText}\` → \`${shortText(v, cur.heap, 20)}\``);
    }
  }
  if (prevTop) {
    const names = new Set(top.vars.map(([n]) => n));
    for (const [name] of prevTop.vars) if (!names.has(name)) out.push(`deleted \`${name}\``);
  }

  // container mutations (append, item assignment, attribute writes)
  const touched = new Map<string, number>();
  for (const key of ch.changedSlots) {
    const id = key.slice(0, key.indexOf("/"));
    touched.set(id, (touched.get(id) ?? 0) + 1);
  }
  for (const [id] of touched) {
    const obj = cur.heap[id];
    const old = prev.heap[id];
    if (!obj || !old) continue;
    const who = nameFor(cur, Number(id));
    const label = who ? `\`${who}\`` : `a ${obj.type}`;
    if ((obj.kind === "list" || obj.kind === "set") && (old.kind === obj.kind)) {
      const delta = obj.items.length + obj.more - (old.items.length + old.more);
      if (delta > 0) out.push(`${label} grew to ${obj.items.length + obj.more} items`);
      else if (delta < 0) out.push(`${label} shrank to ${obj.items.length + obj.more} items`);
      else out.push(`${label} was modified in place`);
    } else if (obj.kind === "dict" && old.kind === "dict") {
      out.push(`${label} now has ${obj.entries.length + obj.more} keys`);
    } else if (obj.kind === "instance") {
      out.push(`${label}'s fields changed`);
    }
  }
  for (const id of ch.newObjects) {
    const obj = cur.heap[id];
    if (!obj || obj.kind === "function" || obj.kind === "class" || obj.kind === "module") continue;
    if (!touched.has(id) && out.length < 6) {
      const who = nameFor(cur, Number(id));
      if (!who || !out.some((s) => s.includes(`\`${who}\``))) {
        out.push(`new ${obj.kind === "instance" ? obj.type + " object" : obj.type} on the heap`);
      }
    }
  }
  return out.slice(0, 6);
}

export function narrate(trace: Trace, i: number, lines: string[]): Narration {
  const cur = trace.steps[i];
  if (!cur) return { tone: "info", text: "Press Run to record the program's execution." };
  const prev = trace.steps[i - 1];
  const top = cur.stack[cur.stack.length - 1];
  const meta = trace.frames[top.id];

  switch (cur.ev) {
    case "call": {
      const caller = cur.stack[cur.stack.length - 2];
      return {
        tone: "call",
        text: meta?.kind === "class"
          ? `Running the body of \`${meta.name}\` to build the class.`
          : `Calling \`${callLabel(trace, top.id)}\` — a new frame is pushed onto the stack.`,
        detail: `Stack depth ${cur.stack.length}` + (caller ? ` · called from line ${caller.line}` : ""),
      };
    }
    case "return": {
      const ret = top.ret ? shortText(top.ret, cur.heap, 40) : "None";
      const isVoid = top.ret?.k === "prim" && top.ret.type === "void";
      return {
        tone: "return",
        text: meta?.kind === "class"
          ? `${meta.name.startsWith("static init") ? "Static initialisation" : "Class body"} finished — \`${meta.name.replace(/^(class |static init )/, "")}\` is ready.`
          : isVoid
            ? `\`${meta?.name ?? "function"}\` finishes (no return value) — its frame will be popped.`
            : `\`${meta?.name ?? "function"}\` returns \`${ret}\` — its frame will be popped.`,
        detail: `Line ${cur.line}: ${codeLine(lines, cur.line)}`,
      };
    }
    case "yield":
      return {
        tone: "return",
        text: `Generator \`${meta?.name}\` yields \`${top.ret ? shortText(top.ret, cur.heap, 30) : "None"}\` and pauses (its frame is kept alive).`,
      };
    case "resume":
      return { tone: "call", text: `Generator \`${meta?.name}\` resumes where it left off on line ${cur.line}.` };
    case "exception":
      return {
        tone: "error",
        text: `\`${cur.exc?.type}\` raised${cur.exc?.msg ? `: ${cur.exc.msg}` : ""}`,
        detail:
          `in ${meta?.name ?? "the program"} on line ${cur.line}` +
          (languageSpec(trace.language).id === "c" ? "" : ` — the runtime looks for a matching ${languageSpec(trace.language).words.handler} block`),
      };
    case "uncaught":
      return {
        tone: "error",
        text: `Program crashed with an uncaught \`${cur.exc?.type}\`${cur.exc?.msg ? `: ${cur.exc.msg}` : ""}`,
        detail:
          errorHint(cur.exc?.type, cur.exc?.msg, trace.language) ??
          (trace.language === "c" ? "The program was stopped by the operating system." : `No ${languageSpec(trace.language).words.handler} block handled it.`),
      };
    case "finish":
      return {
        tone: "done",
        text: trace.end.reason === "exit" ? trace.end.message ?? "Program exited." : "Program finished.",
        detail: `${trace.stats.steps.toLocaleString()} steps · ${trace.stats.calls} function call${trace.stats.calls === 1 ? "" : "s"} · max stack depth ${trace.stats.maxDepth}`,
      };
    case "line": {
      const next = `Next: line ${cur.line} \`${codeLine(lines, cur.line)}\``;
      if (!prev) return { tone: "info", text: "Program starts — the global frame is created.", detail: next };
      if (prev.ev === "return" && prev.stack.length > cur.stack.length) {
        const retMeta = trace.frames[prev.stack[prev.stack.length - 1].id];
        const ret = prev.stack[prev.stack.length - 1].ret;
        const effects = describeEffects(prev, cur);
        return {
          tone: "return",
          text: `Back in \`${meta?.name ?? "global"}\` with the result of \`${retMeta?.name}\` = \`${ret ? shortText(ret, prev.heap, 30) : "None"}\``
            + (effects.length ? ` — ${effects.join(", ")}` : ""),
          detail: next,
        };
      }
      const samePlace = prev.stack[prev.stack.length - 1]?.id === top.id;
      const effects = samePlace || prev.ev === "exception" ? describeEffects(prev, cur) : [];
      if (prev.ev === "exception" && samePlace) {
        return { tone: "change", text: `Exception handled — execution continues at line ${cur.line}.`, detail: next };
      }
      if (samePlace && prev.ev === "line") {
        const executed = `Line ${prev.line} ran`;
        return {
          tone: effects.length ? "change" : "info",
          text: effects.length ? `${executed}: ${effects.join(", ")}` : `${executed} \`${codeLine(lines, prev.line)}\``,
          detail: next,
        };
      }
      return { tone: "info", text: next };
    }
  }
}

/** Split narration text into plain and code segments. */
export function segments(text: string): { code: boolean; text: string }[] {
  return text.split("`").map((t, i) => ({ code: i % 2 === 1, text: t })).filter((s) => s.text);
}
