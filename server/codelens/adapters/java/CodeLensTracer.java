import com.sun.jdi.*;
import com.sun.jdi.connect.*;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;

import java.io.*;
import java.lang.reflect.Modifier;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;

/**
 * CodeLens Java tracer. Launches the user's program in a second JVM under the
 * Java Debug Interface and records a full memory snapshot (stack frames with
 * locals, reachable heap objects, output length) at every call, line, return
 * and exception — the same trace schema as the other CodeLens recorders.
 *
 * Runs with the job directory as its working directory:
 *   classes/            compiled user classes (javac -g)
 *   CodeLensRunner.class
 *   stdin.txt
 *
 * args: mainClass traceFile maxSteps timeoutMs
 */
public final class CodeLensTracer {
    static final int MAX_ITEMS = 120;
    static final int MAX_STR = 1000;
    static final int MAX_HEAP_OBJECTS = 400;
    static final int MAX_PROPAGATION_STEPS = 6;
    static final long MAX_TRACE_BYTES = 60_000_000L;
    static final String[] EXCLUDES = {"java.*", "javax.*", "jdk.*", "sun.*", "com.sun.*", "CodeLensRunner*"};

    // ── configuration ──────────────────────────────────────────────────────
    String mainClass;
    final Path tracePath;
    final int maxSteps;
    final long deadline;
    final long started = System.currentTimeMillis();
    final Set<String> userClasses = new HashSet<>();
    final Map<String, List<String>> staticFields = new LinkedHashMap<>();

    // ── output ─────────────────────────────────────────────────────────────
    final Writer trace;
    long bytesWritten = 0;
    int stepCount = 0;
    String lastStep = null;
    String lastThrowStep = null;
    int maxDepth = 0;
    int calls = 0;
    Map<String, String> end = new LinkedHashMap<>();

    // ── state ──────────────────────────────────────────────────────────────
    VirtualMachine vm;
    StepRequest stepRequest;
    final List<ShadowFrame> shadow = new ArrayList<>();
    int frameCounter = 0;
    final Map<String, Json> frameMeta = new LinkedHashMap<>();
    final Map<Long, Integer> objectIds = new HashMap<>();
    final Map<Integer, ObjectReference> pending = new LinkedHashMap<>();
    Map<Integer, String> heap = new LinkedHashMap<>();
    final Map<Long, Integer> exceptionSteps = new HashMap<>();
    Location lastCallLocation = null;
    boolean hasGlobal;

    static final class ShadowFrame {
        final String id;
        final Method method;
        int line;

        ShadowFrame(String id, Method method) {
            this.id = id;
            this.method = method;
        }
    }

    public static void main(String[] args) throws Exception {
        String mainClass = args[0];
        Path tracePath = Paths.get(args[1]);
        int maxSteps = Integer.parseInt(args[2]);
        long timeoutMs = Long.parseLong(args[3]);
        new CodeLensTracer(mainClass, tracePath, maxSteps, timeoutMs).run();
    }

    CodeLensTracer(String mainClass, Path tracePath, int maxSteps, long timeoutMs) throws IOException {
        this.mainClass = mainClass;
        this.tracePath = tracePath;
        this.maxSteps = maxSteps;
        this.deadline = started + timeoutMs;
        this.trace = new BufferedWriter(new OutputStreamWriter(Files.newOutputStream(tracePath), StandardCharsets.UTF_8), 1 << 16);
        trace.write("{\"language\":\"java\",\"steps\":[");
    }

    // ─────────────────────────────────────────────────────────────────────
    // Setup
    // ─────────────────────────────────────────────────────────────────────

    void discoverClasses() throws IOException {
        Path root = Paths.get("classes");
        try (var walk = Files.walk(root)) {
            walk.filter(p -> p.toString().endsWith(".class")).forEach(p -> {
                String rel = root.relativize(p).toString();
                userClasses.add(rel.substring(0, rel.length() - 6).replace(File.separatorChar, '.'));
            });
        }
        // static fields, found without initialising (running) any user code
        try (URLClassLoader loader = new URLClassLoader(new URL[] {root.toUri().toURL()}, null)) {
            List<String> names = new ArrayList<>(userClasses);
            names.sort(Comparator.comparing((String n) -> !n.equals(mainClass)).thenComparing(n -> n));
            for (String name : names) {
                try {
                    Class<?> c = Class.forName(name, false, loader);
                    List<String> fields = new ArrayList<>();
                    for (java.lang.reflect.Field f : c.getDeclaredFields()) {
                        if (Modifier.isStatic(f.getModifiers()) && !f.isSynthetic() && !f.getName().startsWith("$")) {
                            fields.add(f.getName());
                        }
                    }
                    if (!fields.isEmpty() && !c.isEnum()) staticFields.put(name, fields);
                } catch (Throwable ignored) {
                    // unloadable helper class: just no static view for it
                }
            }
        }
        if (mainClass.isEmpty()) mainClass = findMainClass(root);
        hasGlobal = !staticFields.isEmpty();
        if (hasGlobal) {
            Json g = Json.obj().put("name", "Static fields").put("fn", "<static>").raw("args", "[]")
                    .put("defLine", 1).put("callStep", 0).raw("caller", "null").put("kind", "module");
            frameMeta.put("global", g);
        }
    }

