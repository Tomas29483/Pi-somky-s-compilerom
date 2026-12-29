import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { get, post, put } from '../api.ts';
import { go } from '../router.ts';
import { useLoad } from '../hooks.ts';
import { ActionButton, ErrorText, Loading } from '../components/ui.tsx';
import { ReferencePanel, duplicateTests } from '../components/Reference.tsx';
import { BoundsEditor } from '../components/Bounds.tsx';
import { LibraryList, taskFromLibrary, useLibrary } from '../components/LibraryList.tsx';
import type { InputBound } from '../../../shared/src/bounds.ts';

type Kind = 'code' | 'choice' | 'fill';
type Language = 'python' | 'php' | 'csharp' | 'sql';

interface Test {
  hidden: boolean; hint: string | null; input: string | null; expectedOutput: string | null;
  compareMode: 'exact' | 'trim' | 'tokens'; setupSql: string | null; referenceSql: string | null; checkSql: string | null; ordered: boolean;
}
interface Task {
  kind: Kind; title: string; body: string; points: number; language: Language | null; starterCode: string | null; referenceSolution: string | null;
  inputBounds: InputBound[] | null; timeLimitMs: number | null; memoryLimitKb: number | null; sqlTemplate: string | null;
  choices: string[] | null; correct: (number | string)[] | null; tests: Test[];
}
interface Exam {
  classId: number; title: string; editorTier: 'plain' | 'highlight' | 'autocomplete' | 'docs';
  showTestsPanel: boolean; submitCooldownS: number; tasks: Task[]; status?: string;
}

const newTest = (): Test => ({ hidden: false, hint: null, input: '', expectedOutput: '', compareMode: 'trim', setupSql: null, referenceSql: null, checkSql: null, ordered: false });
const newTask = (kind: Kind): Task => ({
  kind, title: '', body: '', points: kind === 'code' ? 5 : 1, language: kind === 'code' ? 'python' : null, starterCode: null, referenceSolution: null,
  inputBounds: null, timeLimitMs: null, memoryLimitKb: null, sqlTemplate: null,
  choices: kind === 'choice' ? ['', '', '', ''] : null, correct: kind === 'code' ? null : [], tests: kind === 'code' ? [newTest()] : [],
});
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** "Test 2" among the shown tests, "Hidden test 1" among the hidden ones. */
function testLabelOf(t: TFunction, task: Task, k: number): string {
  const hidden = task.tests[k]?.hidden ?? false;
  const n = task.tests.slice(0, k + 1).filter((y) => y.hidden === hidden).length;
  return t(hidden ? 'teacher.editor.hiddenTestN' : 'teacher.editor.testN', { n });
}

/** Turn '' into null for optional text fields. */
const opt = (s: string) => (s === '' ? null : s);

