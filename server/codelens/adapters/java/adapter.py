"""
JavaAdapter — compiles the program with javac and records it with a JDI tracer.

The tracer (CodeLensTracer.java) is compiled once per JDK into a cache
directory; each run compiles the user's source with debug info (-g), then the
tracer launches it in a second JVM and steps through every line.
"""
from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import tempfile
from functools import lru_cache
from pathlib import Path
from threading import Lock
from typing import Optional

from codelens.adapters.base import LanguageAdapter, LanguageInfo, RunRequest, compile_error_trace, error_trace, find_tool
from codelens.adapters.process import run_tracer

HERE = Path(__file__).parent
SOURCES = [HERE / "CodeLensTracer.java", HERE / "CodeLensRunner.java"]
JVM_STARTUP_ALLOWANCE = 6.0  # two JVMs + JDI handshake before user code runs
_build_lock = Lock()

PUBLIC_TYPE = re.compile(r"\bpublic\s+(?:(?:final|abstract|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_]\w*)")
JAVAC_ERROR = re.compile(r"^(?P<file>[^:\n]+\.java):(?P<line>\d+): error: (?P<msg>.+)$", re.M)


def _java_home_tool(name: str) -> Optional[str]:
    home = os.environ.get("JAVA_HOME")
    if home:
        exe = Path(home) / "bin" / (name + (".exe" if os.name == "nt" else ""))
        if exe.exists():
            return str(exe)
    return find_tool(name)


@lru_cache(maxsize=1)
def _toolchain() -> tuple[Optional[str], Optional[str], str, Optional[str]]:
    """(java, javac, version, problem)"""
    javac = _java_home_tool("javac")
    java = _java_home_tool("java")
    if not javac or not java:
        return None, None, "", "A JDK (javac + java, version 17 or newer) is not installed on the server."
    try:
        out = subprocess.run([javac, "-version"], capture_output=True, text=True, timeout=20)
        version = (out.stdout or out.stderr).strip().replace("javac ", "")
    except (OSError, subprocess.SubprocessError) as e:
        return None, None, "", f"javac failed to start: {e}"
    major = int(re.match(r"(\d+)", version).group(1)) if re.match(r"(\d+)", version) else 0
    if major < 17:
        return None, None, version, f"Java {version} is too old; CodeLens needs JDK 17 or newer."
    return java, javac, version, None


def _tracer_dir() -> Path:
    """Compile the tracer once per (source hash, JDK) into a cache directory."""
    java, javac, version, problem = _toolchain()
    digest = hashlib.sha1(("".join(p.read_text(encoding="utf-8") for p in SOURCES) + version).encode()).hexdigest()[:12]
    target = Path(tempfile.gettempdir()) / f"codelens-java-{digest}"
    with _build_lock:
        if (target / "CodeLensTracer.class").exists() and (target / "CodeLensRunner.class").exists():
            return target
        staging = Path(tempfile.mkdtemp(prefix="codelens-java-build-"))
        result = subprocess.run(
            [javac, "-encoding", "UTF-8", "-d", str(staging), *map(str, SOURCES)],
            capture_output=True, text=True, timeout=120,
        )
        if result.returncode != 0:
            shutil.rmtree(staging, ignore_errors=True)
            raise RuntimeError("Could not build the Java tracer:\n" + (result.stderr or result.stdout))
        target.mkdir(parents=True, exist_ok=True)
        for f in staging.iterdir():
            shutil.copy2(f, target / f.name)
        shutil.rmtree(staging, ignore_errors=True)
    return target


def parse_javac_errors(output: str, source: str) -> dict:
    m = JAVAC_ERROR.search(output)
    if not m:
        first = output.strip().splitlines()[0] if output.strip() else "compilation failed"
        return {"type": "CompileError", "msg": first, "line": 1, "col": 1, "endLine": 1, "endCol": 2}
    line = int(m.group("line"))
    col = 1
    # javac prints the source line and a caret line under the error
    rest = output[m.end():].splitlines()
    if len(rest) >= 3 and "^" in rest[2]:
        col = rest[2].index("^") + 1
    src_lines = source.splitlines()
    end_col = col + 1
    if 0 < line <= len(src_lines):
        end_col = max(col + 1, len(src_lines[line - 1]) + 1) if col == 1 else col + 1
    return {"type": "CompileError", "msg": m.group("msg").strip(), "line": line, "col": col, "endLine": line, "endCol": end_col}


class JavaAdapter(LanguageAdapter):
    def info(self) -> LanguageInfo:
        _, _, version, problem = _toolchain()
        return LanguageInfo(
            id="java",
            name="Java",
            version=f"JDK {version}" if version else "",
            monaco="java",
            extension=".java",
            features=["stack", "heap", "stdin", "call_tree", "exceptions"],
            available=problem is None,
            reason=problem,
        )

    def run(self, request: RunRequest) -> str:
        java, javac, _, problem = _toolchain()
        if problem:
            return error_trace("java", "crash", problem)
        try:
            tracer_dir = _tracer_dir()
        except (RuntimeError, OSError, subprocess.SubprocessError) as e:
            return error_trace("java", "crash", str(e))

        timeout = request.timeout_sec + JVM_STARTUP_ALLOWANCE
        match = PUBLIC_TYPE.search(request.code)
        file_name = f"{match.group(1)}.java" if match else "Main.java"

        def prepare(workdir: str) -> Optional[str]:
            src = Path(workdir) / file_name
            src.write_text(request.code, encoding="utf-8")
            (Path(workdir) / "stdin.txt").write_text(request.stdin, encoding="utf-8")
            classes = Path(workdir) / "classes"
            classes.mkdir()
            try:
                result = subprocess.run(
                    [javac, "-g", "-encoding", "UTF-8", "-Xmaxerrs", "5", "-d", str(classes), file_name],
                    capture_output=True, text=True, cwd=workdir, timeout=60,
                )
            except subprocess.TimeoutExpired:
                return error_trace("java", "timeout", "javac took too long to compile the program.")
            if result.returncode != 0:
                output = (result.stderr or result.stdout).replace("\r\n", "\n")
                return compile_error_trace("java", parse_javac_errors(output, request.code), output)
            for cls in tracer_dir.glob("CodeLensRunner*.class"):  # includes nested classes
                shutil.copy2(cls, Path(workdir) / cls.name)
            return None

        return run_tracer(
            language="java",
            command=lambda workdir, trace: [
                java, "-Xshare:auto", "-XX:TieredStopAtLevel=1", "-cp", str(tracer_dir), "CodeLensTracer",
                "", trace, str(request.max_steps), str(int(timeout * 1000)),
            ],
            job={},
            timeout=timeout,
            prepare=prepare,
        )
