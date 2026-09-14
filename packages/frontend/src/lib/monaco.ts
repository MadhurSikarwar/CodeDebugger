/**
 * Bundle Monaco locally instead of loading it from a CDN, so the editor works
 * offline and in locked-down networks. Only the core editor + the languages we
 * support are included.
 */
import * as monaco from "monaco-editor/esm/vs/editor/edcore.main";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution";
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution";
import "monaco-editor/esm/vs/basic-languages/java/java.contribution";
import "monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { loader } from "@monaco-editor/react";

self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

loader.config({ monaco });

const common = {
  "editor.lineHighlightBackground": "#00000000",
  "editor.lineHighlightBorder": "#00000000",
  "scrollbar.shadow": "#00000000",
  "editorOverviewRuler.border": "#00000000",
};

monaco.editor.defineTheme("codelens-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "keyword", foreground: "c792ea" },
    { token: "comment", foreground: "637089", fontStyle: "italic" },
    { token: "string", foreground: "a5e075" },
    { token: "number", foreground: "f5a97f" },
    { token: "type", foreground: "ffcb6b" },
    { token: "identifier", foreground: "dfe6f2" },
    { token: "delimiter", foreground: "89ddff" },
  ],
  colors: {
    ...common,
    "editor.background": "#0f131b",
    "editor.foreground": "#dfe6f2",
    "editorLineNumber.foreground": "#3b4659",
    "editorLineNumber.activeForeground": "#8b97ab",
    "editorGutter.background": "#0f131b",
    "editor.selectionBackground": "#2d4a7a80",
    "editorCursor.foreground": "#5aa9ff",
    "editorIndentGuide.background1": "#1c2330",
    "editorWidget.background": "#161b25",
    "editorHoverWidget.background": "#161b25",
    "editorHoverWidget.border": "#2a3344",
  },
});

monaco.editor.defineTheme("codelens-light", {
  base: "vs",
  inherit: true,
  rules: [
    { token: "keyword", foreground: "8839ef" },
    { token: "comment", foreground: "8c8fa1", fontStyle: "italic" },
    { token: "string", foreground: "40a02b" },
    { token: "number", foreground: "d05f10" },
    { token: "type", foreground: "c17d00" },
  ],
  colors: {
    ...common,
    "editor.background": "#ffffff",
    "editorGutter.background": "#ffffff",
    "editorLineNumber.foreground": "#b3b9c5",
    "editorLineNumber.activeForeground": "#5c6370",
    "editorCursor.foreground": "#1f6feb",
  },
});

export { monaco };
