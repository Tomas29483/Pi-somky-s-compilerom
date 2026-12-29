// Input ranges ("boundaries") of a code task. Every entry is one line of the program's input, in
// order. The teacher sets them in the exam editor; they generate random test inputs (fed to the
// reference solution for the expected outputs) and the students see them under the instructions.
// No dependencies: used by the server (validation), the teacher UI and the student client.

export type BoundType = 'int' | 'decimal' | 'list' | 'text';

export interface InputBound {
  /** name shown to students, e.g. "n" */
  name: string;
  type: BoundType;
  /** int, decimal: the value; list: every number in it; text: the length */
  min: number;
  max: number;
  /** list only: how many numbers, a fixed number ("10") or the name of an earlier whole number ("n") */
  count?: string | null;
}

export const BOUND_TYPES: BoundType[] = ['int', 'decimal', 'list', 'text'];
export const MAX_BOUNDS = 20;
/** longest list / text a generated test may have */
export const MAX_ITEMS = 100_000;
export const MAX_VALUE = 1e15;
/** digits after the decimal point of generated decimals */
export const DECIMALS = 2;

export interface BoundProblem {
  /** row of the entry */
  index: number;
  /** i18n key under bounds.problem */
  key: 'name' | 'nameTaken' | 'range' | 'integer' | 'tooBig' | 'length' | 'count' | 'countRange';
}

/** What is wrong with the ranges; empty when they can be used. */
export function boundProblems(bounds: InputBound[]): BoundProblem[] {
  const out: BoundProblem[] = [];
  const seen = new Map<string, InputBound>();
  bounds.forEach((b, index) => {
    const add = (key: BoundProblem['key']) => out.push({ index, key });
    const name = b.name.trim();
    if (!name) add('name');
    else if (seen.has(name)) add('nameTaken');
    if (!Number.isFinite(b.min) || !Number.isFinite(b.max)) add('range');
    else if (b.min > b.max) add('range');
    else if (Math.abs(b.min) > MAX_VALUE || Math.abs(b.max) > MAX_VALUE) add('tooBig');
    else if (b.type !== 'decimal' && (!Number.isInteger(b.min) || !Number.isInteger(b.max))) add('integer');
    else if (b.type === 'text' && (b.min < 0 || b.max > MAX_ITEMS)) add('length');
    if (b.type === 'list') {
      const c = (b.count ?? '').trim();
      if (/^\d+$/.test(c)) {
        if (Number(c) > MAX_ITEMS) add('countRange');
      } else {
        const ref = seen.get(c);
        if (!ref || ref.type !== 'int') add('count');
        else if (ref.min < 0 || ref.max > MAX_ITEMS) add('countRange');
      }
    }
    if (name && !seen.has(name)) seen.set(name, b);
  });
  return out;
}

type Mode = 'min' | 'max' | 'random';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

function one(bounds: InputBound[], mode: Mode, rng: () => number): string {
  const ints = new Map<string, number>();
  const pick = (min: number, max: number) => (mode === 'min' ? min : mode === 'max' ? max : min + Math.floor(rng() * (max - min + 1)));
  const lines = bounds.map((b) => {
    switch (b.type) {
      case 'int': {
        const v = pick(b.min, b.max);
        ints.set(b.name.trim(), v);
        return String(v);
      }
      case 'decimal': {
        const v = mode === 'min' ? b.min : mode === 'max' ? b.max : b.min + rng() * (b.max - b.min);
        return v.toFixed(DECIMALS);
      }
      case 'list': {
        const c = (b.count ?? '').trim();
        const n = Math.max(0, Math.min(MAX_ITEMS, /^\d+$/.test(c) ? Number(c) : (ints.get(c) ?? 0)));
        return Array.from({ length: n }, () => pick(b.min, b.max)).join(' ');
      }
      case 'text': {
        const n = pick(b.min, b.max);
        return Array.from({ length: n }, () => LETTERS[Math.floor(rng() * LETTERS.length)]).join('');
      }
    }
  });
  return lines.join('\n') + '\n';
}

/**
 * `n` test inputs within the ranges: all minimums first, then all maximums, then random ones.
 * Skips inputs equal to `existing` ones or to each other (small ranges may give fewer than `n`).
 */
export function generateInputs(bounds: InputBound[], n: number, existing: string[] = [], rng: () => number = Math.random): string[] {
  if (!bounds.length || boundProblems(bounds).length) return [];
  const norm = (s: string) => s.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim();
  const seen = new Set(existing.map(norm));
  const out: string[] = [];
  const add = (s: string) => {
    if (seen.has(norm(s))) return false;
    seen.add(norm(s));
    out.push(s);
    return true;
  };
  if (n >= 1) add(one(bounds, 'min', rng));
  if (n >= 2) add(one(bounds, 'max', rng));
  for (let tries = 0; out.length < n && tries < n * 20; tries++) add(one(bounds, 'random', rng));
  return out;
}

/**
 * Plain-text pieces for showing one range; the apps put them into their own translated sentences.
 * `decimalMark` is the language's decimal separator (translation key bounds.decimalMark, a comma in
 * Slovak). Only the display uses it: the program's input always has a dot.
 */
export function boundParts(b: InputBound, decimalMark = '.'): { name: string; min: string; max: string; count: string } {
  const f = (v: number) => (b.type === 'decimal' ? String(v).replace('.', decimalMark) : String(Math.trunc(v))).replace('-', '−');
  return { name: b.name.trim(), min: f(b.min), max: f(b.max), count: (b.count ?? '').trim() };
}
