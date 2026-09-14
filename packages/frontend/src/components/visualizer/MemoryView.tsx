/**
 * Memory view: the call stack on the left, the heap on the right, and pointer
 * arrows connecting them — the animated picture of program state at a step.
 */
import { useMemo, useRef } from "react";
import { LayoutGroup, MotionConfig } from "framer-motion";
import type { HeapKind, Step } from "@codelens/core";
import { useStepData } from "../../hooks/useStepData";
import { INLINE_KINDS, layoutHeap } from "../../lib/heapLayout";
import { useExecution } from "../../stores/executionStore";
import { useHighlight } from "../../stores/highlightStore";
import { useSettings } from "../../stores/settingsStore";
import { StackColumn } from "./CallStackPanel";
import { HeapArea, type IndexPointer } from "./HeapPanel";
import { PointerArrows } from "./PointerArrows";
import "./MemoryView.css";

const NO_INLINE: ReadonlySet<HeapKind> = new Set();

const INDEX_NAME =
  /^(i|j|k|l|r|m|n?idx|index|lo|hi|low|high|mid|middle|left|right|start|end|begin|stop|pos|ptr|p|q|slow|fast|cur|curr|top|front|rear|head|tail|pivot|write|read|w|col|row|c)$|(_i|_j|_idx|_index|_pos|Idx|Index)$/;

/** int locals that look like indexes, attached to the lists their frame references */
function indexPointers(step: Step): Map<string, IndexPointer[]> {
  const result = new Map<string, IndexPointer[]>();
  const topId = step.stack[step.stack.length - 1]?.id;
  for (const frame of step.stack) {
    const ints = frame.vars.filter(
      ([name, v]) => v.k === "int" && typeof v.v === "number" && INDEX_NAME.test(name),
    );
    if (ints.length === 0) continue;
    for (const [, v] of frame.vars) {
      if (v.k !== "ref") continue;
      const obj = step.heap[String(v.id)];
      if (!obj || (obj.kind !== "list" && obj.kind !== "tuple")) continue;
      const list = result.get(String(v.id)) ?? [];
      for (const [name, iv] of ints) {
        const index = (iv as { v: number }).v;
        if (index < 0 || index > obj.items.length) continue;
        if (list.some((p) => p.name === name && p.frameId === frame.id)) continue;
        list.push({ name, index, frameId: frame.id, active: frame.id === topId });
      }
      if (list.length) result.set(String(v.id), list);
    }
  }
  return result;
}

