"""
PythonAdapter — runs user code in a separate interpreter under worker.py.

Isolation: the program runs in its own process (never inside the server), in
an empty temp directory, with a hard wall-clock backstop on top of the
worker's own step/time/size limits. This protects the server from crashes and
hangs; it is not a security sandbox for untrusted multi-user hosting.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from codelens.adapters.base import LanguageAdapter, LanguageInfo, RunRequest, error_trace

WORKER = Path(__file__).with_name("worker.py")
HARD_TIMEOUT_GRACE = 5.0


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
        job = {
            "code": request.code,
            "stdin": request.stdin,
            "maxSteps": request.max_steps,
            "timeoutSec": request.timeout_sec,
            "watches": request.watches,
            "breakpoints": [bp.model_dump() for bp in request.breakpoints],
        }
        workdir = tempfile.mkdtemp(prefix="codelens_")
        trace_path = os.path.join(workdir, "trace.json")
        env = {
            **os.environ,
            "PYTHONIOENCODING": "utf-8",
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONUTF8": "1",
        }
        env.pop("PYTHONPATH", None)
        try:
            try:
                proc = subprocess.run(
                    [sys.executable, "-X", "utf8", str(WORKER), trace_path],
                    input=json.dumps(job).encode("utf-8"),
                    capture_output=True,
                    cwd=workdir,
                    env=env,
                    timeout=request.timeout_sec + HARD_TIMEOUT_GRACE,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except subprocess.TimeoutExpired:
                return error_trace(
                    "python", "timeout",
                    f"The program was killed after {request.timeout_sec + HARD_TIMEOUT_GRACE:g}s — "
                    "it was stuck inside a single long-running operation.",
                )

            try:
                with open(trace_path, "r", encoding="utf-8") as f:
                    text = f.read()
                json.loads(text)  # validate: a crashed worker leaves a partial file
                return text
            except (OSError, ValueError):
                detail = proc.stderr.decode("utf-8", "replace").strip().splitlines()
                message = detail[-1] if detail else f"worker exited with code {proc.returncode}"
                # 0xC00000FD is Windows' STATUS_STACK_OVERFLOW; negative codes are POSIX signals
                if proc.returncode in (0xC00000FD, -1073741571) or proc.returncode < 0:
                    message = "The program crashed the interpreter (stack overflow or memory exhaustion)."
                return error_trace("python", "crash", message)
        finally:
            shutil.rmtree(workdir, ignore_errors=True)
