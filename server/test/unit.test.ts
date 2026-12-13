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
