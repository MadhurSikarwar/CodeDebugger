"""Java tracer tests: javac + JDI tracer in real JVMs (skipped without a JDK)."""
from __future__ import annotations

from helpers import frame_vars, heap_obj, meta_by_name, run, steps_in, top_vars


def java(code: str, **kw) -> dict:
    return run("java", code, **kw)


def test_recursion_objects_collections_and_statics():
    t = java("""
        import java.util.*;

        public class Main {
            static int counter = 0;

            static class Node {
                int val;
                Node next;
                Node(int val) { this.val = val; }
            }

            static int fact(int n) {
                if (n <= 1) return 1;
                return n * fact(n - 1);
            }

            public static void main(String[] args) {
                int[] arr = {3, 1, 2};
                List<String> names = new ArrayList<>();
                names.add("ada");
                Map<String, Integer> ages = new TreeMap<>();
                ages.put("ada", 36);
                ages.put("bob", 7);
                Node head = new Node(1);
                head.next = new Node(2);
                counter = fact(3);
                System.out.println("fact=" + counter);
            }
        }
    """)
    assert t["end"]["reason"] == "finished", t["end"]
    assert t["stdout"] == "fact=6\n"
    assert [s["stack"][-1]["ret"]["v"] for s in t["steps"]
            if s["ev"] == "return" and t["frames"][s["stack"][-1]["id"]]["fn"] == "fact"] == [1, 2, 6]
    assert sorted(m["args"][0][1] for m in meta_by_name(t, "Main.fact")) == ["1", "2", "3"]

    last = t["steps"][-1]
    assert frame_vars(last, 0)["counter"] == {"k": "int", "v": 6}  # static fields frame
    main = top_vars(last)
    assert [i["v"] for i in heap_obj(last, main["arr"])["items"]] == [3, 1, 2]
    names = heap_obj(last, main["names"])
    assert names["type"] == "ArrayList" and names["items"] == [{"k": "str", "v": "ada"}]
    ages = heap_obj(last, main["ages"])
    assert ages["kind"] == "dict" and [e[0]["v"] for e in ages["entries"]] == ["ada", "bob"]
    head = heap_obj(last, main["head"])
    assert head["type"] == "Main.Node"
    assert dict(heap_obj(last, dict(head["fields"])["next"])["fields"])["next"] == {"k": "none"}


def test_exceptions_caught_and_uncaught():
    t = java("""
        public class Main {
            static int boom(int[] a) {
                return a[7];
            }
            public static void main(String[] args) {
                int[] arr = new int[3];
                try {
                    int x = arr[5];
                } catch (ArrayIndexOutOfBoundsException e) {
                    System.out.println("caught");
                }
                boom(arr);
            }
        }
    """)
    assert t["end"]["reason"] == "exception"
    assert "ArrayIndexOutOfBoundsException" in t["end"]["message"]
    assert "Main.boom (line 3)" in t["end"]["traceback"]
    assert t["end"]["line"] == 3
    exc = [s for s in t["steps"] if s["ev"] == "exception"]
    assert exc[0]["exc"]["msg"] == "Index 5 out of bounds for length 3"
    last = t["steps"][-1]
    assert last["ev"] == "uncaught" and len(last["stack"]) == 2
    assert t["stdout"].startswith("caught\n")


def test_stdin_scanner_and_stderr():
    t = java("""
        import java.util.Scanner;
        public class Main {
            public static void main(String[] args) {
                Scanner in = new Scanner(System.in);
                String name = in.nextLine();
                int n = in.nextInt();
                System.out.println("Hi " + name + " x" + n);
                System.err.println("warn");
            }
        }
    """, stdin="Ada\n3\n")
    assert t["stdout"] == "Hi Ada x3\nwarn\n"
    assert t["stderrRanges"] == [[10, 15]]


def test_compile_error_is_reported_with_location():
    t = java("""
        public class Main {
            public static void main(String[] args) {
                int x = 5
            }
        }
    """)
    assert t["end"]["reason"] == "compile_error"
    assert t["compileError"]["line"] == 3
    assert "';' expected" in t["compileError"]["msg"]


def test_step_limit_on_infinite_loop():
    t = java("""
        public class Main {
            public static void main(String[] args) {
                int i = 0;
                while (true) {
                    i++;
                    i--;
                }
            }
        }
    """, maxSteps=60)
    assert t["end"]["reason"] == "step_limit"
    assert len(t["steps"]) == 60


def test_class_without_public_modifier_and_system_exit():
    t = java("""
        class Program {
            public static void main(String[] args) {
                System.out.println("bye");
                System.exit(3);
            }
        }
    """)
    assert t["end"]["reason"] == "exit" and t["end"]["exitCode"] == 3
    assert t["stdout"] == "bye\n"
    assert steps_in(t, "Program.main")
