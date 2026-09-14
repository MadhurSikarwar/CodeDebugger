import type { LanguageId } from "./languages";

export interface Example {
  id: string;
  language: LanguageId;
  title: string;
  category: string;
  blurb: string;
  code: string;
  stdin?: string;
  /** suggested watch expressions */
  watches?: string[];
}

const ex = (e: Omit<Example, "language"> & { language?: LanguageId }): Example => ({
  ...e,
  language: e.language ?? "python",
  code: e.code.replace(/^\n/, ""),
});

const PYTHON_EXAMPLES: Example[] = [
  ex({
    id: "welcome",
    title: "Welcome tour",
    category: "Basics",
    blurb: "Variables, a list, a function call and a return value.",
    code: `
# Welcome to CodeLens! Press Run (Ctrl+Enter), then step with ← → or Play.
# Watch the call stack on the left of the memory view and the heap on the right.

def average(values):
    total = 0
    for v in values:
        total += v
    return total / len(values)

scores = [88, 92, 79, 95]
best = max(scores)
mean = average(scores)
report = {"best": best, "mean": mean}
print(f"best={best}, mean={mean:.1f}")
`,
  }),
  ex({
    id: "aliasing",
    title: "Aliasing vs copying",
    category: "Python model",
    blurb: "Two names, one list — and how copy() breaks the link.",
    code: `
a = [1, 2, 3]
b = a            # b points at the SAME list
b.append(4)      # ...so a sees the change too

c = a.copy()     # a brand-new list
c.append(5)

grid = [[0] * 3] * 3       # classic bug: three pointers to one row
grid[0][0] = 9
safe = [[0] * 3 for _ in range(3)]
safe[0][0] = 9
print(a, c)
print(grid)
print(safe)
`,
  }),
  ex({
    id: "factorial",
    title: "Factorial recursion",
    category: "Recursion",
    blurb: "Watch frames pile up on the stack and unwind with return values.",
    code: `
def factorial(n):
    if n <= 1:
        return 1
    return n * factorial(n - 1)

result = factorial(5)
print(result)
`,
  }),
  ex({
    id: "fib",
    title: "Fibonacci call tree",
    category: "Recursion",
    blurb: "Exponential recursion — open the Call Tree tab.",
    code: `
def fib(n):
    if n < 2:
        return n
    return fib(n - 1) + fib(n - 2)

print(fib(5))
`,
  }),
  ex({
    id: "hanoi",
    title: "Tower of Hanoi",
    category: "Recursion",
    blurb: "Three pegs as lists; every move mutates the heap.",
    code: `
def hanoi(n, src, dst, via, pegs):
    if n == 0:
        return
    hanoi(n - 1, src, via, dst, pegs)
    disk = pegs[src].pop()
    pegs[dst].append(disk)
    hanoi(n - 1, via, dst, src, pegs)

pegs = {"A": [3, 2, 1], "B": [], "C": []}
hanoi(3, "A", "C", "B", pegs)
print(pegs)
`,
  }),
  ex({
    id: "linked-list",
    title: "Linked list: build & reverse",
    category: "Data structures",
    blurb: "Pointer rewiring, one arrow at a time.",
    code: `
class Node:
    def __init__(self, value, next=None):
        self.value = value
        self.next = next

def build(values):
    head = None
    for v in reversed(values):
        head = Node(v, head)
    return head

def reverse(head):
    prev = None
    current = head
    while current:
        nxt = current.next
        current.next = prev
        prev = current
        current = nxt
    return prev

head = build([1, 2, 3, 4])
head = reverse(head)
`,
  }),
  ex({
    id: "bst",
    title: "Binary search tree",
    category: "Data structures",
    blurb: "Recursive insert and in-order traversal.",
    code: `
class TreeNode:
    def __init__(self, key):
        self.key = key
        self.left = None
        self.right = None

def insert(node, key):
    if node is None:
        return TreeNode(key)
    if key < node.key:
        node.left = insert(node.left, key)
    else:
        node.right = insert(node.right, key)
    return node

def inorder(node, out):
    if node:
        inorder(node.left, out)
        out.append(node.key)
        inorder(node.right, out)

root = None
for k in [8, 3, 10, 1, 6]:
    root = insert(root, k)

keys = []
inorder(root, keys)
print(keys)
`,
  }),
  ex({
    id: "stack-queue",
    title: "Stack & queue",
    category: "Data structures",
    blurb: "Balanced brackets with a list-as-stack, BFS order with deque.",
    code: `
from collections import deque

def balanced(text):
    stack = []
    pairs = {")": "(", "]": "[", "}": "{"}
    for ch in text:
        if ch in "([{":
            stack.append(ch)
        elif ch in pairs:
            if not stack or stack.pop() != pairs[ch]:
                return False
    return not stack

print(balanced("{[()()]}"))

queue = deque(["a"])
graph = {"a": ["b", "c"], "b": ["d"], "c": ["d"], "d": []}
seen = {"a"}
order = []
while queue:
    node = queue.popleft()
    order.append(node)
    for nxt in graph[node]:
        if nxt not in seen:
            seen.add(nxt)
            queue.append(nxt)
print(order)
`,
  }),
  ex({
    id: "bubble",
    title: "Bubble sort",
    category: "Algorithms",
    blurb: "Index pointers i and j slide across the array. Try bar view.",
    watches: ["nums[j] > nums[j + 1] if j + 1 < len(nums) else None"],
    code: `
def bubble_sort(nums):
    n = len(nums)
    for i in range(n):
        swapped = False
        for j in range(n - 1 - i):
            if nums[j] > nums[j + 1]:
                nums[j], nums[j + 1] = nums[j + 1], nums[j]
                swapped = True
        if not swapped:
            break
    return nums

data = [5, 1, 4, 2, 8, 3]
bubble_sort(data)
print(data)
`,
  }),
  ex({
    id: "binary-search",
    title: "Binary search",
    category: "Algorithms",
    blurb: "lo, mid and hi close in on the target.",
    code: `
def binary_search(arr, target):
    lo, hi = 0, len(arr) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if arr[mid] == target:
            return mid
        if arr[mid] < target:
            lo = mid + 1
        else:
            hi = mid - 1
    return -1

arr = [2, 5, 8, 12, 16, 23, 38, 56, 72, 91]
print(binary_search(arr, 23))
`,
  }),
  ex({
    id: "merge-sort",
    title: "Merge sort",
    category: "Algorithms",
    blurb: "Divide and conquer with fresh lists at every level.",
    code: `
def merge_sort(xs):
    if len(xs) <= 1:
        return xs
    mid = len(xs) // 2
    left = merge_sort(xs[:mid])
    right = merge_sort(xs[mid:])
    merged = []
    i = j = 0
    while i < len(left) and j < len(right):
        if left[i] <= right[j]:
            merged.append(left[i])
            i += 1
        else:
            merged.append(right[j])
            j += 1
    merged.extend(left[i:])
    merged.extend(right[j:])
    return merged

print(merge_sort([6, 2, 9, 1, 5, 3]))
`,
  }),
  ex({
    id: "classes",
    title: "Classes & inheritance",
    category: "Python model",
    blurb: "Instances, class objects, self, and super().",
    code: `
class Account:
    interest = 0.02

    def __init__(self, owner, balance=0):
        self.owner = owner
        self.balance = balance

    def deposit(self, amount):
        self.balance += amount
        return self.balance

class Savings(Account):
    def __init__(self, owner, balance, goal):
        super().__init__(owner, balance)
        self.goal = goal

    def progress(self):
        return self.balance / self.goal

acct = Savings("Ada", 100, 500)
acct.deposit(150)
print(f"{acct.owner}: {acct.progress():.0%} of goal")
`,
  }),
  ex({
    id: "closures",
    title: "Closures",
    category: "Python model",
    blurb: "A function that remembers the frame it was born in.",
    code: `
def make_counter(start):
    count = start
    def increment(step=1):
        nonlocal count
        count += step
        return count
    return increment

tick = make_counter(10)
tick()
tick(5)
double = lambda x: x * 2
print(double(tick()))
`,
  }),
  ex({
    id: "exceptions",
    title: "Exceptions",
    category: "Basics",
    blurb: "An exception propagates up the stack until something catches it.",
    code: `
def parse_age(text):
    age = int(text)
    if age < 0:
        raise ValueError("age cannot be negative")
    return age

def load(entries):
    ages = []
    for e in entries:
        try:
            ages.append(parse_age(e))
        except ValueError as err:
            print("skipping", repr(e), "->", err)
        finally:
            print("checked", e)
    return ages

print(load(["31", "abc", "-4", "18"]))
`,
  }),
  ex({
    id: "generators",
    title: "Generators",
    category: "Python model",
    blurb: "A frame that pauses at yield and resumes later.",
    code: `
def countdown(n):
    while n > 0:
        yield n
        n -= 1
    print("liftoff!")

for value in countdown(3):
    print(value)

squares = (x * x for x in range(4))
total = sum(squares)
`,
  }),
  ex({
    id: "input",
    title: "Reading input",
    category: "Basics",
    blurb: "input() reads lines from the Input tab.",
    stdin: "Ada\n3\n",
    code: `
name = input("What's your name? ")
times = int(input("How many greetings? "))
for i in range(times):
    print(f"{i + 1}. Hello, {name}!")
`,
  }),
  ex({
    id: "matrix",
    title: "Matrix walk",
    category: "Data structures",
    blurb: "Lists of lists and a spiral traversal.",
    code: `
def spiral(m):
    out = []
    top, bottom, left, right = 0, len(m) - 1, 0, len(m[0]) - 1
    while top <= bottom and left <= right:
        for c in range(left, right + 1):
            out.append(m[top][c])
        top += 1
        for r in range(top, bottom + 1):
            out.append(m[r][right])
        right -= 1
        if top <= bottom:
            for c in range(right, left - 1, -1):
                out.append(m[bottom][c])
            bottom -= 1
        if left <= right:
            for r in range(bottom, top - 1, -1):
                out.append(m[r][left])
            left += 1
    return out

matrix = [[1, 2, 3], [4, 5, 6], [7, 8, 9]]
print(spiral(matrix))
`,
  }),
];

