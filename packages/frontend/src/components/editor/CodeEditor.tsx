/**
 * Monaco editor wired to the trace: current / previous line highlights,
 * call-site markers, inline variable values, line heat, breakpoints (with
 * conditions) that survive edits, and debugger keybindings.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MonacoEditor from "@monaco-editor/react";
import type { editor as MonacoNS } from "monaco-editor";
import type { Trace } from "@codelens/core";
import { errorHint } from "../../lib/errorHints";
import { languageSpec } from "../../lib/languages";
import { monaco } from "../../lib/monaco";
import { lineHitCounts } from "../../lib/navigation";
import { shortText } from "../../lib/values";
import { useStepData } from "../../hooks/useStepData";
import { useExecution } from "../../stores/executionStore";
import { useSettings } from "../../stores/settingsStore";
import "./CodeEditor.css";

type Editor = MonacoNS.IStandaloneCodeEditor;
type Decoration = MonacoNS.IModelDeltaDecoration;

const OPTIONS: MonacoNS.IStandaloneEditorConstructionOptions = {
  fontSize: 13.5,
  fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
  fontLigatures: true,
  lineHeight: 22,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderLineHighlight: "none",
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
  glyphMargin: true,
  folding: false,
  lineNumbersMinChars: 3,
  lineDecorationsWidth: 10,
  padding: { top: 10, bottom: 10 },
  scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
  smoothScrolling: true,
  automaticLayout: true,
  tabSize: 4,
  insertSpaces: true,
  fixedOverflowWidgets: true,
  wordBasedSuggestions: "currentDocument",
};

/** Lines of the top frame's function that already ran in this invocation. */
function executedLinesInFrame(trace: Trace, index: number): Set<number> {
  const steps = trace.steps;
  const topId = steps[index].stack[steps[index].stack.length - 1].id;
  const lines = new Set<number>();
  const stopAt = Math.max(0, (trace.frames[topId]?.callStep ?? 0) - 1, index - 4000);
  for (let j = index - 1; j >= stopAt; j--) {
    const s = steps[j];
    const top = s.stack[s.stack.length - 1];
    if (top.id === topId && s.ev === "line") lines.add(s.line);
  }
  return lines;
}

