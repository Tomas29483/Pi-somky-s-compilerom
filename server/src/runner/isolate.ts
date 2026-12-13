// Thin wrapper around the `isolate` sandbox (https://github.com/ioi/isolate), cgroup mode.
// Node never runs student code itself: every check/compile/run goes through here.
import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

export interface Limits {
  /** CPU time, seconds */
  timeSec: number;
  /** wall-clock time, seconds */
  wallSec: number;
  /** memory of the whole control group, KiB */
  memKb: number;
  /** max processes + threads */
  processes: number;
  /** max size of any file written, KiB */
  fsizeKb: number;
}

export interface RunOptions {
  boxId: number;
  cmd: string[];
  limits: Limits;
  /** paths relative to the box, or undefined */
  stdin?: string;
  stdout: string;
  stderr: string;
  /** extra directory rules, e.g. "/opt/python" or "/etc/php" (read-only) */
  dirs?: string[];
  env?: Record<string, string>;
}

export type RunStatus = 'OK' | 'RE' | 'SG' | 'TO' | 'XX' | 'ML';

export interface Meta {
  status: RunStatus;
  timeSec: number;
  wallSec: number;
  /** peak memory of the cgroup, KiB */
  memKb: number;
  exitCode: number | null;
  exitSignal: number | null;
  message: string | null;
}

export class IsolateError extends Error {}

export class Isolate {
  readonly bin: string;
  readonly metaDir: string;

  constructor(bin: string, metaDir: string) {
    this.bin = bin;
    this.metaDir = metaDir;
  }

  /** Create a fresh box; returns the host path of its working directory. */
  async init(boxId: number): Promise<string> {
    // A crashed run may leave a box behind; clean it first.
    await this.cleanup(boxId).catch(() => {});
    const { stdout } = await execFileP(this.bin, ['--cg', `--box-id=${boxId}`, '--init']);
    return join(stdout.trim(), 'box');
  }

  async cleanup(boxId: number): Promise<void> {
    await execFileP(this.bin, ['--cg', `--box-id=${boxId}`, '--cleanup']);
  }

  async run(o: RunOptions): Promise<Meta> {
    const metaFile = join(this.metaDir, `box${o.boxId}.meta`);
    await rm(metaFile, { force: true });
    const l = o.limits;
    const args = [
      '--cg',
      `--box-id=${o.boxId}`,
      `--meta=${metaFile}`,
      `--time=${l.timeSec}`,
      `--extra-time=0.5`,
      `--wall-time=${l.wallSec}`,
      `--cg-mem=${l.memKb}`,
      `--processes=${l.processes}`,
      `--fsize=${l.fsizeKb}`,
      `--stdout=${o.stdout}`,
      `--stderr=${o.stderr}`,
      '--env=PATH=/usr/local/bin:/usr/bin:/bin',
      '--env=HOME=/box',
      '--env=LANG=C.UTF-8',
    ];
    if (o.stdin) args.push(`--stdin=${o.stdin}`);
    for (const d of o.dirs ?? []) args.push(`--dir=${d}`);
    for (const [k, v] of Object.entries(o.env ?? {})) args.push(`--env=${k}=${v}`);
    args.push('--run', '--', ...o.cmd);

    // isolate exits 1 when the program fails; that is not an error for us.
    try {
      await execFileP(this.bin, args, { maxBuffer: 1 << 20 });
    } catch (e) {
      const err = e as { code?: number; stderr?: string };
      if (err.code !== 1) throw new IsolateError(`isolate failed (${err.code}): ${err.stderr ?? ''}`);
    }
    return parseMeta(await readFile(metaFile, 'utf8'));
  }
}

export function parseMeta(text: string): Meta {
  const m = new Map<string, string>();
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) m.set(line.slice(0, i), line.slice(i + 1));
  }
  const num = (k: string) => (m.has(k) ? Number(m.get(k)) : null);
  let status = (m.get('status') as RunStatus | undefined) ?? 'OK';
  if (m.has('cg-oom-killed')) status = 'ML';
  return {
    status,
    timeSec: num('time') ?? 0,
    wallSec: num('time-wall') ?? 0,
    memKb: num('cg-mem') ?? num('max-rss') ?? 0,
    exitCode: num('exitcode'),
    exitSignal: num('exitsig'),
    message: m.get('message') ?? null,
  };
}

/** Fixed pool of box IDs, one per concurrent job. */
export class BoxPool {
  private free: number[];
  private waiters: ((id: number) => void)[] = [];

  constructor(first: number, count: number) {
    this.free = Array.from({ length: count }, (_, i) => first + i);
  }

  acquire(): Promise<number> {
    const id = this.free.pop();
    if (id !== undefined) return Promise.resolve(id);
    return new Promise((res) => this.waiters.push(res));
  }

  release(id: number): void {
    const w = this.waiters.shift();
    if (w) w(id);
    else this.free.push(id);
  }
}
