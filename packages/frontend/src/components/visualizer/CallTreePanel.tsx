/**
 * Call tree: every function invocation of the run as a tree. Calls appear as
 * the playhead reaches them, the executing path is highlighted, and finished
 * calls show their return values. Click a node to jump to that call.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { buildCallTree, callStatus, GAP_Y, NODE_H, NODE_W } from "../../lib/callTree";
import { truncate } from "../../lib/values";
import { useStepData } from "../../hooks/useStepData";
import { useExecution } from "../../stores/executionStore";
import "./CallTreePanel.css";

const PAD = 16;

export function CallTreePanel() {
  const { trace, index, step } = useStepData();
  const setStep = useExecution((s) => s.setStep);
  const [showFuture, setShowFuture] = useState(false);
  const [hideClasses, setHideClasses] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  const layout = useMemo(() => (trace ? buildCallTree(trace) : null), [trace]);
  const topId = step?.stack[step.stack.length - 1]?.id;
  const onStack = useMemo(() => new Set(step?.stack.map((f) => f.id)), [step]);

  const visible = useMemo(() => {
    if (!layout) return [];
    return layout.nodes.filter(
      (n) => (showFuture || n.meta.callStep <= index) && !(hideClasses && n.meta.kind === "class"),
    );
  }, [layout, index, showFuture, hideClasses]);
  const visibleIds = useMemo(() => new Set(visible.map((n) => n.id)), [visible]);

  // keep the executing call in view
  useEffect(() => {
    const el = scrollRef.current;
    const node = layout?.nodes.find((n) => n.id === topId);
    if (!el || !node) return;
    const cx = node.x + PAD + NODE_W / 2;
    const cy = node.y + PAD + NODE_H / 2;
    if (cx < el.scrollLeft + 40 || cx > el.scrollLeft + el.clientWidth - 40 || cy < el.scrollTop + 30 || cy > el.scrollTop + el.clientHeight - 30) {
      el.scrollTo({ left: cx - el.clientWidth / 2, top: cy - el.clientHeight / 2, behavior: "smooth" });
    }
  }, [topId, layout]);

  if (!trace) return <div className="calltree-empty">Run the program to build its call tree.</div>;
  if (!layout) return <div className="calltree-empty">Too many calls to draw a tree ({Object.keys(trace.frames).length}).</div>;
  if (layout.nodes.length === 0) return <div className="calltree-empty">No function calls in this program.</div>;

  return (
    <div className="calltree">
      <div className="calltree-bar">
        <span className="calltree-stat">
          {visible.length} / {layout.nodes.length} calls
        </span>
        <span className="panel-spacer" />
        <button className={`tool-btn${showFuture ? " on" : ""}`} onClick={() => setShowFuture(!showFuture)}>
          show future calls
        </button>
        <button className={`tool-btn${!hideClasses ? " on" : ""}`} onClick={() => setHideClasses(!hideClasses)}>
          class bodies
        </button>
      </div>
      <div className="calltree-scroll" ref={scrollRef}>
        <svg width={layout.width + PAD * 2} height={layout.height + PAD * 2}>
          <g transform={`translate(${PAD} ${PAD})`}>
            {visible.map((n) =>
              n.children
                .filter((c) => visibleIds.has(c.id))
                .map((c) => (
                  <path
                    key={`${n.id}-${c.id}`}
                    className={`ct-edge${onStack.has(c.id) ? " ct-edge-live" : ""}`}
                    d={`M ${n.x + NODE_W / 2} ${n.y + NODE_H} C ${n.x + NODE_W / 2} ${n.y + NODE_H + GAP_Y / 2}, ${c.x + NODE_W / 2} ${c.y - GAP_Y / 2}, ${c.x + NODE_W / 2} ${c.y}`}
                  />
                )),
            )}
            <AnimatePresence initial={false}>
              {visible.map((n) => {
                const status = callStatus(n.meta, n.id, index, topId);
                const fnLabel =
                  n.meta.fn === "<lambda>" ? "λ" : n.meta.fn.startsWith("<") || n.meta.fn === "constructor" ? n.meta.name : n.meta.fn;
                const label =
                  n.meta.kind === "class"
                    ? n.meta.name
                    : `${fnLabel}(${n.meta.args.filter(([a]) => a !== "self" && a !== "this").map(([, v]) => v).join(", ")})`;
                const result =
                  status === "done" ? `→ ${n.meta.ret ?? "None"}` : status === "failed" ? "✖ raised" : status === "future" ? "" : onStack.has(n.id) ? "running…" : "";
                return (
                  <motion.g
                    key={n.id}
                    className={`ct-node ct-${status}${onStack.has(n.id) ? " ct-onstack" : ""}`}
                    initial={{ opacity: 0, scale: 0.5 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ type: "spring", stiffness: 400, damping: 28 }}
                    onClick={() => setStep(n.meta.callStep)}
                  >
                    <title>{`${n.meta.name}(${n.meta.args.map(([a, v]) => `${a}=${v}`).join(", ")})${n.meta.ret !== undefined ? ` → ${n.meta.ret}` : ""}\nClick to jump to this call (step ${n.meta.callStep})`}</title>
                    <rect x={n.x} y={n.y} width={NODE_W} height={NODE_H} rx={7} />
                    <text x={n.x + NODE_W / 2} y={n.y + 19} className="ct-label">
                      {truncate(label, 17)}
                    </text>
                    <text x={n.x + NODE_W / 2} y={n.y + 36} className="ct-result">
                      {truncate(result, 18)}
                    </text>
                  </motion.g>
                );
              })}
            </AnimatePresence>
          </g>
        </svg>
      </div>
    </div>
  );
}
