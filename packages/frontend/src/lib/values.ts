import type { HeapObject, Step, Value } from "@codelens/core";

export function valuesEqual(a: Value | undefined, b: Value | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.k !== b.k) return false;
  switch (a.k) {
    case "none":
      return true;
    case "ref":
      return a.id === (b as typeof a).id;
    case "float":
      return a.r === (b as typeof a).r;
    case "prim":
      return a.r === (b as typeof a).r;
    default:
      return (a as { v: unknown }).v === (b as { v: unknown }).v;
  }
}

export function primText(v: Value): string {
  switch (v.k) {
    case "none":
      return "None";
    case "bool":
      return v.v ? "True" : "False";
    case "int":
      return String(v.v);
    case "float":
      return v.r;
    case "str":
      return pyStr(v.v) + (v.cut ? "…" : "");
    case "prim":
      return v.r;
    case "ref":
      return `#${v.id}`;
  }
}

/** Python-style single-quoted string literal. */
export function pyStr(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  const body = s
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "\\r");
  return quote + (quote === "'" ? body.replace(/'/g, "\\'") : body) + quote;
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, Math.max(1, max - 1)) + "…";
}

/**
 * Short human-readable text for any value, following pointers into the heap
 * (used by narration, watches, tooltips, and the timeline).
 */
export function shortText(v: Value, heap: Record<string, HeapObject>, max = 40, depth = 0): string {
  if (v.k !== "ref") return truncate(primText(v), max);
  const obj = heap[String(v.id)];
  if (!obj) return `#${v.id}`;
  if (depth > 2) return describeObject(obj);
  const inner = (x: Value) => shortText(x, heap, 16, depth + 1);
  switch (obj.kind) {
    case "list":
    case "tuple":
    case "set": {
      const [open, close] = obj.kind === "list" ? ["[", "]"] : obj.kind === "tuple" ? ["(", ")"] : ["{", "}"];
      const parts = obj.items.map(inner);
      if (obj.more) parts.push(`… +${obj.more}`);
      const text = open + parts.join(", ") + (obj.kind === "tuple" && obj.items.length === 1 ? "," : "") + close;
      return text.length <= max ? text : `${obj.type}[${obj.items.length + obj.more}]`;
    }
    case "dict": {
      const text = "{" + obj.entries.map(([k, val]) => `${inner(k)}: ${inner(val)}`).join(", ") + (obj.more ? ", …" : "") + "}";
      return text.length <= max ? text : `dict[${obj.entries.length + obj.more}]`;
    }
    default:
      return truncate(describeObject(obj), max);
  }
}

export function describeObject(obj: HeapObject): string {
  switch (obj.kind) {
    case "list":
    case "tuple":
    case "set":
      return `${obj.type}[${obj.items.length + obj.more}]`;
    case "dict":
      return `${obj.type}[${obj.entries.length + obj.more}]`;
    case "instance":
      return `${obj.type} object`;
    case "class":
      return `class ${obj.name}`;
    case "function":
      return `ƒ ${obj.name}(${obj.params.join(", ")})`;
    case "module":
      return `module ${obj.name}`;
    case "other":
      return obj.repr;
  }
}

export function kindLabel(obj: HeapObject): string {
  switch (obj.kind) {
    case "instance":
      return `${obj.type} instance`;
    case "class":
      return "class";
    case "function":
      return "function";
    default:
      return obj.type;
  }
}

/** Find a variable name that points at a heap object (top frame first). */
export function nameFor(step: Step, id: number): string | null {
  for (let f = step.stack.length - 1; f >= 0; f--) {
    for (const [name, v] of step.stack[f].vars) {
      if (v.k === "ref" && v.id === id) return name;
    }
  }
  return null;
}

export function isNumeric(v: Value): boolean {
  return (v.k === "int" && typeof v.v === "number") || (v.k === "float" && v.v !== null) || v.k === "bool";
}

export function numericValue(v: Value): number {
  if (v.k === "int") return Number(v.v);
  if (v.k === "float") return v.v ?? 0;
  if (v.k === "bool") return v.v ? 1 : 0;
  return 0;
}
