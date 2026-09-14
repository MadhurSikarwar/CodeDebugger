"""
C and C++ adapters — compile with gcc/g++ (-g -O0) and record under gdb.

A tiny prelude linked into the program redirects stdio to files before main
runs, so program output never interleaves with gdb's MI stream and is visible
byte-by-byte as the program runs.
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
from functools import lru_cache
from pathlib import Path
from typing import Optional

from codelens.adapters.base import LanguageAdapter, LanguageInfo, RunRequest, compile_error_trace, error_trace, find_tool
from codelens.adapters.process import run_tracer

TRACER = Path(__file__).with_name("gdb_tracer.py")
STARTUP_ALLOWANCE = 8.0  # gdb start, symbol loading, a breakpoint per line

PRELUDE = r"""
#include <stdio.h>
static void codelens_redirect_stdio(void) __attribute__((constructor));
static void codelens_redirect_stdio(void) {
    freopen("cl_out.txt", "ab", stdout);
    setvbuf(stdout, NULL, _IONBF, 0);
    freopen("cl_out.txt", "ab", stderr);
    setvbuf(stderr, NULL, _IONBF, 0);
    freopen("cl_stdin.txt", "r", stdin);
}
"""

GCC_ERROR = re.compile(r"^main\.(?:c|cpp):(\d+):(\d+):\s*(?:fatal\s+)?error:\s*(.+)$", re.M)


@lru_cache(maxsize=None)
def _toolchain(compiler_name: str) -> tuple[Optional[str], Optional[str], str, Optional[str]]:
    compiler = find_tool(compiler_name)
    gdb = find_tool("gdb")
    if not compiler:
        return None, None, "", f"{compiler_name} is not installed on the server (install GCC / MinGW)."
    if not gdb:
        return None, None, "", "gdb is not installed on the server (it records C/C++ execution)."
    try:
        version = subprocess.run([compiler, "-dumpversion"], capture_output=True, text=True, timeout=20).stdout.strip()
    except (OSError, subprocess.SubprocessError) as e:
        return None, None, "", f"{compiler_name} failed to start: {e}"
    return compiler, gdb, version, None


def parse_gcc_error(output: str) -> dict:
    m = GCC_ERROR.search(output)
    if not m:
        first = next((l for l in output.splitlines() if "error" in l), output.strip().splitlines()[0] if output.strip() else "compilation failed")
        return {"type": "CompileError", "msg": first.strip(), "line": 1, "col": 1, "endLine": 1, "endCol": 2}
    line, col = int(m.group(1)), int(m.group(2))
    return {"type": "CompileError", "msg": m.group(3).strip(), "line": line, "col": col, "endLine": line, "endCol": col + 1}


class _GccAdapter(LanguageAdapter):
    LANGUAGE = ""
    NAME = ""
    COMPILER = ""
    SOURCE = ""
    STD = ""
    MONACO = "cpp"

    def info(self) -> LanguageInfo:
        _, _, version, problem = _toolchain(self.COMPILER)
        return LanguageInfo(
            id=self.LANGUAGE,
            name=self.NAME,
            version=f"{'GCC' if self.COMPILER == 'gcc' else 'G++'} {version}" if version else "",
            monaco=self.MONACO,
            extension=Path(self.SOURCE).suffix,
            features=["stack", "heap", "pointers", "stdin", "watches", "conditional_breakpoints", "call_tree"],
            available=problem is None,
            reason=problem,
        )

    def run(self, request: RunRequest) -> str:
        compiler, _, _, problem = _toolchain(self.COMPILER)
        if problem:
            return error_trace(self.LANGUAGE, "crash", problem)
        timeout = request.timeout_sec + STARTUP_ALLOWANCE

        def prepare(workdir: str) -> Optional[str]:
            wd = Path(workdir)
            (wd / self.SOURCE).write_text(request.code, encoding="utf-8")
            (wd / "cl_prelude.c").write_text(PRELUDE, encoding="utf-8")
            (wd / "cl_stdin.txt").write_text(request.stdin, encoding="utf-8")
            (wd / "cl_out.txt").write_bytes(b"")
            exe = "prog.exe" if os.name == "nt" else "prog"
            # the prelude is always plain C, even for C++ programs
            steps = [
                [compiler, "-x", "c", "-c", "cl_prelude.c", "-o", "cl_prelude.o"],
                [compiler, "-g", "-O0", "-fno-omit-frame-pointer", self.STD, "-o", exe, self.SOURCE, "cl_prelude.o"]
                + (["-lm"] if self.LANGUAGE == "c" else []),
            ]
            for argv in steps:
                try:
                    result = subprocess.run(argv, capture_output=True, text=True, cwd=workdir, timeout=90,
                                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                except subprocess.TimeoutExpired:
                    return error_trace(self.LANGUAGE, "timeout", "The compiler took too long.")
                if result.returncode != 0:
                    output = (result.stderr or result.stdout).replace("\r\n", "\n")
                    return compile_error_trace(self.LANGUAGE, parse_gcc_error(output), output)
            return None

        return run_tracer(
            language=self.LANGUAGE,
            command=lambda workdir, trace: [sys.executable, "-X", "utf8", str(TRACER), trace],
            job={
                "language": self.LANGUAGE,
                "source": self.SOURCE,
                "maxSteps": request.max_steps,
                "timeoutSec": request.timeout_sec + STARTUP_ALLOWANCE - 2,
                "watches": request.watches,
                "breakpoints": [bp.model_dump() for bp in request.breakpoints],
            },
            timeout=timeout,
            prepare=prepare,
        )


class CAdapter(_GccAdapter):
    LANGUAGE = "c"
    NAME = "C"
    COMPILER = "gcc"
    SOURCE = "main.c"
    STD = "-std=gnu11"


class CppAdapter(_GccAdapter):
    LANGUAGE = "cpp"
    NAME = "C++"
    COMPILER = "g++"
    SOURCE = "main.cpp"
    STD = "-std=gnu++1z"