const JAVASCRIPT_EXAMPLES: Example[] = [
  ex({
    id: "js-welcome",
    language: "javascript",
    title: "Welcome tour",
    category: "Basics",
    blurb: "let/const, arrays, objects, a function call and a return value.",
    code: `
// Press Run (Ctrl+Enter), then step with ← → or Play.
function average(values) {
  let total = 0;
  for (const v of values) {
    total += v;
  }
  return total / values.length;
}

const scores = [88, 92, 79, 95];
const best = Math.max(...scores);
const mean = average(scores);
const report = { best, mean, passed: mean > 60 };
console.log(\`best=\${best}, mean=\${mean}\`);
`,
  }),
  ex({
    id: "js-references",
    language: "javascript",
    title: "References vs copies",
    category: "Language model",
    blurb: "Two variables, one array — and how spread makes a copy.",
    code: `
const a = [1, 2, 3];
const b = a;          // same array
b.push(4);            // visible through a too

const c = [...a];     // a new array
c.push(5);

const user = { name: "Ada", tags: ["math"] };
const shallow = { ...user };   // new object, SAME tags array
shallow.tags.push("code");
console.log(a, c, user.tags);
`,
  }),
  ex({
    id: "js-closures",
    language: "javascript",
    title: "Closures",
    category: "Language model",
    blurb: "A function that keeps its creating scope alive.",
    code: `
function makeCounter(start) {
  let count = start;
  return function increment(step = 1) {
    count += step;
    return count;
  };
}

const tick = makeCounter(10);
tick();
tick(5);
const double = (x) => x * 2;
console.log(double(tick()));
`,
  }),
  ex({
    id: "js-linked-list",
    language: "javascript",
    title: "Linked list class",
    category: "Data structures",
    blurb: "Classes, this, and pointer rewiring to reverse a list.",
    code: `
class Node {
  constructor(value, next = null) {
    this.value = value;
    this.next = next;
  }
}

function reverse(head) {
  let prev = null;
  let current = head;
  while (current) {
    const next = current.next;
    current.next = prev;
    prev = current;
    current = next;
  }
  return prev;
}

let head = new Node(1, new Node(2, new Node(3)));
head = reverse(head);
`,
  }),
  ex({
    id: "js-recursion",
    language: "javascript",
    title: "Fibonacci recursion",
    category: "Recursion",
    blurb: "Frames pile up and unwind — open the Call tree tab.",
    code: `
function fib(n) {
  if (n < 2) return n;
  return fib(n - 1) + fib(n - 2);
}

console.log(fib(5));
`,
  }),
  ex({
    id: "js-sort",
    language: "javascript",
    title: "Insertion sort",
    category: "Algorithms",
    blurb: "Index pointers i and j move through the array. Try bar view.",
    code: `
function insertionSort(arr) {
  for (let i = 1; i < arr.length; i++) {
    const key = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > key) {
      arr[j + 1] = arr[j];
      j--;
    }
    arr[j + 1] = key;
  }
  return arr;
}

const data = [5, 2, 9, 1, 6];
insertionSort(data);
console.log(data);
`,
  }),
  ex({
    id: "js-map-set",
    language: "javascript",
    title: "Map, Set & async",
    category: "Language model",
    blurb: "Word counts with a Map, then an await that suspends a frame.",
    code: `
const words = "the cat and the hat and the bat".split(" ");
const counts = new Map();
for (const w of words) {
  counts.set(w, (counts.get(w) ?? 0) + 1);
}
const unique = new Set(words);

async function slowDouble(x) {
  await null;          // the frame is suspended here
  return x * 2;
}

slowDouble(21).then((v) => console.log("async result", v));
console.log("unique words:", unique.size);
`,
  }),
  ex({
    id: "js-errors",
    language: "javascript",
    title: "Errors & try/catch",
    category: "Basics",
    blurb: "A thrown error unwinds frames until a catch handles it.",
    code: `
function parseAge(text) {
  const age = Number(text);
  if (Number.isNaN(age)) {
    throw new TypeError(\`not a number: \${text}\`);
  }
  return age;
}

const ages = [];
for (const entry of ["31", "abc", "18"]) {
  try {
    ages.push(parseAge(entry));
  } catch (err) {
    console.log("skipping:", err.message);
  }
}
console.log(ages);
`,
  }),
];

