import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outputMatches } from '../src/runner/compare.ts';
import { parseMeta } from '../src/runner/isolate.ts';
import { studentView } from '../src/http/routes/student.ts';

test('compare modes', () => {
  assert.ok(outputMatches('1 2\r\n3  \n\n', '1 2\n3', 'trim'));
  assert.ok(!outputMatches('1 2\n3 ', '1 2\n3', 'exact'));
  assert.ok(outputMatches('1   2\n3\n', '1 2 3', 'tokens'));
  assert.ok(!outputMatches('1 2', '1 2 3', 'tokens'));
  assert.ok(!outputMatches(' 1', '1', 'trim'), 'leading spaces matter in trim mode');
});

test('isolate meta parsing', () => {
  const m = parseMeta('time:0.012\ntime-wall:0.030\nmax-rss:3000\ncg-mem:4096\nexitcode:1\nstatus:RE\nmessage:Exited with error status 1\n');
  assert.equal(m.status, 'RE');
  assert.equal(m.exitCode, 1);
  assert.equal(m.memKb, 4096);
  assert.equal(parseMeta('time:1\ncg-oom-killed:1\nstatus:SG\n').status, 'ML');
  assert.equal(parseMeta('time:0.1\ntime-wall:0.2\n').status, 'OK');
});

test('student never sees final results or test details without the panel', () => {
  const r = {
    phase: 'grade' as const, ok: false, passed: 1, total: 2,
    tests: [
      { id: 10, verdict: 'OK' as const, hint: null, timeSec: 0, memKb: 0 },
      { id: 11, verdict: 'WA' as const, hint: 'Check negative numbers', timeSec: 0, memKb: 0 },
    ],
  };
  assert.equal(studentView('final', r, true), null);
  const v = studentView('grade', r, false) as Record<string, unknown>;
  assert.equal(v.tests, undefined);
  assert.deepEqual(v.hints, ['Check negative numbers']);
  assert.ok(!JSON.stringify(studentView('grade', r, true)).includes('"id"'), 'test ids are not exposed');
});

test('PHP: code without a tag is all PHP, code with a tag is a normal PHP file', async () => {
  const { phpSource } = await import('../src/runner/executor.ts');
  assert.equal(phpSource('echo 1;'), '<?php echo 1;');
  assert.equal(phpSource('echo 1;\necho 2;').split('\n').length, 2, 'line numbers stay the same');
  assert.equal(phpSource('<h1>x</h1><?php echo 1; ?>'), '<h1>x</h1><?php echo 1; ?>');
  assert.equal(phpSource('<p><?= 1 + 1 ?></p>'), '<p><?= 1 + 1 ?></p>');
  assert.equal(phpSource('<?PHP echo 1;'), '<?PHP echo 1;');
});

test('input bounds: checks and generated inputs', async () => {
  const { boundProblems, generateInputs, boundParts } = await import('../../shared/src/bounds.ts');
  const bounds = [
    { name: 'n', type: 'int' as const, min: 1, max: 5 },
    { name: 'a', type: 'list' as const, min: -3, max: 3, count: 'n' },
    { name: 'x', type: 'decimal' as const, min: 0, max: 1 },
    { name: 's', type: 'text' as const, min: 2, max: 4 },
  ];
  assert.deepEqual(boundProblems(bounds), []);
  assert.deepEqual(boundProblems([{ name: 'a', type: 'list', min: 0, max: 1, count: 'm' }]).map((p) => p.key), ['count']);
  assert.deepEqual(boundProblems([{ name: 'n', type: 'int', min: 3, max: 1 }]).map((p) => p.key), ['range']);
  assert.deepEqual(boundProblems([{ name: 'n', type: 'int', min: 0.5, max: 1 }]).map((p) => p.key), ['integer']);
  let seed = 7;
  const rng = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const inputs = generateInputs(bounds, 6, [], rng);
  assert.equal(inputs.length, 6);
  assert.equal(inputs[0], '1\n-3\n0.00\n' + inputs[0]!.split('\n')[3] + '\n');
  assert.match(inputs[1]!, /^5\n3 3 3 3 3\n1\.00\n[a-z]{4}\n$/);
  for (const s of inputs) {
    const [n, a, x, t] = s.split('\n');
    const nums = a!.split(' ').map(Number);
    assert.equal(nums.length, Number(n));
    assert.ok(nums.every((v) => v >= -3 && v <= 3));
    assert.ok(Number(x) >= 0 && Number(x) <= 1);
    assert.match(t!, /^[a-z]{2,4}$/);
  }
  assert.equal(new Set(inputs).size, 6);
  // existing inputs are skipped; tiny ranges give fewer than asked
  assert.deepEqual(generateInputs([{ name: 'n', type: 'int', min: 1, max: 2 }], 5, ['1\n']), ['2\n']);
  // display: the language's decimal mark (Slovak comma), a real minus sign; inputs keep the dot
  const dec = { name: 'x', type: 'decimal' as const, min: -0.5, max: 2.25 };
  assert.deepEqual(boundParts(dec, ','), { name: 'x', min: '−0,5', max: '2,25', count: '' });
  assert.deepEqual(boundParts(dec), { name: 'x', min: '−0.5', max: '2.25', count: '' });
  assert.equal(boundParts({ name: 'n', type: 'int', min: 1000, max: 20000 }, ',').max, '20000');
});

