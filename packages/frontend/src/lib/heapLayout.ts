/**
 * Arrange heap objects on a grid so pointer arrows mostly flow left → right.
 *
 * Roots are discovered in the order the stack panel lists variables; each new
 * root starts a row. A depth-first walk places linked objects (Node → Node →
 * Node, or an instance's fields) along the same row. When a container holds
 * several objects (a list of lists, a dict of objects), its first child stays
 * on the row and later children open new rows directly beneath it, aligned in
 * the child column — so a matrix renders as a column of row-lists.
 */
import type { FrameSnapshot, HeapKind, HeapObject, Step, Value } from "@codelens/core";

export const INLINE_KINDS: ReadonlySet<HeapKind> = new Set(["function", "class", "module"]);

/**
 * Whether an object is drawn as an inline chip rather than a heap card.
 * Closures always get a card: the frame they captured is the whole point.
 */
export function rendersInline(obj: HeapObject, inlineKinds: ReadonlySet<HeapKind>): boolean {
  if (!inlineKinds.has(obj.kind)) return false;
  return !(obj.kind === "function" && obj.parent);
}

export interface HeapCell {
  id: string;
  row: number;
  col: number;
}

export interface HeapGrid {
  cells: HeapCell[];
  rows: number;
  cols: number;
}

function childRefs(obj: HeapObject): number[] {
  const refs: number[] = [];
  const add = (v: Value) => {
    if (v.k === "ref") refs.push(v.id);
  };
  switch (obj.kind) {
    case "list":
    case "tuple":
    case "set":
      obj.items.forEach(add);
      break;
    case "dict":
      obj.entries.forEach(([k, v]) => {
        add(k);
        add(v);
      });
      break;
    case "instance":
      obj.fields.forEach(([, v]) => add(v));
      break;
    case "class":
      obj.attrs.forEach(([, v]) => add(v));
      break;
  }
  return refs;
}

export function layoutHeap(step: Step, frames: FrameSnapshot[], hidden: ReadonlySet<HeapKind>): HeapGrid {
  const cells: HeapCell[] = [];
  const placed = new Set<string>();
  const rowEnd: number[] = []; // next free column per row

  const visible = (id: string) => {
    const o = step.heap[id];
    return !!o && !rendersInline(o, hidden);
  };

  const insertRow = (at: number) => {
    for (const c of cells) if (c.row >= at) c.row++;
    rowEnd.splice(at, 0, 0);
  };

  const place = (id: string, row: number, col: number) => {
    placed.add(id);
    cells.push({ id, row, col });
    rowEnd[row] = Math.max(rowEnd[row] ?? 0, col + 1);
    const self = cells[cells.length - 1];
    const firstCell = cells.length - 1;

    const obj = step.heap[id];
    const isContainer = obj.kind !== "instance";
    let n = 0;
    for (const childNum of childRefs(obj)) {
      const child = String(childNum);
      if (placed.has(child) || !visible(child)) continue;
      if (!isContainer || n === 0) {
        place(child, self.row, rowEnd[self.row]);
      } else {
        const bottom = Math.max(...cells.slice(firstCell).map((c) => c.row));
        insertRow(bottom + 1);
        place(child, bottom + 1, self.col + 1);
      }
      n++;
    }
  };

  const root = (v: Value | undefined) => {
    if (!v || v.k !== "ref") return;
    const id = String(v.id);
    if (placed.has(id) || !visible(id)) return;
    const row = rowEnd.length;
    rowEnd.push(0);
    place(id, row, 0);
  };

  for (const f of frames) {
    for (const [, v] of f.vars) root(v);
    root(f.ret);
  }
  // objects reachable only through hidden kinds (class attributes) or watches
  for (const id of Object.keys(step.heap)) root({ k: "ref", id: Number(id) });

  return {
    cells,
    rows: rowEnd.length,
    cols: rowEnd.reduce((m, c) => Math.max(m, c), 0),
  };
}
