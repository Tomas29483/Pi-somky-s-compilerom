// Runs real code through isolate + MySQL. Run on the Pi as the app user:
//   sudo -u pisomky env $(sudo cat /etc/pisomky/server.env | xargs) node test/sandbox-smoke.ts
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '../src/config.ts';
import { Isolate, BoxPool } from '../src/runner/isolate.ts';
import { Toolchains } from '../src/runner/languages.ts';
import { Executor, type TestCase } from '../src/runner/executor.ts';
import { SqlRunner } from '../src/runner/sql.ts';

const metaDir = join(config.stateDir, 'meta');
await mkdir(metaDir, { recursive: true });
const tc = new Toolchains({ pythonBin: config.pythonBin, phpBin: config.phpBin, dotnetRoot: config.dotnetRoot, stateDir: config.stateDir });
await tc.init();
const ex = new Executor(new Isolate(config.isolateBin, metaDir), new BoxPool(config.firstBoxId, config.runnerConcurrency), tc);

const tests: TestCase[] = [
  { id: 1, input: '2 3\n', expected: '5\n', compare: 'trim', hint: null },
  { id: 2, input: '-4 10\n', expected: '6\n', compare: 'trim', hint: 'negative numbers' },
];
const progs = {
  python: { ok: 'a,b=map(int,input().split())\nprint(a+b)\n', bad: 'print(1\n', loop: 'while True: pass\n', mem: 'x = bytearray(2_000_000_000)\n', net: 'import socket; socket.create_connection(("192.168.10.1", 80), timeout=2)\n' },
  php: { ok: '<?php [$a,$b]=array_map("intval",explode(" ",trim(fgets(STDIN)))); echo $a+$b, "\\n";', bad: '<?php echo 1', loop: '<?php while(true){}', mem: '<?php $s = str_repeat("x", 2000000000);', net: '<?php $f = fsockopen("192.168.10.1", 80, $e, $s, 2); if(!$f) { fwrite(STDERR, $s); exit(1);} ' },
  csharp: { ok: 'var p = Console.ReadLine()!.Split(\' \');\nConsole.WriteLine(int.Parse(p[0]) + int.Parse(p[1]));\n', bad: 'Console.WriteLine(1)\n', loop: 'while (true) {}\n', mem: 'var l = new List<byte[]>(); while (true) l.Add(new byte[10_000_000]);\n', net: 'new System.Net.Sockets.TcpClient("192.168.10.1", 80);\n' },
} as const;

for (const [lang, p] of Object.entries(progs) as [keyof typeof progs, (typeof progs)['python']][]) {
  for (const [name, code] of Object.entries(p)) {
    const t0 = performance.now();
    const r = name === 'ok' ? await ex.grade(lang, code, tests) : await ex.run(lang, code, '');
    const ms = Math.round(performance.now() - t0);
    const s = r.phase === 'compile' ? `COMPILE ERROR: ${r.output.split('\n')[0]}`
      : r.phase === 'grade' ? `passed ${r.passed}/${r.total}`
      : `${r.verdict} t=${r.timeSec}s mem=${r.memKb}KB ${r.stderr.split('\n').filter(Boolean).at(-1) ?? ''}`;
    console.log(`${lang.padEnd(7)} ${name.padEnd(5)} ${String(ms).padStart(6)}ms  ${s}`);
  }
}

const sql = new SqlRunner({ ...config.mysql, timeoutMs: config.sqlTimeoutMs });
const tpl = 'CREATE TABLE ziaci (id INT PRIMARY KEY, meno VARCHAR(50), rocnik INT); INSERT INTO ziaci VALUES (1,"Ana",1),(2,"Boris",2),(3,"Cyril",2);';
const sqlTests = [{ id: 1, setupSql: null, referenceSql: 'SELECT meno FROM ziaci WHERE rocnik = 2', checkSql: null, ordered: false, hint: null }];
for (const [name, code] of [
  ['ok', 'SELECT meno FROM ziaci WHERE rocnik=2 ORDER BY meno DESC'],
  ['wrong', 'SELECT meno FROM ziaci'],
  ['syntax', 'SELEC meno FROM ziaci'],
  ['escape', 'SELECT * FROM pisomky.students'],
  ['sleep', 'SELECT SLEEP(10)'],
] as const) {
  const t0 = performance.now();
  const r = await sql.grade(tpl, code, sqlTests);
  const s = r.phase === 'compile' ? `COMPILE ERROR: ${r.output}` : `passed ${r.passed}/${r.total} ${r.tests.map((t) => t.verdict).join(',')}`;
  console.log(`sql     ${name.padEnd(6)} ${String(Math.round(performance.now() - t0)).padStart(6)}ms  ${s}`);
}
const run = await sql.run(tpl, 'SELECT * FROM ziaci; SELECT COUNT(*) AS n FROM ziaci');
console.log('sql     run   ', JSON.stringify(run).slice(0, 200));
await sql.close();
