"""JavaScript / TypeScript tracer tests: real Node subprocess, real trace JSON."""
from __future__ import annotations

from helpers import frame_vars, heap_obj, meta_by_name, run, steps_in, top_vars


def js(code: str, **kw) -> dict:
    return run("javascript", code, **kw)


def test_globals_lines_and_finish():
    t = js("""
        let x = 5;
        const y = x * 2;
        var s = "hi";
    """)
    assert t["end"]["reason"] == "finished"
    assert [s["line"] for s in t["steps"] if s["ev"] == "line"] == [1, 2, 3]
    g = frame_vars(t["steps"][-1], 0)
    assert g["x"] == {"k": "int", "v": 5} and g["y"] == {"k": "int", "v": 10}
    assert g["s"] == {"k": "str", "v": "hi"}


def test_recursion_calls_returns_and_meta():
    t = js("""
        function fact(n) {
          if (n <= 1) return 1;
          return n * fact(n - 1);
        }
        const r = fact(4);
    """)
    assert t["stats"]["calls"] == 4 and t["stats"]["maxDepth"] == 5
    returns = [s["stack"][-1]["ret"]["v"] for s in t["steps"] if s["ev"] == "return"]
    assert returns == [1, 2, 6, 24]
    assert sorted(m["args"][0][1] for m in meta_by_name(t, "fact")) == ["1", "2", "3", "4"]
    assert frame_vars(t["steps"][-1], 0)["r"] == {"k": "int", "v": 24}
    # a one-line `if (…) return` is a single step, not two
    lines = [s["line"] for s in steps_in(t, "fact") if s["ev"] == "line"]
    assert all(a != b for a, b in zip(lines, lines[1:]))


def test_loop_condition_is_a_step_each_iteration():
    t = js("""
        let total = 0;
        for (let i = 0; i < 3; i++) {
          total += i;
        }
    """)
    header = [top_vars(s).get("i", {}).get("v") for s in t["steps"] if s["line"] == 2 and s["ev"] == "line"]
    assert header == [0, 1, 2, 3]
    assert frame_vars(t["steps"][-1], 0)["total"] == {"k": "int", "v": 3}
    assert "i" not in frame_vars(t["steps"][-1], 0)  # block scope ended


def test_objects_arrays_aliasing_and_classes():
    t = js("""
        class Node {
          constructor(val) {
            this.val = val;
            this.next = null;
          }
        }
        const head = new Node(1);
        head.next = new Node(2);
        const a = [1, 2];
        const b = a;
        b.push(3);
        const m = new Map([["k", 1]]);
        const st = new Set([3, 1]);
    """)
    last = t["steps"][-1]
    g = frame_vars(last, 0)
    head = heap_obj(last, g["head"])
    assert head["kind"] == "instance" and head["type"] == "Node"
    nxt = heap_obj(last, dict(head["fields"])["next"])
    assert dict(nxt["fields"])["next"] == {"k": "none"}
    assert g["a"] == g["b"] and [i["v"] for i in heap_obj(last, g["a"])["items"]] == [1, 2, 3]
    assert heap_obj(last, g["m"])["kind"] == "dict"
    assert heap_obj(last, g["st"])["kind"] == "set"
    assert heap_obj(last, g["Node"])["kind"] == "class"
    ctor_steps = steps_in(t, "Node.constructor")
    assert ctor_steps and "this" in top_vars(ctor_steps[-1])


def test_console_output_offsets_and_stderr():
    t = js("""
        console.log("one", { a: 1 });
        console.error("bad");
    """)
    assert t["stdout"] == "one { a: 1 }\nbad\n"
    assert t["stderrRanges"] == [[13, 17]]
    outs = [s["out"] for s in t["steps"]]
    assert outs == sorted(outs)


def test_prompt_reads_stdin():
    t = js("""
        const name = prompt("Name? ");
        console.log("Hello " + name);
    """, stdin="Ada\n")
    assert t["stdout"] == "Name? Ada\nHello Ada\n"


def test_caught_exception_recorded_and_program_continues():
    t = js("""
        let ok = false;
        try {
          null.foo;
        } catch (e) {
          ok = true;
        }
    """)
    exc = [s for s in t["steps"] if s["ev"] == "exception"]
    assert exc and exc[0]["exc"]["type"] == "TypeError"
    assert t["end"]["reason"] == "finished"
    assert frame_vars(t["steps"][-1], 0)["ok"] == {"k": "bool", "v": True}


