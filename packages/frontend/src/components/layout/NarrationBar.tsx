/** One-line plain-language explanation of the current step. */
import { useMemo } from "react";
import { errorHint } from "../../lib/errorHints";
import { narrate, segments, type Tone } from "../../lib/narrate";
import { useStepData } from "../../hooks/useStepData";
import { useExecution } from "../../stores/executionStore";
import "./NarrationBar.css";

const ICONS: Record<Tone, string> = {
  info: "›",
  call: "↘",
  return: "↩",
  change: "✎",
  error: "⚠",
  done: "✓",
};

const END_NOTES: Record<string, string> = {
  step_limit: "warn",
  timeout: "warn",
  size_limit: "warn",
  crash: "error",
};

export function NarrationBar() {
  const { trace, index, stale } = useStepData();
  const code = useExecution((s) => s.code);
  const status = useExecution((s) => s.status);
  const error = useExecution((s) => s.error);
  const lines = useMemo(() => (trace ? code.split("\n") : []), [trace, code]);

  const n = useMemo(() => (trace ? narrate(trace, index, lines) : null), [trace, index, lines]);
  const atEnd = !!trace && index === trace.steps.length - 1;
  const endNote = trace && END_NOTES[trace.end.reason] && (atEnd || trace.steps.length === 0) ? trace.end : null;

  let tone: Tone | "warn" = n?.tone ?? "info";
  let body: { code: boolean; text: string }[] = [];
  let detail: string | undefined;

  if (status === "running") {
    body = [{ code: false, text: "Recording execution…" }];
  } else if (status === "error") {
    tone = "error";
    body = [{ code: false, text: error ?? "Something went wrong" }];
  } else if (trace?.compileError) {
    tone = "error";
    body = segments(`\`${trace.compileError.type}\` on line ${trace.compileError.line}: ${trace.compileError.msg}`);
    detail = errorHint(trace.compileError.type, trace.compileError.msg, trace.language) ?? "Fix the highlighted line and run again.";
  } else if (endNote) {
    tone = END_NOTES[endNote.reason] as "warn";
    body = [{ code: false, text: endNote.message ?? endNote.reason }];
    detail = trace!.steps.length ? "Everything up to this point was recorded and can be explored." : undefined;
  } else if (stale) {
    tone = "info";
    body = [{ code: false, text: "The code changed since this recording. Press Run (Ctrl+Enter) to re-record." }];
  } else if (n) {
    body = segments(n.text);
    detail = n.detail;
  } else {
    body = [{ code: false, text: "Press Run (Ctrl+Enter) to record your program, then step through it." }];
  }

  return (
    <div className={`narration tone-bg-${tone}`}>
      <span className="narration-icon">{tone === "warn" ? "!" : ICONS[tone as Tone]}</span>
      {/* re-keyed per step so the CSS fade-in replays without delaying fast stepping */}
      <div key={`${index}-${status}-${stale}`} className="narration-text">
        <span className="narration-main">
          {body.map((s, i) => (s.code ? <code key={i}>{s.text}</code> : <span key={i}>{s.text}</span>))}
        </span>
        {detail && (
          <span className="narration-detail" title={detail.replace(/`/g, "")}>
            {segments(detail).map((s, i) => (s.code ? <code key={i}>{s.text}</code> : <span key={i}>{s.text}</span>))}
          </span>
        )}
      </div>
    </div>
  );
}
