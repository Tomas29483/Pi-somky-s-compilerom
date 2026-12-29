import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiError } from '../bridge.ts';
import type { Task } from '../pages/Exam.tsx';
import { TestSquare, type Verdict } from './TestSquare.tsx';

export interface TaskRunState {
  busy?: boolean;
  /** last result shown in the console (run or grade) */
  output?: any;
  /** last grade result (tests panel) */
  grade?: any;
  error?: ApiError | null;
  cooldownUntil?: number;
  saved?: boolean;
}

/** Program input per task (SQL tasks have none; kept for the non-interactive fallback). */
const stdinByTask = new Map<number, string>();

/** One piece of a console session: program output (o), its errors (e) or what the student typed (i). */
export interface Seg { k: 'o' | 'e' | 'i'; t: string }

/**
 * One run of the program in the console (or one submission's result). The program runs on the
 * server; its output arrives while it runs, and what the student types goes to its input.
 */
export interface TermSession {
  /** submission id; null until the server accepted the run */
  id: number | null;
  segs: Seg[];
  /** set when the run ended: compile errors or the 'run' result (exit code, time, stopped...) */
  result?: any;
  /** a submission's result (Submit), shown in the console's history */
  grade?: any;
  error?: ApiError | null;
}

export const sessionRunning = (s: TermSession | undefined) => !!s && !s.grade && !s.result && !s.error;

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/** What a terminal would show as the command; program names, not translated. */
const COMMAND: Record<string, string> = { python: 'python main.py', php: 'php main.php', csharp: 'dotnet run' };

/**
 * The console: a terminal for Python, PHP and C# (output appears while the program runs, the
 * student types its input on the last line and presses Enter; Ctrl+D ends the input, Ctrl+C
 * stops the program), result tables for SQL. Black in light and dark themes alike.
 */
export function Console(props: {
  task: Task;
  state?: TaskRunState;
  sessions?: TermSession[];
  onRun: (stdin: string) => void;
  onSubmit: () => void;
  onInput: (data: string, eof: boolean) => void;
  onStop: () => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const s = props.state ?? {};
  const now = useNow(!!s.cooldownUntil && s.cooldownUntil > Date.now());
  const cooldown = s.cooldownUntil && s.cooldownUntil > now ? Math.ceil((s.cooldownUntil - now) / 1000) : 0;
  const sql = props.task.language === 'sql';
  const sessions = props.sessions ?? [];
  const last = sessions[sessions.length - 1];
  const running = !sql && sessionRunning(last);

  if (sql) return <SqlConsole {...props} cooldown={cooldown} />;

  return (
    <aside className="console" aria-label={t('student.console.title')}>
      <div className="pane-head">
        <span>{t('student.console.title')}</span>
        <div className="spacer" />
        {sessions.length > 0 && <button type="button" className="link small" onClick={props.onClear}>{t('student.console.clear')}</button>}
      </div>
      <Terminal sessions={sessions} running={running} command={COMMAND[props.task.language ?? ''] ?? ''} onInput={props.onInput} onStop={props.onStop} />
      <div className="console-controls">
        {s.error && <p className="error small" role="alert">{t(s.error.key, s.error.params as Record<string, string>)}</p>}
        <div className="console-buttons">
          {running ? (
            <button type="button" className="danger" onClick={props.onStop}>{t('student.console.stop')}</button>
          ) : (
            <button type="button" onClick={() => props.onRun('')}>{t('student.console.run')}</button>
          )}
          <button type="button" className="primary" onClick={props.onSubmit} disabled={s.busy || cooldown > 0}>
            {s.busy ? t('student.console.testing') : cooldown > 0 ? t('student.console.submitIn', { count: cooldown }) : t('student.console.submit')}
          </button>
        </div>
      </div>
    </aside>
  );
}

function Terminal({ sessions, running, command, onInput, onStop }: {
  sessions: TermSession[]; running: boolean; command: string;
  onInput: (data: string, eof: boolean) => void; onStop: () => void;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [line, setLine] = useState('');
  const typed = useRef<string[]>([]);
  const histPos = useRef(-1);
  const stick = useRef(true);
  const size = sessions.reduce((n, x) => n + x.segs.length, 0) + sessions.length;

  // follow the output, unless the student scrolled up to read
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [size, sessions]);
  useEffect(() => { if (running) input.current?.focus({ preventScroll: true }); }, [running]);

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onInput(line + '\n', false);
      if (line) typed.current = [...typed.current.slice(-49), line];
      histPos.current = -1;
      setLine('');
    } else if (e.ctrlKey && (e.key === 'd' || e.key === 'D') && !line) {
      e.preventDefault();
      onInput('', true);
    } else if (e.ctrlKey && (e.key === 'c' || e.key === 'C')) {
      const el = e.currentTarget;
      if (el.selectionStart === el.selectionEnd && !window.getSelection()?.toString()) {
        e.preventDefault();
        onStop();
      }
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const h = typed.current;
      if (!h.length) return;
      e.preventDefault();
      let p = histPos.current === -1 ? h.length : histPos.current;
      p = Math.max(0, Math.min(h.length, p + (e.key === 'ArrowUp' ? -1 : 1)));
      histPos.current = p === h.length ? -1 : p;
      setLine(p === h.length ? '' : h[p]!);
    }
  };

  return (
    <div
      className="output terminal"
      ref={box}
      aria-live="polite"
      onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
      onMouseUp={() => { if (running && !window.getSelection()?.toString()) input.current?.focus({ preventScroll: true }); }}
    >
      {!sessions.length && <p className="out-muted">{t('student.console.empty')}</p>}
      {sessions.map((x, i) => {
        const isLast = i === sessions.length - 1;
        if (x.grade) return <div className="term-run" key={i}><ResultView result={x.grade} /></div>;
        return (
          <div className="term-run" key={i}>
            <div className="term-cmd">$ {command}</div>
            <pre className="term">
              {x.segs.map((g, j) => <span key={j} className={`seg-${g.k}`}>{g.t}</span>)}
              {isLast && running && (
                <input
                  ref={input}
                  className="term-input"
                  value={line}
                  spellCheck={false}
                  autoComplete="off"
                  aria-label={t('student.console.inputLine')}
                  onChange={(e) => setLine(e.target.value)}
                  onKeyDown={onKey}
                />
              )}
            </pre>
            {x.id === null && !x.result && !x.error && !x.segs.length && <p className="out-muted small">{t('student.console.starting')}</p>}
            {x.error && <p className="out-bad">{t(x.error.key, x.error.params as Record<string, string>)}</p>}
            {x.result && <ExitLine result={x.result} />}
          </div>
        );
      })}
      {running && <p className="out-muted small term-help">{t('student.console.keysHelp')}</p>}
    </div>
  );
}

