import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, deps, principal, requireRole } from '../app.ts';
import type { JobMode, JobResult } from '../../runner/jobs.ts';
import { reconstructDrafts, typedText } from '../../../../shared/src/telemetry.ts';
import type { Principal } from '../../auth/sessions.ts';

const Id = z.coerce.number().int().positive();
/** seq of the app's last telemetry event when the request was made (the code must be recorded by then) */
const Seq = z.number().int().nonnegative().optional();
/** interactive: the console is a terminal (the program's input is typed while it runs); otherwise stdin is all of it up front */
const RunBody = z.object({ code: z.string().max(200_000), stdin: z.string().max(1_000_000).default(''), seq: Seq, interactive: z.boolean().default(false) });
const InputBody = z.object({ data: z.string().max(64 * 1024).default(''), eof: z.boolean().default(false) });
const SubmitBody = z.object({ code: z.string().max(200_000), seq: Seq });
const FinishBody = z.object({ code: z.record(z.string(), z.string().max(200_000)).default({}), seq: Seq });

const norm = (s: string) => s.replace(/\r\n?/g, '\n');
const AnswerBody = z.object({ answer: z.union([z.array(z.number().int().min(0).max(25)).max(26), z.string().max(10_000)]) });

interface ExamRow { id: number; show_tests_panel: number; submit_cooldown_s: number }

/**
 * What a student may see of a result. Test inputs/outputs are never sent; per-test verdicts
 * only when the teacher enabled the tests panel; final (hidden-test) results never.
 */
export function studentView(mode: JobMode, result: JobResult, showTestsPanel: boolean): unknown {
  if (mode === 'final') return null;
  if (result.phase !== 'grade') return result;
  const failedHints = [...new Set(result.tests.filter((t) => t.verdict !== 'OK' && t.hint).map((t) => t.hint))];
  return {
    phase: 'grade',
    ok: result.ok,
    passed: result.passed,
    total: result.total,
    hints: failedHints,
    tests: showTestsPanel ? result.tests.map((t, i) => ({ n: i + 1, verdict: t.verdict, hint: t.hint })) : undefined,
  };
}

