"""
Minimal GDB/MI client: a line reader thread, a record parser, and a parser for
gdb's printed C/C++ values (`{val = 1, next = 0x0}`, `{1, 2, 3}`, `0x40 "hi"` …).
"""
from __future__ import annotations

import os
import subprocess
import threading
import time
from typing import Any, Optional


# ─────────────────────────────────────────────────────────────────────────────
# MI record parsing
# ─────────────────────────────────────────────────────────────────────────────

def parse_cstring(s: str, i: int) -> tuple[str, int]:
    assert s[i] == '"'
    i += 1
    out = []
    while i < len(s):
        c = s[i]
        if c == "\\" and i + 1 < len(s):
            n = s[i + 1]
            out.append({"n": "\n", "t": "\t", "r": "\r", '"': '"', "\\": "\\"}.get(n, "\\" + n))
            i += 2
            continue
        if c == '"':
            return "".join(out), i + 1
        out.append(c)
        i += 1
    return "".join(out), i


def parse_value(s: str, i: int) -> tuple[Any, int]:
    c = s[i]
    if c == '"':
        return parse_cstring(s, i)
    if c == "{":
        result: dict = {}
        i += 1
        while i < len(s) and s[i] != "}":
            name, i = parse_name(s, i)
            val, i = parse_value(s, i + 1)
            result[name] = val
            if i < len(s) and s[i] == ",":
                i += 1
        return result, i + 1
    if c == "[":
        items: list = []
        i += 1
        while i < len(s) and s[i] != "]":
            if s[i] in '"{[':
                val, i = parse_value(s, i)
            else:
                _, i = parse_name(s, i)  # result list: `frame={…}` — keep values only
                val, i = parse_value(s, i + 1)
            items.append(val)
            if i < len(s) and s[i] == ",":
                i += 1
        return items, i + 1
    raise ValueError(f"bad MI value at {i}: {s[i:i + 20]!r}")


def parse_name(s: str, i: int) -> tuple[str, int]:
    j = s.index("=", i)
    return s[i:j], j


def parse_record(line: str) -> tuple[str, str, dict]:
    """Returns (kind, class, results) for ^result, *exec, =notify records."""
    i = 0
    while i < len(line) and line[i].isdigit():
        i += 1
    kind = line[i]
    rest = line[i + 1:]
    cls, _, body = rest.partition(",")
    results: dict = {}
    j = 0
    while j < len(body):
        name, j = parse_name(body, j)
        val, j = parse_value(body, j + 1)
        results[name] = val
        if j < len(body) and body[j] == ",":
            j += 1
    return kind, cls, results