test('student and teacher listeners serve only their own side', async () => {
  const { buildApp } = await import('../src/http/app.ts');
  const { config } = await import('../src/config.ts');
  const cfg = { ...config, tls: false, uiDir: '/nonexistent' };
  const logins: string[] = [];
  const deps = {
    config: cfg, db: {}, jobs: {}, hub: {},
    sessions: { login: async (role: string) => { logins.push(role); return null; }, resolve: async () => null },
  } as never;
  const student = await buildApp(deps, 'student');
  const teacher = await buildApp(deps, 'teacher');
  const login = (app: typeof student, role: string) =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: { role, username: 'a', password: 'b' } });

  assert.equal((await student.inject({ url: '/api/teacher/exams' })).statusCode, 404);
  assert.equal((await student.inject({ url: '/api/auth/me/teacher' })).statusCode, 404);
  assert.equal((await login(student, 'teacher')).statusCode, 403);
  assert.equal((await login(student, 'student')).statusCode, 401);
  assert.equal((await teacher.inject({ url: '/api/student/exam' })).statusCode, 404);
  assert.equal((await teacher.inject({ url: '/ws' })).statusCode, 404);
  assert.equal((await login(teacher, 'student')).statusCode, 403);
  assert.equal((await login(teacher, 'teacher')).statusCode, 401);
  assert.deepEqual(logins, ['student', 'teacher']);
  await Promise.all([student.close(), teacher.close()]);
});

test('student-app updates: latest version and download on the student side only', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const { buildApp } = await import('../src/http/app.ts');
  const { config } = await import('../src/config.ts');
  const dir = await mkdtemp(join(tmpdir(), 'pisomky-release-'));
  const deps = (d: string) => ({ config: { ...config, tls: false, uiDir: '/nonexistent', clientReleaseDir: d }, db: {}, jobs: {}, hub: {}, sessions: {} }) as never;

  const empty = await buildApp(deps(dir), 'student');
  assert.equal((await empty.inject({ url: '/api/client/latest' })).statusCode, 404);
  await empty.close();

  const exe = Buffer.from('MZ fake exe');
  await writeFile(join(dir, 'pisomky-0.2.0.exe'), exe);
  const sha256 = createHash('sha256').update(exe).digest('hex');
  await writeFile(join(dir, 'latest.json'), JSON.stringify({ version: '0.2.0', file: '../../etc/pisomky-0.2.0.exe', size: exe.length, sha256, signature: 'c2ln' }));
  const student = await buildApp(deps(dir), 'student');
  const teacher = await buildApp(deps(dir), 'teacher');
  const l = await student.inject({ url: '/api/client/latest' });
  assert.equal(l.statusCode, 200);
  assert.deepEqual(l.json(), { version: '0.2.0', size: exe.length, sha256, signature: 'c2ln' });
  const d = await student.inject({ url: '/api/client/download' });
  assert.equal(d.statusCode, 200);
  assert.deepEqual(d.rawPayload, exe); // the file name is reduced to its base name: no path escape
  assert.equal((await teacher.inject({ url: '/api/client/latest' })).statusCode, 404);
  await Promise.all([student.close(), teacher.close()]);
});