/** The last line of a run: how the program ended (or its compile errors). */
function ExitLine({ result }: { result: any }) {
  const { t, i18n } = useTranslation();
  if (result.phase === 'error') return <p className="out-bad">{t(result.key ?? 'error.internal')}</p>;
  if (result.phase === 'compile') {
    return (
      <>
        <p className="out-bad strong">{t('student.result.compile')}</p>
        <pre className="out bad">{result.output}</pre>
      </>
    );
  }
  const time = typeof result.timeSec === 'number' && result.timeSec > 0
    ? ` · ${new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(result.timeSec)} s` : '';
  if (result.stopped) return <p className="out-muted term-exit">^C {t('student.console.stopped')}</p>;
  if (result.outputLimit) return <p className="out-bad term-exit">{t('student.console.outputLimit')}</p>;
  if (result.verdict === 'OK') {
    return <p className="out-muted term-exit">{t('student.console.exited', { code: result.exitCode ?? 0 })}{time}</p>;
  }
  return (
    <p className="out-bad term-exit">
      {t(`verdict.${result.verdict}`)}
      {result.exitCode !== null && result.exitCode !== undefined ? ` · ${t('student.console.exitCode', { code: result.exitCode })}` : ''}{time}
    </p>
  );
}

/** SQL tasks: the query's result tables, as before. */
function SqlConsole(props: { task: Task; state?: TaskRunState; onRun: (stdin: string) => void; onSubmit: () => void; cooldown: number }) {
  const { t } = useTranslation();
  const [stdin] = useState(() => stdinByTask.get(props.task.id) ?? '');
  const s = props.state ?? {};
  const cooldown = props.cooldown;
  return (
    <aside className="console" aria-label={t('student.console.title')}>
      <div className="pane-head">{t('student.console.title')}</div>
      <div className="output" aria-live="polite">
        {s.busy && <p className="out-muted">{t('student.console.running')}</p>}
        {s.error && <p className="out-bad" role="alert">{t(s.error.key, s.error.params as Record<string, string>)}</p>}
        {!s.busy && s.output && <ResultView result={s.output} />}
        {!s.busy && !s.output && !s.error && <p className="out-muted">{t('student.console.emptySql')}</p>}
      </div>
      <div className="console-controls">
        <div className="console-buttons">
          <button type="button" onClick={() => props.onRun(stdin)} disabled={s.busy}>
            {t('student.console.run')}
          </button>
          <button type="button" className="primary" onClick={props.onSubmit} disabled={s.busy || cooldown > 0}>
            {cooldown > 0 ? t('student.console.submitIn', { count: cooldown }) : t('student.console.submit')}
          </button>
        </div>
      </div>
    </aside>
  );
}

