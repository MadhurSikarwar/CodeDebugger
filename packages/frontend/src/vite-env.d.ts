/// <reference types="vite/client" />

// Monaco's ESM entry points ship without their own type declarations.
declare module "monaco-editor/esm/vs/editor/edcore.main" {
  export * from "monaco-editor";
}
declare module "monaco-editor/esm/vs/basic-languages/python/python.contribution";