def mi_quote(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


class MIError(Exception):
    pass


class MITimeout(Exception):
    pass


class GdbSession:
    """
    Reads gdb's output synchronously on the calling thread. (A reader thread plus
    a queue costs ~10 ms of wake-up latency per command on Windows, which dominated
    tracing time.) Timeouts are enforced by a watchdog that kills gdb, which ends
    the blocking read.
    """

    def __init__(self, argv: list[str], cwd: str, deadline: Optional[float] = None):
        self.proc = subprocess.Popen(
            argv, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace", bufsize=1,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.token = 0
        self.stops: list[dict] = []
        self.console: list[str] = []
        self.timed_out = False
        self.pid: Optional[int] = None
        self.deadline = deadline
        if deadline is not None:
            threading.Thread(target=self._watchdog, daemon=True).start()

    def _watchdog(self) -> None:
        while self.proc.poll() is None:
            if self.deadline is not None and time.monotonic() > self.deadline:
                self.timed_out = True
                self._kill()
                return
            time.sleep(0.05)

    def _next_line(self, deadline: float) -> str:
        assert self.proc.stdout is not None
        line = self.proc.stdout.readline()
        if not line:
            if self.timed_out or time.monotonic() > deadline:
                raise MITimeout()
            raise MIError("gdb exited unexpectedly")
        return line.rstrip("\r\n")

    def _dispatch(self, line: str) -> Optional[tuple[str, str, dict]]:
        if not line or line == "(gdb)":
            return None
        head = line.lstrip("0123456789")[:1]
        if head in "~&@":
            if head == "~":
                self.console.append(parse_cstring(line.lstrip("0123456789"), 1)[0])
            return None
        if head in "^*=+":
            try:
                rec = parse_record(line)
            except (ValueError, IndexError):
                return None
            if rec[0] == "*" and rec[1] == "stopped":
                self.stops.append(rec[2])
            elif rec[0] == "=" and rec[1] == "thread-group-started" and "pid" in rec[2]:
                self.pid = int(rec[2]["pid"])
            return rec
        return None  # inferior output would land here; ours goes to a file

    def command(self, cmd: str, timeout: float = 30.0) -> dict:
        self.token += 1
        tok = str(self.token)
        assert self.proc.stdin is not None
        self.proc.stdin.write(f"{tok}{cmd}\n")
        self.proc.stdin.flush()
        deadline = time.monotonic() + timeout
        while True:
            line = self._next_line(deadline)
            if line.startswith(tok + "^"):
                kind, cls, results = parse_record(line)
                if cls == "error":
                    raise MIError(results.get("msg", "error"))
                return results
            self._dispatch(line)

    def batch(self, cmds: list[str], timeout: float = 30.0) -> list[tuple[Optional[dict], str, Optional[str]]]:
        """
        Send several commands in one write and collect (results, console, error)
        for each, in order. gdb reads queued input without its idle-poll delay,
        and commands queued behind an -exec-* run only once the target stops.
        """
        if not cmds:
            return []
        assert self.proc.stdin is not None
        tokens = []
        text = []
        for c in cmds:
            self.token += 1
            tokens.append(str(self.token))
            text.append(f"{self.token}{c}\n")
        self.proc.stdin.write("".join(text))
        self.proc.stdin.flush()
        deadline = time.monotonic() + timeout
        out: list[tuple[Optional[dict], str, Optional[str]]] = []
        self.console = []
        while len(out) < len(tokens):
            line = self._next_line(deadline)
            tok = tokens[len(out)]
            if line.startswith(tok + "^"):
                _, cls, results = parse_record(line)
                console = "".join(self.console)
                self.console = []
                if cls == "error":
                    out.append((None, console, results.get("msg", "error")))
                else:
                    out.append((results, console, None))
                continue
            self._dispatch(line)
        return out

    def console_command(self, cmd: str) -> str:
        self.console = []
        self.command(f"-interpreter-exec console {mi_quote(cmd)}")
        return "".join(self.console)

    def wait_stopped(self, deadline: float) -> dict:
        while not self.stops:
            self._dispatch(self._next_line(deadline))
        return self.stops.pop(0)

    def evaluate(self, expr: str, frame: Optional[int] = None) -> Optional[str]:
        opts = f"--thread 1 --frame {frame} " if frame is not None else ""
        try:
            return self.command(f"-data-evaluate-expression {opts}{mi_quote(expr)}").get("value")
        except MIError:
            return None

    def close(self) -> None:
        try:
            if self.proc.poll() is None and self.proc.stdin:
                self.proc.stdin.write("-gdb-exit\n")
                self.proc.stdin.flush()
                self.proc.wait(timeout=2)
        except Exception:
            pass
        self._kill()

    def _kill(self) -> None:
        if self.proc.poll() is None:
            if os.name == "nt":  # also ends the debuggee, a child of gdb
                subprocess.run(["taskkill", "/pid", str(self.proc.pid), "/T", "/F"], capture_output=True)
            else:
                self.proc.kill()


# ─────────────────────────────────────────────────────────────────────────────
# gdb value text parsing
# ─────────────────────────────────────────────────────────────────────────────

class Agg:
    """An aggregate `{…}`: items are (name or None, node)."""

    __slots__ = ("items",)

    def __init__(self, items: list[tuple[Optional[str], Any]]):
        self.items = items

    def named(self) -> bool:
        return any(name is not None for name, _ in self.items)


def parse_gdb_value(text: str) -> Any:
    try:
        node, _ = _gv(text, 0)
        return node
    except (IndexError, ValueError):
        return text.strip()


def _skip(s: str, i: int) -> int:
    while i < len(s) and s[i] in " \t\n":
        i += 1
    return i


def _gv(s: str, i: int) -> tuple[Any, int]:
    i = _skip(s, i)
    if i < len(s) and s[i] == "{":
        items: list[tuple[Optional[str], Any]] = []
        i += 1
        while True:
            i = _skip(s, i)
            if i >= len(s) or s[i] == "}":
                return Agg(items), i + 1
            if s.startswith("...", i):
                i += 3
                continue
            name = None
            # `name = value`, `<Base> = {...}`, `[3] = value`
            j = i
            if s[j] == "<" and not s.startswith("<repeats", j):
                depth = 0
                while j < len(s):
                    if s[j] == "<":
                        depth += 1
                    elif s[j] == ">":
                        depth -= 1
                        if depth == 0:
                            break
                    j += 1
                if s.startswith(" = ", j + 1):
                    name, i = s[i:j + 1], j + 4
            elif s[j] == "[":
                k = s.find("]", j)
                if k > 0 and s.startswith(" = ", k + 1):
                    name, i = s[j:k + 1], k + 4
            else:
                while j < len(s) and (s[j].isalnum() or s[j] in "_:~"):
                    j += 1
                if j > i and s.startswith(" = ", j):
                    name, i = s[i:j], j + 3
            node, i = _gv(s, i)
            i = _skip(s, i)
            repeat = 1
            if s.startswith("<repeats ", i):
                k = s.index(">", i)
                repeat = int(s[i + 9:k].split()[0])
                i = _skip(s, k + 1)
            items.extend([(name, node)] * min(repeat, 200))
            if i < len(s) and s[i] == ",":
                i += 1
    # scalar: read to a top-level , or }
    j = i
    quote = None
    while j < len(s):
        c = s[j]
        if quote:
            if c == "\\":
                j += 2
                continue
            if c == quote:
                quote = None
        elif c in "\"'":
            quote = c
        elif c in ",}":
            break
        elif s.startswith(" <repeats ", j):
            break
        j += 1
    return s[i:j].strip(), j


def unescape_c_string(literal: str) -> str:
    """Decode the body of a C string literal as gdb prints it."""
    out = []
    i = 0
    simple = {"n": "\n", "t": "\t", "r": "\r", "0": "\0", "\\": "\\", '"': '"', "'": "'", "a": "\a", "b": "\b", "f": "\f", "v": "\v", "e": "\x1b"}
    while i < len(literal):
        c = literal[i]
        if c == "\\" and i + 1 < len(literal):
            n = literal[i + 1]
            if n in "01234567":
                j = i + 1
                while j < len(literal) and j < i + 4 and literal[j] in "01234567":
                    j += 1
                out.append(chr(int(literal[i + 1:j], 8)))
                i = j
                continue
            out.append(simple.get(n, n))
            i += 2
            continue
        out.append(c)
        i += 1
    return "".join(out)


def extract_string(text: str) -> Optional[str]:
    """`0x40a064 "hello"` → hello (repeats are disabled, so one literal holds the string)."""
    start = text.find('"')
    if start < 0:
        return None
    j = start + 1
    while j < len(text) and text[j] != '"':
        j += 2 if text[j] == "\\" else 1
    return unescape_c_string(text[start + 1:j])
