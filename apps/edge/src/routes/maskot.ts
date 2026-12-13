// Authored for lool. Not ported from upstream.
//
// GET /api/maskot — public (PUBLIC_READS): the organiser's own mascot for
// the big screen, if the operator put one beside the database. It stays
// off the repository. The mirror's /maskot has the same check.

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

const NAMES = ['maskot.png', 'maskot.webp', 'maskot.jpg'];

/** Only a PNG, JPEG or WebP: an SVG or a page could carry script. */
function imageType(body: Buffer): string | null {
  const head = body.toString('latin1', 0, 12);
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  return head.startsWith('RIFF') && head.slice(8) === 'WEBP' ? 'image/webp' : null;
}

export async function registerMaskotRoute(
  app: FastifyInstance,
  opts: { dataDir: string | undefined }
): Promise<void> {
  app.get('/api/maskot', async (_req, reply) => {
    for (const name of opts.dataDir === undefined ? [] : NAMES) {
      const file = path.join(opts.dataDir!, name);
      let body: Buffer;
      try {
        // A large original dropped in by mistake is refused before it is read.
        if ((await stat(file)).size > 1_000_000) continue;
        body = await readFile(file);
      } catch {
        continue;
      }
      const type = imageType(body);
      if (type === null) continue;
      return reply
        .header('x-content-type-options', 'nosniff')
        .header('cache-control', 'no-cache')
        .type(type)
        .send(body);
    }
    return reply.code(404).send({ error: 'not_found' });
  });
}
