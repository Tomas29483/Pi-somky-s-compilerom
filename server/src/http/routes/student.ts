import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, deps, principal, requireRole } from '../app.ts';
import type { JobMode, JobResult } from '../../runner/jobs.ts';
import { reconstructDrafts } from '../../../../shared/src/telemetry.ts';

const Id = z.coerce.number().int().positive();
const RunBody = z.object({ code: z.string().max(200_000), stdin: z.string().max(1_000_000).default('') });
const SubmitBody = z.object({ code: z.string().max(200_000) });
const FinishBody = z.object({ code: z.record(z.string(), z.string().max(200_000)).default({}) });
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
    const t = await db.one<{ id: number; kind: string; language: string | null; choices: unknown }>(
      'SELECT id, kind, language, choices FROM tasks WHERE id = ? AND exam_id = ?', [taskId, examId]);
    if (!t) throw new ApiError(404, 'error.task.not_found');
    return t;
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
    if (d.jobs.isBusy(p.accountId)) throw new ApiError(429, 'error.runner.busy');
    const id = await d.jobs.enqueue(p.accountId, t.id, 'run', b.code, b.stdin);
    return reply.code(202).send({ submissionId: id });
  });

  app.post('/tasks/:id/submit', async (req, reply) => {
    const p = principal(req);
    const e = await activeExam(p.classId!, p.accountId);
    const t = await taskIn(e.id, Id.parse((req.params as { id: string }).id));
    if (t.kind !== 'code') throw new ApiError(400, 'error.task.not_code');
    const b = SubmitBody.parse(req.body);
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
    const tasks = await db.all<{ id: number; starter_code: string | null }>(
      "SELECT id, starter_code FROM tasks WHERE exam_id = ? AND kind = 'code'", [e.id]);
    await db.exec('INSERT IGNORE INTO exam_finishes (exam_id, student_id) VALUES (?, ?)', [e.id, p.accountId]);
    for (const t of tasks) {
      let code: string | undefined = b.code[String(t.id)];
      // nothing in the editor (e.g. an old client): the latest code the student ran or submitted
      code ??= (await db.one<{ code: string }>(
        "SELECT code FROM submissions WHERE student_id = ? AND task_id = ? AND mode IN ('run','grade') ORDER BY id DESC LIMIT 1",
        [p.accountId, t.id]))?.code;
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
