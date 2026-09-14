"""Run a tracer in a child process that writes its trace to a file."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from typing import Callable, Optional

from codelens.adapters.base import error_trace

HARD_TIMEOUT_GRACE = 5.0

# Windows NTSTATUS for a native stack overflow; negative codes are POSIX signals
_CRASH_CODES = {0xC00000FD, -1073741571}


def kill_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/pid", str(proc.pid), "/T", "/F"], capture_output=True)
    else:
        proc.kill()


def run_tracer(
    *,
    language: str,
    command: Callable[[str, str], list[str]],
    job: dict,
    timeout: float,
    env: Optional[dict] = None,
    prepare: Optional[Callable[[str], Optional[str]]] = None,
) -> str:
    """
    command(workdir, trace_path) -> argv. The job is sent as JSON on stdin.
    prepare(workdir) may write files and return a finished trace (e.g. a compile
    error) to skip running.
    """
    workdir = tempfile.mkdtemp(prefix="codelens_")
    trace_path = os.path.join(workdir, "trace.json")
    child_env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1", **(env or {})}
    try:
        if prepare is not None:
            early = prepare(workdir)
            if early is not None:
                return early
        proc = subprocess.Popen(
            command(workdir, trace_path),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=workdir,
            env=child_env,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            _, stderr = proc.communicate(json.dumps(job).encode("utf-8"), timeout=timeout + HARD_TIMEOUT_GRACE)
        except subprocess.TimeoutExpired:
            kill_tree(proc)
            proc.communicate()
            return error_trace(
                language, "timeout",
                f"The program was killed after {timeout + HARD_TIMEOUT_GRACE:g}s — "
                "it was stuck inside a single long-running operation.",
            )

        try:
            with open(trace_path, "r", encoding="utf-8") as f:
                text = f.read()
            json.loads(text)  # a crashed tracer leaves a partial file
            return text
        except (OSError, ValueError):
            detail = stderr.decode("utf-8", "replace").strip().splitlines()
            message = detail[-1] if detail else f"tracer exited with code {proc.returncode}"
            if proc.returncode in _CRASH_CODES or (proc.returncode or 0) < 0:
                message = "The program crashed the runtime (stack overflow or memory exhaustion)."
            return error_trace(language, "crash", message)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
