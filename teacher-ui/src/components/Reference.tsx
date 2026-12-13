// Exam editor helpers for code tasks:
// - ReferencePanel: the teacher's own solution. Runs it on the tests' inputs in the same sandbox
//   as the students' code, fills in the expected outputs and shows the time and memory it used,
//   with suggested limits. Inputs can also be added in bulk (one test per block) or generated at
//   random within the task's input range (shared/src/bounds.ts).
// - duplicateTests: tests of one task with the same input (they test the same thing; with
//   different expected outputs they contradict each other).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, post } from '../api.ts';
import { ErrorText } from './ui.tsx';
import { TestSquare, type Verdict } from './TestSquare.tsx';
import { boundProblems, generateInputs, type InputBound } from '../../../shared/src/bounds.ts';

export interface RefTest { input: string | null; expectedOutput: string | null; setupSql: string | null; referenceSql: string | null; checkSql: string | null }

interface RefRun { verdict: Exclude<Verdict, null | 'SKIP'>; stdout: string; stderr: string; timeSec: number; memKb: number }
type RefResult = { phase: 'reference'; runs: RefRun[] } | { phase: 'compile'; output: string };

/** Line that separates tests in the bulk input box. */
const SEPARATOR = /^\s*-{3,}\s*$/m;

const normalize = (s: string | null) => (s ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim();

/** For every test of a task: the earlier tests it duplicates, and whether their expected outputs differ. */
export function duplicateTests(tests: RefTest[], sql: boolean): { same: number[]; conflict: boolean }[] {
  const key = (x: RefTest) => (sql ? [x.setupSql, x.referenceSql, x.checkSql].map(normalize).join('\u0000') : normalize(x.input));
  const keys = tests.map(key);
  return tests.map((x, i) => {
    const same = keys.flatMap((k, j) => (j !== i && k === keys[i] ? [j] : []));
    const conflict = !sql && same.some((j) => normalize(tests[j]!.expectedOutput) !== normalize(x.expectedOutput));
    return { same, conflict };
  });
}

/** Suggested limits: generous over what the reference used (students' code is often slower). */
export function suggestLimits(runs: RefRun[]): { timeLimitMs: number; memoryLimitKb: number } {
  const t = Math.max(0, ...runs.map((r) => r.timeSec));
  const m = Math.max(0, ...runs.map((r) => r.memKb)) / 1024;
  const timeLimitMs = Math.min(20_000, Math.max(500, Math.ceil((Math.max(3 * t, t + 1) * 1000) / 100) * 100));
  const memoryLimitKb = Math.min(1024, Math.max(16, Math.ceil(Math.max(2 * m, m + 32) / 16) * 16)) * 1024;
  return { timeLimitMs, memoryLimitKb };
}

export function ReferencePanel(props: {
  language: 'python' | 'php' | 'csharp';
  code: string | null;
  tests: RefTest[];
  /** the task's input range, for random tests */
  bounds: InputBound[] | null;
  onCode: (code: string | null) => void;
  /** set expected outputs (index -> output) */
  onOutputs: (outputs: Map<number, string>) => void;
  /** append tests with these inputs; returns all tests of the task, the panel then runs on them */
  onAddInputs: (inputs: string[], hidden?: boolean) => RefTest[];
  onLimits: (l: { timeLimitMs: number; memoryLimitKb: number }) => void;
}) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<RefResult | null>(null);
  const [bulk, setBulk] = useState('');
  const [randomCount, setRandomCount] = useState(5);
  const [randomHidden, setRandomHidden] = useState(true);
  const [few, setFew] = useState<{ added: number; wanted: number } | null>(null);
  const bounds = props.bounds ?? [];
  const boundsOk = bounds.length > 0 && boundProblems(bounds).length === 0;
  const nf = (n: number, d = 2) => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: d, minimumFractionDigits: d }).format(n);

  const run = async (tests: RefTest[]) => {
    if (!props.code?.trim() || !tests.length) return;
    setBusy(true);
    setError(null);
    try {
      const r = await post<RefResult>('/teacher/reference-run', {
        language: props.language, code: props.code, inputs: tests.map((x) => x.input ?? ''),
      });
      setResult(r);
      if (r.phase === 'reference') {
        props.onOutputs(new Map(r.runs.flatMap((x, i) => (x.verdict === 'OK' ? [[i, x.stdout] as [number, string]] : []))));
      }
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'error.internal'));
    } finally {
      setBusy(false);
    }
  };

  const runs = result?.phase === 'reference' ? result.runs : null;
  const suggestion = runs?.length ? suggestLimits(runs) : null;
  const failed = runs?.filter((x) => x.verdict !== 'OK').length ?? 0;

  return (
    <div className="reference">
      <label>{t('teacher.reference.code')}
        <textarea className="code" rows={8} spellCheck={false} value={props.code ?? ''} placeholder={t('teacher.reference.placeholder')}
          onChange={(e) => props.onCode(e.target.value === '' ? null : e.target.value)} />
      </label>
      <p className="muted small">{t('teacher.reference.help')}</p>
      <div className="row">
        <button type="button" className="primary" disabled={busy || !props.code?.trim() || !props.tests.length} onClick={() => void run(props.tests)}>
          {busy ? t('teacher.reference.running') : t('teacher.reference.generate')}
        </button>
        <ErrorText error={error} />
      </div>

      <div className="random-tests">
        <h4>{t('teacher.reference.randomTitle')}</h4>
        {!bounds.length ? <p className="muted small">{t('teacher.reference.randomNone')}</p>
          : !boundsOk ? <p className="bad small">{t('teacher.reference.randomInvalid')}</p>
            : <p className="muted small">{t('teacher.reference.randomHelp')}</p>}
        <div className="row">
          <label className="inline">{t('teacher.reference.randomCount')}
            <input type="number" min={1} max={50} value={randomCount} onChange={(e) => setRandomCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))} />
          </label>
          <label className="check"><input type="checkbox" checked={randomHidden} onChange={(e) => setRandomHidden(e.target.checked)} />{t('teacher.reference.randomHidden')}</label>
          <button type="button" disabled={busy || !boundsOk} onClick={() => {
            const inputs = generateInputs(bounds, randomCount, props.tests.map((x) => x.input ?? ''));
            setFew(inputs.length < randomCount ? { added: inputs.length, wanted: randomCount } : null);
            if (!inputs.length) return;
            const all = props.onAddInputs(inputs, randomHidden);
            void run(all);
          }}>
            {props.code?.trim() ? t('teacher.reference.randomAddRun') : t('teacher.reference.randomAdd')}
          </button>
        </div>
        {few && <p className="notice small" role="status">{t('teacher.reference.randomFew', few)}</p>}
      </div>

      <details className="bulk">
        <summary>{t('teacher.reference.bulkTitle')}</summary>
        <p className="muted small">{t('teacher.reference.bulkHelp')}</p>
        <textarea className="code" rows={6} spellCheck={false} value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder={'5\n1 2 3 4 5\n---\n3\n10 20 30'} />
        <button type="button" disabled={!bulk.trim()} onClick={() => {
          const inputs = bulk.split(SEPARATOR).map((s) => s.replace(/^\n+/, '')).filter((s) => s.trim());
          if (!inputs.length) return;
          const all = props.onAddInputs(inputs.map((s) => (s.endsWith('\n') ? s : s + '\n')));
          setBulk('');
          void run(all);
        }}>
          {props.code?.trim() ? t('teacher.reference.bulkAddRun') : t('teacher.reference.bulkAdd')}
        </button>
      </details>

      {result?.phase === 'compile' && (
        <div className="notice bad-notice"><strong>{t('teacher.reference.compileError')}</strong><pre className="code small">{result.output}</pre></div>
      )}
      {runs && (
        <div className="measure">
          <div className="test-row">
            {runs.map((x, i) => (
              <TestSquare key={i} n={i + 1} verdict={x.verdict}
                detail={`${nf(x.timeSec)} s · ${nf(x.memKb / 1024, 1)} MB`} />
            ))}
          </div>
          <table className="compact">
            <thead><tr><th>{t('teacher.reference.test')}</th><th>{t('teacher.reference.result')}</th><th className="num">{t('teacher.reference.time')}</th><th className="num">{t('teacher.reference.memory')}</th></tr></thead>
            <tbody>
              {runs.map((x, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td className={x.verdict === 'OK' ? 'ok' : 'bad'}>
                    {x.verdict === 'OK' ? t('teacher.reference.outputSet') : t(`verdict.${x.verdict}`)}
                    {x.verdict !== 'OK' && x.stderr && <pre className="code small">{x.stderr.slice(0, 600)}</pre>}
                  </td>
                  <td className="num">{nf(x.timeSec)} s</td>
                  <td className="num">{nf(x.memKb / 1024, 1)} MB</td>
                </tr>
              ))}
            </tbody>
          </table>
          {failed > 0 && <p className="bad small">{t('teacher.reference.someFailed', { count: failed })}</p>}
          {suggestion && (
            <p className="row">
              <span>{t('teacher.reference.max', {
                time: nf(Math.max(...runs.map((r) => r.timeSec))), mem: nf(Math.max(...runs.map((r) => r.memKb)) / 1024, 1),
              })}</span>
              <span className="muted">{t('teacher.reference.suggested', { time: suggestion.timeLimitMs, mem: suggestion.memoryLimitKb / 1024 })}</span>
              <button type="button" onClick={() => props.onLimits(suggestion)}>{t('teacher.reference.useLimits')}</button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
