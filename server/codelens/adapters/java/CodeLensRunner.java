import java.io.*;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;

/**
 * Runs inside the traced JVM. Redirects I/O to files the tracer can observe
 * synchronously, then invokes the user's main method.
 *
 * args: mainClass
 * files (relative to the working directory):
 *   stdin.txt       program input
 *   out.txt         stdout + stderr, in order, flushed on every write
 *   err_ranges.txt  "start end" byte ranges of out.txt written to stderr
 *   failure.txt     uncaught exception: type, message, line, then traceback
 */
public final class CodeLensRunner {
    private static final Object LOCK = new Object();
    private static FileOutputStream out;
    private static FileOutputStream ranges;
    private static long written = 0;

    private static final class Sink extends OutputStream {
        private final boolean err;

        Sink(boolean err) {
            this.err = err;
        }

        @Override
        public void write(int b) throws IOException {
            write(new byte[] {(byte) b}, 0, 1);
        }

        @Override
        public void write(byte[] b, int off, int len) throws IOException {
            if (len <= 0) return;
            synchronized (LOCK) {
                out.write(b, off, len);
                if (err) ranges.write((written + " " + (written + len) + "\n").getBytes(StandardCharsets.US_ASCII));
                written += len;
            }
        }
    }

    public static void main(String[] args) throws Exception {
        out = new FileOutputStream("out.txt");
        ranges = new FileOutputStream("err_ranges.txt");
        System.setOut(new PrintStream(new Sink(false), true, StandardCharsets.UTF_8));
        System.setErr(new PrintStream(new Sink(true), true, StandardCharsets.UTF_8));
        System.setIn(new FileInputStream("stdin.txt"));

        Class<?> cls = Class.forName(args[0]);
        try {
            invokeMain(cls);
        } catch (InvocationTargetException e) {
            report(e.getCause() == null ? e : e.getCause());
            System.exit(1);
        }
        System.out.flush();
        System.exit(0);
    }

    /** Supports classic `static void main(String[])` and Java 25 instance / no-arg mains. */
    private static void invokeMain(Class<?> cls) throws Exception {
        Method m = find(cls, true, true);
        if (m == null) m = find(cls, true, false);
        Object target = null;
        if (m == null) {
            m = find(cls, false, true);
            if (m == null) m = find(cls, false, false);
            if (m == null) throw new NoSuchMethodException("No main method found in " + cls.getName());
            Constructor<?> c = cls.getDeclaredConstructor();
            c.setAccessible(true);
            target = c.newInstance();
        }
        m.setAccessible(true);
        if (m.getParameterCount() == 1) m.invoke(target, (Object) new String[0]);
        else m.invoke(target);
    }

    private static Method find(Class<?> cls, boolean isStatic, boolean withArgs) {
        for (Class<?> c = cls; c != null && c != Object.class; c = c.getSuperclass()) {
            for (Method m : c.getDeclaredMethods()) {
                if (!m.getName().equals("main") || Modifier.isStatic(m.getModifiers()) != isStatic) continue;
                Class<?>[] p = m.getParameterTypes();
                if (withArgs ? (p.length == 1 && p[0] == String[].class) : p.length == 0) return m;
            }
        }
        return null;
    }

    private static boolean isUserFrame(StackTraceElement el) {
        String c = el.getClassName();
        return !(c.startsWith("java.") || c.startsWith("jdk.") || c.startsWith("sun.")
                || c.startsWith("CodeLensRunner") || el.getLineNumber() < 0);
    }

    private static void report(Throwable t) throws IOException {
        StringBuilder tb = new StringBuilder();
        tb.append("Exception in thread \"main\" ").append(t).append('\n');
        int line = -1;
        for (StackTraceElement el : t.getStackTrace()) {
            if (!isUserFrame(el)) continue;
            if (line < 0) line = el.getLineNumber();
            tb.append("\tat ").append(el.getClassName()).append('.').append(el.getMethodName())
              .append(" (line ").append(el.getLineNumber()).append(")\n");
        }
        for (Throwable c = t.getCause(); c != null && c != t; c = c.getCause()) {
            tb.append("Caused by: ").append(c).append('\n');
        }
        System.err.print(tb);
        System.err.flush();
        String msg = t.getMessage() == null ? "" : t.getMessage();
        String text = t.getClass().getName() + "\n" + msg.replace('\n', ' ') + "\n" + line + "\n" + tb;
        Files.write(Paths.get("failure.txt"), text.getBytes(StandardCharsets.UTF_8));
    }
}
