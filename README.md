# CodeLens — Code Animator & Time-Travel Debugger

Watch a program run. CodeLens records every step of a Python program and animates its memory: stack
frames being pushed and popped, variables changing, objects appearing on the heap, and the pointers
between them — with a debugger that steps **backwards** as easily as forwards.

## Features

**Memory visualization**
- Call stack drawn as a real stack: frames push and pop with animation, stack-pointer marker, depth, parameters, return values
- Heap objects as cards — lists, tuples, sets, dicts, class instances, classes, closures — laid out on a grid
- Curved pointer arrows from variables and fields to the objects they reference; hover any pointer or object to trace it
- Aliasing made visible (two names, one object), object identity (`#id`) on every card
- Changed values flash, new variables and objects pop in, re-aimed pointers redraw
- Index variables (`i`, `j`, `lo`, `hi`, `mid`…) shown as sliding pointers under the lists they index
- Bar-chart view for numeric lists (sorting algorithms come alive)
- Binary trees drawn as sideways trees (left subtree along the row, right subtree below); linked lists as chains
- Closures show which call's frame they captured
- Focus mode (`F`) lets the memory view fill the window

**Time-travel debugging**
- Step forward/back, step over/out in both directions, continue / reverse-continue to breakpoints
- Breakpoints with conditions (`i == 3`), run-to-line forwards or backwards, stop on exceptions
- Watch expressions evaluated at *every* step, with a clickable change history
- Variable history: click any variable to see every value it held in that call, which line set it, a sparkline for numbers, and prev/next-change jumps
- Timeline scrubber showing stack depth over time (recursion looks like mountains), exceptions, output, breakpoint hits
- Playback at 0.5–32 steps/second

**Editor & learning aids**
- Monaco editor with next-line / just-ran / call-site highlights, inline variable values, return values, line execution heat
- Plain-language narration of every step ("`fact` returns `6` — its frame will be popped")
- **Predict mode**: pauses before a variable changes or a function returns and asks what will happen, then reveals the step and keeps score
- Friendly explanations for common errors (`IndexError`, `NoneType`, `NameError`, `RecursionError`, missing `:` …)
- Call tree of every invocation, revealed as execution reaches it; click a call to jump there
- Program output synced to the playhead, stdin for `input()`, user-only tracebacks
- 17 built-in examples, your own saved programs, shareable links, dark/light theme

## Quick start

Requirements: Node 18+, Python 3.11+.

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
npm test            # frontend logic tests (vitest) + backend tracer/API tests (pytest)
npm run typecheck
```

## How it works

```
 editor ──POST /api/run──▶ FastAPI ──spawns──▶ python worker.py (separate process)
                                                 sys.settrace records a full snapshot
                                                 per step: stack, reachable heap, output
 UI ◀──────── trace JSON (gzip) ◀────────────────┘
 └─ stepping, rewinding, animation = moving a playhead over the recorded snapshots
```

- **Recorder** — `server/codelens/adapters/python/worker.py`. Runs user code under `sys.settrace` in its own
  interpreter with step, time, output and trace-size limits. Objects get stable ids so the UI can animate them
  across steps. A depth guard injected into user functions raises `RecursionError` inside user code (tracing
  stays alive) instead of letting the tracer itself overflow.
- **Trace contract** — `packages/core/src/trace.ts`. Language-neutral; a new language adapter only has to
  produce this schema.
- **UI** — `packages/frontend`. React + Zustand + Framer Motion. Pure logic lives in `src/lib`
  (navigation, diffing, heap layout, narration, call tree) and is unit-tested against real recorded traces.

Programs run in a separate process with limits, which protects the server from crashes and infinite loops.
It is **not** a security sandbox — don't expose this server to untrusted users as-is.

## Project structure

```
packages/
  core/src/trace.ts                 trace schema shared by adapters and UI
  frontend/src/
    components/editor/              Monaco integration
    components/visualizer/          memory view, stack, heap, arrows, call tree, console, watches
    components/controls|timeline/   transport bar and scrubber
    lib/                            navigation, diff, heap layout, narration, history, quiz, error hints (+ tests)
    stores/                         execution, settings, UI, saved programs, quiz score
server/
  codelens/adapters/python/         worker (recorder) + adapter (process management)
  codelens/api/routes.py            /api/run, /api/languages, /api/health
  tests/                            tracer and API tests
scripts/dev.mjs                     starts both servers
```

## Adding a language

Implement `LanguageAdapter.run()` in `server/codelens/adapters/<lang>/` so it returns the trace schema, and
register it in `server/codelens/adapters/registry.py`. Candidates: C/C++ via GDB/MI, Java via JDI,
JavaScript via the V8 inspector protocol.
