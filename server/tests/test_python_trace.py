"""End-to-end tests of the Python tracer: real subprocess, real trace JSON."""
from __future__ import annotations

import json
import textwrap

import pytest

from codelens.adapters.base import RunRequest
from codelens.adapters.python.adapter import PythonAdapter


def run(code: str, **kw) -> dict:
    req = RunRequest(code=textwrap.dedent(code), **kw)
    return json.loads(PythonAdapter().run(req))


def top_vars(step: dict) -> dict:
    return dict((name, val) for name, val in step["stack"][-1]["vars"])


def last_global(trace: dict) -> dict:
    return dict((name, val) for name, val in trace["steps"][-1]["stack"][0]["vars"])


def test_simple_assignments_and_finish():
    t = run("""
        x = 5
        y = x * 2
        s = "hi"
    """)
    assert t["end"]["reason"] == "finished"
    assert t["steps"][-1]["ev"] == "finish"
    g = last_global(t)
    assert g["x"] == {"k": "int", "v": 5}
    assert g["y"] == {"k": "int", "v": 10}
    assert g["s"] == {"k": "str", "v": "hi"}


def test_line_numbers_follow_execution():
    t = run("a = 1\nb = 2\nc = 3\n")
    lines = [s["line"] for s in t["steps"] if s["ev"] == "line"]
    assert lines == [1, 2, 3]


def test_recursion_frames_push_and_pop():
    t = run("""
        def fact(n):
            if n <= 1:
                return 1
            return n * fact(n - 1)
        r = fact(4)
    """)
    depths = [len(s["stack"]) for s in t["steps"]]
    assert max(depths) == 5  # global + fact(4..1)
    assert t["stats"]["calls"] == 4
    assert last_global(t)["r"] == {"k": "int", "v": 24}
    returns = [s for s in t["steps"] if s["ev"] == "return"]
    assert [s["stack"][-1]["ret"]["v"] for s in returns] == [1, 2, 6, 24]
    fact_frames = [m for m in t["frames"].values() if m["fn"] == "fact"]
    assert sorted(m["args"][0][1] for m in fact_frames) == ["1", "2", "3", "4"]
    # every call has a matching return step after it
    assert all(m["retStep"] > m["callStep"] for m in fact_frames)


def test_heap_aliasing_shares_one_object():
    t = run("""
        a = [1, 2]
        b = a
        b.append(3)
    """)
    g = last_global(t)
    assert g["a"]["k"] == "ref" and g["a"] == g["b"]
    obj = t["steps"][-1]["heap"][str(g["a"]["id"])]
    assert obj["kind"] == "list"
    assert [i["v"] for i in obj["items"]] == [1, 2, 3]


def test_object_ids_are_stable_across_steps():
    t = run("""
        nums = []
        nums.append(1)
        nums.append(2)
    """)
    ids = {top_vars(s)["nums"]["id"] for s in t["steps"] if "nums" in top_vars(s)}
    assert len(ids) == 1


def test_linked_list_instances_and_fields():
    t = run("""
        class Node:
            def __init__(self, val):
                self.val = val
                self.next = None
        head = Node(1)
        head.next = Node(2)
    """)
    step = t["steps"][-1]
    heap = step["heap"]
    head = heap[str(last_global(t)["head"]["id"])]
    assert head["kind"] == "instance" and head["type"] == "Node"
    fields = dict(head["fields"])
    assert fields["val"] == {"k": "int", "v": 1}
    second = heap[str(fields["next"]["id"])]
    assert dict(second["fields"])["next"] == {"k": "none"}
    cls = heap[str(last_global(t)["Node"]["id"])]
    assert cls["kind"] == "class" and cls["name"] == "Node"
    assert any(m["name"] == "class Node" and m["kind"] == "class" for m in t["frames"].values())


def test_dict_tuple_set_encoding():
    t = run("""
        from collections import namedtuple
        P = namedtuple("P", "x y")
        d = {"a": 1, "b": [2]}
        p = P(1, 2)
        s = {3, 1, 2}
    """)
    g, heap = last_global(t), t["steps"][-1]["heap"]
    d = heap[str(g["d"]["id"])]
    assert d["kind"] == "dict" and d["entries"][0] == [{"k": "str", "v": "a"}, {"k": "int", "v": 1}]
    p = heap[str(g["p"]["id"])]
    assert p["kind"] == "tuple" and p["fieldNames"] == ["x", "y"]
    s = heap[str(g["s"]["id"])]
    assert [i["v"] for i in s["items"]] == [1, 2, 3]