    /** The class whose main method runs: a public class with main, else any class with main. */
    String findMainClass(Path root) throws IOException {
        String fallback = null;
        try (URLClassLoader loader = new URLClassLoader(new URL[] {root.toUri().toURL()}, null)) {
            for (String name : userClasses) {
                try {
                    Class<?> c = Class.forName(name, false, loader);
                    for (java.lang.reflect.Method m : c.getDeclaredMethods()) {
                        if (!m.getName().equals("main")) continue;
                        if (Modifier.isPublic(c.getModifiers()) && !name.contains("$")) return name;
                        if (fallback == null || !name.contains("$")) fallback = name;
                    }
                } catch (Throwable ignored) {
                }
            }
        }
        return fallback == null ? "Main" : fallback;
    }

    void launch() throws Exception {
        LaunchingConnector connector = Bootstrap.virtualMachineManager().defaultConnector();
        Map<String, Connector.Argument> a = connector.defaultArguments();
        a.get("main").setValue("CodeLensRunner " + mainClass);
        a.get("options").setValue("-cp classes" + File.pathSeparator + ". -Xss16m -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Dfile.encoding=UTF-8");
        vm = connector.launch(a);
        drain(vm.process().getInputStream());
        drain(vm.process().getErrorStream());

        EventRequestManager erm = vm.eventRequestManager();
        MethodEntryRequest entry = erm.createMethodEntryRequest();
        MethodExitRequest exit = erm.createMethodExitRequest();
        for (String x : EXCLUDES) {
            entry.addClassExclusionFilter(x);
            exit.addClassExclusionFilter(x);
        }
        for (EventRequest r : new EventRequest[] {entry, exit}) {
            r.setSuspendPolicy(EventRequest.SUSPEND_ALL);
            r.enable();
        }
    }

    static void drain(InputStream in) {
        Thread t = new Thread(() -> {
            try {
                in.transferTo(OutputStream.nullOutputStream());
            } catch (IOException ignored) {
            }
        });
        t.setDaemon(true);
        t.start();
    }

    // ─────────────────────────────────────────────────────────────────────
    // Event loop
    // ─────────────────────────────────────────────────────────────────────

    void run() throws Exception {
        discoverClasses();
        launch();
        EventQueue queue = vm.eventQueue();
        boolean alive = true;
        try {
            while (alive) {
                long remaining = deadline - System.currentTimeMillis();
                if (remaining <= 0) {
                    stop("timeout", "Stopped after " + ((deadline - started) / 1000) + "s (time limit). Is there an infinite loop?");
                    break;
                }
                EventSet set = queue.remove(Math.min(remaining, 500));
                if (set == null) continue;
                for (Event ev : set) {
                    if (ev instanceof VMDeathEvent || ev instanceof VMDisconnectEvent) {
                        alive = false;
                    } else if (ev instanceof MethodEntryEvent me) {
                        onEntry(me);
                    } else if (ev instanceof MethodExitEvent mx) {
                        onExit(mx);
                    } else if (ev instanceof StepEvent se) {
                        onStep(se);
                    } else if (ev instanceof ExceptionEvent ee) {
                        onException(ee);
                    }
                }
                if (alive && end.isEmpty()) set.resume();
                if (!end.isEmpty()) break;
            }
        } catch (VMDisconnectedException ignored) {
            // program finished
        } catch (LimitReached ignored) {
            // end already set
        }
        finish();
    }

    static final class LimitReached extends RuntimeException {
        LimitReached() {
            super(null, null, false, false);
        }
    }

    boolean isUser(Location loc) {
        return loc != null && userClasses.contains(loc.declaringType().name()) && loc.lineNumber() > 0;
    }

    void onEntry(MethodEntryEvent ev) {
        Method m = ev.method();
        if (!userClasses.contains(m.declaringType().name()) || m.isSynthetic() && m.name().startsWith("access$")) return;
        ThreadReference thread = ev.thread();
        if (stepRequest == null) {
            stepRequest = vm.eventRequestManager().createStepRequest(thread, StepRequest.STEP_LINE, StepRequest.STEP_INTO);
            for (String x : EXCLUDES) stepRequest.addClassExclusionFilter(x);
            stepRequest.setSuspendPolicy(EventRequest.SUSPEND_ALL);
            stepRequest.enable();
            // enabled only now: JVM startup throws and catches many internal exceptions
            ExceptionRequest exc = vm.eventRequestManager().createExceptionRequest(null, true, true);
            exc.setSuspendPolicy(EventRequest.SUSPEND_ALL);
            exc.enable();
        }
        List<StackFrame> frames = userFrames(thread);
        reconcile(frames, 1);
        String id = "f" + (++frameCounter);
        ShadowFrame sf = new ShadowFrame(id, m);
        shadow.add(sf);
        calls++;

        StackFrame top = frames.isEmpty() ? null : frames.get(frames.size() - 1);
        Json args = Json.arr();
        if (top != null) {
            try {
                if (!m.isStatic()) args.add(Json.arr().add("this").add(shortText(top.thisObject())));
                for (LocalVariable v : m.arguments()) args.add(Json.arr().add(v.name()).add(shortText(top.getValue(v))));
            } catch (AbsentInformationException | InvalidStackFrameException ignored) {
            }
        }
        String caller = shadow.size() >= 2 ? shadow.get(shadow.size() - 2).id : (hasGlobal ? "global" : null);
        Json meta = Json.obj().put("name", displayName(m)).put("fn", m.name()).raw("args", args.toString())
                .put("defLine", Math.max(1, lineOf(m.location()))).put("callStep", stepCount)
                .raw("caller", caller == null ? "null" : Json.quote(caller))
                .put("kind", m.isStaticInitializer() ? "class" : "function");
        frameMeta.put(id, meta);
        lastCallLocation = m.location();
        record("call", thread, frames, null, null);
    }

