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

const deps = { config, db, sessions, jobs, hub };
const studentApp = await buildApp(deps, 'student');
const teacherApp = await buildApp(deps, 'teacher');
const recovered = await jobs.recover();
if (recovered) studentApp.log.info(`re-queued ${recovered} unfinished submissions`);
// teacher side: internet-side network; student side: exam network only (config.ts).
// The teacher side starts first and does not depend on the exam network: exams can be prepared
// while the access point is off. The student side waits for the exam address to appear.
await teacherApp.listen({ host: config.teacherHost, port: config.teacherPort });
for (let warned = false; ;) {
  try {
    await studentApp.listen({ host: config.host, port: config.port });
    break;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRNOTAVAIL') throw e;
    if (!warned) studentApp.log.warn(`exam address ${config.host} not up yet (is the exam network connected?); retrying`);
    warned = true;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await Promise.all([studentApp.close(), teacherApp.close()]);
    await sql.close();
    await db.close();
    process.exit(0);
  });
}
