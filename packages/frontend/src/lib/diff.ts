/**
 * Differences between two consecutive snapshots — the input for every
 * "something changed here" animation (flashes, pops, arrow draws).
 */
import type { HeapObject, Step, Value } from "@codelens/core";
import { valuesEqual } from "./values";

export interface StepChanges {
  /** `${frameId}/${name}` for variables whose value changed */
  changedVars: Set<string>;
  /** `${frameId}/${name}` for variables that did not exist before */
  newVars: Set<string>;
  /** `${heapId}/${slotKey}` for container slots / fields that changed or appeared */
  changedSlots: Set<string>;
  /** heap ids that were not reachable in the previous step */
  newObjects: Set<string>;
  pushedFrames: Set<string>;
  poppedFrames: string[];
}

export const EMPTY_CHANGES: StepChanges = {
  changedVars: new Set(),
  newVars: new Set(),
  changedSlots: new Set(),
  newObjects: new Set(),
  pushedFrames: new Set(),
  poppedFrames: [],
};

export const varKey = (frameId: string, name: string) => `${frameId}/${name}`;
export const slotKey = (heapId: string | number, slot: string | number) => `${heapId}/${slot}`;

/** Slot keys: list index "3", dict entry "k:<repr>", field "f:name". */
function slots(obj: HeapObject): [string, Value][] {
  switch (obj.kind) {
    case "list":
    case "tuple":
    case "set":
      return obj.items.map((v, i) => [String(i), v]);
    case "dict":
      return obj.entries.map(([k, v]) => [`k:${JSON.stringify(k)}`, v]);
    case "instance":
      return obj.fields.map(([n, v]) => [`f:${n}`, v]);
    case "class":
      return obj.attrs.map(([n, v]) => [`f:${n}`, v]);
    default:
      return [];
  }
}

export function dictSlot(k: Value): string {
  return `k:${JSON.stringify(k)}`;
}

export function computeChanges(prev: Step | undefined, cur: Step | undefined): StepChanges {
  if (!cur || !prev) return EMPTY_CHANGES;
  const changes: StepChanges = {
    changedVars: new Set(),
    newVars: new Set(),
    changedSlots: new Set(),
    newObjects: new Set(),
    pushedFrames: new Set(),
    poppedFrames: [],
  };

  const prevFrames = new Map(prev.stack.map((f) => [f.id, f]));
  const curIds = new Set(cur.stack.map((f) => f.id));
  for (const f of prev.stack) if (!curIds.has(f.id)) changes.poppedFrames.push(f.id);

  for (const f of cur.stack) {
    const pf = prevFrames.get(f.id);
    if (!pf) {
      changes.pushedFrames.add(f.id);
      continue;
    }
    const before = new Map(pf.vars);
    for (const [name, v] of f.vars) {
      const old = before.get(name);
      if (old === undefined) changes.newVars.add(varKey(f.id, name));
      else if (!valuesEqual(old, v)) changes.changedVars.add(varKey(f.id, name));
    }
  }

  for (const [id, obj] of Object.entries(cur.heap)) {
    const old = prev.heap[id];
    if (!old) {
      changes.newObjects.add(id);
      continue;
    }
    const before = new Map(slots(old));
    for (const [key, v] of slots(obj)) {
      const o = before.get(key);
      if (o === undefined || !valuesEqual(o, v)) changes.changedSlots.add(slotKey(id, key));
    }
  }
  return changes;
}