    void onExit(MethodExitEvent ev) {
        Method m = ev.method();
        if (!userClasses.contains(m.declaringType().name())) return;
        ThreadReference thread = ev.thread();
        List<StackFrame> frames = userFrames(thread);
        reconcile(frames, 0);
        if (shadow.isEmpty()) return;
        ShadowFrame sf = shadow.get(shadow.size() - 1);
        Json meta = frameMeta.get(sf.id);
        Value ret = null;
        boolean isVoid = "void".equals(m.returnTypeName()) || m.isConstructor() || m.isStaticInitializer();
        if (!isVoid) {
            try {
                ret = ev.returnValue();
            } catch (UnsupportedOperationException ignored) {
            }
        }
        if (meta != null) {
            meta.put("ret", isVoid ? "void" : shortText(ret)).put("retStep", stepCount);
        }
        record("return", thread, frames, isVoid ? RETURN_VOID : new Object[] {ret}, null);
        shadow.remove(shadow.size() - 1);
    }

    static final Object RETURN_VOID = new Object();

    void onStep(StepEvent ev) {
        Location loc = ev.location();
        if (!isUser(loc)) return;
        // the first line of a just-entered method was already shown by its call step
        if (lastCallLocation != null && loc.method().equals(lastCallLocation.method()) && loc.lineNumber() == lineOf(lastCallLocation)) {
            lastCallLocation = null;
            return;
        }
        lastCallLocation = null;
        ThreadReference thread = ev.thread();
        List<StackFrame> frames = userFrames(thread);
        reconcile(frames, 0);
        record("line", thread, frames, null, null);
    }

    void onException(ExceptionEvent ev) {
        ObjectReference exc = ev.exception();
        Location throwAt = ev.location();
        Location catchAt = ev.catchLocation();
        boolean userThrow = isUser(throwAt);
        boolean userCatch = catchAt != null && userClasses.contains(catchAt.declaringType().name());
        if (!userThrow && !userCatch && catchAt != null) return; // internal to the JDK
        ThreadReference thread = ev.thread();
        List<StackFrame> frames = userFrames(thread);
        if (frames.isEmpty()) return;
        reconcile(frames, 0);
        int seen = exceptionSteps.getOrDefault(exc.uniqueID(), 0);
        exceptionSteps.put(exc.uniqueID(), seen + 1);
        if (seen >= MAX_PROPAGATION_STEPS) return;
        Json info = Json.obj().put("type", simpleName(exc.referenceType().name())).put("msg", exceptionMessage(exc));
        record("exception", thread, frames, null, info);
        if (seen == 0) lastThrowStep = lastStep;
    }

    // ─────────────────────────────────────────────────────────────────────
    // Frames
    // ─────────────────────────────────────────────────────────────────────

    List<StackFrame> userFrames(ThreadReference thread) {
        List<StackFrame> out = new ArrayList<>();
        try {
            List<StackFrame> all = thread.frames();
            for (int i = all.size() - 1; i >= 0; i--) {
                StackFrame f = all.get(i);
                if (userClasses.contains(f.location().declaringType().name())) out.add(f);
            }
        } catch (IncompatibleThreadStateException ignored) {
        }
        return out;
    }

    /**
     * Keep shadow frame ids aligned with the real user frames. `pendingPush` is 1
     * while handling a method entry (the new frame is already on the real stack).
     */
    void reconcile(List<StackFrame> frames, int pendingPush) {
        int expected = frames.size() - pendingPush;
        int keep = 0;
        while (keep < shadow.size() && keep < expected && shadow.get(keep).method.equals(frames.get(keep).location().method())) keep++;
        while (shadow.size() > keep) {
            ShadowFrame gone = shadow.remove(shadow.size() - 1);
            Json meta = frameMeta.get(gone.id);
            if (meta != null && !meta.has("retStep")) meta.raw("unwound", "true").put("retStep", stepCount);
        }
        for (int i = keep; i < expected; i++) {
            String id = "f" + (++frameCounter);
            Method m = frames.get(i).location().method();
            shadow.add(new ShadowFrame(id, m));
            frameMeta.put(id, Json.obj().put("name", displayName(m)).put("fn", m.name()).raw("args", "[]")
                    .put("defLine", Math.max(1, lineOf(m.location()))).put("callStep", stepCount)
                    .raw("caller", i > 0 ? Json.quote(shadow.get(i - 1).id) : "null").put("kind", "function"));
        }
    }

    static int lineOf(Location loc) {
        return loc == null ? -1 : loc.lineNumber();
    }

