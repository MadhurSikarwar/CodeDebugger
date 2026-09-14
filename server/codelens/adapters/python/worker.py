"""
CodeLens Python trace worker — runs INSIDE a child process, never in the server.

Protocol
  argv[1]  path of the trace file to write
  stdin    one JSON job: {code, stdin, maxSteps, timeoutSec, watches, breakpoints}

The worker executes the user's program under sys.settrace and records a full
snapshot of program memory (call stack + reachable heap + output length) at
every call / line / return / exception event. Snapshots are streamed straight
to the trace file so a limit hit mid-run still yields a valid, truncated trace.

This file is deliberately self-contained (stdlib only): it runs in a fresh
interpreter and must not import anything from the codelens package.

Trace schema (mirrored in packages/core/src/trace.ts):
  Value     {k:"none"} | {k:"bool",v} | {k:"int",v} | {k:"float",v,r}
            | {k:"str",v} | {k:"prim",type,r} | {k:"ref",id}
  HeapObj   {kind:"list"|"tuple"|"set"|"dict"|"instance"|"class"|"function"
                  |"module"|"other", type, ...}
  Step      {line, ev, stack:[{id,line,vars:[[name,Value]],ret?}], heap:{id:HeapObj},
             out, exc?, w?, bp?}
"""
from __future__ import annotations

import ast
import builtins
import io
import json
import math
import os
import sys
import time
import traceback
import types

# Name the user's program is compiled under. Library frames always carry absolute
# paths, so this bare name is enough to tell user code apart, and it reads
# naturally in warnings and tracebacks.
USER_FILE = "main.py"

MAX_ITEMS = 120            # elements shown per container
MAX_STR = 1000             # characters kept per string value
MAX_HEAP_OBJECTS = 400     # objects encoded per step
MAX_OUTPUT = 1_000_000     # characters of captured stdout
MAX_TRACE_BYTES = 60_000_000
SHORT_LEN = 48
DEFAULT_RECURSION_LIMIT = 300
RECORDER_HEADROOM = 250
MAX_PROPAGATION_STEPS = 6

GEN_FLAGS = 0x20 | 0x80 | 0x200  # CO_GENERATOR | CO_COROUTINE | CO_ASYNC_GENERATOR

GUARD_NAME = "__codelens_guard__"

HIDDEN_GLOBALS = {
    "__name__", "__builtins__", "__file__", "__doc__", "__loader__", "__spec__",
    "__package__", "__annotations__", "__cached__", "__warningregistry__", GUARD_NAME,
}
HIDDEN_CLASS_ATTRS = {
    "__module__", "__qualname__", "__dict__", "__weakref__", "__doc__",
    "__firstlineno__", "__static_attributes__", "__classcell__", "__annotations__",
}
JS_SAFE_INT = 2 ** 53

INLINE_TYPES = (type(None), bool, int, float, str, complex, bytes, bytearray)


def _safe_repr(obj, limit: int = 200) -> str:
    try:
        r = repr(obj)
    except Exception as e:  # user __repr__ can raise
        r = f"<{type(obj).__name__} (repr failed: {type(e).__name__})>"
    return r if len(r) <= limit else r[: limit - 1] + "…"


def _exc_message(exc) -> str:
    try:
        msg = str(exc)
    except Exception:
        msg = ""
    return msg[:300]


