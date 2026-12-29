// Runs one job (own-input run, or grading against tests) in one isolate box.
import { readFile, writeFile, open } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { Isolate, BoxPool, type Meta, type RunStatus } from './isolate.ts';
import { Toolchains, type SandboxLanguage, type RunLimitsOverride, type Step } from './languages.ts';
import { outputMatches, type CompareMode } from './compare.ts';

/** Max bytes of program output we read back / show to the student. */
const OUTPUT_CAP = 64 * 1024;

export interface TestCase {
  id: number;
  input: string;
  expected: string;
  compare: CompareMode;
  hint: string | null;
}

export type Verdict = 'OK' | 'WA' | 'RE' | 'TLE' | 'MLE' | 'SE';

export interface CompileFailure {
  phase: 'compile';
  ok: false;
  /** compiler / syntax checker output, shown as produced by the tool */
  output: string;
}

export interface RunResult {
  phase: 'run';
  ok: boolean;
  verdict: Verdict;
  stdout: string;
  stderr: string;
  timeSec: number;
  memKb: number;
  exitCode: number | null;
  /** interactive console run (the student typed the input while it ran) */
  interactive?: boolean;
  /** the student stopped it */
  stopped?: boolean;
  /** printed more than TERMINAL_OUTPUT_LIMIT and was stopped */
  outputLimit?: boolean;
}

/** What the interactive console sends in and gets out of a running program. */
export interface TerminalIo {
  output(stream: 'out' | 'err', text: string): void;
  /** the program runs: from now on input goes to it */
  attach(control: { write(text: string): void; end(): void; kill(): void }): void;
  /** stopped before the program started (e.g. while compiling) */
  readonly cancelled: boolean;
}

/** An interactive program that prints more than this is stopped (an endless print loop). */
export const TERMINAL_OUTPUT_LIMIT = 1024 * 1024;

export interface GradeResult {
  phase: 'grade';
  ok: boolean;
  passed: number;
  total: number;
  /** per test, in order; inputs/outputs are never included */
  tests: { id: number; verdict: Verdict; hint: string | null; timeSec: number; memKb: number }[];
}

export interface ReferenceResult {
  phase: 'reference';
  /** per input, in order: the program's full output and what it used */
  runs: { verdict: Verdict; stdout: string; stderr: string; timeSec: number; memKb: number }[];
}

/** Largest reference output kept as an expected output (the tests column allows 4 MB). */
const REFERENCE_OUTPUT_CAP = 4 * 1024 * 1024;

/**
 * PHP source as written to main.php. Code with a <?php or <?= tag is a normal PHP file (text
 * outside the tags is printed as it is, so HTML templates work). Code without any tag is all
 * PHP: "<?php " is put in front on the same line, so error line numbers stay right.
 */
export function phpSource(code: string): string {
  return /<\?(php\b|=)/i.test(code) ? code : `<?php ${code}`;
}

function verdictOf(status: RunStatus): Verdict {
  switch (status) {
    case 'OK': return 'OK';
    case 'TO': return 'TLE';
    case 'ML': return 'MLE';
    case 'RE':
    case 'SG': return 'RE';
    case 'XX': return 'SE';
  }
}

/** A runtime error caused by running out of memory counts as a memory limit. */
function refine(v: Verdict, stderr: string): Verdict {
  if (v === 'RE' && /\bMemoryError\b|System\.OutOfMemoryException|Allowed memory size of/.test(stderr)) return 'MLE';
  return v;
}

async function readCapped(path: string): Promise<string> {
  let fh;
  try {
    fh = await open(path, 'r');
  } catch {
    return '';
  }
  try {
    const buf = Buffer.alloc(OUTPUT_CAP);
    const { bytesRead } = await fh.read(buf, 0, OUTPUT_CAP, 0);
    const size = (await fh.stat()).size;
    let s = buf.subarray(0, bytesRead).toString('utf8');
    if (size > OUTPUT_CAP) s += '\n…';
    return s;
  } finally {
    await fh.close();
  }
}

export class Executor {
  readonly isolate: Isolate;
  readonly pool: BoxPool;
  readonly toolchains: Toolchains;
  /** boxes for interactive console runs, which can wait minutes for the student's input */
  readonly terminalPool: BoxPool;

