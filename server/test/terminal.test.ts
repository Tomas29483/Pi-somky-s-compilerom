// The interactive console end to end, without the Pi: a stand-in for isolate (a shell script that
// runs the command in a temp "box" and writes a meta file) and the local python3. Checks that
// output streams while the program waits for input, typed input reaches it, and Stop kills it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { Isolate, BoxPool } from '../src/runner/isolate.ts';
import { Toolchains } from '../src/runner/languages.ts';
import { Executor } from '../src/runner/executor.ts';
import { Terminals } from '../src/runner/terminal.ts';
import type { JobDone } from '../src/runner/jobs.ts';

const PY = '/usr/bin/python3';

const FAKE_ISOLATE = `#!/usr/bin/env bash
base="$FAKE_BOXES"; box=0; meta=; sin=; sout=; serr=; cmd=()
while [ $# -gt 0 ]; do
  case "$1" in
    --box-id=*) box="\${1#--box-id=}";;
    --meta=*) meta="\${1#--meta=}";;
    --stdin=*) sin="\${1#--stdin=}";;
    --stdout=*) sout="\${1#--stdout=}";;
    --stderr=*) serr="\${1#--stderr=}";;
    --env=*) export "\${1#--env=}";;
    --init) mkdir -p "$base/$box/box"; echo "$base/$box"; exit 0;;
    --cleanup) rm -rf "$base/$box"; exit 0;;
    --run) shift; [ "$1" = "--" ] && shift; cmd=("$@"); break;;
  esac
  shift
done
cd "$base/$box/box" || exit 2
trap 'kill $pid 2>/dev/null; wait $pid 2>/dev/null; printf "status:XX\\nmessage:Interrupted\\n" > "$meta"; exit 2' TERM
if [ -n "$sout" ]; then
  "\${cmd[@]}" < "\${sin:-/dev/null}" > "$sout" 2> "$serr" & pid=$!
else
  "\${cmd[@]}" <&0 & pid=$!
fi
wait $pid; code=$?
if [ $code -eq 0 ]; then st=OK; else st=RE; fi
printf "status:%s\\nexitcode:%d\\ntime:0.01\\ntime-wall:0.01\\ncg-mem:1000\\n" "$st" "$code" > "$meta"
[ $code -eq 0 ] && exit 0 || exit 1
`;

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'pisomky-term-'));
  const bin = join(dir, 'isolate');
  await writeFile(bin, FAKE_ISOLATE);
  await chmod(bin, 0o755);
  process.env.FAKE_BOXES = join(dir, 'boxes');
  const tc = new Toolchains({ pythonBin: PY, phpBin: '/usr/bin/php', dotnetRoot: '/nonexistent', stateDir: dir });
  const ex = new Executor(new Isolate(bin, dir), new BoxPool(0, 1), tc, new BoxPool(10, 2));
  const stored: unknown[][] = [];
  const db = { exec: async (_sql: string, params: unknown[]) => { stored.push(params); return { insertId: 100 + stored.length }; } };
  const terms = new Terminals(db as never, ex, 20);
  const out: string[] = [];
  terms.onOutput = (_s, m) => out.push(m.s + ':' + m.d);
  const done = new Map<number, (d: JobDone) => void>();
  terms.onDone = (d) => done.get(d.submissionId)?.(d);
  const finished = (id: number) => new Promise<JobDone>((r) => done.set(id, r));
  return { terms, out, finished, stored };
}

const until = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('interactive console: output streams, typed input reaches the program', { skip: !existsSync(PY) }, async () => {
  const { terms, out, finished, stored } = await setup();
  const code = 'name = input("Meno: ")\nprint("Ahoj", name)\nimport sys\nprint("chyba", file=sys.stderr)\n';
  const id = await terms.start(3, 5, 'python', code, {});
  const end = finished(id);
  // the prompt arrives while the program waits for input
  await until(() => out.join('').includes('Meno: '));
  assert.ok(terms.isRunning(3));
  assert.equal(terms.input(3, id, 'Eva\n', false), true);
  const r = await end;
  assert.equal(out.filter((x) => x.startsWith('o:')).map((x) => x.slice(2)).join(''), 'Meno: Ahoj Eva\n');
  assert.ok(out.some((x) => x === 'e:chyba\n'));
  assert.equal((r.result as { phase: string }).phase, 'run');
  assert.equal((r.result as { verdict: string }).verdict, 'OK');
  assert.equal((r.result as { interactive?: boolean }).interactive, true);
  assert.equal(terms.isRunning(3), false);
  // the typed input is stored with the run
  assert.ok(stored.some((p) => p.includes('Eva\n')));
  assert.equal(terms.input(3, id, 'x\n', false), false); // over
});

test('interactive console: Ctrl+D ends the input, Stop kills a program waiting for input', { skip: !existsSync(PY) }, async () => {
  const { terms, out, finished } = await setup();
  const id1 = await terms.start(4, 5, 'python', 'import sys\nprint(len(sys.stdin.read().split()))\n', {});
  const end1 = finished(id1);
  terms.input(4, id1, 'a b c\n', false);
  terms.input(4, id1, '', true);
  assert.equal((await end1).result.phase, 'run');
  await until(() => out.some((x) => x === 'o:3\n'));

  const id2 = await terms.start(4, 5, 'python', 'while True:\n    input()\n', {});
  const end2 = finished(id2);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(terms.stop(4, id2), true);
  const r = (await end2).result as { stopped?: boolean; ok: boolean };
  assert.equal(r.stopped, true);
  assert.equal(r.ok, false);
});

test('interactive console: compile errors come back as a compile result', { skip: !existsSync(PY) }, async () => {
  const { terms, finished } = await setup();
  const id = await terms.start(5, 5, 'python', 'print(\n', {});
  const r = await finished(id);
  assert.equal(r.result.phase, 'compile');
});