export function CodeEditor() {
  const code = useExecution((s) => s.code);
  const setCode = useExecution((s) => s.setCode);
  const breakpoints = useExecution((s) => s.breakpoints);
  const language = useExecution((s) => s.language);
  const spec = languageSpec(language);
  const { trace, index, step, prev, stale } = useStepData();
  const theme = useSettings((s) => s.theme);
  const inlineValues = useSettings((s) => s.inlineValues);
  const lineHeat = useSettings((s) => s.lineHeat);

  const editorRef = useRef<Editor | null>(null);
  const execDecos = useRef<MonacoNS.IEditorDecorationsCollection | null>(null);
  const bpDecos = useRef<MonacoNS.IEditorDecorationsCollection | null>(null);
  const [ready, setReady] = useState(false);
  const [conditionEditor, setConditionEditor] = useState<{ line: number; top: number; value: string } | null>(null);

  // ── execution decorations ───────────────────────────────────────────
  const execDecorations = useMemo<Decoration[]>(() => {
    if (!trace || !step || stale) return [];
    const decos: Decoration[] = [];
    const top = step.stack[step.stack.length - 1];
    const errorish = step.ev === "exception" || step.ev === "uncaught";
    const hint = errorish ? errorHint(step.exc?.type, step.exc?.msg, trace.language) : null;

    // call sites of every waiting frame
    for (const f of step.stack.slice(0, -1)) {
      decos.push({
        range: new monaco.Range(f.line, 1, f.line, 1),
        options: { isWholeLine: true, className: "cl-caller-line", glyphMarginClassName: "cl-glyph-caller" },
      });
    }

    // the line that just ran in this frame
    if (prev && prev.ev === "line" && prev.stack[prev.stack.length - 1]?.id === top.id && prev.line !== step.line) {
      decos.push({
        range: new monaco.Range(prev.line, 1, prev.line, 1),
        options: { isWholeLine: true, className: "cl-prev-line" },
      });
    }

    const lineClass = errorish ? "cl-error-line" : step.ev === "return" ? "cl-return-line" : "cl-next-line";
    decos.push({
      range: new monaco.Range(step.line, 1, step.line, 1),
      options: {
        isWholeLine: true,
        className: lineClass,
        glyphMarginClassName: errorish ? "cl-glyph-error" : "cl-glyph-next",
        glyphMarginHoverMessage: {
          value: errorish
            ? `**${step.exc?.type}**: ${step.exc?.msg ?? ""}` + (hint ? `\n\n💡 ${hint}` : "")
            : "Next line to run",
        },
        stickiness: 1,
      },
    });
    if (errorish && step.exc) {
      decos.push({
        range: new monaco.Range(step.line, 1, step.line, 1),
        options: {
          after: { content: `   ⚠ ${step.exc.type}: ${step.exc.msg}`.slice(0, 140), inlineClassName: "cl-inline-error" },
        },
      });
    }

    // inline values for executed lines of the current frame
    if (inlineValues && !errorish) {
      const model = editorRef.current?.getModel();
      const vars = new Map(top.vars);
      if (model && vars.size) {
        const lines = executedLinesInFrame(trace, index);
        lines.add(step.line);
        for (const ln of lines) {
          if (ln < 1 || ln > model.getLineCount()) continue;
          const raw = model.getLineContent(ln);
          const cut = raw.indexOf(spec.comment);
          const text = cut >= 0 ? raw.slice(0, cut) : raw;
          const seen = new Set<string>();
          const parts: string[] = [];
          for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
            const name = m[0];
            if (seen.has(name) || spec.keywords.has(name) || !vars.has(name)) continue;
            // skip attribute names like obj.attr
            if (m.index! > 0 && text[m.index! - 1] === ".") continue;
            seen.add(name);
            const v = vars.get(name)!;
            if (v.k === "ref" && ["function", "class", "module"].includes(step.heap[String(v.id)]?.kind ?? "")) continue;
            parts.push(`${name} = ${shortText(v, step.heap, 24)}`);
            if (parts.length >= 4) break;
          }
          if (parts.length) {
            decos.push({
              range: new monaco.Range(ln, model.getLineMaxColumn(ln), ln, model.getLineMaxColumn(ln)),
              options: { after: { content: `    ${parts.join(", ")}`, inlineClassName: "cl-inline-value" } },
            });
          }
        }
      }
    }

    if (step.ev === "return" && top.ret) {
      const model = editorRef.current?.getModel();
      if (model && step.line <= model.getLineCount()) {
        const col = model.getLineMaxColumn(step.line);
        decos.push({
          range: new monaco.Range(step.line, col, step.line, col),
          options: { after: { content: `    ⟶ returns ${shortText(top.ret, step.heap, 32)}`, inlineClassName: "cl-inline-return" } },
        });
      }
    }

    if (lineHeat) {
      const counts = lineHitCounts(trace, index);
      let max = 1;
      counts.forEach((c) => (max = Math.max(max, c)));
      counts.forEach((c, ln) => {
        const level = Math.min(5, Math.ceil((c / max) * 5));
        decos.push({
          range: new monaco.Range(ln, 1, ln, 1),
          options: {
            linesDecorationsClassName: `cl-heat cl-heat-${level}`,
            linesDecorationsTooltip: `ran ${c}× so far`,
          },
        });
      });
    }
    return decos;
  }, [trace, index, step, prev, stale, inlineValues, lineHeat]);

  useEffect(() => {
    if (!ready || !editorRef.current) return;
    execDecos.current?.set(execDecorations);
    if (step && !stale) editorRef.current.revealLineInCenterIfOutsideViewport(step.line, 1);
  }, [execDecorations, ready, step, stale]);

  // ── breakpoint decorations ──────────────────────────────────────────
  useEffect(() => {
    if (!ready) return;
    bpDecos.current?.set(
      Object.entries(breakpoints).map(([line, bp]) => ({
        range: new monaco.Range(Number(line), 1, Number(line), 1),
        options: {
          glyphMarginClassName: bp.condition ? "cl-bp cl-bp-cond" : "cl-bp",
          glyphMarginHoverMessage: {
            value: bp.condition ? `Conditional breakpoint: \`${bp.condition}\`` : "Breakpoint — right-click to add a condition",
          },
          className: "cl-bp-line",
          isWholeLine: true,
          stickiness: 1,
        },
      })),
    );
  }, [breakpoints, ready]);

  // ── compile error markers ───────────────────────────────────────────
  useEffect(() => {
    const model = editorRef.current?.getModel();
    if (!ready || !model) return;
    const err = trace?.compileError;
    monaco.editor.setModelMarkers(
      model,
      "codelens",
      err && !stale
        ? [
            {
              severity: monaco.MarkerSeverity.Error,
              message: `${err.type}: ${err.msg}`,
              startLineNumber: err.line,
              startColumn: err.col,
              endLineNumber: err.endLine,
              endColumn: Math.max(err.endCol, err.col + 1),
            },
          ]
        : [],
    );
  }, [trace, stale, ready]);

  const openConditionEditor = useCallback((line: number) => {
    const ed = editorRef.current;
    if (!ed) return;
    const top = ed.getTopForLineNumber(line) - ed.getScrollTop() + 22;
    setConditionEditor({ line, top, value: useExecution.getState().breakpoints[line]?.condition ?? "" });
  }, []);

  const handleMount = useCallback(
    (ed: Editor) => {
      editorRef.current = ed;
      execDecos.current = ed.createDecorationsCollection();
      bpDecos.current = ed.createDecorationsCollection();
      const store = useExecution.getState;

      ed.onMouseDown((e) => {
        const t = e.target.type;
        const line = e.target.position?.lineNumber;
        if (!line) return;
        if (t === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || t === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) {
          if (e.event.rightButton) openConditionEditor(line);
          else store().toggleBreakpoint(line);
        }
      });

      // breakpoints follow their lines while the code is edited
      ed.onDidChangeModelContent(() => {
        const model = ed.getModel();
        if (!model || !bpDecos.current) return;
        const old = store().breakpoints;
        const oldEntries = Object.entries(old);
        const ranges = bpDecos.current.getRanges();
        if (ranges.length !== oldEntries.length) return;
        const next: typeof old = {};
        let moved = false;
        ranges.forEach((r, i) => {
          const [line, bp] = oldEntries[i];
          if (String(r.startLineNumber) !== line) moved = true;
          next[r.startLineNumber] = bp;
        });
        if (moved) store().remapBreakpoints(next);
      });

      const K = monaco.KeyCode;
      const M = monaco.KeyMod;
      const cursorLine = () => ed.getPosition()?.lineNumber ?? 1;
      const actions: [string, string, number[], () => void, string?][] = [
        ["codelens.run", "Run / re-record program", [M.CtrlCmd | K.Enter], () => void store().run({ keepStep: true }), "navigation"],
        ["codelens.toggleBp", "Toggle breakpoint", [K.F9], () => store().toggleBreakpoint(cursorLine()), "debug"],
        ["codelens.condBp", "Edit breakpoint condition…", [M.Shift | K.F9], () => openConditionEditor(cursorLine()), "debug"],
        ["codelens.runToLine", "Run to this line", [M.CtrlCmd | K.F10], () => store().runToLine(cursorLine()), "debug"],
        ["codelens.continue", "Continue to next breakpoint", [K.F5], () => store().move("continue")],
        ["codelens.reverseContinue", "Reverse continue", [M.Shift | K.F5], () => store().move("continueBack")],
        ["codelens.stepOver", "Step over", [K.F10], () => store().move("over")],
        ["codelens.stepInto", "Step into", [K.F11], () => store().move("forward")],
        ["codelens.stepOut", "Step out", [M.Shift | K.F11], () => store().move("out")],
      ];
      for (const [id, label, keybindings, run, group] of actions) {
        ed.addAction({ id, label, keybindings, run, contextMenuGroupId: group, contextMenuOrder: 1 });
      }
      setReady(true);
    },
    [openConditionEditor],
  );

  return (
    <div className={`code-editor${stale && trace ? " code-editor-stale" : ""}`}>
      <MonacoEditor
        height="100%"
        language={spec.monaco}
        path={spec.fileName}
        value={code}
        onChange={(v) => setCode(v ?? "")}
        theme={theme === "light" ? "codelens-light" : "codelens-dark"}
        options={OPTIONS}
        onMount={handleMount}
        loading={<div className="editor-loading">Loading editor…</div>}
      />
      {conditionEditor && (
        <form
          className="bp-condition"
          style={{ top: conditionEditor.top }}
          onSubmit={(e) => {
            e.preventDefault();
            useExecution.getState().setBreakpoint(conditionEditor.line, conditionEditor.value);
            setConditionEditor(null);
          }}
        >
          <span className="bp-condition-label">Break at line {conditionEditor.line} when</span>
          <input
            autoFocus
            spellCheck={false}
            placeholder="expression, e.g. i == 3 (empty = always)"
            value={conditionEditor.value}
            onChange={(e) => setConditionEditor({ ...conditionEditor, value: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setConditionEditor(null)}
            onBlur={() => setConditionEditor(null)}
          />
        </form>
      )}
    </div>
  );
}
