import { useEffect } from "react";
import { useExecution } from "../stores/executionStore";
import { useHighlight } from "../stores/highlightStore";

const isTyping = (el: EventTarget | null) => {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !!el.closest(".monaco-editor");
};

/** Global debugger shortcuts (the editor registers its own F-key bindings). */
export function useKeyboard(onHelp: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useExecution.getState();
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key === "Enter") {
        e.preventDefault();
        void s.run({ keepStep: true });
        return;
      }
      if (isTyping(e.target)) return;

      const act = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      switch (e.key) {
        case "ArrowRight":
          return act(() => s.move(mod ? "out" : e.shiftKey ? "over" : "forward"));
        case "ArrowLeft":
          return act(() => s.move(mod ? "outBack" : e.shiftKey ? "overBack" : "back"));
        case " ":
          return act(s.togglePlay);
        case "Home":
          return act(() => s.move("first"));
        case "End":
          return act(() => s.move("last"));
        case "F5":
          return act(() => s.move(e.shiftKey ? "continueBack" : "continue"));
        case "F10":
          return act(() => s.move(e.shiftKey ? "overBack" : "over"));
        case "F11":
          return act(() => s.move(e.shiftKey ? "out" : "forward"));
        case "b":
        case "B":
          if (!mod) return act(() => s.move(e.shiftKey ? "continueBack" : "continue"));
          return;
        case "f":
        case "F":
          if (!mod) return act(useHighlight.getState().toggleFocus);
          return;
        case "?":
          return act(onHelp);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onHelp]);
}