class Recorder:
    def __init__(self, job: dict, trace_path: str):
        self.code = job.get("code", "")
        self.stdin_text = job.get("stdin", "") or ""
        self.max_steps = max(10, min(int(job.get("maxSteps", 5000)), 100_000))
        self.timeout = max(1.0, min(float(job.get("timeoutSec", 10)), 120.0))
        self.watch_src = [w for w in job.get("watches", []) if isinstance(w, str) and w.strip()][:20]
        self.watches = []
        for w in self.watch_src:
            try:
                self.watches.append((w, compile(w, "<watch>", "eval")))
            except SyntaxError as e:
                self.watches.append((w, e))
        self.cond_bps: dict[int, list] = {}
        for bp in job.get("breakpoints", []):
            cond = (bp.get("condition") or "").strip()
            if not cond:
                continue
            try:
                compiled = compile(cond, "<condition>", "eval")
            except SyntaxError:
                continue
            self.cond_bps.setdefault(int(bp["line"]), []).append(compiled)

        self.out = open(trace_path, "w", encoding="utf-8")
        self.bytes_written = 0
        self.step_count = 0
        self.last_step: dict | None = None
        self.started = time.perf_counter()

        # output capture
        self.stdout_parts: list[str] = []
        self.stdout_len = 0
        self.stdout_truncated = False
        self.stderr_ranges: list[list[int]] = []

        # identity maps
        self.obj_ids: dict[int, int] = {}
        self.keepalive: list = []          # prevents id() reuse for encoded objects
        self.frame_ids: dict = {}          # frame object -> "f<n>"
        self.frame_meta: dict[str, dict] = {}
        self.frame_counter = 0
        self.func_parent: dict[int, str] = {}
        self.pending_exc: dict = {}        # frame -> True while an exception is propagating
        self.exc_seen: dict[int, int] = {} # id(exception) -> frames it was recorded in
        self.recursion_limit = max(100, min(int(job.get("recursionLimit", DEFAULT_RECURSION_LIMIT)), 3000))
        self.max_depth = 0
        self.depth = 0
        self.call_count = 0
        self.module_frame = None
        self.end: dict = {"reason": "finished"}

        self._heap: dict = {}
        self._queue: list = []

        self.out.write('{"language":"python","steps":[')

    # ── output capture ────────────────────────────────────────────────────

    def write_output(self, text: str, is_err: bool) -> None:
        if self.stdout_truncated or not text:
            return
        room = MAX_OUTPUT - self.stdout_len
        if len(text) > room:
            text = text[:room] + "\n… output truncated …\n"
            self.stdout_truncated = True
        start = self.stdout_len
        self.stdout_parts.append(text)
        self.stdout_len += len(text)
        if is_err:
            if self.stderr_ranges and self.stderr_ranges[-1][1] == start:
                self.stderr_ranges[-1][1] = self.stdout_len
            else:
                self.stderr_ranges.append([start, self.stdout_len])

    # ── ids ───────────────────────────────────────────────────────────────

    def heap_id(self, obj) -> int:
        key = id(obj)
        hid = self.obj_ids.get(key)
        if hid is None:
            hid = len(self.obj_ids) + 1
            self.obj_ids[key] = hid
            self.keepalive.append(obj)
        return hid

    def frame_id(self, frame) -> str:
        fid = self.frame_ids.get(frame)
        if fid is None:
            if frame is self.module_frame:
                fid = "global"
            else:
                self.frame_counter += 1
                fid = f"f{self.frame_counter}"
            self.frame_ids[frame] = fid
        return fid

    # ── value encoding ────────────────────────────────────────────────────

    def enc(self, v) -> dict:
        if v is None:
            return {"k": "none"}
        t = type(v)
        if t is bool:
            return {"k": "bool", "v": v}
        if t is int:
            return {"k": "int", "v": v if -JS_SAFE_INT < v < JS_SAFE_INT else str(v)}
        if t is float:
            if math.isfinite(v):
                return {"k": "float", "v": v, "r": repr(v)}
            return {"k": "float", "v": None, "r": repr(v)}
        if t is str:
            if len(v) > MAX_STR:
                return {"k": "str", "v": v[:MAX_STR], "cut": len(v)}
            return {"k": "str", "v": v}
        if t is complex or t is bytes or t is bytearray:
            return {"k": "prim", "type": t.__name__, "r": _safe_repr(v, 120)}
        # everything else lives on the heap
        hid = self.heap_id(v)
        if hid not in self._heap:
            self._heap[hid] = None          # reserve; filled when drained
            self._queue.append((hid, v))
        return {"k": "ref", "id": hid}

    def drain_heap(self) -> dict:
        heap = self._heap
        q = self._queue
        i = 0
        while i < len(q):
            hid, obj = q[i]
            i += 1
            if len(heap) > MAX_HEAP_OBJECTS and heap[hid] is None:
                heap[hid] = {"kind": "other", "type": type(obj).__name__,
                             "repr": "(heap display limit reached)"}
                continue
            try:
                heap[hid] = self.encode_object(obj)
            except Exception as e:
                heap[hid] = {"kind": "other", "type": type(obj).__name__,
                             "repr": f"<unrenderable: {type(e).__name__}>"}
        self._heap = {}
        self._queue = []
        return {str(k): v for k, v in heap.items()}

    def _items(self, iterable, total: int) -> tuple[list, int]:
        items = []
        for n, el in enumerate(iterable):
            if n >= MAX_ITEMS:
                break
            items.append(self.enc(el))
        return items, max(0, total - MAX_ITEMS)

    def encode_object(self, obj) -> dict:
        t = type(obj)
        tname = t.__name__

        if isinstance(obj, BaseException):
            return {"kind": "other", "type": tname, "repr": _safe_repr(obj)}

        if isinstance(obj, list):
            items, more = self._items(obj, len(obj))
            return {"kind": "list", "type": tname, "items": items, "more": more}

        if isinstance(obj, tuple):
            items, more = self._items(obj, len(obj))
            out = {"kind": "tuple", "type": tname, "items": items, "more": more}
            fields = getattr(t, "_fields", None)
            if isinstance(fields, tuple) and all(isinstance(f, str) for f in fields):
                out["fieldNames"] = list(fields)
            return out

        if isinstance(obj, (set, frozenset)):
            try:
                ordered = sorted(obj)
            except Exception:
                ordered = list(obj)
            items, more = self._items(ordered, len(obj))
            return {"kind": "set", "type": tname, "items": items, "more": more}

        if isinstance(obj, dict):
            entries = []
            for n, (k, val) in enumerate(obj.items()):
                if n >= MAX_ITEMS:
                    break
                entries.append([self.enc(k), self.enc(val)])
            return {"kind": "dict", "type": tname, "entries": entries,
                    "more": max(0, len(obj) - MAX_ITEMS)}

        if tname == "deque":
            items, more = self._items(obj, len(obj))
            return {"kind": "list", "type": "deque", "items": items, "more": more}

        if isinstance(obj, types.FunctionType):
            code = obj.__code__
            argc = code.co_argcount + code.co_kwonlyargcount
            params = list(code.co_varnames[:argc])
            if code.co_flags & 0x04:
                params.append("*" + code.co_varnames[argc])
            if code.co_flags & 0x08:
                params.append("**" + code.co_varnames[argc + (1 if code.co_flags & 0x04 else 0)])
            out = {"kind": "function", "type": "function",
                   "name": "λ" if obj.__name__ == "<lambda>" else obj.__name__,
                   "qualname": obj.__qualname__, "params": params}
            if code.co_filename == USER_FILE:
                out["line"] = code.co_firstlineno
            parent = self.func_parent.get(id(obj))
            if parent:
                out["parent"] = parent
            return out

        if isinstance(obj, type):
            if obj.__module__ != "__main__":
                return {"kind": "other", "type": "type", "repr": f"<class '{obj.__name__}'>"}
            attrs = []
            for k, val in vars(obj).items():
                if k in HIDDEN_CLASS_ATTRS:
                    continue
                attrs.append([k, self.enc(val)])
                if len(attrs) >= MAX_ITEMS:
                    break
            return {"kind": "class", "type": "type", "name": obj.__name__,
                    "bases": [b.__name__ for b in obj.__bases__ if b is not object],
                    "attrs": attrs}

        if isinstance(obj, types.ModuleType):
            return {"kind": "module", "type": "module", "name": obj.__name__}

        if isinstance(obj, (types.MethodType, types.BuiltinFunctionType, staticmethod, classmethod,
                            property, range, types.GeneratorType)):
            return {"kind": "other", "type": tname, "repr": _safe_repr(obj)}

        fields = None
        d = getattr(obj, "__dict__", None)
        if isinstance(d, dict):
            fields = [[k, self.enc(val)] for k, val in list(d.items())[:MAX_ITEMS]]
        slots = []
        for klass in t.__mro__:
            s = klass.__dict__.get("__slots__", ())
            if isinstance(s, str):
                s = (s,)
            slots.extend(x for x in s if x not in ("__dict__", "__weakref__"))
        if slots:
            fields = fields or []
            for name in slots:
                if hasattr(obj, name):
                    fields.append([name, self.enc(getattr(obj, name))])
        if fields is not None and t.__module__ == "__main__":
            return {"kind": "instance", "type": tname, "fields": fields}

        return {"kind": "other", "type": tname, "repr": _safe_repr(obj)}

    def short(self, v) -> str:
        """Compact human text for call-tree labels (args / return values)."""
        if isinstance(v, INLINE_TYPES):
            return _safe_repr(v, SHORT_LEN)
        t = type(v)
        if isinstance(v, (list, tuple, set, frozenset, dict)) and len(v) <= 8:
            vals = v.values() if isinstance(v, dict) else v
            if all(isinstance(x, INLINE_TYPES) for x in vals):
                return _safe_repr(v, SHORT_LEN)
        if isinstance(v, (list, tuple, set, frozenset, dict)):
            return f"{t.__name__}[{len(v)}]"
        if isinstance(v, types.FunctionType):
            return f"ƒ {v.__name__}"
        if t.__module__ == "__main__" and "__repr__" in t.__dict__:
            return _safe_repr(v, SHORT_LEN)
        return f"{t.__name__}#{self.heap_id(v)}"

    # ── frames ────────────────────────────────────────────────────────────

    def user_stack(self, frame) -> list:
        frames = []
        f = frame
        while f is not None:
            if f.f_code.co_filename == USER_FILE:
                frames.append(f)
            f = f.f_back
        frames.reverse()
        return frames

    def frame_vars(self, frame) -> list:
        if frame is self.module_frame:
            src = frame.f_globals
            return [[k, self.enc(v)] for k, v in list(src.items())
                    if k not in HIDDEN_GLOBALS and not k.startswith(".")]
        out = []
        for k, v in list(frame.f_locals.items()):
            if k.startswith(".") or k in HIDDEN_CLASS_ATTRS:
                continue
            out.append([k, self.enc(v)])
        return out

    def eval_scope(self, frame) -> dict:
        """Locals for evaluating watches / conditions without mutating the frame.

        At module level the globals dict *is* the local scope; touching
        f_locals there makes CPython 3.12 sync fast locals of inlined
        comprehensions back into the frame, which emits spurious warnings.
        """
        if frame is self.module_frame:
            return frame.f_globals
        return dict(frame.f_locals)

    def register_call(self, frame, fid: str, caller) -> None:
        code = frame.f_code
        argc = code.co_argcount + code.co_kwonlyargcount
        names = list(code.co_varnames[:argc])
        if code.co_flags & 0x04:
            names.append(code.co_varnames[argc])
        if code.co_flags & 0x08:
            names.append(code.co_varnames[argc + (1 if code.co_flags & 0x04 else 0)])
        loc = frame.f_locals
        args = [[n, self.short(loc[n])] for n in names if n in loc]
        # function bodies are CO_OPTIMIZED; a non-module frame without it is a class body
        is_class_body = not (code.co_flags & 0x01)
        name = code.co_qualname if hasattr(code, "co_qualname") else code.co_name
        name = name.replace(".<locals>", "")
        if is_class_body:
            name = f"class {code.co_name}"
        elif code.co_name == "<lambda>":
            name = "λ"
        self.frame_meta[fid] = {
            "name": name,
            "fn": code.co_name,
            "args": args,
            "defLine": code.co_firstlineno,
            "callStep": self.step_count,
            "caller": self.frame_ids.get(caller) if caller is not None else "global",
            "kind": "class" if is_class_body else ("generator" if code.co_flags & GEN_FLAGS else "function"),
        }
        self.call_count += 1

    def note_functions(self, stack: list) -> None:
        """Attach parent-frame ids to nested functions (closures) visible in any frame."""
        for f in stack:
            if f is self.module_frame:
                continue
            fid = self.frame_ids.get(f)
            if self.frame_meta.get(fid, {}).get("kind") == "class":
                continue  # methods don't close over the class body
            consts = f.f_code.co_consts
            for v in list(f.f_locals.values()):
                if isinstance(v, types.FunctionType) and id(v) not in self.func_parent \
                        and v.__code__ in consts:
                    self.func_parent[id(v)] = fid
                    self.heap_id(v)  # keepalive so id() stays unique

    # ── recording ─────────────────────────────────────────────────────────

    def abort(self, end: dict) -> None:
        """Finalise the trace and exit immediately.

        Raising from the trace function would let the user's own try/except
        swallow the stop and keep running untraced, so we exit the process.
        """
        sys.settrace(None)
        self.end = end
        try:
            self.finish()
        finally:
            os._exit(0)

    def check_limits(self) -> None:
        if self.step_count >= self.max_steps:
            self.abort({"reason": "step_limit",
                        "message": f"Stopped after {self.max_steps:,} steps (step limit). "
                                   f"Raise the limit in Settings or use smaller input."})
        if time.perf_counter() - self.started > self.timeout:
            self.abort({"reason": "timeout",
                        "message": f"Stopped after {self.timeout:g}s (time limit). "
                                   f"Is there an infinite loop?"})
        if self.bytes_written > MAX_TRACE_BYTES:
            self.abort({"reason": "size_limit",
                        "message": "Stopped: the recorded trace grew too large "
                                   "(very deep recursion or huge data structures)."})

    def record(self, frame, ev: str, ret=None, exc=None) -> None:
        self.check_limits()
        stack = self.user_stack(frame)
        self.note_functions(stack)
        self.depth = len(stack)
        self.max_depth = max(self.max_depth, self.depth)

        frames = []
        for f in stack:
            fid = self.frame_id(f)
            entry = {"id": fid, "line": f.f_lineno, "vars": self.frame_vars(f)}
            frames.append(entry)
        if ev == "return" and frames:
            frames[-1]["ret"] = self.enc(ret)

        step = {"line": frame.f_lineno, "ev": ev, "stack": frames}

        if self.watches:
            scope = self.eval_scope(frame)
            w = []
            for src, compiled in self.watches:
                if isinstance(compiled, SyntaxError):
                    w.append({"err": f"SyntaxError: {compiled.msg}"})
                    continue
                try:
                    w.append({"val": self.enc(eval(compiled, frame.f_globals, scope))})
                except Exception as e:
                    w.append({"err": f"{type(e).__name__}: {e}"})
            step["w"] = w

        if ev == "line" and frame.f_lineno in self.cond_bps:
            scope = self.eval_scope(frame)
            for compiled in self.cond_bps[frame.f_lineno]:
                try:
                    if eval(compiled, frame.f_globals, scope):
                        step["bp"] = True
                        break
                except Exception:
                    pass

        step["heap"] = self.drain_heap()
        step["out"] = self.stdout_len
        if exc is not None:
            step["exc"] = exc
        self.emit(step)

    def emit(self, step: dict) -> None:
        data = json.dumps(step, separators=(",", ":"), allow_nan=False)
        if self.step_count:
            self.out.write(",")
        self.out.write(data)
        self.bytes_written += len(data) + 1
        self.step_count += 1
        self.last_step = step

    # ── sys.settrace callback ─────────────────────────────────────────────

    def guard(self) -> None:
        """Injected at the top of every user function (see _inject_guards).

        CPython disables sys.settrace whenever the trace callback raises, and at
        the interpreter's real recursion limit the callback itself cannot run.
        So the interpreter limit sits RECORDER_HEADROOM above the user-visible
        limit and this guard raises RecursionError from inside user code, where
        the tracer keeps recording the exception normally.
        """
        if self.depth > self.recursion_limit:
            raise RecursionError("maximum recursion depth exceeded")

    def trace(self, frame, event, arg):
        if frame.f_code.co_filename != USER_FILE:
            return None
        try:
            if event == "call":
                if self.module_frame is None:
                    self.module_frame = frame
                    self.frame_id(frame)
                    self.frame_meta["global"] = {"name": "Global frame", "fn": "<module>", "args": [],
                                                 "defLine": 1, "callStep": 0, "caller": None,
                                                 "kind": "module"}
                    return self.trace
                fid = self.frame_ids.get(frame)
                if fid is not None and fid in self.frame_meta:
                    # generator / coroutine resuming
                    self.record(frame, "resume")
                    return self.trace
                caller = frame.f_back
                while caller is not None and caller.f_code.co_filename != USER_FILE:
                    caller = caller.f_back
                fid = self.frame_id(frame)
                self.register_call(frame, fid, caller)
                self.record(frame, "call")
            elif event == "line":
                self.pending_exc.pop(frame, None)
                self.record(frame, "line")
            elif event == "return":
                fid = self.frame_id(frame)
                meta = self.frame_meta.get(fid)
                unwinding = self.pending_exc.pop(frame, None)
                is_gen = bool(frame.f_code.co_flags & GEN_FLAGS)
                if frame is self.module_frame:
                    if not unwinding:
                        self.record(frame, "finish")
                    return self.trace
                if meta is not None:
                    if unwinding:
                        # frame is popped by a propagating exception; the caller's
                        # own "exception" step shows the propagation
                        meta["unwound"] = True
                        meta["retStep"] = self.step_count
                    else:
                        if is_gen:
                            meta["yields"] = meta.get("yields", 0) + 1
                            meta["lastYield"] = self.short(arg)
                        else:
                            meta["ret"] = self.short(arg)
                            meta["retStep"] = self.step_count
                        self.record(frame, "yield" if is_gen else "return", ret=arg)
                if not is_gen:
                    self.frame_ids.pop(frame, None)
            elif event == "exception":
                exc_type, exc_value, _tb = arg
                if exc_type is SystemExit:
                    return self.trace
                if exc_type in (StopIteration, GeneratorExit, StopAsyncIteration) \
                        and frame.f_code.co_flags & GEN_FLAGS:
                    return self.trace
                if frame in self.pending_exc:
                    return self.trace  # same exception still propagating in this frame
                self.pending_exc[frame] = True
                # show propagation through a few callers, not through hundreds of
                # identical recursive frames (e.g. RecursionError)
                seen = self.exc_seen.get(id(exc_value), 0)
                self.exc_seen[id(exc_value)] = seen + 1
                if seen >= MAX_PROPAGATION_STEPS:
                    return self.trace
                self.keepalive.append(exc_value)
                self.record(frame, "exception", exc={
                    "type": exc_type.__name__, "msg": _exc_message(exc_value),
                })
        except RecursionError:
            return None  # no stack left to record this event (e.g. deep lambdas); skip it
        except Exception as e:  # a recorder bug must never masquerade as a user error
            self.abort({"reason": "crash",
                        "message": f"Tracer internal error: {type(e).__name__}: {e}"})
        return self.trace

    # ── finalisation ──────────────────────────────────────────────────────

    def finish(self, compile_error: dict | None = None) -> None:
        tail = {
            "frames": self.frame_meta,
            "stdout": "".join(self.stdout_parts),
            "stderrRanges": self.stderr_ranges,
            "end": self.end,
            "watches": self.watch_src,
            "stats": {
                "steps": self.step_count,
                "durationMs": round((time.perf_counter() - self.started) * 1000, 1),
                "maxDepth": self.max_depth,
                "calls": self.call_count,
            },
            "compileError": compile_error,
        }
        self.out.write("]," + json.dumps(tail, separators=(",", ":"), allow_nan=False)[1:])
        self.out.flush()
        self.out.close()