  constructor(isolate: Isolate, pool: BoxPool, toolchains: Toolchains, terminalPool?: BoxPool) {
    this.isolate = isolate;
    this.pool = pool;
    this.toolchains = toolchains;
    this.terminalPool = terminalPool ?? pool;
  }

  private async withBox<T>(fn: (boxId: number, dir: string) => Promise<T>, pool = this.pool): Promise<T> {
    const boxId = await pool.acquire();
    try {
      const dir = await this.isolate.init(boxId);
      return await fn(boxId, dir);
    } finally {
      await this.isolate.cleanup(boxId).catch(() => {});
      pool.release(boxId);
    }
  }

  private step(boxId: number, s: Step, io: { stdin?: string; stdout: string; stderr: string }): Promise<Meta> {
    return this.isolate.run({ boxId, cmd: s.cmd, limits: s.limits, dirs: s.dirs, env: s.env, ...io });
  }

  /** Write sources and run the syntax check / compiler. Returns a failure or null. */
  private async prepare(
    boxId: number,
    dir: string,
    lang: SandboxLanguage,
    code: string,
    o?: RunLimitsOverride,
  ): Promise<{ fail: CompileFailure | null; run: Step }> {
    const p = this.toolchains.pipeline(lang, o);
    await writeFile(join(dir, p.sourceFile), lang === 'php' ? phpSource(code) : code);
    for (const [name, content] of Object.entries(p.extraFiles)) await writeFile(join(dir, name), content);
    const meta = await this.step(boxId, p.check, { stdout: 'check.out', stderr: 'check.err' });
    if (meta.status !== 'OK' || meta.exitCode) {
      const out = (await readCapped(join(dir, 'check.out'))) + (await readCapped(join(dir, 'check.err')));
      let output = out.trim();
      if (meta.status === 'TO') output += '\n[compile time limit exceeded]';
      if (meta.status === 'ML') output += '\n[compile memory limit exceeded]';
      return { fail: { phase: 'compile', ok: false, output }, run: p.run };
    }
    return { fail: null, run: p.run };
  }

  /** "Run on my own input": output goes to the student's console. */
  run(lang: SandboxLanguage, code: string, stdin: string, o?: RunLimitsOverride): Promise<CompileFailure | RunResult> {
    return this.withBox(async (boxId, dir) => {
      const { fail, run } = await this.prepare(boxId, dir, lang, code, o);
      if (fail) return fail;
      await writeFile(join(dir, 'input.txt'), stdin);
      const meta = await this.step(boxId, run, { stdin: 'input.txt', stdout: 'out.txt', stderr: 'err.txt' });
      const stderr = await readCapped(join(dir, 'err.txt'));
      const verdict = refine(verdictOf(meta.status), stderr);
      return {
        phase: 'run',
        ok: verdict === 'OK',
        verdict,
        stdout: await readCapped(join(dir, 'out.txt')),
        stderr,
        timeSec: meta.timeSec,
        memKb: meta.memKb,
        exitCode: meta.exitCode,
      };
    });
  }

