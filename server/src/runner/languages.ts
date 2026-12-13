// Per-language check/compile/run pipelines for isolate. SQL is not here: it runs on MySQL (see sql.ts).
import { readdir, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Limits } from './isolate.ts';

export type SandboxLanguage = 'python' | 'php' | 'csharp';
export type Language = SandboxLanguage | 'sql';

export interface Step {
  cmd: string[];
  limits: Limits;
  dirs: string[];
  env: Record<string, string>;
}

export interface LanguagePipeline {
  id: SandboxLanguage;
  /** file the student's code is written to inside the box */
  sourceFile: string;
  /** extra files to write next to the source (e.g. C# global usings) */
  extraFiles: Record<string, string>;
  /** syntax check / compile; non-zero exit = compile error shown to the student */
  check: Step;
  /** run against one input */
  run: Step;
}

export interface ToolchainConfig {
  pythonBin: string;   // e.g. /opt/python/3.15.3/bin/python3.15
  phpBin: string;      // e.g. /usr/bin/php8.6
  dotnetRoot: string;  // e.g. /opt/dotnet
  stateDir: string;    // host dir for generated toolchain files (C# refs)
}

export interface RunLimitsOverride {
  timeSec?: number;
  memKb?: number;
}

const MB = 1024;

function limits(base: Limits, o?: RunLimitsOverride): Limits {
  if (!o) return base;
  const timeSec = o.timeSec ?? base.timeSec;
  return { ...base, timeSec, wallSec: Math.max(base.wallSec, timeSec * 3), memKb: o.memKb ?? base.memKb };
}

const CSHARP_GLOBAL_USINGS = `global using System;
global using System.Collections.Generic;
global using System.IO;
global using System.Linq;
global using System.Text;
global using System.Threading;
global using System.Threading.Tasks;
`;

export class Toolchains {
  readonly cfg: ToolchainConfig;
  private csharp?: { cscDll: string; rspFile: string; runtimeVersion: string; tfm: string };

  constructor(cfg: ToolchainConfig) {
    this.cfg = cfg;
  }

  /** Discover the installed .NET SDK and generate the C# reference list. */
  async init(): Promise<void> {
    const root = this.cfg.dotnetRoot;
    const newest = async (dir: string) => {
      const v = (await readdir(dir)).filter((x) => /^\d+\.\d+\.\d+$/.test(x));
      v.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      if (!v.length) throw new Error(`nothing in ${dir}`);
      return v[v.length - 1]!;
    };
    const sdk = await newest(join(root, 'sdk'));
    const runtimeVersion = await newest(join(root, 'shared/Microsoft.NETCore.App'));
    const refVersion = await newest(join(root, 'packs/Microsoft.NETCore.App.Ref'));
    const major = runtimeVersion.split('.')[0];
    const tfm = `net${major}.0`;
    const refDir = join(root, 'packs/Microsoft.NETCore.App.Ref', refVersion, 'ref', tfm);
    const refs = (await readdir(refDir)).filter((f) => f.endsWith('.dll'));
    const csDir = join(this.cfg.stateDir, 'csharp');
    await mkdir(csDir, { recursive: true });
    const rspFile = join(csDir, 'refs.rsp');
    await writeFile(rspFile, refs.map((f) => `-r:${join(refDir, f)}`).join('\n') + '\n');
    this.csharp = {
      cscDll: join(root, 'sdk', sdk, 'Roslyn/bincore/csc.dll'),
      rspFile,
      runtimeVersion,
      tfm,
    };
  }

  versions(): Record<string, string> {
    return { csharp: this.csharp?.runtimeVersion ?? 'unknown' };
  }

  pipeline(lang: SandboxLanguage, o?: RunLimitsOverride): LanguagePipeline {
    switch (lang) {
      case 'python': {
        const py = this.cfg.pythonBin;
        const dirs = [optRoot(py)];
        return {
          id: lang,
          sourceFile: 'main.py',
          extraFiles: {},
          check: {
            cmd: [py, '-I', '-m', 'py_compile', 'main.py'],
            limits: { timeSec: 5, wallSec: 10, memKb: 128 * MB, processes: 1, fsizeKb: 4 * MB },
            dirs,
            env: {},
          },
          run: {
            cmd: [py, '-I', '-B', 'main.py'],
            limits: limits({ timeSec: 2, wallSec: 6, memKb: 256 * MB, processes: 1, fsizeKb: 8 * MB }, o),
            dirs,
            env: { PYTHONIOENCODING: 'utf-8' },
          },
        };
      }
      case 'php': {
        const php = this.cfg.phpBin;
        const dirs = ['/etc/php'];
        return {
          id: lang,
          sourceFile: 'main.php',
          extraFiles: {},
          check: {
            cmd: [php, '-d', 'display_errors=stdout', '-l', 'main.php'],
            limits: { timeSec: 5, wallSec: 10, memKb: 128 * MB, processes: 1, fsizeKb: 4 * MB },
            dirs,
            env: {},
          },
          run: {
            cmd: [php, '-d', 'display_errors=stderr', '-d', 'memory_limit=-1', 'main.php'],
            limits: limits({ timeSec: 2, wallSec: 6, memKb: 256 * MB, processes: 1, fsizeKb: 8 * MB }, o),
            dirs,
            env: {},
          },
        };
      }
      case 'csharp': {
        const cs = this.csharp;
        if (!cs) throw new Error('C# toolchain not initialised');
        const dotnet = join(this.cfg.dotnetRoot, 'dotnet');
        const dirs = [this.cfg.dotnetRoot, join(this.cfg.stateDir, 'csharp')];
        const env = {
          DOTNET_ROOT: this.cfg.dotnetRoot,
          DOTNET_CLI_TELEMETRY_OPTOUT: '1',
          DOTNET_NOLOGO: '1',
          DOTNET_EnableDiagnostics: '0',
          DOTNET_gcServer: '0',
          DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1',
        };
        const runLimits = limits({ timeSec: 3, wallSec: 10, memKb: 384 * MB, processes: 64, fsizeKb: 8 * MB }, o);
        return {
          id: lang,
          sourceFile: 'Program.cs',
          extraFiles: {
            'GlobalUsings.cs': CSHARP_GLOBAL_USINGS,
            'main.runtimeconfig.json': JSON.stringify({
              runtimeOptions: {
                tfm: cs.tfm,
                framework: { name: 'Microsoft.NETCore.App', version: cs.runtimeVersion },
                configProperties: {
                  'System.Globalization.Invariant': true,
                  'System.GC.Concurrent': false,
                },
              },
            }),
          },
          check: {
            cmd: [
              dotnet, cs.cscDll, '-nologo', '-noconfig', '-target:exe', '-langversion:latest',
              '-nullable:enable', '-optimize+', '-out:main.dll', `@${cs.rspFile}`,
              'GlobalUsings.cs', 'Program.cs',
            ],
            limits: { timeSec: 30, wallSec: 60, memKb: 768 * MB, processes: 64, fsizeKb: 32 * MB },
            dirs,
            env,
          },
          run: {
            cmd: [dotnet, 'main.dll'],
            limits: runLimits,
            dirs,
            // Keep the GC heap under the cgroup limit so OOM shows up as an exception, not a kill
            env: { ...env, DOTNET_GCHeapHardLimit: (Math.floor(runLimits.memKb * 0.75) * 1024).toString(16) },
          },
        };
      }
    }
  }
}

/** /opt/python/3.15.3/bin/python3.15 -> /opt/python */
function optRoot(bin: string): string {
  const parts = bin.split('/');
  return parts[1] === 'opt' ? `/opt/${parts[2]}` : '/' + parts[1];
}
