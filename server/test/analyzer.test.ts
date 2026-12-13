import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Analyzer } from '../src/telemetry/analyzer.ts';
import { applyChanges, reconstructDrafts, type TelemetryEvent } from '../../shared/src/telemetry.ts';

let seq = 0;
const ev = (type: TelemetryEvent['type'], ts: number, data: unknown, taskId = 1) =>
  ({ seq: ++seq, type, ts, taskId, data }) as TelemetryEvent;

test('applyChanges applies descending multi-cursor changes', () => {
  assert.equal(applyChanges('abc\nabc', [[4, 1, 'X'], [0, 1, 'X']]), 'Xbc\nXbc');
});

test('document diverging from edit history is flagged', () => {
  const a = new Analyzer();
  assert.deepEqual(a.feed(ev('snapshot', 0, { text: 'print(1)' })), []);
  a.feed(ev('edit', 1, { c: [[7, 0, '2']] }));
  assert.deepEqual(a.feed(ev('snapshot', 2, { text: 'print(12)' })), [], 'consistent');
  const f = a.feed(ev('snapshot', 3, { text: 'print("solution from elsewhere")' }));
  assert.equal(f[0]?.type, 'document_diverged');
});

test('burst insert only for typed (non-paste) edits', () => {
  const a = new Analyzer();
  const big = 'x'.repeat(200);
  assert.equal(a.feed(ev('edit', 0, { c: [[0, 0, big]] }))[0]?.type, 'burst_insert');
  assert.deepEqual(a.feed(ev('edit', 1, { c: [[0, 0, big]], p: 1 })), []);
});

test('leaving the window: one flag when both sources agree, disagreement flagged', () => {
  const a = new Analyzer();
  a.feed(ev('window', 1000, { state: 'out', reason: 'foreground' }));
  a.feed(ev('focus', 1100, { state: 'blur' }));
  const f1 = [...a.feed(ev('focus', 6000, { state: 'focus' })), ...a.feed(ev('window', 6100, { state: 'in' }))];
  assert.deepEqual(f1.map((f) => f.type), ['left_window']);

  // only the webview notices (native check bypassed)
  a.feed(ev('focus', 10_000, { state: 'hidden' }));
  const f2 = a.feed(ev('focus', 20_000, { state: 'visible' }));
  assert.deepEqual(f2.map((f) => f.type).sort(), ['left_window', 'window_sources_disagree']);
});

test('reconstructDrafts: snapshots reset, edits apply per task, junk skipped', () => {
  const d = reconstructDrafts([
    { type: 'snapshot', taskId: 1, data: { text: 'ab' } },
    { type: 'edit', taskId: 1, data: { c: [[2, 0, 'c']] } },
    { type: 'edit', taskId: 2, data: { c: [[0, 0, 'x']] } },
    { type: 'edit', taskId: 1, data: { c: [[0, 'bad', 'z']] } },
    { type: 'focus', taskId: 1, data: { state: 'blur' } },
    // a new session starts with a snapshot of what the editor loaded
    { type: 'snapshot', taskId: 2, data: { text: 'xy' } },
    { type: 'edit', taskId: 2, data: { c: [[1, 1, 'Y'], [0, 1, 'X']] } },
  ]);
  assert.equal(d.get(1), 'abc');
  assert.equal(d.get(2), 'XY');
});