const TYPESCRIPT_EXAMPLES: Example[] = [
  ex({
    id: "ts-stack",
    language: "typescript",
    title: "Generic stack",
    category: "Data structures",
    blurb: "A typed Stack<T> class — balanced brackets check.",
    code: `
class Stack<T> {
  private items: T[] = [];

  push(item: T): void {
    this.items.push(item);
  }

  pop(): T | undefined {
    return this.items.pop();
  }

  get size(): number {
    return this.items.length;
  }
}

function balanced(text: string): boolean {
  const stack = new Stack<string>();
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  for (const ch of text) {
    if ("([{".includes(ch)) {
      stack.push(ch);
    } else if (ch in pairs) {
      if (stack.pop() !== pairs[ch]) return false;
    }
  }
  return stack.size === 0;
}

console.log(balanced("{[()()]}"));
`,
  }),
  ex({
    id: "ts-interfaces",
    language: "typescript",
    title: "Interfaces & classes",
    category: "Language model",
    blurb: "Types disappear at runtime; objects and this don't.",
    code: `
interface Shape {
  name: string;
  area(): number;
}

class Circle implements Shape {
  name = "circle";
  constructor(private radius: number) {}
  area(): number {
    return Math.PI * this.radius ** 2;
  }
}

class Rect implements Shape {
  name = "rect";
  constructor(private w: number, private h: number) {}
  area(): number {
    return this.w * this.h;
  }
}

const shapes: Shape[] = [new Circle(1), new Rect(2, 3)];
let total = 0;
for (const s of shapes) {
  total += s.area();
}
console.log(total.toFixed(2));
`,
  }),
  ex({
    id: "ts-bst",
    language: "typescript",
    title: "Binary search tree",
    category: "Data structures",
    blurb: "Recursive insert into a typed tree — drawn as a tree.",
    code: `
class TreeNode {
  left: TreeNode | null = null;
  right: TreeNode | null = null;
  constructor(public key: number) {}
}

function insert(node: TreeNode | null, key: number): TreeNode {
  if (node === null) return new TreeNode(key);
  if (key < node.key) node.left = insert(node.left, key);
  else node.right = insert(node.right, key);
  return node;
}

let root: TreeNode | null = null;
for (const k of [8, 3, 10, 1, 6]) {
  root = insert(root, k);
}
`,
  }),
  ex({
    id: "ts-binary-search",
    language: "typescript",
    title: "Binary search",
    category: "Algorithms",
    blurb: "lo, mid and hi close in on the target.",
    code: `
function binarySearch(arr: number[], target: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (arr[mid] === target) return mid;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

const sorted = [2, 5, 8, 12, 16, 23, 38, 56, 72, 91];
console.log(binarySearch(sorted, 23));
`,
  }),
];

