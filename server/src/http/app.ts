import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync, readFileSync } from 'node:fs';
import { ZodError } from 'zod';
import type { Config } from '../config.ts';
import type { Db } from '../db/db.ts';
import type { Sessions, Principal, Role } from '../auth/sessions.ts';
import type { JobQueue } from '../runner/jobs.ts';
import type { Hub } from './hub.ts';
import { authRoutes } from './routes/auth.ts';
import { teacherRoutes } from './routes/teacher.ts';
import { studentRoutes } from './routes/student.ts';
import { wsRoutes } from './routes/ws.ts';
import { clientRoutes } from './routes/client.ts';

export interface Deps {
  config: Config;
  db: Db;
  sessions: Sessions;
  jobs: JobQueue;
  hub: Hub;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
  }
}

/** Errors carry message keys + params, never finished sentences (see AGENTS.md "Localization"). */
export class ApiError extends Error {
  readonly status: number;
  readonly key: string;
  readonly params: Record<string, unknown>;
  constructor(status: number, key: string, params: Record<string, unknown> = {}) {
    super(key);
    this.status = status;
    this.key = key;
    this.params = params;
  }
}

export function requireRole(role: Role) {
  return async (req: FastifyRequest) => {
    const h = req.headers.authorization;
    const token = h?.startsWith('Bearer ') ? h.slice(7) : undefined;
    if (!token) throw new ApiError(401, 'error.auth.required');
    const p = await (req.server as FastifyInstance & { deps: Deps }).deps.sessions.resolve(token);
    if (!p) throw new ApiError(401, 'error.auth.session_invalid');
    if (p.role !== role) throw new ApiError(403, 'error.auth.forbidden');
    req.principal = p;
  };
}

/** Which listener an app instance is: see config.ts. */
export type Side = 'student' | 'teacher';

/** True when the address is in the exam network (the /24 of the student-side address). */
export function onExamNetwork(addr: string | undefined, examHost: string): boolean {
  if (!addr) return false;
  const a = addr.replace(/^::ffff:/, '');
  const net = examHost.split('.').slice(0, 3).join('.') + '.';
  return a.startsWith(net);
}

export function principal(req: FastifyRequest): Principal {
  if (!req.principal) throw new ApiError(401, 'error.auth.required');
  return req.principal;
}

export async function buildApp(deps: Deps, side: Side): Promise<FastifyInstance> {
  const c = deps.config;
  const [cert, key] = side === 'student' ? [c.tlsCert, c.tlsKey] : [c.teacherTlsCert, c.teacherTlsKey];
  const app = Fastify({
    logger: { level: 'info', base: { side } },
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: false,
    ...(c.tls ? { https: { cert: readFileSync(cert), key: readFileSync(key) } } : {}),
  });
  app.decorate('deps', deps);

  if (side === 'teacher') {
    // The firewall already drops the teacher port on the exam interface; this is the second wall.
    app.addHook('onRequest', async (req, reply) => {
      if (onExamNetwork(req.socket.localAddress, c.host) || onExamNetwork(req.socket.remoteAddress, c.host)) {
        req.log.warn({ ip: req.ip }, 'teacher side reached from the exam network; refused');
        reply.code(403).send({ error: { key: 'error.auth.forbidden', params: {} } });
        req.socket.destroy();
      }
    });
  }

  app.setErrorHandler((err: unknown, _req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof ApiError) return reply.code(err.status).send({ error: { key: err.key, params: err.params } });
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: { key: 'error.request.invalid', params: { issues: err.issues.map((i) => i.path.join('.')) } } });
    }
    const e = err as { statusCode?: number };
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: { key: 'error.request.invalid', params: {} } });
    app.log.error(err);
    return reply.code(500).send({ error: { key: 'error.internal', params: {} } });
  });

  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
  app.get('/api/health', async () => ({ ok: true }));
  await app.register(authRoutes, { prefix: '/api/auth', role: side });
  if (side === 'teacher') {
    await app.register(teacherRoutes, { prefix: '/api/teacher' });
  } else {
    await app.register(studentRoutes, { prefix: '/api/student' });
    await app.register(clientRoutes, { prefix: '/api/client' });
    await app.register(wsRoutes);
  }

  // Teacher web UI (static build, hash routing, so only index.html needs a fallback for /).
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    if (!req.url.startsWith('/api') && !req.url.startsWith('/ws')) {
      reply.header('x-frame-options', 'DENY');
      reply.header('content-security-policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    }
    return payload;
  });
  if (side === 'student') {
    // nothing else here: students get the API only
  } else if (existsSync(c.uiDir)) {
    await app.register(fastifyStatic, { root: c.uiDir, prefix: '/', index: ['index.html'], cacheControl: false,
      setHeaders: (res, path) => res.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache') });
  } else {
    app.log.warn({ uiDir: c.uiDir }, 'teacher UI not built; only the API is served');
  }
  return app;
}

export function deps(app: FastifyInstance): Deps {
  return (app as FastifyInstance & { deps: Deps }).deps;
}
