import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config.ts';
import { Db } from './db/db.ts';
import { Sessions } from './auth/sessions.ts';
import { Isolate, BoxPool } from './runner/isolate.ts';
import { Toolchains } from './runner/languages.ts';
import { Executor } from './runner/executor.ts';
import { SqlRunner } from './runner/sql.ts';
import { JobQueue, type JobDone } from './runner/jobs.ts';
import { Terminals } from './runner/terminal.ts';
import { Hub } from './http/hub.ts';
import { buildApp } from './http/app.ts';
import { studentView } from './http/routes/student.ts';
import { syncLibraryDir } from './library.ts';

const db = new Db(config.mysql);
const applied = await db.migrate(join(import.meta.dirname, '../migrations'));
if (applied.length) console.log('migrations applied:', applied.join(', '));

const loaded = await syncLibraryDir(db, config.libraryDir, (m) => console.warn(m));
if (loaded) console.log(`question library: ${loaded} questions from ${config.libraryDir}`);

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
  new BoxPool(config.firstBoxId + config.runnerConcurrency, config.terminalConcurrency),
);
const sql = new SqlRunner({ ...config.mysql, timeoutMs: config.sqlTimeoutMs });
await sql.sweep();

const jobs = new JobQueue(db, executor, sql, config.sqlConcurrency);
const sessions = new Sessions(db);
const hub = new Hub(db);
sessions.onRevoke = (ids, reason) => hub.revoke(ids, reason);

const terminals = new Terminals(db, executor, config.terminalWallSec);
await terminals.sweep();
terminals.onOutput = (studentId, m) => hub.sendToStudent(studentId, { t: 'term', ...m });

const pushResult = async (j: JobDone) => {
  if (j.mode === 'final') return;
  const e = await db.one<{ show_tests_panel: number }>(
    'SELECT e.show_tests_panel FROM exams e JOIN tasks t ON t.exam_id = e.id WHERE t.id = ?', [j.taskId]);
  hub.sendToStudent(j.studentId, {
    t: 'job', submissionId: j.submissionId, taskId: j.taskId, mode: j.mode,
    result: studentView(j.mode, j.result, !!e?.show_tests_panel),
  });
};
jobs.onDone = pushResult;
terminals.onDone = pushResult;

const deps = { config, db, sessions, jobs, hub, terminals };
const studentApp = await buildApp(deps, 'student');
const teacherApp = await buildApp(deps, 'teacher');
const recovered = await jobs.recover();
if (recovered) studentApp.log.info(`re-queued ${recovered} unfinished submissions`);
// teacher side: both networks; student side: exam network only (config.ts).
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