export function ExamEditor({ examId }: { examId?: number }) {
  const { t } = useTranslation();
  const classes = useLoad(() => get<{ id: number; name: string }[]>('/teacher/classes'), []);
  const [exam, setExam] = useState<Exam | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [saved, setSaved] = useState(true);
  const [picking, setPicking] = useState(false);
  /** tasks saved to the library in this visit (by position), to show it on their button */
  const [inLibrary, setInLibrary] = useState<Set<Task>>(new Set());

  useEffect(() => {
    if (examId) get<Exam>(`/teacher/exams/${examId}`).then(setExam).catch(setLoadErr);
  }, [examId]);
  useEffect(() => {
    if (!examId && !exam && classes.data) {
      setExam({ classId: classes.data[0]?.id ?? 0, title: '', editorTier: 'highlight', showTestsPanel: false, submitCooldownS: 45, tasks: [newTask('code')] });
    }
  }, [classes.data, examId, exam]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (!saved) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saved]);

  if (loadErr) return <ErrorText error={loadErr} />;
  if (!exam || !classes.data) return <Loading />;
  if (!classes.data.length) return <p>{t('teacher.editor.noClasses')} <a href="#/classes">{t('teacher.nav.classes')}</a></p>;

  const readOnly = !!exam.status && exam.status !== 'draft';
  const testLabel = (task: Task, k: number) => testLabelOf(t, task, k);
  // functional updates: the reference run changes tests after an await
  const update = (fn: (e: Exam) => Exam) => { setExam((e) => (e ? fn(e) : e)); setSaved(false); };
  const set = (p: Partial<Exam>) => update((e) => ({ ...e, ...p }));
  const setTask = (i: number, p: Partial<Task> | ((x: Task) => Partial<Task>)) =>
    update((e) => ({ ...e, tasks: e.tasks.map((x, j) => (j === i ? { ...x, ...(typeof p === 'function' ? p(x) : p) } : x)) }));
  const setTest = (i: number, k: number, p: Partial<Test>) => setTask(i, (x) => ({ tests: x.tests.map((y, j) => (j === k ? { ...y, ...p } : y)) }));
  const dups = exam.tasks.map((x) => (x.kind === 'code' ? duplicateTests(x.tests, x.language === 'sql') : []));
  const dupTasks = dups.flatMap((d, i) => (d.some((x) => x.same.length) ? [i + 1] : []));
  const move = (i: number, d: -1 | 1) => {
    const ts = [...exam.tasks];
    const j = i + d;
    if (j < 0 || j >= ts.length) return;
    [ts[i], ts[j]] = [ts[j]!, ts[i]!];
    set({ tasks: ts });
  };

  const save = async () => {
    const body = { ...exam, status: undefined, tasks: exam.tasks.map(({ ...x }) => { delete (x as { id?: number }).id; return { ...x, tests: x.tests.map(({ ...y }) => { delete (y as { id?: number }).id; return y; }) }; }) };
    if (examId) await put(`/teacher/exams/${examId}`, body);
    else {
      const r = await post<{ id: number }>('/teacher/exams', body);
      setSaved(true);
      go(`exams/${r.id}/edit`);
    }
    setSaved(true);
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ ...exam, status: undefined }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${exam.title || 'exam'}.json`;
    a.click();
  };

  return (
    <section className="editor">
      <p className="crumbs"><a href="#/exams">{t('teacher.nav.exams')}</a> /</p>
      <div className="row sticky">
        <h1>{examId ? t('teacher.editor.editTitle') : t('teacher.editor.newTitle')}</h1>
        <div className="spacer" />
        {!saved && <span className="muted">{t('teacher.editor.unsaved')}</span>}
        <button type="button" onClick={exportJson}>{t('teacher.editor.export')}</button>
        {!readOnly && <label className="button">{t('teacher.editor.import')}
          <input type="file" accept="application/json" hidden onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try { const j = JSON.parse(await f.text()); set({ ...j, classId: exam.classId, status: exam.status }); }
            catch { alert(t('teacher.editor.importFailed')); }
          }} />
        </label>}
        {!readOnly && <ActionButton kind="primary" onClick={save}>{t('teacher.common.save')}</ActionButton>}
        {examId && exam.status === 'draft' && saved && (
          <ActionButton kind="primary" confirm={t('teacher.exams.openConfirm')} onClick={async () => { await post(`/teacher/exams/${examId}/open`); go(`exams/${examId}`); }}>
            {t('teacher.exams.open')}
          </ActionButton>
        )}
      </div>
      {readOnly && <p className="notice">{t('teacher.editor.readOnly')}</p>}
      {dupTasks.length > 0 && <p className="notice" role="status">⚠ {t('teacher.editor.duplicatesSummary', { tasks: dupTasks.join(', ') })}</p>}

      <fieldset disabled={readOnly}>
        <div className="card grid2">
          <label>{t('teacher.exams.name')}<input value={exam.title} onChange={(e) => set({ title: e.target.value })} required /></label>
          <label>{t('teacher.exams.class')}
            <select value={exam.classId} onChange={(e) => set({ classId: Number(e.target.value) })}>
              {classes.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>{t('teacher.editor.editorTier')}
            <select value={exam.editorTier} onChange={(e) => set({ editorTier: e.target.value as Exam['editorTier'] })}>
              {(['plain', 'highlight', 'autocomplete', 'docs'] as const).map((x) => <option key={x} value={x}>{t(`teacher.editor.tiers.${x}`)}</option>)}
            </select>
          </label>
          <label>{t('teacher.editor.cooldown')}
            <input type="number" min={0} max={600} value={exam.submitCooldownS} onChange={(e) => set({ submitCooldownS: Number(e.target.value) })} />
          </label>
          <label className="check"><input type="checkbox" checked={exam.showTestsPanel} onChange={(e) => set({ showTestsPanel: e.target.checked })} />{t('teacher.editor.showTestsPanel')}</label>
        </div>

        {exam.tasks.map((task, i) => (
          <div className="card task" key={i}>
            <div className="row">
              <h2>{t('teacher.editor.taskN', { n: i + 1 })} · {t(`teacher.editor.kinds.${task.kind}`)}</h2>
              <div className="spacer" />
              {inLibrary.has(task) ? <span className="muted small">✓ {t('teacher.library.saved')}</span> : (
                <ActionButton disabled={!task.title.trim()} onClick={async () => {
                  await post('/teacher/library', { ...stripIds(task), topic: null, tags: [] });
                  setInLibrary((x) => new Set(x).add(task));
                }}>{t('teacher.library.saveTask')}</ActionButton>
              )}
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={t('teacher.editor.moveUp')}>↑</button>
              <button type="button" onClick={() => move(i, 1)} disabled={i === exam.tasks.length - 1} aria-label={t('teacher.editor.moveDown')}>↓</button>
              <button type="button" className="danger" onClick={() => { if (confirm(t('teacher.editor.removeTaskConfirm'))) set({ tasks: exam.tasks.filter((_, j) => j !== i) }); }}>{t('teacher.common.delete')}</button>
            </div>
            <div className="grid2">
              <label>{t('teacher.editor.taskTitle')}<input value={task.title} onChange={(e) => setTask(i, { title: e.target.value })} required /></label>
              <label>{t('teacher.editor.points')}<input type="number" min={0} step={0.5} value={task.points} onChange={(e) => setTask(i, { points: Number(e.target.value) })} /></label>
            </div>
            <label>{t('teacher.editor.body')}<textarea rows={5} value={task.body} onChange={(e) => setTask(i, { body: e.target.value })} /></label>
            {task.kind === 'code' && task.language !== 'sql' && (
              <BoundsEditor bounds={task.inputBounds} onChange={(b) => setTask(i, { inputBounds: b })} />
            )}

            {task.kind === 'code' && (
              <>
                <div className="grid3">
                  <label>{t('teacher.editor.language')}
                    <select value={task.language ?? 'python'} onChange={(e) => setTask(i, { language: e.target.value as Language })}>
                      {(['python', 'php', 'csharp', 'sql'] as const).map((l) => <option key={l} value={l}>{t(`teacher.languages.${l}`)}</option>)}
                    </select>
                  </label>
                  {task.language !== 'sql' && <>
                    <label>{t('teacher.editor.timeLimit')}<input type="number" min={100} max={20000} step={100} placeholder={t('teacher.editor.default')} value={task.timeLimitMs ?? ''} onChange={(e) => setTask(i, { timeLimitMs: e.target.value ? Number(e.target.value) : null })} /></label>
                    <label>{t('teacher.editor.memoryLimit')}<input type="number" min={16} max={1024} placeholder={t('teacher.editor.default')} value={task.memoryLimitKb ? task.memoryLimitKb / 1024 : ''} onChange={(e) => setTask(i, { memoryLimitKb: e.target.value ? Number(e.target.value) * 1024 : null })} /></label>
                  </>}
                </div>
                <label>{t('teacher.editor.starterCode')}<textarea className="code" rows={4} value={task.starterCode ?? ''} onChange={(e) => setTask(i, { starterCode: opt(e.target.value) })} /></label>
                {task.language === 'php' && <p className="muted small">{t('teacher.editor.phpHelp')}</p>}
                {task.language && task.language !== 'sql' && (
                  <>
                    <h3>{t('teacher.reference.title')}</h3>
                    <ReferencePanel
                      language={task.language}
                      code={task.referenceSolution}
                      tests={task.tests}
                      bounds={task.inputBounds}
                      onCode={(c) => setTask(i, { referenceSolution: c })}
                      onOutputs={(outs) => setTask(i, (x) => ({ tests: x.tests.map((y, k) => (outs.has(k) ? { ...y, expectedOutput: outs.get(k)! } : y)) }))}
                      onAddInputs={(inputs, hidden = false) => {
                        // drop the empty test a new task starts with
                        const keep = task.tests.filter((y) => (y.input ?? '').trim() || (y.expectedOutput ?? '').trim());
                        const all = [...keep, ...inputs.map((input) => ({ ...newTest(), input, hidden }))];
                        setTask(i, { tests: all });
                        return all;
                      }}
                      onLimits={(l) => setTask(i, l)}
                    />
                  </>
                )}
                {task.language === 'sql' && (
                  <label>{t('teacher.editor.sqlTemplate')}<textarea className="code" rows={6} value={task.sqlTemplate ?? ''} onChange={(e) => setTask(i, { sqlTemplate: opt(e.target.value) })} /></label>
                )}
                <h3>{t('teacher.editor.tests')}</h3>
                <p className="muted">{t(task.language === 'sql' ? 'teacher.editor.testsHelpSql' : 'teacher.editor.testsHelp')}</p>
                {(['shown', 'hidden'] as const).map((group) => {
                  const ks = task.tests.flatMap((y, k) => (y.hidden === (group === 'hidden') ? [k] : []));
                  return (
                    <div className={`test-group ${group}`} key={group}>
                      <h4>{t(`teacher.editor.${group}Tests`)} <span className="count-pill">{ks.length}</span></h4>
                      <p className="muted small">{t(`teacher.editor.${group}TestsHelp`)}</p>
                      {ks.map((k) => {
                        const x = task.tests[k]!;
                        return (
    <div className="test" key={k}>
                        <div className="row">
                          <strong>{testLabel(task, k)}</strong>
                          {!!dups[i]?.[k]?.same.length && (
                            <span className={`tag ${dups[i]![k]!.conflict ? 'bad' : 'warn'}`} role="status">
                              ⚠ {t(dups[i]![k]!.conflict ? 'teacher.editor.duplicateConflict' : 'teacher.editor.duplicateOf', { tests: dups[i]![k]!.same.map((j) => testLabel(task, j)).join(', ') })}
                            </span>
                          )}
                          <div className="spacer" />
                          <button type="button" onClick={() => setTest(i, k, { hidden: !x.hidden })}>
                            {x.hidden ? t('teacher.editor.moveToShown') : t('teacher.editor.moveToHidden')}
                          </button>
                          <button type="button" className="danger" onClick={() => setTask(i, { tests: task.tests.filter((_, j) => j !== k) })}>{t('teacher.common.delete')}</button>
                        </div>
                        {task.language === 'sql' ? (
                          <div className="grid2">
                            <label>{t('teacher.editor.referenceSql')}<textarea className="code" rows={3} value={x.referenceSql ?? ''} onChange={(e) => setTest(i, k, { referenceSql: opt(e.target.value) })} /></label>
                            <label>{t('teacher.editor.checkSql')}<textarea className="code" rows={3} value={x.checkSql ?? ''} onChange={(e) => setTest(i, k, { checkSql: opt(e.target.value) })} /></label>
                            <label>{t('teacher.editor.setupSql')}<textarea className="code" rows={2} value={x.setupSql ?? ''} onChange={(e) => setTest(i, k, { setupSql: opt(e.target.value) })} /></label>
                            <label className="check"><input type="checkbox" checked={x.ordered} onChange={(e) => setTest(i, k, { ordered: e.target.checked })} />{t('teacher.editor.ordered')}</label>
                          </div>
                        ) : (
                          <div className="grid2">
                            <label>{t('teacher.editor.input')}<textarea className="code" rows={3} value={x.input ?? ''} onChange={(e) => setTest(i, k, { input: e.target.value })} /></label>
                            <label>{t('teacher.editor.expectedOutput')}<textarea className="code" rows={3} value={x.expectedOutput ?? ''} onChange={(e) => setTest(i, k, { expectedOutput: e.target.value })} /></label>
                            <label>{t('teacher.editor.compareMode')}
                              <select value={x.compareMode} onChange={(e) => setTest(i, k, { compareMode: e.target.value as Test['compareMode'] })}>
                                {(['trim', 'tokens', 'exact'] as const).map((m) => <option key={m} value={m}>{t(`teacher.editor.compare.${m}`)}</option>)}
                              </select>
                            </label>
                          </div>
                        )}
                        <label>{t('teacher.editor.hint')}<input value={x.hint ?? ''} onChange={(e) => setTest(i, k, { hint: opt(e.target.value) })} /></label>
                      </div>
                        );
                      })}
                      <button type="button" onClick={() => setTask(i, { tests: [...task.tests, { ...newTest(), hidden: group === 'hidden' }] })}>
                        {t(group === 'hidden' ? 'teacher.editor.addHiddenTest' : 'teacher.editor.addShownTest')}
                      </button>
                    </div>
                  );
                })}
              </>
            )}

            {task.kind === 'choice' && (
              <>
                <h3>{t('teacher.editor.choices')}</h3>
                {(task.choices ?? []).map((c, k) => (
                  <div className="row" key={k}>
                    <label className="check"><input type="checkbox" checked={(task.correct ?? []).includes(k)} onChange={(e) => {
                      const cur = (task.correct ?? []).filter((v) => v !== k);
                      setTask(i, { correct: e.target.checked ? [...cur, k] : cur });
                    }} />{LETTERS[k]})</label>
                    <input className="grow" value={c} aria-label={`${LETTERS[k]})`} onChange={(e) => setTask(i, { choices: task.choices!.map((v, j) => (j === k ? e.target.value : v)) })} />
                    <button type="button" className="danger" aria-label={t('teacher.common.delete')} onClick={() => setTask(i, {
                      choices: task.choices!.filter((_, j) => j !== k),
                      correct: (task.correct ?? []).filter((v) => v !== k).map((v) => (Number(v) > k ? Number(v) - 1 : v)),
                    })}>×</button>
                  </div>
                ))}
                <p className="muted">{t('teacher.editor.choicesHelp')}</p>
                <button type="button" onClick={() => setTask(i, { choices: [...(task.choices ?? []), ''] })}>{t('teacher.editor.addChoice')}</button>
              </>
            )}

            {task.kind === 'fill' && (
              <label>{t('teacher.editor.acceptedAnswers')}
                <textarea rows={3} value={(task.correct ?? []).join('\n')} onChange={(e) => setTask(i, { correct: e.target.value.split('\n') })}
                  onBlur={(e) => setTask(i, { correct: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean) })} />
              </label>
            )}
          </div>
        ))}

        <div className="row">
          <button type="button" onClick={() => set({ tasks: [...exam.tasks, newTask('code')] })}>{t('teacher.editor.addCode')}</button>
          <button type="button" onClick={() => set({ tasks: [...exam.tasks, newTask('choice')] })}>{t('teacher.editor.addChoiceTask')}</button>
          <button type="button" onClick={() => set({ tasks: [...exam.tasks, newTask('fill')] })}>{t('teacher.editor.addFill')}</button>
          <button type="button" className="primary" onClick={() => setPicking(true)}>{t('teacher.library.addFrom')}</button>
        </div>
      </fieldset>
      {picking && (
        <LibraryPicker
          onClose={() => setPicking(false)}
          onAdd={(task) => update((e) => ({ ...e, tasks: [...e.tasks, task] }))}
        />
      )}
    </section>
  );
}

/** Task without the ids the server added (they belong to the stored exam, not to a copy). */
function stripIds(x: Task): Task {
  const { ...task } = x;
  delete (task as { id?: number }).id;
  return { ...task, tests: task.tests.map(({ ...y }) => { delete (y as { id?: number }).id; return y; }) };
}

function LibraryPicker({ onAdd, onClose }: { onAdd: (t: Task) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const lib = useLibrary();
  const [added, setAdded] = useState<Map<number, number>>(new Map());
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t('teacher.library.addFrom')} onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2>{t('teacher.library.addFrom')}</h2>
          <div className="spacer" />
          <button type="button" onClick={onClose}>{t('teacher.common.close')}</button>
        </div>
        <ErrorText error={lib.error} />
        {!lib.data ? <Loading /> : (
          <LibraryList
            items={lib.data}
            actions={(q) => (
              <button type="button" className="primary" onClick={() => {
                onAdd(taskFromLibrary(q));
                setAdded((m) => new Map(m).set(q.id, (m.get(q.id) ?? 0) + 1));
              }}>
                {added.get(q.id) ? `✓ ${t('teacher.library.added')}` : t('teacher.library.add')}
              </button>
            )}
          />
        )}
      </div>
    </div>
  );
}
