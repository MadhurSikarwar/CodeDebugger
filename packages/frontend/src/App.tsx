import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Toolbar } from "./components/layout/Toolbar";
import { SplitPane } from "./components/layout/SplitPane";
import { NarrationBar } from "./components/layout/NarrationBar";
import { HelpDialog } from "./components/layout/HelpDialog";
import { CodeEditor } from "./components/editor/CodeEditor";
import { MemoryView } from "./components/visualizer/MemoryView";
import { ConsolePanel } from "./components/visualizer/ConsolePanel";
import { CallTreePanel } from "./components/visualizer/CallTreePanel";
import { VariablesPanel } from "./components/visualizer/VariablesPanel";
import { ExecutionControls } from "./components/controls/ExecutionControls";
import { usePlayback } from "./hooks/usePlayback";
import { useKeyboard } from "./hooks/useKeyboard";
import { decodeShare } from "./lib/share";
import { useExecution } from "./stores/executionStore";
import { useSettings } from "./stores/settingsStore";
import "./App.css";

let booted = false;

function InspectorTabs() {
  const [tab, setTab] = useState<"tree" | "watch">("tree");
  const watchCount = useExecution((s) => s.watches.length);
  return (
    <div className="inspector">
      <div className="tabs">
        <button className={`tab${tab === "tree" ? " active" : ""}`} onClick={() => setTab("tree")}>
          Call tree
        </button>
        <button className={`tab${tab === "watch" ? " active" : ""}`} onClick={() => setTab("watch")}>
          Watches
          {watchCount > 0 && <span className="tab-count">{watchCount}</span>}
        </button>
      </div>
      <div className="inspector-body">{tab === "tree" ? <CallTreePanel /> : <VariablesPanel />}</div>
    </div>
  );
}

function Toast() {
  const toast = useExecution((s) => s.toast);
  const [visible, setVisible] = useState<typeof toast>(null);
  useEffect(() => {
    if (!toast) return;
    setVisible(toast);
    const t = setTimeout(() => setVisible(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);
  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key={visible.id}
          className="toast"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
        >
          {visible.text}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function App() {
  const theme = useSettings((s) => s.theme);
  const narration = useSettings((s) => s.narration);
  const animations = useSettings((s) => s.animations);
  const [help, setHelp] = useState(false);
  const openHelp = useCallback(() => setHelp((h) => !h), []);

  usePlayback();
  useKeyboard(openHelp);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.motion = animations ? "on" : "off";
  }, [theme, animations]);

  // open shared links, otherwise record the restored program right away
  useEffect(() => {
    if (booted) return; // StrictMode runs effects twice in development
    booted = true;
    void (async () => {
      const shared = window.location.hash ? await decodeShare(window.location.hash) : null;
      if (shared) {
        useExecution.setState({ code: shared.code, stdin: shared.stdin ?? "", watches: [], breakpoints: {} });
        window.history.replaceState(null, "", window.location.pathname);
      }
      void useExecution.getState().run();
    })();
  }, []);

  return (
    <div className="app">
      <Toolbar onHelp={openHelp} />
      <div className="app-body">
        <SplitPane id="main" direction="horizontal" initial={0.4} min={0.22} max={0.7}>
          <SplitPane id="left" direction="vertical" initial={0.72} min={0.3} max={0.9}>
            <CodeEditor />
            <ConsolePanel />
          </SplitPane>
          <SplitPane id="right" direction="vertical" initial={0.7} min={0.3} max={0.9}>
            <MemoryView />
            <InspectorTabs />
          </SplitPane>
        </SplitPane>
      </div>
      {narration && <NarrationBar />}
      <ExecutionControls />
      <AnimatePresence>{help && <HelpDialog onClose={() => setHelp(false)} />}</AnimatePresence>
      <Toast />
    </div>
  );
}