test('exam requests need the app\'s live connection and code the app recorded', async () => {
  const { buildApp } = await import('../src/http/app.ts');
  const { Hub } = await import('../src/http/hub.ts');
  const { config } = await import('../src/config.ts');
  const flags: unknown[][] = [];
  let telemetry: { type: string; taskId: number; data: unknown }[] = [];
  const db = {
    one: async (sql: string) => (
      sql.includes("status = 'open'") ? { id: 7, show_tests_panel: 0, submit_cooldown_s: 45 }
        : sql.includes('FROM exams WHERE id') ? { id: 7, title: 'T' }
          : sql.includes('FROM tasks WHERE id') ? { id: 5, kind: 'code', language: 'python', choices: null, starter_code: 'x = 1\n' }
            : undefined),
    all: async (sql: string) => (sql.includes('FROM telemetry_events') ? telemetry : []),
    exec: async (sql: string, params: unknown[]) => { if (sql.startsWith('INSERT INTO flags')) flags.push(params); return {}; },
  };
  const hub = new Hub(db as never);
  const sessions = { resolve: async () => ({ sessionId: 's1', role: 'student', accountId: 3, classId: 1, displayName: 'Ž' }) };
  const jobs = { isBusy: () => false, enqueue: async () => 99 };
  const app = await buildApp({ config: { ...config, tls: false, uiDir: '/nonexistent', liveWaitMs: 120 }, db, jobs, hub, sessions } as never, 'student');
  const auth = { authorization: 'Bearer x' };
  const get = () => app.inject({ url: '/api/student/exam', headers: auth });
  const run = (code: string, seq?: number) => app.inject({ method: 'POST', url: '/api/student/tasks/5/run', headers: auth, payload: { code, stdin: '', seq } });
  const flagTypes = () => flags.map((f) => f[2]);

  // a login without the app's websocket: refused after the wait, flagged once
  const r1 = await get();
  assert.equal(r1.statusCode, 428);
  assert.equal(r1.json().error.key, 'error.connection.required');
  assert.equal((await run('x = 1\n', 0)).statusCode, 428);
  assert.deepEqual(flagTypes(), ['no_live_connection']);

  // the websocket comes up while the request waits (right after login)
  const pending = get();
  setTimeout(() => hub.add({ ws: { close() {}, send() {} } as never, sessionId: 's1', studentId: 3, stored: 0 }), 30);
  assert.equal((await pending).statusCode, 200);

  // code requests carry the telemetry position: none = an old app, past what is stored = wait, then refuse
  assert.equal((await run('x = 1\n')).json().error.key, 'error.client.outdated');
  assert.equal((await run('x = 1\n', 3)).json().error.key, 'error.code.out_of_sync');

  // typed in the app: starter snapshot + edits; accepted once telemetry up to seq 3 is stored
  telemetry = [
    { type: 'snapshot', taskId: 5, data: { text: 'x = 1\n' } },
    { type: 'edit', taskId: 5, data: { c: [[6, 0, 'print(x)']] } },
  ];
  const waiting = run('x = 1\nprint(x)', 3);
  setTimeout(() => hub.stored('s1', 3), 30);
  assert.equal((await waiting).statusCode, 202);

  // code the app never had (sent by something else): refused, the recorded text stays
  assert.equal((await run('print(42)', 3)).statusCode, 409);
  // code that only arrived in a snapshot was not typed: accepted (it is recorded) but flagged, once per task
  telemetry.push({ type: 'snapshot', taskId: 5, data: { text: 'print(42)' } });
  assert.equal((await run('print(42)', 3)).statusCode, 202);
  assert.equal((await run('print(42)', 3)).statusCode, 202);
  assert.deepEqual(flagTypes(), ['no_live_connection', 'code_mismatch']);

  // the connection drops: refused again, a login that had one is not flagged
  hub.remove('s1', (hub as never as { bySession: Map<string, { ws: unknown }> }).bySession.get('s1')!.ws as never);
  assert.equal((await get()).statusCode, 428);
  assert.equal(flags.length, 2);
  await app.close();
});

