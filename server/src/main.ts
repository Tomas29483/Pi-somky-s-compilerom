import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config.ts';
import { Db } from './db/db.ts';
import { Sessions } from './auth/sessions.ts';
import { Isolate, BoxPool } from './runner/isolate.ts';
import { Toolchains } from './runner/languages.ts';
import { Executor } from './runner/executor.ts';
import { SqlRunner } from './runner/sql.ts';
import { JobQueue } from './runner/jobs.ts';
import { Hub } from './http/hub.ts';
import { buildApp } from './http/app.ts';
import { studentView } from './http/routes/student.ts';

const db = new Db(config.mysql);
const applied = await db.migrate(join(import.meta.dirname, '../migrations'));
if (applied.length) console.log('migrations applied:', applied.join(', '));

const metaDir = join(config.stateDir, 'meta');
await mkdir(metaDir, { recursive: true });
const toolchains = new Toolchains({
  pythonBin: config.pythonBin,
  phpBin: config.phpBin,
  dotnetRoot: config.dotnetRoot,
  stateDir: config.stateDir,
});
await toolchains.init();

const executor = new Executor(
  new Isolate(config.isolateBin, metaDir),
  new BoxPool(config.firstBoxId, config.runnerConcurrency),
  toolchains,
);
const sql = new SqlRunner({ ...config.mysql, timeoutMs: config.sqlTimeoutMs });
await sql.sweep();

const jobs = new JobQueue(db, executor, sql, config.sqlConcurrency);
const sessions = new Sessions(db);
const hub = new Hub(db);
sessions.onRevoke = (ids, reason) => hub.revoke(ids, reason);

jobs.onDone = async (j) => {
  if (j.mode === 'final') return;
  const e = await db.one<{ show_tests_panel: number }>(
    'SELECT e.show_tests_panel FROM exams e JOIN tasks t ON t.exam_id = e.id WHERE t.id = ?', [j.taskId]);
  hub.sendToStudent(j.studentId, {
    t: 'job', submissionId: j.submissionId, taskId: j.taskId, mode: j.mode,
    result: studentView(j.mode, j.result, !!e?.show_tests_panel),
  });
};

const app = await buildApp({ config, db, sessions, jobs, hub });
const recovered = await jobs.recover();
if (recovered) app.log.info(`re-queued ${recovered} unfinished submissions`);
await app.listen({ host: config.host, port: config.port });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    await sql.close();
    await db.close();
    process.exit(0);
  });
}
