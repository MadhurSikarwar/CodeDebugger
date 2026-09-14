/**
 * Beginner-friendly explanations for common runtime and compile errors, per
 * language. Hints use `backticks` for code spans, like narration text.
 */

interface Rule {
  type: RegExp;
  message?: RegExp;
  hint: (m: RegExpMatchArray | null) => string;
}

const PYTHON: Rule[] = [
  {
    type: /^IndexError$/,
    message: /out of range/,
    hint: () =>
      "You asked for a position that doesn't exist. A sequence of length `n` has indexes `0` to `n - 1` — check loop bounds like `range(len(xs))` versus `range(len(xs) + 1)`, and whether the list is empty.",
  },
  {
    type: /^IndexError$/,
    message: /pop from empty/,
    hint: () => "`pop()` was called on an empty list. Check `if stack:` before popping.",
  },
  {
    type: /^KeyError$/,
    hint: () =>
      "The dictionary has no such key. Test with `key in d` first, or use `d.get(key, default)`. Remember keys are exact: `'1'` and `1` are different.",
  },
  {
    type: /^(TypeError|AttributeError)$/,
    message: /'NoneType'/,
    hint: () =>
      "A value you're using is `None`. The usual cause is a function that forgot to `return` something, or a method like `list.sort()` / `list.append()` that changes the list in place and returns `None`.",
  },
  {
    type: /^TypeError$/,
    message: /can only concatenate str|must be str, not|unsupported operand type\(s\) for \+: 'int' and 'str'/,
    hint: () => "You're mixing text and numbers. Convert first: `str(n)` to join with text, or `int(s)` / `float(s)` to do math.",
  },
  {
    type: /^TypeError$/,
    message: /unsupported operand type/,
    hint: () => "The operator doesn't work with these two types. Look at the types of both sides in the memory view.",
  },
  {
    type: /^TypeError$/,
    message: /missing (\d+) required positional argument/,
    hint: () => "The function was called with too few arguments. Compare the call with the function's `def` line.",
  },
  {
    type: /^TypeError$/,
    message: /takes (\d+) positional arguments? but (\d+) (were|was) given/,
    hint: () =>
      "Too many arguments were passed. For methods, remember `self` counts: `def area(self)` is called as `shape.area()`.",
  },
  {
    type: /^TypeError$/,
    message: /object is not (subscriptable|iterable|callable)/,
    hint: (m) =>
      m?.[1] === "callable"
        ? "Something that isn't a function was called with `()`. Did a variable reuse a function's name (like `list = [...]`)?"
        : m?.[1] === "iterable"
          ? "You tried to loop over something that isn't a collection (for example an `int`). Did you mean `range(n)`?"
          : "You used `[...]` on a value that doesn't support indexing. Check what type the variable actually holds.",
  },
  {
    type: /^UnboundLocalError$/,
    hint: () =>
      "Assigning to a variable anywhere in a function makes it local to that function, so reading it before the assignment fails. Use `global name` / `nonlocal name`, or pass the value in as a parameter.",
  },
  {
    type: /^NameError$/,
    message: /name '([^']+)' is not defined/,
    hint: (m) =>
      `\`${m?.[1] ?? "That name"}\` doesn't exist at this point. Check the spelling, whether it's defined before this line runs, and whether it only exists inside another function.`,
  },
  {
    type: /^AttributeError$/,
    message: /'(\w+)' object has no attribute '(\w+)'/,
    hint: (m) =>
      `A \`${m?.[1]}\` has no \`${m?.[2]}\`. Check the spelling, and whether the attribute is set in \`__init__\` before it's used.`,
  },
  {
    type: /^ZeroDivisionError$/,
    hint: () => "Division by zero. Guard the division, e.g. `if count: average = total / count`.",
  },
  {
    type: /^RecursionError$/,
    hint: () =>
      "The function kept calling itself without stopping. Make sure there's a base case, and that every recursive call moves closer to it — watch the stack grow in the memory view.",
  },
  {
    type: /^ValueError$/,
    message: /invalid literal for int\(\)/,
    hint: () => "`int()` got text that isn't a whole number (spaces, letters or a decimal point). Use `.strip()` or `float()`, or validate first.",
  },
  {
    type: /^ValueError$/,
    message: /(too many|not enough) values to unpack/,
    hint: () => "The number of names on the left doesn't match the number of items on the right of the `=`.",
  },
  {
    type: /^ValueError$/,
    message: /is not in list/,
    hint: () => "`list.index()` / `list.remove()` couldn't find that value. Check with `value in xs` first.",
  },
  {
    type: /^EOFError$/,
    hint: () => "`input()` ran out of lines. Add one line per `input()` call in the Input (stdin) tab, then run again.",
  },
  {
    type: /^(ModuleNotFoundError|ImportError)$/,
    hint: () => "That module isn't available in this Python environment. Standard-library modules work; third-party packages must be installed on the server.",
  },
  {
    type: /^StopIteration$/,
    hint: () => "`next()` was called on an iterator or generator that has no items left.",
  },
  {
    type: /^AssertionError$/,
    hint: () => "An `assert` condition was false. Inspect the variables at this step to see which assumption broke.",
  },
  {
    type: /^IndentationError$|^TabError$/,
    hint: () => "Python uses indentation to group code. Make every line in a block line up, and don't mix tabs and spaces.",
  },
  {
    type: /^SyntaxError$/,
    message: /expected ':'/,
    hint: () => "Lines starting with `if`, `for`, `while`, `def`, `class`, `try`, `else`… must end with `:`.",
  },
  {
    type: /^SyntaxError$/,
    message: /was never closed|unexpected EOF/,
    hint: () => "A bracket or quote was opened but never closed. Look at the highlighted line and the ones above it.",
  },
  {
    type: /^SyntaxError$/,
    message: /invalid syntax. Maybe you meant '==' or ':=' instead of '='/,
    hint: () => "Use `==` to compare values; a single `=` assigns.",
  },
];

