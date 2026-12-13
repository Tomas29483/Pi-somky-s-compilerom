import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, api, quit, setExamMode, subscribe, type JobMessage } from '../bridge.ts';
import { setCurrentTask, startRecording, stopRecording, flush, viewTask } from '../recorder.ts';
import { CodeEditor, initModels, taskText } from '../components/CodeEditor.tsx';
import { Console, ResultView, TestsPanel, type TaskRunState } from '../components/Console.tsx';
import { FinishDialog } from '../components/FinishDialog.tsx';
import { Bounds } from '../components/Bounds.tsx';
import type { InputBound } from '../../../shared/src/bounds.ts';
import { LanguageSwitch } from '../components/LanguageSwitch.tsx';
import type { Lang, Tier } from '../editor/setup.ts';

export interface Task {
  id: number;
  position: number;
  kind: 'code' | 'choice' | 'fill';
  title: string;
  body: string;
  points: number;
  language: Lang | null;
  starterCode: string | null;
  /** input range set by the teacher, shown under the instructions */
  inputBounds: InputBound[] | null;
  choices: string[] | null;
  visibleTests: number;
}

export interface ExamData {
  exam: { id: number; title: string; editorTier: Tier; showTestsPanel: number | boolean; submitCooldownS: number };
  tasks: Task[];
  answers: { taskId: number; answer: number[] | string }[];
  lastCode: { taskId: number; code: string }[];
  drafts: Record<string, string>;
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** Words from the tasks, used by the local-LLM check to recognise prompts about this exam. */
function keywordsOf(tasks: Task[]): string[] {
  const words = new Set<string>();
  for (const t of tasks) {
    for (const w of `${t.title} ${t.body}`.toLowerCase().split(/[^\p{L}\p{N}_]+/u)) if (w.length >= 6) words.add(w);
  }
  return [...words].slice(0, 60);
}

export function Exam({ data, studentName, online, onEnded }: { data: ExamData; studentName: string; online: boolean; onEnded: () => void }) {
  const { t } = useTranslation();
  const { exam, tasks } = data;
  const tier = exam.editorTier;
  const showTests = !!exam.showTestsPanel;
  const [current, setCurrent] = useState(tasks[0]?.id ?? 0);
  const [runs, setRuns] = useState<Record<number, TaskRunState>>({});
  const [answers, setAnswers] = useState<Record<number, number[] | string>>(
    () => Object.fromEntries(data.answers.map((a) => [a.taskId, a.answer])));
  const pending = useRef(new Map<number, { taskId: number; mode: 'run' | 'grade' }>()); // by submissionId

  // set up editor models, recording and the lockdown once
  useMemo(() => {
    const last = new Map(data.lastCode.map((c) => [c.taskId, c.code]));
    initModels(
      tasks.filter((x) => x.kind === 'code').map((x) => ({
        id: x.id, language: x.language, text: data.drafts[x.id] ?? last.get(x.id) ?? x.starterCode ?? '',
      })),
      tier,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam.id]);

  useEffect(() => {
    startRecording();
    void setExamMode(true, keywordsOf(tasks));
    // models are disposed by App when the exam screen is left (not here: StrictMode re-runs effects)
    return () => {
      stopRecording();
      void setExamMode(false, []);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam.id]);

  useEffect(() => {
    const task = tasks.find((x) => x.id === current);
    if (task) viewTask(task.id);
    setCurrentTask(task?.kind === 'code' ? current : null);
  }, [current, tasks]);

  const [finishing, setFinishing] = useState(false);
  /** End the exam for this student: grade what is in the editors, then close the app. */
  const finish = async () => {
    const code: Record<string, string> = {};
    for (const x of tasks) if (x.kind === 'code') code[x.id] = taskText(x.id) ?? '';
    flush();
    await api('POST', '/student/finish', { code });
    stopRecording();
    await setExamMode(false, []);
    await quit();
    onEnded(); // outside the desktop client (browser dev mode) quit may do nothing
  };

  // results pushed over the websocket
  useEffect(() => {
    let un: (() => void) | undefined;
    void subscribe({
      job: (m: JobMessage) => {
        const taskId = pending.current.get(m.submissionId)?.taskId ?? m.taskId;
        pending.current.delete(m.submissionId);
        setRuns((r) => ({
          ...r,
          [taskId]: {
            ...r[taskId],
            busy: false,
            ...(m.mode === 'grade' ? { grade: m.result, output: m.result } : { output: m.result }),
          },
        }));
      },
    }).then((f) => { un = f; });
    return () => un?.();
  }, []);

  // fallback when a pushed result went missing (e.g. reconnect while it finished)
  useEffect(() => {
    const timer = setInterval(async () => {
      for (const [sid, { taskId, mode }] of pending.current) {
        try {
          const s = await api<{ status: string; result: any }>('GET', `/student/submissions/${sid}`);
          if (s.status === 'done' || s.status === 'error') {
            pending.current.delete(sid);
            setRuns((r) => ({ ...r, [taskId]: { ...r[taskId], busy: false, output: s.result, ...(mode === 'grade' ? { grade: s.result } : {}) } }));
          }
        } catch { /* try again later */ }
      }
    }, 10_000);
    return () => clearInterval(timer);
  }, []);

  // the teacher ends the exam
  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        await api('GET', '/student/exam');
      } catch (e) {
        if (e instanceof ApiError && e.key === 'error.exam.none_open') {
          flush();
          onEnded();
        }
      }
    }, 10_000);
    return () => clearInterval(timer);
  }, [onEnded]);

  const task = tasks.find((x) => x.id === current);

  const start = async (taskId: number, mode: 'run' | 'grade', stdin: string) => {
    const code = taskText(taskId) ?? '';
    setRuns((r) => ({ ...r, [taskId]: { ...r[taskId], busy: true, error: null } }));
    try {
      flush();
      const res = mode === 'run'
        ? await api<{ submissionId: number }>('POST', `/student/tasks/${taskId}/run`, { code, stdin })
        : await api<{ submissionId: number }>('POST', `/student/tasks/${taskId}/submit`, { code });
      pending.current.set(res.submissionId, { taskId, mode });
      if (mode === 'grade') {
        setRuns((r) => ({ ...r, [taskId]: { ...r[taskId], busy: true, cooldownUntil: Date.now() + exam.submitCooldownS * 1000 } }));
      }
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, 'error.internal');
      setRuns((r) => ({
        ...r,
        [taskId]: {
          ...r[taskId],
          busy: false,
          error: err,
          ...(err.key === 'error.submit.cooldown' ? { cooldownUntil: Date.now() + Number(err.params.count ?? 0) * 1000 } : {}),
        },
      }));
    }
  };

  const saveAnswer = async (taskId: number, answer: number[] | string) => {
    setAnswers((a) => ({ ...a, [taskId]: answer }));
    try {
      await api('PUT', `/student/tasks/${taskId}/answer`, { answer });
      setRuns((r) => ({ ...r, [taskId]: { ...r[taskId], saved: true, error: null } }));
    } catch (e) {
      setRuns((r) => ({ ...r, [taskId]: { ...r[taskId], saved: false, error: e instanceof ApiError ? e : new ApiError(0, 'error.internal') } }));
    }
  };

  const index = task ? tasks.indexOf(task) : -1;
  const go = (d: -1 | 1) => {
    const next = tasks[index + d];
    if (next) setCurrent(next.id);
  };

  return (
    <div className="exam">
      <header className="exam-bar">
        <strong className="exam-title">{exam.title}</strong>
        <div className="spacer" />
        {!online && <span className="offline" role="status">{t('student.offline')}</span>}
        <span className="muted">{studentName}</span>
        <LanguageSwitch />
        <button type="button" className="danger" onClick={() => setFinishing(true)}>{t('student.finish.button')}</button>
      </header>
      {finishing && <FinishDialog onCancel={() => setFinishing(false)} onConfirm={finish} />}
      {task && (
        <main className={`task-area ${task.kind === 'code' ? 'is-code' : ''}`}>
          <section className="task-body" aria-label={t('student.assignment')}>
            <div className="task-head">
              <h1>{index + 1}. {task.title} <span className="pts">{t('student.points', { count: Number(task.points) })}</span></h1>
              <nav className="task-pager" aria-label={t('student.tasks')}>
                <button type="button" onClick={() => go(-1)} disabled={index <= 0} aria-label={t('student.prevTask')}>←</button>
                <span className="pager-pos" aria-live="polite">{t('student.taskOf', { n: index + 1, total: tasks.length })}</span>
                <button type="button" onClick={() => go(1)} disabled={index >= tasks.length - 1} aria-label={t('student.nextTask')}>→</button>
              </nav>
            </div>
            <div className="body-text">{task.body}</div>
            {task.kind === 'code' && task.inputBounds?.length ? <Bounds bounds={task.inputBounds} /> : null}
          </section>

          {task.kind === 'code' && (
            <>
              <div className="editor-pane">
                <div className="pane-head">
                  <span>{task.language ? t(`student.languages.${task.language}`) : ''}</span>
                  {task.language === 'php' && <span className="small"> · {t('student.phpHint')}</span>}
                </div>
                <CodeEditor taskId={task.id} tier={tier} />
              </div>
              <TestsPanel result={runs[task.id]?.grade} visibleTests={task.visibleTests} perTest={showTests} />
              <Console
                key={task.id}
                task={task}
                state={runs[task.id]}
                onRun={(stdin) => start(task.id, 'run', stdin)}
                onSubmit={() => start(task.id, 'grade', '')}
              />
            </>
          )}

          {task.kind === 'choice' && (
            <fieldset className="choices">
              <legend>{t('student.choiceHelp')}</legend>
              {(task.choices ?? []).map((c, k) => {
                const cur = Array.isArray(answers[task.id]) ? (answers[task.id] as number[]) : [];
                return (
                  <label key={k} className={`choice ${cur.includes(k) ? 'checked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={cur.includes(k)}
                      onChange={(e) => void saveAnswer(task.id, e.target.checked ? [...cur, k].sort((a, b) => a - b) : cur.filter((v) => v !== k))}
                    />
                    <span className="letter">{LETTERS[k]})</span> <span>{c}</span>
                  </label>
                );
              })}
              <SaveState state={runs[task.id]} />
            </fieldset>
          )}

          {task.kind === 'fill' && <FillAnswer key={task.id} initial={typeof answers[task.id] === 'string' ? (answers[task.id] as string) : ''} onSave={(v) => saveAnswer(task.id, v)} state={runs[task.id]} />}
        </main>
      )}
    </div>
  );
}

function SaveState({ state }: { state?: TaskRunState }) {
  const { t } = useTranslation();
  if (state?.error) return <p className="error" role="alert">{t(state.error.key, state.error.params as Record<string, string>)}</p>;
  if (state?.saved) return <p className="muted small" role="status">{t('student.saved')}</p>;
  return null;
}

function FillAnswer({ initial, onSave, state }: { initial: string; onSave: (v: string) => Promise<void>; state?: TaskRunState }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const last = useRef(initial);
  const save = (v: string) => {
    if (timer.current) clearTimeout(timer.current);
    if (v === last.current) return;
    last.current = v;
    void onSave(v);
  };
  return (
    <div className="fill">
      <label>
        {t('student.answer')}
        <input
          value={value}
          spellCheck={false}
          onChange={(e) => {
            const v = e.target.value;
            setValue(v);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => save(v), 800);
          }}
          onBlur={() => save(value)}
        />
      </label>
      <SaveState state={state} />
    </div>
  );
}

export { ResultView };
