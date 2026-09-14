import type { HeapKind, HeapObject, Value } from "@codelens/core";
import { useHighlight } from "../../stores/highlightStore";
import { rendersInline } from "../../lib/heapLayout";
import { describeObject, primText, truncate } from "../../lib/values";

interface ValueViewProps {
  value: Value;
  heap: Record<string, HeapObject>;
  /** unique key of the slot this value lives in; required to draw an arrow */
  ptrKey?: string;
  /** object kinds rendered as inline chips instead of arrows */
  inlineKinds: ReadonlySet<HeapKind>;
  maxLen?: number;
}

export function ValueView({ value, heap, ptrKey, inlineKinds, maxLen = 28 }: ValueViewProps) {
  const hover = useHighlight((s) => s.hover);
  const hotPtr = useHighlight((s) => s.ptrKey);

  if (value.k !== "ref") {
    const full = primText(value);
    return (
      <span className={`v v-${value.k}`} title={full.length > maxLen ? full : undefined}>
        {truncate(full, maxLen)}
      </span>
    );
  }

  const id = String(value.id);
  const obj = heap[id];
  if (!obj) return <span className="v v-missing" title="Not shown (heap display limit)">#{id}</span>;

  if (rendersInline(obj, inlineKinds)) {
    return (
      <span className={`v-chip v-chip-${obj.kind}`} title={describeObject(obj)}>
        {truncate(describeObject(obj), maxLen)}
      </span>
    );
  }

  return (
    <span
      className={`ptr${hotPtr === ptrKey ? " ptr-hot" : ""}`}
      data-ptr={id}
      data-ptr-key={ptrKey}
      title={`${describeObject(obj)} · object #${id}`}
      onMouseEnter={() => hover(id, ptrKey)}
      onMouseLeave={() => hover(null)}
    >
      <span className="ptr-dot" />
    </span>
  );
}
