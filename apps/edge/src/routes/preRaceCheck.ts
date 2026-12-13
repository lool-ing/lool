// Authored for lool. Not ported from upstream.
//
// GET /api/competitions/:id/pre-race-check — "Kontroll inför tävlingen":
// the runners and classes that are still wrong before the first start
// (projection/preRaceCheck.ts says what each list means). 404 when the
// competition does not exist. In a guess competition (ADR-0019) the fika
// guests of a class where nobody guesses do not run: no card or start time
// is asked of them.

import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';

import { competitions } from '../db/schema.ts';
import { loadCompetitionInputs } from '../projection/loader.ts';
import { preRaceCheck } from '../projection/preRaceCheck.ts';

export default async function registerPreRaceCheck(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string } }>(
    '/api/competitions/:id/pre-race-check',
    async (req, reply) => {
      const { id } = req.params;
      const comp = app.loolDb.db
        .select({ level: competitions.level, resultForm: competitions.resultForm })
        .from(competitions)
        .where(eq(competitions.id, id))
        .get();
      const input = loadCompetitionInputs(app.loolDb, id);
      // Fresh projection: the operator fixes a row and checks again.
      const state = app.projectionStore.recomputeNow(id);
      if (!comp || input === null || state === null) {
        return reply.code(404).send({ error: 'competition not found' });
      }
      const check = preRaceCheck(input, state, comp.level);
      if (comp.resultForm !== 'guess_time') return check;
      const fika = new Set(input.classes.filter((c) => !c.guesses).map((c) => c.id));
      const runs = (r: { class_id: string }) => !fika.has(r.class_id);
      return {
        ...check,
        no_card: check.no_card.filter(runs),
        no_start_time: check.no_start_time.filter(runs),
      };
    }
  );
}
