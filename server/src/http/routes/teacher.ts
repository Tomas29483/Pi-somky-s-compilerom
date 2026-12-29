import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, deps, principal, requireRole } from '../app.ts';
import type { PoolConnection } from 'mysql2/promise';
import { generatePassword, hashPassword } from '../../auth/password.ts';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { ExamBody, TaskBody, validateTasks } from '../schemas.ts';
import { addQuestions, parseQuestions } from '../../library.ts';
import { fetchEdupageClasses } from '../../edupage.ts';

const gzipP = promisify(gzip);

const Id = z.coerce.number().int().positive();

const ClassBody = z.object({ name: z.string().trim().min(1).max(128) });
const StudentsBody = z.object({
  students: z.array(z.object({ displayName: z.string().trim().min(1).max(128), username: z.string().trim().min(1).max(64).optional() })).min(1).max(200),
});
/** Classes with student names, e.g. from EduPage: a class with the same name gets the missing students. */
const ImportClassesBody = z.object({
  classes: z.array(z.object({
    name: z.string().trim().min(1).max(128),
    students: z.array(z.string().trim().min(1).max(128)).max(200),
  })).min(1).max(100),
});
const EdupageBody = z.object({
  school: z.string().trim().min(1).max(200),
  username: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(500),
});
const TelemetryQuery = z.object({ after: z.coerce.number().int().nonnegative().default(0) });

const ReferenceBody = z.object({
  language: z.enum(['python', 'php', 'csharp']),
  code: z.string().min(1).max(200_000),
  inputs: z.array(z.string().max(4_000_000)).min(1).max(200),
});

/** "Ján Novák" -> "jan.novak" */
function slug(name: string): string {
  return name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 48) || 'student';
}

