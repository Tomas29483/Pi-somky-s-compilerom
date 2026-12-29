// Admin commands, run on the server:
//   node src/cli.ts create-teacher <username> "<Display Name>"   (password read from stdin)
//   node src/cli.ts migrate
//   node src/cli.ts check-library <file.json>...   (no database needed: checks question files)
import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';
import { config } from './config.ts';
import { Db } from './db/db.ts';
import { hashPassword } from './auth/password.ts';

const [cmd, ...args] = process.argv.slice(2);

if (cmd === 'check-library') {
  // question-library/AGENTS.md: the same checks the server makes when it loads the files
  const { readFile } = await import('node:fs/promises');
  const { parseQuestions } = await import('./library.ts');
  const { ApiError } = await import('./http/app.ts');
  if (!args.length) {
    console.error('usage: check-library <file.json>...');
    process.exit(2);
  }
  let bad = 0;
  for (const f of args) {
    try {
      const qs = parseQuestions(JSON.parse(await readFile(f, 'utf8')));
      const titles = new Set<string>();
      for (const q of qs) {
        if (titles.has(q.title)) console.warn(`${f}: warning: title used twice: ${q.title}`);
        titles.add(q.title);
        if (q.kind === 'code' && q.language !== 'sql' && !q.tests.some((x) => x.hidden)) console.warn(`${f}: warning: no hidden tests: ${q.title}`);
        if (q.kind === 'code' && !q.tests.length) console.warn(`${f}: warning: no tests: ${q.title}`);
      }
      console.log(`${f}: ok, ${qs.length} questions`);
    } catch (e) {
      bad++;
      console.error(`${f}: ${e instanceof ApiError ? `${e.key} ${JSON.stringify(e.params)}` : e instanceof SyntaxError ? `not JSON: ${e.message}` : String(e)}`);
    }
  }
  process.exit(bad ? 1 : 0);
}

const db = new Db(config.mysql);

try {
  await db.migrate(join(import.meta.dirname, '../migrations'));
  switch (cmd) {
    case 'migrate':
      console.log('ok');
      break;
    case 'create-teacher': {
      const [username, displayName] = args;
      if (!username || !displayName) throw new Error('usage: create-teacher <username> "<Display Name>"');
      const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
      process.stderr.write('password: ');
      const pw = (await rl[Symbol.asyncIterator]().next()).value as string | undefined;
      rl.close();
      if (!pw || pw.length < 10) throw new Error('password must have at least 10 characters');
      await db.exec(
        'INSERT INTO teachers (username, password_hash, display_name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), display_name = VALUES(display_name)',
        [username.toLowerCase(), await hashPassword(pw.trim()), displayName]);
      console.log(`teacher ${username} saved`);
      break;
    }
    case 'delete-teacher': {
      // removes the teacher with their exams and recorded data. Classes are shared by all
      // teachers: they pass to another teacher, and are deleted (with their students) only when
      // this was the last teacher.
      const [username] = args;
      const t = await db.one<{ id: number }>('SELECT id FROM teachers WHERE username = ?', [username?.toLowerCase()]);
      if (!t) throw new Error(`no teacher ${username}`);
      const exams = (await db.all<{ id: number }>('SELECT id FROM exams WHERE teacher_id = ?', [t.id])).map((r) => r.id);
      if (exams.length) {
        await db.exec('DELETE FROM telemetry_events WHERE exam_id IN (?)', [exams]);
        await db.exec('DELETE FROM flags WHERE exam_id IN (?)', [exams]);
        await db.exec('DELETE FROM exams WHERE id IN (?)', [exams]);
      }
      const heir = await db.one<{ id: number }>('SELECT id FROM teachers WHERE id <> ? ORDER BY id LIMIT 1', [t.id]);
      if (heir) await db.exec('UPDATE classes SET teacher_id = ? WHERE teacher_id = ?', [heir.id, t.id]);
      else {
        await db.exec(
          "DELETE FROM sessions WHERE account_type = 'student' AND account_id IN (SELECT s.id FROM students s JOIN classes c ON c.id = s.class_id WHERE c.teacher_id = ?)",
          [t.id]);
        await db.exec('DELETE FROM classes WHERE teacher_id = ?', [t.id]);
      }
      await db.exec("DELETE FROM sessions WHERE account_type = 'teacher' AND account_id = ?", [t.id]);
      await db.exec('DELETE FROM teachers WHERE id = ?', [t.id]);
      console.log(`teacher ${username} deleted`);
      break;
    }
    default:
      console.error('commands: migrate | create-teacher <username> "<Display Name>" | delete-teacher <username> | check-library <file.json>...');
      process.exitCode = 2;
  }
} finally {
  await db.close();
}