export function MemoryView() {
  const { trace, index, step, changes, stale } = useStepData();
  const status = useExecution((s) => s.status);
  const error = useExecution((s) => s.error);
  const settings = useSettings();
  const contentRef = useRef<HTMLDivElement>(null);
  const focusMemory = useHighlight((s) => s.focusMemory);
  const toggleFocus = useHighlight((s) => s.toggleFocus);

  const inlineKinds = settings.showFunctionObjects ? NO_INLINE : INLINE_KINDS;

  const grid = useMemo(() => {
    if (!step) return null;
    const frames = settings.stackOrder === "newest-top" ? step.stack.slice().reverse() : step.stack;
    return layoutHeap(step, frames, inlineKinds);
  }, [step, settings.stackOrder, inlineKinds]);

  const pointers = useMemo(
    () => (step && settings.indexPointers ? indexPointers(step) : new Map<string, IndexPointer[]>()),
    [step, settings.indexPointers],
  );

  const zoom = settings.memoryZoom;
  const setZoom = (z: number) => settings.set("memoryZoom", Math.round(Math.min(2, Math.max(0.4, z)) * 10) / 10);

  const empty = !trace || !step;
  return (
    <div className={`memory${stale ? " memory-stale" : ""}`}>
      <div className="panel-header">
        <span className="panel-title">Memory</span>
        {step && (
          <span className="memory-counts">
            {step.stack.length} frame{step.stack.length === 1 ? "" : "s"} · {grid?.cells.length ?? 0} object
            {grid?.cells.length === 1 ? "" : "s"}
          </span>
        )}
        <span className="panel-spacer" />
        <div className="memory-tools">
          <button
            className="tool-btn"
            onClick={() => settings.set("stackOrder", settings.stackOrder === "newest-top" ? "oldest-top" : "newest-top")}
            title="Flip stack direction"
          >
            {settings.stackOrder === "newest-top" ? "⇅ newest on top" : "⇅ oldest on top"}
          </button>
          <button
            className={`tool-btn${settings.showFunctionObjects ? " on" : ""}`}
            onClick={() => settings.set("showFunctionObjects", !settings.showFunctionObjects)}
            title="Draw functions and classes as heap objects"
          >
            ƒ objects
          </button>
          <button
            className={`tool-btn${settings.indexPointers ? " on" : ""}`}
            onClick={() => settings.set("indexPointers", !settings.indexPointers)}
            title="Show index variables (i, j, lo, hi…) as pointers under lists"
          >
            ▲ indexes
          </button>
          <span className="tool-sep" />
          <button className="tool-btn" onClick={() => setZoom(zoom - 0.1)} title="Zoom out">
            −
          </button>
          <button className="tool-btn zoom-label" onClick={() => setZoom(1)} title="Reset zoom">
            {Math.round(zoom * 100)}%
          </button>
          <button className="tool-btn" onClick={() => setZoom(zoom + 0.1)} title="Zoom in">
            +
          </button>
          <span className="tool-sep" />
          <button
            className={`tool-btn${focusMemory ? " on" : ""}`}
            onClick={toggleFocus}
            title={focusMemory ? "Show the editor again (F)" : "Focus mode: hide the editor (F)"}
          >
            {focusMemory ? "⤡ exit focus" : "⤢ focus"}
          </button>
        </div>
      </div>

      <div className="memory-scroll">
        {empty ? (
          <div className="memory-empty">
            {status === "running" ? (
              <div className="spinner-lg" />
            ) : status === "error" ? (
              <>
                <div className="empty-title">Couldn’t run the program</div>
                <div className="empty-sub">{error}</div>
              </>
            ) : trace?.compileError ? (
              <>
                <div className="empty-title">{trace.compileError.type}</div>
                <div className="empty-sub">
                  Line {trace.compileError.line}: {trace.compileError.msg}
                </div>
              </>
            ) : trace && trace.steps.length === 0 ? (
              <>
                <div className="empty-title">Nothing was recorded</div>
                <div className="empty-sub">{trace.end.message}</div>
              </>
            ) : (
              <>
                <div className="empty-art" aria-hidden>
                  <span />
                  <span />
                  <span />
                </div>
                <div className="empty-title">Run your program to see its memory</div>
                <div className="empty-sub">Stack frames, variables, objects and the pointers between them appear here.</div>
              </>
            )}
          </div>
        ) : (
          <MotionConfig reducedMotion={settings.animations ? "never" : "always"}>
            <LayoutGroup>
              <div
                ref={contentRef}
                className="memory-content"
                style={{ transform: zoom === 1 ? undefined : `scale(${zoom})` }}
              >
                <section className="memory-section">
                  <div className="section-label">Call stack</div>
                  <StackColumn
                    trace={trace}
                    step={step}
                    stepIndex={index}
                    changes={changes}
                    order={settings.stackOrder}
                    inlineKinds={inlineKinds}
                  />
                </section>
                <section className="memory-section memory-heap">
                  <div className="section-label">Heap objects</div>
                  {grid && grid.cells.length > 0 ? (
                    <HeapArea
                      step={step}
                      grid={grid}
                      stepIndex={index}
                      changes={changes}
                      inlineKinds={inlineKinds}
                      pointers={pointers}
                    />
                  ) : (
                    <div className="heap-none">No objects yet — lists, dicts and instances will appear here.</div>
                  )}
                </section>
                <PointerArrows
                  contentRef={contentRef}
                  stepKey={`${index}:${settings.stackOrder}:${settings.showFunctionObjects}:${settings.indexPointers}`}
                  zoom={zoom}
                  animate={settings.animations}
                />
              </div>
            </LayoutGroup>
          </MotionConfig>
        )}
        {stale && !empty && <div className="stale-veil">Code changed — press Run to re-record</div>}
      </div>
    </div>
  );
}
