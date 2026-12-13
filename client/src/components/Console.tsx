import { useEffect, useState } from 'react';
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

/** Program input per task, kept while switching tasks. */
const stdinByTask = new Map<number, string>();

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

/** Output (black, in both themes), program input under it, Run / Submit at the bottom. */
export function Console(props: {
  task: Task;
  state?: TaskRunState;
  onRun: (stdin: string) => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  const [stdin, setStdinState] = useState(() => stdinByTask.get(props.task.id) ?? '');
  const setStdin = (v: string) => {
    stdinByTask.set(props.task.id, v);
    setStdinState(v);
  };
  const s = props.state ?? {};
  const now = useNow(!!s.cooldownUntil && s.cooldownUntil > Date.now());
  const cooldown = s.cooldownUntil && s.cooldownUntil > now ? Math.ceil((s.cooldownUntil - now) / 1000) : 0;
  const sql = props.task.language === 'sql';

  return (
    <aside className="console" aria-label={t('student.console.title')}>
      <div className="pane-head">{t('student.console.title')}</div>
      <div className="output" aria-live="polite">
        {s.busy && <p className="out-muted">{t('student.console.running')}</p>}
        {s.error && <p className="out-bad" role="alert">{t(s.error.key, s.error.params as Record<string, string>)}</p>}
        {!s.busy && s.output && <ResultView result={s.output} />}
        {!s.busy && !s.output && !s.error && <p className="out-muted">{t(sql ? 'student.console.emptySql' : 'student.console.empty')}</p>}
      </div>
      <div className="console-controls">
        {!sql && (
          <label className="stdin">
            {t('student.console.input')}
            <textarea rows={3} spellCheck={false} value={stdin} onChange={(e) => setStdin(e.target.value)} />
          </label>
        )}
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
