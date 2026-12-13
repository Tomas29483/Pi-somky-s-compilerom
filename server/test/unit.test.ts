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
  const { boundProblems, generateInputs } = await import('../../shared/src/bounds.ts');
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
});

test('student and teacher listeners serve only their own side', async () => {
  const { buildApp, onExamNetwork } = await import('../src/http/app.ts');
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

  assert.equal(onExamNetwork('192.168.10.57', '192.168.10.10'), true);
  assert.equal(onExamNetwork('::ffff:192.168.10.1', '192.168.10.10'), true);
  assert.equal(onExamNetwork('192.168.100.110', '192.168.10.10'), false);
  assert.equal(onExamNetwork('127.0.0.1', '192.168.10.10'), false);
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
