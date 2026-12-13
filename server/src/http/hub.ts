// Tracks open websockets and pushes messages to students; records flags.
import type { WebSocket } from 'ws';
import type { Db } from '../db/db.ts';

interface Conn {
  ws: WebSocket;
  sessionId: string;
  studentId: number;
  connectedAt?: number;
  lastActivity?: number;
}

export class Hub {
  private db: Db;
  private bySession = new Map<string, Conn>();

  constructor(db: Db) {
    this.db = db;
  }

  add(c: Conn): void {
    this.bySession.get(c.sessionId)?.ws.close(4000, 'replaced');
    c.connectedAt = c.lastActivity = Date.now();
    this.bySession.set(c.sessionId, c);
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
