"""
JavaScript and TypeScript adapters — run tracer.js under Node.

The tracer instruments the program's source with recording hooks (using the
TypeScript compiler's parser, which also handles plain JavaScript) and then
executes it, so no debugger protocol round-trips are involved.
"""
from __future__ import annotations

import subprocess
from functools import lru_cache
from pathlib import Path
from typing import Optional

from codelens.adapters.base import LanguageAdapter, LanguageInfo, RunRequest, find_tool
from codelens.adapters.process import run_tracer

TRACER = Path(__file__).with_name("tracer.js")
REPO_ROOT = Path(__file__).resolve().parents[4]
TYPESCRIPT = REPO_ROOT / "node_modules" / "typescript"


@lru_cache(maxsize=1)
def _node() -> tuple[Optional[str], str]:
    node = find_tool("node")
    if not node:
        return None, ""
    try:
        version = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=10).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None, ""
    return node, version.lstrip("v")


def _typescript_version() -> str:
    try:
        import json
        return json.loads((TYPESCRIPT / "package.json").read_text(encoding="utf-8"))["version"]
    except (OSError, ValueError, KeyError):
        return ""


class _NodeAdapter(LanguageAdapter):
    LANGUAGE = ""
    NAME = ""
    MONACO = ""
    EXTENSION = ""

    def info(self) -> LanguageInfo:
        node, version = _node()
        reason = None
        if not node:
            reason = "Node.js is not installed on the server (https://nodejs.org)."
        elif not (TYPESCRIPT / "package.json").exists():
            reason = "Run `npm install` in the project root (the tracer needs the typescript package)."
        label = f"Node {version}"
        if self.LANGUAGE == "typescript" and not reason:
            label = f"TS {_typescript_version()} · Node {version}"
        return LanguageInfo(
            id=self.LANGUAGE,
            name=self.NAME,
            version=label if node else "",
            monaco=self.MONACO,
            extension=self.EXTENSION,
            features=["stack", "heap", "closures", "stdin", "watches",
                      "conditional_breakpoints", "call_tree", "exceptions"],
            available=reason is None,
            reason=reason,
        )

    def run(self, request: RunRequest) -> str:
        node, _ = _node()
        return run_tracer(
            language=self.LANGUAGE,
            command=lambda workdir, trace: [node or "node", "--stack-size=4000", str(TRACER), trace],
            job={
                "language": self.LANGUAGE,
                "code": request.code,
                "stdin": request.stdin,
                "maxSteps": request.max_steps,
                "timeoutSec": request.timeout_sec,
                "watches": request.watches,
                "breakpoints": [bp.model_dump() for bp in request.breakpoints],
            },
            timeout=request.timeout_sec,
            env={"CODELENS_TS_PATH": str(TYPESCRIPT), "NODE_OPTIONS": ""},
        )


class JavaScriptAdapter(_NodeAdapter):
    LANGUAGE = "javascript"
    NAME = "JavaScript"
    MONACO = "javascript"
    EXTENSION = ".js"


class TypeScriptAdapter(_NodeAdapter):
    LANGUAGE = "typescript"
    NAME = "TypeScript"
    MONACO = "typescript"
    EXTENSION = ".ts"
