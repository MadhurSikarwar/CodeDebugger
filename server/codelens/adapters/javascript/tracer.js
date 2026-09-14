/**
 * CodeLens JavaScript / TypeScript tracer — runs INSIDE a child Node process.
 *
 * Protocol
 *   argv[2]  path of the trace file to write
 *   stdin    one JSON job: {language, code, stdin, maxSteps, timeoutSec, watches, breakpoints}
 *   env      CODELENS_TS_PATH  path of the `typescript` package (parser + transpiler)
 *
 * How it works
 *   1. Parse the program with the TypeScript compiler (it parses plain JS too).
 *   2. Instrument the *source text*: a hook call before every statement and loop
 *      condition, enter/exit/return hooks around every function body. Each hook
 *      carries its source line and a closure that reads the variables visible at
 *      that point, so frames always show live values.
 *   3. Transpile the instrumented code to CommonJS (strips types, rewrites imports).
 *   4. Run it; every hook records a full snapshot (stack + reachable heap + output
 *      length) in the same trace schema the Python recorder produces.
 *
 * Trace schema: packages/core/src/trace.ts
 */
"use strict";

const fs = require("fs");
const path = require("path");
const util = require("util");
const vm = require("vm");
const Module = require("module");

const tracePath = process.argv[2];
const job = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const ts = require(process.env.CODELENS_TS_PATH || "typescript");

const LANGUAGE = job.language === "typescript" ? "typescript" : "javascript";
const IS_TS = LANGUAGE === "typescript";
const CODE = String(job.code || "");
const MAX_STEPS = Math.max(10, Math.min(Number(job.maxSteps) || 5000, 100000));
const TIMEOUT_MS = Math.max(1, Math.min(Number(job.timeoutSec) || 10, 120)) * 1000;

const MAX_ITEMS = 120;
const MAX_STR = 1000;
const MAX_HEAP_OBJECTS = 400;
const MAX_OUTPUT = 1000000;
const MAX_TRACE_BYTES = 60000000;
const MAX_PROPAGATION_STEPS = 6;
const SHORT_LEN = 48;

// ─────────────────────────────────────────────────────────────────────────────
// Instrumentation
// ─────────────────────────────────────────────────────────────────────────────

const SK = ts.SyntaxKind;

function isFunctionLike(n) {
  return (
    ts.isFunctionDeclaration(n) ||
    ts.isFunctionExpression(n) ||
    ts.isArrowFunction(n) ||
    ts.isMethodDeclaration(n) ||
    ts.isConstructorDeclaration(n) ||
    ts.isGetAccessorDeclaration(n) ||
    ts.isSetAccessorDeclaration(n)
  );
}

function bindingNames(name, out) {
  if (!name) return;
  if (ts.isIdentifier(name)) out.push(name.text);
  else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const el of name.elements) if (!ts.isOmittedExpression(el)) bindingNames(el.name, out);
  }
}

function isTypeOnly(stmt) {
  return (
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt) ||
    (ts.canHaveModifiers(stmt) && (ts.getModifiers(stmt) || []).some((m) => m.kind === SK.DeclareKeyword))
  );
}

/** let/const/class/function/enum names declared directly in a statement list. */
function lexicalNames(statements, out) {
  for (const s of statements) {
    if (isTypeOnly(s)) continue;
    if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) bindingNames(d.name, out);
    } else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isEnumDeclaration(s)) && s.name) {
      out.push(s.name.text);
    }
  }
}

/** `var` declarations anywhere in a function body (they are function-scoped). */
function hoistedVars(node, out) {
  const visit = (n) => {
    if (n !== node && isFunctionLike(n)) return;
    if (ts.isVariableDeclarationList(n) && !(n.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const))) {
      for (const d of n.declarations) bindingNames(d.name, out);
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(node, visit);
}

const scopeCache = new Map();

function scopeNamesOf(n) {
  if (scopeCache.has(n)) return scopeCache.get(n);
  const out = [];
  if (ts.isSourceFile(n)) {
    hoistedVars(n, out);
    lexicalNames(n.statements, out);
  } else if (isFunctionLike(n)) {
    if (!ts.isArrowFunction(n) && !ts.isFunctionDeclaration(n) && !ts.isFunctionExpression(n)) out.push("this");
    for (const p of n.parameters) bindingNames(p.name, out);
    if (n.body && ts.isBlock(n.body)) {
      hoistedVars(n.body, out);
      lexicalNames(n.body.statements, out);
    }
  } else if (ts.isBlock(n) || ts.isModuleBlock(n)) {
    lexicalNames(n.statements, out);
  } else if (ts.isCaseBlock(n)) {
    for (const c of n.clauses) lexicalNames(c.statements, out);
  } else if (ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n)) {
    const init = n.initializer;
    if (init && ts.isVariableDeclarationList(init)) for (const d of init.declarations) bindingNames(d.name, out);
  } else if (ts.isCatchClause(n) && n.variableDeclaration) {
    bindingNames(n.variableDeclaration.name, out);
  }
  scopeCache.set(n, out);
  return out;
}

