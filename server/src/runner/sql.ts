// SQL submissions run on the local MySQL server, not in isolate. Each run gets a throwaway
// database restored from the task template and its own MySQL user with grants only there.
import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import type { Pool, Connection, FieldPacket, QueryError } from 'mysql2/promise';
import type { Verdict, CompileFailure } from './executor.ts';

const ER_PARSE_ERROR = 1064;

const MAX_ROWS = 500;

export interface SqlTest {
  id: number;
  /** extra data for this test, run after the template (as admin) */
  setupSql: string | null;
  /** teacher's reference solution */
  referenceSql: string;
  /** optional query run after the solution (for INSERT/UPDATE/DDL tasks); compared instead of the last result */
  checkSql: string | null;
  /** whether row order matters */
  ordered: boolean;
  hint: string | null;
}

export interface ResultSet {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
}

export interface SqlRunResult {
  phase: 'run';
  ok: boolean;
  verdict: Verdict;
  /** result sets of each statement that returned rows */
  results: ResultSet[];
  /** "ERROR 1064 (42000): ..." like the mysql client prints it */
  error: string | null;
  timeSec: number;
}

export interface SqlGradeResult {
  phase: 'grade';
  ok: boolean;
  passed: number;
  total: number;
  tests: { id: number; verdict: Verdict; hint: string | null; timeSec: number }[];
}

export interface SqlRunnerConfig {
  socketPath: string;
  user: string;
  password: string;
  timeoutMs: number;
}

const STUDENT_GRANTS =
  'SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, CREATE VIEW, SHOW VIEW, CREATE TEMPORARY TABLES';

function fmtError(e: unknown): string {
  const q = e as QueryError;
  if (q && typeof q.errno === 'number') return `ERROR ${q.errno} (${q.sqlState}): ${(q as QueryError & { sqlMessage?: string }).sqlMessage ?? q.message}`;
  return String((e as Error)?.message ?? e);
}

function cell(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().replace('T', ' ').replace(/\.000Z$/, '').replace('Z', '');
  if (Buffer.isBuffer(v)) return v.toString('hex');
  return String(v);
}

/** Normalise mysql2's multi-statement results into a list of result sets. */
function toResultSets(rows: unknown, fields: unknown): ResultSet[] {
  const out: ResultSet[] = [];
  const add = (r: unknown, f: FieldPacket[] | undefined) => {
    if (!Array.isArray(r) || !f) return; // OkPacket (INSERT/UPDATE/...)
    const columns = f.map((x) => x.name);
    const all = r as unknown[][];
    out.push({ columns, rows: all.slice(0, MAX_ROWS).map((row) => row.map(cell)), truncated: all.length > MAX_ROWS });
  };
  // multipleStatements: rows is an array of per-statement results, fields an array of field lists
  if (Array.isArray(fields) && fields.length && (Array.isArray(fields[0]) || fields[0] === undefined)) {
    (rows as unknown[]).forEach((r, i) => add(r, (fields as (FieldPacket[] | undefined)[])[i]));
  } else {
    add(rows, fields as FieldPacket[] | undefined);
  }
  return out;
}

function sameResult(a: ResultSet | undefined, b: ResultSet | undefined, ordered: boolean): boolean {
  if (!a || !b) return a === b;
  if (a.columns.length !== b.columns.length) return false;
  const key = (r: (string | null)[]) => JSON.stringify(r);
  const ra = a.rows.map(key);
  const rb = b.rows.map(key);
  if (!ordered) { ra.sort(); rb.sort(); }
  return ra.length === rb.length && ra.every((x, i) => x === rb[i]);
}

export class SqlRunner {
  readonly cfg: SqlRunnerConfig;
  private admin: Pool;

  constructor(cfg: SqlRunnerConfig) {
    this.cfg = cfg;
    this.admin = mysql.createPool({
      socketPath: cfg.socketPath, user: cfg.user, password: cfg.password,
      multipleStatements: true, connectionLimit: 4, dateStrings: true,
    });
  }

  async close(): Promise<void> {
    await this.admin.end();
  }

  /** Drop throwaway databases/users left behind by a crash. */
  async sweep(): Promise<void> {
    const [dbs] = await this.admin.query("SHOW DATABASES LIKE 'sqlrun\\_%'");
    for (const r of dbs as Record<string, string>[]) await this.admin.query(`DROP DATABASE \`${Object.values(r)[0]}\``);
    const [users] = await this.admin.query("SELECT user FROM mysql.user WHERE user LIKE 'sqlrun\\_%'").catch(() => [[]]);
    for (const r of users as { user: string }[]) await this.admin.query(`DROP USER IF EXISTS '${r.user}'@'localhost'`);
  }

