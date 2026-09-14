/**
 * Timeline scrubber. The background is the stack-depth profile of the whole
 * run (recursion shows up as mountains); markers show calls, exceptions,
 * output, and breakpoint hits. Click or drag anywhere to time-travel.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useExecution } from "../../stores/executionStore";
import { isBreakStep } from "../../lib/navigation";
import "./TimelineSlider.css";

const HEIGHT = 40;

export function TimelineSlider() {
  const trace = useExecution((s) => s.trace);
  const stepIndex = useExecution((s) => s.step);
  const setStep = useExecution((s) => s.setStep);
  const breakpoints = useExecution((s) => s.breakpoints);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<{ x: number; step: number } | null>(null);
  const dragging = useRef(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = trace?.steps.length ?? 0;
  const xFor = useCallback((i: number) => (n <= 1 ? 0 : (i / (n - 1)) * width), [n, width]);

  const profile = useMemo(() => {
    if (!trace || n === 0) return null;
    const maxDepth = trace.steps.reduce((m, s) => Math.max(m, s.stack.length), 1);
    const buckets = Math.max(1, Math.min(n, Math.floor(width)));
    const pts: string[] = [`0,${HEIGHT}`];
    for (let b = 0; b < buckets; b++) {
      const from = Math.floor((b / buckets) * n);
      const to = Math.max(from + 1, Math.floor(((b + 1) / buckets) * n));
      let d = 0;
      for (let i = from; i < to && i < n; i++) d = Math.max(d, trace.steps[i].stack.length);
      const x = buckets === 1 ? width : (b / (buckets - 1)) * width;
      pts.push(`${x.toFixed(1)},${(HEIGHT - 4 - ((d - 1) / maxDepth) * (HEIGHT - 10)).toFixed(1)}`);
    }
    pts.push(`${width},${HEIGHT}`);
    return pts.join(" ");
  }, [trace, n, width]);

  const markers = useMemo(() => {
    if (!trace) return { errors: [] as number[], outputs: [] as number[], bps: [] as number[] };
    const errors: number[] = [];
    const outputs: number[] = [];
    const bps: number[] = [];
    trace.steps.forEach((s, i) => {
      if (s.ev === "exception" || s.ev === "uncaught") errors.push(i);
      if (i > 0 && s.out > trace.steps[i - 1].out) outputs.push(i);
      if (isBreakStep(trace, i, breakpoints, false)) bps.push(i);
    });
    return { errors, outputs, bps };
  }, [trace, breakpoints]);

  const stepAt = (clientX: number) => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(ratio * Math.max(0, n - 1));
  };

  const hoverStep = hover ? trace?.steps[hover.step] : undefined;
  const hoverMeta = hoverStep ? trace?.frames[hoverStep.stack[hoverStep.stack.length - 1].id] : undefined;

  return (
    <div className={`timeline${n === 0 ? " timeline-empty" : ""}`}>
      <div
        ref={wrapRef}
        className="timeline-track"
        onPointerDown={(e) => {
          if (!n) return;
          dragging.current = true;
          (e.target as Element).setPointerCapture?.(e.pointerId);
          useExecution.setState({ playing: false });
          setStep(stepAt(e.clientX));
        }}
        onPointerMove={(e) => {
          if (!n) return;
          const s = stepAt(e.clientX);
          setHover({ x: xFor(s), step: s });
          if (dragging.current) setStep(s);
        }}
        onPointerUp={() => (dragging.current = false)}
        onPointerLeave={() => setHover(null)}
      >
        <svg width={width} height={HEIGHT} className="timeline-svg">
          {profile && <polygon points={profile} className="tl-profile" />}
          {profile && (
            <clipPath id="tl-past">
              <rect x={0} y={0} width={xFor(stepIndex)} height={HEIGHT} />
            </clipPath>
          )}
          {profile && <polygon points={profile} className="tl-profile-past" clipPath="url(#tl-past)" />}
          {markers.outputs.map((i) => (
            <rect key={`o${i}`} x={xFor(i) - 0.5} y={HEIGHT - 4} width={1.5} height={4} className="tl-output" />
          ))}
          {markers.errors.map((i) => (
            <rect key={`e${i}`} x={xFor(i) - 1} y={0} width={2} height={HEIGHT} className="tl-error" />
          ))}
          {markers.bps.map((i) => (
            <circle key={`b${i}`} cx={xFor(i)} cy={5} r={3} className="tl-bp" />
          ))}
          {n > 0 && (
            <g className="tl-head" transform={`translate(${xFor(stepIndex)} 0)`}>
              <line x1={0} x2={0} y1={0} y2={HEIGHT} />
              <circle cx={0} cy={HEIGHT / 2} r={5} />
            </g>
          )}
        </svg>
        {hover && hoverStep && (
          <div className="tl-tooltip" style={{ left: Math.min(Math.max(hover.x, 70), width - 70) }}>
            step {hover.step} · line {hoverStep.line} · {hoverMeta?.name ?? "global"}
            {hoverStep.ev !== "line" ? ` · ${hoverStep.ev}` : ""}
          </div>
        )}
      </div>
    </div>
  );
}
