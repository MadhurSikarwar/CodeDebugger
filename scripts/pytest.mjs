#!/usr/bin/env node
/** Run the backend test suite with the server's virtualenv interpreter. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = join(dirname(fileURLToPath(import.meta.url)), "..", "server");
const win = process.platform === "win32";
const venvPython = join(serverDir, ".venv", win ? "Scripts/python.exe" : "bin/python");
const python = existsSync(venvPython) ? venvPython : win ? "python" : "python3";

const result = spawnSync(python, ["-m", "pytest", "-q", ...process.argv.slice(2)], { cwd: serverDir, stdio: "inherit" });
process.exit(result.status ?? 1);
