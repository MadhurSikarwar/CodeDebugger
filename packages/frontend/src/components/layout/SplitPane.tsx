/** Two panes with a draggable divider; the ratio persists per `id`. */
import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useHighlight } from "../../stores/highlightStore";

interface SplitPaneProps {
  id: string;
  direction: "horizontal" | "vertical";
  initial: number;
  min?: number;
  max?: number;
  children: [ReactNode, ReactNode];
  /** hide the first pane (kept mounted) and give the second all the space */
  collapseFirst?: boolean;
}

const load = (id: string, fallback: number) => {
  try {
    const v = Number(localStorage.getItem(`codelens.split.${id}`));
    return v > 0 && v < 1 ? v : fallback;
  } catch {
    return fallback;
  }
};

export function SplitPane({ id, direction, initial, min = 0.15, max = 0.85, children, collapseFirst = false }: SplitPaneProps) {
  const [ratio, setRatio] = useState(() => load(id, initial));
  const ref = useRef<HTMLDivElement>(null);
  const bumpLayout = useHighlight((s) => s.bumpLayout);
  const horizontal = direction === "horizontal";

  const onPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      e.preventDefault();
      const el = ref.current!;
      const rect = el.getBoundingClientRect();
      document.body.classList.add(horizontal ? "resizing-h" : "resizing-v");
      let latest = ratio;
      const move = (ev: PointerEvent) => {
        const r = horizontal ? (ev.clientX - rect.left) / rect.width : (ev.clientY - rect.top) / rect.height;
        latest = Math.min(max, Math.max(min, r));
        setRatio(latest);
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        document.body.classList.remove("resizing-h", "resizing-v");
        try {
          localStorage.setItem(`codelens.split.${id}`, String(latest));
        } catch {
          /* storage unavailable */
        }
        bumpLayout();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [horizontal, id, max, min, ratio, bumpLayout],
  );

  return (
    <div ref={ref} className={`split split-${direction}`}>
      <div className="split-pane" style={{ flexBasis: `${ratio * 100}%` }} hidden={collapseFirst}>
        {children[0]}
      </div>
      <div
        hidden={collapseFirst}
        className="split-divider"
        onPointerDown={onPointerDown}
        onDoubleClick={() => setRatio(initial)}
        role="separator"
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        title="Drag to resize · double-click to reset"
      />
      <div className="split-pane" style={{ flexBasis: collapseFirst ? "100%" : `${(1 - ratio) * 100}%` }}>
        {children[1]}
      </div>
    </div>
  );
}
