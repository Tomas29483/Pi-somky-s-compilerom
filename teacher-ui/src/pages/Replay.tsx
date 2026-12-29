// Replay tool: plays back how a student wrote the whole exam (all questions on one timeline),
// with an edits-over-time graph that shows which question the student had open when, and jumps
// to flagged moments. Reconstruction uses the same applyChanges() as the server analyzer.
import { useEffect, useMemo, useRef, useState } from 'react';
import { getRecording } from '../recordings.ts';
import { useTranslation } from 'react-i18next';
import { get } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { ErrorText, Loading, SeverityDot, fmtTime } from '../components/ui.tsx';
import { FlagDetails, FlagGroups, type FlagRow } from '../components/flags.tsx';
import { TestSquare } from '../components/TestSquare.tsx';
import { applyChanges, type Change } from '../../../shared/src/telemetry.ts';

export interface RawEvent { id: number; seq: number; type: string; taskId: number | null; clientTs: number; payload: any }
interface Submission { id: number; taskId: number; mode: string; status: string; code: string; stdin: string | null; result: any; createdAt: string }
interface ExamInfo {
  title: string; openedAt: string | null; closedAt: string | null;
  tasks: { id: number; title: string; kind: string; language: string | null; tests: { id: number; hidden: boolean }[] }[];
}

interface Frame {
  ts: number;
  taskId: number;
  /** index among this task's frames */
  local: number;
  kind: 'snapshot' | 'edit';
  changes?: Change[];
  snapshot?: string;
  /** length of this task's code after the frame */
  len: number;
  paste: boolean;
  diverged: boolean;
}

/** A stretch of time the student had one question open. */
interface Segment { taskId: number; from: number; to: number }

const CHECKPOINT_EVERY = 50;
const SPEEDS = [1, 4, 16, 64, 256, 1024];
/** "Skip pauses": a pause in the writing never takes longer than this to play, ms of real time. */
const IDLE_GAP_MS = 250;
/** Question colours (lanes and code-length lines), by position in the exam. */
const COLORS = ['#2557d6', '#d9480f', '#2b8a3e', '#ae3ec9', '#0c8599', '#e67700', '#c2255c', '#5c7cfa', '#495057', '#74b816'];
export const taskColor = (i: number) => COLORS[i % COLORS.length]!;

function serverMs(v: string): number {
  return new Date(String(v).replace(' ', 'T') + (String(v).endsWith('Z') ? '' : 'Z')).getTime();
}

/** Frames of every code task on one timeline, with per-task checkpoints for fast seeking. */
function buildTimeline(events: RawEvent[]) {
  const frames: Frame[] = [];
  const perTask = new Map<number, { idx: number[]; checkpoints: Map<number, string>; text: string | null }>();
  for (const e of events) {
    if (e.taskId === null || (e.type !== 'snapshot' && e.type !== 'edit')) continue;
    const ts = Number(e.clientTs);
    const pt = perTask.get(e.taskId) ?? { idx: [] as number[], checkpoints: new Map<number, string>(), text: null as string | null };
    perTask.set(e.taskId, pt);
    const local = pt.idx.length;
    if (e.type === 'snapshot' && typeof e.payload?.text === 'string') {
      const diverged = pt.text !== null && pt.text !== e.payload.text;
      pt.text = e.payload.text as string;
      frames.push({ ts, taskId: e.taskId, local, kind: 'snapshot', snapshot: pt.text, len: pt.text.length, paste: false, diverged });
      pt.checkpoints.set(local, pt.text);
    } else if (e.type === 'edit' && Array.isArray(e.payload?.c)) {
      pt.text = applyChanges(pt.text ?? '', e.payload.c as Change[]);
      frames.push({ ts, taskId: e.taskId, local, kind: 'edit', changes: e.payload.c, len: pt.text.length, paste: !!e.payload.p, diverged: false });
      if ((local + 1) % CHECKPOINT_EVERY === 0) pt.checkpoints.set(local, pt.text);
    } else continue;
    pt.idx.push(frames.length - 1);
  }
  /** Code of the frame's task right after frame i. */
  const textAt = (i: number): string => {
    const f = frames[i];
    if (!f) return '';
    const pt = perTask.get(f.taskId)!;
    let start = f.local;
    while (start >= 0 && !pt.checkpoints.has(start)) start--;
    let s = start >= 0 ? pt.checkpoints.get(start)! : '';
    for (let k = start + 1; k <= f.local; k++) {
      const g = frames[pt.idx[k]!]!;
      s = g.kind === 'snapshot' ? g.snapshot! : applyChanges(s, g.changes!);
    }
    return s;
  };
  return { frames, textAt };
}

