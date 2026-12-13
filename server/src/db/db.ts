import mysql from 'mysql2/promise';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from '../config.ts';

export type Row = RowDataPacket;

export class Db {
  readonly pool: Pool;

  constructor(cfg: Config['mysql']) {
    this.pool = mysql.createPool({
      socketPath: cfg.socketPath,
      user: cfg.user,
      password: cfg.password,
      database: cfg.database,
      connectionLimit: 20,
      timezone: 'Z',
      supportBigNumbers: true,
      charset: 'utf8mb4_0900_ai_ci',
    });
    // DATETIME columns default to CURRENT_TIMESTAMP, which follows the session time zone, and the
    // driver reads them back as UTC ('Z'). The Pi runs in local time, so pin every session to UTC.
    // (Student SQL sandboxes use their own connections and keep local time for NOW().)
    this.pool.pool.on('connection', (c) => {
      c.query("SET time_zone = '+00:00'");
    });
  }

  async all<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    const [rows] = await this.pool.query<RowDataPacket[]>(sql, params);
    return rows as T[];
  }

  async one<T = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.all<T>(sql, params))[0];
  }

  async exec(sql: string, params: unknown[] = []): Promise<ResultSetHeader> {
    const [r] = await this.pool.query<ResultSetHeader>(sql, params);
    return r;
  }

  async tx<T>(fn: (c: PoolConnection) => Promise<T>): Promise<T> {
    const c = await this.pool.getConnection();
    try {
      await c.beginTransaction();
      const r = await fn(c);
      await c.commit();
      return r;
    } catch (e) {
      await c.rollback().catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  /** Apply migrations/NNN_*.sql in order, once each. */
  async migrate(dir: string): Promise<string[]> {
    await this.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(255) PRIMARY KEY, applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))`);
    const done = new Set((await this.all<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
    const applied: string[] = [];
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = await readFile(join(dir, f), 'utf8');
      const c = await this.pool.getConnection();
      try {
        // MySQL DDL is not transactional; run statements one by one
        for (const stmt of splitSql(sql)) await c.query(stmt);
        await c.query('INSERT INTO schema_migrations (name) VALUES (?)', [f]);
      } finally {
        c.release();
      }
      applied.push(f);
    }
    return applied;
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

/** Split a migration file on ';' at line ends, dropping comment-only chunks. */
function splitSql(sql: string): string[] {
  return sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
    .filter(Boolean);
}