const JAVA_EXAMPLES: Example[] = [
  ex({
    id: "java-welcome",
    language: "java",
    title: "Welcome tour",
    category: "Basics",
    blurb: "main, an array, a static method call and its return value.",
    code: `
public class Main {
    static double average(int[] values) {
        int total = 0;
        for (int v : values) {
            total += v;
        }
        return (double) total / values.length;
    }

    public static void main(String[] args) {
        int[] scores = {88, 92, 79, 95};
        double mean = average(scores);
        String label = mean > 85 ? "great" : "ok";
        System.out.println("mean=" + mean + " " + label);
    }
}
`,
  }),
  ex({
    id: "java-objects",
    language: "java",
    title: "Objects & references",
    category: "Language model",
    blurb: "new, constructors, this, and two references to one object.",
    code: `
public class Main {
    static class Account {
        String owner;
        int balance;

        Account(String owner, int balance) {
            this.owner = owner;
            this.balance = balance;
        }

        void deposit(int amount) {
            balance += amount;
        }
    }

    public static void main(String[] args) {
        Account a = new Account("Ada", 100);
        Account b = a;          // same object
        b.deposit(50);
        Account c = new Account("Bob", 20);
        System.out.println(a.balance + " " + c.balance);
    }
}
`,
  }),
  ex({
    id: "java-collections",
    language: "java",
    title: "ArrayList & HashMap",
    category: "Data structures",
    blurb: "Word frequency with the collections framework.",
    code: `
import java.util.*;

public class Main {
    public static void main(String[] args) {
        String[] words = "the cat and the hat and the bat".split(" ");
        List<String> unique = new ArrayList<>();
        Map<String, Integer> counts = new TreeMap<>();
        for (String w : words) {
            if (!counts.containsKey(w)) {
                unique.add(w);
            }
            counts.put(w, counts.getOrDefault(w, 0) + 1);
        }
        System.out.println(unique + " " + counts);
    }
}
`,
  }),
  ex({
    id: "java-linked-list",
    language: "java",
    title: "Linked list",
    category: "Data structures",
    blurb: "Build and reverse a singly linked list.",
    code: `
public class Main {
    static class Node {
        int value;
        Node next;
        Node(int value, Node next) {
            this.value = value;
            this.next = next;
        }
    }

    static Node reverse(Node head) {
        Node prev = null;
        Node current = head;
        while (current != null) {
            Node next = current.next;
            current.next = prev;
            prev = current;
            current = next;
        }
        return prev;
    }

    public static void main(String[] args) {
        Node head = new Node(1, new Node(2, new Node(3, null)));
        head = reverse(head);
        System.out.println(head.value);
    }
}
`,
  }),
  ex({
    id: "java-recursion",
    language: "java",
    title: "Factorial recursion",
    category: "Recursion",
    blurb: "Frames stack up and return one by one.",
    code: `
public class Main {
    static long factorial(int n) {
        if (n <= 1) {
            return 1;
        }
        return n * factorial(n - 1);
    }

    public static void main(String[] args) {
        long result = factorial(5);
        System.out.println(result);
    }
}
`,
  }),
  ex({
    id: "java-sort",
    language: "java",
    title: "Selection sort",
    category: "Algorithms",
    blurb: "i and min slide across the array. Try bar view.",
    code: `
public class Main {
    public static void main(String[] args) {
        int[] arr = {29, 10, 14, 37, 13};
        for (int i = 0; i < arr.length - 1; i++) {
            int min = i;
            for (int j = i + 1; j < arr.length; j++) {
                if (arr[j] < arr[min]) {
                    min = j;
                }
            }
            int tmp = arr[i];
            arr[i] = arr[min];
            arr[min] = tmp;
        }
        System.out.println(java.util.Arrays.toString(arr));
    }
}
`,
  }),
  ex({
    id: "java-exceptions",
    language: "java",
    title: "Exceptions & input",
    category: "Basics",
    blurb: "Scanner input, a caught exception and an uncaught one.",
    stdin: "42\nabc\n",
    code: `
import java.util.Scanner;

public class Main {
    static int parse(String text) {
        return Integer.parseInt(text.trim());
    }

    public static void main(String[] args) {
        Scanner in = new Scanner(System.in);
        String first = in.nextLine();
        String second = in.nextLine();
        try {
            System.out.println(parse(first) + parse(second));
        } catch (NumberFormatException e) {
            System.out.println("bad number: " + e.getMessage());
        }
        int[] data = new int[3];
        data[3] = 1;   // ArrayIndexOutOfBoundsException
    }
}
`,
  }),
];

