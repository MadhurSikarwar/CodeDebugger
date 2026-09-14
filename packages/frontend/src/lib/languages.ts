/** Per-language presentation rules for the UI (the backend decides what can run). */

export type LanguageId = "python" | "javascript" | "typescript" | "java" | "c" | "cpp";

export interface LanguageSpec {
  id: LanguageId;
  label: string;
  /** Monaco language id */
  monaco: string;
  /** file name shown in the editor tab */
  fileName: string;
  /** line comment prefix, for stripping comments from inline-value scans */
  comment: string;
  keywords: Set<string>;
  /** how primitive values are spelled */
  syntax: { none: string; bools: [string, string]; quote: "'" | '"' };
  /** extra seconds the backend needs to start (JVM, gdb) */
  timeoutSec: number;
  /** watches & conditional breakpoints are evaluated by the tracer */
  watches: boolean;
  /** words the narration uses */
  words: { handler: string; globalFrame: string };
}

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean));

export const LANGUAGES: Record<LanguageId, LanguageSpec> = {
  python: {
    id: "python",
    label: "Python",
    monaco: "python",
    fileName: "main.py",
    comment: "#",
    keywords: words(
      "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield print len range self",
    ),
    syntax: { none: "None", bools: ["False", "True"], quote: "'" },
    timeoutSec: 10,
    watches: true,
    words: { handler: "except", globalFrame: "Global frame" },
  },
  javascript: {
    id: "javascript",
    label: "JavaScript",
    monaco: "javascript",
    fileName: "main.js",
    comment: "//",
    keywords: words(
      "async await break case catch class const continue debugger default delete do else export extends false finally for function if import in instanceof let new null of return super switch this throw true try typeof undefined var void while with yield console log length push",
    ),
    syntax: { none: "null", bools: ["false", "true"], quote: '"' },
    timeoutSec: 10,
    watches: true,
    words: { handler: "catch", globalFrame: "Global scope" },
  },
  typescript: {
    id: "typescript",
    label: "TypeScript",
    monaco: "typescript",
    fileName: "main.ts",
    comment: "//",
    keywords: words(
      "abstract any as async await boolean break case catch class const constructor continue declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface keyof let module namespace never new null number object of private protected public readonly return set static string super switch symbol this throw true try type typeof undefined unknown var void while yield console log length push",
    ),
    syntax: { none: "null", bools: ["false", "true"], quote: '"' },
    timeoutSec: 10,
    watches: true,
    words: { handler: "catch", globalFrame: "Global scope" },
  },
  java: {
    id: "java",
    label: "Java",
    monaco: "java",
    fileName: "Main.java",
    comment: "//",
    keywords: words(
      "abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new null package private protected public return short static super switch synchronized this throw throws transient true false try void volatile while var record String System out println length size add get put",
    ),
    syntax: { none: "null", bools: ["false", "true"], quote: '"' },
    timeoutSec: 10,
    watches: false,
    words: { handler: "catch", globalFrame: "Static fields" },
  },
  c: {
    id: "c",
    label: "C",
    monaco: "cpp",
    fileName: "main.c",
    comment: "//",
    keywords: words(
      "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while NULL printf scanf malloc calloc realloc free include define main",
    ),
    syntax: { none: "NULL", bools: ["false", "true"], quote: '"' },
    timeoutSec: 20,
    watches: true,
    words: { handler: "handler", globalFrame: "Global variables" },
  },
  cpp: {
    id: "cpp",
    label: "C++",
    monaco: "cpp",
    fileName: "main.cpp",
    comment: "//",
    keywords: words(
      "alignas alignof auto bool break case catch char class const constexpr continue default delete do double else enum explicit extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void while std cout cin endl vector string include main",
    ),
    syntax: { none: "nullptr", bools: ["false", "true"], quote: '"' },
    timeoutSec: 20,
    watches: true,
    words: { handler: "catch", globalFrame: "Global variables" },
  },
};

export const LANGUAGE_ORDER: LanguageId[] = ["python", "javascript", "typescript", "java", "c", "cpp"];

export function languageSpec(id: string | undefined): LanguageSpec {
  return LANGUAGES[(id as LanguageId) ?? "python"] ?? LANGUAGES.python;
}
