// Interactive console runs: the student's program runs in isolate with its standard streams
// connected to the console in the app, over the student's websocket:
//   server -> app  { t: 'term', submissionId, taskId, s: 'o' | 'e', d: text }   output as it comes
//   app -> server  POST /student/runs/:id/input { data, eof? }, POST /student/runs/:id/stop
//   the end        the usual { t: 'job', ... } message with a 'run' result (interactive: true)
// Each run is a submission (mode 'run'); its stdin column gets everything the student typed, so
// the teacher sees the whole conversation with the program in the replay.
import type { Db } from '../db/db.ts';
import type { Executor, TerminalIo, CompileFailure, RunResult } from './executor.ts';
import type { SandboxLanguage } from './languages.ts';
import type { JobDone } from './jobs.ts';

/** Most input a student may type into one run. */
const INPUT_LIMIT = 256 * 1024;
/** Output is sent in batches at most this often, ms. */
const BATCH_MS = 30;

interface Running {
  submissionId: number;
  studentId: number;
  taskId: number;
  input: string;
  io: Io;
}

class Io implements TerminalIo {
  cancelled = false;
  control: { write(text: string): void; end(): void; kill(): void } | null = null;
  /** input typed before the program started (while compiling): given to it at start */
  early: string[] = [];
  earlyEof = false;
  private buf: { s: 'o' | 'e'; d: string }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private send: (s: 'o' | 'e', d: string) => void;

  constructor(send: (s: 'o' | 'e', d: string) => void) {
    this.send = send;
  }

  output(stream: 'out' | 'err', text: string): void {
    const s = stream === 'out' ? 'o' : 'e';
    const last = this.buf[this.buf.length - 1];
    if (last && last.s === s) last.d += text;
    else this.buf.push({ s, d: text });
    this.timer ??= setTimeout(() => this.flush(), BATCH_MS);
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const b = this.buf;
    this.buf = [];
    for (const x of b) this.send(x.s, x.d);
  }

  attach(control: { write(text: string): void; end(): void; kill(): void }): void {
    this.control = control;
    for (const t of this.early) control.write(t);
    this.early = [];
    if (this.earlyEof) control.end();
  }
}

export class Terminals {
  private db: Db;
  private executor: Executor;
  private wallSec: number;
  private byStudent = new Map<number, Running>();
  /** output of a running program, to the student's app */
  onOutput: (studentId: number, msg: { submissionId: number; taskId: number; s: 'o' | 'e'; d: string }) => void = () => {};
  /** the run ended: same as a finished job */
  onDone: (d: JobDone) => void = () => {};

  constructor(db: Db, executor: Executor, wallSec: number) {
    this.db = db;
    this.executor = executor;
    this.wallSec = wallSec;
  }

  /** Runs left 'running' by a server restart cannot continue: their program is gone. */
  async sweep(): Promise<void> {
    await this.db.exec(
      `UPDATE submissions SET status = 'error', result = ?, finished_at = CURRENT_TIMESTAMP(3)
        WHERE interactive = 1 AND status IN ('queued','running')`,
      [JSON.stringify({ phase: 'error', key: 'error.runner.restarted' })]);
  }

  isRunning(studentId: number): boolean {
    return this.byStudent.has(studentId);
  }

  /** Start a program; a program of this student that still runs is stopped first. */
  async start(studentId: number, taskId: number, language: SandboxLanguage, code: string,
    limits: { timeSec?: number; memKb?: number }): Promise<number> {
    this.byStudent.get(studentId)?.io.control?.kill();
    const old = this.byStudent.get(studentId);
    if (old) old.io.cancelled = true;
    const r = await this.db.exec(
      "INSERT INTO submissions (student_id, task_id, mode, code, stdin, status, interactive) VALUES (?, ?, 'run', ?, '', 'running', 1)",
      [studentId, taskId, code]);
    const submissionId = r.insertId;
    const io = new Io((s, d) => this.onOutput(studentId, { submissionId, taskId, s, d }));
    const run: Running = { submissionId, studentId, taskId, input: '', io };
    this.byStudent.set(studentId, run);
    void this.executor.runInteractive(language, code, this.wallSec, io, limits)
      .catch((e: unknown): CompileFailure | RunResult | { phase: 'error'; key: string } => {
        console.error(`interactive run ${submissionId} failed`, e);
        return { phase: 'error', key: 'error.runner.internal' };
      })
      .then(async (result) => {
        io.flush();
        if (this.byStudent.get(studentId) === run) this.byStudent.delete(studentId);
        await this.db.exec(
          'UPDATE submissions SET status = ?, result = ?, stdin = ?, finished_at = CURRENT_TIMESTAMP(3) WHERE id = ?',
          [result.phase === 'error' ? 'error' : 'done', JSON.stringify(result), run.input, submissionId],
        ).catch((e) => console.error('cannot store result', submissionId, e));
        this.onDone({ submissionId, studentId, taskId, mode: 'run', result });
      });
    return submissionId;
  }

  private find(studentId: number, submissionId: number): Running | null {
    const r = this.byStudent.get(studentId);
    return r && r.submissionId === submissionId ? r : null;
  }

  /** Text the student typed (a line with its newline, usually). false: the run is over. */
  input(studentId: number, submissionId: number, data: string, eof: boolean): boolean {
    const r = this.find(studentId, submissionId);
    if (!r) return false;
    const room = INPUT_LIMIT - r.input.length;
    const text = data.slice(0, Math.max(0, room));
    r.input += text;
    if (r.io.control) {
      if (text) r.io.control.write(text);
      if (eof) r.io.control.end();
    } else {
      if (text) r.io.early.push(text);
      if (eof) r.io.earlyEof = true;
    }
    return true;
  }

  stop(studentId: number, submissionId: number): boolean {
    const r = this.find(studentId, submissionId);
    if (!r) return false;
    r.io.cancelled = true;
    r.io.control?.kill();
    return true;
  }
}