test('question library: files and imports are checked like exam tasks', async () => {
  const { parseQuestions } = await import('../src/library.ts');
  const { ApiError } = await import('../src/http/app.ts');
  const code = { kind: 'code', title: 'Súčet', body: 'x', points: 3, language: 'python', tests: [{ input: '1\n', expectedOutput: '1\n', hidden: true }], topic: 'Cykly', tags: ['for'] };
  const choice = { kind: 'choice', title: 'A', body: 'b', points: 1, choices: ['x', 'y'], correct: [1], language: 'python', tests: [{ input: '1' }] };
  // file format, bare array and a single question
  const qs = parseQuestions({ format: 'pisomky-questions', version: 1, questions: [code, choice] });
  assert.equal(qs.length, 2);
  assert.equal(qs[0]!.topic, 'Cykly');
  assert.deepEqual(qs[0]!.tags, ['for']);
  assert.equal(qs[0]!.tests[0]!.compareMode, 'trim');
  // fields of another kind are dropped
  assert.equal(qs[1]!.language, null);
  assert.deepEqual(qs[1]!.tests, []);
  assert.equal(parseQuestions([code]).length, 1);
  assert.equal(parseQuestions(code).length, 1);
  const err = (v: unknown) => { try { parseQuestions(v); return null; } catch (e) { return e instanceof ApiError ? e : null; } };
  assert.equal(err({ questions: [] })?.key, 'error.library.empty');
  assert.deepEqual(err([code, { kind: 'code', title: '' }])?.params.n, 2);
  assert.equal(err([{ ...code, language: null }])?.key, 'error.task.language_required');
  // the shipped library files are valid
  const { readdir, readFile } = await import('node:fs/promises');
  const dir = new URL('../../question-library/', import.meta.url);
  for (const f of (await readdir(dir)).filter((x) => x.endsWith('.json'))) {
    assert.ok(parseQuestions(JSON.parse(await readFile(new URL(f, dir), 'utf8'))).length > 0, f);
  }
});

test('EduPage: login data is parsed into classes with their students', async () => {
  const { parseUserhome, classesFromDbi } = await import('../src/edupage.ts');
  const dbi = {
    classes: { 1: { name: '3.A', short: '3A' }, 2: { name: 'II.B' }, 3: { name: 'Prázdna' } },
    students: {
      10: { firstname: 'Ján', lastname: 'Žiak', classid: '1' },
      11: { firstname: 'Adam', lastname: 'Bielik', classid: '1' },
      12: { firstname: 'Eva', lastname: 'Nová', classid: '2' },
      13: { firstname: 'Starý', lastname: 'Odišiel', classid: '2', dateto: '2020-06-30' },
      14: { firstname: 'Bez', lastname: 'Triedy', classid: '99' },
    },
  };
  const html = `<html><script>\n\tASC.x=1;\n\tuserhome(${JSON.stringify({ dbi, user: 'Ucitel1' })});\n\tother();\n</script></html>`;
  const data = parseUserhome(html);
  assert.deepEqual(data.dbi, dbi);
  assert.equal(parseUserhome('<html>login form</html>'), null);
  const cls = classesFromDbi(data.dbi, '2026-12-17');
  assert.deepEqual(cls.map((c) => c.name), ['3.A', 'II.B']); // empty class dropped, sorted
  assert.deepEqual(cls[0]!.students.map((s) => s.name), ['Adam Bielik', 'Ján Žiak']); // by surname
  assert.deepEqual(cls[1]!.students.map((s) => s.name), ['Eva Nová']); // left school: skipped
});

test('EduPage: only edupage.org is contacted, the school name is checked', async () => {
  const { fetchEdupageClasses } = await import('../src/edupage.ts');
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: URL) => { calls.push(String(u)); return new Response('<html>no token</html>'); }) as never;
  try {
    await assert.rejects(fetchEdupageClasses('evil.com/x', 'a', 'b'), (e: { key?: string }) => e.key === 'error.edupage.bad_school');
    await assert.rejects(fetchEdupageClasses('https://skola.edupage.org/', 'a', 'b'), (e: { key?: string }) => e.key === 'error.edupage.unexpected');
    assert.deepEqual(calls, ['https://skola.edupage.org/login/?cmd=MainLogin']);
    // a redirect off EduPage is refused
    globalThis.fetch = (async () => new Response(null, { status: 302, headers: { location: 'https://example.com/' } })) as never;
    await assert.rejects(fetchEdupageClasses('skola', 'a', 'b'), (e: { key?: string }) => e.key === 'error.edupage.unexpected');
  } finally {
    globalThis.fetch = real;
  }
});

test('every flag type has exactly one category', async () => {
  const { FLAG_TYPES, FLAG_CATEGORIES, flagCategory } = await import('../../shared/src/telemetry.ts');
  const listed = Object.values(FLAG_CATEGORIES).flat() as string[];
  assert.equal(new Set(listed).size, listed.length);
  for (const t of FLAG_TYPES) assert.notEqual(flagCategory(t), 'other', t);
  assert.equal(flagCategory('something_new'), 'other');
});
