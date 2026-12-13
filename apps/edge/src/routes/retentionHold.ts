// Authored for lool. Not ported from upstream.
//
// PUT /api/competitions/:id/retention-hold { hold, reason }
//   Evidence hold (ADR-0006): hold the competition's personal data through
//   a protest or an appeal (SOFT TR 10.3: 14 days per instance). `hold:
//   true` needs a reason; releasing is manual and takes an optional one.
//   Each change is a retention_hold_set / retention_hold_released event in
//   the same transaction as competitions.retention_hold_since_ms.
//   privacy/retention.ts skips a held competition; backup/daily.ts pins a
//   snapshot while any is held. → 200 { retention_hold_since_ms }.

import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { competitions } from '../db/schema.ts';
import { insertEvent } from '../si/eventInserter.ts';
import { issuesToErrors } from './_zod-errors.ts';

const HoldInput = z.discriminatedUnion('hold', [
  z.object({ hold: z.literal(true), reason: z.string().trim().min(1).max(500) }).strict(),
  z.object({ hold: z.literal(false), reason: z.string().trim().max(500).optional() }).strict(),
]);

export default async function registerRetentionHoldRoutes(app: FastifyInstance): Promise<void> {
  app.put<{ Params: { id: string } }>(
    '/api/competitions/:id/retention-hold',
    async (req, reply) => {
      const parsed = HoldInput.safeParse(req.body ?? {});
      if (!parsed.success) return reply.code(400).send(issuesToErrors(parsed.error.issues));
      const { id } = req.params;
      const row = app.loolDb.db
        .select({ since: competitions.retentionHoldSinceMs })
        .from(competitions)
        .where(eq(competitions.id, id))
        .get();
      if (!row) return reply.code(404).send({ error: 'competition_not_found' });

      const now = Date.now();
      const since = parsed.data.hold ? (row.since ?? now) : null;
      const reason = parsed.data.reason;
      app.loolDb.sqlite.transaction(() => {
        app.loolDb.db
          .update(competitions)
          .set({ retentionHoldSinceMs: since })
          .where(eq(competitions.id, id))
          .run();
        const origin = { source: 'screen' as const, actor: req.loolActor };
        if (parsed.data.hold) {
          insertEvent(
            app.loolDb,
            app.loolNodeId,
            'retention_hold_set',
            now,
            { event_type: 'retention_hold_set', reason: parsed.data.reason },
            id,
            origin
          );
        } else {
          insertEvent(
            app.loolDb,
            app.loolNodeId,
            'retention_hold_released',
            now,
            { event_type: 'retention_hold_released', ...(reason ? { reason } : {}) },
            id,
            origin
          );
        }
      })();
      return reply.code(200).send({ retention_hold_since_ms: since });
    }
  );
}
