"""
CodeLens C / C++ tracer — drives gdb over the MI protocol (runs as its own process).

  argv[1]  trace file to write
  stdin    JSON job: {language, source, maxSteps, timeoutSec, watches, breakpoints}
  cwd      contains the compiled program (prog / prog.exe), the source file,
           cl_stdin.txt and cl_out.txt (stdio is redirected there by a constructor
           linked into the binary, so output never mixes with the MI stream)

Strategy
  * A breakpoint on the first instruction of every source line (from the line
    table): one stop per executed line, including every loop condition check.
  * A line entry containing `ret` is a function epilogue; the return value is
    still in the ABI return register there, so the stop becomes a "return" step.
  * Breakpoints on the program's malloc/calloc/realloc/free (and operator
    new/delete) import stubs record heap blocks, so `malloc(5 * sizeof(int))`
    renders as five cells and freed blocks show up as dangling.
  * Speed: each step is ONE pipelined write — `-exec-continue` followed by the
    commands the next snapshot needs (frames, variables, registers) — and all
    values are then read straight from the stopped process's memory, decoded
    with type layouts learned from gdb once per type.
"""
from __future__ import annotations

import json
import os
import re
import struct
import sys
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from gdbmi import GdbSession, MIError, MITimeout, mi_quote
from memory import ProcessMemory

MAX_ITEMS = 120
MAX_STR = 1000
MAX_HEAP_OBJECTS = 300
MAX_TRACE_BYTES = 60_000_000

BUILTINS = {
    "char": ("char", 1, True), "signed char": ("char", 1, True), "unsigned char": ("char", 1, False),
    "bool": ("bool", 1, False), "_Bool": ("bool", 1, False),
    "short": ("int", 2, True), "short int": ("int", 2, True), "unsigned short": ("int", 2, False),
    "short unsigned int": ("int", 2, False), "unsigned short int": ("int", 2, False),
    "int": ("int", 4, True), "signed int": ("int", 4, True), "unsigned int": ("int", 4, False), "unsigned": ("int", 4, False),
    "long long": ("int", 8, True), "long long int": ("int", 8, True), "unsigned long long": ("int", 8, False),
    "long long unsigned int": ("int", 8, False), "unsigned long long int": ("int", 8, False),
    "float": ("float", 4, True), "double": ("float", 8, True),
    "wchar_t": ("char", 2, False), "char16_t": ("char", 2, False), "char32_t": ("char", 4, False),
}
CHAR_KINDS = {"char", "signed char", "unsigned char"}


def norm(t: str) -> str:
    t = re.sub(r"\b(const|volatile|restrict)\b", "", t or "")
    t = re.sub(r"\s*\*\s*", "*", t)
    t = re.sub(r"\s*&\s*", "&", t)
    t = re.sub(r"\s*\[\s*", "[", t)
    return re.sub(r"\s+", " ", t).strip()


def template_arg(t: str) -> str:
    start = t.index("<") + 1
    depth = 0
    for i in range(start, len(t)):
        c = t[i]
        if c == "<":
            depth += 1
        elif c == ">":
            if depth == 0:
                return t[start:i].strip()
            depth -= 1
        elif c == "," and depth == 0:
            return t[start:i].strip()
    return t[start:].strip()


@dataclass
class TInfo:
    kind: str  # int char bool float enum ptr ref fnptr arr struct vec str void unknown
    size: int
    name: str
    signed: bool = True
    target: str = ""  # ptr/ref/arr/vec element type
    count: int = 0
    fields: list = field(default_factory=list)  # (name, offset, type)
    enums: dict = field(default_factory=dict)
    offsets: dict = field(default_factory=dict)  # vec: start/finish; str: p/len
    key: str = ""  # the normalised type string this was resolved from


class StopTracing(Exception):
    pass


SMART_APP_CONTROL_MESSAGE = (
    "Windows Smart App Control blocked the compiled program (error 4551). It blocks many "
    "freshly compiled, unsigned programs. C/C++ tracing on this PC needs Smart App Control "
    "turned off (Windows Security → App & browser control), or run CodeLens on Linux/macOS."
)