def test_closure_records_parent_frame():
    t = run("""
        def make():
            count = 0
            def inc():
                nonlocal count
                count += 1
                return count
            return inc
        f = make()
        f()
    """)
    fn = t["steps"][-1]["heap"][str(last_global(t)["f"]["id"])]
    make_frame = next(fid for fid, m in t["frames"].items() if m["fn"] == "make")
    assert fn["kind"] == "function" and fn["parent"] == make_frame
    inc_steps = [s for s in t["steps"] if s["stack"][-1]["id"] != "global"
                 and t["frames"][s["stack"][-1]["id"]]["fn"] == "inc"]
    assert top_vars(inc_steps[-1])["count"] == {"k": "int", "v": 1}


def test_stdout_and_step_offsets():
    t = run("""
        print("one")
        print("two")
    """)
    assert t["stdout"] == "one\ntwo\n"
    outs = [s["out"] for s in t["steps"]]
    assert outs == sorted(outs) and outs[-1] == len("one\ntwo\n")


def test_stderr_ranges():
    t = run("""
        import sys
        print("ok")
        print("bad", file=sys.stderr)
    """)
    assert t["stdout"] == "ok\nbad\n"
    assert t["stderrRanges"] == [[3, 7]]


def test_input_uses_provided_stdin():
    t = run("""
        name = input("Name: ")
        print("Hello", name)
    """, stdin="Ada\n")
    assert t["stdout"] == "Name: Ada\nHello Ada\n"
    assert t["end"]["reason"] == "finished"


def test_input_exhausted_raises_eof():
    t = run("x = input()")
    assert t["end"]["reason"] == "exception"
    assert "EOFError" in t["end"]["message"]


def test_caught_exception_is_a_step_and_program_continues():
    t = run("""
        try:
            1 / 0
        except ZeroDivisionError:
            ok = True
    """)
    exc_steps = [s for s in t["steps"] if s["ev"] == "exception"]
    assert exc_steps and exc_steps[0]["exc"]["type"] == "ZeroDivisionError"
    assert t["end"]["reason"] == "finished"
    assert last_global(t)["ok"] == {"k": "bool", "v": True}


def test_uncaught_exception_traceback_points_at_user_line():
    t = run("""
        def boom(x):
            return x[5]
        boom([1])
    """)
    assert t["end"]["reason"] == "exception"
    assert t["end"]["line"] == 3
    assert "IndexError" in t["end"]["traceback"]
    assert "Line 3, in boom" in t["end"]["traceback"]
    last = t["steps"][-1]
    assert last["ev"] == "uncaught" and last["exc"]["type"] == "IndexError"


def test_syntax_error_reports_location():
    t = run("x = (1, 2\ny = 3\n")
    assert t["end"]["reason"] == "compile_error"
    assert t["steps"] == []
    assert t["compileError"]["line"] >= 1
    assert t["compileError"]["msg"]


def test_step_limit_truncates_but_trace_is_valid():
    t = run("""
        i = 0
        while True:
            i += 1
    """, maxSteps=50)
    assert t["end"]["reason"] == "step_limit"
    assert len(t["steps"]) == 50


def test_step_limit_cannot_be_swallowed_by_user_except():
    t = run("""
        while True:
            try:
                x = 1
            except BaseException:
                pass
    """, maxSteps=40)
    assert t["end"]["reason"] == "step_limit"


def test_infinite_recursion_becomes_recursion_error():
    t = run("""
        def f(n):
            return f(n + 1)
        f(0)
    """, maxSteps=100_000)
    assert t["end"]["reason"] == "exception"
    assert "RecursionError" in t["end"]["message"]
    # propagation is shown through a few frames, not all ~300
    assert sum(1 for s in t["steps"] if s["ev"] == "exception") <= 6
    assert t["stats"]["maxDepth"] >= 250


def test_sys_exit_finishes_cleanly():
    t = run("""
        import sys
        print("bye")
        sys.exit(3)
        print("never")
    """)
    assert t["end"]["reason"] == "exit" and t["end"]["exitCode"] == 3
    assert t["stdout"] == "bye\n"
    assert t["steps"][-1]["ev"] == "finish"


