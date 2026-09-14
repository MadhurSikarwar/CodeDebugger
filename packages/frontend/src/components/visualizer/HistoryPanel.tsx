/**
 * Variable history: every value one variable held during one call, with jumps
 * to the moments it changed and a sparkline for numbers.
 */
import { useMemo } from "react";
import { currentEntryIndex, variableHistory, type VarHistory } from "../../lib/history";
import { useStepData } from "../../hooks/useStepData";
import { useExecution } from "../../stores/executionStore";
import { useHighlight } from "../../stores/highlightStore";
import "./HistoryPanel.css";

const W = 600;
const H = 44;

function Sparkline({ history, step, onJump }: { history: VarHistory; step: number; onJump: (s: number) => void }) {
  const series = history.series!;
  // reduce, not Math.min(...xs): long loops can exceed the argument limit
  const min = series.reduce((m, p) => Math.min(m, p.value), Infinity);
  const max = series.reduce((m, p) => Math.max(m, p.value), -Infinity);
  const span = Math.max(1, history.lastStep - history.firstStep);
  const x = (s: number) => ((s - history.firstStep) / span) * W;
  const y = (v: number) => (max === min ? H / 2 : H - 4 - ((v - min) / (max - min)) * (H - 8));
  // step-shaped path: a value holds until the next sample
  let d = "";
  series.forEach((p, i) => {
    d += i === 0 ? `M ${x(p.step)} ${y(p.value)}` : ` H ${x(p.step)} V ${y(p.value)}`;
  });
  d += ` H ${x(history.lastStep)}`;
  const inRange = step >= history.firstStep && step <= history.lastStep;

  return (
    <div className="hist-spark">
      <span className="hist-spark-max">{max}</span>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onJump(Math.round(history.firstStep + ((e.clientX - r.left) / r.width) * span));
        }}
      >
        <path d={d} className="hist-spark-line" vectorEffect="non-scaling-stroke" />
        {inRange && <line x1={x(step)} x2={x(step)} y1={0} y2={H} className="hist-spark-now" vectorEffect="non-scaling-stroke" />}
      </svg>
      <span className="hist-spark-min">{min}</span>
    </div>
  );
}

export function HistoryPanel() {
  const { trace, index } = useStepData();
  const inspected = useHighlight((s) => s.inspected);
  const setStep = useExecution((s) => s.setStep);

  const history = useMemo(
    () => (trace && inspected ? variableHistory(trace, inspected) : null),
    [trace, inspected],
  );

  if (!inspected) {
    return (
      <div className="hist-empty">
        Click any <b>variable name</b> in the call stack to see every value it held, when it changed, and which line
        changed it.
      </div>
    );
  }
  if (!trace || !history) {
    return <div className="hist-empty">That variable isn’t part of the current recording. Pick another one.</div>;
  }

  const meta = trace.frames[inspected.frameId];
  const scope =
    inspected.frameId === "global"
      ? "global frame"
      : `${meta?.name ?? inspected.frameId}(${meta?.args.map(([n, v]) => `${n}=${v}`).join(", ") ?? ""})`;
  const cur = currentEntryIndex(history, index);
  const changes = history.entries.map((e) => e.step);
  const prevChange = [...changes].reverse().find((s) => s < index);
  const nextChange = changes.find((s) => s > index);
  const alive = index >= history.firstStep && index <= history.lastStep;

  return (
    <div className="hist">
      <div className="hist-head">
        <code className="hist-name">{inspected.name}</code>
        <span className="hist-scope">in {scope}</span>
        <span className="panel-spacer" />
        <span className="hist-count">
          {history.entries.length} value{history.entries.length === 1 ? "" : "s"}
        </span>
        <button className="tool-btn" disabled={prevChange === undefined} onClick={() => prevChange !== undefined && setStep(prevChange)}>
          ◀ prev change
        </button>
        <button className="tool-btn" disabled={nextChange === undefined} onClick={() => nextChange !== undefined && setStep(nextChange)}>
          next change ▶
        </button>
      </div>
      {!alive && (
        <div className="hist-note">
          {index < history.firstStep ? "This call hasn’t started yet at the current step." : "This call has already returned at the current step."}
        </div>
      )}
      {history.series && <Sparkline history={history} step={index} onJump={setStep} />}
      <div className="hist-list">
        {history.entries.map((e, i) => (
          <button
            key={e.step}
            className={`hist-row${i === cur ? " hist-current" : ""}${e.step > index ? " hist-future" : ""}`}
            onClick={() => setStep(e.step)}
            title={`Jump to step ${e.step + 1}`}
          >
            <span className={`hist-kind hist-${e.kind}`}>{e.kind === "created" ? "+" : e.kind === "deleted" ? "×" : "✎"}</span>
            <span className="hist-step">step {e.step + 1}</span>
            <span className="hist-line">{e.line === null ? "argument" : `line ${e.line}`}</span>
            <span className="hist-value">{e.kind === "deleted" ? "deleted" : e.text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
