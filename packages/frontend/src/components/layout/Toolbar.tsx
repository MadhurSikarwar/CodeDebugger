import { useEffect, useRef, useState } from "react";
import type { LanguageInfo } from "@codelens/core";
import { fetchLanguages } from "../../lib/api";
import { EXAMPLES, type Example } from "../../lib/examples";
import { LANGUAGE_ORDER, LANGUAGES, languageSpec, type LanguageId } from "../../lib/languages";
import { shareUrl } from "../../lib/share";
import { isStale, useExecution } from "../../stores/executionStore";
import { useLibrary, type SavedProgram } from "../../stores/libraryStore";
import { useSettings, type Settings } from "../../stores/settingsStore";
import "./Toolbar.css";

function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

function MyPrograms({ onLoad }: { onLoad: (p: SavedProgram) => void }) {
  const programs = useLibrary((s) => s.programs);
  const save = useLibrary((s) => s.save);
  const remove = useLibrary((s) => s.remove);
  const showToast = useExecution((s) => s.showToast);
  const [name, setName] = useState("");

  return (
    <div className="menu-mine">
      <div className="menu-group-title">My programs</div>
      <form
        className="mine-save"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          const { code, stdin, watches, language } = useExecution.getState();
          const overwrote = save({ name, code, stdin, watches, language });
          showToast(overwrote ? `Updated “${name.trim()}”` : `Saved “${name.trim()}”`);
          setName("");
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name this program to save it…" maxLength={60} />
        <button type="submit" disabled={!name.trim()}>
          Save
        </button>
      </form>
      {programs.length === 0 ? (
        <div className="mine-empty">Saved programs stay in this browser.</div>
      ) : (
        <div className="mine-list">
          {programs.map((p) => (
            <div key={p.name} className="mine-row">
              <button className="menu-item" onClick={() => onLoad(p)}>
                <span className="menu-item-title">{p.name}</span>
                <span className="menu-item-sub">
                  {languageSpec(p.language).label} · {p.code.split("\n").length} lines · {new Date(p.updatedAt).toLocaleString()}
                </span>
              </button>
              <button
                className="mine-delete"
                title="Delete"
                onClick={() => window.confirm(`Delete “${p.name}”?`) && remove(p.name)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ProgramsMenu() {
  const [open, setOpen] = useState(false);
  const loadExample = useExecution((s) => s.loadExample);
  const language = useExecution((s) => s.language);
  const ref = useDismiss(open, () => setOpen(false));
  const groups = EXAMPLES.filter((e) => e.language === language).reduce<Record<string, Example[]>>((acc, e) => {
    (acc[e.category] ??= []).push(e);
    return acc;
  }, {});

  const load = (p: Pick<Example, "code" | "stdin" | "watches"> & { language?: string }) => {
    const current = useExecution.getState().code;
    const known =
      current.trim() === "" ||
      EXAMPLES.some((x) => x.code === current) ||
      useLibrary.getState().programs.some((x) => x.code === current);
    if (!known && !window.confirm("Replace your current (unsaved) code?")) return;
    loadExample(p);
    setOpen(false);
  };

  return (
    <div className="menu-wrap" ref={ref}>
      <button className={`tb-btn${open ? " on" : ""}`} onClick={() => setOpen(!open)}>
        Programs <span className="caret">▾</span>
      </button>
      {open && (
        <div className="menu menu-examples">
          <MyPrograms onLoad={load} />
          {Object.entries(groups).map(([cat, items]) => (
            <div key={cat} className="menu-group">
              <div className="menu-group-title">{cat}</div>
              {items.map((e) => (
                <button key={e.id} className="menu-item" onClick={() => load(e)}>
                  <span className="menu-item-title">{e.title}</span>
                  <span className="menu-item-sub">{e.blurb}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LanguagePicker() {
  const language = useExecution((s) => s.language);
  const setLanguage = useExecution((s) => s.setLanguage);
  const [open, setOpen] = useState(false);
  const [infos, setInfos] = useState<Record<string, LanguageInfo>>({});
  const ref = useDismiss(open, () => setOpen(false));

  useEffect(() => {
    fetchLanguages()
      .then((list) => setInfos(Object.fromEntries(list.map((l) => [l.id, l]))))
      .catch(() => setInfos({}));
  }, []);

  const current = infos[language];
  return (
    <div className="menu-wrap" ref={ref}>
      <button className={`lang-btn${open ? " on" : ""}`} onClick={() => setOpen(!open)} title="Programming language">
        <span className={`lang-dot lang-${language}`} />
        {LANGUAGES[language].label}
        {current?.version && <span className="lang-version">{current.version}</span>}
        <span className="caret">▾</span>
      </button>
      {open && (
        <div className="menu menu-languages">
          <div className="menu-group-title">Language</div>
          {LANGUAGE_ORDER.map((id) => {
            const info = infos[id];
            const unavailable = info && !info.available;
            return (
              <button
                key={id}
                className={`menu-item lang-item${id === language ? " current" : ""}`}
                onClick={() => {
                  setLanguage(id as LanguageId);
                  setOpen(false);
                }}
                title={unavailable ? info.reason ?? "" : undefined}
              >
                <span className="menu-item-title">
                  <span className={`lang-dot lang-${id}`} />
                  {LANGUAGES[id].label}
                  {id === language && <span className="lang-check">✓</span>}
                </span>
                <span className={`menu-item-sub${unavailable ? " lang-missing" : ""}`}>
                  {unavailable ? `Not available: ${info.reason}` : info?.version || "…"}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Toggle<K extends keyof Settings>({ k, label, hint }: { k: K; label: string; hint?: string }) {
  const value = useSettings((s) => s[k]) as boolean;
  const set = useSettings((s) => s.set);
  return (
    <label className="setting-row" title={hint}>
      <span>
        {label}
        {hint && <span className="setting-hint">{hint}</span>}
      </span>
      <input type="checkbox" checked={value} onChange={(e) => set(k, e.target.checked as Settings[K])} />
    </label>
  );
}

function SettingsMenu() {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const maxSteps = useSettings((s) => s.maxSteps);
  const set = useSettings((s) => s.set);

  return (
    <div className="menu-wrap" ref={ref}>
      <button className={`tb-icon${open ? " on" : ""}`} onClick={() => setOpen(!open)} title="Settings">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
        </svg>
      </button>
      {open && (
        <div className="menu menu-settings">
          <div className="menu-group-title">Visualization</div>
          <Toggle k="animations" label="Animations" />
          <Toggle k="narration" label="Step narration" />
          <Toggle k="indexPointers" label="Index pointers under lists" hint="i, j, lo, hi…" />
          <Toggle k="showFunctionObjects" label="Functions & classes as heap objects" />
          <div className="menu-group-title">Editor</div>
          <Toggle k="inlineValues" label="Inline variable values" />
          <Toggle k="lineHeat" label="Line execution heat" />
          <div className="menu-group-title">Debugging</div>
          <Toggle k="breakOnExceptions" label="Stop on exceptions" hint="when continuing / playing" />
          <label className="setting-row">
            <span>
              Step limit<span className="setting-hint">max steps recorded per run</span>
            </span>
            <select value={maxSteps} onChange={(e) => set("maxSteps", Number(e.target.value))}>
              {[1000, 5000, 20000, 50000, 100000].map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString()}
                </option>
              ))}
            </select>
          </label>
          <button className="menu-link" onClick={() => useSettings.getState().reset()}>
            Reset settings
          </button>
        </div>
      )}
    </div>
  );
}

export function Toolbar({ onHelp }: { onHelp: () => void }) {
  const run = useExecution((s) => s.run);
  const status = useExecution((s) => s.status);
  const trace = useExecution((s) => s.trace);
  const stale = useExecution(isStale);
  const showToast = useExecution((s) => s.showToast);
  const theme = useSettings((s) => s.theme);
  const set = useSettings((s) => s.set);

  const share = async () => {
    const { code, stdin } = useExecution.getState();
    const url = await shareUrl({ code, stdin, language: useExecution.getState().language });
    try {
      await navigator.clipboard.writeText(url);
      showToast("Share link copied to clipboard");
    } catch {
      window.history.replaceState(null, "", url);
      showToast("Share link is now in the address bar");
    }
  };

  const running = status === "running";
  const label = running ? "Recording…" : trace && !stale ? "Re-run" : "Run";

  return (
    <header className="toolbar">
      <div className="brand">
        <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden>
          <rect x="3" y="18" width="14" height="5" rx="1.5" fill="var(--border-strong)" />
          <rect x="3" y="11" width="14" height="5" rx="1.5" fill="var(--call)" />
          <rect x="3" y="4" width="14" height="5" rx="1.5" fill="var(--next)" />
          <path d="M19 6.5 C 26 6.5, 24 20, 29 20" stroke="var(--ptr)" strokeWidth="2" fill="none" />
          <circle cx="29" cy="20" r="2.4" fill="var(--ptr)" />
        </svg>
        <span className="brand-name">CodeLens</span>
      </div>

      <LanguagePicker />

      <ProgramsMenu />

      <button className={`run-btn${stale ? " run-stale" : ""}`} onClick={() => run({ keepStep: !!trace && !stale })} disabled={running}>
        {running ? (
          <span className="spinner" />
        ) : (
          <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor">
            <path d="M7 4.5v15l13-7.5z" />
          </svg>
        )}
        {label}
        <kbd>Ctrl ↵</kbd>
      </button>

      {trace && !running && trace.steps.length > 0 && (
        <span className="run-stats" title="Recorded execution">
          {trace.stats.steps.toLocaleString()} steps · {trace.stats.calls} call{trace.stats.calls === 1 ? "" : "s"} ·{" "}
          {Math.round(trace.stats.durationMs)} ms
        </span>
      )}

      <span className="tb-spacer" />

      <button className="tb-btn" onClick={share} title="Copy a link containing this program">
        Share
      </button>
      <button className="tb-icon" onClick={() => set("theme", theme === "dark" ? "light" : "dark")} title="Toggle theme">
        {theme === "dark" ? "☀" : "☾"}
      </button>
      <SettingsMenu />
      <button className="tb-icon" onClick={onHelp} title="Keyboard shortcuts & help (?)">
        ?
      </button>
    </header>
  );
}
