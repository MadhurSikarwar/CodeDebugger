/**
 * Predict mode: the tool pauses before an interesting moment and asks what the
 * program will do; answering reveals the step so you can see why.
 */
import { useEffect, useRef, useState } from "react";
import { checkAnswer, nextQuestion, type Question } from "../../lib/quiz";
import { segments } from "../../lib/narrate";
import { primText } from "../../lib/values";
import { useStepData } from "../../hooks/useStepData";
import { useExecution } from "../../stores/executionStore";
import { useQuiz } from "../../stores/quizStore";
import "./PredictPanel.css";

type Result = { correct: boolean; reply: string } | { revealed: true };

function Code({ text }: { text: string }) {
  return (
    <>
      {segments(text).map((s, i) => (s.code ? <code key={i}>{s.text}</code> : <span key={i}>{s.text}</span>))}
    </>
  );
}

export function PredictPanel() {
  const { trace, index, stale } = useStepData();
  const code = useExecution((s) => s.code);
  const setStep = useExecution((s) => s.setStep);
  const quiz = useQuiz();
  const [question, setQuestion] = useState<Question | null>(null);
  const [finished, setFinished] = useState(false);
  const [reply, setReply] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // a new recording invalidates any open question
  useEffect(() => {
    setQuestion(null);
    setResult(null);
    setFinished(false);
  }, [trace]);

  const ask = (from: number) => {
    if (!trace) return;
    const q = nextQuestion(trace, from);
    setResult(null);
    setReply("");
    setQuestion(q);
    setFinished(!q);
    if (q) {
      useExecution.setState({ playing: false });
      setStep(q.askStep);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  const submit = () => {
    if (!question || result || !reply.trim()) return;
    const correct = checkAnswer(question, reply);
    quiz.record(correct);
    setResult({ correct, reply });
    setStep(question.revealStep);
  };

  const reveal = () => {
    if (!question || result) return;
    setResult({ revealed: true });
    setStep(question.revealStep);
  };

  const score = (
    <div className="pq-score">
      <span title="Correct / attempted">
        ✓ {quiz.correct} / {quiz.attempted}
      </span>
      <span title="Current streak">🔥 {quiz.streak}</span>
      <span title="Best streak">best {quiz.best}</span>
      {quiz.attempted > 0 && (
        <button className="pq-link" onClick={quiz.resetScore}>
          reset
        </button>
      )}
    </div>
  );

  if (!trace || trace.steps.length === 0) {
    return <div className="pq-empty">Run a program first, then practise predicting what it does.</div>;
  }
  if (stale) {
    return <div className="pq-empty">The code changed — re-run it to practise on the new version.</div>;
  }

  if (!question) {
    return (
      <div className="pq">
        {score}
        <div className="pq-intro">
          {finished ? (
            <p>No more questions after this point — the program has nothing left to predict.</p>
          ) : (
            <p>
              Test your mental model. CodeLens pauses just before a variable changes or a function returns and asks
              what will happen. Answer the way the language writes values: <code>42</code>,{" "}
              <code>{primText({ k: "str", v: "hi" })}</code>, <code>[1, 2, 3]</code>,{" "}
              <code>{primText({ k: "bool", v: true })}</code>.
            </p>
          )}
          <div className="pq-actions">
            <button className="pq-primary" onClick={() => ask(index)}>
              {finished ? "Continue from here" : "Start from current step"}
            </button>
            <button className="pq-secondary" onClick={() => ask(0)}>
              Start from the beginning
            </button>
          </div>
        </div>
      </div>
    );
  }

  const srcLine = code.split("\n")[question.line - 1]?.trim();
  const awayFromQuestion = !result && index !== question.askStep;

  return (
    <div className="pq">
      {score}
      <div className={`pq-card${result ? ("revealed" in result ? " pq-revealed" : result.correct ? " pq-correct" : " pq-wrong") : ""}`}>
        <div className="pq-kind">{question.kind === "return" ? "Predict the return value" : "Predict the value"}</div>
        <div className="pq-prompt">
          <Code text={question.prompt} />
        </div>
        {srcLine && (
          <pre className="pq-src">
            <span className="pq-src-ln">{question.line}</span>
            {srcLine}
          </pre>
        )}

        {!result ? (
          <form
            className="pq-form"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <input
              ref={inputRef}
              spellCheck={false}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              placeholder="your prediction"
            />
            <button type="submit" className="pq-primary" disabled={!reply.trim()}>
              Check
            </button>
            <button type="button" className="pq-secondary" onClick={reveal}>
              Show answer
            </button>
          </form>
        ) : (
          <div className="pq-result">
            {"revealed" in result ? (
              <span>
                Answer: <code>{question.answer}</code>
              </span>
            ) : result.correct ? (
              <span>
                ✓ Correct — <code>{question.answer}</code>
              </span>
            ) : (
              <span>
                ✗ You said <code>{result.reply}</code>, the answer is <code>{question.answer}</code>. Step back (←) to see
                why.
              </span>
            )}
            <button className="pq-primary" onClick={() => ask(question.revealStep)}>
              Next question →
            </button>
          </div>
        )}
        {awayFromQuestion && (
          <button className="pq-link" onClick={() => setStep(question.askStep)}>
            ↺ back to the question’s step
          </button>
        )}
      </div>
    </div>
  );
}
