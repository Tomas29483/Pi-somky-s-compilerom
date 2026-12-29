// Tracks open websockets and pushes messages to students; records flags.
import type { WebSocket } from 'ws';
import type { Db } from '../db/db.ts';

interface Conn {
  ws: WebSocket;
  sessionId: string;
  studentId: number;
  connectedAt?: number;
  lastActivity?: number;
  /** highest telemetry seq of this session stored in the database */
  stored?: number;
}

export class Hub {
  private db: Db;
  private bySession = new Map<string, Conn>();
  /** sessions that had the app's live connection since the server started */
  private seen = new Set<string>();
  /** called on every connection or telemetry change; see until() */
  private waiters = new Set<() => void>();

  constructor(db: Db) {
    this.db = db;
  }

  add(c: Conn): void {
    this.bySession.get(c.sessionId)?.ws.close(4000, 'replaced');
    c.connectedAt = c.lastActivity = Date.now();
    this.bySession.set(c.sessionId, c);
    this.seen.add(c.sessionId);
    this.changed();
  }

  /** Whether the session has the app's live connection (an authenticated websocket). */
  connected(sessionId: string): boolean {
    return this.bySession.has(sessionId);
  }

  /** Whether the session had a live connection since the server started. */
  wasConnected(sessionId: string): boolean {
    return this.seen.has(sessionId);
  }

  /** Telemetry of the session up to this seq is stored (called by the websocket route). */
  stored(sessionId: string, seq: number): void {
    const c = this.bySession.get(sessionId);
    if (!c) return;
    c.stored = Math.max(c.stored ?? 0, seq);
    this.changed();
  }

  storedSeq(sessionId: string): number {
    return this.bySession.get(sessionId)?.stored ?? 0;
  }

  /** Resolves true as soon as cond() holds (checked on each connection/telemetry change), false after ms. */
  until(cond: () => boolean, ms: number): Promise<boolean> {
    if (cond()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (v: boolean) => {
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(v);
      };
      const check = () => { if (cond()) done(true); };
      const timer = setTimeout(() => done(cond()), ms);
      this.waiters.add(check);
    });
  }

  private changed(): void {
    for (const w of [...this.waiters]) w();
  }

  touch(sessionId: string): void {
    const c = this.bySession.get(sessionId);
    if (c) c.lastActivity = Date.now();
  }

  /** studentId -> last activity (ms epoch) of their open connection */
  online(): Map<number, number> {
    const m = new Map<number, number>();
    for (const c of this.bySession.values()) m.set(c.studentId, Math.max(m.get(c.studentId) ?? 0, c.lastActivity ?? 0));
    return m;
  }

  remove(sessionId: string, ws: WebSocket): void {
    if (this.bySession.get(sessionId)?.ws === ws) this.bySession.delete(sessionId);
  }

  sendToStudent(studentId: number, msg: unknown): void {
    const data = JSON.stringify(msg);
    for (const c of this.bySession.values()) if (c.studentId === studentId) c.ws.send(data);
  }

  /** Close sockets of revoked sessions. The client shows the key's text (e.g. "logged in elsewhere"). */
  revoke(sessionIds: string[], reason: string): void {
    for (const id of sessionIds) {
      const c = this.bySession.get(id);
      if (!c) continue;
      c.ws.send(JSON.stringify({ t: 'revoked', key: `session.revoked.${reason}` }));
      c.ws.close(4001, reason);
      this.bySession.delete(id);
    }
  }

  /** The exam currently open for a student's class, if any. */
  async openExamFor(studentId: number): Promise<number | null> {
    const r = await this.db.one<{ id: number }>(
      `SELECT e.id FROM exams e JOIN students s ON s.class_id = e.class_id
        WHERE s.id = ? AND e.status = 'open' ORDER BY e.opened_at DESC LIMIT 1`, [studentId],
    );
    return r?.id ?? null;
  }

  /** Flags are silent: never sent to the student (see AGENTS.md "Stealth requirements"). */
  async flag(examId: number, studentId: number, type: string, severity: 1 | 2 | 3, details: unknown): Promise<void> {
    await this.db.exec('INSERT INTO flags (exam_id, student_id, type, severity, details) VALUES (?, ?, ?, ?, ?)', [
      examId, studentId, type, severity, JSON.stringify(details ?? null),
    ]);
  }

  async flagForStudent(studentId: number, type: string, severity: 1 | 2 | 3, details: unknown): Promise<void> {
    const examId = await this.openExamFor(studentId);
    if (examId) await this.flag(examId, studentId, type, severity, details);
  }
}