  /** Create db + user, load template and optional setup, run fn, always drop both. */
  private async sandbox<T>(templateSql: string, setupSql: string | null, fn: (c: Connection, kill: () => void) => Promise<T>): Promise<T> {
    const id = randomBytes(6).toString('hex');
    const db = `sqlrun_${id}`;
    const user = `sqlrun_${id}`;
    const pw = randomBytes(18).toString('base64url');
    await this.admin.query(`CREATE DATABASE \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
    let conn: Connection | undefined;
    try {
      const setup = await this.admin.getConnection();
      try {
        await setup.query(`USE \`${db}\``);
        if (templateSql.trim()) await setup.query(templateSql);
        if (setupSql?.trim()) await setup.query(setupSql);
      } finally {
        setup.release();
      }
      await this.admin.query(
        `CREATE USER '${user}'@'localhost' IDENTIFIED BY '${pw}' WITH MAX_USER_CONNECTIONS 1 MAX_QUERIES_PER_HOUR 2000`,
      );
      // '_' is a wildcard in GRANT database names; escape it so the grant is for this database only
      await this.admin.query(`GRANT ${STUDENT_GRANTS} ON \`${db.replace(/_/g, '\\_')}\`.* TO '${user}'@'localhost'`);
      conn = await mysql.createConnection({
        socketPath: this.cfg.socketPath, user, password: pw, database: db,
        multipleStatements: true, dateStrings: true,
      });
      await conn.query(`SET SESSION max_execution_time = ${this.cfg.timeoutMs}`);
      const threadId = conn.threadId;
      const kill = () => { void this.admin.query(`KILL ${threadId}`).catch(() => {}); };
      return await fn(conn, kill);
    } finally {
      await conn?.end().catch(() => conn?.destroy());
      await this.admin.query(`DROP USER IF EXISTS '${user}'@'localhost'`).catch(() => {});
      await this.admin.query(`DROP DATABASE IF EXISTS \`${db}\``).catch(() => {});
    }
  }

  /** Run with a watchdog: max_execution_time only covers SELECT, so other statements are killed. */
  private async timed(c: Connection, kill: () => void, sql: string) {
    const t0 = performance.now();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; kill(); }, this.cfg.timeoutMs + 500);
    try {
      const [rows, fields] = await c.query({ sql, rowsAsArray: true });
      // max_execution_time interrupts SLEEP() without an error, so also judge by elapsed time
      if (performance.now() - t0 >= this.cfg.timeoutMs) timedOut = true;
      return { results: toResultSets(rows, fields), error: null as string | null, errno: null as number | null, timedOut, timeSec: (performance.now() - t0) / 1000 };
    } catch (e) {
      const q = e as QueryError;
      const to = timedOut || q.errno === 3024; // ER_QUERY_TIMEOUT
      return { results: [] as ResultSet[], error: fmtError(e), errno: q.errno ?? null, timedOut: to, timeSec: (performance.now() - t0) / 1000 };
    } finally {
      clearTimeout(timer);
    }
  }

  async run(templateSql: string, code: string): Promise<SqlRunResult | CompileFailure> {
    return this.sandbox(templateSql, null, async (c, kill) => {
      const r = await this.timed(c, kill, code);
      if (r.errno === ER_PARSE_ERROR) return { phase: 'compile', ok: false, output: r.error ?? '' };
      const verdict: Verdict = r.timedOut ? 'TLE' : r.error ? 'RE' : 'OK';
      return { phase: 'run', ok: verdict === 'OK', verdict, results: r.results, error: r.error, timeSec: r.timeSec };
    });
  }

  /** Execute sql (+ optional check query) in a fresh database and return the result to compare. */
  private async outcome(templateSql: string, t: SqlTest, sql: string) {
    return this.sandbox(templateSql, t.setupSql, async (c, kill) => {
      const r = await this.timed(c, kill, sql);
      if (r.error) return { ...r, compared: undefined };
      if (t.checkSql) {
        const chk = await this.timed(c, kill, t.checkSql);
        return { ...r, compared: chk.results.at(-1), error: chk.error };
      }
      return { ...r, compared: r.results.at(-1) };
    });
  }

  async grade(templateSql: string, code: string, tests: SqlTest[]): Promise<SqlGradeResult | CompileFailure> {
    const out: SqlGradeResult['tests'] = [];
    for (const t of tests) {
      const ref = await this.outcome(templateSql, t, t.referenceSql);
      if (ref.error) throw new Error(`reference solution for test ${t.id} fails: ${ref.error}`);
      const st = await this.outcome(templateSql, t, code);
      if (st.errno === ER_PARSE_ERROR) return { phase: 'compile', ok: false, output: st.error ?? '' };
      let verdict: Verdict;
      if (st.timedOut) verdict = 'TLE';
      else if (st.error) verdict = 'RE';
      else verdict = sameResult(st.compared, ref.compared, t.ordered) ? 'OK' : 'WA';
      out.push({ id: t.id, verdict, hint: verdict === 'OK' ? null : t.hint, timeSec: st.timeSec });
    }
    const passed = out.filter((x) => x.verdict === 'OK').length;
    return { phase: 'grade', ok: passed === tests.length, passed, total: tests.length, tests: out };
  }
}
