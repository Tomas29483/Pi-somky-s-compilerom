// Student websocket: telemetry + anticheat reports in, job results out.
//
// Client -> server
//   { t: 'auth', token }
//   { t: 'events', events: [{ seq, type, ts, taskId?, data }] }   seq: 1,2,3... per session
//   { t: 'hb', seq?, ts }
// Server -> client
//   { t: 'ready', lastSeq }        resend anything after lastSeq
//   { t: 'ack', upTo }             events up to this seq are stored durably
//   { t: 'job', submissionId, taskId, mode, result }
//   { t: 'revoked', key }
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deps } from '../app.ts';
import type { Principal } from '../../auth/sessions.ts';
import { Analyzer } from '../../telemetry/analyzer.ts';
import type { TelemetryEvent } from '../../../../shared/src/telemetry.ts';

const Event = z.object({
  seq: z.number().int().positive(),
  type: z.string().min(1).max(32),
  ts: z.number().int(),
  taskId: z.number().int().positive().nullable().optional(),
  data: z.unknown(),
});
const Msg = z.discriminatedUnion('t', [
  z.object({ t: z.literal('auth'), token: z.string().max(200) }),
  z.object({ t: z.literal('events'), events: z.array(Event).max(1000) }),
  z.object({ t: z.literal('hb'), ts: z.number().int() }),
]);

export async function wsRoutes(app: FastifyInstance) {
  const d = deps(app);
  const db = d.db;
  const hbLimit = d.config.heartbeatMs * 3;

  app.get('/ws', { websocket: true }, (ws, req) => {
    let p: Principal | null = null;
    let examId: number | null = null;
    let expectedSeq = 1;
    let lastHb = Date.now();
    let hbFlagged = false;
    let queue = Promise.resolve();
    const analyzer = new Analyzer();

    const authTimer = setTimeout(() => ws.close(4002, 'auth timeout'), 5000);
    const hbTimer = setInterval(() => {
      if (!p || !examId) return;
      if (Date.now() - lastHb > hbLimit && !hbFlagged) {
        hbFlagged = true;
        void d.hub.flag(examId, p.accountId, 'heartbeat_missing', 2, { sinceMs: Date.now() - lastHb });
      }
    }, d.config.heartbeatMs);

    const send = (m: unknown) => ws.send(JSON.stringify(m));

    async function handle(raw: string) {
      const parsed = Msg.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      const m = parsed.data;
      if (m.t === 'auth') {
        const pr = await d.sessions.resolve(m.token);
        if (!pr || pr.role !== 'student') { ws.close(4001, 'session_invalid'); return; }
        p = pr;
        clearTimeout(authTimer);
        examId = await d.hub.openExamFor(p.accountId);
        const r = await db.one<{ m: number | null }>('SELECT MAX(seq) AS m FROM telemetry_events WHERE session_id = ?', [p.sessionId]);
        expectedSeq = (r?.m ?? 0) + 1;
        d.hub.add({ ws, sessionId: p.sessionId, studentId: p.accountId, stored: expectedSeq - 1 });
        await d.sessions.touch(p.sessionId);
        send({ t: 'ready', lastSeq: expectedSeq - 1 });
        return;
      }
      if (!p) return;
      if (m.t === 'hb') {
        if (hbFlagged && examId) void d.hub.flag(examId, p.accountId, 'heartbeat_resumed', 1, { gapMs: Date.now() - lastHb });
        lastHb = Date.now();
        hbFlagged = false;
        d.hub.touch(p.sessionId);
        return;
      }
      if (m.t === 'events') {
        lastHb = Date.now();
        d.hub.touch(p.sessionId);
        if (!examId) examId = await d.hub.openExamFor(p.accountId);
        if (!examId) return;
        const evs = m.events.filter((e) => e.seq >= expectedSeq).sort((a, b) => a.seq - b.seq);
        if (!evs.length) { send({ t: 'ack', upTo: expectedSeq - 1 }); return; }
        if (evs[0]!.seq > expectedSeq) {
          await d.hub.flag(examId, p.accountId, 'sequence_gap', 3, { expected: expectedSeq, got: evs[0]!.seq });
        }
        const rows = evs.map((e) => [
          p!.sessionId, p!.accountId, examId, e.taskId ?? null, e.seq, e.type, e.ts, JSON.stringify(e.data ?? null),
        ]);
        await db.exec(
          'INSERT IGNORE INTO telemetry_events (session_id, student_id, exam_id, task_id, seq, type, client_ts, payload) VALUES ?',
          [rows]);
        expectedSeq = evs[evs.length - 1]!.seq + 1;
        d.hub.stored(p.sessionId, expectedSeq - 1);
        send({ t: 'ack', upTo: expectedSeq - 1 });
        for (const e of evs) {
          let flags;
          try {
            flags = analyzer.feed(e as TelemetryEvent);
          } catch {
            flags = [{ type: 'malformed_event', severity: 1 as const, details: { seq: e.seq, type: e.type } }];
          }
          for (const f of flags) await d.hub.flag(examId, p.accountId, f.type, f.severity, { ...f.details, at: e.ts });
        }
      }
    }

    ws.on('message', (data) => {
      // process in order; telemetry must be stored in sequence
      queue = queue.then(() => handle(data.toString())).catch((e) => req.log.warn(e, 'ws message failed'));
    });
    ws.on('close', () => {
      clearTimeout(authTimer);
      clearInterval(hbTimer);
      if (p) d.hub.remove(p.sessionId, ws);
    });
  });
}
