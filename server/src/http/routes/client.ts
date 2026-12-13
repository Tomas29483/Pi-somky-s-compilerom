// Student-app updates, on the student side, before login.
//
//   GET /api/client/latest     -> { version, size, sha256, signature }   (404 when none published)
//   GET /api/client/download   -> the exe of that version
//
// A release (deploy/client-release.sh) puts the exe and latest.json into config.clientReleaseDir.
// The app checks size and sha256, and the signature against the public key built into it; the
// signing key never comes to the server, so the server cannot hand out a program of its own.
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, deps } from '../app.ts';

const Latest = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  file: z.string().min(1),
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  signature: z.string().min(1),
});

export async function clientRoutes(app: FastifyInstance) {
  const dir = deps(app).config.clientReleaseDir;

  async function latest() {
    let raw: string;
    try {
      raw = await readFile(join(dir, 'latest.json'), 'utf8');
    } catch {
      throw new ApiError(404, 'error.update.none');
    }
    const l = Latest.parse(JSON.parse(raw));
    return { ...l, file: basename(l.file) };
  }

  app.get('/latest', async () => {
    const { version, size, sha256, signature } = await latest();
    return { version, size, sha256, signature };
  });

  app.get('/download', async (_req, reply) => {
    const l = await latest();
    const path = join(dir, l.file);
    const s = await stat(path).catch(() => null);
    if (!s || s.size !== l.size) throw new ApiError(404, 'error.update.none');
    return reply
      .header('content-type', 'application/octet-stream')
      .header('content-length', String(s.size))
      .header('cache-control', 'no-store')
      .send(createReadStream(path));
  });
}
