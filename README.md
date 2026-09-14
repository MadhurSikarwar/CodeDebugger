# CodeLens — Code Animator & Time-Travel Debugger

Watch a program run. CodeLens records every step of a **Python, JavaScript, TypeScript, Java, C or C++**
program and animates its memory: stack frames being pushed and popped, variables changing, objects appearing
on the heap, and the pointers between them — with a debugger that steps **backwards** as easily as forwards.

## Languages

| Language | How it's recorded | Needs on the server | Watches & conditional breakpoints |
| --- | --- | --- | --- |
| Python | `sys.settrace` in a separate interpreter | Python 3.11+ | ✓ |
| JavaScript | source instrumented with recording hooks, run in Node | Node 18+ (`npm install` for the parser) | ✓ |
| TypeScript | same as JavaScript, types stripped after instrumenting | Node 18+ | ✓ |
| Java | Java Debug Interface (JDI) driving a second JVM | JDK 17+ (`javac`, `java`) | — (breakpoints ✓) |
| C | gdb/MI + direct memory reads, `malloc`/`free` tracking | gcc + gdb | ✓ |
| C++ | same as C, plus `new`/`delete`, `std::vector`, `std::string`, exceptions | g++ + gdb | ✓ |

The language menu shows which toolchains the server found and their versions. Languages whose toolchain is
missing are listed with the reason.

What each language shows:
- **Python** — lists, dicts, sets, tuples, class instances, closures, generators, exceptions
- **JavaScript / TypeScript** — arrays, objects, class instances, `Map`/`Set`, closures, `this`, generators, `async`/`await` suspension, thrown errors
- **Java** — arrays, objects, `ArrayList`/`LinkedList`/`ArrayDeque`/`HashMap`/`TreeMap`/`HashSet`…, static fields, recursion, caught and uncaught exceptions, `Scanner` input
- **C / C++** — stack arrays, structs and classes (with inherited fields), pointers drawn as arrows (including pointers into stack arrays), heap blocks from `malloc`/`calloc`/`realloc`/`new` sized correctly, **dangling pointers after `free`/`delete`**, segmentation faults, `std::vector`, `std::string`, C++ exceptions

## Features

**Memory visualization**
- Call stack drawn as a real stack: frames push and pop with animation, stack-pointer marker, depth, parameters, return values
- Heap objects as cards laid out on a grid; curved pointer arrows from variables and fields to what they reference; hover to trace
- Aliasing made visible (two names, one object), object identity (`#id`) on every card
- Changed values flash, new variables and objects pop in, re-aimed pointers redraw
- Index variables (`i`, `j`, `lo`, `hi`, `mid`…) shown as sliding pointers under the arrays they index
- Bar-chart view for numeric arrays (sorting algorithms come alive)
- Binary trees drawn as sideways trees; linked lists as chains
- Values spelled in the program's own language (`None`/`True`/`'a'` vs `null`/`true`/`"a"` vs `NULL`/`nullptr`)
- Focus mode (`F`) lets the memory view fill the window

**Time-travel debugging**
- Step forward/back, step over/out in both directions, continue / reverse-continue to breakpoints
- Breakpoints with conditions, run-to-line forwards or backwards, stop on exceptions
- Watch expressions evaluated at *every* step, with a clickable change history
- Variable history: click any variable to see every value it held in that call, which line set it, a sparkline for numbers, and prev/next-change jumps
- Timeline scrubber showing stack depth over time, exceptions, output, breakpoint hits
- Playback at 0.5–32 steps/second

**Editor & learning aids**
- Monaco editor with next-line / just-ran / call-site highlights, inline variable values, return values, line execution heat
- Plain-language narration of every step ("`fact` returns `6` — its frame will be popped")
- **Predict mode**: pauses before a variable changes or a function returns and asks what will happen, then reveals the step and keeps score
- Friendly explanations for common errors in every language (`IndexError`, `NullPointerException`, `Cannot read properties of undefined`, segmentation faults, missing `;`…)
- Call tree of every invocation, revealed as execution reaches it; click a call to jump there
- Program output synced to the playhead, stdin for `input()` / `prompt()` / `Scanner` / `scanf` / `cin`
- 40+ built-in examples across the six languages, your own saved programs, shareable links, dark/light theme

## Quick start