export async function studentRoutes(app: FastifyInstance) {
  const d = deps(app);
  const db = d.db;
  app.addHook('preHandler', requireRole('student'));

  // Only the app may use the exam: every request needs the session's live connection (the
  // app's websocket, which carries the telemetry). Right after login and while the app
  // reconnects the request waits for it a little. A login that never had one is flagged once.
  const flaggedNoLive = new Set<string>();
  app.addHook('preHandler', async (req) => {
    const p = principal(req);
    if (await d.hub.until(() => d.hub.connected(p.sessionId), d.config.liveWaitMs)) return;
    if (!d.hub.wasConnected(p.sessionId) && !flaggedNoLive.has(p.sessionId)
      && !(await db.one('SELECT 1 FROM telemetry_events WHERE session_id = ? LIMIT 1', [p.sessionId]))) {
      flaggedNoLive.add(p.sessionId);
      await d.hub.flagForStudent(p.accountId, 'no_live_connection', 3, { request: `${req.method} ${req.routeOptions.url}` });
    }
    throw new ApiError(428, 'error.connection.required');
  });

  async function openExam(classId: number): Promise<ExamRow> {
    const e = await db.one<ExamRow>(
      "SELECT id, show_tests_panel, submit_cooldown_s FROM exams WHERE class_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1",
      [classId]);
    if (!e) throw new ApiError(404, 'error.exam.none_open');
    return e;
  }
  /** The open exam, unless this student already ended it. */
  async function activeExam(classId: number, studentId: number): Promise<ExamRow> {
    const e = await openExam(classId);
    if (await db.one('SELECT 1 FROM exam_finishes WHERE exam_id = ? AND student_id = ?', [e.id, studentId])) {
      throw new ApiError(403, 'error.exam.finished');
    }
    return e;
  }
  async function taskIn(examId: number, taskId: number) {
    const t = await db.one<{ id: number; kind: string; language: string | null; choices: unknown; starter_code: string | null }>(
      'SELECT id, kind, language, choices, starter_code FROM tasks WHERE id = ? AND exam_id = ?', [taskId, examId]);
    if (!t) throw new ApiError(404, 'error.task.not_found');
    return t;
  }

  /** Waits until the app's telemetry up to `seq` is stored, so the code in the request is in it. */
  async function telemetryUpTo(p: Principal, seq: number | undefined) {
    if (seq === undefined) throw new ApiError(426, 'error.client.outdated');
    if (!(await d.hub.until(() => d.hub.storedSeq(p.sessionId) >= seq, d.config.liveWaitMs))) {
      throw new ApiError(409, 'error.code.out_of_sync');
    }
  }

  /**
   * What the app recorded for a code task: its current text (snapshots and edits, as for drafts;
   * null if the task was never recorded) and the text its edits alone produce from the starter code.
   */
  async function recorded(studentId: number, examId: number, t: { id: number; starter_code: string | null }) {
    const rows = await db.all<{ type: string; taskId: number | null; data: unknown }>(
      `SELECT type, task_id AS taskId, payload AS data FROM telemetry_events
        WHERE student_id = ? AND exam_id = ? AND task_id = ? AND type IN ('edit', 'snapshot') ORDER BY id`,
      [studentId, examId, t.id]);
    return { text: reconstructDrafts(rows).get(t.id) ?? null, typed: typedText(t.starter_code ?? '', rows) };
  }

  /** Code that was not typed in the app (it only ever arrived in a snapshot or the request): flagged once per task. */
  const flaggedMismatch = new Set<string>();
  async function flagMismatch(examId: number, studentId: number, taskId: number, details: Record<string, unknown>) {
    const key = `${examId}:${studentId}:${taskId}`;
    if (flaggedMismatch.has(key)) return;
    flaggedMismatch.add(key);
    await d.hub.flag(examId, studentId, 'code_mismatch', 3, { taskId, ...details });
  }

  /** Run and submit take only the code the app recorded; anything else is refused. */
  async function requireRecorded(p: Principal, examId: number, t: { id: number; starter_code: string | null }, code: string, seq: number | undefined) {
    await telemetryUpTo(p, seq);
    const r = await recorded(p.accountId, examId, t);
    if (r.text === null || norm(code) !== norm(r.text)) {
      // the app records a snapshot and retries once (it fixes a document that drifted);
      // a request with code the app never had stays refused
      throw new ApiError(409, 'error.code.out_of_sync');
    }
    if (norm(code) !== norm(r.typed)) await flagMismatch(examId, p.accountId, t.id, { sentLength: code.length, typedLength: r.typed.length });
  }

  app.get('/exam', async (req) => {
    const p = principal(req);
    const e = await activeExam(p.classId!, p.accountId);
    const exam = await db.one(
      `SELECT id, title, editor_tier AS editorTier, show_tests_panel AS showTestsPanel, submit_cooldown_s AS submitCooldownS
         FROM exams WHERE id = ?`, [e.id]);
    const tasks = await db.all(
      `SELECT t.id, t.position, t.kind, t.title, t.body, t.points, t.language, t.starter_code AS starterCode, t.input_bounds AS inputBounds, t.choices,
              (SELECT COUNT(*) FROM tests x WHERE x.task_id = t.id AND x.hidden = 0) AS visibleTests
         FROM tasks t WHERE t.exam_id = ? ORDER BY t.position`, [e.id]);
    // restore state after a reconnect / client restart
    const answers = await db.all(
      'SELECT a.task_id AS taskId, a.answer FROM answers a JOIN tasks t ON t.id = a.task_id WHERE a.student_id = ? AND t.exam_id = ?',
      [p.accountId, e.id]);
    const lastCode = await db.all(
      `SELECT s.task_id AS taskId, s.code FROM submissions s JOIN (
          SELECT task_id, MAX(id) AS id FROM submissions WHERE student_id = ? AND mode <> 'final' GROUP BY task_id) m ON m.id = s.id
        JOIN tasks t ON t.id = s.task_id WHERE t.exam_id = ?`, [p.accountId, e.id]);
    return { exam, tasks, answers, lastCode };
  });

  app.post('/tasks/:id/run', async (req, reply) => {
    const p = principal(req);
    const e = await activeExam(p.classId!, p.accountId);
    const t = await taskIn(e.id, Id.parse((req.params as { id: string }).id));
    if (t.kind !== 'code') throw new ApiError(400, 'error.task.not_code');
    const b = RunBody.parse(req.body);
    await requireRecorded(p, e.id, t, b.code, b.seq);
    if (b.interactive && t.language !== 'sql') {
      // a program still running is stopped: Run again = restart
      const lim = await db.one<{ time_limit_ms: number | null; memory_limit_kb: number | null }>(
        'SELECT time_limit_ms, memory_limit_kb FROM tasks WHERE id = ?', [t.id]);
      const id = await d.terminals.start(p.accountId, t.id, t.language as 'python' | 'php' | 'csharp', b.code, {
        timeSec: lim?.time_limit_ms ? lim.time_limit_ms / 1000 : undefined, memKb: lim?.memory_limit_kb ?? undefined,
      });
      return reply.code(202).send({ submissionId: id, interactive: true });
    }
    if (d.jobs.isBusy(p.accountId)) throw new ApiError(429, 'error.runner.busy');
    const id = await d.jobs.enqueue(p.accountId, t.id, 'run', b.code, b.stdin);
    return reply.code(202).send({ submissionId: id });
  });

  /** What the student typed into the console of a running program (usually one line). */
  app.post('/runs/:id/input', async (req) => {
    const p = principal(req);
    const b = InputBody.parse(req.body);
    if (!d.terminals.input(p.accountId, Id.parse((req.params as { id: string }).id), b.data, b.eof)) {
      throw new ApiError(409, 'error.runner.not_running');
    }
    return { ok: true };
  });

  /** The student stops their running program (Ctrl+C or the Stop button). */
  app.post('/runs/:id/stop', async (req) => {
    const p = principal(req);
    d.terminals.stop(p.accountId, Id.parse((req.params as { id: string }).id));
    return { ok: true };
  });

  app.post('/tasks/:id/submit', async (req, reply) => {
    const p = principal(req);
    const e = await activeExam(p.classId!, p.accountId);
    const t = await taskIn(e.id, Id.parse((req.params as { id: string }).id));
    if (t.kind !== 'code') throw new ApiError(400, 'error.task.not_code');
    const b = SubmitBody.parse(req.body);
    await requireRecorded(p, e.id, t, b.code, b.seq);
    const last = await db.one<{ ago: number }>(
      `SELECT TIMESTAMPDIFF(MICROSECOND, created_at, CURRENT_TIMESTAMP(3)) / 1e6 AS ago FROM submissions
        WHERE student_id = ? AND task_id = ? AND mode = 'grade' ORDER BY id DESC LIMIT 1`, [p.accountId, t.id]);
    if (last && Number(last.ago) < e.submit_cooldown_s) {
      throw new ApiError(429, 'error.submit.cooldown', { count: Math.ceil(e.submit_cooldown_s - Number(last.ago)) });
    }
    if (d.jobs.isBusy(p.accountId)) throw new ApiError(429, 'error.runner.busy');
    const id = await d.jobs.enqueue(p.accountId, t.id, 'grade', b.code, null);
    return reply.code(202).send({ submissionId: id });
  });

  app.put('/tasks/:id/answer', async (req) => {
    const p = principal(req);
    const e = await activeExam(p.classId!, p.accountId);
    const t = await taskIn(e.id, Id.parse((req.params as { id: string }).id));
    if (t.kind === 'code') throw new ApiError(400, 'error.task.is_code');
    const b = AnswerBody.parse(req.body);
    if (t.kind === 'choice' && !Array.isArray(b.answer)) throw new ApiError(400, 'error.request.invalid');
    if (t.kind === 'fill' && typeof b.answer !== 'string') throw new ApiError(400, 'error.request.invalid');
    await db.exec(
      'INSERT INTO answers (student_id, task_id, answer) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE answer = VALUES(answer)',
      [p.accountId, t.id, JSON.stringify(b.answer)]);
    return { ok: true };
  });

  /**
   * The student ends the exam from the client. The code they have in the editor is graded now on
   * all tests (like at closing time), the session ends and they cannot log in again while the
   * exam is open, unless the teacher allows it.
   */
  app.post('/finish', async (req) => {
    const p = principal(req);
    const e = await activeExam(p.classId!, p.accountId);
    const b = FinishBody.parse(req.body);
    await telemetryUpTo(p, b.seq);
    const tasks = await db.all<{ id: number; starter_code: string | null }>(
      "SELECT id, starter_code FROM tasks WHERE exam_id = ? AND kind = 'code'", [e.id]);
    await db.exec('INSERT IGNORE INTO exam_finishes (exam_id, student_id) VALUES (?, ?)', [e.id, p.accountId]);
    for (const t of tasks) {
      // graded: the text the app recorded; a task never opened keeps the latest code run or submitted
      const r = await recorded(p.accountId, e.id, t);
      const code = r.text ?? (await db.one<{ code: string }>(
        "SELECT code FROM submissions WHERE student_id = ? AND task_id = ? AND mode IN ('run','grade') ORDER BY id DESC LIMIT 1",
        [p.accountId, t.id]))?.code;
      const sent = b.code[String(t.id)];
      if (r.text !== null && ((sent !== undefined && norm(sent) !== norm(r.text)) || norm(r.text) !== norm(r.typed))) {
        await flagMismatch(e.id, p.accountId, t.id, { sentLength: sent?.length ?? null, typedLength: r.typed.length, atFinish: true });
      }
      if (!code?.trim() || code === (t.starter_code ?? '')) continue;
      await d.jobs.enqueue(p.accountId, t.id, 'final', code, null);
    }
    await d.sessions.revokeAccount('student', p.accountId, 'finished');
    return { ok: true };
  });

  /** Unsaved editor text of every code task, rebuilt from this student's telemetry. */
  app.get('/drafts', async (req) => {
    const p = principal(req);
    const e = await activeExam(p.classId!, p.accountId);
    const rows = await db.all<{ type: string; taskId: number | null; data: unknown }>(
      `SELECT type, task_id AS taskId, payload AS data FROM telemetry_events
        WHERE student_id = ? AND exam_id = ? AND type IN ('edit', 'snapshot') ORDER BY id`, [p.accountId, e.id]);
    return Object.fromEntries(reconstructDrafts(rows));
  });

  /** Polling fallback; results are normally pushed over the websocket. */
  app.get('/submissions/:id', async (req) => {
    const p = principal(req);
    const s = await db.one<{ id: number; mode: JobMode; status: string; result: JobResult | null; show_tests_panel: number }>(
      `SELECT s.id, s.mode, s.status, s.result, e.show_tests_panel FROM submissions s
         JOIN tasks t ON t.id = s.task_id JOIN exams e ON e.id = t.exam_id
        WHERE s.id = ? AND s.student_id = ? AND s.mode <> 'final'`,
      [Id.parse((req.params as { id: string }).id), p.accountId]);
    if (!s) throw new ApiError(404, 'error.submission.not_found');
    return {
      submissionId: s.id,
      status: s.status,
      result: s.result ? studentView(s.mode, s.result, !!s.show_tests_panel) : null,
    };
  });
}