    static String displayName(Method m) {
        String cls = simpleName(m.declaringType().name());
        if (m.isConstructor()) return "new " + cls;
        if (m.isStaticInitializer()) return "static init " + cls;
        String name = m.name();
        if (name.startsWith("lambda$")) return cls + ".λ";
        return cls + "." + name;
    }

    static String simpleName(String binary) {
        int dot = binary.lastIndexOf('.');
        String s = dot >= 0 ? binary.substring(dot + 1) : binary;
        return s.replace('$', '.');
    }

    // ─────────────────────────────────────────────────────────────────────
    // Recording
    // ─────────────────────────────────────────────────────────────────────

    void checkLimits() {
        if (stepCount >= maxSteps) {
            stop("step_limit", "Stopped after " + String.format("%,d", maxSteps) + " steps (step limit). Raise the limit in Settings or use smaller input.");
            throw new LimitReached();
        }
        if (System.currentTimeMillis() > deadline) {
            stop("timeout", "Stopped after " + ((deadline - started) / 1000) + "s (time limit). Is there an infinite loop?");
            throw new LimitReached();
        }
        if (bytesWritten > MAX_TRACE_BYTES) {
            stop("size_limit", "Stopped: the recorded trace grew too large (very deep recursion or huge data structures).");
            throw new LimitReached();
        }
    }

    void stop(String reason, String message) {
        end.put("reason", reason);
        end.put("message", message);
    }

    void record(String ev, ThreadReference thread, List<StackFrame> frames, Object retHolder, Json exc) {
        checkLimits();
        int n = frames.size();
        maxDepth = Math.max(maxDepth, n + (hasGlobal ? 1 : 0));
        Json stack = Json.arr();
        int topLine = 1;
        if (hasGlobal) stack.raw(globalFrame().toString());
        for (int i = 0; i < n && i < shadow.size(); i++) {
            StackFrame f = frames.get(i);
            ShadowFrame sf = shadow.get(i);
            Json vars = Json.arr();
            int line = 1;
            try {
                line = Math.max(1, f.location().lineNumber());
                ObjectReference self = f.location().method().isStatic() ? null : f.thisObject();
                if (self != null) vars.add(Json.arr().add("this").raw(enc(self)));
                List<LocalVariable> locals = f.visibleVariables();
                Map<LocalVariable, Value> values = f.getValues(locals);
                for (LocalVariable v : locals) vars.add(Json.arr().add(v.name()).raw(enc(values.get(v))));
            } catch (AbsentInformationException | InvalidStackFrameException | IllegalArgumentException ignored) {
            }
            sf.line = line;
            Json frame = Json.obj().put("id", sf.id).put("line", line).raw("vars", vars.toString());
            if (i == n - 1 && retHolder != null) {
                frame.raw("ret", retHolder == RETURN_VOID ? "{\"k\":\"prim\",\"type\":\"void\",\"r\":\"void\"}" : enc(((Object[]) retHolder)[0] instanceof Value v ? v : null));
            }
            stack.raw(frame.toString());
            topLine = line;
        }
        Json step = Json.obj().put("line", topLine).put("ev", ev).raw("stack", stack.toString());
        step.raw("heap", drainHeap());
        step.put("out", outputBytes());
        if (exc != null) step.raw("exc", exc.toString());
        emit(step.toString());
    }

    Json globalFrame() {
        Json vars = Json.arr();
        boolean qualify = staticFields.size() > 1;
        for (Map.Entry<String, List<String>> e : staticFields.entrySet()) {
            List<ReferenceType> types = vm.classesByName(e.getKey());
            if (types.isEmpty() || !types.get(0).isInitialized()) continue;
            ReferenceType type = types.get(0);
            for (String name : e.getValue()) {
                Field f = type.fieldByName(name);
                if (f == null) continue;
                String label = qualify ? simpleName(e.getKey()) + "." + name : name;
                vars.add(Json.arr().add(label).raw(enc(type.getValue(f))));
            }
        }
        return Json.obj().put("id", "global").put("line", 1).raw("vars", vars.toString());
    }