class Tracer:
    def __init__(self, job: dict, trace_path: str):
        self.language = job.get("language", "c")
        self.source = job["source"]
        self.base = os.path.basename(self.source)
        self.max_steps = max(10, min(int(job.get("maxSteps", 3000)), 100_000))
        self.timeout = max(2.0, min(float(job.get("timeoutSec", 20)), 120.0))
        self.started = time.monotonic()
        self.deadline = self.started + self.timeout
        self.source_lines = open(self.source, encoding="utf-8", errors="replace").read().splitlines()
        self.watches = [w for w in job.get("watches", []) if isinstance(w, str) and w.strip()][:20]
        self.conditions: dict[int, str] = {}
        for bp in job.get("breakpoints", []):
            cond = (bp.get("condition") or "").strip()
            if cond:
                self.conditions[int(bp["line"])] = cond

        self.out = open(trace_path, "w", encoding="utf-8")
        self.out.write('{"language":' + json.dumps(self.language) + ',"steps":[')
        self.bytes = 0
        self.step_count = 0
        self.last_step: Optional[dict] = None
        self.last_throw_step: Optional[dict] = None
        self.max_depth = 0
        self.calls = 0
        self.end: dict = {"reason": "finished"}

        self.gdb: Optional[GdbSession] = None
        self.mem: Optional[ProcessMemory] = None
        self.ptr_size = 4
        self.line_bps: dict[str, dict] = {}
        self.alloc_bps: dict[str, str] = {}
        self.throw_bp: Optional[str] = None
        self.pending_alloc: Optional[dict] = None
        self.blocks: dict[int, dict] = {}
        self.func_start_line: dict[str, int] = {}
        self.func_starts: list[tuple[int, str]] = []  # (entry pc, display name), sorted
        self.ret_types: dict[str, Optional[str]] = {}
        self.types: dict[str, TInfo] = {}
        self.globals: list[tuple[str, str, int]] = []  # name, type, address

        self.shadow: list[dict] = []  # {id, func, returned, ebp, vars: [(name, type, arg)], line}
        self.frame_counter = 0
        self.frames_meta: dict[str, dict] = {}
        self.var_offsets: dict[tuple[str, str], tuple[str, int]] = {}
        self.ids: dict[str, int] = {}
        self.heap: dict[str, Any] = {}
        self.queue: list = []
        self.stack_arrays: dict[int, str] = {}  # address -> array type, for pointers into stack arrays

    # ─────────────────────────────────────────────────────────────────────
    # helpers
    # ─────────────────────────────────────────────────────────────────────

    def is_user(self, frame: dict) -> bool:
        return os.path.basename(frame.get("file", "") or frame.get("fullname", "")) == self.base

    def evaluate(self, expr: str, frame: Optional[int] = None) -> Optional[str]:
        return self.gdb.evaluate(expr, frame)

    def check_limits(self) -> None:
        if self.step_count >= self.max_steps:
            self.end = {"reason": "step_limit",
                        "message": f"Stopped after {self.max_steps:,} steps (step limit). Raise the limit in Settings or use smaller input."}
            raise StopTracing
        if time.monotonic() > self.deadline:
            self.end = {"reason": "timeout", "message": f"Stopped after {self.timeout:g}s (time limit). Is there an infinite loop?"}
            raise StopTracing
        if self.bytes > MAX_TRACE_BYTES:
            self.end = {"reason": "size_limit", "message": "Stopped: the recorded trace grew too large."}
            raise StopTracing

    @property
    def reg(self) -> dict:
        if self.ptr_size == 8:
            args = ["$rcx", "$rdx"] if os.name == "nt" else ["$rdi", "$rsi"]
            return {"sp": "$rsp", "bp": "$rbp", "ret": "$rax", "ret2": "$rdx", "fret": "$xmm0.v8_double[0]",
                    "fret32": "$xmm0.v4_float[0]", "a0": args[0], "a1": args[1]}
        return {"sp": "$esp", "bp": "$ebp", "ret": "$eax", "ret2": "$edx", "fret": "$st0", "fret32": "$st0", "a0": "", "a1": ""}

    # ─────────────────────────────────────────────────────────────────────
    # setup
    # ─────────────────────────────────────────────────────────────────────

    def start(self) -> None:
        exe = "prog.exe" if os.name == "nt" else "./prog"
        self.gdb = g = GdbSession(["gdb", "--interpreter=mi2", "-nx", "-q", exe], cwd=os.getcwd(), deadline=self.deadline)
        setup = ["-gdb-set confirm off", "-gdb-set width 0", "-gdb-set height 0", "-gdb-set print repeats 0",
                 "-gdb-set print elements 200", "-gdb-set print null-stop on", "-gdb-set print static-members off"]
        if os.name == "nt":
            setup.append("-gdb-set new-console off")
        g.batch(setup + ["-data-evaluate-expression sizeof(void*)"])
        self.ptr_size = int(self.evaluate("sizeof(void*)") or 4)
        for name in ("long", "long int", "unsigned long", "long unsigned int", "size_t"):
            BUILTINS.setdefault(name, ("int", 8 if self.ptr_size == 8 and os.name != "nt" else 4, "unsigned" not in name and name != "size_t"))

        lines = g.command(f"-symbol-list-lines {self.source}").get("lines", [])
        entries = sorted({int(e["pc"], 16): int(e["line"]) for e in lines if int(e["line"]) > 0}.items())
        disas = g.batch([
            f"-data-disassemble -s {pc:#x} -e {(entries[i + 1][0] if i + 1 < len(entries) else pc + 64):#x} -- 0"
            for i, (pc, _) in enumerate(entries)
        ])
        inserts = []
        for (pc, line), (res, _, err) in zip(entries, disas):
            insns = (res or {}).get("asm_insns", [])
            if not insns:
                continue
            func = insns[0].get("func-name", "")
            if func.startswith(("_GLOBAL__", "__static_initialization", "__tcf_", "_sub_I_", "_sub_D_")):
                continue  # compiler-generated static init/teardown attributed to the user's file
            raw_func, func = func, pretty_func(func)
            if insns[0].get("offset") == "0":
                self.func_start_line.setdefault(func, line)  # prologue: frame not built yet
                self.func_starts.append((pc, func))
                continue
            is_ret = any(i.get("inst", "").strip().startswith("ret") for i in insns if i.get("func-name") == raw_func)
            inserts.append((f"-break-insert *{pc:#x}", {"line": line, "ret": is_ret, "func": func}))
        self.func_starts.sort()
        for (res, _, err), (_, info) in zip(g.batch([c for c, _ in inserts]), inserts):
            if res and "bkpt" in res:
                self.line_bps[res["bkpt"]["number"]] = info

        # Break on the program's own import stubs / PLT entries: at their first
        # instruction the stack holds exactly the return address and arguments.
        allocators = {"malloc": "malloc", "calloc": "calloc", "realloc": "realloc", "free": "free"}
        if self.language == "cpp":
            allocators.update({"_Znwj": "malloc", "_Znaj": "malloc", "_Znwm": "malloc", "_Znam": "malloc",
                               "_ZdlPv": "free", "_ZdaPv": "free", "_ZdlPvj": "free", "_ZdlPvm": "free",
                               "_ZdaPvj": "free", "_ZdaPvm": "free", "__cxa_throw": "throw"})
        cast = "unsigned long long"
        names = list(allocators)
        addrs = g.batch([f"-data-evaluate-expression {mi_quote(f'({cast})&{n}')}" for n in names])
        found = [(n, int(r["value"])) for n, (r, _, e) in zip(names, addrs) if r and r.get("value", "").isdigit()]
        for (n, addr), (res, _, err) in zip(found, g.batch([f"-break-insert *{a:#x}" for _, a in found])):
            if res and "bkpt" in res:
                num = res["bkpt"]["number"]
                if allocators[n] == "throw":
                    self.throw_bp = num
                else:
                    self.alloc_bps[num] = allocators[n]

        self.find_globals()

    def find_globals(self) -> None:
        try:
            text = self.gdb.console_command("info variables")
        except MIError:
            return
        names: list[str] = []
        in_file = False
        for raw in text.splitlines():
            line = raw.strip()
            if line.startswith("File "):
                in_file = os.path.basename(line[5:].rstrip(":")) == self.base
                continue
            if line.startswith("Non-debugging"):
                in_file = False
                continue
            if in_file and line.endswith(";") and "(" not in line:
                decl = re.sub(r"\[[^\]]*\]", "", line[:-1])
                m = re.search(r"([A-Za-z_]\w*)\s*$", decl)
                if m:
                    names.append(m.group(1))
        names = list(dict.fromkeys(names))
        if not names:
            return
        res = self.gdb.batch(
            [f"-interpreter-exec console {mi_quote('whatis ' + n)}" for n in names]
            + [f"-data-evaluate-expression {mi_quote(f'(unsigned long long)&{n}')}" for n in names]
        )
        for i, n in enumerate(names):
            t = res[i][1].strip().replace("type = ", "", 1)
            addr = res[len(names) + i][0]
            if t and addr and addr.get("value", "").isdigit():
                self.globals.append((n, t, int(addr["value"])))

    # ─────────────────────────────────────────────────────────────────────
    # the stepping loop
    # ─────────────────────────────────────────────────────────────────────

    def blind_commands(self) -> list[str]:
        r = self.reg
        ev = lambda expr: f"-data-evaluate-expression {mi_quote(expr)}"
        cmds = [
            f"-stack-list-frames 0 {len(self.shadow) + 2}",
            "-stack-list-variables --thread 1 --frame 0 --simple-values",
            ev(f"(unsigned long long){r['bp']}"),
            ev(f"(unsigned long long){r['sp']}"),
            ev(f"(unsigned long long){r['ret']}"),
            ev(f"(unsigned long long){r['ret2']}"),
            ev(r["fret"]),
        ]
        if self.ptr_size == 8:
            cmds += [ev(f"(unsigned long long){r['a0']}"), ev(f"(unsigned long long){r['a1']}"), ev(r["fret32"])]
        cmds += [f"-data-evaluate-expression --thread 1 --frame 0 {mi_quote(w)}" for w in self.watches]
        cmds += [f"-data-evaluate-expression --thread 1 --frame 0 {mi_quote(f'({c}) != 0')}" for c in self.conditions.values()]
        return cmds

    def resume(self, first: bool) -> tuple[dict, dict]:
        """Run to the next stop and gather the snapshot inputs in one round trip."""
        cmds = ["-exec-run" if first else "-exec-continue"] + self.blind_commands()
        for attempt in range(2):
            results = self.gdb.batch(cmds, timeout=max(1.0, self.deadline - time.monotonic()))
            err = results[0][2]
            if err and "4551" in err and first and attempt == 0:
                time.sleep(1.0)  # a reputation lookup can be in flight on the very first launch
                continue
            if err:
                if "4551" in err:
                    raise MIError(SMART_APP_CONTROL_MESSAGE)
                raise MIError(err)
            break
        stop = self.gdb.wait_stopped(self.deadline)
        r = results[1:]
        get = lambda i: (r[i][0] or {}) if i < len(r) else {}
        val = lambda i: get(i).get("value")
        snap = {
            "frames": get(0).get("stack", []),
            "vars": get(1).get("variables", []),
            "bp": val(2), "sp": val(3), "ret": val(4), "ret2": val(5), "fret": val(6),
        }
        base = 7
        if self.ptr_size == 8:
            snap.update({"a0": val(7), "a1": val(8), "fret32": val(9)})
            base = 10
        snap["watches"] = [(val(base + i), r[base + i][2] if base + i < len(r) else "unavailable")
                           for i in range(len(self.watches))]
        base += len(self.watches)
        snap["conditions"] = {line: val(base + i) for i, line in enumerate(self.conditions)}
        return stop, snap

    def run(self) -> None:
        first = True
        while True:
            stop, snap = self.resume(first)
            if first:
                pid = self.gdb.pid
                self.mem = ProcessMemory(pid) if pid else None
                first = False
            if self.mem:
                self.mem.new_step()
            reason = stop.get("reason", "")
            if reason in ("exited-normally", "exited"):
                self.on_exit(int(stop.get("exit-code", "0"), 8) if reason == "exited" else 0)
                return
            if reason == "signal-received":
                self.on_signal(stop, snap)
                return
            if reason != "breakpoint-hit":
                continue
            num = stop.get("bkptno", "")
            try:
                if num in self.line_bps:
                    self.on_line(self.line_bps[num], snap)
                elif num in self.alloc_bps:
                    self.on_alloc(self.alloc_bps[num], snap)
                elif self.pending_alloc and num == self.pending_alloc.get("bp"):
                    self.on_alloc_return(snap)
                elif num == self.throw_bp:
                    self.on_throw(snap)
            except MIError as e:
                # a failed debugger query only loses detail for this stop
                if os.environ.get("CODELENS_DEBUG"):
                    print("MIError at stop:", e, file=sys.stderr)
                continue

    # ─────────────────────────────────────────────────────────────────────
    # frames
    # ─────────────────────────────────────────────────────────────────────

    def func_at(self, pc: int) -> Optional[str]:
        import bisect
        i = bisect.bisect_right(self.func_starts, (pc, "￿")) - 1
        return self.func_starts[i][1] if i >= 0 else None

    def user_frames(self, snap: dict) -> list[dict]:
        frames = snap["frames"]
        if len(frames) >= len(self.shadow) + 3 and all(self.is_user(f) for f in frames[len(self.shadow):]):
            frames = self.gdb.command("-stack-list-frames 0 10000").get("stack", [])
        user = []
        for f in frames:
            if not self.is_user(f):
                continue
            # gdb's own frame names are unreliable (e.g. MinGW reports `_fu0___ZSt4cout`
            # for main after a call into libstdc++); name frames by their code address
            name = self.func_at(int(f.get("addr", "0"), 16)) if f.get("addr") else None
            user.append(dict(f, func=name or pretty_func(f.get("func", "?"))))
        return list(reversed(user))

    def reconcile(self, frames: list[dict], snap: dict) -> None:
        keep = 0
        while keep < len(self.shadow) and keep < len(frames):
            sf = self.shadow[keep]
            if sf["func"] != frames[keep]["func"] or sf["returned"]:
                break
            keep += 1
        for sf in self.shadow[keep:]:
            meta = self.frames_meta.get(sf["id"])
            if meta is not None and "retStep" not in meta:
                meta["retStep"] = self.step_count
                meta["unwound"] = True
        del self.shadow[keep:]
        for i in range(keep, len(frames)):
            f = frames[i]
            func = f["func"]
            self.frame_counter += 1
            fid = f"f{self.frame_counter}"
            level = int(f["level"])
            ebp = snap.get("bp") if level == 0 else self.evaluate(f"(unsigned long long){self.reg['bp']}", level)
            sf = {"id": fid, "func": func, "returned": False, "ebp": self.parse_addr(ebp), "vars": [], "level": level}
            self.shadow.append(sf)
            caller = self.shadow[i - 1]["id"] if i > 0 else ("global" if self.globals else None)
            self.frames_meta[fid] = {
                "name": func, "fn": func.split("::")[-1], "args": [],
                "defLine": self.func_start_line.get(func, int(f.get("line", 1))),
                "callStep": self.step_count, "caller": caller, "kind": "function",
            }
            self.calls += 1

    @staticmethod
    def parse_addr(text: Optional[str]) -> int:
        if not text:
            return 0
        m = re.search(r"0x[0-9a-fA-F]+", text)
        if m:
            return int(m.group(0), 16)
        return int(text) if text.lstrip("-").isdigit() else 0

    def refresh_top_vars(self, sf: dict, variables: list[dict], level: int) -> None:
        """Remember the top frame's variables (names, types) and their addresses."""
        vars_ = []
        missing = []
        for v in variables:
            name, vtype = v.get("name", ""), v.get("type", "")
            if not name or any(name == n for n, _, _ in vars_):
                continue
            vars_.append((name, vtype, bool(v.get("arg"))))
            key = (sf["func"], name)
            if key not in self.var_offsets:
                missing.append(name)
        if missing:
            res = self.gdb.batch([
                f"-data-evaluate-expression --thread 1 --frame {level} {mi_quote(f'(unsigned long long)&({n})')}" for n in missing
            ])
            for n, (r, _, err) in zip(missing, res):
                addr = int(r["value"]) if r and r.get("value", "").isdigit() else 0
                off = addr - sf["ebp"]
                # frame-relative unless it's static storage far away from the frame
                self.var_offsets[(sf["func"], n)] = ("rel", off) if addr and abs(off) < 1 << 20 else ("abs", addr)
        sf["vars"] = vars_

    def var_address(self, sf: dict, name: str) -> int:
        mode, value = self.var_offsets.get((sf["func"], name), ("abs", 0))
        return sf["ebp"] + value if mode == "rel" else value

    # ─────────────────────────────────────────────────────────────────────
    # events
    # ─────────────────────────────────────────────────────────────────────

    def on_line(self, bp: dict, snap: dict) -> None:
        frames = self.user_frames(snap)
        if not frames:
            return
        before = self.frame_counter
        self.reconcile(frames, snap)
        top = self.shadow[-1]
        if int(frames[-1]["level"]) == 0:
            self.refresh_top_vars(top, snap["vars"], 0)
        top["line"] = bp["line"]
        is_new = self.frame_counter > before
        ev = "call" if is_new else "line"
        ret = None
        if is_new:
            self.fill_args(top)
            if bp["ret"]:  # a one-line function: show the push before the return
                self.record("call", frames, snap, line_override=bp["line"])
        if bp["ret"]:
            ev = "return"
            ret = self.return_value(top["func"], snap)
        self.record(ev, frames, snap, ret=ret, line_override=bp["line"])
        if bp["ret"]:
            top["returned"] = True
            meta = self.frames_meta[top["id"]]
            meta["retStep"] = self.step_count - 1
            decoded = self.last_step["stack"][-1].get("ret") if self.last_step else None
            meta["ret"] = self.short_value(decoded) if decoded else "void"

    def fill_args(self, sf: dict) -> None:
        meta = self.frames_meta[sf["id"]]
        for name, vtype, is_arg in sf["vars"]:
            if not is_arg and name != "this":
                continue
            value = self.decode(self.var_address(sf, name), vtype, f"{sf['id']}:{name}")
            meta["args"].append([name, self.short_value(value)])

    def return_value(self, func: str, snap: dict) -> Optional[dict]:
        if func not in self.ret_types:
            try:
                text = self.gdb.console_command(f"whatis {func}")
            except MIError:
                text = ""
            m = re.match(r"\s*type = (.*?)\s*\((.*)\)\s*$", text.strip())
            self.ret_types[func] = m.group(1).strip() if m else None
        rtype = self.ret_types[func]
        if not rtype or norm(rtype) == "void":
            return {"k": "prim", "type": "void", "r": "void"}
        t = self.resolve(rtype)
        if t.kind == "float":
            text = snap.get("fret32") if (t.size == 4 and self.ptr_size == 8) else snap.get("fret")
            try:
                f = float(text)
                return {"k": "float", "v": f, "r": self.float_repr(f, t.size)}
            except (TypeError, ValueError):
                return None
        if t.kind in ("int", "char", "bool", "enum", "ptr"):
            raw = int(snap.get("ret") or 0) | (int(snap.get("ret2") or 0) << 32 if t.size == 8 and self.ptr_size == 4 else 0)
            data = (raw & ((1 << (8 * t.size)) - 1)).to_bytes(t.size, "little")
            return self.decode_bytes(data, t, f"ret{self.step_count}")
        return None

    def on_alloc(self, kind: str, snap: dict) -> None:
        sp = self.parse_addr(snap.get("sp"))
        if not self.mem or not sp:
            return
        ps = self.ptr_size
        ret_bytes = self.mem.read(sp, ps)
        if ret_bytes is None:
            return
        ret_addr = int.from_bytes(ret_bytes, "little")
        if self.pending_alloc and self.pending_alloc["ret"] == ret_addr:
            return
        frames = snap["frames"]
        if not any(self.is_user(f) for f in frames[1:4]):
            return  # the C runtime allocating for itself

        def arg(n: int) -> int:
            if ps == 8:
                return int(snap.get(f"a{n}") or 0)
            data = self.mem.read(sp + 4 + 4 * n, 4)
            return int.from_bytes(data, "little") if data else 0

        if kind == "free":
            ptr = arg(0)
            if ptr in self.blocks:
                self.blocks[ptr]["freed"] = True
            return
        if kind == "malloc":
            size, old = arg(0), None
        elif kind == "calloc":
            size, old = arg(0) * arg(1), None
        else:
            old, size = arg(0), arg(1)
        try:
            bp = self.gdb.command(f"-break-insert -t *{ret_addr:#x}").get("bkpt", {})
        except MIError:
            return
        self.pending_alloc = {"ret": ret_addr, "size": size, "old": old, "bp": bp.get("number")}

    def on_alloc_return(self, snap: dict) -> None:
        p = self.pending_alloc
        self.pending_alloc = None
        addr = int(snap.get("ret") or 0) & ((1 << (8 * self.ptr_size)) - 1)
        if p and p.get("old") and p["old"] in self.blocks and p["old"] != addr:
            self.blocks[p["old"]]["freed"] = True
        if addr and p:
            self.blocks[addr] = {"size": p["size"], "freed": False}

    def on_throw(self, snap: dict) -> None:
        name = "exception"
        sp = self.parse_addr(snap.get("sp"))
        if self.mem and sp:
            ps = self.ptr_size
            if ps == 4:
                tinfo_bytes = self.mem.read(sp + 8, 4)
                tinfo = int.from_bytes(tinfo_bytes, "little") if tinfo_bytes else 0
            else:
                tinfo = int(snap.get("a1") or 0)
            name_ptr = self.mem.read(tinfo + ps, ps) if tinfo else None
            if name_ptr:
                raw = self.mem.cstring(int.from_bytes(name_ptr, "little"), 200)
                name = demangle(raw.decode("latin-1")) if raw else name
        frames = self.user_frames(snap)
        if not frames:
            return
        self.reconcile(frames, snap)
        self.record("exception", frames, snap, exc={"type": name, "msg": ""})
        self.last_throw_step = self.last_step

    def on_signal(self, stop: dict, snap: dict) -> None:
        sig = stop.get("signal-name", "SIGNAL")
        meaning = {
            "SIGSEGV": "Segmentation fault — invalid memory access (NULL or dangling pointer, out-of-bounds index, or stack overflow)",
            "SIGFPE": "Arithmetic error — integer division by zero",
            "SIGABRT": "Program aborted",
            "SIGILL": "Illegal instruction",
        }.get(sig, stop.get("signal-meaning", sig))
        frames = self.user_frames(snap)
        if frames:
            try:
                self.reconcile(frames, snap)
                if int(frames[-1]["level"]) == 0:
                    self.refresh_top_vars(self.shadow[-1], snap["vars"], 0)
                self.record("uncaught", frames, snap, exc={"type": sig, "msg": meaning})
            except StopTracing:
                pass
        trace = "\n".join(f"  in {f['func']} (line {f.get('line', '?')})" for f in reversed(frames))
        self.end = {"reason": "exception", "message": f"{sig}: {meaning}", "traceback": f"{sig}: {meaning}\n{trace}",
                    "line": int(frames[-1]["line"]) if frames else None}

    def on_exit(self, code: int) -> None:
        output = self.read_output()
        if self.last_throw_step is not None and "terminate called" in output:
            m = re.search(r"instance of '([^']+)'(?:\s*what\(\):\s*([^\n]*))?", output)
            etype = m.group(1) if m else "exception"
            msg = (m.group(2) or "").strip() if m else ""
            final = dict(self.last_throw_step, ev="uncaught", exc={"type": etype, "msg": msg}, out=self.output_len())
            self.emit(final)
            self.end = {"reason": "exception", "message": f"Uncaught {etype}" + (f": {msg}" if msg else ""),
                        "traceback": output.strip(), "line": final["line"]}
            return
        if self.last_step is not None:
            final = dict(self.last_step, ev="finish", out=self.output_len())
            final.pop("exc", None)
            final.pop("bp", None)
            self.emit(final)
        if code != 0:
            self.end = {"reason": "exit", "message": f"Program exited with code {code}", "exitCode": code}

    # ─────────────────────────────────────────────────────────────────────
    # snapshot
    # ─────────────────────────────────────────────────────────────────────

    def read_output(self) -> str:
        try:
            with open("cl_out.txt", "rb") as f:
                return f.read().decode("utf-8", "replace")
        except OSError:
            return ""

    def output_len(self) -> int:
        try:
            return os.path.getsize("cl_out.txt")
        except OSError:
            return 0

    def mentioned_before(self, func: str, name: str, line: int) -> bool:
        """Hide locals until execution has passed the line that first mentions them."""
        start = self.func_start_line.get(func, 1)
        pattern = re.compile(rf"\b{re.escape(name)}\b")
        for ln in range(start, min(line - 1, len(self.source_lines)) + 1):
            if pattern.search(self.source_lines[ln - 1]):
                return True
        return False

    def record(self, ev: str, frames: list[dict], snap: dict, ret: Optional[dict] = None,
               exc: Optional[dict] = None, line_override: Optional[int] = None) -> None:
        self.check_limits()
        stack = []
        if self.globals:
            stack.append({"id": "global", "line": 1,
                          "vars": [[n, self.decode(addr, t, f"g:{n}")] for n, t, addr in self.globals]})
        # register stack arrays first so pointers into them can link to the same object
        self.stack_arrays = {}
        for i, f in enumerate(frames):
            sf = self.shadow[i]
            for name, vtype, _ in sf["vars"]:
                t = self.resolve(vtype)
                if t.kind == "arr":
                    self.stack_arrays[self.var_address(sf, name)] = vtype
        for i, f in enumerate(frames):
            sf = self.shadow[i]
            line = int(f.get("line", 1))
            vars_ = []
            for name, vtype, is_arg in sf["vars"]:
                if not is_arg and name != "this" and not self.mentioned_before(sf["func"], name, line):
                    continue
                vars_.append([name, self.decode(self.var_address(sf, name), vtype, f"{sf['id']}:{name}")])
            stack.append({"id": sf["id"], "line": line, "vars": vars_})
        if not stack:
            return
        if line_override is not None:
            stack[-1]["line"] = line_override
        if ev == "return":
            stack[-1]["ret"] = ret if ret is not None else {"k": "prim", "type": "?", "r": "?"}
        self.max_depth = max(self.max_depth, len(stack))
        step: dict = {"line": stack[-1]["line"], "ev": ev, "stack": stack}
        if self.watches:
            step["w"] = [{"val": self.scalar_text(v)} if v is not None else {"err": err or "cannot evaluate here"}
                         for v, err in snap["watches"]]
        cond = self.conditions.get(step["line"])
        if cond is not None and ev == "line" and snap["conditions"].get(step["line"]) in ("1", "true"):
            step["bp"] = True
        step["heap"] = self.drain_heap()
        step["out"] = self.output_len()
        if exc:
            step["exc"] = exc
        self.emit(step)

    def emit(self, step: dict) -> None:
        data = json.dumps(step, separators=(",", ":"), allow_nan=False)
        self.out.write(("," if self.step_count else "") + data)
        self.bytes += len(data) + 1
        self.step_count += 1
        self.last_step = step

    # ─────────────────────────────────────────────────────────────────────
    # types
    # ─────────────────────────────────────────────────────────────────────

    def resolve(self, tstr: str) -> TInfo:
        t = norm(tstr)
        if t in self.types:
            return self.types[t]
        info = self._resolve(t)
        info.key = t
        self.types[t] = info
        return info

    def _resolve(self, t: str) -> TInfo:
        ps = self.ptr_size
        if not t or t == "void":
            return TInfo("void", 0, "void")
        if t.endswith("&") or t.endswith("&&"):
            return TInfo("ref", ps, t, target=t.rstrip("&").strip())
        if "(*)" in t:
            return TInfo("fnptr", ps, t)
        if t.endswith("*"):
            return TInfo("ptr", ps, t, target=t[:-1].strip())
        m = re.match(r"^(.*?)\[(\d+)\]((?:\[\d+\])*)$", t)
        if m:
            elem = (m.group(1) + m.group(3)).strip()
            n = int(m.group(2))
            return TInfo("arr", self.resolve(elem).size * n, t, target=elem, count=n)
        if t in BUILTINS:
            kind, size, signed = BUILTINS[t]
            return TInfo(kind, size, t, signed=signed)
        if "basic_string<char" in t or t in ("std::string", "std::__cxx11::string", "string"):
            return self.resolve_string(t)
        if t.startswith("std::vector<"):
            return self.resolve_vector(t)

        # Inside a constructor, C++ name lookup makes `Node` mean the constructor
        # function; `struct Node` always names the type (classes included).
        plain = re.fullmatch(r"[A-Za-z_][\w:]*", t)
        if plain and self.language == "cpp":
            variants = [f"::{t}", f"struct {t}", f"class {t}", t]
        elif plain:
            variants = [f"struct {t}", t]
        else:
            variants = [t]
        res = self.gdb.batch([cmd for v in variants for cmd in (
            f"-interpreter-exec console {mi_quote('ptype ' + v)}",
            f"-data-evaluate-expression {mi_quote(f'sizeof({v})')}",
        )])
        for i in range(len(variants)):
            if res[2 * i][2] is None and res[2 * i + 1][2] is None:
                res = res[2 * i:2 * i + 2]
                break
        text = res[0][1]
        size_val = (res[1][0] or {}).get("value", "0")
        size = int(size_val) if size_val.isdigit() else 0
        head = text.strip().split("\n", 1)[0].replace("type = ", "", 1).strip()
        if head.startswith("enum"):
            enums = {}
            body = text[text.find("{") + 1: text.rfind("}")]
            value = 0
            for part in body.split(","):
                part = part.strip()
                if not part:
                    continue
                if "=" in part:
                    name, _, v = part.partition("=")
                    try:
                        value = int(v.strip(), 0)
                    except ValueError:
                        pass
                    part = name.strip()
                enums[value] = part
                value += 1
            return TInfo("enum", size or 4, t, enums=enums)
        if re.match(r"^(struct|class|union)\b", head) and "{" in text:
            return self.resolve_struct(t, head, text, size)
        base = norm(head)
        if base in BUILTINS or base.endswith("*") or re.search(r"\[\d+\]$", base):
            info = self.resolve(base)
            return TInfo(info.kind, info.size, t, signed=info.signed, target=info.target, count=info.count,
                         fields=info.fields, enums=info.enums, offsets=info.offsets)
        return TInfo("unknown", size, t)

    def resolve_struct(self, t: str, head: str, text: str, size: int) -> TInfo:
        body = text[text.find("{") + 1: text.rfind("}")]
        names: list[tuple[str, str]] = []
        for raw in body.splitlines():
            line = raw.strip()
            if not line.endswith(";") or line.startswith(("static ", "typedef ", "virtual ", "using ", "friend ")):
                continue
            decl = re.sub(r"\s*:\s*\d+;$", ";", line)[:-1]
            if "(" in decl and "(*" not in decl:
                continue  # a method
            m = re.match(r"^(.*?)\(\*\s*([A-Za-z_]\w*)\)(.*)$", decl)
            if m:
                names.append((m.group(2), f"{m.group(1)}(*){m.group(3)}"))
                continue
            m = re.match(r"^(.*?)([A-Za-z_]\w*)((?:\[\d*\])*)$", decl)
            if m and m.group(1).strip():
                names.append((m.group(2), (m.group(1).strip() + m.group(3)).strip()))
        bases = []
        colon = re.search(r"\)?\s*:\s*(.+?)\s*\{", head + " {" if "{" not in head else head)
        if colon and self.language == "cpp":
            for part in colon.group(1).split(","):
                bases.append(part.replace("public", "").replace("private", "").replace("protected", "").replace("virtual", "").strip())
        tt = f"::{t}" if self.language == "cpp" and re.fullmatch(r"[A-Za-z_][\w:]*", t) else t
        cmds = [f"-data-evaluate-expression {mi_quote(f'(unsigned long)&(({tt}*)0)->{n}')}" for n, _ in names]
        cmds += [f"-data-evaluate-expression {mi_quote(f'(unsigned long)(::{b}*)({tt}*)4096 - 4096')}" for b in bases]
        res = self.gdb.batch(cmds)
        fields = []
        for i, b in enumerate(bases):
            r = res[len(names) + i][0]
            off = int(r["value"]) if r and r.get("value", "").lstrip("-").isdigit() else 0
            for fname, foff, ftype in self.resolve(b).fields:
                fields.append((fname, off + foff, ftype))
        for (n, ftype), (r, _, err) in zip(names, res[:len(names)]):
            if n.startswith("_vptr") or not r or not r.get("value", "").isdigit():
                continue
            fields.append((n, int(r["value"]), ftype))
        label = re.sub(r"^(struct|class|union) ", "", t) if self.language == "cpp" else t
        return TInfo("struct", size, label, fields=fields)

    def resolve_string(self, t: str) -> TInfo:
        res = self.gdb.batch([
            f"-data-evaluate-expression {mi_quote(f'(unsigned long)&(({t}*)0)->_M_dataplus._M_p')}",
            f"-data-evaluate-expression {mi_quote(f'(unsigned long)&(({t}*)0)->_M_string_length')}",
            f"-data-evaluate-expression {mi_quote(f'sizeof({t})')}",
        ])
        off = lambda i: int(res[i][0]["value"]) if res[i][0] and res[i][0].get("value", "").isdigit() else None
        return TInfo("str", off(2) or self.ptr_size, "string", offsets={"p": off(0) or 0, "len": off(1)})

    def resolve_vector(self, t: str) -> TInfo:
        elem = template_arg(t)
        res = self.gdb.batch([
            f"-data-evaluate-expression {mi_quote(f'(unsigned long)&(({t}*)0)->_M_impl._M_start')}",
            f"-data-evaluate-expression {mi_quote(f'(unsigned long)&(({t}*)0)->_M_impl._M_finish')}",
            f"-data-evaluate-expression {mi_quote(f'sizeof({t})')}",
        ])
        off = lambda i: int(res[i][0]["value"]) if res[i][0] and res[i][0].get("value", "").isdigit() else 0
        short_elem = self.resolve(elem).name
        return TInfo("vec", off(2) or 3 * self.ptr_size, f"vector<{short_elem}>", target=elem,
                     offsets={"start": off(0), "finish": off(1) or self.ptr_size})

    # ─────────────────────────────────────────────────────────────────────
    # values
    # ─────────────────────────────────────────────────────────────────────

    def obj_id(self, key: str) -> int:
        if key not in self.ids:
            self.ids[key] = len(self.ids) + 1
        return self.ids[key]

    def ref(self, key: str, builder: Callable[[], dict]) -> dict:
        oid = self.obj_id(key)
        k = str(oid)
        if k not in self.heap:
            self.heap[k] = None
            self.queue.append((k, builder))
        return {"k": "ref", "id": oid}

    def drain_heap(self) -> dict:
        i = 0
        while i < len(self.queue):
            k, builder = self.queue[i]
            i += 1
            if len(self.heap) > MAX_HEAP_OBJECTS:
                self.heap[k] = {"kind": "other", "type": "memory", "repr": "(heap display limit reached)"}
                continue
            try:
                self.heap[k] = builder()
            except (MITimeout, StopTracing):
                raise
            except Exception as e:  # a rendering problem must not stop the trace
                self.heap[k] = {"kind": "other", "type": "memory", "repr": f"<unrenderable: {type(e).__name__}>"}
        heap, self.heap, self.queue = self.heap, {}, []
        return heap

    @staticmethod
    def float_repr(f: float, size: int) -> str:
        if f != f:
            return "nan"
        if f in (float("inf"), float("-inf")):
            return "inf" if f > 0 else "-inf"
        text = f"{f:.7g}" if size == 4 else repr(f)
        return text

    @staticmethod
    def char_repr(code: int) -> str:
        escapes = {0: "\\0", 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r", 39: "\\'", 92: "\\\\"}
        if code in escapes:
            return f"'{escapes[code]}'"
        if 32 <= code < 127:
            return f"'{chr(code)}'"
        return f"'\\x{code & 0xFF:02x}'"

    def invalid(self, addr: int, t: TInfo) -> dict:
        return {"k": "prim", "type": t.name, "r": f"⚠ unreadable ({addr:#x})"}

    def decode(self, addr: int, tstr: str, key: str) -> dict:
        t = self.resolve(tstr)
        if t.kind in ("arr", "struct", "vec"):
            return self.decode_aggregate(addr, t, key)
        if t.kind == "str":
            return self.decode_string_object(addr, t)
        data = self.mem.read(addr, t.size) if self.mem and t.size else None
        if data is None:
            return self.invalid(addr, t) if t.size else {"k": "prim", "type": t.name, "r": "?"}
        return self.decode_bytes(data, t, key)

    def decode_bytes(self, data: bytes, t: TInfo, key: str) -> dict:
        if t.kind in ("int", "enum"):
            n = int.from_bytes(data, "little", signed=t.signed)
            if t.kind == "enum":
                return {"k": "prim", "type": t.name, "r": t.enums.get(n, str(n))}
            return {"k": "int", "v": n if abs(n) < 2 ** 53 else str(n)}
        if t.kind == "char":
            n = int.from_bytes(data, "little", signed=False)
            return {"k": "prim", "type": "char", "r": self.char_repr(n)}
        if t.kind == "bool":
            return {"k": "bool", "v": data != b"\0" * len(data)}
        if t.kind == "float":
            f = struct.unpack("<f" if t.size == 4 else "<d", data)[0]
            return {"k": "float", "v": f if f == f and abs(f) != float("inf") else None, "r": self.float_repr(f, t.size)}
        if t.kind in ("ptr", "ref"):
            p = int.from_bytes(data, "little")
            if t.kind == "ref":
                return self.decode(p, t.target, key) if p else {"k": "none"}
            return self.decode_pointer(p, t.target, key)
        if t.kind == "fnptr":
            p = int.from_bytes(data, "little")
            return {"k": "none"} if p == 0 else {"k": "prim", "type": "function pointer", "r": f"ƒ {p:#x}"}
        return {"k": "prim", "type": t.name, "r": t.name}

    def decode_string_object(self, addr: int, t: TInfo) -> dict:
        if not self.mem:
            return {"k": "prim", "type": "string", "r": "?"}
        pdata = self.mem.read(addr + t.offsets.get("p", 0), self.ptr_size)
        if pdata is None:
            return self.invalid(addr, t)
        p = int.from_bytes(pdata, "little")
        length = None
        if t.offsets.get("len") is not None:
            ldata = self.mem.read(addr + t.offsets["len"], self.ptr_size)
            length = int.from_bytes(ldata, "little") if ldata else None
        if length is not None and 0 <= length <= 100_000:
            raw = self.mem.read(p, min(length, MAX_STR)) if length else b""
        else:
            raw = self.mem.cstring(p, MAX_STR)
        if raw is None:
            return self.invalid(p, t)
        text = raw.decode("utf-8", "replace")
        return {"k": "str", "v": text, "cut": length} if length and length > MAX_STR else {"k": "str", "v": text}

    def decode_aggregate(self, addr: int, t: TInfo, key: str) -> dict:
        if t.kind == "arr":
            elem = self.resolve(t.target)
            if elem.kind == "char" and elem.size == 1 and self.mem:
                raw = self.mem.read(addr, t.count)
                if raw is not None:
                    return {"k": "str", "v": raw.split(b"\0", 1)[0].decode("utf-8", "replace")}
            return self.ref(f"arr:{addr:#x}:{t.target}", lambda: self.array_obj(addr, elem, min(t.count, MAX_ITEMS), t.count, t.name))
        if t.kind == "struct":
            return self.ref(f"obj:{addr:#x}:{t.name}", lambda: self.struct_obj(addr, t))
        if t.kind == "vec":
            return self.ref(f"vec:{addr:#x}", lambda: self.vector_obj(addr, t))
        return {"k": "prim", "type": t.name, "r": "?"}

    def array_obj(self, addr: int, elem: TInfo, n: int, total: int, label: str) -> dict:
        items = []
        size = max(1, elem.size)
        for i in range(n):
            items.append(self.decode(addr + i * size, elem.key or elem.name, f"{addr:#x}[{i}]"))
        return {"kind": "list", "type": label, "items": items, "more": max(0, total - n)}

    def struct_obj(self, addr: int, t: TInfo) -> dict:
        if self.mem and self.mem.read(addr, max(1, t.size)) is None:
            return {"kind": "other", "type": t.name, "repr": f"⚠ cannot read memory at {addr:#x} (invalid pointer)"}
        fields = [[name, self.decode(addr + off, ftype, f"{addr:#x}.{name}")] for name, off, ftype in t.fields]
        return {"kind": "instance", "type": t.name, "fields": fields}

    def vector_obj(self, addr: int, t: TInfo) -> dict:
        ps = self.ptr_size
        start_b = self.mem.read(addr + t.offsets["start"], ps) if self.mem else None
        finish_b = self.mem.read(addr + t.offsets["finish"], ps) if self.mem else None
        elem = self.resolve(t.target)
        if start_b is None or finish_b is None or elem.size <= 0:
            return {"kind": "other", "type": t.name, "repr": "<unreadable vector>"}
        start, finish = int.from_bytes(start_b, "little"), int.from_bytes(finish_b, "little")
        count = max(0, (finish - start) // elem.size) if start and finish >= start else 0
        obj = self.array_obj(start, elem, min(count, MAX_ITEMS), count, t.name)
        return obj

    def block_for(self, addr: int) -> Optional[int]:
        if addr in self.blocks:
            return addr
        for start, b in self.blocks.items():
            if start <= addr < start + max(1, b["size"]):
                return start
        return None

    def decode_pointer(self, p: int, target: str, key: str) -> dict:
        if p == 0:
            return {"k": "none"}
        t = self.resolve(target)
        if t.kind == "char" and t.size == 1:
            raw = self.mem.cstring(p, MAX_STR) if self.mem else None
            if raw is None:
                return {"k": "prim", "type": "char*", "r": f"⚠ invalid pointer {p:#x}"}
            return {"k": "str", "v": raw.decode("utf-8", "replace")}

        start = self.block_for(p)
        if start is not None:
            block = self.blocks[start]
            if block["freed"]:
                size = block["size"]
                return self.ref(f"freed:{start:#x}", lambda: {
                    "kind": "other", "type": "freed memory",
                    "repr": f"⚠ dangling pointer: this {size}-byte block was freed"})
            if t.kind == "void" or t.size <= 0:
                return {"k": "prim", "type": "void*", "r": f"{p:#x} (heap block, {block['size']} bytes)"}
            count = max(1, block["size"] // t.size)
            if count == 1 and t.kind == "struct":
                return self.decode_aggregate(start, t, key)
            arr = TInfo("arr", t.size * count, f"{t.name}[{count}]", target=target, count=count)
            return self.decode_aggregate(start, arr, key)

        if p in self.stack_arrays:
            return self.decode_aggregate(p, self.resolve(self.stack_arrays[p]), key)
        if t.kind == "struct":
            return self.decode_aggregate(p, t, key)
        if t.kind == "void":
            return {"k": "prim", "type": "void*", "r": f"{p:#x}"}
        if self.mem and self.mem.read(p, max(1, t.size)) is None:
            return {"k": "prim", "type": f"{t.name}*", "r": f"⚠ invalid pointer {p:#x}"}
        single = TInfo("arr", t.size, t.name, target=target, count=1)
        return self.decode_aggregate(p, single, key)

    def scalar_text(self, text: str) -> dict:
        s = text.strip()
        if s in ("true", "false"):
            return {"k": "bool", "v": s == "true"}
        if re.fullmatch(r"-?\d+", s):
            n = int(s)
            return {"k": "int", "v": n if abs(n) < 2 ** 53 else s}
        if re.fullmatch(r"-?\d+ '.*'", s):
            return {"k": "prim", "type": "char", "r": s.split(" ", 1)[1]}
        try:
            f = float(s)
            return {"k": "float", "v": f, "r": s}
        except ValueError:
            return {"k": "prim", "type": "value", "r": s if len(s) <= 80 else s[:79] + "…"}

    def short_value(self, value: Optional[dict]) -> str:
        if not value:
            return "?"
        k = value.get("k")
        if k == "int":
            return str(value["v"])
        if k == "float":
            return value["r"]
        if k == "str":
            text = json.dumps(value["v"], ensure_ascii=False)
            return text if len(text) <= 40 else text[:39] + "…"
        if k == "none":
            return "NULL" if self.language == "c" else "nullptr"
        if k == "bool":
            return "true" if value["v"] else "false"
        if k == "prim":
            return value["r"]
        return f"#{value.get('id')}"

    # ─────────────────────────────────────────────────────────────────────

    def finish(self) -> None:
        output = self.read_output()
        raw = output.encode("utf-8")
        fix = None
        if any(b >= 0x80 for b in raw):
            fix = [0] * (len(raw) + 1)
            chars = 0
            for i, b in enumerate(raw):
                fix[i] = chars
                if (b & 0xC0) != 0x80:
                    chars += 2 if b >= 0xF0 else 1
            fix[len(raw)] = chars
        tail = {
            "frames": {**({"global": {"name": "Global variables", "fn": "<globals>", "args": [], "defLine": 1,
                                       "callStep": 0, "caller": None, "kind": "module"}} if self.globals else {}),
                       **self.frames_meta},
            "stdout": output,
            "stderrRanges": [],
            "end": self.end,
            "watches": self.watches,
            "stats": {"steps": self.step_count, "durationMs": round((time.monotonic() - self.started) * 1000, 1),
                      "maxDepth": self.max_depth, "calls": self.calls},
            "compileError": None,
        }
        self.out.write("]," + json.dumps(tail, separators=(",", ":"), allow_nan=False)[1:])
        self.out.close()
        if fix is not None:
            path = self.out.name
            with open(path, encoding="utf-8") as f:
                text = f.read()
            text = re.sub(r'"out":(\d+)', lambda m: f'"out":{fix[min(int(m.group(1)), len(fix) - 1)]}', text)
            with open(path, "w", encoding="utf-8") as f:
                f.write(text)


def pretty_func(name: str) -> str:
    """`Dog::sound[abi:cxx11]() const` → `Dog::sound`."""
    name = re.sub(r"\[abi:\w+\]", "", name or "")
    depth = 0
    for i, c in enumerate(name):
        if c == "<":
            depth += 1
        elif c == ">":
            depth -= 1
        elif c == "(" and depth == 0 and i > 0 and not name.startswith("operator()", max(0, i - 8)):
            return name[:i].strip()
    return name.strip()


def demangle(name: str) -> str:
    if not name:
        return ""
    std = name.startswith("St")
    body = name[2:] if std else name
    if body.startswith("N"):
        body = body[1:].rstrip("E")
    parts = []
    i = 0
    while i < len(body):
        m = re.match(r"(\d+)", body[i:])
        if not m:
            break
        n = int(m.group(1))
        start = i + len(m.group(1))
        parts.append(body[start:start + n])
        i = start + n
    text = "::".join(parts) or name
    return ("std::" + text) if std else text


def main() -> None:
    trace_path = sys.argv[1]
    job = json.loads(sys.stdin.read() or "{}")
    tracer = Tracer(job, trace_path)
    try:
        tracer.start()
        tracer.run()
    except StopTracing:
        pass
    except MITimeout:
        tracer.end = {"reason": "timeout", "message": f"Stopped after {tracer.timeout:g}s (time limit). Is there an infinite loop?"}
    except MIError as e:
        tracer.end = {"reason": "crash", "message": str(e) if "Smart App Control" in str(e) else f"Debugger error: {e}"}
    finally:
        if tracer.mem:
            tracer.mem.close()
        if tracer.gdb:
            tracer.gdb.close()
        tracer.finish()
    os._exit(0)


if __name__ == "__main__":
    main()
