#!/usr/bin/env node
/**
 * Start the CodeLens backend (FastAPI on :8000) and the Vite dev server (:5173)
 * together, with prefixed output. Ctrl+C stops both.
 *
 *   node scripts/dev.mjs                 backend + frontend, backend restarts on .py changes
 *   node scripts/dev.mjs --server-only   backend only (serves packages/frontend/dist if built)
 *   node scripts/dev.mjs --no-reload     don't restart the backend on changes
 *
 * Backend reloading is done here rather than with `uvicorn --reload`: on Windows
 * uvicorn's reloader restarts its worker with CTRL_C_EVENT, which is delivered to
 * every process on the console — including this script — and would stop everything.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const serverDir = join(root, "server");
const win = process.platform === "win32";
const venvPython = join(serverDir, ".venv", win ? "Scripts/python.exe" : "bin/python");
const python = existsSync(venvPython) ? venvPython : win ? "python" : "python3";

const flags = new Set(process.argv.slice(2));
const children = new Map(); // name -> child process
let stopping = false;

function pipeLines(stream, out, prefix) {
  let buf = "";
  stream.on("data", (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const line of lines) out.write(prefix + line + "\n");
  });
}

function kill(child) {
  if (!child || child.exitCode !== null) return;
  if (win) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGTERM");
}

function start(name, color, cmd, args, cwd, { restartable = false } = {}) {
  const prefix = `\x1b[${color}m${name.padEnd(6)}\x1b[0m│ `;
  const child = spawn(cmd, args, {
    cwd,
    env: { ...process.env, FORCE_COLOR: "1", PYTHONUNBUFFERED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  pipeLines(child.stdout, process.stdout, prefix);
  pipeLines(child.stderr, process.stderr, prefix);
  child.on("exit", (code) => {
    if (stopping || child.restarting) return;
    process.stdout.write(`${prefix}exited with code ${code}\n`);
    if (!restartable) shutdown(code ?? 0);
  });
  children.set(name, child);
  return child;
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children.values()) kill(child);
  process.exit(code);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("exit", () => {
  for (const child of children.values()) kill(child);
});

const startApi = () =>
  start("api", "36", python, ["-m", "uvicorn", "codelens.main:app", "--host", "127.0.0.1", "--port", "8000"], serverDir, {
    restartable: !flags.has("--no-reload"),
  });
startApi();

if (!flags.has("--no-reload")) {
  let timer = null;
  watch(join(serverDir, "codelens"), { recursive: true }, (_event, file) => {
    if (!file || !String(file).endsWith(".py")) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      process.stdout.write(`\x1b[36mapi   \x1b[0m│ change in ${file} — restarting\n`);
      const old = children.get("api");
      if (old) old.restarting = true;
      kill(old);
      startApi();
    }, 300);
  });
}

if (!flags.has("--server-only")) {
  start("web", "35", process.execPath, [join(root, "node_modules", "vite", "bin", "vite.js")], join(root, "packages", "frontend"));
}