const C_EXAMPLES: Example[] = [
  ex({
    id: "c-pointers",
    language: "c",
    title: "Pointers & arrays",
    category: "Basics",
    blurb: "An array, a pointer into it, and swap through pointers.",
    code: `
#include <stdio.h>

void swap(int *a, int *b) {
    int tmp = *a;
    *a = *b;
    *b = tmp;
}

int main(void) {
    int nums[5] = {4, 8, 15, 16, 23};
    int *p = nums;
    int x = 1, y = 2;
    swap(&x, &y);
    swap(&nums[0], &nums[4]);
    p[1] = 99;
    printf("x=%d y=%d first=%d\\n", x, y, nums[0]);
    return 0;
}
`,
  }),
  ex({
    id: "c-linked-list",
    language: "c",
    title: "Linked list with malloc",
    category: "Data structures",
    blurb: "Heap nodes from malloc, arrows for next, and free() leaves a dangling pointer.",
    code: `
#include <stdio.h>
#include <stdlib.h>

struct Node {
    int value;
    struct Node *next;
};

struct Node *push(struct Node *head, int value) {
    struct Node *node = malloc(sizeof(struct Node));
    node->value = value;
    node->next = head;
    return node;
}

int main(void) {
    struct Node *head = NULL;
    for (int i = 1; i <= 3; i++) {
        head = push(head, i * 10);
    }
    struct Node *second = head->next;
    free(second);          // head->next now dangles
    printf("%d\\n", head->value);
    return 0;
}
`,
  }),
  ex({
    id: "c-dynamic-array",
    language: "c",
    title: "Dynamic array",
    category: "Data structures",
    blurb: "malloc, realloc to grow, and the block size CodeLens tracks.",
    code: `
#include <stdio.h>
#include <stdlib.h>

int main(void) {
    int capacity = 2;
    int size = 0;
    int *data = malloc(capacity * sizeof(int));
    for (int v = 5; v <= 25; v += 5) {
        if (size == capacity) {
            capacity *= 2;
            data = realloc(data, capacity * sizeof(int));
        }
        data[size++] = v;
    }
    printf("size=%d capacity=%d\\n", size, capacity);
    free(data);
    return 0;
}
`,
  }),
  ex({
    id: "c-recursion",
    language: "c",
    title: "Recursion",
    category: "Recursion",
    blurb: "Factorial frames and their return values.",
    code: `
#include <stdio.h>

int factorial(int n) {
    if (n <= 1)
        return 1;
    return n * factorial(n - 1);
}

int main(void) {
    int result = factorial(5);
    printf("%d\\n", result);
    return 0;
}
`,
  }),
  ex({
    id: "c-strings",
    language: "c",
    title: "Strings & structs",
    category: "Basics",
    blurb: "char arrays, a struct array, and scanf input.",
    stdin: "Ada 36\n",
    code: `
#include <stdio.h>
#include <string.h>

struct Person {
    char name[16];
    int age;
};

int main(void) {
    struct Person people[2];
    strcpy(people[0].name, "Grace");
    people[0].age = 45;
    scanf("%15s %d", people[1].name, &people[1].age);
    int older = people[0].age > people[1].age ? 0 : 1;
    printf("%s is older\\n", people[older].name);
    return 0;
}
`,
  }),
  ex({
    id: "c-bubble",
    language: "c",
    title: "Bubble sort",
    category: "Algorithms",
    blurb: "i and j index pointers over an int array. Try bar view.",
    code: `
#include <stdio.h>

int main(void) {
    int arr[6] = {5, 1, 4, 2, 8, 3};
    int n = 6;
    for (int i = 0; i < n - 1; i++) {
        for (int j = 0; j < n - 1 - i; j++) {
            if (arr[j] > arr[j + 1]) {
                int tmp = arr[j];
                arr[j] = arr[j + 1];
                arr[j + 1] = tmp;
            }
        }
    }
    printf("%d %d\\n", arr[0], arr[5]);
    return 0;
}
`,
  }),
  ex({
    id: "c-segfault",
    language: "c",
    title: "Segmentation fault",
    category: "Basics",
    blurb: "Dereferencing NULL — see exactly which pointer was bad.",
    code: `
#include <stdio.h>
#include <stdlib.h>

struct Node {
    int value;
    struct Node *next;
};

int sum(struct Node *node) {
    int total = 0;
    for (int i = 0; i < 3; i++) {
        total += node->value;
        node = node->next;
    }
    return total;
}

int main(void) {
    struct Node *a = malloc(sizeof(struct Node));
    struct Node *b = malloc(sizeof(struct Node));
    a->value = 1;
    a->next = b;
    b->value = 2;
    b->next = NULL;      // only two nodes, but sum() walks three
    printf("%d\\n", sum(a));
    return 0;
}
`,
  }),
];