class _Capture(io.TextIOBase):
    def __init__(self, rec: Recorder, is_err: bool):
        self._rec = rec
        self._err = is_err

    def write(self, s):
        if not isinstance(s, str):
            raise TypeError(f"write() argument must be str, not {type(s).__name__}")
        self._rec.write_output(s, self._err)
        return len(s)

    def writable(self):
        return True

    def flush(self):
        pass

    @property
    def encoding(self):
        return "utf-8"


def _user_traceback(exc: BaseException, code: str) -> str:
    lines = code.splitlines()
    out = ["Traceback (most recent call last):"]
    for fs in traceback.extract_tb(exc.__traceback__):
        if fs.filename != USER_FILE:
            continue
        src = lines[fs.lineno - 1].strip() if fs.lineno and 0 < fs.lineno <= len(lines) else ""
        name = "<module>" if fs.name == "<module>" else fs.name
        out.append(f'  Line {fs.lineno}, in {name}')
        if src:
            out.append(f"    {src}")
    out.extend(traceback.format_exception_only(type(exc), exc)[-1:])
    return "\n".join(x.rstrip("\n") for x in out)


class _GuardInjector(ast.NodeTransformer):
    """Prepend `__codelens_guard__()` to every function body.

    The call reuses the first body statement's line number, so it never adds a
    step or shifts line numbers; it runs right after the function's first line
    event.
    """

    def _visit_func(self, node):
        self.generic_visit(node)
        body = node.body
        idx = 1 if (body and isinstance(body[0], ast.Expr)
                    and isinstance(body[0].value, ast.Constant)
                    and isinstance(body[0].value.value, str)) else 0
        anchor = body[idx] if idx < len(body) else body[-1]
        call = ast.Expr(ast.Call(ast.Name(GUARD_NAME, ast.Load()), [], []))
        for n in ast.walk(call):
            n.lineno, n.col_offset = anchor.lineno, anchor.col_offset
            n.end_lineno, n.end_col_offset = anchor.lineno, anchor.col_offset
        body.insert(idx, call)
        return node

    visit_FunctionDef = _visit_func
    visit_AsyncFunctionDef = _visit_func