def test_uncaught_exception_traceback_and_final_stack():
    t = js("""
        function a(x) {
          return b(x);
        }
        function b(x) {
          return x.missing.value;
        }
        a({});
    """)
    assert t["end"]["reason"] == "exception"
    assert "TypeError" in t["end"]["message"]
    assert "at b (line 5)" in t["end"]["traceback"]
    last = t["steps"][-1]
    assert last["ev"] == "uncaught" and len(last["stack"]) == 3 and last["line"] == 5


def test_syntax_error_reports_location():
    t = js("let x = (1;\n")
    assert t["end"]["reason"] == "compile_error"
    assert t["compileError"]["line"] == 1 and t["compileError"]["msg"]


def test_step_limit_and_infinite_loop():
    t = js("while (true) {}", maxSteps=40)
    assert t["end"]["reason"] == "step_limit" and len(t["steps"]) == 40


def test_step_limit_cannot_be_swallowed():
    t = js("""
        while (true) {
          try { let x = 1; } catch (e) {}
        }
    """, maxSteps=40)
    assert t["end"]["reason"] == "step_limit"


def test_generators_yield_and_resume_keep_identity():
    t = js("""
        function* gen() {
          yield 1;
          yield 2;
        }
        let total = 0;
        for (const v of gen()) total += v;
    """)
    evs = [s["ev"] for s in t["steps"]]
    assert "yield" in evs and "resume" in evs
    assert len({s["stack"][-1]["id"] for s in steps_in(t, "gen")}) == 1
    assert frame_vars(t["steps"][-1], 0)["total"] == {"k": "int", "v": 3}


def test_async_await_suspends_frame():
    t = js("""
        async function later(x) {
          await null;
          return x * 2;
        }
        later(5).then((r) => console.log(r));
        console.log("sync first");
    """)
    assert t["stdout"] == "sync first\n10\n"
    assert t["end"]["reason"] == "finished"
    assert [s["stack"][-1]["ret"]["v"] for s in t["steps"]
            if s["ev"] == "return" and t["frames"][s["stack"][-1]["id"]]["name"] == "later"] == [10]


def test_watches_and_conditional_breakpoints():
    t = js("""
        const nums = [];
        for (let i = 0; i < 4; i++) {
          nums.push(i);
        }
    """, watches=["nums.length", "nope +"], breakpoints=[{"line": 3, "condition": "i === 2"}])
    last = t["steps"][-1]["w"]
    assert last[0] == {"val": {"k": "int", "v": 4}}
    assert last[1]["err"].startswith("SyntaxError")
    assert [top_vars(s)["i"]["v"] for s in t["steps"] if s.get("bp")] == [2]


def test_user_can_shadow_environment_names():
    t = js("""
        const console = { log() {} };
        let module = 1;
        console.log("hidden");
    """)
    assert t["end"]["reason"] == "finished"


def test_special_numbers_and_undefined():
    t = js("""
        let u;
        const n = NaN, f = 1.5, big = 10n;
    """)
    g = frame_vars(t["steps"][-1], 0)
    assert g["u"] == {"k": "prim", "type": "undefined", "r": "undefined"}
    assert g["n"] == {"k": "float", "v": None, "r": "NaN"}
    assert g["f"]["k"] == "float" and g["big"]["r"] == "10n"


def test_typescript_types_generics_and_interfaces():
    t = run("typescript", """
        interface Named { name: string }
        class Box<T> {
          constructor(public value: T) {}
          get(): T {
            return this.value;
          }
        }
        const b = new Box<number>(42);
        const v: number = b.get();
        type Pair = [string, number];
        const p: Pair = ["a", 1];
    """)
    assert t["language"] == "typescript" and t["end"]["reason"] == "finished"
    g = frame_vars(t["steps"][-1], 0)
    assert g["v"] == {"k": "int", "v": 42}
    assert dict(heap_obj(t["steps"][-1], g["b"])["fields"])["value"] == {"k": "int", "v": 42}


def test_typescript_syntax_error():
    t = run("typescript", "let x: number = ;\n")
    assert t["end"]["reason"] == "compile_error"