const CPP_EXAMPLES: Example[] = [
  ex({
    id: "cpp-classes",
    language: "cpp",
    title: "Classes & inheritance",
    category: "Language model",
    blurb: "Constructors, a derived class, and member fields.",
    code: `
#include <iostream>
#include <string>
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
    Dog(string n) : Animal(n, 4), tricks(0) {}
    void learn() {
        tricks++;
    }
};

int main() {
    Dog rex("Rex");
    rex.learn();
    rex.learn();
    Animal &ref = rex;
    cout << ref.name << " knows " << rex.tricks << " tricks" << endl;
    return 0;
}
`,
  }),
  ex({
    id: "cpp-vector",
    language: "cpp",
    title: "vector & references",
    category: "Data structures",
    blurb: "A std::vector passed by reference and by value.",
    code: `
#include <iostream>
#include <vector>
using namespace std;

void addOne(vector<int> &v) {
    for (int i = 0; i < (int)v.size(); i++) {
        v[i] += 1;
    }
}

int sum(vector<int> v) {
    int total = 0;
    for (int x : v) {
        total += x;
    }
    return total;
}

int main() {
    vector<int> nums = {3, 1, 4};
    nums.push_back(1);
    addOne(nums);
    int s = sum(nums);
    cout << s << endl;
    return 0;
}
`,
  }),
  ex({
    id: "cpp-linked-list",
    language: "cpp",
    title: "Linked list with new/delete",
    category: "Data structures",
    blurb: "Nodes on the heap and a dangling pointer after delete.",
    code: `
#include <iostream>
using namespace std;

struct Node {
    int value;
    Node *next;
    Node(int v, Node *n) : value(v), next(n) {}
};

int main() {
    Node *head = nullptr;
    for (int i = 3; i >= 1; i--) {
        head = new Node(i, head);
    }
    Node *second = head->next;
    head->next = second->next;
    delete second;
    for (Node *p = head; p != nullptr; p = p->next) {
        cout << p->value << " ";
    }
    cout << endl;
    return 0;
}
`,
  }),
  ex({
    id: "cpp-recursion",
    language: "cpp",
    title: "Fibonacci recursion",
    category: "Recursion",
    blurb: "Watch the call tree grow.",
    code: `
#include <iostream>
using namespace std;

int fib(int n) {
    if (n < 2) {
        return n;
    }
    return fib(n - 1) + fib(n - 2);
}

int main() {
    int result = fib(5);
    cout << result << endl;
    return 0;
}
`,
  }),
  ex({
    id: "cpp-exceptions",
    language: "cpp",
    title: "Exceptions",
    category: "Basics",
    blurb: "throw, catch, and an exception nobody catches.",
    code: `
#include <iostream>
#include <stdexcept>
using namespace std;

int divide(int a, int b) {
    if (b == 0) {
        throw invalid_argument("division by zero");
    }
    return a / b;
}

int main() {
    try {
        cout << divide(10, 2) << endl;
        cout << divide(1, 0) << endl;
    } catch (const exception &e) {
        cout << "caught: " << e.what() << endl;
    }
    int values[3] = {1, 2, 3};
    cout << divide(values[0], values[1] - 2) << endl;
    return 0;
}
`,
  }),
];

export const EXAMPLES: Example[] = [
  ...PYTHON_EXAMPLES,
  ...JAVASCRIPT_EXAMPLES,
  ...TYPESCRIPT_EXAMPLES,
  ...JAVA_EXAMPLES,
  ...C_EXAMPLES,
  ...CPP_EXAMPLES,
];

export const DEFAULT_EXAMPLE = EXAMPLES[0];

export function defaultExample(language: LanguageId): Example {
  return EXAMPLES.find((e) => e.language === language) ?? DEFAULT_EXAMPLE;
}
