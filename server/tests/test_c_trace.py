"""C / C++ tracer tests: gcc/g++ + gdb (skipped when the toolchain is missing)."""
from __future__ import annotations

from helpers import frame_vars, heap_obj, meta_by_name, run, steps_in, top_vars


def test_c_pointers_heap_arrays_recursion_and_globals():
    t = run("c", """
        #include <stdio.h>
        #include <stdlib.h>

        struct Node {
            int val;
            struct Node *next;
        };

        int counter = 0;

        int fact(int n) {
            if (n <= 1)
                return 1;
            return n * fact(n - 1);
        }

        int main(void) {
            int arr[4] = {3, 1, 4, 1};
            int *p = arr;
            struct Node *head = malloc(sizeof(struct Node));
            head->val = 7;
            head->next = malloc(sizeof(struct Node));
            head->next->val = 8;
            head->next->next = NULL;
            int *nums = calloc(3, sizeof(int));
            nums[1] = 5;
            char name[10] = "ada";
            double avg = 2.5;
            int total = 0;
            for (int i = 0; i < 3; i++) {
                total += arr[i];
            }
            counter = fact(3);
            printf("total=%d fact=%d %s\\n", total, counter, name);
            free(nums);
            return 0;
        }
    """)
    assert t["end"]["reason"] == "finished", t["end"]
    assert t["stdout"] == "total=8 fact=6 ada\n"
    assert [s["stack"][-1]["ret"]["v"] for s in t["steps"]
            if s["ev"] == "return" and t["frames"][s["stack"][-1]["id"]]["name"] == "fact"] == [1, 2, 6]
    assert sorted(m["args"][0][1] for m in meta_by_name(t, "fact")) == ["1", "2", "3"]

    # the step just before free(): everything alive
    before_free = [s for s in t["steps"] if s["line"] == 35 and s["ev"] == "line"][-1]
    g = frame_vars(before_free, 0)
    assert g["counter"] == {"k": "int", "v": 6}
    main = top_vars(before_free)
    arr = heap_obj(before_free, main["arr"])
    assert [i["v"] for i in arr["items"]] == [3, 1, 4, 1]
    assert main["p"] == main["arr"]  # pointer into the stack array links to the same object
    head = heap_obj(before_free, main["head"])
    assert head["type"] == "struct Node" and dict(head["fields"])["val"] == {"k": "int", "v": 7}
    second = heap_obj(before_free, dict(head["fields"])["next"])
    assert dict(second["fields"])["next"] == {"k": "none"}
    nums = heap_obj(before_free, main["nums"])
    assert [i["v"] for i in nums["items"]] == [0, 5, 0]  # calloc'd block of 3 ints
    assert main["name"] == {"k": "str", "v": "ada"}
    assert main["avg"]["v"] == 2.5

    after_free = [s for s in t["steps"] if s["line"] == 36][0]
    assert heap_obj(after_free, top_vars(after_free)["nums"])["type"] == "freed memory"

    # loop variables only exist inside their loop
    loop_lines = {s["line"] for s in t["steps"] if "i" in top_vars(s)}
    assert loop_lines and loop_lines <= {30, 31}


def test_c_segfault_is_reported():
    t = run("c", """
        #include <stdio.h>
        struct Node { int val; };
        int read(struct Node *n) {
            return n->val;
        }
        int main(void) {
            printf("before\\n");
            return read(NULL);
        }
    """)
    assert t["end"]["reason"] == "exception"
    assert "SIGSEGV" in t["end"]["message"]
    last = t["steps"][-1]
    assert last["ev"] == "uncaught" and len(last["stack"]) == 2
    assert t["stdout"] == "before\n"


def test_c_compile_error():
    t = run("c", """
        int main(void) {
            int x = 5
            return x;
        }
    """)
    assert t["end"]["reason"] == "compile_error"
    assert t["compileError"]["line"] == 3
    assert "expected" in t["compileError"]["msg"]


def test_c_scanf_reads_stdin():
    t = run("c", """
        #include <stdio.h>
        int main(void) {
            int a, b;
            scanf("%d %d", &a, &b);
            printf("sum=%d\\n", a + b);
            return 0;
        }
    """, stdin="2 40\n")
    assert t["stdout"] == "sum=42\n", t["end"]


def test_c_step_limit():
    t = run("c", """
        int main(void) {
            int i = 0;
            while (1) {
                i++;
            }
            return 0;
        }
    """, maxSteps=50)
    assert t["end"]["reason"] == "step_limit"
    assert len(t["steps"]) == 50


def test_cpp_classes_vectors_strings_and_exceptions():
    t = run("cpp", """
        #include <iostream>
        #include <vector>
        #include <string>
        #include <stdexcept>
        using namespace std;

        class Animal {
        public:
            string name;
            int legs;
            Animal(string n, int l) : name(n), legs(l) {}
        };

        class Dog : public Animal {
        public:
            int tricks;
            Dog(string n) : Animal(n, 4), tricks(2) {}
        };

        struct Node {
            int val;
            Node *next;
            Node(int v) : val(v), next(nullptr) {}
        };

        int sum(const vector<int> &v) {
            int total = 0;
            for (int x : v) {
                total += x;
            }
            return total;
        }

        int main() {
            vector<int> nums = {4, 8, 15};
            nums.push_back(16);
            Node *head = new Node(1);
            head->next = new Node(2);
            Dog d("rex");
            int s = sum(nums);
            cout << d.name << " " << s << endl;
            throw runtime_error("boom");
        }
    """)
    assert t["stdout"].startswith("rex 43\n")
    assert t["end"]["reason"] == "exception"
    assert "runtime_error" in t["end"]["message"]
    assert [s["stack"][-1]["ret"]["v"] for s in t["steps"]
            if s["ev"] == "return" and t["frames"][s["stack"][-1]["id"]]["name"] == "sum"] == [43]

    at = [s for s in t["steps"] if s["line"] == 42 and s["ev"] == "line"][0]
    main = top_vars(at)
    assert [i["v"] for i in heap_obj(at, main["nums"])["items"]] == [4, 8, 15, 16]
    head = heap_obj(at, main["head"])
    assert head["type"] == "Node" and dict(head["fields"])["val"] == {"k": "int", "v": 1}
    dog = heap_obj(at, main["d"])
    assert dict(dog["fields"]) == {"name": {"k": "str", "v": "rex"}, "legs": {"k": "int", "v": 4}, "tricks": {"k": "int", "v": 2}}
    # main keeps one frame identity across calls into libstdc++
    assert len({s["stack"][0]["id"] for s in steps_in(t, "main")}) == 1
    assert any(s["ev"] == "exception" and "runtime_error" in s["exc"]["type"] for s in t["steps"])
