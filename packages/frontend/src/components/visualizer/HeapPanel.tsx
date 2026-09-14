/**
 * The heap area: every reachable object as a card on a grid, with index
 * pointers under arrays and an optional bar-chart view for numeric lists.
 */
import type { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type {
  ClassObject,
  DictObject,
  FunctionObject,
  HeapKind,
  HeapObject,
  InstanceObject,
  SequenceObject,
  Step,
} from "@codelens/core";
import { dictSlot, slotKey, type StepChanges } from "../../lib/diff";
import type { HeapGrid } from "../../lib/heapLayout";
import { isNumeric, kindLabel, numericValue } from "../../lib/values";
import { useExecution } from "../../stores/executionStore";
import { useHighlight } from "../../stores/highlightStore";
import { ValueView } from "./ValueView";
import "./HeapPanel.css";

/** An int variable displayed as a pointer into a list, e.g. `i` → cell 3. */
export interface IndexPointer {
  name: string;
  index: number;
  frameId: string;
  active: boolean;
}

interface HeapAreaProps {
  step: Step;
  grid: HeapGrid;
  stepIndex: number;
  changes: StepChanges;
  inlineKinds: ReadonlySet<HeapKind>;
  pointers: Map<string, IndexPointer[]>;
}

export function HeapArea({ step, grid, stepIndex, changes, inlineKinds, pointers }: HeapAreaProps) {
  return (
    <div
      className="heap-grid"
      style={{
        gridTemplateColumns: `repeat(${Math.max(1, grid.cols)}, max-content)`,
        gridTemplateRows: `repeat(${Math.max(1, grid.rows)}, max-content)`,
      }}
    >
      <AnimatePresence initial={false}>
        {grid.cells.map((cell) => (
          <HeapCard
            key={cell.id}
            id={cell.id}
            obj={step.heap[cell.id]}
            row={cell.row}
            col={cell.col}
            step={step}
            stepIndex={stepIndex}
            changes={changes}
            inlineKinds={inlineKinds}
            pointers={pointers.get(cell.id)}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}

interface CardProps {
  id: string;
  obj: HeapObject;
  row: number;
  col: number;
  step: Step;
  stepIndex: number;
  changes: StepChanges;
  inlineKinds: ReadonlySet<HeapKind>;
  pointers?: IndexPointer[];
}

function HeapCard(props: CardProps) {
  const { id, obj, row, col, changes } = props;
  const hover = useHighlight((s) => s.hover);
  const hot = useHighlight((s) => s.heapId === id);
  const isNew = changes.newObjects.has(id);

  return (
    <motion.div
      layout="position"
      data-heap-id={id}
      className={`heap-card heap-${obj.kind}${hot ? " heap-hot" : ""}`}
      style={{ gridRow: row + 1, gridColumn: col + 1 }}
      initial={{ opacity: 0, scale: 0.6 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.7, transition: { duration: 0.2 } }}
      transition={{ type: "spring", stiffness: 380, damping: 30 }}
      onMouseEnter={() => hover(id)}
      onMouseLeave={() => hover(null)}
    >
      {isNew && <span key={`new-${props.stepIndex}`} className="heap-new-ring" />}
      <CardBody {...props} />
    </motion.div>
  );
}

function CardBody(props: CardProps) {
  const { obj } = props;
  switch (obj.kind) {
    case "list":
    case "tuple":
    case "set":
      return <SequenceCard {...props} obj={obj} />;
    case "dict":
      return <DictCard {...props} obj={obj} />;
    case "instance":
      return <FieldsCard {...props} obj={obj} />;
    case "class":
      return <ClassCard {...props} obj={obj} />;
    case "function":
      return <FunctionCard obj={obj} id={props.id} />;
    case "module":
      return <Header label="module" title={obj.name} id={props.id} />;
    case "other":
      return (
        <>
          <Header label={obj.type} id={props.id} />
          <div className="heap-repr">{obj.repr}</div>
        </>
      );
  }
}

function Header({ label, title, id, extra }: { label: string; title?: string; id: string; extra?: ReactNode }) {
  return (
    <div className="heap-header">
      <span className="heap-type">{label}</span>
      {title && <span className="heap-title">{title}</span>}
      <span className="heap-spacer" />
      {extra}
      <span className="heap-id" title="Object identity — the same id means the same object">
        #{id}
      </span>
    </div>
  );
}

const flashClass = (changed: boolean) => (changed ? " flash-change" : "");

function SequenceCard({ id, obj, step, stepIndex, changes, inlineKinds, pointers }: CardProps & { obj: SequenceObject }) {
  const bars = useHighlight((s) => !!s.bars[id]);
  const toggleBars = useHighlight((s) => s.toggleBars);
  const total = obj.items.length + obj.more;
  const numeric = obj.items.length >= 2 && obj.items.every(isNumeric);
  const cols = obj.items.length + (obj.more ? 1 : 0) + 1; // +1: the "one past the end" slot
  const max = numeric ? Math.max(1e-9, ...obj.items.map((v) => Math.abs(numericValue(v)))) : 1;

  const markers = new Map<number, IndexPointer[]>();
  for (const p of pointers ?? []) {
    if (p.index < 0 || p.index > obj.items.length) continue;
    markers.set(p.index, [...(markers.get(p.index) ?? []), p]);
  }

  const toggle = numeric && obj.kind !== "set" && (
    <button
      className={`heap-mini-btn${bars ? " on" : ""}`}
      onClick={() => toggleBars(id)}
      title={bars ? "Show as cells" : "Show as bar chart"}
    >
      {bars ? "▦" : "▥"}
    </button>
  );

  return (
    <>
      <Header label={obj.type} id={id} title={`len ${total}`} extra={toggle} />
      {obj.items.length === 0 && obj.more === 0 ? (
        <div className="heap-empty">empty</div>
      ) : (
        <div
          className={`seq seq-${obj.kind}${bars ? " seq-bars" : ""}`}
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(${bars ? 26 : 34}px, max-content))` }}
        >
          {obj.items.map((v, i) => {
            const changed = changes.changedSlots.has(slotKey(id, i));
            return (
              <div key={i} className="seq-cell" style={{ gridRow: 1, gridColumn: i + 1 }}>
                {obj.kind !== "set" && (
                  <div className="seq-index">{obj.fieldNames?.[i] ?? i}</div>
                )}
                {bars ? (
                  <div className="bar-wrap">
                    <motion.div
                      className={`bar${numericValue(v) < 0 ? " bar-neg" : ""}${changed ? " bar-changed" : ""}`}
                      animate={{ height: `${Math.max(3, (Math.abs(numericValue(v)) / max) * 100)}%` }}
                      transition={{ type: "spring", stiffness: 300, damping: 26 }}
                    />
                    <span className="bar-label">{String(numericValue(v))}</span>
                  </div>
                ) : (
                  <div key={changed ? `c${stepIndex}` : "s"} className={`seq-value${flashClass(changed)}`}>
                    <ValueView value={v} heap={step.heap} ptrKey={`h${id}/${i}`} inlineKinds={inlineKinds} maxLen={14} />
                  </div>
                )}
              </div>
            );
          })}
          {obj.more > 0 && (
            <div className="seq-cell seq-more" style={{ gridRow: 1, gridColumn: obj.items.length + 1 }}>
              +{obj.more}
            </div>
          )}
          {[...markers.entries()].map(([index, ps]) => (
            <div key={`m${index}`} className="seq-markers" style={{ gridRow: 2, gridColumn: index + 1 }}>
              {ps.map((p) => (
                <motion.span
                  key={`${p.frameId}/${p.name}`}
                  layoutId={`idx-${id}-${p.frameId}-${p.name}`}
                  className={`idx-marker${p.active ? "" : " idx-inactive"}`}
                  style={{ ["--hue" as string]: hueFor(p.name) }}
                  transition={{ type: "spring", stiffness: 500, damping: 36 }}
                  title={`${p.name} = ${p.index}`}
                >
                  <span className="idx-caret">▲</span>
                  {p.name}
                </motion.span>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function hueFor(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (h * 7) % 360;
}

function DictCard({ id, obj, step, stepIndex, changes, inlineKinds }: CardProps & { obj: DictObject }) {
  return (
    <>
      <Header label={obj.type} id={id} title={`${obj.entries.length + obj.more} keys`} />
      {obj.entries.length === 0 ? (
        <div className="heap-empty">empty</div>
      ) : (
        <div className="kv">
          {obj.entries.map(([k, v], i) => {
            const changed = changes.changedSlots.has(slotKey(id, dictSlot(k)));
            return (
              <div className="kv-row" key={i}>
                <span className="kv-key">
                  <ValueView value={k} heap={step.heap} ptrKey={`h${id}/k${i}`} inlineKinds={inlineKinds} maxLen={18} />
                </span>
                <span key={changed ? `c${stepIndex}` : "s"} className={`kv-val${flashClass(changed)}`}>
                  <ValueView value={v} heap={step.heap} ptrKey={`h${id}/v${i}`} inlineKinds={inlineKinds} maxLen={22} />
                </span>
              </div>
            );
          })}
          {obj.more > 0 && <div className="kv-more">… {obj.more} more</div>}
        </div>
      )}
    </>
  );
}

function FieldsCard({ id, obj, step, stepIndex, changes, inlineKinds }: CardProps & { obj: InstanceObject }) {
  return (
    <>
      <Header label={kindLabel(obj)} id={id} />
      {obj.fields.length === 0 ? (
        <div className="heap-empty">no attributes</div>
      ) : (
        <div className="kv">
          {obj.fields.map(([name, v]) => {
            const changed = changes.changedSlots.has(slotKey(id, `f:${name}`));
            return (
              <div className="kv-row" key={name}>
                <span className="kv-key kv-field">{name}</span>
                <span key={changed ? `c${stepIndex}` : "s"} className={`kv-val${flashClass(changed)}`}>
                  <ValueView value={v} heap={step.heap} ptrKey={`h${id}/f:${name}`} inlineKinds={inlineKinds} maxLen={22} />
                </span>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function ClassCard({ id, obj, step, inlineKinds }: CardProps & { obj: ClassObject }) {
  return (
    <>
      <Header label="class" id={id} title={obj.name + (obj.bases.length ? `(${obj.bases.join(", ")})` : "")} />
      <div className="kv">
        {obj.attrs.map(([name, v]) => (
          <div className="kv-row" key={name}>
            <span className="kv-key kv-field">{name}</span>
            <span className="kv-val">
              <ValueView value={v} heap={step.heap} ptrKey={`h${id}/f:${name}`} inlineKinds={inlineKinds} maxLen={22} />
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

function FunctionCard({ obj, id }: { obj: FunctionObject; id: string }) {
  const parentName = useExecution((s) => (obj.parent ? s.trace?.frames[obj.parent]?.name : undefined));
  const parentAlive = useExecution((s) => {
    const step = s.trace?.steps[s.step];
    return !!obj.parent && !!step?.stack.some((f) => f.id === obj.parent);
  });
  return (
    <>
      <Header label={obj.parent ? "closure" : "function"} id={id} />
      <div className="heap-fn">
        ƒ {obj.name}({obj.params.join(", ")})
      </div>
      {(obj.line || obj.parent) && (
        <div className="heap-fn-meta">
          {obj.line && <span>defined on line {obj.line}</span>}
          {obj.parent && (
            <span className="heap-fn-parent" title="Variables of that call stay alive for this function">
              captures the frame of <b>{parentName ?? obj.parent}</b>
              {parentAlive ? "" : " (already returned)"}
            </span>
          )}
        </div>
      )}
    </>
  );
}
