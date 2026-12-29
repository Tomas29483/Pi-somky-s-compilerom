// Submission queue. Every job is persisted first, so nothing is lost on a crash/power loss:
// queued/running rows are picked up again at startup.
import type { Db } from '../db/db.ts';
import type { Executor, TestCase, CompileFailure, RunResult, GradeResult, ReferenceResult } from './executor.ts';
import type { SqlRunner, SqlTest, SqlRunResult, SqlGradeResult } from './sql.ts';
import type { Language, SandboxLanguage } from './languages.ts';
import type { CompareMode } from './compare.ts';

export type JobMode = 'run' | 'grade' | 'final';
export type JobResult = CompileFailure | RunResult | GradeResult | SqlRunResult | SqlGradeResult | { phase: 'error'; key: string };

export interface JobDone {
  submissionId: number;
  studentId: number;
  taskId: number;
  mode: JobMode;
  result: JobResult;
}

interface TaskRow {
  id: number;
  language: Language;
  time_limit_ms: number | null;
  memory_limit_kb: number | null;
  sql_template: string | null;
}

interface TestRow {
  id: number;
  hint: string | null;
  input: string | null;
  expected_output: string | null;
  compare_mode: CompareMode;
  setup_sql: string | null;
  reference_sql: string | null;
  check_sql: string | null;
  ordered: number;
}

/** Limits for measuring a reference solution: the largest a task may be given. */
export const REFERENCE_TIME_SEC = 10;
export const REFERENCE_MEM_KB = 1024 * 1024;

class Semaphore {
  private n: number;
  private q: (() => void)[] = [];
  constructor(n: number) { this.n = n; }
  async use<T>(fn: () => Promise<T>): Promise<T> {
    if (this.n > 0) this.n--;
    else await new Promise<void>((r) => this.q.push(r));
    try { return await fn(); } finally {
      const next = this.q.shift();
      if (next) next(); else this.n++;
    }
  }
}

export class JobQueue {
  private db: Db;
  private executor: Executor;
  private sql: SqlRunner;
  private sqlSlots: Semaphore;
  /** one job in flight per student */
  private busy = new Set<number>();
  onDone: (d: JobDone) => void = () => {};

  constructor(db: Db, executor: Executor, sql: SqlRunner, sqlConcurrency: number) {
    this.db = db;
    this.executor = executor;
    this.sql = sql;
    this.sqlSlots = new Semaphore(sqlConcurrency);
  }

  isBusy(studentId: number): boolean {
    return this.busy.has(studentId);
  }

  async enqueue(studentId: number, taskId: number, mode: JobMode, code: string, stdin: string | null): Promise<number> {
    const r = await this.db.exec(
      'INSERT INTO submissions (student_id, task_id, mode, code, stdin) VALUES (?, ?, ?, ?, ?)',
      [studentId, taskId, mode, code, stdin],
    );
    const id = r.insertId;
    this.start(id, studentId, taskId, mode, code, stdin);
    return id;
  }

  /**
   * Run a teacher's reference solution on test inputs, with generous limits so the real time and
   * memory it needs are measured (the teacher sets the task's limits from them). Not stored.
   */
  reference(language: SandboxLanguage, code: string, inputs: string[]): Promise<CompileFailure | ReferenceResult> {
    return this.executor.reference(language, code, inputs, { timeSec: REFERENCE_TIME_SEC, memKb: REFERENCE_MEM_KB });
  }

  /** Re-run jobs that were queued or running when the server stopped. */
  async recover(): Promise<number> {
    const rows = await this.db.all<{ id: number; student_id: number; task_id: number; mode: JobMode; code: string; stdin: string | null }>(
      "SELECT id, student_id, task_id, mode, code, stdin FROM submissions WHERE status IN ('queued','running') AND interactive = 0 ORDER BY id",
    );
    for (const r of rows) this.start(r.id, r.student_id, r.task_id, r.mode, r.code, r.stdin);
    return rows.length;
  }

  private start(id: number, studentId: number, taskId: number, mode: JobMode, code: string, stdin: string | null): void {
    if (mode !== 'final') this.busy.add(studentId);
    void this.process(id, taskId, mode, code, stdin)
      .catch((e: unknown): JobResult => {
        console.error(`submission ${id} failed`, e);
        return { phase: 'error', key: 'error.runner.internal' };
      })
      .then(async (result) => {
        const status = result.phase === 'error' ? 'error' : 'done';
        await this.db.exec(
          'UPDATE submissions SET status = ?, result = ?, finished_at = CURRENT_TIMESTAMP(3) WHERE id = ?',
          [status, JSON.stringify(result), id],
        ).catch((e) => console.error('cannot store result', id, e));
        if (mode !== 'final') this.busy.delete(studentId);
        this.onDone({ submissionId: id, studentId, taskId, mode, result });
      });
  }

  private async process(id: number, taskId: number, mode: JobMode, code: string, stdin: string | null): Promise<JobResult> {
    const task = await this.db.one<TaskRow>(
      'SELECT id, language, time_limit_ms, memory_limit_kb, sql_template FROM tasks WHERE id = ?', [taskId],
    );
    if (!task?.language) return { phase: 'error', key: 'error.task.not_code' };
    await this.db.exec("UPDATE submissions SET status = 'running' WHERE id = ?", [id]);

    // 'grade' uses visible tests; 'final' (after the exam) uses all tests, hidden included
    const tests = mode === 'run' ? [] : await this.db.all<TestRow>(
      `SELECT id, hint, input, expected_output, compare_mode, setup_sql, reference_sql, check_sql, ordered
         FROM tests WHERE task_id = ? ${mode === 'grade' ? 'AND hidden = 0' : ''} ORDER BY position, id`,
      [taskId],
    );

    if (task.language === 'sql') {
      const tpl = task.sql_template ?? '';
      return this.sqlSlots.use<JobResult>(() => {
        if (mode === 'run') return this.sql.run(tpl, code);
        const st: SqlTest[] = tests.map((t) => ({
          id: t.id, setupSql: t.setup_sql, referenceSql: t.reference_sql ?? '', checkSql: t.check_sql,
          ordered: !!t.ordered, hint: t.hint,
        }));
        return this.sql.grade(tpl, code, st);
      });
    }

    const o = {
      timeSec: task.time_limit_ms ? task.time_limit_ms / 1000 : undefined,
      memKb: task.memory_limit_kb ?? undefined,
    };
    if (mode === 'run') return this.executor.run(task.language, code, stdin ?? '', o);
    const tc: TestCase[] = tests.map((t) => ({
      id: t.id, input: t.input ?? '', expected: t.expected_output ?? '', compare: t.compare_mode, hint: t.hint,
    }));
    return this.executor.grade(task.language, code, tc, o);
  }
}