def main() -> None:
    trace_path = sys.argv[1]
    job = json.loads(sys.stdin.read() or "{}")
    rec = Recorder(job, trace_path)
    code = rec.code

    try:
        tree = _GuardInjector().visit(ast.parse(code, USER_FILE, "exec"))
        compiled = compile(tree, USER_FILE, "exec")
    except SyntaxError as e:
        rec.end = {"reason": "compile_error", "message": f"{type(e).__name__}: {e.msg}"}
        rec.finish({
            "type": type(e).__name__, "msg": e.msg or "invalid syntax",
            "line": e.lineno or 1, "col": e.offset or 1,
            "endLine": getattr(e, "end_lineno", None) or e.lineno or 1,
            "endCol": getattr(e, "end_offset", None) or (e.offset or 1) + 1,
        })
        return
    except ValueError as e:  # e.g. "source code string cannot contain null bytes"
        rec.end = {"reason": "compile_error", "message": f"ValueError: {e}"}
        rec.finish({"type": "ValueError", "msg": str(e), "line": 1, "col": 1, "endLine": 1, "endCol": 2})
        return

    # user-visible I/O
    stdin_lines = rec.stdin_text.splitlines(keepends=True)
    stdin_state = {"i": 0}

    def fake_input(prompt=""):
        if prompt:
            rec.write_output(str(prompt), False)
        if stdin_state["i"] >= len(stdin_lines):
            raise EOFError("EOF when reading a line (add lines in the Input tab)")
        line = stdin_lines[stdin_state["i"]]
        stdin_state["i"] += 1
        rec.write_output(line if line.endswith("\n") else line + "\n", False)
        return line.rstrip("\r\n")

    user_builtins = dict(vars(builtins))
    user_builtins["input"] = fake_input
    user_builtins["exit"] = user_builtins["quit"] = sys.exit
    g = {"__name__": "__main__", "__builtins__": user_builtins, "__file__": "main.py",
         GUARD_NAME: rec.guard}

    real_stdout, real_stderr, real_stdin = sys.stdout, sys.stderr, sys.stdin
    sys.stdout = _Capture(rec, False)
    sys.stderr = _Capture(rec, True)
    sys.stdin = io.StringIO(rec.stdin_text)
    sys.setrecursionlimit(rec.recursion_limit + RECORDER_HEADROOM)

    exit_code = 0
    try:
        sys.settrace(rec.trace)
        try:
            exec(compiled, g)
        finally:
            sys.settrace(None)
    except SystemExit as e:
        exit_code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
        rec.end = {"reason": "exit", "message": f"Program called exit({e.code!r})", "exitCode": exit_code}
        if rec.last_step is not None:
            final = dict(rec.last_step, ev="finish")
            final["out"] = rec.stdout_len
            final.pop("exc", None)
            rec.emit(final)
    except BaseException as e:  # uncaught user exception
        msg = _exc_message(e)
        rec.end = {
            "reason": "exception",
            "message": f"{type(e).__name__}: {msg}" if msg else type(e).__name__,
            "traceback": _user_traceback(e, code),
            "line": next((fs.lineno for fs in reversed(traceback.extract_tb(e.__traceback__))
                          if fs.filename == USER_FILE), None),
        }
        if rec.last_step is not None:
            final = dict(rec.last_step, ev="uncaught")
            final["out"] = rec.stdout_len
            final["exc"] = {"type": type(e).__name__, "msg": msg[:300]}
            if rec.end["line"]:
                final["line"] = rec.end["line"]
            rec.emit(final)
    finally:
        sys.stdout, sys.stderr, sys.stdin = real_stdout, real_stderr, real_stdin

    rec.finish()
    sys.stdout.flush()
    os._exit(0)  # skip interpreter teardown (user __del__ / atexit hooks)


if __name__ == "__main__":
    main()