    void emit(String step) {
        try {
            if (stepCount > 0) trace.write(',');
            trace.write(step);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        bytesWritten += step.length() + 1;
        stepCount++;
        lastStep = step;
    }

    static long outputBytes() {
        try {
            return Files.size(Paths.get("out.txt"));
        } catch (IOException e) {
            return 0;
        }
    }

    // ─────────────────────────────────────────────────────────────────────
    // Values
    // ─────────────────────────────────────────────────────────────────────

    static final Set<String> BOXES = Set.of("java.lang.Integer", "java.lang.Long", "java.lang.Short", "java.lang.Byte",
            "java.lang.Double", "java.lang.Float", "java.lang.Boolean", "java.lang.Character");

    String enc(Value v) {
        if (v == null) return "{\"k\":\"none\"}";
        if (v instanceof BooleanValue b) return "{\"k\":\"bool\",\"v\":" + b.value() + "}";
        if (v instanceof CharValue c) return prim("char", Json.charLiteral(c.value()));
        if (v instanceof ByteValue || v instanceof ShortValue || v instanceof IntegerValue) {
            return "{\"k\":\"int\",\"v\":" + ((PrimitiveValue) v).longValue() + "}";
        }
        if (v instanceof LongValue l) {
            long x = l.value();
            return Math.abs(x) < (1L << 53) ? "{\"k\":\"int\",\"v\":" + x + "}" : "{\"k\":\"int\",\"v\":\"" + x + "\"}";
        }
        if (v instanceof FloatValue f) return floating(f.value(), Float.toString(f.value()));
        if (v instanceof DoubleValue d) return floating(d.value(), Double.toString(d.value()));
        if (v instanceof StringReference s) {
            String text = s.value();
            if (text.length() > MAX_STR) return "{\"k\":\"str\",\"v\":" + Json.quote(text.substring(0, MAX_STR)) + ",\"cut\":" + text.length() + "}";
            return "{\"k\":\"str\",\"v\":" + Json.quote(text) + "}";
        }
        if (v instanceof ObjectReference o) {
            ReferenceType type = o.referenceType();
            if (BOXES.contains(type.name())) {
                Field f = type.fieldByName("value");
                if (f != null) return enc(o.getValue(f));
            }
            if (type instanceof ClassType ct && ct.isEnum()) {
                Field f = findField(ct, "name");
                Value name = f == null ? null : o.getValue(f);
                return prim(simpleName(type.name()), simpleName(type.name()) + "." + (name instanceof StringReference s ? s.value() : "?"));
            }
            int id = objectIds.computeIfAbsent(o.uniqueID(), k -> objectIds.size() + 1);
            if (!heap.containsKey(id) && !pending.containsKey(id)) pending.put(id, o);
            return "{\"k\":\"ref\",\"id\":" + id + "}";
        }
        return prim("value", String.valueOf(v));
    }

    static String prim(String type, String repr) {
        return "{\"k\":\"prim\",\"type\":" + Json.quote(type) + ",\"r\":" + Json.quote(repr) + "}";
    }

    static String floating(double value, String repr) {
        if (Double.isNaN(value) || Double.isInfinite(value)) return "{\"k\":\"float\",\"v\":null,\"r\":" + Json.quote(repr) + "}";
        return "{\"k\":\"float\",\"v\":" + repr.replace("E", "e") + ",\"r\":" + Json.quote(repr) + "}";
    }

    String drainHeap() {
        while (!pending.isEmpty()) {
            Iterator<Map.Entry<Integer, ObjectReference>> it = pending.entrySet().iterator();
            Map.Entry<Integer, ObjectReference> e = it.next();
            it.remove();
            if (heap.containsKey(e.getKey())) continue;
            heap.put(e.getKey(), null);
            String encoded;
            try {
                encoded = heap.size() > MAX_HEAP_OBJECTS
                        ? other(e.getValue().referenceType().name(), "(heap display limit reached)")
                        : encodeObject(e.getValue());
            } catch (ObjectCollectedException | InvalidTypeException | ClassNotLoadedException ex) {
                encoded = other("object", "(collected)");
            } catch (RuntimeException ex) {
                encoded = other("object", "<unrenderable: " + ex.getClass().getSimpleName() + ">");
            }
            heap.put(e.getKey(), encoded);
        }
        StringBuilder sb = new StringBuilder("{");
        boolean first = true;
        for (Map.Entry<Integer, String> e : heap.entrySet()) {
            if (!first) sb.append(',');
            first = false;
            sb.append('"').append(e.getKey()).append("\":").append(e.getValue());
        }
        heap = new LinkedHashMap<>();
        return sb.append('}').toString();
    }

    static String other(String type, String repr) {
        return "{\"kind\":\"other\",\"type\":" + Json.quote(simpleName(type)) + ",\"repr\":" + Json.quote(repr) + "}";
    }

    static Field findField(ReferenceType type, String name) {
        for (Field f : type.allFields()) if (f.name().equals(name)) return f;
        return null;
    }

    Value field(ObjectReference o, String name) {
        Field f = findField(o.referenceType(), name);
        return f == null ? null : o.getValue(f);
    }

    int intField(ObjectReference o, String name) {
        return field(o, name) instanceof PrimitiveValue p ? p.intValue() : 0;
    }

    String sequence(String type, List<Value> values, int total) {
        StringBuilder items = new StringBuilder("[");
        for (int i = 0; i < values.size() && i < MAX_ITEMS; i++) {
            if (i > 0) items.append(',');
            items.append(enc(values.get(i)));
        }
        return "{\"kind\":\"" + type.split(":")[0] + "\",\"type\":" + Json.quote(type.split(":")[1]) + ",\"items\":" + items + "],\"more\":" + Math.max(0, total - MAX_ITEMS) + "}";
    }

    String encodeObject(ObjectReference o) throws InvalidTypeException, ClassNotLoadedException {
        ReferenceType type = o.referenceType();
        String name = type.name();

        if (o instanceof ArrayReference arr) {
            int len = arr.length();
            List<Value> values = len == 0 ? List.of() : arr.getValues(0, Math.min(len, MAX_ITEMS));
            String component = simpleName(name.substring(0, name.length() - 2));
            return sequence("list:" + component + "[]", values, len);
        }

        switch (name) {
            case "java.util.ArrayList", "java.util.Vector", "java.util.Stack" -> {
                int size = intField(o, name.equals("java.util.ArrayList") ? "size" : "elementCount");
                List<Value> values = size == 0 ? List.of()
                        : ((ArrayReference) field(o, "elementData")).getValues(0, Math.min(size, MAX_ITEMS));
                return sequence("list:" + simpleName(name), values, size);
            }
            case "java.util.LinkedList" -> {
                List<Value> values = new ArrayList<>();
                int size = intField(o, "size");
                for (Value node = field(o, "first"); node instanceof ObjectReference n && values.size() < MAX_ITEMS; node = field(n, "next")) {
                    values.add(field(n, "item"));
                }
                return sequence("list:LinkedList", values, size);
            }
            case "java.util.ArrayDeque" -> {
                ArrayReference elements = (ArrayReference) field(o, "elements");
                int head = intField(o, "head"), tail = intField(o, "tail"), cap = elements.length();
                List<Value> values = new ArrayList<>();
                int size = cap == 0 ? 0 : ((tail - head) % cap + cap) % cap;
                for (int i = 0; i < size && values.size() < MAX_ITEMS; i++) values.add(elements.getValue((head + i) % cap));
                return sequence("list:ArrayDeque", values, size);
            }
            case "java.util.PriorityQueue" -> {
                int size = intField(o, "size");
                List<Value> values = size == 0 ? List.of() : ((ArrayReference) field(o, "queue")).getValues(0, Math.min(size, MAX_ITEMS));
                return sequence("list:PriorityQueue", values, size);
            }
            case "java.util.Arrays$ArrayList" -> {
                ArrayReference a = (ArrayReference) field(o, "a");
                return sequence("list:List", a.getValues(0, Math.min(a.length(), MAX_ITEMS)), a.length());
            }
            case "java.util.ImmutableCollections$ListN" -> {
                ArrayReference a = (ArrayReference) field(o, "elements");
                return sequence("list:List", a.getValues(0, Math.min(a.length(), MAX_ITEMS)), a.length());
            }
            case "java.util.ImmutableCollections$List12" -> {
                List<Value> values = new ArrayList<>();
                values.add(field(o, "e0"));
                Value e1 = field(o, "e1");
                if (!(e1 instanceof ObjectReference r && r.referenceType().name().equals("java.lang.Object"))) values.add(e1);
                return sequence("list:List", values, values.size());
            }
            case "java.util.HashMap", "java.util.LinkedHashMap", "java.util.TreeMap" -> {
                return dict(simpleName(name), mapEntries(o), intField(o, "size"));
            }
            case "java.util.HashSet", "java.util.LinkedHashSet", "java.util.TreeSet" -> {
                ObjectReference map = (ObjectReference) field(o, name.equals("java.util.TreeSet") ? "m" : "map");
                List<Value[]> entries = map == null ? List.of() : mapEntries(map);
                List<Value> keys = new ArrayList<>();
                for (Value[] kv : entries) keys.add(kv[0]);
                return sequence("set:" + simpleName(name), keys, map == null ? 0 : intField(map, "size"));
            }
            default -> {
            }
        }

        if (userClasses.contains(name) || !(name.startsWith("java.") || name.startsWith("jdk.") || name.startsWith("sun."))) {
            StringBuilder fields = new StringBuilder("[");
            List<Field> all = new ArrayList<>();
            for (Field f : type.allFields()) if (!f.isStatic() && !f.isSynthetic()) all.add(f);
            Map<Field, Value> values = o.getValues(all);
            int count = 0;
            for (Field f : all) {
                if (count++ >= MAX_ITEMS) break;
                if (count > 1) fields.append(',');
                fields.append("[").append(Json.quote(f.name())).append(',').append(enc(values.get(f))).append(']');
            }
            return "{\"kind\":\"instance\",\"type\":" + Json.quote(simpleName(name)) + ",\"fields\":" + fields + "]}";
        }
        if (name.startsWith("java.lang.Throwable") || o.referenceType() instanceof ClassType ct && isThrowable(ct)) {
            return other(name, simpleName(name) + ": " + exceptionMessage(o));
        }
        return other(name, simpleName(name));
    }

    static boolean isThrowable(ClassType ct) {
        for (ClassType c = ct; c != null; c = c.superclass()) if (c.name().equals("java.lang.Throwable")) return true;
        return false;
    }

    List<Value[]> mapEntries(ObjectReference map) {
        List<Value[]> out = new ArrayList<>();
        String name = map.referenceType().name();
        if (name.equals("java.util.TreeMap")) {
            Deque<ObjectReference> stack = new ArrayDeque<>();
            Value cur = field(map, "root");
            while ((cur instanceof ObjectReference || !stack.isEmpty()) && out.size() < MAX_ITEMS) {
                while (cur instanceof ObjectReference n) {
                    stack.push(n);
                    cur = field(n, "left");
                }
                ObjectReference n = stack.pop();
                out.add(new Value[] {field(n, "key"), field(n, "value")});
                cur = field(n, "right");
            }
            return out;
        }
        if (name.equals("java.util.LinkedHashMap")) {
            for (Value e = field(map, "head"); e instanceof ObjectReference n && out.size() < MAX_ITEMS; e = field(n, "after")) {
                out.add(new Value[] {field(n, "key"), field(n, "value")});
            }
            return out;
        }
        if (field(map, "table") instanceof ArrayReference table) {
            for (Value bucket : table.getValues()) {
                for (Value e = bucket; e instanceof ObjectReference n && out.size() < MAX_ITEMS; e = field(n, "next")) {
                    out.add(new Value[] {field(n, "key"), field(n, "value")});
                }
                if (out.size() >= MAX_ITEMS) break;
            }
        }
        return out;
    }

    String dict(String type, List<Value[]> entries, int size) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < entries.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append('[').append(enc(entries.get(i)[0])).append(',').append(enc(entries.get(i)[1])).append(']');
        }
        return "{\"kind\":\"dict\",\"type\":" + Json.quote(type) + ",\"entries\":" + sb + "],\"more\":" + Math.max(0, size - entries.size()) + "}";
    }

    String exceptionMessage(ObjectReference exc) {
        try {
            Value msg = field(exc, "detailMessage");
            if (msg instanceof StringReference s) return truncate(s.value(), 300);
        } catch (RuntimeException ignored) {
        }
        return "";
    }

    static String truncate(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max - 1) + "…";
    }

    String shortText(Value v) {
        if (v == null) return "null";
        if (v instanceof StringReference s) return truncate(Json.quote(s.value()), 48);
        if (v instanceof CharValue c) return Json.charLiteral(c.value());
        if (v instanceof PrimitiveValue) return v.toString();
        ObjectReference o = (ObjectReference) v;
        String name = o.referenceType().name();
        if (BOXES.contains(name)) return shortText(field(o, "value"));
        if (o instanceof ArrayReference a) return simpleName(name.substring(0, name.length() - 2)) + "[" + a.length() + "]";
        int id = objectIds.computeIfAbsent(o.uniqueID(), k -> objectIds.size() + 1);
        return simpleName(name) + "#" + id;
    }

    // ─────────────────────────────────────────────────────────────────────
    // Finish
    // ─────────────────────────────────────────────────────────────────────

    void finish() throws IOException {
        int exitCode = 0;
        if (vm != null) {
            try {
                if (!end.isEmpty()) vm.exit(1);
            } catch (VMDisconnectedException ignored) {
            }
            try {
                Process p = vm.process();
                if (p.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) exitCode = p.exitValue();
                else p.destroyForcibly();
            } catch (InterruptedException ignored) {
            }
        }

        Path failure = Paths.get("failure.txt");
        if (end.isEmpty() && Files.exists(failure)) {
            String[] parts = new String(Files.readAllBytes(failure), StandardCharsets.UTF_8).split("\n", 4);
            String type = simpleName(parts[0]);
            String msg = parts.length > 1 ? parts[1] : "";
            end.put("reason", "exception");
            end.put("message", msg.isEmpty() ? type : type + ": " + msg);
            if (parts.length > 3) end.put("traceback", parts[3].stripTrailing());
            if (parts.length > 2) end.put("line", parts[2]);
            String base = lastThrowStep != null ? lastThrowStep : lastStep;
            if (base != null) {
                String exc = Json.obj().put("type", type).put("msg", truncate(msg, 300)).toString();
                emit(replaceEvent(base, "uncaught", exc));
            }
        } else if (end.isEmpty()) {
            if (exitCode != 0) {
                end.put("reason", "exit");
                end.put("message", "Program called System.exit(" + exitCode + ")");
                end.put("exitCode", String.valueOf(exitCode));
            } else {
                end.put("reason", "finished");
            }
            if (lastStep != null) emit(replaceEvent(lastStep, "finish", null));
        }

        // byte offsets → character offsets for the UI
        byte[] outBytes = Files.exists(Paths.get("out.txt")) ? Files.readAllBytes(Paths.get("out.txt")) : new byte[0];
        // Windows println writes CRLF; the UI (and every other language) uses LF
        String stdout = new String(outBytes, StandardCharsets.UTF_8).replace("\r\n", "\n");
        trace.write("],\"frames\":{");
        boolean first = true;
        for (Map.Entry<String, Json> e : frameMeta.entrySet()) {
            if (!first) trace.write(',');
            first = false;
            trace.write(Json.quote(e.getKey()) + ":" + e.getValue());
        }
        trace.write("},\"stdout\":" + Json.quote(stdout));
        trace.write(",\"stderrRanges\":" + errRanges(outBytes));
        Json endJson = Json.obj();
        for (Map.Entry<String, String> e : end.entrySet()) {
            if (e.getKey().equals("line") || e.getKey().equals("exitCode")) endJson.raw(e.getKey(), e.getValue().matches("-?\\d+") && !e.getValue().equals("-1") ? e.getValue() : "null");
            else endJson.put(e.getKey(), e.getValue());
        }
        trace.write(",\"end\":" + endJson + ",\"watches\":[],\"stats\":" + Json.obj().put("steps", stepCount)
                .put("durationMs", System.currentTimeMillis() - started).put("maxDepth", maxDepth).put("calls", calls)
                + ",\"compileError\":null}");
        trace.close();
        rewriteOffsets(outBytes);
    }

    static String replaceEvent(String step, String ev, String exc) {
        String s = step.replaceFirst("\"ev\":\"[a-z]+\"", "\"ev\":\"" + ev + "\"");
        s = s.replaceFirst(",\"exc\":\\{[^}]*\\}", "");
        if (exc != null) s = s.substring(0, s.length() - 1) + ",\"exc\":" + exc + "}";
        return s;
    }

    static String errRanges(byte[] outBytes) throws IOException {
        Path p = Paths.get("err_ranges.txt");
        StringBuilder sb = new StringBuilder("[");
        if (Files.exists(p)) {
            int[] prefix = charPrefix(outBytes);
            long lastEnd = -1;
            boolean first = true;
            for (String line : Files.readAllLines(p)) {
                String[] parts = line.trim().split(" ");
                if (parts.length != 2) continue;
                int a = prefix[(int) Math.min(Long.parseLong(parts[0]), outBytes.length)];
                int b = prefix[(int) Math.min(Long.parseLong(parts[1]), outBytes.length)];
                if (a == lastEnd && sb.length() > 1) {
                    int cut = sb.lastIndexOf(",");
                    sb.setLength(cut);
                    sb.append(',').append(b).append(']');
                } else {
                    if (!first) sb.append(',');
                    sb.append('[').append(a).append(',').append(b).append(']');
                }
                first = false;
                lastEnd = b;
            }
        }
        return sb.append(']').toString();
    }

    /** prefix[i] = number of UTF-16 chars decoded from the first i bytes. */
    static int[] charPrefix(byte[] bytes) {
        int[] prefix = new int[bytes.length + 1];
        int chars = 0;
        for (int i = 0; i < bytes.length; i++) {
            prefix[i] = chars;
            int b = bytes[i] & 0xff;
            if (b == '\r' && i + 1 < bytes.length && bytes[i + 1] == '\n') continue; // dropped from stdout
            if ((b & 0xc0) != 0x80) chars += b >= 0xf0 ? 2 : 1; // lead byte; 4-byte sequences are surrogate pairs
        }
        prefix[bytes.length] = chars;
        return prefix;
    }

    /** Steps recorded byte offsets in "out"; convert them to character offsets in place. */
    void rewriteOffsets(byte[] outBytes) throws IOException {
        boolean ascii = true;
        for (byte b : outBytes) if (b < 0 || b == '\r') {
            ascii = false;
            break;
        }
        if (ascii) return;
        // non-ASCII output is rare in step-heavy programs; a regex pass is fine
        int[] prefix = charPrefix(outBytes);
        String text = new String(Files.readAllBytes(tracePath), StandardCharsets.UTF_8);
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("\"out\":(\\d+)").matcher(text);
        StringBuilder sb = new StringBuilder();
        while (m.find()) {
            int bytes = (int) Math.min(Long.parseLong(m.group(1)), outBytes.length);
            m.appendReplacement(sb, "\"out\":" + prefix[bytes]);
        }
        m.appendTail(sb);
        Files.write(tracePath, sb.toString().getBytes(StandardCharsets.UTF_8));
    }

    // ─────────────────────────────────────────────────────────────────────
    // Minimal JSON builder
    // ─────────────────────────────────────────────────────────────────────

    static final class Json {
        private final StringBuilder sb;
        private final boolean object;
        private boolean empty = true;
        private final Set<String> keys = new HashSet<>();
        private final Map<String, String> fields;

        private Json(boolean object) {
            this.object = object;
            this.sb = object ? null : new StringBuilder("[");
            this.fields = object ? new LinkedHashMap<>() : null;
        }

        static Json obj() {
            return new Json(true);
        }

        static Json arr() {
            return new Json(false);
        }

        Json put(String key, String value) {
            return raw(key, quote(value));
        }

        Json put(String key, long value) {
            return raw(key, Long.toString(value));
        }

        Json raw(String key, String json) {
            fields.put(key, json);
            keys.add(key);
            return this;
        }

        boolean has(String key) {
            return keys.contains(key);
        }

        Json add(String value) {
            return raw(quote(value));
        }

        Json add(Json value) {
            return raw(value.toString());
        }

        Json raw(String json) {
            if (!empty) sb.append(',');
            sb.append(json);
            empty = false;
            return this;
        }

        @Override
        public String toString() {
            if (!object) return sb + "]";
            StringBuilder out = new StringBuilder("{");
            boolean first = true;
            for (Map.Entry<String, String> e : fields.entrySet()) {
                if (!first) out.append(',');
                first = false;
                out.append(quote(e.getKey())).append(':').append(e.getValue());
            }
            return out.append('}').toString();
        }

        static String quote(String s) {
            if (s == null) return "null";
            StringBuilder out = new StringBuilder(s.length() + 2).append('"');
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                switch (c) {
                    case '"' -> out.append("\\\"");
                    case '\\' -> out.append("\\\\");
                    case '\n' -> out.append("\\n");
                    case '\r' -> out.append("\\r");
                    case '\t' -> out.append("\\t");
                    default -> {
                        if (c < 0x20 || c == 0x2028 || c == 0x2029) out.append(String.format("\\u%04x", (int) c));
                        else out.append(c);
                    }
                }
            }
            return out.append('"').toString();
        }

        static String charLiteral(char c) {
            String q = quote(String.valueOf(c));
            return "'" + q.substring(1, q.length() - 1).replace("\\\"", "\"").replace("'", "\\'") + "'";
        }
    }
}