export async function teacherRoutes(app: FastifyInstance) {
  const d = deps(app);
  const db = d.db;
  app.addHook('preHandler', requireRole('teacher'));

  /** Classes are shared by all teachers (AGENTS.md "Classes and accounts"); exams are each teacher's own. */
  async function classExists(classId: number) {
    const c = await db.one('SELECT id FROM classes WHERE id = ?', [classId]);
    if (!c) throw new ApiError(404, 'error.class.not_found');
  }
  async function ownExam(teacherId: number, examId: number) {
    const e = await db.one<{ id: number; status: string; class_id: number }>(
      'SELECT id, status, class_id FROM exams WHERE id = ? AND teacher_id = ?',
      [examId, teacherId],
    );
    if (!e) throw new ApiError(404, 'error.exam.not_found');
    return e;
  }

  // ---- classes ---------------------------------------------------------------
  app.get('/classes', async () =>
    db.all(
      `SELECT c.id, c.name, c.created_at AS createdAt, t.display_name AS createdBy,
              (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS studentCount
         FROM classes c JOIN teachers t ON t.id = c.teacher_id ORDER BY c.name`));

  app.post('/classes', async (req) => {
    const b = ClassBody.parse(req.body);
    if (await db.one('SELECT id FROM classes WHERE name = ?', [b.name])) throw new ApiError(409, 'error.class.exists', { name: b.name });
    const r = await db.exec('INSERT INTO classes (teacher_id, name) VALUES (?, ?)', [principal(req).accountId, b.name]);
    return { id: r.insertId };
  });

  /** New accounts in a class: unique usernames from the names, passwords returned once for printing. */
  async function createStudents(classId: number, students: { displayName: string; username?: string }[]) {
    const created: { id: number; username: string; displayName: string; password: string; className?: string }[] = [];
    for (const s of students) {
      const base = s.username ? slug(s.username) : slug(s.displayName);
      let username = base;
      for (let n = 2; await db.one('SELECT id FROM students WHERE username = ?', [username]); n++) username = `${base}${n}`;
      const password = generatePassword();
      const r = await db.exec('INSERT INTO students (class_id, username, password_hash, display_name) VALUES (?, ?, ?, ?)',
        [classId, username, await hashPassword(password), s.displayName]);
      created.push({ id: r.insertId, username, displayName: s.displayName, password });
    }
    return created;
  }

  /**
   * Create classes with their students in one go (EduPage import). A class whose name exists
   * already gets only the students it does not have yet (same name), so importing twice is safe.
   */
  app.post('/classes/import', async (req) => {
    const b = ImportClassesBody.parse(req.body);
    const out: { classId: number; name: string; created: boolean; skipped: number; students: Awaited<ReturnType<typeof createStudents>> }[] = [];
    for (const c of b.classes) {
      const existing = await db.one<{ id: number }>('SELECT id FROM classes WHERE name = ?', [c.name]);
      const classId = existing?.id ?? (await db.exec('INSERT INTO classes (teacher_id, name) VALUES (?, ?)', [principal(req).accountId, c.name])).insertId;
      const have = new Set((await db.all<{ n: string }>('SELECT display_name AS n FROM students WHERE class_id = ?', [classId])).map((r) => r.n.toLowerCase()));
      const names = [...new Set(c.students)].filter((n) => !have.has(n.toLowerCase()));
      const students = (await createStudents(classId, names.map((displayName) => ({ displayName })))).map((s) => ({ ...s, className: c.name }));
      out.push({ classId, name: c.name, created: !existing, skipped: c.students.length - names.length, students });
    }
    return { classes: out };
  });

  /**
   * Classes and students of the teacher's school from EduPage, for the import above. The
   * EduPage password is used for this one login only and is never stored or logged.
   */
  const edupageBusy = new Set<number>();
  app.post('/edupage/classes', async (req) => {
    const b = EdupageBody.parse(req.body);
    const me = principal(req).accountId;
    if (edupageBusy.has(me)) throw new ApiError(429, 'error.edupage.busy');
    edupageBusy.add(me);
    try {
      return await fetchEdupageClasses(b.school, b.username, b.password);
    } finally {
      edupageBusy.delete(me);
    }
  });

  app.get('/classes/:id/students', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    await classExists(id);
    return db.all(
      `SELECT s.id, s.username, s.display_name AS displayName, s.disabled,
              (SELECT MAX(last_seen) FROM sessions x WHERE x.account_type='student' AND x.account_id=s.id AND x.revoked_at IS NULL) AS lastSeen
         FROM students s WHERE s.class_id = ? ORDER BY s.display_name`, [id]);
  });

  /** Create accounts; returns the plaintext passwords once, for printing. */
  app.post('/classes/:id/students', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    await classExists(id);
    const b = StudentsBody.parse(req.body);
    return { students: await createStudents(id, b.students) };
  });

  app.post('/students/:id/reset-password', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    const s = await db.one<{ class_id: number }>('SELECT class_id FROM students WHERE id = ?', [id]);
    if (!s) throw new ApiError(404, 'error.student.not_found');
    await classExists(s.class_id);
    const password = generatePassword();
    await db.exec('UPDATE students SET password_hash = ? WHERE id = ?', [await hashPassword(password), id]);
    await d.sessions.revokeAccount('student', id, 'password_reset');
    return { password };
  });

  /** Force-logout a student (e.g. the teacher lets them log in on another laptop). */
  app.post('/students/:id/logout', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    const s = await db.one<{ class_id: number }>('SELECT class_id FROM students WHERE id = ?', [id]);
    if (!s) throw new ApiError(404, 'error.student.not_found');
    await classExists(s.class_id);
    await d.sessions.revokeAccount('student', id, 'teacher');
    return { ok: true };
  });

  // ---- exams -----------------------------------------------------------------
  app.get('/exams', async (req) =>
    db.all(
      `SELECT e.id, e.title, e.status, e.class_id AS classId, c.name AS className, e.opened_at AS openedAt, e.closed_at AS closedAt,
              e.created_at AS createdAt, (SELECT COUNT(*) FROM tasks t WHERE t.exam_id = e.id) AS taskCount
         FROM exams e JOIN classes c ON c.id = e.class_id WHERE e.teacher_id = ? ORDER BY e.created_at DESC`,
      [principal(req).accountId]));

  async function insertTasks(c: PoolConnection, examId: number, tasks: z.infer<typeof TaskBody>[]) {
    for (const [i, t] of tasks.entries()) {
      const [tr] = await c.query(
        `INSERT INTO tasks (exam_id, position, kind, title, body, points, language, starter_code, reference_solution, input_bounds,
                            time_limit_ms, memory_limit_kb, sql_template, choices, correct)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [examId, i, t.kind, t.title, t.body, t.points, t.kind === 'code' ? t.language : null, t.starterCode,
          t.kind === 'code' ? t.referenceSolution : null,
          t.kind === 'code' && t.language !== 'sql' && t.inputBounds?.length ? JSON.stringify(t.inputBounds) : null, t.timeLimitMs,
          t.memoryLimitKb, t.sqlTemplate, t.choices ? JSON.stringify(t.choices) : null, t.correct ? JSON.stringify(t.correct) : null]);
      const tid = (tr as { insertId: number }).insertId;
      for (const [j, x] of t.tests.entries()) {
        await c.query(
          `INSERT INTO tests (task_id, position, hidden, hint, input, expected_output, compare_mode, setup_sql,
                              reference_sql, check_sql, ordered) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [tid, j, x.hidden, x.hint, x.input, x.expectedOutput, x.compareMode, x.setupSql, x.referenceSql, x.checkSql, x.ordered]);
      }
    }
  }

  /** Create an exam with all its tasks and tests in one request (editor UI or JSON import). */
  app.post('/exams', async (req) => {
    const b = ExamBody.parse(req.body);
    await classExists(b.classId);
    validateTasks(b.tasks);
    const examId = await db.tx(async (c) => {
      const [er] = await c.query(
        'INSERT INTO exams (class_id, teacher_id, title, editor_tier, show_tests_panel, submit_cooldown_s) VALUES (?, ?, ?, ?, ?, ?)',
        [b.classId, principal(req).accountId, b.title, b.editorTier, b.showTestsPanel, b.submitCooldownS]);
      const eid = (er as { insertId: number }).insertId;
      await insertTasks(c, eid, b.tasks);
      return eid;
    });
    return { id: examId };
  });

  /** Replace an exam's settings and tasks. Only while it is a draft (students have not seen it). */
  app.put('/exams/:id', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    const e = await ownExam(principal(req).accountId, id);
    if (e.status !== 'draft') throw new ApiError(409, 'error.exam.not_draft');
    const b = ExamBody.parse(req.body);
    await classExists(b.classId);
    validateTasks(b.tasks);
    await db.tx(async (c) => {
      await c.query('UPDATE exams SET class_id = ?, title = ?, editor_tier = ?, show_tests_panel = ?, submit_cooldown_s = ? WHERE id = ?',
        [b.classId, b.title, b.editorTier, b.showTestsPanel, b.submitCooldownS, id]);
      await c.query('DELETE FROM tasks WHERE exam_id = ?', [id]);
      await insertTasks(c, id, b.tasks);
    });
    return { id };
  });

  /** Duplicate an exam as a new draft (e.g. for another class or next year). */
  app.post('/exams/:id/copy', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    await ownExam(principal(req).accountId, id);
    const ex = await loadExam(id);
    const newId = await db.tx(async (c) => {
      const [er] = await c.query(
        'INSERT INTO exams (class_id, teacher_id, title, editor_tier, show_tests_panel, submit_cooldown_s) VALUES (?, ?, ?, ?, ?, ?)',
        [ex.classId, principal(req).accountId, ex.title, ex.editorTier, ex.showTestsPanel, ex.submitCooldownS]);
      const eid = (er as { insertId: number }).insertId;
      await insertTasks(c, eid, TaskBody.array().parse(ex.tasks));
      return eid;
    });
    return { id: newId };
  });

  app.delete('/exams/:id', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    const e = await ownExam(principal(req).accountId, id);
    if (e.status === 'open') throw new ApiError(409, 'error.exam.is_open');
    await db.exec('DELETE FROM telemetry_events WHERE exam_id = ?', [id]);
    await db.exec('DELETE FROM flags WHERE exam_id = ?', [id]);
    await db.exec('DELETE FROM exams WHERE id = ?', [id]);
    return { ok: true };
  });

  /** Exam in the same shape the editor sends (ExamBody), plus ids and status. */
  async function loadExam(id: number) {
    const e = await db.one<Record<string, any>>('SELECT * FROM exams WHERE id = ?', [id]);
    if (!e) throw new ApiError(404, 'error.exam.not_found');
    const tasks = await db.all<Record<string, any>>('SELECT * FROM tasks WHERE exam_id = ? ORDER BY position', [id]);
    const tests = await db.all<Record<string, any>>(
      'SELECT t.* FROM tests t JOIN tasks k ON k.id = t.task_id WHERE k.exam_id = ? ORDER BY t.task_id, t.position', [id]);
    return {
      id: e.id, classId: e.class_id, title: e.title, status: e.status, editorTier: e.editor_tier,
      showTestsPanel: !!e.show_tests_panel, submitCooldownS: e.submit_cooldown_s, openedAt: e.opened_at, closedAt: e.closed_at,
      tasks: tasks.map((t) => ({
        id: t.id, kind: t.kind, title: t.title, body: t.body, points: Number(t.points), language: t.language,
        starterCode: t.starter_code, referenceSolution: t.reference_solution, inputBounds: t.input_bounds ?? null, timeLimitMs: t.time_limit_ms, memoryLimitKb: t.memory_limit_kb, sqlTemplate: t.sql_template,
        choices: t.choices, correct: t.correct,
        tests: tests.filter((x) => x.task_id === t.id).map((x) => ({
          id: x.id, hidden: !!x.hidden, hint: x.hint, input: x.input, expectedOutput: x.expected_output,
          compareMode: x.compare_mode, setupSql: x.setup_sql, referenceSql: x.reference_sql, checkSql: x.check_sql, ordered: !!x.ordered,
        })),
      })),
    };
  }

  app.get('/exams/:id', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    await ownExam(principal(req).accountId, id);
    return loadExam(id);
  });

  /** Live view: every student of the class with connection state, per-task progress and flag summary. */
  app.get('/exams/:id/overview', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    const e = await ownExam(principal(req).accountId, id);
    const students = await db.all<{ id: number; username: string; displayName: string }>(
      'SELECT id, username, display_name AS displayName FROM students WHERE class_id = ? ORDER BY display_name', [e.class_id]);
    const subs = await db.all<{ student_id: number; task_id: number; mode: string; status: string; result: any; created_at: string }>(
      `SELECT s.student_id, s.task_id, s.mode, s.status, s.result, s.created_at FROM submissions s
         JOIN tasks t ON t.id = s.task_id WHERE t.exam_id = ? ORDER BY s.id`, [id]);
    const flags = await db.all<{ student_id: number; n: number; maxSev: number; score: number }>(
      `SELECT student_id, COUNT(*) AS n, MAX(severity) AS maxSev, SUM(severity) AS score
         FROM flags WHERE exam_id = ? GROUP BY student_id`, [id]);
    const answers = await db.all<{ student_id: number; task_id: number }>(
      'SELECT a.student_id, a.task_id FROM answers a JOIN tasks t ON t.id = a.task_id WHERE t.exam_id = ?', [id]);
    const lastSeen = await db.all<{ account_id: number; last_seen: string }>(
      "SELECT account_id, MAX(last_seen) AS last_seen FROM sessions WHERE account_type = 'student' GROUP BY account_id");
    const finishes = await db.all<{ student_id: number; finished_at: string }>(
      'SELECT student_id, finished_at FROM exam_finishes WHERE exam_id = ?', [id]);
    const online = d.hub.online();
    return students.map((s) => {
      const mine = subs.filter((x) => x.student_id === s.id);
      const tasks: Record<number, { runs: number; grades: number; best: number | null; total: number | null; last: string | null; final: { passed: number; total: number } | null; answered?: boolean }> = {};
      for (const x of mine) {
        const t = (tasks[x.task_id] ??= { runs: 0, grades: 0, best: null, total: null, last: null, final: null });
        if (x.mode === 'run') t.runs++;
        if (x.mode === 'grade') {
          t.grades++;
          t.last = x.created_at;
          if (x.result?.phase === 'grade') {
            t.best = Math.max(t.best ?? 0, x.result.passed);
            t.total = x.result.total;
          } else if (x.result?.phase === 'compile') t.best ??= 0;
        }
        if (x.mode === 'final' && x.result?.phase === 'grade') t.final = { passed: x.result.passed, total: x.result.total };
      }
      for (const a of answers.filter((x) => x.student_id === s.id)) (tasks[a.task_id] ??= { runs: 0, grades: 0, best: null, total: null, last: null, final: null }).answered = true;
      const f = flags.find((x) => x.student_id === s.id);
      return {
        ...s,
        online: online.has(s.id),
        lastActivity: online.get(s.id) ?? null,
        lastSeen: lastSeen.find((x) => x.account_id === s.id)?.last_seen ?? null,
        finishedAt: finishes.find((x) => x.student_id === s.id)?.finished_at ?? null,
        flags: { count: Number(f?.n ?? 0), maxSeverity: Number(f?.maxSev ?? 0), score: Number(f?.score ?? 0) },
        tasks,
      };
    });
  });

  /** Grades: code tasks from the final (hidden + visible tests) run, choice/fill tasks auto-checked. */
  app.get('/exams/:id/results', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    const e = await ownExam(principal(req).accountId, id);
    const ex = await loadExam(id);
    const students = await db.all<{ id: number; displayName: string; username: string }>(
      'SELECT id, display_name AS displayName, username FROM students WHERE class_id = ? ORDER BY display_name', [e.class_id]);
    const finals = await db.all<{ student_id: number; task_id: number; status: string; result: any }>(
      `SELECT s.student_id, s.task_id, s.status, s.result FROM submissions s JOIN (
          SELECT student_id, task_id, MAX(id) AS id FROM submissions WHERE mode = 'final' GROUP BY student_id, task_id) m ON m.id = s.id
        JOIN tasks t ON t.id = s.task_id WHERE t.exam_id = ?`, [id]);
    const answers = await db.all<{ student_id: number; task_id: number; answer: any }>(
      'SELECT a.student_id, a.task_id, a.answer FROM answers a JOIN tasks t ON t.id = a.task_id WHERE t.exam_id = ?', [id]);
    const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const rows = students.map((s) => {
      let total = 0;
      const perTask = ex.tasks.map((t) => {
        let score = 0;
        let detail: unknown = null;
        if (t.kind === 'code') {
          const f = finals.find((x) => x.student_id === s.id && x.task_id === t.id);
          if (f?.result?.phase === 'grade' && f.result.total > 0) score = (t.points * f.result.passed) / f.result.total;
          detail = f ? (f.status !== 'done' ? { pending: true } : f.result?.phase === 'grade' ? { passed: f.result.passed, total: f.result.total } : { phase: f.result?.phase }) : null;
        } else {
          const a = answers.find((x) => x.student_id === s.id && x.task_id === t.id)?.answer;
          const correct = (t.correct ?? []) as unknown[];
          const ok = t.kind === 'choice'
            ? Array.isArray(a) && [...a].sort().join(',') === [...correct].map(Number).sort().join(',')
            : a !== undefined && correct.some((c) => norm(c) === norm(a));
          if (ok) score = t.points;
          detail = { answer: a ?? null, ok };
        }
        total += score;
        return { taskId: t.id, score: Math.round(score * 100) / 100, detail };
      });
      return { student: s, total: Math.round(total * 100) / 100, tasks: perTask };
    });
    return { maxPoints: ex.tasks.reduce((a, t) => a + t.points, 0), tasks: ex.tasks.map((t) => ({ id: t.id, title: t.title, points: t.points, kind: t.kind })), rows };
  });

  /** All submissions (with code) of one student, for review next to the replay. */
  app.get('/exams/:id/students/:sid/submissions', async (req) => {
    const p = req.params as { id: string; sid: string };
    const id = Id.parse(p.id);
    await ownExam(principal(req).accountId, id);
    return db.all(
      `SELECT s.id, s.task_id AS taskId, s.mode, s.status, s.code, s.stdin, s.result, s.created_at AS createdAt
         FROM submissions s JOIN tasks t ON t.id = s.task_id WHERE t.exam_id = ? AND s.student_id = ? ORDER BY s.id`,
      [id, Id.parse(p.sid)]);
  });

  app.post('/exams/:id/open', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    const e = await ownExam(principal(req).accountId, id);
    const other = await db.one("SELECT id FROM exams WHERE class_id = ? AND status = 'open' AND id <> ?", [e.class_id, id]);
    if (other) throw new ApiError(409, 'error.exam.other_open');
    await db.exec("UPDATE exams SET status = 'open', opened_at = COALESCE(opened_at, CURRENT_TIMESTAMP(3)) WHERE id = ?", [id]);
    return { ok: true };
  });

  /** Close the exam and grade the latest submission of every student on the hidden + visible tests. */
  app.post('/exams/:id/close', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    await ownExam(principal(req).accountId, id);
    await db.exec("UPDATE exams SET status = 'closed', closed_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [id]);
    const latest = await db.all<{ student_id: number; task_id: number; code: string }>(
      `SELECT s.student_id, s.task_id, s.code FROM submissions s
         JOIN (SELECT student_id, task_id, MAX(id) AS id FROM submissions
                WHERE mode IN ('run','grade') AND task_id IN (SELECT id FROM tasks WHERE exam_id = ?)
                  AND student_id NOT IN (SELECT student_id FROM exam_finishes WHERE exam_id = ?)
                GROUP BY student_id, task_id) m ON m.id = s.id`, [id, id]);
    for (const l of latest) await d.jobs.enqueue(l.student_id, l.task_id, 'final', l.code, null);
    return { ok: true, finalJobs: latest.length };
  });

  /** Let a student who ended the exam log in again (e.g. they quit by mistake). */
  app.post('/exams/:id/students/:sid/unfinish', async (req) => {
    const p = req.params as { id: string; sid: string };
    const id = Id.parse(p.id);
    await ownExam(principal(req).accountId, id);
    await db.exec('DELETE FROM exam_finishes WHERE exam_id = ? AND student_id = ?', [id, Id.parse(p.sid)]);
    return { ok: true };
  });

  /**
   * Run the teacher's reference solution on test inputs: the outputs become expected outputs,
   * time and memory per input help to set the task's limits.
   */
  app.post('/reference-run', async (req) => {
    const b = ReferenceBody.parse(req.body);
    return d.jobs.reference(b.language, b.code, b.inputs);
  });

  app.get('/exams/:id/flags', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    await ownExam(principal(req).accountId, id);
    return db.all(
      `SELECT f.id, f.student_id AS studentId, s.display_name AS displayName, f.type, f.severity, f.details, f.at
         FROM flags f JOIN students s ON s.id = f.student_id WHERE f.exam_id = ? ORDER BY f.at`, [id]);
  });

  app.get('/exams/:id/submissions', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    await ownExam(principal(req).accountId, id);
    return db.all(
      `SELECT s.id, s.student_id AS studentId, s.task_id AS taskId, s.mode, s.status, s.result, s.created_at AS createdAt
         FROM submissions s JOIN tasks t ON t.id = s.task_id WHERE t.exam_id = ? ORDER BY s.id`, [id]);
  });

  /**
   * Telemetry for the replay tool, downloaded in one piece when the teacher opens a student:
   * compact rows [id, seq, type, taskId, clientTs, payload], gzipped (a whole exam of edits is
   * several MB of JSON otherwise). `after` = the last id the browser has: while the exam runs
   * the replay fetches only what is new instead of everything again.
   */
  app.get('/exams/:id/students/:sid/telemetry', async (req, reply) => {
    const p = req.params as { id: string; sid: string };
    const id = Id.parse(p.id);
    const sid = Id.parse(p.sid);
    const { after } = TelemetryQuery.parse(req.query);
    const e = await ownExam(principal(req).accountId, id);
    const rows = await db.all<{ id: number; seq: number; type: string; taskId: number | null; clientTs: number; payload: string }>(
      `SELECT id, seq, type, task_id AS taskId, client_ts AS clientTs, CAST(payload AS CHAR) AS payload
         FROM telemetry_events WHERE exam_id = ? AND student_id = ? AND id > ? ORDER BY id`, [id, sid, after]);
    let last = after;
    const parts: string[] = [];
    for (const r of rows) {
      last = Math.max(last, Number(r.id));
      parts.push(`[${r.id},${r.seq},${JSON.stringify(r.type)},${r.taskId ?? 'null'},${Number(r.clientTs)},${r.payload || 'null'}]`);
    }
    const json = `{"last":${last},"complete":${e.status === 'closed'},"events":[${parts.join(',')}]}`;
    reply.header('content-type', 'application/json; charset=utf-8').header('vary', 'accept-encoding');
    if (json.length > 2048 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      return reply.header('content-encoding', 'gzip').send(await gzipP(json, { level: 6 }));
    }
    return reply.send(json);
  });

  // ---- question library (shared by all teachers) ----------------------------------
  app.get('/library', async (req) => {
    const me = principal(req).accountId;
    const rows = await db.all<Record<string, any>>(
      `SELECT q.id, q.source, q.kind, q.language, q.title, q.topic, q.tags, q.task, q.created_by AS createdById,
              t.display_name AS createdBy, q.created_at AS createdAt
         FROM library_questions q LEFT JOIN teachers t ON t.id = q.created_by ORDER BY q.topic IS NULL, q.topic, q.title`);
    return rows.map((r) => ({ ...r, tags: r.tags ?? [], mine: r.source === null && r.createdById === me }));
  });

  /** Save one task (from the exam editor) to the library. */
  app.post('/library', async (req) => {
    const qs = parseQuestions(req.body);
    return { ids: await addQuestions(db, qs, principal(req).accountId) };
  });

  /** Import a library file (question-library/AGENTS.md format). */
  app.post('/library/import', async (req) => {
    const qs = parseQuestions(req.body);
    return { ids: await addQuestions(db, qs, principal(req).accountId) };
  });

  /** Teachers delete their own questions; the repository's files are changed in the repository. */
  app.delete('/library/:id', async (req) => {
    const id = Id.parse((req.params as { id: string }).id);
    const q = await db.one<{ created_by: number | null; source: string | null }>('SELECT created_by, source FROM library_questions WHERE id = ?', [id]);
    if (!q) throw new ApiError(404, 'error.library.not_found');
    if (q.source !== null || q.created_by !== principal(req).accountId) throw new ApiError(403, 'error.library.not_own');
    await db.exec('DELETE FROM library_questions WHERE id = ?', [id]);
    return { ok: true };
  });
}
