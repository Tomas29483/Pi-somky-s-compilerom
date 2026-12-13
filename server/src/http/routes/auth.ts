import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, deps, principal, requireRole } from '../app.ts';

const Login = z.object({
  role: z.enum(['teacher', 'student']),
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(256),
  client: z.record(z.string(), z.unknown()).optional(),
});

/** Login and session checks for one side: only that side's accounts can log in on it. */
export async function authRoutes(app: FastifyInstance, opts: { role: 'teacher' | 'student' }) {
  const d = deps(app);

  // simple per-IP throttle against password guessing on the exam network
  const attempts = new Map<string, { n: number; until: number }>();

  app.post('/login', async (req) => {
    const body = Login.parse(req.body);
    if (body.role !== opts.role) throw new ApiError(403, 'error.auth.forbidden');
    const now = Date.now();
    const a = attempts.get(req.ip);
    if (a && a.n >= 10 && a.until > now) throw new ApiError(429, 'error.auth.too_many_attempts');
    const r = await d.sessions.login(body.role, body.username.trim().toLowerCase(), body.password, req.ip, body.client);
    if (!r) {
      const cur = a && a.until > now ? a : { n: 0, until: now + 60_000 };
      cur.n++;
      attempts.set(req.ip, cur);
      throw new ApiError(401, 'error.auth.invalid_credentials');
    }
    attempts.delete(req.ip);
    if (r === 'exam_finished') throw new ApiError(403, 'error.auth.exam_finished');
    if (r.replaced.length && r.principal.role === 'student') {
      await d.hub.flagForStudent(r.principal.accountId, 'session_replaced', 2, { ip: req.ip, replaced: r.replaced.length });
    }
    return {
      token: r.token,
      role: r.principal.role,
      displayName: r.principal.displayName,
    };
  });

  app.post('/logout', { preHandler: async (req) => {
    const h = req.headers.authorization;
    const token = h?.startsWith('Bearer ') ? h.slice(7) : '';
    const p = await d.sessions.resolve(token);
    if (!p) throw new ApiError(401, 'error.auth.session_invalid');
    req.principal = p;
  } }, async (req) => {
    await d.sessions.logout(principal(req).sessionId);
    return { ok: true };
  });

  app.get(`/me/${opts.role}`, { preHandler: requireRole(opts.role) }, async (req) => principal(req));
}