def test_generators_keep_frame_identity_across_yields():
    t = run("""
        def gen():
            yield 1
            yield 2
        total = 0
        for v in gen():
            total += v
    """)
    gen_ids = {s["stack"][-1]["id"] for s in t["steps"]
               if s["stack"][-1]["id"] != "global"}
    assert len(gen_ids) == 1
    evs = [s["ev"] for s in t["steps"]]
    assert "yield" in evs and "resume" in evs
    assert last_global(t)["total"] == {"k": "int", "v": 3}


def test_watches_are_evaluated_per_step():
    t = run("""
        nums = [1]
        nums.append(2)
        bad = 1
    """, watches=["len(nums)", "missing"])
    assert t["watches"] == ["len(nums)", "missing"]
    last = t["steps"][-1]["w"]
    assert last[0] == {"val": {"k": "int", "v": 2}}
    assert last[1]["err"].startswith("NameError")


def test_conditional_breakpoint_marks_matching_steps():
    t = run("""
        for i in range(5):
            x = i
    """, breakpoints=[{"line": 3, "condition": "i == 3"}])
    hits = [top_vars(s)["i"]["v"] for s in t["steps"] if s.get("bp")]
    assert hits == [3]


def test_big_ints_and_special_floats_are_json_safe():
    t = run("""
        big = 2 ** 80
        inf = float("inf")
        nan = float("nan")
    """)
    g = last_global(t)
    assert g["big"] == {"k": "int", "v": str(2 ** 80)}
    assert g["inf"] == {"k": "float", "v": None, "r": "inf"}
    assert g["nan"]["r"] == "nan"


def test_large_containers_are_truncated():
    t = run("xs = list(range(1000))")
    obj = t["steps"][-1]["heap"][str(last_global(t)["xs"]["id"])]
    assert len(obj["items"]) == 120 and obj["more"] == 880


def test_hostile_repr_does_not_break_trace():
    t = run("""
        class Evil:
            def __repr__(self):
                raise RuntimeError("no")
        e = Evil()
        xs = [e]
    """)
    assert t["end"]["reason"] == "finished"


def test_unicode_output_and_strings():
    t = run("""
        s = "héllo — 世界 🎉"
        print(s)
    """)
    assert last_global(t)["s"]["v"] == "héllo — 世界 🎉"
    assert t["stdout"] == "héllo — 世界 🎉\n"


def test_recursion_guard_can_be_caught_and_tracing_continues():
    t = run("""
        def down(n):
            return down(n + 1)
        try:
            down(0)
        except RecursionError:
            recovered = True
        after = 1
    """)
    assert t["end"]["reason"] == "finished"
    g = last_global(t)
    assert g["recovered"] == {"k": "bool", "v": True} and g["after"] == {"k": "int", "v": 1}


def test_guard_injection_preserves_line_numbers_and_docstrings():
    t = run('''
        def f(x):
            """doc"""
            y = x + 1
            return y
        f.__doc__
        r = f(1)
    ''')
    f_lines = [s["line"] for s in t["steps"] if s["stack"][-1]["id"] != "global"]
    assert f_lines == [2, 4, 5, 5]  # call@def, line 4, line 5, return@5
    assert "__codelens_guard__" not in last_global(t)
    assert t["frames"][t["steps"][-1]["stack"][0]["id"]]  # global meta present


def test_deep_but_legal_recursion_is_fine():
    t = run("""
        def depth(n):
            return 0 if n == 0 else 1 + depth(n - 1)
        d = depth(200)
    """, maxSteps=100_000)
    assert t["end"]["reason"] == "finished"
    assert last_global(t)["d"] == {"k": "int", "v": 200}


def test_watches_at_module_level_do_not_leak_warning_registry():
    # reading f_locals of a module frame running an inlined comprehension made
    # CPython 3.12 emit a RuntimeWarning into the user's globals
    t = run("""
        grid = [[0] * 2 for _ in range(3)]
        total = sum(len(r) for r in grid)
    """, watches=["len(grid)"])
    assert "__warningregistry__" not in last_global(t)
    assert t["stdout"] == ""
    assert t["steps"][-1]["w"] == [{"val": {"k": "int", "v": 3}}]


def test_user_warnings_are_reported_with_friendly_filename():
    t = run("""
        import warnings
        warnings.warn("careful")
    """)
    assert "main.py:3: UserWarning: careful" in t["stdout"]  # line 1 is dedent's blank line
    assert t["stderrRanges"]


@pytest.mark.parametrize("code", ["", "# just a comment\n"])
def test_empty_programs(code):
    t = run(code)
    assert t["end"]["reason"] == "finished"