  /**
   * The console as a real terminal: compile, then run the program with its standard streams
   * connected to the student's console. Output is passed on as it comes; what the student types
   * goes to the program's stdin. CPU time and memory limits are the task's; the wall-clock limit
   * is long (the program may wait for input), the student can stop it any time.
   */
  runInteractive(lang: SandboxLanguage, code: string, wallSec: number, io: TerminalIo, o?: RunLimitsOverride): Promise<CompileFailure | RunResult> {
    return this.withBox(async (boxId, dir) => {
      const stoppedEarly = (): RunResult => ({ phase: 'run', ok: false, verdict: 'OK', stdout: '', stderr: '', timeSec: 0, memKb: 0, exitCode: null, interactive: true, stopped: true });
      if (io.cancelled) return stoppedEarly();
      const { fail, run } = await this.prepare(boxId, dir, lang, code, o);
      if (fail) return fail;
      if (io.cancelled) return stoppedEarly();
      // Python buffers stdout written to a pipe; -u streams it (PYTHONUNBUFFERED would be ignored under -I)
      const cmd = lang === 'python' ? [run.cmd[0]!, '-u', ...run.cmd.slice(1)] : run.cmd;
      const { child, exit } = await this.isolate.spawn({ boxId, cmd, limits: { ...run.limits, wallSec }, dirs: run.dirs, env: run.env });
      let stopped = false;
      let outputLimit = false;
      let total = 0;
      const kept = { out: '', err: '' };
      const kill = () => { if (child.exitCode === null) child.kill('SIGTERM'); };
      child.stdin.on('error', () => {}); // the program may exit without reading its input
      for (const [stream, pipe] of [['out', child.stdout], ['err', child.stderr]] as const) {
        const dec = new StringDecoder('utf8');
        pipe.on('data', (buf: Buffer) => {
          if (outputLimit) return;
          total += buf.length;
          const text = dec.write(buf);
          if (kept[stream].length < OUTPUT_CAP) kept[stream] += text.slice(0, OUTPUT_CAP - kept[stream].length);
          if (text) io.output(stream, text);
          if (total > TERMINAL_OUTPUT_LIMIT) {
            outputLimit = true;
            kill();
          }
        });
      }
      io.attach({
        write: (text) => { if (child.stdin.writable) child.stdin.write(text); },
        end: () => child.stdin.end(),
        kill: () => { stopped = true; kill(); },
      });
      const meta = await exit;
      const stderr = kept.err;
      const verdict = stopped || outputLimit ? 'OK' : meta ? refine(verdictOf(meta.status), stderr) : 'SE';
      return {
        phase: 'run',
        ok: !stopped && !outputLimit && verdict === 'OK',
        verdict,
        stdout: kept.out,
        stderr,
        timeSec: meta?.timeSec ?? 0,
        memKb: meta?.memKb ?? 0,
        exitCode: stopped || outputLimit ? null : meta?.exitCode ?? null,
        interactive: true,
        ...(stopped ? { stopped: true } : {}),
        ...(outputLimit ? { outputLimit: true } : {}),
      };
    }, this.terminalPool);
  }

  /** The teacher's reference solution: compile once, run every input, keep outputs and usage. */
  reference(lang: SandboxLanguage, code: string, inputs: string[], o?: RunLimitsOverride): Promise<CompileFailure | ReferenceResult> {
    return this.withBox(async (boxId, dir) => {
      const { fail, run } = await this.prepare(boxId, dir, lang, code, o);
      if (fail) return fail;
      const runs: ReferenceResult['runs'] = [];
      for (const input of inputs) {
        await writeFile(join(dir, 'input.txt'), input);
        const meta = await this.step(boxId, run, { stdin: 'input.txt', stdout: 'out.txt', stderr: 'err.txt' });
        const stderr = await readCapped(join(dir, 'err.txt'));
        let stdout = await readFile(join(dir, 'out.txt'), 'utf8').catch(() => '');
        if (stdout.length > REFERENCE_OUTPUT_CAP) stdout = stdout.slice(0, REFERENCE_OUTPUT_CAP);
        runs.push({ verdict: refine(verdictOf(meta.status), stderr), stdout, stderr, timeSec: meta.timeSec, memKb: meta.memKb });
      }
      return { phase: 'reference', runs };
    });
  }

  /** "Submit for grading": compile once, run every test. */
  grade(lang: SandboxLanguage, code: string, tests: TestCase[], o?: RunLimitsOverride): Promise<CompileFailure | GradeResult> {
    return this.withBox(async (boxId, dir) => {
      const { fail, run } = await this.prepare(boxId, dir, lang, code, o);
      if (fail) return fail;
      const results: GradeResult['tests'] = [];
      for (const t of tests) {
        await writeFile(join(dir, 'input.txt'), t.input);
        const meta = await this.step(boxId, run, { stdin: 'input.txt', stdout: 'out.txt', stderr: 'err.txt' });
        let verdict = verdictOf(meta.status);
        if (verdict === 'RE') verdict = refine(verdict, await readCapped(join(dir, 'err.txt')));
        if (verdict === 'OK') {
          const out = await readFile(join(dir, 'out.txt'), 'utf8').catch(() => '');
          if (!outputMatches(out, t.expected, t.compare)) verdict = 'WA';
        }
        results.push({ id: t.id, verdict, hint: verdict === 'OK' ? null : t.hint, timeSec: meta.timeSec, memKb: meta.memKb });
      }
      const passed = results.filter((r) => r.verdict === 'OK').length;
      return { phase: 'grade', ok: passed === tests.length, passed, total: tests.length, tests: results };
    });
  }
}
