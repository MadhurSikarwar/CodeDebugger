/**
 * Watch expressions: arbitrary expressions evaluated by the tracer in the
 * executing frame at every step, so their values time-travel with the
 * playhead. Also includes a value-history strip for each watch.
 */
import { useMemo, useState } from "react";
import type { WatchResult } from "@codelens/core";
import { useStepData } from "../../hooks/useStepData";
import { useExecution } from "../../stores/executionStore";
import { languageSpec } from "../../lib/languages";
import { shortText, valuesEqual } from "../../lib/values";
import "./VariablesPanel.css";

const sameResult = (a?: WatchResult, b?: WatchResult) => {
  if (!a || !b) return a === b;
  if ("err" in a || "err" in b) return "err" in a && "err" in b && a.err === b.err;
  return valuesEqual(a.val, b.val);
};

const WATCH_EXAMPLES: Record<string, string> = {
  python: "Add watch expression, e.g. len(stack) or node.next.value",
  javascript: "Add watch expression, e.g. stack.length or node.next?.value",
  typescript: "Add watch expression, e.g. stack.length or node.next?.value",
  java: "",
  c: "Add watch expression, e.g. arr[i] or head->next->value",
  cpp: "Add watch expression, e.g. v.size() or head->next->value",
};

export function VariablesPanel() {
  const { trace, index, step, prev } = useStepData();
  const watches = useExecution((s) => s.watches);
  const addWatch = useExecution((s) => s.addWatch);
  const removeWatch = useExecution((s) => s.removeWatch);
  const setStep = useExecution((s) => s.setStep);
  const status = useExecution((s) => s.status);
  const spec = languageSpec(useExecution((s) => s.language));
  const [draft, setDraft] = useState("");

  // the trace's watch list may lag the store while a re-run is in flight
  const traced = trace?.watches ?? [];

  const history = useMemo(() => {
    if (!trace) return new Map<string, number[]>();
    const map = new Map<string, number[]>();
    traced.forEach((expr, w) => {
      const changes: number[] = [];
      for (let j = 1; j < trace.steps.length; j++) {
        if (!sameResult(trace.steps[j].w?.[w], trace.steps[j - 1].w?.[w])) changes.push(j);
      }
      map.set(expr, changes);
    });
    return map;
  }, [trace, traced]);

  if (!spec.watches) {
    return (
      <div className="watches">
        <div className="watch-empty">
          Watch expressions aren’t available for {spec.label}: its debugger interface can read variables but can’t
          evaluate arbitrary expressions. Click any variable name in the call stack to follow its value over time
          instead (History tab).
        </div>
      </div>
    );
  }

  return (
    <div className="watches">
      <form
        className="watch-add"
        onSubmit={(e) => {
          e.preventDefault();
          addWatch(draft);
          setDraft("");
        }}
      >
        <input
          spellCheck={false}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={WATCH_EXAMPLES[spec.id]}
        />
        <button type="submit" disabled={!draft.trim()}>
          Watch
        </button>
      </form>

      {watches.length === 0 ? (
        <div className="watch-empty">
          Watches are evaluated at <em>every</em> step of the recording, in whichever frame is running — so you can
          scrub the timeline and see how any expression evolves.
        </div>
      ) : (
        <div className="watch-list">
          {watches.map((expr, i) => {
            const w = traced.indexOf(expr);
            const result = w >= 0 ? step?.w?.[w] : undefined;
            const changed = w >= 0 && index > 0 && !sameResult(result, prev?.w?.[w]);
            const changes = history.get(expr) ?? [];
            return (
              <div className="watch-row" key={expr}>
                <div className="watch-main">
                  <code className="watch-expr">{expr}</code>
                  <span key={changed ? `c${index}` : "s"} className={`watch-value${changed ? " flash-change" : ""}`}>
                    {w < 0 ? (
                      <span className="watch-pending">{status === "running" ? "recording…" : "re-run to evaluate"}</span>
                    ) : !result ? (
                      <span className="watch-pending">—</span>
                    ) : "err" in result ? (
                      <span className="watch-err">{result.err}</span>
                    ) : (
                      <span className={`v v-${result.val.k === "ref" ? "ref" : result.val.k}`}>
                        {shortText(result.val, step!.heap, 60)}
                      </span>
                    )}
                  </span>
                  <button className="watch-remove" onClick={() => removeWatch(i)} title="Remove watch">
                    ×
                  </button>
                </div>
                {trace && changes.length > 0 && (
                  <div className="watch-history" title="Steps where this value changed — click to jump">
                    {changes.slice(0, 400).map((j) => (
                      <button
                        key={j}
                        className={`watch-tick${j <= index ? " past" : ""}${j === index ? " now" : ""}`}
                        style={{ left: `${(j / Math.max(1, trace.steps.length - 1)) * 100}%` }}
                        onClick={() => setStep(j)}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