/** Names visible at `node` inside its own function (outermost first, deduplicated). */
function visibleNames(node) {
  const groups = [];
  for (let n = node; n; n = n.parent) {
    if (n !== node || isFunctionLike(n) || ts.isSourceFile(n)) groups.push(scopeNamesOf(n));
    if (isFunctionLike(n) || ts.isSourceFile(n)) break;
  }
  const seen = new Set();
  const names = [];
  for (const g of groups.reverse()) {
    for (const name of g) {
      if (seen.has(name) || name.startsWith("__cl")) continue;
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

function enclosingFunction(node) {
  for (let n = node.parent; n; n = n.parent) if (isFunctionLike(n) || ts.isSourceFile(n)) return n;
  return null;
}

function nodeDepth(node) {
  let d = 0;
  for (let n = node.parent; n; n = n.parent) d++;
  return d;
}

function validExpression(expr) {
  const sf = ts.createSourceFile("x.ts", `(${expr});`, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  return sf.parseDiagnostics.length === 0 && sf.statements.length === 1;
}

function instrument(source) {
  const fileName = IS_TS ? "main.ts" : "main.js";
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, IS_TS ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  if (sf.parseDiagnostics.length) {
    const d = sf.parseDiagnostics[0];
    const start = sf.getLineAndCharacterOfPosition(d.start || 0);
    const end = sf.getLineAndCharacterOfPosition((d.start || 0) + (d.length || 1));
    return {
      compileError: {
        type: "SyntaxError",
        msg: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
        line: start.line + 1,
        col: start.character + 1,
        endLine: end.line + 1,
        endCol: end.character + 1,
      },
    };
  }

  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const edits = []; // {pos, rank, text}
  const open = (pos, node, text, bias = 0) => edits.push({ pos, rank: nodeDepth(node) * 4 + bias, text });
  const close = (pos, node, text, bias = 0) => edits.push({ pos, rank: 1e7 - nodeDepth(node) * 4 - bias, text });

  const watches = (Array.isArray(job.watches) ? job.watches : []).slice(0, 20).map(String);
  const watchCode = watches.length
    ? "()=>[" +
      watches
        .map((w) =>
          validExpression(w)
            ? `(()=>{try{return [1,(${w})]}catch(__cle){return [0,__cle]}})()`
            : `[0,{name:"SyntaxError",message:"invalid expression"}]`,
        )
        .join(",") +
      "]"
    : "null";
  const conditions = new Map();
  for (const bp of Array.isArray(job.breakpoints) ? job.breakpoints : []) {
    const cond = String(bp.condition || "").trim();
    if (cond && validExpression(cond)) conditions.set(Number(bp.line), cond);
  }

  const scopeCode = (node) => {
    const names = visibleNames(node);
    if (!names.length) return "null";
    return "()=>{const $=[];" + names.map((n) => `try{$.push(["${n}",${n}])}catch{}`).join("") + "return $}";
  };
  const hookArgs = (line, node) => {
    const cond = conditions.get(line);
    const condCode = cond ? `()=>{try{return !!(${cond})}catch{return false}}` : "null";
    return `${line},${scopeCode(node)},${watchCode},${condCode}`;
  };

  function functionName(fn) {
    const cls = fn.parent && (ts.isClassDeclaration(fn.parent) || ts.isClassExpression(fn.parent)) && fn.parent.name ? fn.parent.name.text : null;
    if (ts.isConstructorDeclaration(fn)) return `${cls || "class"}.constructor`;
    let base = fn.name && (ts.isIdentifier(fn.name) || ts.isPrivateIdentifier(fn.name) || ts.isStringLiteral(fn.name)) ? fn.name.text : null;
    if (ts.isGetAccessorDeclaration(fn)) base = `get ${base}`;
    if (ts.isSetAccessorDeclaration(fn)) base = `set ${base}`;
    if (base && cls) return `${cls}.${base}`;
    if (base) return base;
    const p = fn.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (p && (ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && p.name && ts.isIdentifier(p.name)) return p.name.text;
    if (p && ts.isBinaryExpression(p) && p.operatorToken.kind === SK.EqualsToken) return p.left.getText(sf).slice(0, 40);
    return ts.isArrowFunction(fn) ? "(arrow)" : "(anonymous)";
  }

  function hookStatement(stmt) {
    if (ts.isFunctionDeclaration(stmt) || ts.isEmptyStatement(stmt) || isTypeOnly(stmt)) return;
    // loops with a condition get a hook in the condition, which runs on entry too
    if ((ts.isWhileStatement(stmt) || ts.isForStatement(stmt)) && (ts.isWhileStatement(stmt) ? stmt.expression : stmt.condition)) {
      const cond = ts.isWhileStatement(stmt) ? stmt.expression : stmt.condition;
      if (lineOf(cond.getStart(sf)) === lineOf(stmt.getStart(sf))) return;
    }
    if (ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression) && isDirective(stmt)) return;
    const line = lineOf(stmt.getStart(sf));
    open(stmt.getStart(sf), stmt, `__cl.s(${hookArgs(line, stmt)});`, 1);
  }

  function isDirective(stmt) {
    if (!(ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression))) return false;
    const list = stmt.parent && stmt.parent.statements;
    if (!list) return false;
    for (const s of list) {
      if (s === stmt) return true;
      if (!(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression))) return false;
    }
    return false;
  }

  /** Non-block statement bodies (if/else/loops) get braces so a hook can go in front. */
  function wrapBody(stmt) {
    if (!stmt || ts.isBlock(stmt)) return;
    // `if (x) return y;` on one line: the if's own hook already covers this line
    if (lineOf(stmt.getStart(sf)) === lineOf(stmt.parent.getStart(sf)) && !ts.isIfStatement(stmt)) return;
    open(stmt.getStart(sf), stmt, "{", -1);
    hookStatement(stmt);
    close(stmt.getEnd(), stmt, "}", -1);
  }

  function hookCondition(expr, anchor) {
    const line = lineOf(expr ? expr.getStart(sf) : anchor.getStart(sf));
    if (expr) {
      // scope is taken from the condition itself so `for (let i…)` sees `i`
      open(expr.getStart(sf), expr, `(__cl.s(${hookArgs(line, expr)}),(`, -2);
      close(expr.getEnd(), expr, "))", -2);
    }
  }

  function instrumentFunction(fn) {
    if (!fn.body) return;
    const name = JSON.stringify(functionName(fn));
    const defLine = lineOf(fn.getStart(sf));
    const params = [];
    for (const p of fn.parameters) bindingNames(p.name, params);
    const kind = fn.asteriskToken ? "generator" : "function";
    const enter = `const __clf=__cl.enter(${name},${defLine},${JSON.stringify(params)},"${kind}",${scopeCode(fn)},${watchCode});`;
    const tail = (endLine) => `catch(__cle){__cl.unwind(__clf,__cle);throw __cle}finally{__cl.exit(__clf,${endLine})}`;

    if (ts.isBlock(fn.body)) {
      const body = fn.body;
      const stmts = body.statements;
      // keep directive prologues ("use strict") first in the body
      let firstReal = 0;
      while (firstReal < stmts.length && isDirective(stmts[firstReal])) firstReal++;
      const insertAt = firstReal > 0 ? stmts[firstReal - 1].getEnd() : body.getStart(sf) + 1;
      open(insertAt, body, enter + "try{", 3);
      close(body.getEnd() - 1, body, "}" + tail(lineOf(body.getEnd() - 1)), 3);
    } else {
      // expression-bodied arrow: `x => expr`
      const e = fn.body;
      const line = lineOf(e.getStart(sf));
      open(e.getStart(sf), fn, `{${enter}try{return __cl.ret(__clf,${line},(`, 3);
      close(e.getEnd(), fn, `))}${tail(line)}}`, 3);
    }
  }

  function visit(node) {
    if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) {
      for (const s of node.statements) hookStatement(s);
    }
    if (ts.isIfStatement(node)) {
      wrapBody(node.thenStatement);
      wrapBody(node.elseStatement);
    } else if (ts.isWhileStatement(node)) {
      hookCondition(node.expression, node);
      wrapBody(node.statement);
    } else if (ts.isDoStatement(node)) {
      hookCondition(node.expression, node);
      wrapBody(node.statement);
    } else if (ts.isForStatement(node)) {
      if (node.condition) hookCondition(node.condition, node);
      wrapBody(node.statement);
    } else if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      wrapBody(node.statement);
    } else if (ts.isLabeledStatement(node)) {
      // the label must stay directly on its loop; its hook is the labeled statement's own
    }

    if (isFunctionLike(node) && node.body) instrumentFunction(node);

    if (ts.isReturnStatement(node)) {
      const fn = enclosingFunction(node);
      if (fn && !ts.isSourceFile(fn)) {
        const line = lineOf(node.getStart(sf));
        if (node.expression) {
          open(node.expression.getStart(sf), node, `__cl.ret(__clf,${line},(`, 2);
          close(node.expression.getEnd(), node, "))", 2);
        } else {
          open(node.getStart(sf) + "return".length, node, ` __cl.ret(__clf,${line},undefined)`, 2);
        }
      }
    }

    if (ts.isYieldExpression(node) || ts.isAwaitExpression(node)) {
      const fn = enclosingFunction(node);
      if (fn && !ts.isSourceFile(fn)) {
        const line = lineOf(node.getStart(sf));
        const kind = ts.isYieldExpression(node) ? "yield" : "await";
        if (node.expression) {
          open(node.getStart(sf), node, `__cl.rsm(__clf,`, 0);
          open(node.expression.getStart(sf), node, `__cl.sus(__clf,${line},"${kind}",(`, 2);
          close(node.expression.getEnd(), node, "))", 2);
          close(node.getEnd(), node, ")", 0);
        } else {
          open(node.getStart(sf), node, `__cl.rsm(__clf,(__cl.sus(__clf,${line},"${kind}",undefined),`, 0);
          close(node.getEnd(), node, "))", 0);
        }
      }
    }

    if (ts.isCatchClause(node)) {
      const fnInside = enclosingFunction(node);
      const inFunction = fnInside && !ts.isSourceFile(fnInside);
      if (node.variableDeclaration && ts.isIdentifier(node.variableDeclaration.name)) {
        open(node.block.getStart(sf) + 1, node.block, `__cl.caught(${inFunction ? "__clf" : "null"},${node.variableDeclaration.name.text});`, 0);
      } else if (!node.variableDeclaration) {
        open(node.getStart(sf) + "catch".length, node, "(__clce2)", 0);
        open(node.block.getStart(sf) + 1, node.block, `__cl.caught(${inFunction ? "__clf" : "null"},__clce2);`, 0);
      }
    }

    ts.forEachChild(node, visit);
  }
  visit(sf);

  edits.sort((a, b) => a.pos - b.pos || a.rank - b.rank);
  let out = "";
  let last = 0;
  for (const e of edits) {
    out += source.slice(last, e.pos) + e.text;
    last = e.pos;
  }
  out += source.slice(last);
  // when the script body completes, the global frame shows only top-level names
  out += `\n;__cl.top(${scopeCode(sf)});\n`;
  if (process.env.CODELENS_DUMP_INSTRUMENTED) fs.writeFileSync(path.resolve(path.dirname(tracePath), "instrumented.raw.txt"), out);

  const transpiled = ts.transpileModule(out, {
    fileName,
    reportDiagnostics: false,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      removeComments: false,
    },
  });
  return { code: transpiled.outputText, lastLine: lineOf(source.length) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Recorder
// ─────────────────────────────────────────────────────────────────────────────

const traceFd = fs.openSync(tracePath, "w");
fs.writeSync(traceFd, `{"language":"${LANGUAGE}","steps":[`);
const started = Date.now();

let stepCount = 0;
let bytesWritten = 0;
let lastStep = null;
let maxDepth = 0;
let callCount = 0;
let frameCounter = 0;
let recording = false;
let finished = false;
let end = { reason: "finished" };

const outputParts = [];
let outputLen = 0;
let outputTruncated = false;
const stderrRanges = [];

const frameMeta = {
  global: { name: "Global scope", fn: "<main>", args: [], defLine: 1, callStep: 0, caller: null, kind: "module" },
};
const globalFrame = { id: "global", line: 1, scope: null, watch: null };
const stack = [globalFrame];
const DUMMY = { dummy: true };

const objIds = new WeakMap();
let nextObjId = 1;
let heap = {};
let queue = [];

const excSeen = new WeakMap(); // error object -> number of steps recorded for it
const excTrace = new WeakMap(); // error object -> [{name, line}] at the throw point
let lastUncaughtTrace = null;

function writeOutput(text, isErr) {
  if (outputTruncated || !text) return;
  const room = MAX_OUTPUT - outputLen;
  if (text.length > room) {
    text = text.slice(0, room) + "\n… output truncated …\n";
    outputTruncated = true;
  }
  const start = outputLen;
  outputParts.push(text);
  outputLen += text.length;
  if (isErr) {
    const lastRange = stderrRanges[stderrRanges.length - 1];
    if (lastRange && lastRange[1] === start) lastRange[1] = outputLen;
    else stderrRanges.push([start, outputLen]);
  }
}

// ── value encoding ──────────────────────────────────────────────────────────

function enc(v) {
  switch (typeof v) {
    case "undefined":
      return { k: "prim", type: "undefined", r: "undefined" };
    case "boolean":
      return { k: "bool", v };
    case "number":
      if (Number.isSafeInteger(v) && !Object.is(v, -0)) return { k: "int", v };
      return { k: "float", v: Number.isFinite(v) ? v : null, r: Object.is(v, -0) ? "-0" : String(v) };
    case "bigint":
      return { k: "prim", type: "bigint", r: `${v}n` };
    case "string":
      return v.length > MAX_STR ? { k: "str", v: v.slice(0, MAX_STR), cut: v.length } : { k: "str", v };
    case "symbol":
      return { k: "prim", type: "symbol", r: v.toString() };
  }
  if (v === null) return { k: "none" };
  let id = objIds.get(v);
  if (!id) {
    id = nextObjId++;
    objIds.set(v, id);
  }
  if (!(id in heap)) {
    heap[id] = null;
    queue.push([id, v]);
  }
  return { k: "ref", id };
}

const fnToString = Function.prototype.toString;

function functionParams(fn) {
  let src = "";
  try {
    src = fnToString.call(fn);
  } catch {
    return [];
  }
  if (src.includes("[native code]")) return [];
  const m = src.match(/^[^(=]*\(([^)]*)\)/) || src.match(/^(?:async\s+)?([\w$]+)\s*=>/);
  if (!m) return [];
  return m[1]
    .split(",")
    .map((p) => p.replace(/[:=].*$/s, "").trim())
    .filter(Boolean)
    .slice(0, 12);
}

function ctorName(o) {
  try {
    const proto = Object.getPrototypeOf(o);
    if (proto === null || proto === Object.prototype) return "Object";
    const c = proto.constructor;
    return (c && typeof c.name === "string" && c.name) || "Object";
  } catch {
    return "Object";
  }
}

function encodeObject(o) {
  if (typeof o === "function") {
    let src = "";
    try {
      src = fnToString.call(o);
    } catch {}
    if (/^class[\s{]/.test(src)) {
      const attrs = [];
      try {
        for (const key of Object.getOwnPropertyNames(o.prototype || {})) {
          if (key === "constructor") continue;
          const d = Object.getOwnPropertyDescriptor(o.prototype, key);
          if (d && "value" in d) attrs.push([key, enc(d.value)]);
          if (attrs.length >= MAX_ITEMS) break;
        }
        for (const key of Object.getOwnPropertyNames(o)) {
          if (["length", "name", "prototype"].includes(key)) continue;
          const d = Object.getOwnPropertyDescriptor(o, key);
          if (d && "value" in d) attrs.push([`static ${key}`, enc(d.value)]);
        }
      } catch {}
      const parent = Object.getPrototypeOf(o);
      return { kind: "class", type: "type", name: o.name || "(class)", bases: parent && parent.name ? [parent.name] : [], attrs };
    }
    return { kind: "function", type: "function", name: o.name || "(anonymous)", qualname: o.name || "(anonymous)", params: functionParams(o) };
  }
  if (Array.isArray(o)) {
    const items = [];
    for (let i = 0; i < Math.min(o.length, MAX_ITEMS); i++) items.push(i in o ? enc(o[i]) : { k: "prim", type: "empty", r: "empty" });
    return { kind: "list", type: "Array", items, more: Math.max(0, o.length - MAX_ITEMS) };
  }
  if (ArrayBuffer.isView(o) && !(o instanceof DataView)) {
    const items = [];
    for (let i = 0; i < Math.min(o.length, MAX_ITEMS); i++) items.push(enc(o[i]));
    return { kind: "list", type: ctorName(o), items, more: Math.max(0, o.length - MAX_ITEMS) };
  }
  if (o instanceof Map) {
    const entries = [];
    for (const [k, val] of Map.prototype.entries.call(o)) {
      if (entries.length >= MAX_ITEMS) break;
      entries.push([enc(k), enc(val)]);
    }
    return { kind: "dict", type: "Map", entries, more: Math.max(0, o.size - MAX_ITEMS) };
  }
  if (o instanceof Set) {
    const items = [];
    for (const val of Set.prototype.values.call(o)) {
      if (items.length >= MAX_ITEMS) break;
      items.push(enc(val));
    }
    return { kind: "set", type: "Set", items, more: Math.max(0, o.size - MAX_ITEMS) };
  }
  if (o instanceof Error) return { kind: "other", type: o.name || "Error", repr: `${o.name}: ${o.message}` };
  if (o instanceof Date) return { kind: "other", type: "Date", repr: isNaN(o) ? "Invalid Date" : o.toISOString() };
  if (o instanceof RegExp || o instanceof Promise || o instanceof WeakMap || o instanceof WeakSet) {
    return { kind: "other", type: ctorName(o), repr: util.inspect(o, { depth: 0, colors: false }) };
  }
  const fields = [];
  try {
    for (const key of Object.keys(o)) {
      if (fields.length >= MAX_ITEMS) break;
      const d = Object.getOwnPropertyDescriptor(o, key);
      if (!d) continue;
      fields.push([key, "value" in d ? enc(d.value) : { k: "prim", type: "accessor", r: "(getter)" }]);
    }
  } catch {}
  return { kind: "instance", type: ctorName(o), fields };
}

function drainHeap() {
  const result = {};
  for (let i = 0; i < queue.length; i++) {
    const [id, obj] = queue[i];
    if (Object.keys(heap).length > MAX_HEAP_OBJECTS && heap[id] === null) {
      heap[id] = { kind: "other", type: ctorName(obj), repr: "(heap display limit reached)" };
      continue;
    }
    try {
      heap[id] = encodeObject(obj);
    } catch (e) {
      heap[id] = { kind: "other", type: "object", repr: `<unrenderable: ${e && e.name}>` };
    }
  }
  for (const k of Object.keys(heap)) result[k] = heap[k];
  heap = {};
  queue = [];
  return result;
}

function short(v) {
  switch (typeof v) {
    case "string": {
      const s = JSON.stringify(v);
      return s.length > SHORT_LEN ? s.slice(0, SHORT_LEN - 1) + "…" : s;
    }
    case "undefined":
    case "number":
    case "boolean":
      return String(v);
    case "bigint":
      return `${v}n`;
    case "symbol":
      return v.toString();
    case "function":
      return `ƒ ${v.name || "anonymous"}`;
  }
  if (v === null) return "null";
  if (Array.isArray(v)) {
    if (v.length <= 8 && v.every((x) => x === null || typeof x !== "object")) {
      const s = util.inspect(v, { depth: 0, colors: false, breakLength: Infinity });
      if (s.length <= SHORT_LEN) return s;
    }
    return `Array(${v.length})`;
  }
  let id = objIds.get(v);
  if (!id) {
    id = nextObjId++;
    objIds.set(v, id);
  }
  return `${ctorName(v)}#${id}`;
}

// ── steps ───────────────────────────────────────────────────────────────────

function finalize() {
  if (finished) return;
  finished = true;
  const tail = {
    frames: frameMeta,
    stdout: outputParts.join(""),
    stderrRanges,
    end,
    watches: Array.isArray(job.watches) ? job.watches.slice(0, 20) : [],
    stats: { steps: stepCount, durationMs: Date.now() - started, maxDepth, calls: callCount },
    compileError: null,
  };
  fs.writeSync(traceFd, "]," + JSON.stringify(tail).slice(1));
  fs.closeSync(traceFd);
}

const realExit = process.exit.bind(process);

function abort(reason, message) {
  end = { reason, message };
  finalize();
  realExit(0);
}

function checkLimits() {
  if (stepCount >= MAX_STEPS) abort("step_limit", `Stopped after ${MAX_STEPS.toLocaleString()} steps (step limit). Raise the limit in Settings or use smaller input.`);
  if (Date.now() - started > TIMEOUT_MS) abort("timeout", `Stopped after ${TIMEOUT_MS / 1000}s (time limit). Is there an infinite loop?`);
  if (bytesWritten > MAX_TRACE_BYTES) abort("size_limit", "Stopped: the recorded trace grew too large (very deep recursion or huge data structures).");
}

function excInfo(err) {
  if (err && typeof err === "object") {
    return { type: String(err.name || ctorName(err) || "Error"), msg: String(err.message ?? "").slice(0, 300) };
  }
  return { type: typeof err, msg: String(err).slice(0, 300) };
}

function emit(step) {
  const data = JSON.stringify(step);
  fs.writeSync(traceFd, (stepCount ? "," : "") + data);
  bytesWritten += data.length + 1;
  stepCount++;
  lastStep = step;
}

function record(ev, extra = {}) {
  checkLimits();
  recording = true;
  try {
    maxDepth = Math.max(maxDepth, stack.length);
    const frames = stack.map((f) => {
      let pairs = [];
      if (f.scope) {
        try {
          pairs = f.scope();
        } catch {}
      }
      return { id: f.id, line: f.line, vars: pairs.map(([n, v]) => [n, enc(v)]) };
    });
    const top = stack[stack.length - 1];
    if ("ret" in extra) frames[frames.length - 1].ret = enc(extra.ret);
    const step = { line: top.line, ev, stack: frames };
    if (top.watch) {
      try {
        step.w = top.watch().map(([ok, val]) =>
          ok ? { val: enc(val) } : { err: val && val.name ? `${val.name}: ${val.message}` : String(val) },
        );
      } catch {}
    }
    if (extra.cond) {
      try {
        if (extra.cond()) step.bp = true;
      } catch {}
    }
    step.heap = drainHeap();
    step.out = outputLen;
    if (extra.exc) step.exc = extra.exc;
    emit(step);
  } finally {
    recording = false;
  }
}

function snapshotTrace() {
  return stack
    .slice()
    .reverse()
    .map((f) => ({ name: frameMeta[f.id] ? frameMeta[f.id].name : f.id, line: f.line }));
}

function noteException(err, frame) {
  if (err === null || (typeof err !== "object" && typeof err !== "function")) {
    if (lastUncaughtTrace === null) lastUncaughtTrace = snapshotTrace();
    record("exception", { exc: excInfo(err) });
    return;
  }
  const seen = excSeen.get(err) || 0;
  if (!excTrace.has(err)) excTrace.set(err, snapshotTrace());
  excSeen.set(err, seen + 1);
  if (seen < MAX_PROPAGATION_STEPS) {
    record("exception", { exc: excInfo(err) });
    if (seen === 0) throwSteps.set(err, lastStep);
  }
}

const throwSteps = new WeakMap(); // error object -> the step where it was first recorded

const __cl = {
  s(line, scope, watch, cond) {
    if (recording || finished) return;
    const f = stack[stack.length - 1];
    f.line = line;
    f.scope = scope; // null: nothing in scope here (e.g. after a loop's block ended)
    if (watch) f.watch = watch;
    record("line", { cond });
  },

  top(scope) {
    globalFrame.scope = scope;
  },

  enter(name, defLine, params, kind, scope, watch) {
    if (recording || finished) return DUMMY;
    const caller = stack[stack.length - 1];
    const id = `f${++frameCounter}`;
    const f = { id, line: defLine, scope, watch: watch || caller.watch };
    const args = [];
    if (scope) {
      try {
        const values = new Map(scope());
        for (const p of params) if (values.has(p)) args.push([p, short(values.get(p))]);
      } catch {}
    }
    frameMeta[id] = { name, fn: name.split(".").pop(), args, defLine, callStep: stepCount, caller: caller.id, kind };
    stack.push(f);
    callCount++;
    record("call");
    return f;
  },

  ret(f, line, value) {
    if (f === DUMMY || recording || finished || f.returned) return value;
    f.line = line;
    f.returned = true;
    const meta = frameMeta[f.id];
    meta.ret = short(value);
    meta.retStep = stepCount;
    // a return from a frame that isn't on top (e.g. after a suspended await) still records
    if (stack[stack.length - 1] === f) record("return", { ret: value });
    return value;
  },

  exit(f, endLine) {
    if (f === DUMMY || finished) return;
    if (!f.returned && !f.unwound && !f.suspended && stack[stack.length - 1] === f && !recording) {
      f.line = endLine;
      f.returned = true;
      const meta = frameMeta[f.id];
      meta.ret = "undefined";
      meta.retStep = stepCount;
      record("return", { ret: undefined });
    }
    const idx = stack.lastIndexOf(f);
    if (idx > 0) stack.splice(idx, 1);
  },

  unwind(f, err) {
    if (f === DUMMY || finished || recording || f.returned) return;
    if (stack[stack.length - 1] === f) noteException(err, f);
    f.unwound = true;
    const meta = frameMeta[f.id];
    meta.unwound = true;
    meta.retStep = stepCount;
  },

  caught(f, err) {
    if (recording || finished) return;
    // thrown directly inside this try block: no frame unwound, so record it here
    if (err !== null && (typeof err === "object" || typeof err === "function") && excSeen.has(err)) return;
    noteException(err, f);
  },

  sus(f, line, kind, value) {
    if (f === DUMMY || recording || finished) return value;
    f.line = line;
    if (kind === "yield" && stack[stack.length - 1] === f) {
      const meta = frameMeta[f.id];
      meta.yields = (meta.yields || 0) + 1;
      meta.lastYield = short(value);
      record("yield", { ret: value });
    }
    f.suspended = true;
    const idx = stack.lastIndexOf(f);
    if (idx > 0) stack.splice(idx, 1);
    return value;
  },

  rsm(f, value) {
    if (f === DUMMY || finished) return value;
    if (f.suspended) {
      f.suspended = false;
      stack.push(f);
      if (!recording) record("resume");
    }
    return value;
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Program environment
// ─────────────────────────────────────────────────────────────────────────────

const stdinLines = String(job.stdin || "").split(/\r?\n/);
if (stdinLines.length && stdinLines[stdinLines.length - 1] === "") stdinLines.pop();
let stdinIndex = 0;

function prompt(message) {
  if (message !== undefined) writeOutput(String(message), false);
  if (stdinIndex >= stdinLines.length) {
    writeOutput("\n", false);
    return null;
  }
  const line = stdinLines[stdinIndex++];
  writeOutput(line + "\n", false);
  return line;
}

let groupIndent = "";
const fmt = (args) =>
  util
    .formatWithOptions({ colors: false, depth: 4, breakLength: 100 }, ...args)
    .split("\n")
    .map((l) => groupIndent + l)
    .join("\n") + "\n";
const counts = new Map();
const timers = new Map();
const userConsole = {
  log: (...a) => writeOutput(fmt(a), false),
  info: (...a) => writeOutput(fmt(a), false),
  debug: (...a) => writeOutput(fmt(a), false),
  warn: (...a) => writeOutput(fmt(a), true),
  error: (...a) => writeOutput(fmt(a), true),
  trace: (...a) => writeOutput(fmt(["Trace:", ...a]), true),
  dir: (o) => writeOutput(fmt([util.inspect(o, { depth: 4, colors: false })]), false),
  table: (o) => writeOutput(fmt([o]), false),
  assert: (cond, ...a) => {
    if (!cond) writeOutput(fmt(["Assertion failed:", ...a]), true);
  },
  group: (...a) => {
    if (a.length) writeOutput(fmt(a), false);
    groupIndent += "  ";
  },
  groupEnd: () => {
    groupIndent = groupIndent.slice(2);
  },
  count: (label = "default") => {
    counts.set(label, (counts.get(label) || 0) + 1);
    writeOutput(fmt([`${label}: ${counts.get(label)}`]), false);
  },
  time: (label = "default") => timers.set(label, Date.now()),
  timeEnd: (label = "default") => writeOutput(fmt([`${label}: ${Date.now() - (timers.get(label) || Date.now())}ms`]), false),
};

const workdir = path.dirname(path.resolve(tracePath));
const baseRequire = Module.createRequire(path.join(workdir, "main.js"));

function readlineShim() {
  return {
    createInterface() {
      const handlers = { line: [], close: [] };
      const rl = {
        on(event, cb) {
          (handlers[event] || (handlers[event] = [])).push(cb);
          return rl;
        },
        question(q, cb) {
          const answer = prompt(q);
          setImmediate(() => cb(answer === null ? "" : answer));
        },
        close() {
          for (const cb of handlers.close) cb();
        },
        [Symbol.asyncIterator]: async function* () {
          while (stdinIndex < stdinLines.length) yield stdinLines[stdinIndex++];
        },
      };
      setImmediate(() => {
        while (stdinIndex < stdinLines.length) {
          const line = stdinLines[stdinIndex++];
          for (const cb of handlers.line) cb(line);
        }
        for (const cb of handlers.close) cb();
      });
      return rl;
    },
  };
}

function userRequire(id) {
  if (id === "readline" || id === "node:readline") return readlineShim();
  if (id === "fs" || id === "node:fs") {
    const realFs = baseRequire("fs");
    return Object.assign(Object.create(realFs), {
      readFileSync(file, ...rest) {
        if (file === 0 || file === "/dev/stdin") return String(job.stdin || "");
        return realFs.readFileSync(file, ...rest);
      },
    });
  }
  return baseRequire(id);
}

process.stdout.write = (chunk) => {
  writeOutput(String(chunk), false);
  return true;
};
process.stderr.write = (chunk) => {
  writeOutput(String(chunk), true);
  return true;
};

function finishRun(ev) {
  if (finished) return;
  if (lastStep) {
    try {
      record(ev); // the live stack, so functions that already returned are gone
    } catch {
      const final = Object.assign({}, lastStep, { ev, out: outputLen });
      delete final.exc;
      delete final.bp;
      emit(final);
    }
  }
  finalize();
}

process.exit = (code) => {
  const c = Number(code) || 0;
  end = { reason: "exit", message: `Program called process.exit(${c})`, exitCode: c };
  finishRun("finish");
  realExit(0);
};

function uncaught(err) {
  if (finished) return;
  const info = excInfo(err);
  const frames = (err && typeof err === "object" && excTrace.get(err)) || lastUncaughtTrace || snapshotTrace();
  const line = frames.length ? frames[0].line : null;
  const tb = [`Uncaught ${info.type}${info.msg ? `: ${info.msg}` : ""}`, ...frames.map((f) => `    at ${f.name} (line ${f.line})`)].join("\n");
  end = { reason: "exception", message: `${info.type}${info.msg ? `: ${info.msg}` : ""}`, traceback: tb, line };
  // the final step shows the whole stack at the moment of the throw
  const base = (err && typeof err === "object" && throwSteps.get(err)) || lastStep;
  if (base) {
    const final = Object.assign({}, base, { ev: "uncaught", out: outputLen, exc: info });
    delete final.bp;
    emit(final);
  }
  finalize();
  realExit(0);
}

process.on("uncaughtException", uncaught);
process.on("unhandledRejection", uncaught);
process.on("beforeExit", () => finishRun("finish"));
setTimeout(() => abort("timeout", `Stopped after ${TIMEOUT_MS / 1000}s (time limit). Is the program waiting forever?`), TIMEOUT_MS).unref();

// ─────────────────────────────────────────────────────────────────────────────
// Run
// ─────────────────────────────────────────────────────────────────────────────

let instrumented;
try {
  instrumented = instrument(CODE);
} catch (e) {
  end = { reason: "crash", message: `Instrumentation failed: ${e && e.message}` };
  finalize();
  realExit(0);
}

if (instrumented.compileError) {
  end = { reason: "compile_error", message: `SyntaxError: ${instrumented.compileError.msg}` };
  const tail = {
    frames: {},
    stdout: "",
    stderrRanges: [],
    end,
    watches: [],
    stats: { steps: 0, durationMs: Date.now() - started, maxDepth: 0, calls: 0 },
    compileError: instrumented.compileError,
  };
  finished = true;
  fs.writeSync(traceFd, "]," + JSON.stringify(tail).slice(1));
  fs.closeSync(traceFd);
  realExit(0);
}

if (process.env.CODELENS_DUMP_INSTRUMENTED) fs.writeFileSync(path.join(workdir, "instrumented.js"), instrumented.code);

// The program's environment is installed as globals rather than function
// parameters, so user code may still declare its own `console`, `module`, …
const moduleObj = { exports: {} };
Object.assign(globalThis, {
  require: userRequire,
  module: moduleObj,
  exports: moduleObj.exports,
  __filename: path.join(workdir, "main.js"),
  __dirname: workdir,
  prompt,
});
Object.defineProperty(globalThis, "console", { value: userConsole, writable: true, configurable: true });

let program;
try {
  program = vm.compileFunction(instrumented.code, ["__cl"], { filename: IS_TS ? "main.ts" : "main.js" });
} catch (e) {
  // parsed fine by TypeScript but rejected by V8 (e.g. strict-mode-only rules)
  const m = /:(\d+)/.exec(String(e.stack || ""));
  end = { reason: "compile_error", message: `${e.name}: ${e.message}` };
  const tail = {
    frames: {},
    stdout: "",
    stderrRanges: [],
    end,
    watches: [],
    stats: { steps: 0, durationMs: 0, maxDepth: 0, calls: 0 },
    compileError: { type: e.name || "SyntaxError", msg: e.message, line: m ? 1 : 1, col: 1, endLine: 1, endCol: 2 },
  };
  finished = true;
  fs.writeSync(traceFd, "]," + JSON.stringify(tail).slice(1));
  fs.closeSync(traceFd);
  realExit(0);
}

try {
  program(__cl);
} catch (e) {
  uncaught(e);
}
