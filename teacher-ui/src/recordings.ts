// Student recordings (telemetry) for the replay. Opening a student downloads the whole recording
// once (compact rows, gzipped by the server); it is kept in memory for this browser tab, so going
// back to the same student, or switching between students, does not download it again. While the
// exam is still running only events newer than the last one held are fetched.
import { get } from './api.ts';
import type { RawEvent } from './pages/Replay.tsx';

export interface Recording {
  events: RawEvent[];
  /** highest event id held */
  last: number;
  /** the exam was closed when this was fetched: nothing more will come */
  complete: boolean;
}

type Row = [id: number, seq: number, type: string, taskId: number | null, clientTs: number, payload: unknown];

const cache = new Map<string, Recording>();
const inflight = new Map<string, Promise<Recording>>();
/** at most this many students' recordings are kept (the oldest opened is dropped) */
const KEEP = 40;

export function getRecording(examId: number, studentId: number): Promise<Recording> {
  const key = `${examId}/${studentId}`;
  const have = cache.get(key);
  if (have?.complete) return Promise.resolve(have);
  const running = inflight.get(key);
  if (running) return running;
  const p = (async () => {
    const r = await get<{ last: number; complete: boolean; events: Row[] }>(
      `/teacher/exams/${examId}/students/${studentId}/telemetry?after=${have?.last ?? 0}`);
    const fresh = r.events.map(([id, seq, type, taskId, clientTs, payload]) => ({ id, seq, type, taskId, clientTs, payload }));
    // same object when nothing changed, so the page does not redo its work
    const next = have && !fresh.length && have.complete === r.complete
      ? have
      : { events: have ? have.events.concat(fresh) : fresh, last: Math.max(r.last, have?.last ?? 0), complete: r.complete };
    cache.delete(key);
    cache.set(key, next);
    while (cache.size > KEEP) cache.delete(cache.keys().next().value!);
    return next;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
