/** Program output (synced to the playhead) and the stdin editor. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useStepData } from "../../hooks/useStepData";
import { errorHint } from "../../lib/errorHints";
import { segments } from "../../lib/narrate";
import { useExecution } from "../../stores/executionStore";
import "./ConsolePanel.css";

const INPUT_HINTS: Record<string, string> = {
  python: "Each input() call reads the next line.",
  javascript: "prompt() and readline read the next line.",
  typescript: "prompt() and readline read the next line.",
  java: "Scanner / BufferedReader on System.in read from here.",
  c: "scanf / fgets / getchar read from here.",
  cpp: "cin / getline read from here.",
};

interface Chunk {
  text: string;
  err: boolean;
  fresh: boolean;
}

export function ConsolePanel() {
  const [tab, setTab] = useState<"output" | "input">("output");
  const { trace, step, prev, index } = useStepData();
  const stdin = useExecution((s) => s.stdin);
  const setStdin = useExecution((s) => s.setStdin);
  const language = useExecution((s) => s.language);
  const bodyRef = useRef<HTMLDivElement>(null);

  const upto = step?.out ?? 0;
  const freshFrom = prev?.out ?? upto;

  const chunks = useMemo<Chunk[]>(() => {
    if (!trace) return [];
    const out = trace.stdout.slice(0, upto);
    // cut points: stderr boundaries and where this step's output starts
    const cuts = new Set<number>([0, out.length, Math.min(freshFrom, out.length)]);
    for (const [a, b] of trace.stderrRanges) {
      if (a < out.length) cuts.add(a);
      if (b < out.length) cuts.add(b);
    }
    const sorted = [...cuts].sort((a, b) => a - b);
    const result: Chunk[] = [];
    for (let i = 0; i < sorted.length - 1; i++) {
      const [a, b] = [sorted[i], sorted[i + 1]];
      if (a === b) continue;
      result.push({
        text: out.slice(a, b),
        err: trace.stderrRanges.some(([s, e]) => a >= s && b <= e),
        fresh: a >= freshFrom && index > 0,
      });
    }
    return result;
  }, [trace, upto, freshFrom, index]);

  const atEnd = !!trace && index === trace.steps.length - 1;
  const showTraceback = atEnd && trace?.end.reason === "exception" && trace.end.traceback;
  const failure = trace?.compileError
    ? { type: trace.compileError.type, msg: trace.compileError.msg }
    : showTraceback
      ? step?.exc
      : undefined;
  const hint = failure ? errorHint(failure.type, failure.msg, trace?.language) : null;

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chunks, showTraceback]);

  const inputLines = stdin ? stdin.split("\n").filter((l, i, arr) => l !== "" || i < arr.length - 1).length : 0;

  return (
    <div className="console">
      <div className="tabs">
        <button className={`tab${tab === "output" ? " active" : ""}`} onClick={() => setTab("output")}>
          Output
          {upto > 0 && <span className="tab-count">{trace?.stdout.slice(0, upto).split("\n").length ?? 0}</span>}
        </button>
        <button className={`tab${tab === "input" ? " active" : ""}`} onClick={() => setTab("input")}>
          Input (stdin)
          {inputLines > 0 && <span className="tab-count">{inputLines}</span>}
        </button>
      </div>
      {tab === "output" ? (
        <div className="console-body" ref={bodyRef}>
          {!trace ? (
            <div className="console-hint">Program output appears here as you step through it.</div>
          ) : trace.compileError ? (
            <pre className="console-traceback">
              {trace.compileError.type} on line {trace.compileError.line}: {trace.compileError.msg}
            </pre>
          ) : chunks.length === 0 && !showTraceback ? (
            <div className="console-hint">No output yet at this step.</div>
          ) : (
            <pre className="console-text">
              {chunks.map((c, i) => (
                <span key={`${i}-${c.fresh ? index : "old"}`} className={`${c.err ? "out-err" : ""}${c.fresh ? " out-fresh" : ""}`}>
                  {c.text}
                </span>
              ))}
            </pre>
          )}
          {showTraceback && <pre className="console-traceback">{trace!.end.traceback}</pre>}
          {hint && (
            <div className="console-hint-card">
              <span className="console-hint-icon">💡</span>
              <span>
                {segments(hint).map((s, i) => (s.code ? <code key={i}>{s.text}</code> : <span key={i}>{s.text}</span>))}
              </span>
            </div>
          )}
        </div>
      ) : (
        <div className="console-input">
          <div className="console-hint">
            {INPUT_HINTS[language] ?? "Each read of standard input takes the next line."} Re-run after editing.
          </div>
          <textarea
            spellCheck={false}
            value={stdin}
            placeholder={"first line\nsecond line"}
            onChange={(e) => setStdin(e.target.value)}
          />
        </div>
      )}
    </div>
  );
}
