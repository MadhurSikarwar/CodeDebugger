/**
 * CodeLens trace schema — the contract between language adapters and the UI.
 *
 * An adapter runs a program once and records a full memory snapshot at every
 * step. The UI never talks to a live process: stepping, time travel, and
 * animation are all derived from this immutable trace.
 *
 * The Python producer lives in server/codelens/adapters/python/worker.py.
 */

// ── Values ──────────────────────────────────────────────────────────────────

/** A slot's content: an inline primitive, or a pointer to a heap object. */
export type Value =
  | { k: "none" }
  | { k: "bool"; v: boolean }
  /** `v` is a string when the integer exceeds JavaScript's safe range */
  | { k: "int"; v: number | string }
  /** `v` is null for inf / nan; `r` is the language's own repr */
  | { k: "float"; v: number | null; r: string }
  /** `cut` holds the original length when the string was truncated */
  | { k: "str"; v: string; cut?: number }
  /** other value types rendered inline (complex, bytes, ...) */
  | { k: "prim"; type: string; r: string }
  | { k: "ref"; id: number };

export type RefValue = Extract<Value, { k: "ref" }>;

// ── Heap objects ────────────────────────────────────────────────────────────

export interface SequenceObject {
  kind: "list" | "tuple" | "set";
  type: string;
  items: Value[];
  /** elements not included because of the per-container limit */
  more: number;
  /** namedtuple field labels */
  fieldNames?: string[];
}

export interface DictObject {
  kind: "dict";
  type: string;
  entries: [Value, Value][];
  more: number;
}

export interface InstanceObject {
  kind: "instance";
  type: string;
  fields: [string, Value][];
}

export interface ClassObject {
  kind: "class";
  type: "type";
  name: string;
  bases: string[];
  attrs: [string, Value][];
}

export interface FunctionObject {
  kind: "function";
  type: "function";
  name: string;
  qualname: string;
  params: string[];
  /** definition line, when defined in user code */
  line?: number;
  /** id of the frame a closure was created in */
  parent?: string;
}

export interface ModuleObject {
  kind: "module";
  type: "module";
  name: string;
}

export interface OtherObject {
  kind: "other";
  type: string;
  repr: string;
}

export type HeapObject =
  | SequenceObject
  | DictObject
  | InstanceObject
  | ClassObject
  | FunctionObject
  | ModuleObject
  | OtherObject;

export type HeapKind = HeapObject["kind"];

// ── Steps ───────────────────────────────────────────────────────────────────

export interface FrameSnapshot {
  /** "global" for the module frame, otherwise unique per invocation */
  id: string;
  /** line currently executing in this frame (call site for non-top frames) */
  line: number;
  vars: [string, Value][];
  /** present on the top frame of a "return" / "yield" step */
  ret?: Value;
}

export type StepEvent =
  | "call"      // a frame was just pushed; line = definition line
  | "line"      // about to execute `line` in the top frame
  | "return"    // top frame is returning `ret`
  | "yield"     // generator frame is suspending with `ret`
  | "resume"    // generator frame resumed
  | "exception" // an exception was raised / is propagating in the top frame
  | "uncaught"  // final step: the program died with an exception
  | "finish";   // final step: the program completed

export type WatchResult = { val: Value } | { err: string };

export interface Step {
  line: number;
  ev: StepEvent;
  /** bottom (global) → top (currently executing) */
  stack: FrameSnapshot[];
  /** every object reachable from the stack, keyed by stable object id */
  heap: Record<string, HeapObject>;
  /** length of Trace.stdout produced so far */
  out: number;
  exc?: { type: string; msg: string };
  /** watch expression results, aligned with Trace.watches */
  w?: WatchResult[];
  /** a conditional breakpoint on this line evaluated truthy */
  bp?: boolean;
}

// ── Frame metadata (one entry per invocation) ───────────────────────────────

export interface FrameMeta {
  name: string;
  fn: string;
  /** [param, short text] captured at call time */
  args: [string, string][];
  defLine: number;
  callStep: number;
  caller: string | null;
  kind: "module" | "function" | "class" | "generator";
  /** short text of the return value */
  ret?: string;
  /** step index at which the frame returned (or was unwound) */
  retStep?: number;
  /** popped by a propagating exception rather than a return */
  unwound?: boolean;
  yields?: number;
  lastYield?: string;
}

// ── Whole trace ─────────────────────────────────────────────────────────────

export type EndReason =
  | "finished"
  | "exception"
  | "exit"
  | "step_limit"
  | "timeout"
  | "size_limit"
  | "compile_error"
  | "crash";

export interface TraceEnd {
  reason: EndReason;
  message?: string;
  traceback?: string;
  line?: number | null;
  exitCode?: number;
}

export interface CompileError {
  type: string;
  msg: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
}

export interface Trace {
  language: string;
  steps: Step[];
  frames: Record<string, FrameMeta>;
  stdout: string;
  stderrRanges: [number, number][];
  end: TraceEnd;
  watches: string[];
  stats: { steps: number; durationMs: number; maxDepth: number; calls: number };
  compileError: CompileError | null;
}

// ── API ─────────────────────────────────────────────────────────────────────

export interface BreakpointSpec {
  line: number;
  condition?: string | null;
}

export interface RunRequest {
  language: string;
  code: string;
  stdin: string;
  maxSteps: number;
  timeoutSec: number;
  watches: string[];
  breakpoints: BreakpointSpec[];
}

export interface LanguageInfo {
  id: string;
  name: string;
  version: string;
  monaco: string;
  extension: string;
  features: string[];
  /** false when the server lacks the toolchain (compiler, runtime, debugger) */
  available: boolean;
  reason?: string | null;
}