/**
 * When the student had which question open: from "view" events (sent on every question switch),
 * falling back to the task of edits/snapshots for recordings made before view events existed.
 */
function buildSegments(events: RawEvent[], end: number): Segment[] {
  const segs: Segment[] = [];
  let cur: Segment | null = null;
  for (const e of events) {
    if (e.taskId === null || !['view', 'snapshot', 'edit'].includes(e.type)) continue;
    const ts = Number(e.clientTs);
    if (cur && cur.taskId === e.taskId) { cur.to = ts; continue; }
    if (cur) cur.to = ts;
    cur = { taskId: e.taskId, from: ts, to: ts };
    segs.push(cur);
  }
  if (cur) cur.to = Math.max(cur.to, end);
  return segs;
}

/** Range picker value <-> epoch ms (local time of the day the range starts on). */
function toTimeInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function fromTimeInput(v: string, dayOf: number): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(v);
  if (!m) return null;
  const d = new Date(dayOf);
  d.setHours(Number(m[1]), Number(m[2]), Number(m[3] ?? 0), 0);
  return d.getTime();
}

export function Replay({ examId, studentId }: { examId: number; studentId: number }) {
  const { t, i18n } = useTranslation();
  const exam = useLoad(() => get<ExamInfo>(`/teacher/exams/${examId}`), [examId]);
  // the whole recording is downloaded once when the student is opened; while the exam runs only
  // new events are fetched (recordings.ts)
  const events = useLoad(() => getRecording(examId, studentId), [examId, studentId], 5000);
  const subs = useLoad(() => get<Submission[]>(`/teacher/exams/${examId}/students/${studentId}/submissions`), [examId, studentId]);
  const allFlags = useLoad(() => get<FlagRow[]>(`/teacher/exams/${examId}/flags`), [examId]);
  const overview = useLoad(() => get<{ id: number; displayName: string; finishedAt: string | null }[]>(`/teacher/exams/${examId}/overview`), [examId]);

  const tasks = exam.data?.tasks ?? [];
  const taskIndex = useMemo(() => new Map(tasks.map((x, i) => [x.id, i])), [tasks]);
  const taskLabel = (id: number) => {
    const i = taskIndex.get(id);
    return i === undefined ? `#${id}` : `${i + 1}. ${tasks[i]!.title}`;
  };

  const evs = useMemo(
    () => [...(events.data?.events ?? [])].sort((a, b) => a.clientTs - b.clientTs || a.seq - b.seq || a.id - b.id),
    // a new array only when the recording grew
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events.data?.events.length, events.data?.last],
  );
  const timeline = useMemo(() => buildTimeline(evs), [evs]);
  const { frames } = timeline;
  const flags = useMemo(() => (allFlags.data ?? []).filter((f) => f.studentId === studentId), [allFlags.data, studentId]);
  const flagTs = (f: FlagRow) => (typeof f.details?.at === 'number' ? f.details.at : serverMs(f.at));
  const shownSubs = useMemo(() => (subs.data ?? []).filter((s) => s.mode !== 'final'), [subs.data]);
  const finals = useMemo(() => (subs.data ?? []).filter((s) => s.mode === 'final'), [subs.data]);
  const finishedAt = overview.data?.find((s) => s.id === studentId)?.finishedAt ?? null;

  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(16);
  const [skipIdle, setSkipIdle] = useState(true);
  const [viewSub, setViewSub] = useState<Submission | null>(null);
  const frameRef = useRef(0);
  frameRef.current = frame;
  // first load: show the end; when the recording grows (exam still running), follow the end
  // only if the teacher was there and not playing
  const prevLen = useRef(0);
  useEffect(() => {
    const was = prevLen.current;
    prevLen.current = frames.length;
    if (!was || (frameRef.current >= was - 1 && !playing)) setFrame(Math.max(0, frames.length - 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frames]);

  // this student's test: from their first to their last recorded moment
  const studentRange = useMemo(() => {
    const ts = [
      ...(evs.length ? [evs[0]!.clientTs, evs[evs.length - 1]!.clientTs] : []),
      ...shownSubs.map((s) => serverMs(s.createdAt)),
      ...flags.map(flagTs),
      ...(finishedAt ? [serverMs(finishedAt)] : []),
    ].filter((x) => Number.isFinite(x));
    if (!ts.length) return null;
    const min = Math.min(...ts);
    const max = Math.max(...ts);
    return { min, max: max > min ? max : min + 1000 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evs, shownSubs, flags, finishedAt]);
  const examRange = useMemo(() => {
    if (!exam.data?.openedAt) return null;
    const min = serverMs(exam.data.openedAt);
    const max = exam.data.closedAt ? serverMs(exam.data.closedAt) : Date.now();
    return max > min ? { min, max } : null;
  }, [exam.data]);
  const segments = useMemo(() => buildSegments(evs, studentRange?.max ?? 0), [evs, studentRange]);

  // the graph's time window; null = this student's test (the default)
  const [view, setView] = useState<{ min: number; max: number } | null>(null);
  useEffect(() => setView(null), [studentId]);
  const range = view ?? studentRange;

  // playback: a virtual clock driven by animation frames shows the last frame at or before it;
  // with "skip pauses" the clock jumps over idle stretches, so only the writing takes time
  useEffect(() => {
    if (!playing || !frames.length) return;
    let clock = frames[frameRef.current]?.ts ?? frames[0]!.ts;
    let prev = performance.now();
    let raf = 0;
    const step = (now: number) => {
      clock += Math.min(100, now - prev) * speed;
      prev = now;
      let i = frameRef.current;
      const next = frames[i + 1];
      if (skipIdle && next && next.ts - clock > IDLE_GAP_MS * speed) clock = next.ts - IDLE_GAP_MS * speed;
      while (i + 1 < frames.length && frames[i + 1]!.ts <= clock) i++;
      if (i !== frameRef.current) { frameRef.current = i; setFrame(i); }
      if (i >= frames.length - 1) { setPlaying(false); return; }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, skipIdle, frames]);
  const togglePlay = () => {
    if (!playing && frame >= frames.length - 1) setFrame(0);
    setPlaying(!playing);
  };

  const jumpToTime = (ts: number) => {
    let i = 0;
    while (i + 1 < frames.length && frames[i + 1]!.ts <= ts) i++;
    setFrame(i);
    setViewSub(null);
  };

  if (exam.error || events.error) return <ErrorText error={exam.error ?? events.error} />;
  if (!exam.data || !events.data) return <Loading />;

  const name = overview.data?.find((s) => s.id === studentId)?.displayName ?? `#${studentId}`;
  const cur = frames[frame];
  const text = timeline.textAt(frame);
  const hl = cur?.kind === 'edit' ? highlightRange(cur.changes) : null;
  const openAt = cur ? segments.find((s) => s.from <= cur.ts && cur.ts <= s.to)?.taskId : undefined;
  const setBound = (which: 'min' | 'max', v: string) => {
    if (!range) return;
    const ms = fromTimeInput(v, range.min);
    if (ms === null) return;
    const next = { ...range, [which]: ms };
    if (next.max > next.min) setView(next);
  };

  return (
    <section className="replay">
      <p className="crumbs"><a href="#/exams">{t('teacher.nav.exams')}</a> / <a href={`#/exams/${examId}`}>{exam.data.title}</a> /</p>
      <div className="row">
        <h1>{name}</h1>
        {finishedAt && <span className="badge closed">{t('teacher.live.finished', { time: fmtTime(finishedAt, i18n.language) })}</span>}
      </div>

      {range && (
        <>
          <div className="row range-bar">
            <span className="muted">{t('teacher.replay.range')}</span>
            <label className="inline">{t('teacher.replay.from')}
              <input type="time" step={1} value={toTimeInput(range.min)} onChange={(e) => setBound('min', e.target.value)} />
            </label>
            <label className="inline">{t('teacher.replay.to')}
              <input type="time" step={1} value={toTimeInput(range.max)} onChange={(e) => setBound('max', e.target.value)} />
            </label>
            <button type="button" onClick={() => setView(null)} aria-pressed={view === null}>{t('teacher.replay.studentTest')}</button>
            {examRange && <button type="button" onClick={() => setView(examRange)}>{t('teacher.replay.wholeExam')}</button>}
            <span className="muted small">{t('teacher.replay.zoomHelp')}</span>
          </div>
          <Graph
            frames={frames} events={evs} flags={flags} flagTs={flagTs} subs={shownSubs} range={range} segments={segments}
            taskIndex={taskIndex} cursor={cur?.ts ?? null} onPick={jumpToTime} onZoom={setView} lang={i18n.language}
          />
        </>
      )}

      {!frames.length ? <p className="muted">{t('teacher.replay.noEvents')}</p> : (
        <div className="row player">
          <button type="button" className="primary" onClick={togglePlay}>
            {playing ? t('teacher.replay.pause') : t('teacher.replay.play')}
          </button>
          <button type="button" onClick={() => setFrame(Math.max(0, frame - 1))} aria-label={t('teacher.replay.back')}>◀</button>
          <button type="button" onClick={() => setFrame(Math.min(frames.length - 1, frame + 1))} aria-label={t('teacher.replay.forward')}>▶</button>
          <input
            type="range" className="grow" min={0} max={frames.length - 1} value={frame}
            aria-label={t('teacher.replay.position')}
            onChange={(e) => { setFrame(Number(e.target.value)); setViewSub(null); }}
          />
          <label className="inline">{t('teacher.replay.speed')}
            <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
              {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
            </select>
          </label>
          <label className="check" title={t('teacher.replay.skipIdleHelp')}>
            <input type="checkbox" checked={skipIdle} onChange={(e) => setSkipIdle(e.target.checked)} />{t('teacher.replay.skipIdle')}
          </label>
          <span className="muted small">
            {fmtTime(cur?.ts, i18n.language)} · {t('teacher.replay.frame', { n: frame + 1, total: frames.length })}
            {cur?.paste && <> · <span className="tag">{t('teacher.replay.paste')}</span></>}
            {cur?.diverged && <> · <span className="tag bad">{t('flag.document_diverged')}</span></>}
          </span>
        </div>
      )}

      <div className="replay-body">
        <div className="code-view">
          {viewSub ? (
            <>
              <div className="row">
                <strong>{taskLabel(viewSub.taskId)} · {t('teacher.replay.submissionAt', { time: fmtTime(serverMs(viewSub.createdAt), i18n.language) })}</strong>
                <span className="muted">{t(`teacher.replay.modes.${viewSub.mode}`)}</span>
                <div className="spacer" />
                <button type="button" onClick={() => setViewSub(null)}>{t('teacher.replay.backToReplay')}</button>
              </div>
              <pre className="code">{viewSub.code}</pre>
              <SubmissionResult s={viewSub} tests={tasks.find((x) => x.id === viewSub.taskId)?.tests ?? []} />
            </>
          ) : cur ? (
            <>
              <div className="row code-head">
                <i className="swatch" style={{ background: taskColor(taskIndex.get(cur.taskId) ?? 0) }} />
                <strong>{taskLabel(cur.taskId)}</strong>
                {openAt !== undefined && openAt !== cur.taskId && <span className="muted small">{t('teacher.replay.openNow', { task: taskLabel(openAt) })}</span>}
              </div>
              <pre className="code" aria-live="off">
                {hl ? (
                  <>
                    {text.slice(0, hl[0])}
                    <mark>{text.slice(hl[0], hl[1]) || '​'}</mark>
                    {text.slice(hl[1])}
                  </>
                ) : text}
              </pre>
            </>
          ) : null}
        </div>

        <aside>
          {finals.length > 0 && (
            <div className="card">
              <h2>{t('teacher.replay.finals')}</h2>
              <ul className="plain">
                {finals.map((s) => (
                  <li key={s.id}>
                    <button type="button" className="link" onClick={() => setViewSub(s)}>{taskLabel(s.taskId)} · <ResultSummary s={s} /></button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="card">
            <h2>{t('teacher.replay.submissions')}</h2>
            {!shownSubs.length ? <p className="muted">{t('teacher.replay.noSubmissions')}</p> : (
              <ul className="plain">
                {shownSubs.map((s) => (
                  <li key={s.id}>
                    <button type="button" className="link" onClick={() => { jumpToTime(serverMs(s.createdAt)); setViewSub(s); }}>
                      {fmtTime(serverMs(s.createdAt), i18n.language)} · {(taskIndex.get(s.taskId) ?? 0) + 1}. · {t(`teacher.replay.modes.${s.mode}`)} · <ResultSummary s={s} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="card">
            <h2>{t('teacher.live.flags')}</h2>
            <p className="muted small">{t('teacher.flags.disclaimer')}</p>
            <FlagGroups
              flags={flags}
              perStudent={false}
              renderItem={(f) => (
                <>
                  <button type="button" className="link" onClick={() => jumpToTime(flagTs(f))}>
                    <SeverityDot level={f.severity} /> {fmtTime(flagTs(f), i18n.language)} · {t(`flag.${f.type}`, { defaultValue: f.type })}
                  </button>{' '}
                  <FlagDetails f={f} />
                </>
              )}
            />
          </div>
        </aside>
      </div>
    </section>
  );
}

/** Range of the lowest-offset change of an edit, in the text after the edit. */
function highlightRange(changes: Change[] | undefined): [number, number] | null {
  if (!changes?.length) return null;
  const lowest = changes[changes.length - 1]!; // changes are sorted by offset, descending
  return [lowest[0], lowest[0] + lowest[2].length];
}

function ResultSummary({ s }: { s: Submission }) {
  const { t } = useTranslation();
  const r = s.result;
  if (s.status !== 'done' || !r) return <span className="muted">{t(`teacher.replay.status.${s.status}`, { defaultValue: s.status })}</span>;
  if (r.phase === 'compile') return <span className="bad">{t('teacher.replay.compileError')}</span>;
  if (r.phase === 'grade') return <span className={r.ok ? 'ok' : 'bad'}>{r.passed}/{r.total}</span>;
  if (r.phase === 'run') return <span>{t(`verdict.${r.verdict}`)}</span>;
  return <span className="muted">{r.phase}</span>;
}

function SubmissionResult({ s, tests }: { s: Submission; tests: { id: number; hidden: boolean }[] }) {
  const { t, i18n } = useTranslation();
  const r = s.result;
  if (!r) return null;
  const nf = (n: number, d: number) => new Intl.NumberFormat(i18n.language, { minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
  const hidden = new Set(tests.filter((x) => x.hidden).map((x) => x.id));
  const rows: { label: string; items: { n: number; x: any }[] }[] = [];
  if (r.phase === 'grade') {
    const all = (r.tests as any[]).map((x, i) => ({ n: i + 1, x }));
    const vis = all.filter((y) => !hidden.has(y.x.id));
    const hid = all.filter((y) => hidden.has(y.x.id));
    if (vis.length) rows.push({ label: t('teacher.replay.visibleTests'), items: vis });
    if (hid.length) rows.push({ label: t('teacher.replay.hiddenTests'), items: hid });
  }
  return (
    <div className="card">
      {s.stdin ? <><h3>{t('teacher.replay.stdin')}</h3><pre className="code small">{s.stdin}</pre></> : null}
      {r.phase === 'compile' && <pre className="code small bad">{r.output}</pre>}
      {r.phase === 'run' && <>
        <p>{t(`verdict.${r.verdict}`)}</p>
        {r.stdout && <pre className="code small">{r.stdout}</pre>}
        {r.stderr && <pre className="code small bad">{r.stderr}</pre>}
        {r.error && <pre className="code small bad">{r.error}</pre>}
      </>}
      {r.phase === 'grade' && (
        <>
          <p className={r.ok ? 'ok' : 'bad'}>
            <strong>{r.ok ? t('verdict.OK') : t(`verdict.${(r.tests as any[]).find((x) => x.verdict !== 'OK')?.verdict ?? 'WA'}`)}</strong>
            {' '}({nf(r.total ? (100 * r.passed) / r.total : 0, 2)} %)
          </p>
          {rows.map((row) => (
            <div className="test-row" key={row.label}>
              <span className="test-row-label">{row.label}</span>
              {row.items.map(({ n, x }) => (
                <TestSquare key={n} n={n} verdict={x.verdict} hint={x.hint}
                  detail={typeof x.timeSec === 'number' ? `${nf(x.timeSec, 2)} s · ${nf((x.memKb ?? 0) / 1024, 1)} MB` : undefined} />
              ))}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/**
 * Edits-over-time graph for the whole exam: a lane showing which question was open, code length
 * per question (one colour each), pastes, time out of the window, submissions and flags. Click
 * jumps the replay there; dragging across the graph zooms into that stretch.
 */
function Graph(props: {
  frames: Frame[]; events: RawEvent[]; flags: FlagRow[]; flagTs: (f: FlagRow) => number; subs: Submission[];
  segments: Segment[]; taskIndex: Map<number, number>;
  range: { min: number; max: number }; cursor: number | null; onPick: (ts: number) => void;
  onZoom: (r: { min: number; max: number }) => void; lang: string;
}) {
  const { t } = useTranslation();
  const W = 1000, H = 200, LANE = 8, LANE_H = 18, TOP = 34, PLOT = 110, MARK = TOP + PLOT + 16;
  const { min, max } = props.range;
  const x = (ts: number) => ((ts - min) / (max - min)) * W;
  const inView = (ts: number) => ts >= min && ts <= max;
  const clip = (a: number, b: number): [number, number] | null => (b < min || a > max ? null : [Math.max(a, min), Math.min(b, max)]);

  // Everything but the cursor and the drag selection: built again only when the data or the
  // time window changes, not on every frame of the playback.
  const layer = useMemo(() => {
    const visible = props.frames.filter((f) => inView(f.ts));
    // scale over everything drawn, including lengths carried in from before the window
    let maxLen = 1; // a loop: spreading tens of thousands of frames into Math.max overflows the stack
    for (const f of props.frames) if (f.ts <= max && f.len > maxLen) maxLen = f.len;
    const y = (len: number) => TOP + PLOT - (len / maxLen) * PLOT;
    const color = (taskId: number) => taskColor(props.taskIndex.get(taskId) ?? 0);

    // one line per question; carry the last point before the window in so lines start at the edge
    const byTask = new Map<number, Frame[]>();
    for (const f of props.frames) {
      const list = byTask.get(f.taskId) ?? [];
      byTask.set(f.taskId, list);
      list.push(f);
    }
    const paths = [...byTask.entries()].map(([taskId, fs]) => {
      const pts: [number, number][] = [];
      let last: Frame | null = null;
      for (const f of fs) {
        if (f.ts < min) { last = f; continue; }
        if (f.ts > max) break;
        if (last && !pts.length) pts.push([0, y(last.len)]);
        pts.push([x(f.ts), y(f.len)]);
        last = f;
      }
      if (!pts.length && last && last.ts < min) pts.push([0, y(last.len)]);
      if (pts.length && last) pts.push([Math.min(W, x(Math.min(max, props.range.max))), pts[pts.length - 1]![1]]);
      return { taskId, d: pts.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join(' ') };
    });

    // out-of-window periods from the native check
    const outs: [number, number][] = [];
    let since: number | null = null;
    for (const e of props.events) {
      if (e.type !== 'window') continue;
      const ts = Number(e.clientTs);
      if (e.payload?.state === 'out' && since === null) since = ts;
      if (e.payload?.state === 'in' && since !== null) { outs.push([since, ts]); since = null; }
    }
    if (since !== null) outs.push([since, max]);

    return (
      <>
        {props.segments.map((s, i) => {
          const c = clip(s.from, s.to);
          if (!c) return null;
          const w = Math.max(1.5, x(c[1]) - x(c[0]));
          const n = (props.taskIndex.get(s.taskId) ?? -1) + 1;
          return (
            <g key={i}>
              <rect className="g-lane" x={x(c[0])} y={LANE} width={w} height={LANE_H} fill={color(s.taskId)} />
              <rect className="g-lane-bg" x={x(c[0])} y={TOP} width={w} height={PLOT} fill={color(s.taskId)} />
              {w > 14 && <text className="g-lane-label" x={x(c[0]) + w / 2} y={LANE + 13} textAnchor="middle">{n || '?'}</text>}
            </g>
          );
        })}
        {outs.map(([a, b], i) => {
          const c = clip(a, b);
          return c && <rect key={i} className="g-out" x={x(c[0])} y={TOP} width={Math.max(2, x(c[1]) - x(c[0]))} height={PLOT} />;
        })}
        <line className="g-axis" x1={0} x2={W} y1={TOP + PLOT} y2={TOP + PLOT} />
        {paths.map((p) => <path key={p.taskId} className="g-len" d={p.d} stroke={color(p.taskId)} />)}
        {visible.filter((f) => f.paste).map((f, i) => <circle key={i} className="g-paste" cx={x(f.ts)} cy={y(f.len)} r={4} />)}
        {props.events.filter((e) => e.type === 'paste_blocked' && inView(Number(e.clientTs))).map((e, i) => (
          <rect key={i} className="g-blocked" x={x(Number(e.clientTs)) - 3} y={MARK - 3} width={6} height={6} />
        ))}
        {props.subs.filter((s) => inView(serverMs(s.createdAt))).map((s) => {
          const sx = x(serverMs(s.createdAt));
          return <path key={s.id} className={s.mode === 'grade' ? 'g-grade' : 'g-run'} d={`M${sx},${MARK + 6} l-5,9 l10,0 z`} />;
        })}
        {props.flags.filter((f) => inView(props.flagTs(f))).map((f) => (
          <line key={f.id} className={`g-flag sev${f.severity}`} x1={x(props.flagTs(f))} x2={x(props.flagTs(f))} y1={TOP} y2={TOP + PLOT} />
        ))}
      </>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.frames, props.events, props.flags, props.subs, props.segments, props.taskIndex, min, max]);

  // click = jump, drag = zoom
  const drag = useRef<{ x0: number; x1: number } | null>(null);
  const [sel, setSel] = useState<{ x0: number; x1: number } | null>(null);
  const toTs = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return min + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (max - min);
  };

  const ticks = 5;
  return (
    <figure className="graph">
      <svg
        viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('teacher.replay.graphLabel')}
        onMouseDown={(e) => { const ts = toTs(e); drag.current = { x0: ts, x1: ts }; }}
        onMouseMove={(e) => { if (drag.current) { drag.current.x1 = toTs(e); setSel({ ...drag.current }); } }}
        onMouseLeave={() => { drag.current = null; setSel(null); }}
        onMouseUp={(e) => {
          const d = drag.current;
          drag.current = null;
          setSel(null);
          if (!d) return;
          const ts = toTs(e);
          const a = Math.min(d.x0, ts), b = Math.max(d.x0, ts);
          if (x(b) - x(a) > 8) props.onZoom({ min: a, max: b });
          else props.onPick(ts);
        }}
      >
        <defs><clipPath id="plot-clip"><rect x={0} y={0} width={W} height={H} /></clipPath></defs>
        <g clipPath="url(#plot-clip)">
          {layer}
          {props.cursor !== null && inView(props.cursor) && <line className="g-cursor" x1={x(props.cursor)} x2={x(props.cursor)} y1={0} y2={H - 14} />}
          {sel && <rect className="g-sel" x={x(Math.min(sel.x0, sel.x1))} y={0} width={Math.abs(x(sel.x1) - x(sel.x0))} height={H - 14} />}
        </g>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const ts = min + ((max - min) * i) / ticks;
          return <text key={i} className="g-tick" x={x(ts)} y={H - 2} textAnchor={i === 0 ? 'start' : i === ticks ? 'end' : 'middle'}>{fmtTime(ts, props.lang)}</text>;
        })}
      </svg>
      <figcaption className="legend">
        <span><i className="l-lane" />{t('teacher.replay.legend.question')}</span>
        <span><i className="l-len" />{t('teacher.replay.legend.length')}</span>
        <span><i className="l-paste" />{t('teacher.replay.legend.paste')}</span>
        <span><i className="l-blocked" />{t('teacher.replay.legend.blocked')}</span>
        <span><i className="l-out" />{t('teacher.replay.legend.out')}</span>
        <span><i className="l-grade" />{t('teacher.replay.legend.submit')}</span>
        <span><i className="l-flag" />{t('teacher.replay.legend.flag')}</span>
      </figcaption>
    </figure>
  );
}