Requirements: Node 18+, Python 3.11+. Optional: a JDK 17+ for Java; gcc/g++ and gdb for C/C++.

```bash
# one-time setup
npm install
cd server
python -m venv .venv
.venv\Scripts\activate            # Windows   (source .venv/bin/activate on macOS/Linux)
pip install -r requirements-dev.txt
cd ..

# run backend (:8000) + frontend (:5173) together
npm run dev
```

Open http://localhost:5173.

For a single-process setup, `npm run build` then `npm start` — the backend serves the built app on http://localhost:8000.

## Tests

```bash
npm test            # frontend logic tests (vitest) + tracer/API tests for every language (pytest)
npm run typecheck
```

Tracer tests for a language are skipped automatically when its toolchain is missing.

## How it works

```
 editor ──POST /api/run──▶ FastAPI ──▶ language adapter ──spawns──▶ tracer process
                                                                     records a full snapshot per step:
                                                                     stack, reachable heap, output
 UI ◀──────────────── trace JSON (gzip) ◀──────────────────────────────┘
 └─ stepping, rewinding, animation = moving a playhead over the recorded snapshots
```

Every adapter produces the same language-neutral trace (`packages/core/src/trace.ts`), so all views work for
every language.

- **Python** — `server/codelens/adapters/python/worker.py`: `sys.settrace` with step/time/output/size limits;
  a depth guard injected into user functions raises `RecursionError` inside user code so tracing stays alive.
- **JavaScript / TypeScript** — `adapters/javascript/tracer.js`: parses with the TypeScript compiler, inserts a
  hook before every statement and loop condition and enter/return/exit hooks around every function (each hook
  carries a closure reading the variables in scope, so frames always show live values), transpiles to
  CommonJS and runs it in Node.
- **Java** — `adapters/java/CodeLensTracer.java`: compiles with `javac -g`, launches the program under JDI,
  records on method entry/exit, line steps and exceptions; `java.util` collections are decoded from their
  internal fields. I/O goes through files so output lines up with steps exactly.
- **C / C++** — `adapters/c/gdb_tracer.py`: a breakpoint on every source line from the line table (so loop
  conditions are steps), return values read from the ABI register at each function epilogue, and allocator
  breakpoints on the program's import stubs to learn heap block sizes. Each step is **one** pipelined gdb/MI
  round trip; values are then read directly from the stopped process's memory using struct layouts learned
  from gdb once per type.

Programs run in separate processes with limits, which protects the server from crashes and infinite loops.
It is **not** a security sandbox — don't expose this server to untrusted users as-is.

### Windows note (C/C++)

Windows 11 **Smart App Control** blocks many freshly compiled, unsigned programs from starting. When it
blocks a C/C++ program, CodeLens reports it clearly instead of failing silently. To trace C/C++ reliably on such
a PC, Smart App Control has to be turned off (Windows Security → App & browser control) — or run CodeLens on
Linux/macOS.

## Project structure

```
packages/
  core/src/trace.ts                 trace schema shared by adapters and UI
  frontend/src/
    components/editor/              Monaco integration
    components/visualizer/          memory view, stack, heap, arrows, call tree, console, watches, history, predict
    components/controls|timeline/   transport bar and scrubber
    lib/                            languages, navigation, diff, heap layout, narration, history, quiz, error hints (+ tests)
    stores/                         execution (per-language drafts), settings, UI, saved programs, quiz score
server/
  codelens/adapters/python/         settrace worker
  codelens/adapters/javascript/     instrumenting Node tracer (JS + TS)
  codelens/adapters/java/           JDI tracer + in-JVM runner
  codelens/adapters/c/              gdb/MI tracer, MI + value parsers, process memory reader
  codelens/api/routes.py            /api/run, /api/languages, /api/health
  tests/                            tracer tests per language + API tests
scripts/dev.mjs                     starts both servers
```

## Adding a language

Implement `LanguageAdapter.run()` in `server/codelens/adapters/<lang>/` so it returns the trace schema, register
it in `server/codelens/adapters/registry.py`, and add its presentation rules to
`packages/frontend/src/lib/languages.ts` (plus examples in `lib/examples.ts`). Natural next candidates:
Go (Delve's JSON-RPC API), Rust (gdb/lldb, reusing the C tracer), C# (the .NET debugger protocol).
