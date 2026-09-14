import React from "react";
import ReactDOM from "react-dom/client";
import "./lib/monaco";
import { App } from "./App";
import { useExecution } from "./stores/executionStore";
import "./styles/globals.css";

if (import.meta.env.DEV) {
  // handy for poking at state from the devtools console
  (window as unknown as { codelens: typeof useExecution }).codelens = useExecution;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
