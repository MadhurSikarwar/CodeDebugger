import { useEffect } from "react";
import { isBreakStep } from "../lib/navigation";
import { useExecution } from "../stores/executionStore";
import { useSettings } from "../stores/settingsStore";

/** Advances the playhead while playing; pauses at the end and on breakpoints. */
export function usePlayback() {
  const playing = useExecution((s) => s.playing);
  const speed = useSettings((s) => s.speed);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let carry = 0;
    const interval = 1000 / speed;

    const tick = (now: number) => {
      carry += now - last;
      last = now;
      if (carry >= interval) {
        carry %= interval;
        const { trace, step, breakpoints } = useExecution.getState();
        if (!trace || step >= trace.steps.length - 1) {
          useExecution.setState({ playing: false });
          return;
        }
        const next = step + 1;
        const boe = useSettings.getState().breakOnExceptions;
        const stop = isBreakStep(trace, next, breakpoints, boe) || next >= trace.steps.length - 1;
        useExecution.setState({ step: next, playing: !stop });
        if (stop) return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed]);
}
