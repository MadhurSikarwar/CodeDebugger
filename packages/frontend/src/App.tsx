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
import { HistoryPanel } from "./components/visualizer/HistoryPanel";
import { PredictPanel } from "./components/visualizer/PredictPanel";
import { useHighlight, type InspectorTab } from "./stores/highlightStore";
import { ExecutionControls } from "./components/controls/ExecutionControls";
import { usePlayback } from "./hooks/usePlayback";
import { useKeyboard } from "./hooks/useKeyboard";
import { decodeShare } from "./lib/share";
import type { LanguageId } from "./lib/languages";
import { useExecution } from "./stores/executionStore";
import { useSettings } from "./stores/settingsStore";
import "./App.css";

let booted = false;

const INSPECTOR_TABS: { id: InspectorTab; label: string }[] = [
  { id: "tree", label: "Call tree" },
  { id: "history", label: "History" },
  { id: "watch", label: "Watches" },
  { id: "predict", label: "Predict" },
];

function InspectorTabs() {
  const tab = useHighlight((s) => s.inspectorTab);
  const setTab = useHighlight((s) => s.setInspectorTab);
  const inspected = useHighlight((s) => s.inspected);
  const watchCount = useExecution((s) => s.watches.length);
  return (
    <div className="inspector">
      <div className="tabs">
        {INSPECTOR_TABS.map((t) => (
          <button key={t.id} className={`tab${tab === t.id ? " active" : ""}`} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === "watch" && watchCount > 0 && <span className="tab-count">{watchCount}</span>}
            {t.id === "history" && inspected && <span className="tab-count tab-mono">{inspected.name}</span>}
          </button>
        ))}
      </div>
      <div className="inspector-body">
        {tab === "tree" && <CallTreePanel />}
        {tab === "history" && <HistoryPanel />}
        {tab === "watch" && <VariablesPanel />}
        {tab === "predict" && <PredictPanel />}
      </div>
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
  const focusMemory = useHighlight((s) => s.focusMemory);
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
        if (shared.language && shared.language !== useExecution.getState().language) {
          useExecution.getState().setLanguage(shared.language as LanguageId);
        }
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
        {/* the editor stays mounted in focus mode so Monaco keeps its state */}
        <SplitPane id="main" direction="horizontal" initial={0.4} min={0.22} max={0.7} collapseFirst={focusMemory}>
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