const JAVASCRIPT: Rule[] = [
  {
    type: /^TypeError$/,
    message: /Cannot read properties of (undefined|null) \(reading '([^']+)'\)/,
    hint: (m) =>
      `You read \`.${m?.[2]}\` from a value that is \`${m?.[1]}\`. Check that the variable was assigned, that a function actually \`return\`ed something, or that an array index exists.`,
  },
  {
    type: /^TypeError$/,
    message: /Cannot set properties of (undefined|null)/,
    hint: () => "You assigned a property on `undefined`/`null`. Create the object first (e.g. `obj = {}`) before setting fields on it.",
  },
  {
    type: /^TypeError$/,
    message: /is not a function/,
    hint: () => "Something that isn't a function was called with `()`. Check the name's spelling and whether the method exists on that type.",
  },
  {
    type: /^TypeError$/,
    message: /Assignment to constant variable/,
    hint: () => "A `const` can't be reassigned. Use `let` if the value needs to change (changing the contents of a `const` array or object is fine).",
  },
  {
    type: /^TypeError$/,
    message: /is not iterable/,
    hint: () => "`for…of` and spread only work on iterables (arrays, strings, Maps, Sets). Did you mean `Object.entries(obj)`?",
  },
  {
    type: /^ReferenceError$/,
    message: /Cannot access '([^']+)' before initialization/,
    hint: (m) => `\`${m?.[1]}\` is declared with \`let\`/\`const\` further down; it can't be used before that line runs (the "temporal dead zone").`,
  },
  {
    type: /^ReferenceError$/,
    message: /([\w$]+) is not defined/,
    hint: (m) => `\`${m?.[1]}\` doesn't exist here. Check the spelling, and whether it was declared inside another function or block.`,
  },
  {
    type: /^RangeError$/,
    message: /Maximum call stack size exceeded/,
    hint: () => "A function kept calling itself without stopping. Make sure recursion has a base case that is always reached.",
  },
  {
    type: /^SyntaxError$/,
    hint: () => "The code isn't valid syntax here — look for a missing bracket, comma or quote on the highlighted line or just before it.",
  },
];

