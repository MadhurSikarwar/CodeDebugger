export interface Example {
  id: string;
  title: string;
  category: "Basics" | "Recursion" | "Data structures" | "Algorithms" | "Python model";
  blurb: string;
  code: string;
  stdin?: string;
  /** suggested watch expressions */
  watches?: string[];
}

const ex = (e: Example) => ({ ...e, code: e.code.replace(/^\n/, "") });

export const EXAMPLES: Example[] = [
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

export const DEFAULT_EXAMPLE = EXAMPLES[0];
