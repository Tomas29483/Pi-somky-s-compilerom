// Admin commands, run on the server:
//   node src/cli.ts create-teacher <username> "<Display Name>"   (password read from stdin)
//   node src/cli.ts migrate
import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';
import { config } from './config.ts';
import { Db } from './db/db.ts';
import { hashPassword } from './auth/password.ts';

const [cmd, ...args] = process.argv.slice(2);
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
      // removes the teacher with all their classes, students, exams and recorded data
      const [username] = args;
      const t = await db.one<{ id: number }>('SELECT id FROM teachers WHERE username = ?', [username?.toLowerCase()]);
      if (!t) throw new Error(`no teacher ${username}`);
      const exams = (await db.all<{ id: number }>(
        'SELECT e.id FROM exams e JOIN classes c ON c.id = e.class_id WHERE c.teacher_id = ?', [t.id])).map((r) => r.id);
      if (exams.length) {
        await db.exec('DELETE FROM telemetry_events WHERE exam_id IN (?)', [exams]);
        await db.exec('DELETE FROM flags WHERE exam_id IN (?)', [exams]);
      }
      await db.exec(
        "DELETE FROM sessions WHERE (account_type = 'teacher' AND account_id = ?) OR (account_type = 'student' AND account_id IN (SELECT s.id FROM students s JOIN classes c ON c.id = s.class_id WHERE c.teacher_id = ?))",
        [t.id, t.id]);
      await db.exec('DELETE FROM classes WHERE teacher_id = ?', [t.id]);
      await db.exec("DELETE FROM sessions WHERE account_type = 'teacher' AND account_id = ?", [t.id]);
      await db.exec('DELETE FROM teachers WHERE id = ?', [t.id]);
      console.log(`teacher ${username} deleted`);
      break;
    }
    default:
      console.error('commands: migrate | create-teacher <username> "<Display Name>" | delete-teacher <username>');
      process.exitCode = 2;
  }
} finally {
  await db.close();
}