const JAVA: Rule[] = [
  {
    type: /^NullPointerException$/,
    hint: () =>
      "A variable holding `null` was used as if it pointed to an object. Make sure the object was created with `new` (or returned by a method) before calling methods or reading fields on it.",
  },
  {
    type: /IndexOutOfBoundsException$/,
    hint: () => "An index is outside the valid range. Arrays of length `n` have indexes `0` to `n - 1` — check loop conditions like `i <= arr.length` (should be `<`).",
  },
  {
    type: /^ArithmeticException$/,
    hint: () => "Integer division by zero. Check the divisor before dividing.",
  },
  {
    type: /^ClassCastException$/,
    hint: () => "An object was cast to a type it isn't. Check with `instanceof` before casting.",
  },
  {
    type: /^NumberFormatException$/,
    hint: () => "`Integer.parseInt` (or similar) got text that isn't a number. Trim spaces and validate the input first.",
  },
  {
    type: /^(InputMismatchException|NoSuchElementException)$/,
    hint: () => "`Scanner` couldn't read what the program asked for. Check the Input tab: every `nextInt()` / `nextLine()` needs matching input.",
  },
  {
    type: /^StackOverflowError$/,
    hint: () => "A method kept calling itself without stopping. Make sure the recursion has a base case that is always reached.",
  },
  {
    type: /^ConcurrentModificationException$/,
    hint: () => "A collection was modified while a for-each loop was iterating over it. Use an `Iterator` and `iterator.remove()`, or apply the changes after the loop.",
  },
  {
    type: /^CompileError$/,
    message: /cannot find symbol/,
    hint: () => "The compiler doesn't know that name. Check spelling and capitalisation, imports (e.g. `import java.util.*;`), and that the variable is declared in this scope.",
  },
  {
    type: /^CompileError$/,
    message: /';' expected/,
    hint: () => "Java statements end with `;`.",
  },
  {
    type: /^CompileError$/,
    message: /incompatible types/,
    hint: () => "The value's type doesn't match the variable's type. Convert explicitly (e.g. `(int) x`, `String.valueOf(n)`).",
  },
  {
    type: /^CompileError$/,
    message: /missing return statement/,
    hint: () => "Every path through a non-`void` method must `return` a value — including after loops and in every `if`/`else` branch.",
  },
];

const C_FAMILY: Rule[] = [
  {
    type: /^SIGSEGV$/,
    hint: () =>
      "The program touched memory it doesn't own. Common causes: dereferencing `NULL` or an uninitialised pointer, using memory after `free`/`delete`, an array index out of bounds, or unbounded recursion. Step back to find the invalid pointer.",
  },
  {
    type: /^SIGFPE$/,
    hint: () => "Integer division (or `%`) by zero. Check the divisor before dividing.",
  },
  {
    type: /^SIGABRT$/,
    hint: () => "The program aborted — often a failed `assert`, a double `free`, or an uncaught C++ exception.",
  },
  {
    type: /(runtime_error|logic_error|out_of_range|invalid_argument|bad_alloc|length_error|exception)$/,
    hint: () => "An exception was thrown and no `catch` handled it, so the program was terminated. Wrap the call in `try { … } catch (const std::exception &e) { … }`.",
  },
  {
    type: /^CompileError$/,
    message: /expected ';'/,
    hint: () => "Statements end with `;`. The compiler often points at the line just after the one missing it.",
  },
  {
    type: /^CompileError$/,
    message: /undeclared|was not declared/,
    hint: () => "That name isn't declared here. Check spelling, the `#include` it needs (e.g. `<stdio.h>`, `<string>`), and that it's declared before use.",
  },
  {
    type: /^CompileError$/,
    message: /implicit declaration of function/,
    hint: () => "The function is used before it's declared. Add the right `#include` or a prototype above `main`.",
  },
];

const RULES: Record<string, Rule[]> = {
  python: PYTHON,
  javascript: JAVASCRIPT,
  typescript: JAVASCRIPT,
  java: JAVA,
  c: C_FAMILY,
  cpp: C_FAMILY,
};

export function errorHint(type: string | undefined, message: string | undefined, language = "python"): string | null {
  if (!type) return null;
  for (const rule of RULES[language] ?? PYTHON) {
    if (!rule.type.test(type)) continue;
    if (rule.message) {
      const m = (message ?? "").match(rule.message);
      if (!m) continue;
      return rule.hint(m);
    }
    return rule.hint(null);
  }
  return null;
}
