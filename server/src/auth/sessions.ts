import type { Db } from '../db/db.ts';
import { newToken, tokenId, verifyPassword } from './password.ts';

export type Role = 'teacher' | 'student';

export interface Principal {
  sessionId: string;
  role: Role;
  accountId: number;
  /** for students */
  classId?: number;
  displayName: string;
}

export interface LoginResult {
  token: string;
  principal: Principal;
  /** sessions revoked by this login (one active session per account) */
  replaced: string[];
}

export class Sessions {
  private db: Db;
  /** called with revoked session ids so open websockets can be closed */
  onRevoke: (sessionIds: string[], reason: string) => void = () => {};

  constructor(db: Db) {
    this.db = db;
  }

  /** null: wrong credentials; 'exam_finished': a student who ended the open exam of their class. */
  async login(role: Role, username: string, password: string, ip: string, clientInfo: unknown): Promise<LoginResult | 'exam_finished' | null> {
    const table = role === 'teacher' ? 'teachers' : 'students';
    const extra = role === 'student' ? ', class_id, disabled' : '';
    const acc = await this.db.one<{ id: number; password_hash: string; display_name: string; class_id?: number; disabled?: number }>(
      `SELECT id, password_hash, display_name${extra} FROM ${table} WHERE username = ?`, [username],
    );
    // verify against a dummy hash when the user does not exist, so timing does not leak usernames
    const ok = await verifyPassword(password, acc?.password_hash ?? DUMMY_HASH);
    if (!acc || !ok || acc.disabled) return null;
    if (role === 'student') {
      const finished = await this.db.one(
        `SELECT 1 FROM exam_finishes f JOIN exams e ON e.id = f.exam_id
          WHERE f.student_id = ? AND e.class_id = ? AND e.status = 'open'`, [acc.id, acc.class_id]);
      if (finished) return 'exam_finished';
    }

    const { token, id } = newToken();
    const replaced = await this.db.tx(async (c) => {
      const [rows] = await c.query(
        'SELECT id FROM sessions WHERE account_type = ? AND account_id = ? AND revoked_at IS NULL FOR UPDATE',
        [role, acc.id],
      );
      const old = (rows as { id: string }[]).map((r) => r.id);
      if (old.length) {
        await c.query(
          "UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP(3), revoke_reason = 'replaced' WHERE id IN (?)", [old],
        );
      }
      await c.query(
        'INSERT INTO sessions (id, account_type, account_id, ip, client_info) VALUES (?, ?, ?, ?, ?)',
        [id, role, acc.id, ip, JSON.stringify(clientInfo ?? null)],
      );
      return old;
    });
    if (replaced.length) this.onRevoke(replaced, 'replaced');
    return {
      token,
      replaced,
      principal: { sessionId: id, role, accountId: acc.id, classId: acc.class_id, displayName: acc.display_name },
    };
  }

  async resolve(token: string): Promise<Principal | null> {
    const id = tokenId(token);
    const s = await this.db.one<{ account_type: Role; account_id: number }>(
      'SELECT account_type, account_id FROM sessions WHERE id = ? AND revoked_at IS NULL', [id],
    );
    if (!s) return null;
    if (s.account_type === 'teacher') {
      const t = await this.db.one<{ display_name: string }>('SELECT display_name FROM teachers WHERE id = ?', [s.account_id]);
      if (!t) return null;
      return { sessionId: id, role: 'teacher', accountId: s.account_id, displayName: t.display_name };
    }
    const st = await this.db.one<{ display_name: string; class_id: number; disabled: number }>(
      'SELECT display_name, class_id, disabled FROM students WHERE id = ?', [s.account_id],
    );
    if (!st || st.disabled) return null;
    return { sessionId: id, role: 'student', accountId: s.account_id, classId: st.class_id, displayName: st.display_name };
  }

  async touch(sessionId: string): Promise<void> {
    await this.db.exec('UPDATE sessions SET last_seen = CURRENT_TIMESTAMP(3) WHERE id = ?', [sessionId]);
  }

  async logout(sessionId: string): Promise<void> {
    await this.db.exec(
      "UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP(3), revoke_reason = 'logout' WHERE id = ? AND revoked_at IS NULL",
      [sessionId],
    );
    this.onRevoke([sessionId], 'logout');
  }

  async revokeAccount(role: Role, accountId: number, reason: string): Promise<void> {
    const rows = await this.db.all<{ id: string }>(
      'SELECT id FROM sessions WHERE account_type = ? AND account_id = ? AND revoked_at IS NULL', [role, accountId],
    );
    if (!rows.length) return;
    const ids = rows.map((r) => r.id);
    await this.db.exec('UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP(3), revoke_reason = ? WHERE id IN (?)', [reason, ids]);
    this.onRevoke(ids, reason);
  }
}

// scrypt hash of a random string; only used to equalise timing for unknown usernames
const DUMMY_HASH =
  'scrypt$32768$8$1$c2FsdHNhbHRzYWx0c2FsdA==$3n3yXnqY0m8o3S3q0bP8yqJ6J2m0c3U3b0F1c2xKc0E=';
