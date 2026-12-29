// Request shapes of exams and tasks, shared by the teacher API and the question library
// (question-library/AGENTS.md documents the same format for people and agents writing questions).
import { z } from 'zod';
import { ApiError } from './app.ts';
import { BOUND_TYPES, MAX_BOUNDS, boundProblems } from '../../../shared/src/bounds.ts';

export const TestBody = z.object({
  hidden: z.boolean().default(false),
  hint: z.string().max(4000).nullable().default(null),
  input: z.string().max(4_000_000).nullable().default(null),
  expectedOutput: z.string().max(4_000_000).nullable().default(null),
  compareMode: z.enum(['exact', 'trim', 'tokens']).default('trim'),
  setupSql: z.string().max(1_000_000).nullable().default(null),
  referenceSql: z.string().max(100_000).nullable().default(null),
  checkSql: z.string().max(100_000).nullable().default(null),
  ordered: z.boolean().default(false),
});

const InputBoundBody = z.object({
  name: z.string().max(40),
  type: z.enum(BOUND_TYPES as [string, ...string[]]),
  min: z.number(),
  max: z.number(),
  count: z.string().max(40).nullable().optional(),
}).transform((b) => ({ ...b, name: b.name.trim(), count: b.type === 'list' ? (b.count ?? '').trim() : null }));

export const TaskBody = z.object({
  kind: z.enum(['code', 'choice', 'fill']),
  title: z.string().trim().min(1).max(255),
  body: z.string().max(1_000_000),
  points: z.number().min(0).max(1000).default(1),
  language: z.enum(['python', 'php', 'csharp', 'sql']).nullable().default(null),
  starterCode: z.string().max(200_000).nullable().default(null),
  referenceSolution: z.string().max(200_000).nullable().default(null),
  inputBounds: z.array(InputBoundBody).max(MAX_BOUNDS).nullable().default(null),
  timeLimitMs: z.number().int().min(100).max(20_000).nullable().default(null),
  memoryLimitKb: z.number().int().min(16 * 1024).max(1024 * 1024).nullable().default(null),
  sqlTemplate: z.string().max(4_000_000).nullable().default(null),
  choices: z.array(z.string()).max(26).nullable().default(null),
  correct: z.array(z.union([z.number().int(), z.string()])).nullable().default(null),
  tests: z.array(TestBody).max(200).default([]),
});
export type Task = z.infer<typeof TaskBody>;

export const ExamBody = z.object({
  classId: z.number().int().positive(),
  title: z.string().trim().min(1).max(255),
  editorTier: z.enum(['plain', 'highlight', 'autocomplete', 'docs']).default('highlight'),
  showTestsPanel: z.boolean().default(false),
  submitCooldownS: z.number().int().min(0).max(600).default(45),
  tasks: z.array(TaskBody).max(100).default([]),
});

/** A question of the library: one task plus where it belongs. */
export const LibraryQuestion = TaskBody.extend({
  topic: z.string().trim().max(128).nullable().default(null),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
});
export type LibraryQuestion = z.infer<typeof LibraryQuestion>;

/**
 * A library file or import: `{ format: "pisomky-questions", version: 1, questions: [...] }`,
 * a bare array of questions, or one question.
 */
export const LibraryFile = z.union([
  z.object({ format: z.literal('pisomky-questions').optional(), version: z.literal(1).optional(), questions: z.array(z.unknown()).max(500) }),
  z.array(z.unknown()).max(500),
  z.record(z.string(), z.unknown()),
]).transform((v) => (Array.isArray(v) ? v : Array.isArray((v as { questions?: unknown }).questions) ? (v as { questions: unknown[] }).questions : [v]));

/** Rules zod cannot express; the same for exams and the library. */
export function validateTasks(tasks: Task[]) {
  for (const t of tasks) {
    if (t.kind === 'code' && !t.language) throw new ApiError(400, 'error.task.language_required', { title: t.title });
    if (t.kind === 'choice' && !t.choices?.length) throw new ApiError(400, 'error.task.choices_required', { title: t.title });
    if (t.language === 'sql' && t.tests.some((x) => !x.referenceSql)) throw new ApiError(400, 'error.task.reference_sql_required', { title: t.title });
    if (t.inputBounds?.length && boundProblems(t.inputBounds as never).length) throw new ApiError(400, 'error.task.bounds_invalid', { title: t.title });
  }
}

/** A task as stored: fields that do not belong to its kind are dropped. */
export function cleanTask(t: Task): Task {
  const code = t.kind === 'code';
  return {
    ...t,
    language: code ? t.language : null,
    starterCode: code ? t.starterCode : null,
    referenceSolution: code ? t.referenceSolution : null,
    inputBounds: code && t.language !== 'sql' && t.inputBounds?.length ? t.inputBounds : null,
    timeLimitMs: code ? t.timeLimitMs : null,
    memoryLimitKb: code ? t.memoryLimitKb : null,
    sqlTemplate: code && t.language === 'sql' ? t.sqlTemplate : null,
    choices: t.kind === 'choice' ? t.choices : null,
    correct: code ? null : t.correct,
    tests: code ? t.tests : [],
  };
}
