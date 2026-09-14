/**
 * The call stack column: one card per live frame, drawn as a stack that grows
 * as functions are called and shrinks as they return.
 */
import { AnimatePresence, motion } from "framer-motion";
import type { FrameMeta, FrameSnapshot, HeapKind, Step, Trace } from "@codelens/core";
import { varKey, type StepChanges } from "../../lib/diff";
import { useHighlight } from "../../stores/highlightStore";
import type { StackOrder } from "../../stores/settingsStore";
import { ValueView } from "./ValueView";
import "./CallStackPanel.css";

const MAX_VISIBLE_FRAMES = 36;

interface StackColumnProps {
  trace: Trace;
  step: Step;
  stepIndex: number;
  changes: StepChanges;
  order: StackOrder;
  inlineKinds: ReadonlySet<HeapKind>;
}

type Row = { kind: "frame"; frame: FrameSnapshot; depth: number } | { kind: "gap"; hidden: number };

export function StackColumn({ trace, step, stepIndex, changes, order, inlineKinds }: StackColumnProps) {
  const frames = step.stack;
  const top = frames[frames.length - 1];

  // very deep recursion: keep the global frame and the newest frames
  let rows: Row[] = frames.map((frame, depth) => ({ kind: "frame", frame, depth }));
  if (rows.length > MAX_VISIBLE_FRAMES) {
    const keepTop = MAX_VISIBLE_FRAMES - 3;
    rows = [rows[0], rows[1], { kind: "gap", hidden: rows.length - keepTop - 2 }, ...rows.slice(rows.length - keepTop)];
  }
  if (order === "newest-top") rows = rows.slice().reverse();

  // frames that closures still reference
  const closureParents = new Set<string>();
  for (const obj of Object.values(step.heap)) if (obj.kind === "function" && obj.parent) closureParents.add(obj.parent);

  return (
    <div className={`stack-column stack-${order}`}>
      <div className="stack-well">
        {order === "newest-top" && <div className="stack-growth">▲ stack grows</div>}
        <AnimatePresence initial={false}>
          {rows.map((row) =>
            row.kind === "gap" ? (
              <motion.div layout key="gap" className="stack-gap">
                ⋮ {row.hidden} more frames
              </motion.div>
            ) : (
              <FrameCard
                key={row.frame.id}
                frame={row.frame}
                meta={trace.frames[row.frame.id]}
                depth={row.depth}
                isTop={row.frame === top}
                step={step}
                stepIndex={stepIndex}
                changes={changes}
                inlineKinds={inlineKinds}
                isClosureScope={closureParents.has(row.frame.id)}
              />
            ),
          )}
        </AnimatePresence>
        {order === "oldest-top" && <div className="stack-growth">▼ stack grows</div>}
      </div>
    </div>
  );
}

interface FrameCardProps {
  frame: FrameSnapshot;
  meta: FrameMeta | undefined;
  depth: number;
  isTop: boolean;
  step: Step;
  stepIndex: number;
  changes: StepChanges;
  inlineKinds: ReadonlySet<HeapKind>;
  isClosureScope: boolean;
}

function eventBadge(step: Step, isTop: boolean): { label: string; tone: string } | null {
  if (!isTop) return { label: "waiting", tone: "muted" };
  switch (step.ev) {
    case "call":
      return { label: "called", tone: "call" };
    case "return":
      return { label: "returning", tone: "return" };
    case "yield":
      return { label: "yielding", tone: "return" };
    case "resume":
      return { label: "resumed", tone: "call" };
    case "exception":
      return { label: step.exc?.type ?? "raised", tone: "error" };
    case "uncaught":
      return { label: "crashed", tone: "error" };
    case "finish":
      return { label: "done", tone: "done" };
    default:
      return { label: "running", tone: "active" };
  }
}

function FrameCard({ frame, meta, depth, isTop, step, stepIndex, changes, inlineKinds, isClosureScope }: FrameCardProps) {
  const isGlobal = frame.id === "global";
  const params = new Set(meta?.args.map(([n]) => n));
  const badge = eventBadge(step, isTop);
  const pushed = changes.pushedFrames.has(frame.id);
  const title = meta?.name ?? (isGlobal ? "Global frame" : frame.id);
  const inspect = useHighlight((s) => s.inspect);
  const inspected = useHighlight((s) => s.inspected);

  return (
    <motion.div
      layout="position"
      className={[
        "frame-card",
        isTop && "frame-top",
        isGlobal && "frame-global",
        meta?.kind === "class" && "frame-class",
        meta?.kind === "generator" && "frame-generator",
        step.ev === "exception" && isTop && "frame-raising",
        step.ev === "uncaught" && isTop && "frame-raising",
      ]
        .filter(Boolean)
        .join(" ")}
      data-frame-inactive={isTop ? undefined : ""}
      initial={{ opacity: 0, y: -18, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, x: 40, scale: 0.94, transition: { duration: 0.22 } }}
      transition={{ type: "spring", stiffness: 420, damping: 34 }}
    >
      {isTop && <div className="frame-sp" title="Stack pointer: the frame currently executing">SP</div>}
      <div className="frame-header">
        <span className="frame-depth" title="Depth in the call stack">
          {depth}
        </span>
        <span className="frame-name">{title}</span>
        {meta?.kind === "generator" && <span className="frame-tag">generator</span>}
        {isClosureScope && (
          <span className="frame-tag frame-tag-closure" title="A function defined here still refers to this frame">
            closure scope
          </span>
        )}
        <span className="frame-spacer" />
        {badge && <span className={`frame-badge tone-${badge.tone}`}>{badge.label}</span>}
        <span className="frame-line">L{frame.line}</span>
      </div>

      <div className={`frame-vars${pushed ? " frame-vars-pushed" : ""}`}>
        {frame.vars.length === 0 && !frame.ret && <div className="frame-empty">no variables yet</div>}
        <AnimatePresence initial={false}>
          {frame.vars.map(([name, value]) => {
            const key = varKey(frame.id, name);
            const changed = changes.changedVars.has(key);
            const created = changes.newVars.has(key);
            return (
              <motion.div
                key={name}
                className={`var-row${params.has(name) && !isGlobal ? " var-param" : ""}`}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.18 }}
              >
                <button
                  className={`var-name${inspected?.frameId === frame.id && inspected.name === name ? " var-inspected" : ""}`}
                  title={`${params.has(name) && !isGlobal ? "Parameter. " : ""}Click for this variable's full history`}
                  onClick={() => inspect({ frameId: frame.id, name })}
                >
                  {name}
                </button>
                <span
                  // re-key on change so the flash animation restarts every step it changes
                  key={changed || created ? `chg-${stepIndex}` : "same"}
                  className={`var-value${changed ? " flash-change" : ""}${created ? " flash-new" : ""}`}
                >
                  <ValueView value={value} heap={step.heap} ptrKey={key} inlineKinds={inlineKinds} />
                </span>
              </motion.div>
            );
          })}
        </AnimatePresence>
        {frame.ret && (
          <motion.div
            className="var-row var-return"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ type: "spring", stiffness: 500, damping: 25 }}
          >
            <span className="var-name">{step.ev === "yield" ? "yield value" : "return value"}</span>
            <span className="var-value">
              <ValueView value={frame.ret} heap={step.heap} ptrKey={`${frame.id}/@return`} inlineKinds={inlineKinds} />
            </span>
          </motion.div>
        )}
      </div>
    </motion.div>
  );
}
