"""
PythonAdapter — runs user code in a separate interpreter under worker.py.

Isolation: the program runs in its own process (never inside the server), in
an empty temp directory, with a hard wall-clock backstop on top of the
worker's own step/time/size limits. This protects the server from crashes and
hangs; it is not a security sandbox for untrusted multi-user hosting.
"""
from __future__ import annotations

import sys
from pathlib import Path

from codelens.adapters.base import LanguageAdapter, LanguageInfo, RunRequest
from codelens.adapters.process import run_tracer

WORKER = Path(__file__).with_name("worker.py")


class PythonAdapter(LanguageAdapter):
    def info(self) -> LanguageInfo:
        v = sys.version_info
        return LanguageInfo(
            id="python",
            name="Python",
            version=f"{v.major}.{v.minor}.{v.micro}",
            monaco="python",
            extension=".py",
            features=["stack", "heap", "closures", "stdin", "watches",
                      "conditional_breakpoints", "call_tree", "exceptions"],
        )

    def run(self, request: RunRequest) -> str:
        return run_tracer(
            language="python",
            command=lambda workdir, trace: [sys.executable, "-X", "utf8", str(WORKER), trace],
            job={
                "code": request.code,
                "stdin": request.stdin,
                "maxSteps": request.max_steps,
                "timeoutSec": request.timeout_sec,
                "watches": request.watches,
                "breakpoints": [bp.model_dump() for bp in request.breakpoints],
            },
            timeout=request.timeout_sec,
            env={"PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": ""},
        )
