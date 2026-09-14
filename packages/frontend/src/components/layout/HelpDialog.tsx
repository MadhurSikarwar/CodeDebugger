import { motion } from "framer-motion";
import "./HelpDialog.css";

const SHORTCUTS: [string, string][] = [
  ["Ctrl + Enter", "Run / re-record the program"],
  ["→  /  ←", "Step forward / back one step"],
  ["Shift + →  /  ←", "Step over forward / back (skip function internals)"],
  ["Ctrl + →  /  ←", "Step out forward / back"],
  ["Space", "Play / pause the animation"],
  ["B  /  Shift + B", "Continue to next / previous breakpoint"],
  ["Home  /  End", "Jump to start / end"],
  ["F9", "Toggle breakpoint on the cursor line (in editor)"],
  ["Shift + F9", "Edit breakpoint condition (in editor)"],
  ["Ctrl + F10", "Run to cursor line — forward or backward in time"],
  ["F5 · F10 · F11 · Shift+F11", "Continue · over · into · out (also in editor)"],
  ["F", "Focus mode — memory view fills the window"],
  ["?", "This help"],
];

export function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <motion.div className="help-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div
        className="help"
        role="dialog"
        aria-label="Help"
        initial={{ y: 16, scale: 0.97 }}
        animate={{ y: 0, scale: 1 }}
        exit={{ y: 16, scale: 0.97 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="help-head">
          <h2>How CodeLens works</h2>
          <button className="tb-icon" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <p>
          When you press <b>Run</b>, your program is compiled if needed and executes once in a separate process while CodeLens records a
          snapshot of its memory at every step. Everything you see afterwards — stepping, rewinding, playing — is
          <b> time travel</b> through that recording, so you can go backwards as easily as forwards.
        </p>
        <div className="help-legend">
          <div>
            <span className="lg lg-next" /> next line to run / executing frame
          </div>
          <div>
            <span className="lg lg-change" /> value changed in this step
          </div>
          <div>
            <span className="lg lg-new" /> newly created variable or object
          </div>
          <div>
            <span className="lg lg-call" /> call site of a waiting frame
          </div>
          <div>
            <span className="lg lg-ptr" /> pointer — hover to trace it
          </div>
          <div>
            <span className="lg lg-error" /> exception
          </div>
        </div>
        <h3>Keyboard</h3>
        <div className="help-keys">
          {SHORTCUTS.map(([k, d]) => (
            <div className="help-key" key={k}>
              <kbd>{k}</kbd>
              <span>{d}</span>
            </div>
          ))}
        </div>
        <h3>Tips</h3>
        <ul>
          <li>Click the editor gutter to set a breakpoint; right-click it to add a condition like <code>i == 3</code>.</li>
          <li>Click a variable name in the call stack to see its full history and jump to each change.</li>
          <li>The Predict tab quizzes you on what the program will do next — a great way to check your understanding.</li>
          <li>Watch expressions are evaluated at every step — their change history shows as ticks you can click.</li>
          <li>Numeric lists have a bar-chart toggle (▥) — great for sorting algorithms.</li>
          <li>Integer variables named like indexes (i, j, lo, hi, mid…) appear as pointers under the lists they index.</li>
          <li>The timeline background is the stack depth over time: recursion looks like mountains.</li>
        </ul>
      </motion.div>
    </motion.div>
  );
}
