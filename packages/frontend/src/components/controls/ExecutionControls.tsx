/** Transport bar: time-travel debugger motions, playback, speed, position. */
import type { ReactNode } from "react";
import { useExecution, type Motion } from "../../stores/executionStore";
import { useSettings } from "../../stores/settingsStore";
import { TimelineSlider } from "../timeline/TimelineSlider";
import "./ExecutionControls.css";

const SPEEDS = [0.5, 1, 2, 4, 8, 16, 32];

const I = {
  first: "M5 4v16M19 5l-9 7 9 7z",
  back: "M15 5l-8 7 8 7",
  forward: "M9 5l8 7-8 7",
  last: "M19 4v16M5 5l9 7-9 7z",
  over: "M4 15a8 8 0 0 1 15-4M19 5v6h-6M11 19h2",
  overBack: "M20 15a8 8 0 0 0-15-4M5 5v6h6M11 19h2",
  out: "M12 20V6M6 12l6-6 6 6M5 3h14",
  outBack: "M12 4v14M6 12l6 6 6-6M5 21h14",
  continue: "M5 5l8 7-8 7zM16 5v14",
  continueBack: "M19 5l-8 7 8 7zM8 5v14",
};

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

function Btn({ motion, title, keys, children }: { motion: Motion; title: string; keys: string; children: ReactNode }) {
  const move = useExecution((s) => s.move);
  const disabled = useExecution((s) => !s.trace || s.trace.steps.length === 0);
  return (
    <button className="ctl-btn" onClick={() => move(motion)} disabled={disabled} title={`${title} (${keys})`}>
      {children}
    </button>
  );
}

export function ExecutionControls() {
  const trace = useExecution((s) => s.trace);
  const step = useExecution((s) => s.step);
  const playing = useExecution((s) => s.playing);
  const togglePlay = useExecution((s) => s.togglePlay);
  const speed = useSettings((s) => s.speed);
  const setSetting = useSettings((s) => s.set);
  const total = trace?.steps.length ?? 0;
  const disabled = total === 0;

  return (
    <div className="controls">
      <div className="ctl-group">
        <Btn motion="first" title="Go to start" keys="Home">
          <Icon d={I.first} />
        </Btn>
        <Btn motion="continueBack" title="Reverse continue to previous breakpoint" keys="Shift+F5 / Shift+B">
          <Icon d={I.continueBack} />
        </Btn>
        <Btn motion="outBack" title="Step out backward — to where this function was called" keys="Ctrl+←">
          <Icon d={I.outBack} />
        </Btn>
        <Btn motion="overBack" title="Step over backward" keys="Shift+←">
          <Icon d={I.overBack} />
        </Btn>
        <Btn motion="back" title="Step back" keys="←">
          <Icon d={I.back} />
        </Btn>
      </div>

      <button
        className={`ctl-play${playing ? " playing" : ""}`}
        onClick={togglePlay}
        disabled={disabled}
        title={playing ? "Pause (Space)" : "Play (Space)"}
      >
        {playing ? (
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <rect x="6" y="5" width="4" height="14" rx="1" />
            <rect x="14" y="5" width="4" height="14" rx="1" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <path d="M7 4.5v15l13-7.5z" />
          </svg>
        )}
      </button>

      <div className="ctl-group">
        <Btn motion="forward" title="Step forward / into" keys="→ / F11">
          <Icon d={I.forward} />
        </Btn>
        <Btn motion="over" title="Step over — run the whole call" keys="Shift+→ / F10">
          <Icon d={I.over} />
        </Btn>
        <Btn motion="out" title="Step out — finish this function" keys="Ctrl+→ / Shift+F11">
          <Icon d={I.out} />
        </Btn>
        <Btn motion="continue" title="Continue to next breakpoint or exception" keys="F5 / B">
          <Icon d={I.continue} />
        </Btn>
        <Btn motion="last" title="Go to end" keys="End">
          <Icon d={I.last} />
        </Btn>
      </div>

      <div className="ctl-speed" title="Playback speed (steps per second)">
        <select value={speed} onChange={(e) => setSetting("speed", Number(e.target.value))}>
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}× /s
            </option>
          ))}
        </select>
      </div>

      <TimelineSlider />

      <div className="ctl-position" title="Current step / total steps">
        <span className="ctl-step">{disabled ? "—" : step + 1}</span>
        <span className="ctl-total">/ {total.toLocaleString()}</span>
      </div>
    </div>
  );
}
