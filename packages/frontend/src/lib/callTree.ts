/**
 * Build and lay out the call tree (every invocation over the whole run).
 * Leaves get consecutive x slots; parents are centred over their children.
 */
import type { FrameMeta, Trace } from "@codelens/core";

export interface CallNode {
  id: string;
  meta: FrameMeta;
  children: CallNode[];
  depth: number;
  x: number;
  y: number;
}

export interface CallTreeLayout {
  roots: CallNode[];
  nodes: CallNode[];
  width: number;
  height: number;
}

export const NODE_W = 124;
export const NODE_H = 46;
export const GAP_X = 14;
export const GAP_Y = 30;

export function buildCallTree(trace: Trace, maxNodes = 2000): CallTreeLayout | null {
  const entries = Object.entries(trace.frames).filter(([id]) => id !== "global");
  if (entries.length > maxNodes) return null;

  const byId = new Map<string, CallNode>();
  for (const [id, meta] of entries) byId.set(id, { id, meta, children: [], depth: 0, x: 0, y: 0 });
  const roots: CallNode[] = [];
  for (const node of byId.values()) {
    const parent = node.meta.caller ? byId.get(node.meta.caller) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const byCall = (a: CallNode, b: CallNode) => a.meta.callStep - b.meta.callStep;
  roots.sort(byCall);

  let nextLeaf = 0;
  let maxDepth = 0;
  const assign = (node: CallNode, depth: number) => {
    node.depth = depth;
    maxDepth = Math.max(maxDepth, depth);
    node.children.sort(byCall);
    if (node.children.length === 0) {
      node.x = nextLeaf++ * (NODE_W + GAP_X);
    } else {
      node.children.forEach((c) => assign(c, depth + 1));
      const first = node.children[0].x;
      const lastX = node.children[node.children.length - 1].x;
      node.x = (first + lastX) / 2;
    }
    node.y = depth * (NODE_H + GAP_Y);
  };
  roots.forEach((r) => assign(r, 0));

  return {
    roots,
    nodes: [...byId.values()],
    width: Math.max(1, nextLeaf) * (NODE_W + GAP_X) - GAP_X,
    height: (maxDepth + 1) * (NODE_H + GAP_Y) - GAP_Y,
  };
}

export type CallStatus = "future" | "active" | "current" | "done" | "failed";

export function callStatus(meta: FrameMeta, id: string, step: number, topFrameId: string | undefined): CallStatus {
  if (meta.callStep > step) return "future";
  if (id === topFrameId) return "current";
  if (meta.retStep !== undefined && meta.retStep <= step) return meta.unwound ? "failed" : "done";
  return "active";
}
