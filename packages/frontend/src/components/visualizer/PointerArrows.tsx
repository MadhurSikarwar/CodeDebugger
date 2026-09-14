/**
 * SVG overlay that draws a curved arrow from every pointer dot to the heap
 * object it references.
 *
 * Geometry is measured from the DOM, so arrows follow whatever layout and
 * animations the cards are doing: after each step change we re-measure every
 * animation frame until the layout settles.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useHighlight } from "../../stores/highlightStore";

interface Arrow {
  key: string;
  target: string;
  d: string;
  /** source lives in the active (top) frame or in the heap */
  active: boolean;
}

interface Props {
  contentRef: RefObject<HTMLDivElement>;
  /** changes whenever the rendered snapshot changes */
  stepKey: string;
  zoom: number;
  animate: boolean;
}

const SETTLE_MS = 750;

function buildPath(sx: number, sy: number, t: DOMRect, rootLeft: number, rootTop: number, zoom: number, src: HTMLElement, target: HTMLElement): string {
  const L = (x: number) => (x - rootLeft) / zoom;
  const T = (y: number) => (y - rootTop) / zoom;
  const x0 = L(sx);
  const y0 = T(sy);
  const left = L(t.left);
  const right = L(t.right);
  const top = T(t.top);
  const anchorY = top + Math.min(15, (t.height / zoom) / 2);

  if (target.contains(src)) {
    // self-reference: loop out to the right and back into the card's top edge
    const tx = left + 18;
    return `M ${x0} ${y0} C ${x0 + 70} ${y0 - 10}, ${tx + 40} ${top - 50}, ${tx} ${top - 1}`;
  }
  if (left >= x0 + 6) {
    const dx = Math.max(26, Math.min(150, (left - x0) * 0.5));
    return `M ${x0} ${y0} C ${x0 + dx} ${y0}, ${left - dx} ${anchorY}, ${left - 1} ${anchorY}`;
  }
  if (right <= x0 - 6) {
    // target is to the left: swing out right, come back around into its right edge
    const bend = Math.max(40, Math.min(120, Math.abs(y0 - anchorY) * 0.4 + 40));
    return `M ${x0} ${y0} C ${x0 + bend} ${y0}, ${right + bend} ${anchorY}, ${right + 1} ${anchorY}`;
  }
  // horizontally overlapping (e.g. object directly below): enter from the top
  const tx = Math.max(left + 14, Math.min(right - 14, x0));
  const above = T(t.top) > y0;
  const ty = above ? top - 1 : T(t.bottom) + 1;
  const bend = above ? 40 : -40;
  return `M ${x0} ${y0} C ${x0 + 50} ${y0}, ${tx} ${ty - bend}, ${tx} ${ty}`;
}

export function PointerArrows({ contentRef, stepKey, zoom, animate }: Props) {
  const [arrows, setArrows] = useState<Arrow[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [resizeTick, setResizeTick] = useState(0);
  const layoutTick = useHighlight((s) => s.layoutTick);
  const hotHeap = useHighlight((s) => s.heapId);
  const hotPtr = useHighlight((s) => s.ptrKey);
  const lastRef = useRef("");

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setResizeTick((t) => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, [contentRef]);

  useLayoutEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    let raf = 0;
    const until = performance.now() + (animate ? SETTLE_MS : 0);

    const measure = () => {
      const rootRect = root.getBoundingClientRect();
      const next: Arrow[] = [];
      root.querySelectorAll<HTMLElement>("[data-ptr]").forEach((src) => {
        const target = root.querySelector<HTMLElement>(`[data-heap-id="${src.dataset.ptr}"]`);
        if (!target) return;
        const s = src.getBoundingClientRect();
        if (s.width === 0) return;
        const t = target.getBoundingClientRect();
        next.push({
          key: src.dataset.ptrKey ?? "",
          target: src.dataset.ptr ?? "",
          d: buildPath(s.left + s.width / 2, s.top + s.height / 2, t, rootRect.left, rootRect.top, zoom, src, target),
          active: !src.closest("[data-frame-inactive]"),
        });
      });
      const signature = next.map((a) => a.key + a.d).join("|");
      if (signature !== lastRef.current) {
        lastRef.current = signature;
        setArrows(next);
      }
      setSize((old) =>
        old.w === root.offsetWidth && old.h === root.offsetHeight ? old : { w: root.offsetWidth, h: root.offsetHeight },
      );
    };

    const tick = () => {
      measure();
      if (performance.now() < until) raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [contentRef, stepKey, zoom, animate, layoutTick, resizeTick]);

  return (
    <svg className="ptr-layer" width={size.w} height={size.h} aria-hidden>
      <defs>
        <marker id="ptr-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" className="ptr-head" />
        </marker>
        <marker id="ptr-head-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" className="ptr-head-hot" />
        </marker>
      </defs>
      {arrows.map((a) => {
        const hot = a.key === hotPtr || (hotHeap !== null && a.target === hotHeap && hotPtr === null);
        return (
          <path
            // remount when a pointer is re-aimed so the draw-in animation replays
            key={`${a.key}->${a.target}`}
            d={a.d}
            pathLength={1}
            className={`ptr-path${a.active ? "" : " ptr-path-dim"}${hot ? " ptr-path-hot" : ""}${animate ? " ptr-path-draw" : ""}`}
            markerEnd={hot ? "url(#ptr-head-hot)" : "url(#ptr-head)"}
          />
        );
      })}
    </svg>
  );
}