export function ResultView({ result }: { result: any }) {
  const { t } = useTranslation();
  if (!result) return null;
  if (result.phase === 'error') return <p className="out-bad">{t(result.key ?? 'error.internal')}</p>;
  if (result.phase === 'compile') {
    return (
      <>
        <p className="out-bad strong">{t('student.result.compile')}</p>
        <pre className="out bad">{result.output}</pre>
      </>
    );
  }
  if (result.phase === 'grade') {
    return (
      <>
        <p className={`strong ${result.ok ? 'out-ok' : 'out-bad'}`}>{t('grade.passed', { passed: result.passed, total: result.total, count: result.total })}</p>
        <p className="out-muted small">{t('student.result.seeTests')}</p>
      </>
    );
  }
  // run
  return (
    <>
      <p className={`strong ${result.verdict === 'OK' ? 'out-ok' : 'out-bad'}`}>
        {t(`verdict.${result.verdict}`)}
        {typeof result.timeSec === 'number' && <span className="out-muted small"> · {result.timeSec.toFixed(2)} s</span>}
      </p>
      {'results' in result ? (
        <>
          {result.error && <pre className="out bad">{result.error}</pre>}
          {(result.results ?? []).map((rs: { columns: string[]; rows: (string | null)[][]; truncated: boolean }, i: number) => (
            <div className="table-wrap" key={i}>
              <table className="result-set">
                <thead><tr>{rs.columns.map((c, j) => <th key={j}>{c}</th>)}</tr></thead>
                <tbody>
                  {rs.rows.map((r, j) => <tr key={j}>{r.map((v, k) => <td key={k} className={v === null ? 'null' : ''}>{v ?? 'NULL'}</td>)}</tr>)}
                </tbody>
              </table>
              <p className="out-muted small">{t('student.result.rows', { count: rs.rows.length })}{rs.truncated ? ` · ${t('student.result.truncated')}` : ''}</p>
            </div>
          ))}
          {!result.error && !(result.results ?? []).length && <p className="out-muted">{t('student.result.noRows')}</p>}
        </>
      ) : (
        <>
          <pre className="out">{result.stdout || <span className="out-muted">{t('student.result.noOutput')}</span>}</pre>
          {result.stderr && <pre className="out bad">{result.stderr}</pre>}
        </>
      )}
    </>
  );
}

/**
 * The strip under the editor: one square per visible test (when the teacher shows per-test
 * results), the overall verdict with the share of passed tests, and hints of failed tests.
 */
export function TestsPanel({ result, visibleTests, perTest }: { result: any; visibleTests: number; perTest: boolean }) {
  const { t, i18n } = useTranslation();
  const grade = result?.phase === 'grade' ? result : null;
  const tests: { n: number; verdict: Verdict; hint: string | null }[] | null = perTest && grade?.tests ? grade.tests : null;
  const pct = grade && grade.total ? (100 * grade.passed) / grade.total : 0;
  const firstBad = tests?.find((x) => x.verdict !== 'OK')?.verdict;
  const summary = !result ? t('student.tests.none', { count: visibleTests })
    : result.phase === 'compile' ? t('student.result.compile')
    : grade ? `${grade.ok ? t('verdict.OK') : firstBad ? t(`verdict.${firstBad}`) : t('student.tests.wrong')} (${new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(pct)} %)`
    : t(`student.tests.unavailable`);
  return (
    <section className="tests-panel" aria-label={t('student.tests.title')}>
      <div className="tests-head">
        <strong>{t('student.tests.title')}</strong>
        <span className={grade ? (grade.ok ? 'ok strong' : 'bad strong') : result?.phase === 'compile' ? 'bad strong' : 'muted'}>{summary}</span>
      </div>
      {perTest && (
        <div className="test-row">
          {tests
            ? tests.map((x) => <TestSquare key={x.n} n={x.n} verdict={x.verdict} hint={x.hint} />)
            : Array.from({ length: visibleTests }, (_, i) => <TestSquare key={i} n={i + 1} verdict={result ? 'SKIP' : null} hint={null} />)}
        </div>
      )}
      {!!grade?.hints?.length && (
        <ul className="hints">{grade.hints.map((h: string, i: number) => <li key={i}>{h}</li>)}</ul>
      )}
    </section>
  );
}
